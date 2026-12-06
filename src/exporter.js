'use strict';

const {
  escapeMarkdown,
  escapeXml,
  escapeCsvCell,
} = require('./security');

const KIND_LABEL = Object.freeze({
  decision: '决定',
  proposal: '提议（未决定）',
  topic: '议题',
  todo: '待办',
});

function formatTime(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const mm = String(Math.floor(value / 60)).padStart(2, '0');
  const ss = String(value % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function statusLabel(status) {
  return status === 'verified' ? '已核对' : '待核对';
}

function sourceLabel(session, refs) {
  const list = (refs || [])
    .map((ref) => session.transcript.find((item) => item.id === ref))
    .filter(Boolean)
    .map((item) => `${item.speaker} ${formatTime(item.startSec)}-${formatTime(item.endSec)}`);
  return list.length ? list.join('、') : '来源待核对';
}

function sourceStatusOf(session, refs) {
  const list = (refs || [])
    .map((ref) => session.transcript.find((item) => item.id === ref))
    .filter(Boolean);
  if (!list.length) return 'pending';
  return list.every((item) => item.sourceStatus === 'verified') ? 'verified' : 'pending';
}

function toMarkdown(session) {
  const lines = [];
  const { minutes = {}, todos = [], transcript = [] } = session;
  lines.push(`# ${escapeMarkdown(minutes.title || '未命名纪要')}`);
  lines.push('');
  const origin = session.mode === 'dual-model'
    ? '合成录音 · 真实模型转写与整理'
    : session.mode === 'offline-demo'
      ? '合成测试音 · 预置结果'
      : '合成样例 · 处理方式未标明';
  lines.push(`> 来源：${origin}（SHA-256: ${escapeMarkdown(session.sample?.sha256 || '未知')}）。机器结果需人工核对。`);
  lines.push('');
  lines.push('## 纪要摘要');
  lines.push(escapeMarkdown(minutes.summary || '（空）'));
  lines.push('');

  const groups = [
    ['决定', (item) => item.kind === 'decision'],
    ['提议（未形成决定）', (item) => item.kind === 'proposal'],
    ['议题', (item) => item.kind === 'topic'],
  ];
  for (const [title, predicate] of groups) {
    lines.push(`## ${title}`);
    const items = (minutes.items || []).filter(predicate);
    if (!items.length) lines.push('- （无）');
    for (const item of items) {
      lines.push(
        `- ${escapeMarkdown(item.text)}（来源：${escapeMarkdown(sourceLabel(session, item.sourceRefs))}；核对：${statusLabel(sourceStatusOf(session, item.sourceRefs))}）`
      );
    }
    lines.push('');
  }

  lines.push('## 待办');
  lines.push('| 事项 | 负责人 | 日期 | 来源 | 核对 | 完成 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const todo of todos) {
    lines.push(
      `| ${escapeMarkdown(todo.text)} | ${escapeMarkdown(todo.owner)} | ${escapeMarkdown(todo.due)} | ${escapeMarkdown(sourceLabel(session, todo.sourceRefs))} | ${statusLabel(todo.sourceStatus)} | ${todo.done ? '是' : '否'} |`
    );
  }
  lines.push('');

  lines.push('## 转写');
  for (const item of transcript) {
    lines.push(
      `- [${formatTime(item.startSec)}-${formatTime(item.endSec)}] ${item.speaker}：${escapeMarkdown(item.text)}（${statusLabel(item.sourceStatus)}）`
    );
  }
  lines.push('');
  return lines.join('\n');
}

const KIND_COLOR = Object.freeze({
  topic: '#2563eb',
  decision: '#059669',
  proposal: '#d97706',
  todo: '#7c3aed',
});

function layoutMindMap(mindMap) {
  const positions = new Map();
  const childrenByParent = new Map();
  for (const node of mindMap.nodes || []) {
    const key = node.parentId || 'root';
    if (!childrenByParent.has(key)) childrenByParent.set(key, []);
    childrenByParent.get(key).push(node);
  }

  const root = mindMap.root || { id: 'root', label: '' };
  positions.set(root.id, { x: 600, y: 54, depth: 0 });
  const level1 = childrenByParent.get(root.id) || [];
  const span1 = 900 / Math.max(1, level1.length);

  level1.forEach((node, index) => {
    const x = 150 + index * span1 + span1 / 2;
    positions.set(node.id, { x, y: 166, depth: 1 });
    const children = childrenByParent.get(node.id) || [];
    const span2 = span1 / Math.max(1, children.length);
    children.forEach((child, childIndex) => {
      positions.set(child.id, {
        x: x - span1 / 2 + childIndex * span2 + span2 / 2,
        y: 278,
        depth: 2,
      });
    });
  });

  return { positions, childrenByParent, root };
}

function truncate(text, max = 16) {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function toSvg(session) {
  const mindMap = session.mindMap || { root: { id: 'root', label: '' }, nodes: [] };
  const { positions, childrenByParent, root } = layoutMindMap(mindMap);
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="380" viewBox="0 0 1200 380" role="img">',
    '<title>会后有据 - 思维导图</title>',
    '<rect width="1200" height="380" fill="#f8fafc"/>',
  ];

  const drawNode = (node) => {
    const pos = positions.get(node.id);
    if (!pos) return;
    const parentPos = positions.get(node.parentId || 'root');
    if (parentPos) {
      parts.push(
        `<line x1="${parentPos.x}" y1="${parentPos.y + 24}" x2="${pos.x}" y2="${pos.y - 24}" stroke="#94a3b8" stroke-width="2"/>`
      );
    }
    const color = KIND_COLOR[node.kind] || '#475569';
    const label = node.id === root.id ? root.label : node.label;
    const width = Math.max(120, Math.min(220, String(label || '').length * 14 + 32));
    parts.push(
      `<rect x="${pos.x - width / 2}" y="${pos.y - 24}" width="${width}" height="48" rx="8" fill="#ffffff" stroke="${color}" stroke-width="2"/>`
    );
    parts.push(
      `<text x="${pos.x}" y="${pos.y + 5}" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#0f172a">${escapeXml(truncate(label))}</text>`
    );
    if (node.kind) {
      parts.push(
        `<text x="${pos.x}" y="${pos.y + 42}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="${color}">${escapeXml(KIND_LABEL[node.kind] || node.kind)}</text>`
      );
    }
    for (const child of childrenByParent.get(node.id) || []) drawNode(child);
  };

  parts.push(
    `<rect x="${root.x - 150}" y="30" width="300" height="48" rx="8" fill="#0f172a"/>`
  );
  parts.push(
    `<text x="${root.x}" y="61" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="bold" fill="#ffffff">${escapeXml(truncate(root.label, 20))}</text>`
  );
  for (const child of childrenByParent.get(root.id) || []) drawNode(child);
  parts.push('</svg>');
  return parts.join('\n');
}

function toCsv(session) {
  const header = ['ID', '待办事项', '负责人', '负责人状态', '日期', '来源时间', '来源核对', '完成'];
  const rows = [header.map(escapeCsvCell).join(',')];
  for (const todo of session.todos || []) {
    rows.push(
      [
        todo.id,
        todo.text,
        todo.owner,
        todo.ownerStatus === 'confirmed' ? '已确认' : '待确认',
        todo.due,
        sourceLabel(session, todo.sourceRefs),
        statusLabel(todo.sourceStatus),
        todo.done ? '是' : '否',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

function renderExports(session) {
  return {
    markdown: toMarkdown(session),
    svg: toSvg(session),
    csv: toCsv(session),
  };
}

module.exports = {
  formatTime,
  statusLabel,
  sourceLabel,
  sourceStatusOf,
  toMarkdown,
  toSvg,
  toCsv,
  renderExports,
};
