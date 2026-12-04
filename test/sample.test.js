'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { SampleRegistry } = require('../src/registry');

const ROOT = path.join(__dirname, '..');
const SAMPLES = path.join(ROOT, 'samples');
const expected = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'expected.json'), 'utf8'));

test('合成样例可离线确定性复现', () => {
  const node = process.execPath;
  const result = spawnSync(node, [path.join(ROOT, 'scripts', 'generate-sample.js'), '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /一致/);
});

test('仅固定哈希的合成样例登记在清单中', () => {
  const registry = SampleRegistry.load(SAMPLES);
  const entry = registry.lookup(expected.pinnedWavSha256, 'wav');
  assert.ok(entry);
  assert.equal(entry.sampleId, expected.sampleId);
  assert.equal(registry.lookup('f'.repeat(64), 'wav'), null);
  assert.equal(registry.lookup(expected.pinnedWavSha256, 'mp3'), null);
});

test('样例内容满足决定/提议与待确认边界', () => {
  const decisions = expected.minutes.items.filter((item) => item.kind === 'decision');
  const proposals = expected.minutes.items.filter((item) => item.kind === 'proposal');
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].decided, true);
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].decided, false);
  assert.ok(expected.todos.every((todo) => todo.owner === '待确认'));
  assert.ok(expected.todos.every((todo) => todo.due === '待确认'));
  assert.equal(expected.transcript.length, 7);
});
