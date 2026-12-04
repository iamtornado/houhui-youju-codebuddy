'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { validateUpload } = require('../src/security');
const { SampleRegistry } = require('../src/registry');
const { createAdapter } = require('../src/model-adapter');
const { createStages, runFrom, canRetry, resetFrom } = require('../src/pipeline');
const { renderExports } = require('../src/exporter');

const SAMPLES = path.join(__dirname, '..', 'samples');
const WAV = fs.readFileSync(path.join(SAMPLES, 'demo-meeting.wav'));
const registry = SampleRegistry.load(SAMPLES);
const expected = registry.expected;
const adapter = createAdapter({
  mode: 'offline-demo',
  sampleId: expected.sampleId,
  expected,
});
const deps = { validateUpload, registry, adapter, renderExports };

function makeSession(buffer = WAV, demoFailStages = []) {
  return {
    sessionId: 'a'.repeat(32),
    sample: null,
    stages: createStages(),
    transcript: [],
    minutes: {},
    mindMap: {},
    todos: [],
    artifacts: {
      uploadBuffer: buffer,
      filename: 'demo-meeting.wav',
      declaredFormat: 'wav',
      demoFailStages,
      exports: null,
    },
  };
}

test('失败阶段可定位，重试只从失败阶段继续', async () => {
  const session = makeSession(WAV, ['transcribe']);
  await assert.rejects(() => runFrom(session, 'upload', deps));
  assert.equal(session.stages.upload.state, 'succeeded');
  assert.equal(session.stages.transcribe.state, 'failed');
  assert.equal(session.stages.organize.state, 'pending');
  assert.equal(canRetry(session, 'transcribe').ok, true);
  assert.equal(canRetry(session, 'upload').ok, false);

  resetFrom(session, 'transcribe');
  await runFrom(session, 'transcribe', deps);
  for (const name of ['upload', 'transcribe', 'organize', 'export']) {
    assert.equal(session.stages[name].state, 'succeeded', name);
  }
  assert.equal(session.transcript.length, 7);
  assert.equal(session.todos.length, 3);
});

test('被篡改的文件不命中样例身份，不产生任何结果', async () => {
  const tampered = Buffer.from(WAV);
  tampered[200] ^= 0xff;
  const session = makeSession(tampered);
  await assert.rejects(
    () => runFrom(session, 'upload', deps),
    (error) => error.code === 'UNREGISTERED_SAMPLE'
  );
  assert.equal(session.stages.upload.state, 'failed');
  assert.equal(session.transcript.length, 0);
  assert.equal(session.minutes.title, undefined);
});

test('导出阶段失败注入与重试不丢失编辑内容', async () => {
  const session = makeSession();
  await runFrom(session, 'upload', deps);
  session.minutes.title = '人工改过的标题';
  session.stages.export.state = 'failed';
  session.stages.export.error = '手动模拟的导出失败';
  assert.equal(canRetry(session, 'export').ok, true);
  await runFrom(session, 'export', deps);
  assert.equal(session.stages.export.state, 'succeeded');
  assert.equal(session.minutes.title, '人工改过的标题');
  assert.ok(session.artifacts.exports.markdown.includes('人工改过的标题'));
});
