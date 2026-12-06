'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { toMarkdown, toSvg, toCsv, renderExports } = require('../src/exporter');

const expected = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'samples', 'expected.json'), 'utf8')
);

function makeSession() {
  return {
    sample: { sha256: expected.pinnedWavSha256 },
    transcript: structuredClone(expected.transcript),
    minutes: structuredClone(expected.minutes),
    mindMap: structuredClone(expected.mindMap),
    todos: structuredClone(expected.todos),
  };
}

test('Markdown 包含纪要与转写，且不把提议写成决定', () => {
  const markdown = toMarkdown(makeSession());
  const decisions = markdown.split('## 决定\n')[1].split('## ')[0];
  const proposals = markdown.split('## 提议（未形成决定）\n')[1].split('## ')[0];
  assert.ok(decisions.includes('灰度发布推迟到周五'));
  assert.ok(!decisions.includes('客户新需求'));
  assert.ok(proposals.includes('客户新需求'));
  assert.ok(markdown.includes('## 转写'));
  assert.ok(markdown.includes('S1：'));
  assert.ok(markdown.includes('待确认'));
});

test('SVG 思维导图包含决定/议题/待办节点', () => {
  const svg = toSvg(makeSession());
  assert.ok(svg.includes('<svg'));
  assert.ok(svg.includes('决定'));
  assert.ok(svg.includes('议题'));
  assert.ok(svg.includes('待办'));
  assert.ok(!svg.includes('<script'));
});

test('CSV 包含待办并带 BOM，公式注入被中和', () => {
  const session = makeSession();
  session.todos[0].text = '=SUM(1+1)';
  const csv = toCsv(session);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes("'=SUM(1+1)"));
  assert.ok(csv.includes('待确认'));
});

test('导出结果反映编辑后的内容', () => {
  const session = makeSession();
  session.minutes.summary = '人工校对后的摘要';
  session.todos[0].owner = '人工填写负责人';
  const output = renderExports(session);
  assert.ok(output.markdown.includes('人工校对后的摘要'));
  assert.ok(output.markdown.includes('人工填写负责人'));
  assert.ok(output.csv.includes('人工填写负责人'));
});

test('Markdown distinguishes real models, preset output, and unknown mode', () => {
  for (const [mode, origin] of [
    ['dual-model', '合成录音 · 真实模型转写与整理'],
    ['offline-demo', '合成测试音 · 预置结果'],
    [undefined, '合成样例 · 处理方式未标明'],
  ]) {
    const session = { ...makeSession(), mode };
    assert.ok(toMarkdown(session).split('\n')[2].startsWith('> 来源：' + origin + '（SHA-256: ' + expected.pinnedWavSha256));
  }
});
