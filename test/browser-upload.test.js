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
