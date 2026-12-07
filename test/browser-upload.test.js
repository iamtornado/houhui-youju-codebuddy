'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

function openApp(status, body) {
  const nodes = new Map();
  const makeNode = () => ({
    textContent: '',
    checked: false,
    classList: { toggle() {} },
    addEventListener() {},
    appendChild() {},
  });
  const document = {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode());
      return nodes.get(id);
    },
    createElement: makeNode,
    querySelectorAll: () => [],
  };
  class XMLHttpRequest {
    constructor() { this.upload = {}; }
    open(method, url) {
      assert.equal(method, 'POST');
      assert.match(url, /^\/api\/upload\?filename=demo\.wav&format=wav&failStage=$/);
    }
    send(file) {
      assert.equal(file.name, 'demo.wav');
      this.status = status;
      this.responseText = JSON.stringify(body);
      this.onload();
    }
  }
  const browser = vm.createContext({ document, URLSearchParams, XMLHttpRequest });
  vm.runInContext(source, browser, { filename: 'public/app.js' });
  return () => browser.uploadFile({ name: 'demo.wav' });
}

test('browser upload resolves with the created session instead of undefined', async () => {
  const session = { sessionId: 'synthetic-session', minutes: { title: '合成会议' }, todos: [] };
  assert.deepEqual(JSON.parse(JSON.stringify((await openApp(201, session)()) ?? null)), session);
});

test('browser upload retains staged failure details for retry', async () => {
  const body = { error: 'DEMO_FAILURE', message: '合成失败', session: { sessionId: 'synthetic-session' } };
  await assert.rejects(openApp(422, body), (error) => {
    assert.equal(error.message, body.message);
    assert.equal(error.data.session.sessionId, body.session.sessionId);
    return true;
  });
});

function openUploadFlow(status, body, retryResult) {
  const nodes = new Map();
  const makeNode = () => ({
    textContent: '', checked: false, files: [{ name: 'demo.wav' }],
    classList: { toggle() {} }, addEventListener() {},
    appendChild(child) { this.lastChild = child; },
  });
  const document = {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode());
      return nodes.get(id);
    },
    createElement: makeNode,
    querySelectorAll: () => [],
  };
  class XMLHttpRequest {
    constructor() { this.upload = {}; }
    open() {}
    send() {
      this.upload.onprogress({ lengthComputable: true, loaded: 1, total: 1 });
      this.status = status;
      this.responseText = JSON.stringify(body);
      this.onload();
    }
  }
  const browser = vm.createContext({
    document, URLSearchParams, XMLHttpRequest,
    fetch: async (path, options) => {
      assert.equal(path, '/api/session/demo/retry');
      assert.deepEqual(JSON.parse(options.body), { stage: 'upload' });
      return {ok: true, text: async () => JSON.stringify(retryResult)};
    },
  });
  vm.runInContext(source, browser, { filename: 'public/app.js' });
  vm.runInContext('renderAll = () => {}', browser);
  return { browser, document };
}

test('upload retry clears the stale failure and displays completion', async () => {
  const failed = { sessionId: 'demo', minutes: {}, todos: [], stages: { upload: { state: 'failed' } } };
  const succeeded = {...failed, stages: { upload: { state: 'succeeded' } }};
  const {browser, document} = openUploadFlow(422, {message: '模拟上传失败', session: failed}, succeeded);
  await browser.handleUploadClick();
  assert.equal(document.getElementById('upload-error').textContent, '模拟上传失败');
  await browser.retryStage('upload');
  assert.equal(document.getElementById('upload-error').textContent, '');
  assert.match(document.getElementById('upload-card').lastChild.textContent, /^上传完成/);
});

test('downstream failure does not mark an accepted upload as unfinished', async () => {
  const session = { sessionId: 'demo', minutes: {}, todos: [], stages: {
    upload: { state: 'succeeded' }, transcribe: { state: 'failed' },
  }};
  const {browser, document} = openUploadFlow(422, {message: '模拟转写失败', session});
  await browser.handleUploadClick();
  assert.equal(document.getElementById('upload-error').textContent, '');
  assert.match(document.getElementById('upload-card').lastChild.textContent, /^上传完成/);
});
