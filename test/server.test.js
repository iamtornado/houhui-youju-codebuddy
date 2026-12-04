'use strict';

const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { server } = require('../src/server');

const SAMPLES = path.join(__dirname, '..', 'samples');
const WAV = fs.readFileSync(path.join(SAMPLES, 'demo-meeting.wav'));
const expected = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'expected.json'), 'utf8'));

let base;
const JSON_HEADERS = { 'Content-Type': 'application/json' };

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server.closeIdleConnections) server.closeIdleConnections();
  await new Promise((resolve) => server.close(resolve));
});

function upload(buffer, params = {}) {
  const query = new URLSearchParams({ filename: 'demo-meeting.wav', format: 'wav', ...params });
  return fetch(`${base}/api/upload?${query.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: buffer,
  });
}

async function uploadOk(params = {}) {
  const response = await upload(WAV, params);
  assert.equal(response.status, 201);
  return response.json();
}

test('健康检查与模式边界：无真实模型、无公网分享', async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.mode, 'offline-demo');
  const mode = await (await fetch(`${base}/api/mode`)).json();
  assert.equal(mode.realModelEnabled, false);
  assert.equal(mode.publicShareEnabled, false);
  assert.equal(mode.retentionPromise, false);
});

test('上传已登记合成样例得到四类产物', async () => {
  const session = await uploadOk();
  assert.equal(session.sample.sha256, expected.pinnedWavSha256);
  for (const name of ['upload', 'transcribe', 'organize', 'export']) {
    assert.equal(session.stages[name].state, 'succeeded', name);
  }
  assert.equal(session.transcript.length, 7);
  assert.equal(session.minutes.items.length, 4);
  assert.equal(session.mindMap.nodes.length, 7);
  assert.equal(session.todos.length, 3);
  assert.ok(session.todos.every((todo) => todo.owner === '待确认'));
});

test('未登记文件与文件头不符的文件被拒绝且不返回假结果', async () => {
  const tampered = Buffer.from(WAV);
  tampered[300] ^= 0xff;
  const unknown = await upload(tampered);
  assert.equal(unknown.status, 422);
  const unknownData = await unknown.json();
  assert.equal(unknownData.error, 'UNREGISTERED_SAMPLE');
  assert.equal(unknownData.session.transcript.length, 0);
  assert.equal(unknownData.session.todos.length, 0);

  const mismatch = await fetch(`${base}/api/upload?filename=a.mp3&format=mp3`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: WAV,
  });
  assert.equal(mismatch.status, 422);
  assert.equal((await mismatch.json()).error, 'MAGIC_MISMATCH');
});

test('失败阶段可见并可重试，重试不要求重复上传', async () => {
  const response = await upload(WAV, { failStage: 'transcribe' });
  assert.equal(response.status, 422);
  const failed = await response.json();
  assert.equal(failed.session.stages.upload.state, 'succeeded');
  assert.equal(failed.session.stages.transcribe.state, 'failed');
  assert.equal(failed.session.stages.organize.state, 'pending');
  const id = failed.session.sessionId;

  const retry = await fetch(`${base}/api/session/${id}/retry`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ stage: 'transcribe' }),
  });
  assert.equal(retry.status, 200);
  const done = await retry.json();
  for (const name of ['upload', 'transcribe', 'organize', 'export']) {
    assert.equal(done.stages[name].state, 'succeeded', name);
  }
  assert.equal(done.transcript.length, 7);
});

test('编辑、来源核对与导出端到端一致', async () => {
  const session = await uploadOk();
  const id = session.sessionId;

  await fetch(`${base}/api/session/${id}/minutes`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ title: '人工改过的标题', summary: '人工校对摘要' }),
  });
  await fetch(`${base}/api/session/${id}/todos`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      todos: [{
        id: 'd1',
        text: '新待办事项',
        owner: '待确认',
        due: '待确认',
        sourceRefs: ['t1'],
        sourceStatus: 'pending',
        done: false,
      }],
    }),
  });

  const markdown = await (await fetch(`${base}/api/export/${id}/markdown`)).text();
  assert.ok(markdown.includes('人工改过的标题'));
  assert.ok(markdown.includes('人工校对摘要'));
  assert.ok(markdown.includes('新待办事项'));
  const csv = await (await fetch(`${base}/api/export/${id}/csv`)).text();
  assert.ok(csv.includes('新待办事项'));
  const svg = await (await fetch(`${base}/api/export/${id}/svg`)).text();
  assert.ok(svg.includes('<svg'));

  const verified = await fetch(`${base}/api/session/${id}/source-status`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ target: 'transcript', id: 't1', status: 'verified' }),
  });
  assert.equal((await verified.json()).transcript[0].sourceStatus, 'verified');
  const markdownAfter = await (await fetch(`${base}/api/export/${id}/markdown`)).text();
  assert.ok(markdownAfter.includes('已核对'));
});

test('导出失败保留编辑内容，来源音频支持分段回听', async () => {
  const session = await uploadOk();
  const id = session.sessionId;
  await fetch(`${base}/api/session/${id}/minutes`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ title: '导出失败也要保留' }),
  });

  const failedExport = await fetch(`${base}/api/export/${id}/markdown?demoFail=1`);
  assert.equal(failedExport.status, 500);
  const data = await failedExport.json();
  assert.equal(data.session.stages.export.state, 'failed');
  assert.equal(data.session.minutes.title, '导出失败也要保留');

  const audio = await fetch(`${base}/api/audio/${id}`, { headers: { Range: 'bytes=0-99' } });
  assert.equal(audio.status, 206);
  assert.equal(audio.headers.get('content-type'), 'audio/wav');
  assert.equal((await audio.arrayBuffer()).byteLength, 100);
});

test('静态路径穿越被拒绝', async () => {
  const response = await fetch(`${base}/%2e%2e/src/server.js`);
  assert.notEqual(response.status, 200);
});
