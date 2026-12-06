'use strict';

// Qwen 整理适配：把已归一化的转写片段整理为纪要、思维导图和行动项。
// 所有 sourceRefs 只能引用已存在的转写片段；不得编造来源或来源时间。

const { ModelDataError } = require('./moss-adapter');

const SYSTEM_PROMPT = "根据输入转写整理中文会议纪要，只输出一个 JSON 对象。以下是结构示例，不要照抄其内容或 ID：\n{\"title\":\"会议主题\",\"summary\":\"一句话概述\",\"todos\":[{\"text\":\"已明确承诺的任务\",\"owner\":\"待确认\",\"due\":\"待确认\",\"dueHint\":\"\",\"sourceRefs\":[\"t1\"],\"deferred\":false}],\"items\":[{\"kind\":\"topic\",\"text\":\"讨论内容\",\"sourceRefs\":[\"t1\"]}],\"mindMap\":{\"root\":\"会议主题\",\"nodes\":[{\"id\":\"n1\",\"parent\":\"root\",\"kind\":\"topic\",\"label\":\"议题\",\"sourceRefs\":[\"t1\"]}]}}\n根对象只允许 title、summary、todos、items、mindMap 五个字段。没有待办时输出 \"todos\":[]；不能省略字段。\n仅把已明确承诺或指派的未搁置事项放进 todos。待办 text 保留原话中的交付动作和对象，例如原话要求发出文件时，不要简化成只完成文件；原文未指明的交付对象不要补充。负责人或日期缺失填待确认。若截止时间被更改，due 写「截止日期更正为」加最终时间，sourceRefs 首位放支持最终时间的输入片段，随后可放旧提议片段。\nitems 的 kind：已决定用 decision，未决定提议用 proposal，其他用 topic。节点 kind 同样可用这三类，待办节点另可用 todo。\n思维导图只给 2 到 5 个简短节点，每个 id 唯一。为避免悬空节点，每个节点的 parent 均用 \"root\"。思维导图节点只能出现在 mindMap.nodes 内。\n所有 sourceRefs 只使用输入中确实存在的片段 ID；每条待办至少一个。使用简短表述，输出完整 JSON。";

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
      const raw = parseContent(payload);
      const organized = normalizeOrganized(raw, transcript);
      if (!Array.isArray(raw.todos) || !Array.isArray(raw.items) || !Array.isArray(raw.mindMap?.nodes)
          || !organized.minutes.summary || organized.minutes.items.length === 0 || organized.mindMap.nodes.length === 0) {
        throw new ModelDataError('BAD_STRUCTURE', '生成结果缺少有效摘要、纪要条目、思维导图或待办列表。');
      }
      return organized;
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
