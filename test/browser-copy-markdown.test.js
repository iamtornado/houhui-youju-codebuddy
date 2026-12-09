'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { after, before, test } = require('node:test');
const vm = require('node:vm');

const { server } = require('../src/server');
const root = path.join(__dirname, '..');
const source = readFileSync(path.join(root, 'public/app.js'), 'utf8');
const html = readFileSync(path.join(root, 'public/index.html'), 'utf8');
const wav = readFileSync(path.join(root, 'samples/demo-meeting.wav'));
let base;

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  server.closeIdleConnections();
  await new Promise((resolve) => server.close(resolve));
});

function makeNode() {
  return {
    value: '', textContent: '', checked: false, disabled: false,
    listeners: {},
    classList: { toggle() {} },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    appendChild() {},
    click() {},
    remove() {},
  };
}

function setup({
  markdown = '# 已保存纪要\n\n已保存摘要\n',
  exportResponse = null,
  clipboardError = null,
  fetchError = null,
} = {}) {
  const nodes = new Map();
  const calls = [];
  const written = [];
  const document = {
    body: makeNode(),
    createElement: makeNode,
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode());
      return nodes.get(id);
    },
    querySelectorAll: () => [],
  };
  async function fetch(url, options = {}) {
    calls.push({ url, method: options.method || 'GET' });
    if (url === '/api/mode') {
      return { ok: true, text: async () => JSON.stringify({ mode: 'offline-demo' }) };
    }
    if (fetchError) throw fetchError;
    if (exportResponse) return exportResponse;
    return { ok: true, text: async () => markdown };
  }
  const navigator = {
    clipboard: {
      async writeText(text) {
        if (clipboardError) throw clipboardError;
        written.push(text);
      },
    },
  };
  const browser = vm.createContext({
    document, fetch, navigator,
    URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL() {} },
  });
  vm.runInContext(source, browser, { filename: 'public/app.js' });
  vm.runInContext(`
    renderAll = () => {};
    applySession({
      sessionId: 'saved-session-1234',
      mode: 'offline-demo',
      minutes: { title: '已保存标题', summary: '已保存摘要', items: [] },
      todos: [{ id: 't1', text: '已保存待办', owner: '甲', due: '明天', sourceRefs: [], sourceStatus: 'pending', done: false }],
      transcript: [],
    });
  `, browser);
  return {
    browser, document, calls, written, markdown,
    status: () => document.getElementById('copy-markdown-status').textContent,
    clickCopy: () => document.getElementById('copy-markdown').listeners.click(),
  };
}

function exportCalls(app) {
  return app.calls.filter((call) => call.url !== '/api/mode');
}

test('copy status is exposed as an accessible live region', () => {
  const tag = html.match(/<p\b[^>]*id="copy-markdown-status"[^>]*>/)?.[0];
  assert.ok(tag, '未找到复制状态元素');
  assert.match(tag, /role="status"/);
  assert.match(tag, /aria-live="polite"/);
});

test('button copies the saved Markdown export and announces success accessibly', async () => {
  const app = setup();
  await app.clickCopy();

  assert.deepEqual(exportCalls(app), [
    { url: '/api/export/saved-session-1234/markdown', method: 'GET' },
  ]);
  assert.deepEqual(app.written, [app.markdown]);
  assert.match(app.status(), /Markdown 已复制.*钉钉/);
  assert.equal(app.document.getElementById('copy-markdown').disabled, false);
});

test('unsaved minutes block copying without fetching or writing a stale export', async () => {
  const app = setup();
  vm.runInContext("draftMinutes.title = '未保存标题'", app.browser);

  await app.clickCopy();

  assert.deepEqual(exportCalls(app), []);
  assert.deepEqual(app.written, []);
  assert.match(app.status(), /未保存.*请先保存/);
});

test('unsaved todos block copying because the Markdown export includes them', async () => {
  const app = setup();
  vm.runInContext("draftTodos[0].text = '未保存待办'", app.browser);

  await app.clickCopy();

  assert.deepEqual(exportCalls(app), []);
  assert.deepEqual(app.written, []);
  assert.match(app.status(), /请先保存/);
});

test('a failed export is reported without claiming the copy succeeded', async () => {
  const app = setup({
    exportResponse: {
      ok: false,
      status: 500,
      json: async () => ({ message: '演示注入的导出失败；已编辑内容已保留，可重新导出。' }),
    },
  });

  await app.clickCopy();

  assert.deepEqual(app.written, []);
  assert.match(app.status(), /导出失败/);
  assert.doesNotMatch(app.status(), /已复制/);
});

test('an unreadable export body is reported without touching the clipboard', async () => {
  const app = setup({
    exportResponse: {
      ok: true,
      text: async () => { throw new Error('body stream broken'); },
    },
  });

  await app.clickCopy();

  assert.deepEqual(app.written, []);
  assert.match(app.status(), /无法读取 Markdown 导出内容/);
  assert.doesNotMatch(app.status(), /已复制/);
});

test('a clipboard write failure is reported without claiming success', async () => {
  const app = setup({ clipboardError: new Error('权限拒绝') });

  await app.clickCopy();

  assert.deepEqual(app.written, []);
  assert.match(app.status(), /写入剪贴板失败.*权限拒绝/);
  assert.doesNotMatch(app.status(), /已复制/);
});

async function openRealApp() {
  const upload = await fetch(base + '/api/upload?filename=demo-meeting.wav&format=wav', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: wav,
  });
  assert.equal(upload.status, 201);
  const initial = await upload.json();
  const nodes = new Map();
  const written = [];
  const document = {
    body: makeNode(),
    createElement: makeNode,
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode());
      return nodes.get(id);
    },
    querySelectorAll: () => [],
  };
  const context = vm.createContext({
    document, initial,
    fetch: async (relative, options) => fetch(base + relative, options),
    navigator: {
      clipboard: {
        async writeText(text) { written.push(text); },
      },
    },
    URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL() {} },
  });
  vm.runInContext(source, context, { filename: 'public/app.js' });
  vm.runInContext('renderAll = () => {}; applySession(initial);', context);
  return { initial, context, document, written };
}

test('real HTTP copy is byte-for-byte identical to the Markdown export', async () => {
  const app = await openRealApp();
  try {
    vm.runInContext(`
      draftMinutes.title = '钉钉复制标题';
      draftMinutes.summary = '钉钉复制摘要';
    `, app.context);
    await app.context.saveMinutes();

    await app.document.getElementById('copy-markdown').listeners.click();

    const exported = await (await fetch(
      base + `/api/export/${app.initial.sessionId}/markdown`
    )).text();
    assert.equal(app.written.length, 1);
    assert.equal(app.written[0], exported);
    assert.match(app.document.getElementById('copy-markdown-status').textContent, /已复制.*钉钉/);
  } finally {
    await fetch(base + `/api/session/${app.initial.sessionId}`, { method: 'DELETE' });
  }
});
