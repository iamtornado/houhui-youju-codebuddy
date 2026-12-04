'use strict';

// Qwen 整理适配：把已归一化的转写片段整理为纪要、思维导图和行动项。
// 所有 sourceRefs 只能引用已存在的转写片段；不得编造来源或来源时间。

const { ModelDataError } = require('./moss-adapter');

const SYSTEM_PROMPT = [
  '你是会议纪要整理器。只输出一个严格 JSON 对象，不要输出解释或 Markdown。',
  '字段：',
  '{',
  '  "title": string,',
  '  "summary": string,',
  '  "items": [{"kind":"decision"|"proposal"|"topic","text":string,"sourceRefs":string[]}],',
  '  "mindMap": {"root":string,"nodes":[{"id":string,"parent":string|null,"kind":"decision"|"proposal"|"topic"|"todo","label":string,"sourceRefs":string[]}]},',
  '  "todos": [{"text":string,"owner":string,"due":string,"dueHint":string,"sourceRefs":string[],"deferred":boolean}]',
  '}',
  '规则：',
  '- sourceRefs 只能填用户给出的转写片段 ID（例如 t1），禁止编造。',
  '- 每条待办必须至少给出一个来源片段 ID；没有来源就不要输出该待办。',
  '- 负责人或日期缺失写「待确认」。日期更正请写成「截止日期更正为X」。',
  '- 若更正了截止时间，sourceRefs 首位必须填支持最终日期的转写片段 ID，原提议 ID 放在其后作补充。',
  '- 明确搁置、暂缓、下次再议的事项设 deferred:true，且不得生成待办。',
  '- 讨论中的提议 kind 用 proposal，不得写成 decision。',
  '- mindMap 的 parent 为 null 或本数组中某个节点自己的 id。',
  '- 全部内容用中文。',
].join('\n');

const DUE_CORRECTION_RE =
  /^(?:截止日期|截止时间|日期|deadline)?\s*(?:更正为|更正到|改为|改到|调整为|调整到|修改为|修改到|更新为)\s*(.+)$/i;

const REASONING_EFFORT = 'none';
const MAX_TOKENS = 1400;

function clamp(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max);
}

function parseContent(payload) {
  const content = payload && payload.choices && payload.choices[0]
    ? payload.choices[0].message && payload.choices[0].message.content
    : null;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ModelDataError('BAD_JSON', '生成结果缺少 JSON 内容。');
  }
  try {
    return JSON.parse(content);
  } catch {
    throw new ModelDataError('BAD_JSON', '生成结果不是合法 JSON。');
  }
}

function normalizeDue(due, dueHint) {
  const raw = clamp(due, 100);
  const match = DUE_CORRECTION_RE.exec(raw);
  const value = match ? match[1].trim() : raw;
  const normalized = value || '待确认';
  return {
    due: normalized,
    dueStatus: normalized === '待确认' ? 'pending' : 'confirmed',
    dueHint: clamp(dueHint, 200),
    corrected: Boolean(match),
  };
}

function supportsDue(text, due) {
  const value = String(due || '').trim();
  const segment = String(text || '');
  if (!value || value === '待确认') return false;
  if (segment.includes(value)) return true;
  const core = value.replace(/(?:之前|前|截止)$/u, '').trim();
  return core.length >= 2 && segment.includes(core);
}

function orderTodoSources(refs, transcript, dueInfo) {
  if (!dueInfo.corrected || refs.length < 2) return refs;
  const byId = new Map((transcript || []).map((item) => [item.id, item]));
  const supporting = refs.filter((ref) => supportsDue(byId.get(ref) && byId.get(ref).text, dueInfo.due));
  if (supporting.length === 0) return refs;
  return [...supporting, ...refs.filter((ref) => !supporting.includes(ref))];
}

function normalizeOrganized(raw, transcript) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ModelDataError('BAD_STRUCTURE', '生成结果不是 JSON 对象。');
  }
  const validIds = new Set((transcript || []).map((item) => item.id));

  function checkRefs(refs, where, requireNonEmpty) {
    if (!Array.isArray(refs)) {
      throw new ModelDataError('BAD_SOURCE_REF', `${where}的 sourceRefs 必须是数组。`);
    }
    const values = refs.filter((ref) => typeof ref === 'string' && ref.length > 0);
    if (values.some((ref) => !validIds.has(ref))) {
      throw new ModelDataError('BAD_SOURCE_REF', `${where}引用了不存在的转写片段。`);
    }
    if (requireNonEmpty && values.length === 0) {
      throw new ModelDataError('BAD_SOURCE_REF', `${where}没有可回听的来源片段。`);
    }
    return [...new Set(values)].slice(0, 20);
  }

  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items = rawItems
    .map((item, index) => {
      const kind = ['decision', 'proposal', 'topic'].includes(item && item.kind) ? item.kind : 'topic';
      return {
        id: `m${index + 1}`,
        kind,
        text: clamp(item && item.text, 500),
        decided: kind === 'decision',
        status: item && item.status === 'confirmed' ? 'confirmed' : 'pending',
        sourceRefs: checkRefs(item && item.sourceRefs, `纪要第 ${index + 1} 条`, false),
      };
    })
    .filter((item) => item.text);

  const rawMindMap = raw.mindMap && typeof raw.mindMap === 'object' ? raw.mindMap : {};
  const rawNodes = Array.isArray(rawMindMap.nodes) ? rawMindMap.nodes : [];
  const idMap = new Map();
  rawNodes.forEach((node, index) => {
    idMap.set(String((node && node.id) || `n${index + 1}`), `n${index + 1}`);
  });
  const nodes = rawNodes
    .map((node, index) => {
      const rawParent = node && node.parent !== undefined ? node.parent : node && node.parentId;
      let parentId = 'root';
      if (rawParent !== null && rawParent !== undefined && String(rawParent) !== 'root') {
        parentId = idMap.get(String(rawParent)) || null;
        if (!parentId) {
          throw new ModelDataError('BAD_STRUCTURE', `思维导图第 ${index + 1} 个节点的父节点不存在。`);
        }
      }
      const kind = ['decision', 'proposal', 'topic', 'todo'].includes(node && node.kind)
        ? node.kind
        : 'topic';
      return {
        id: `n${index + 1}`,
        parentId,
        kind,
        label: clamp(node && node.label, 200),
        sourceRefs: checkRefs(node && node.sourceRefs, `思维导图第 ${index + 1} 个节点`, false),
      };
    })
    .filter((node) => node.label);

  const rawTodos = Array.isArray(raw.todos) ? raw.todos : [];
  const acceptedTodos = rawTodos
    .filter((todo) => {
      const deferred = todo && (todo.deferred === true || todo.status === 'deferred' || todo.kind === 'deferred');
      return !deferred;
    })
    .map((todo, index) => {
      const owner = clamp(todo && todo.owner, 100) || '待确认';
      const dueInfo = normalizeDue(todo && todo.due, todo && todo.dueHint);
      const refs = checkRefs(todo && todo.sourceRefs, `待办第 ${index + 1} 条`, true);
      return {
        id: `d${index + 1}`,
        text: clamp(todo && todo.text, 500),
        owner,
        ownerStatus: owner === '待确认' ? 'pending' : 'confirmed',
        ownerHint: '',
        due: dueInfo.due,
        dueStatus: dueInfo.dueStatus,
        dueHint: dueInfo.dueHint,
        sourceRefs: orderTodoSources(refs, transcript, dueInfo),
        sourceStatus: 'pending',
        done: false,
      };
    })
    .filter((todo) => todo.text);

  return {
    minutes: {
      title: clamp(raw.title, 200) || '未命名纪要',
      summary: clamp(raw.summary, 4000),
      items,
    },
    mindMap: {
      root: { id: 'root', label: clamp(rawMindMap.root, 200) || clamp(raw.title, 200) || '会议纪要' },
      nodes,
    },
    todos: acceptedTodos,
  };
}

function createQwenOrganizer({ config, http }) {
  if (!config || !config.baseUrl || !config.model || !config.apiKey) {
    throw new Error('Qwen 配置不完整，拒绝构造适配器。');
  }
  if (!http || typeof http.post !== 'function') {
    throw new Error('缺少可注入的 Qwen 网络实现，拒绝构造适配器。');
  }

  const endpoint = `${config.baseUrl}/chat/completions`;

  return {
    async organize(transcript) {
      if (!Array.isArray(transcript)) {
        throw new ModelDataError('BAD_STRUCTURE', '整理输入不是转写数组。');
      }
      const payload = await http.post(endpoint, {
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: config.model,
          temperature: 0,
          reasoning_effort: REASONING_EFFORT,
          max_tokens: MAX_TOKENS,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify({ transcript }) },
          ],
        }),
      });
      return normalizeOrganized(parseContent(payload), transcript);
    },
  };
}

module.exports = {
  SYSTEM_PROMPT,
  REASONING_EFFORT,
  MAX_TOKENS,
  normalizeOrganized,
  normalizeDue,
  orderTodoSources,
  createQwenOrganizer,
};
