'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

function setup({ failSave = false } = {}) {
  const nodes = new Map();
  const calls = [];
  const downloads = [];
  const makeNode = () => ({
    value: '', textContent: '', checked: false, listeners: {},
    classList: { toggle() {} },
    addEventListener(name, cb) { this.listeners[name] = cb; },
    click() { downloads.push(this.download); },
    remove() {},
  });
  const document = {
    body: { appendChild() {} },
    createElement: makeNode,
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode());
      return nodes.get(id);
    },
    querySelectorAll: () => [],
  };
  async function fetch(url, options = {}) {
    if (url === '/api/mode') return { ok: true, text: async () => JSON.stringify({ mode: 'offline-demo' }) };
    calls.push({ url, method: options.method || 'GET', data: options.body && JSON.parse(options.body) });
    if (options.method === 'PUT') {
      const ok = !failSave;
      return { ok, status: ok ? 200 : 500, text: async () => JSON.stringify(ok ? {} : { message: '合成保存失败' }) };
    }
    return { ok: true, blob: async () => ({}) };
  }
  const browser = vm.createContext({ document, fetch, URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL() {} } });
  vm.runInContext(source, browser, { filename: 'public/app.js' });
  vm.runInContext(`
    session = { sessionId: "synthetic-session" };
    draftMinutes = { title: "原始标题", summary: "原始摘要", items: [] };
    draftTodos = [{ id: "t1", text: "合成任务" }];
    applySession = () => {};
  `, browser);
  function edit(id, value) {
    const node = document.getElementById(id);
    node.value = value;
    node.listeners.input?.({ target: node });
  }
  return { browser, calls, downloads, document, edit };
}

test('browser saves edited minutes title and summary', async () => {
  const app = setup();
  app.edit('minutes-title', '更正标题');
  app.edit('minutes-summary', '更正摘要');
  await app.browser.saveMinutes();
  assert.equal(app.calls[0].url, '/api/session/synthetic-session/minutes');
  assert.equal(app.calls[0].data.title, '更正标题');
  assert.equal(app.calls[0].data.summary, '更正摘要');
});

test('browser commits current drafts before fetching an export', async () => {
  const app = setup();
  app.edit('minutes-title', '直接导出前修改');
  await app.browser.doExport('markdown');
  assert.deepEqual(app.calls.map(x => [x.method, x.url]), [
    ['PUT', '/api/session/synthetic-session/minutes'],
    ['PUT', '/api/session/synthetic-session/todos'],
    ['GET', '/api/export/synthetic-session/markdown'],
  ]);
  assert.equal(app.calls[0].data.title, '直接导出前修改');
  assert.equal(app.downloads.length, 1);
});

test('browser does not download a stale export when saving fails', async () => {
  const app = setup({ failSave: true });
  await app.browser.doExport('markdown');
  assert.deepEqual(app.calls.map(x => x.method), ['PUT']);
  assert.equal(app.downloads.length, 0);
  assert.equal(app.document.getElementById('result-error').textContent, '合成保存失败');
});
