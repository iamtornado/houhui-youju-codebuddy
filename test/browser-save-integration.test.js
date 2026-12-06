'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { before, after, test } = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const { server } = require('../src/server');
const source = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const wav = fs.readFileSync(path.join(root, 'samples/demo-meeting.wav'));
let base;

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  server.closeIdleConnections();
  await new Promise((resolve) => server.close(resolve));
});

async function setup() {
  const upload = await fetch(base + '/api/upload?filename=demo-meeting.wav&format=wav', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: wav,
  });
  assert.equal(upload.status, 201);
  const initial = await upload.json();
  const nodes = new Map();
  const objects = new Map();
  const files = [];
  const document = {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, { textContent: '', checked: false, classList: { toggle() {} }, addEventListener() {} });
      return nodes.get(id);
    },
    querySelectorAll: () => [],
    body: { appendChild() {} },
    createElement: () => ({
      click() { files.push({ name: this.download, blob: objects.get(this.href) }); },
      remove() {},
    }),
  };
  const context = vm.createContext({
    document, initial,
    fetch: (relative, options) => fetch(base + relative, options),
    URL: {
      createObjectURL(blob) {
        const id = 'synthetic-object-' + objects.size;
        objects.set(id, blob);
        return id;
      },
      revokeObjectURL(id) { objects.delete(id); },
    },
  });
  vm.runInContext(source, context, { filename: 'public/app.js' });
  vm.runInContext(`
    renderAll = () => {};
    applySession(initial);
    draftMinutes.title = '整体验收标题 7B';
    draftMinutes.summary = '双面板手工核对摘要 7B';
    draftTodos[0].owner = '合成人员 7B';
  `, context);
  return { initial, context, files, document };
}

for (const save of [null, 'saveMinutes', 'saveTodos']) {
  test(`real HTTP and export preserve edits after ${save ?? 'no manual save'}`, async () => {
    const app = await setup();
    if (save) {
      await app.context[save]();
      assert.equal(app.document.getElementById('result-error').textContent, '');
      assert.equal(vm.runInContext('draftMinutes.title', app.context), '整体验收标题 7B');
      assert.equal(vm.runInContext('draftTodos[0].owner', app.context), '合成人员 7B');
      const session = await (await fetch(base + '/api/session/' + app.initial.sessionId)).json();
      assert.equal(session.minutes.title, save === 'saveMinutes' ? '整体验收标题 7B' : app.initial.minutes.title);
      assert.equal(session.todos[0].owner, save === 'saveTodos' ? '合成人员 7B' : app.initial.todos[0].owner);
    }
    for (const format of ['markdown', 'csv', 'svg']) {
      await app.context.doExport(format);
      assert.equal(app.document.getElementById('result-error').textContent, '', format);
    }
    const payloads = await Promise.all(app.files.map((x) => x.blob.text()));
    assert.equal(payloads.length, 3);
    assert.match(payloads[0], /整体验收标题 7B/);
    assert.match(payloads[0], /双面板手工核对摘要 7B/);
    assert.match(payloads[0], /合成人员 7B/);
    assert.match(payloads[1], /合成人员 7B/);
    assert.match(payloads[2], /<svg[\s>]/);
  });
}

test('browser uses observed mode in its title, badge and upload hint', async () => {
  const app = await setup();
  for (const [mode, label, hint] of [
    ['dual-model', '合成录音 · 真实模型转写与整理', '使用真实模型'],
    ['offline-demo', '合成测试音 · 预置结果', '预置结果，不调用真实模型'],
  ]) {
    app.context.showMode(mode);
    assert.equal(app.document.title, '会后有据 · ' + label);
    assert.equal(app.document.getElementById('mode-badge').textContent, label);
    assert.ok(app.document.getElementById('mode-hint').textContent.includes(hint));
  }
  await fetch(base + '/api/session/' + app.initial.sessionId, { method: 'DELETE' });
});
