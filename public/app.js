'use strict';

const $ = (id) => document.getElementById(id);
let session = null;
let draftMinutes = null;
let draftTodos = null;
let uploadStatus = null;

const STATE_LABEL = {
  pending: '待处理',
  running: '进行中',
  succeeded: '已完成',
  failed: '失败',
};
const STAGE_NAME = {
  upload: '上传',
  transcribe: '转写',
  organize: '整理',
  export: '导出',
};

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function formatTime(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function setError(element, message) {
  element.textContent = message || '';
  element.classList.toggle('hidden', !message);
}

function setCopyStatus(message) {
  const status = $('copy-markdown-status');
  if (status) status.textContent = message || '';
}

function setUploadStatus(message) {
  if (!uploadStatus) {
    uploadStatus = make('p', 'hint');
    $('upload-card').appendChild(uploadStatus);
  }
  uploadStatus.textContent = message || '';
}

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: 'BAD_RESPONSE', message: '服务端返回了非 JSON 内容。' };
  }
  if (!response.ok) {
    const error = new Error(data.message || `请求失败（${response.status}）`);
    error.data = data;
    error.status = response.status;
    throw error;
  }
  return data;
}


function showMode(mode) {
  const real = mode === 'dual-model';
  if (!real && mode !== 'offline-demo') return;
  const label = real ? '合成录音 · 真实模型转写与整理' : '合成测试音 · 预置结果';
  const badge = $('mode-badge');
  const hint = $('mode-hint');
  if (badge) badge.textContent = label;
  if (hint) hint.textContent = real
    ? '只接受已登记的合成 WAV / MP3 / M4A；使用真实模型转写与整理。请勿上传员工或客户录音。'
    : '只接受已登记的合成 WAV / MP3 / M4A；页面显示预置结果，不调用真实模型。';
  document.title = '会后有据 · ' + label;
}

async function loadMode() {
  try {
    const config = await api('/api/mode');
    if (!session) showMode(config.mode);
  } catch {
    // Keep the neutral default if the mode endpoint is unreachable.
  }
}

function renderStages(activeSession) {
  const container = $('stages');
  container.replaceChildren();
  for (const name of ['upload', 'transcribe', 'organize', 'export']) {
    const stage = activeSession.stages[name];
    const box = make('div', 'stage');
    box.appendChild(make('div', 'stage-name', STAGE_NAME[name]));
    box.appendChild(make('div', `stage-state state-${stage.state}`, STATE_LABEL[stage.state] || stage.state));
    const bar = make('div', 'stage-progress');
    const fill = make('i');
    fill.style.width = `${Math.max(0, Math.min(100, stage.progress || 0))}%`;
    bar.appendChild(fill);
    box.appendChild(bar);
    if (stage.error) box.appendChild(make('div', 'hint', stage.error));
    if (stage.state === 'failed') {
      const retry = make('button', 'secondary', `重试${STAGE_NAME[name]}`);
      retry.type = 'button';
      retry.addEventListener('click', () => retryStage(name));
      box.appendChild(retry);
    }
    container.appendChild(box);
  }
}

function sourceButton(refs, label, onclick) {
  if (!refs || !refs.length) {
    const span = make('span', 'tag', '来源待核对');
    return span;
  }
  const times = refs
    .map((ref) => session.transcript.find((item) => item.id === ref))
    .filter(Boolean)
    .map((item) => `${item.speaker} ${formatTime(item.startSec)}-${formatTime(item.endSec)}`)
    .join('、');
  const button = make('button', 'source-button', times || '来源待核对');
  button.type = 'button';
  button.title = '点击回听来源片段';
  button.addEventListener('click', () => {
    const first = refs.map((ref) => session.transcript.find((item) => item.id === ref)).find(Boolean);
    if (first) {
      $('audio-source-label').textContent = `${label} · 来源 ${formatTime(first.startSec)}`;
      playSource(first.startSec);
    }
    if (onclick) onclick();
  });
  return button;
}

function playSource(seconds) {
  const player = $('audio-player');
  player.currentTime = Number(seconds) || 0;
  const playPromise = player.play();
  if (playPromise && typeof playPromise.catch === 'function') {
    playPromise.catch(() => {
      $('audio-source-label').textContent = '浏览器阻止自动播放，请点击播放按钮。';
    });
  }
}

function sourceVerified(refs) {
  const items = (refs || [])
    .map((ref) => session.transcript.find((item) => item.id === ref))
    .filter(Boolean);
  return items.length > 0 && items.every((item) => item.sourceStatus === 'verified');
}

function verifyButton(target, id, verified) {
  const button = make('button', `verify-button${verified ? ' verify-on' : ''}`, verified ? '已核对' : '待核对');
  button.type = 'button';
  button.addEventListener('click', () => setSourceStatus(target, id, !verified));
  return button;
}

function renderTranscript() {
  const list = $('transcript-list');
  list.replaceChildren();
  for (const item of session.transcript) {
    const row = make('div', 'item');
    const head = make('div', 'item-head');
    head.appendChild(make('span', 'tag', item.speaker));
    head.appendChild(sourceButton([item.id], '转写条目', null));
    head.appendChild(verifyButton('transcript', item.id, item.sourceStatus === 'verified'));
    row.appendChild(head);
    row.appendChild(make('div', 'item-text', item.text));
    list.appendChild(row);
  }
}

function renderMinutes() {
  $('minutes-title').value = draftMinutes.title || '';
  $('minutes-summary').value = draftMinutes.summary || '';
  const list = $('minutes-items');
  list.replaceChildren();

  draftMinutes.items.forEach((item, index) => {
    const row = make('div', 'item');
    const head = make('div', 'item-head');
    const select = make('select', 'text-input small');
    for (const [value, label] of [['topic', '议题'], ['decision', '决定'], ['proposal', '提议（未决定）']]) {
      const option = make('option', null, label);
      option.value = value;
      select.appendChild(option);
    }
    select.value = item.kind;
    select.addEventListener('change', () => {
      item.kind = select.value;
      item.decided = item.kind === 'decision' && item.decided;
      tag.textContent = labelKind(item.kind);
      tag.className = `tag tag-${item.kind}`;
    });
    head.appendChild(select);
    const tag = make('span', `tag tag-${item.kind}`, labelKind(item.kind));
    head.appendChild(tag);
    head.appendChild(sourceButton(item.sourceRefs || [], '纪要条目', null));
    head.appendChild(verifyButton('minutes', item.id, sourceVerified(item.sourceRefs)));
    const remove = make('button', 'verify-button', '删除');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      draftMinutes.items.splice(index, 1);
      renderMinutes();
    });
    head.appendChild(remove);
    row.appendChild(head);

    const input = make('input', 'text-input');
    input.type = 'text';
    input.maxLength = 500;
    input.value = item.text || '';
    input.addEventListener('input', () => { item.text = input.value; });
    row.appendChild(input);
    list.appendChild(row);
  });
}

function labelKind(kind) {
  return { decision: '决定', proposal: '提议（未决定）', topic: '议题' }[kind] || '议题';
}

function renderMindMap() {
  $('mindmap-image').src = `/api/export/${session.sessionId}/svg`;
}

function renderTodos() {
  const list = $('todo-list');
  list.replaceChildren();
  draftTodos.forEach((todo, index) => {
    const row = make('div', 'item');
    const head = make('div', 'item-head');
    head.appendChild(make('span', 'tag tag-todo', `待办 ${index + 1}`));
    head.appendChild(sourceButton(todo.sourceRefs || [], '待办来源', null));
    head.appendChild(verifyButton('todo', todo.id, todo.sourceStatus === 'verified'));
    const remove = make('button', 'verify-button', '删除');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      draftTodos.splice(index, 1);
      renderTodos();
    });
    head.appendChild(remove);
    row.appendChild(head);

    const grid = make('div', 'todo-grid');
    const fields = [
      ['事项', todo.text, 500, (v) => { todo.text = v; }],
      ['负责人', todo.owner, 100, (v) => { todo.owner = v; }],
      ['日期', todo.due, 100, (v) => { todo.due = v; }],
    ];
    for (const [placeholder, value, max, onChange] of fields) {
      const input = make('input', 'text-input');
      input.type = 'text';
      input.placeholder = placeholder;
      input.maxLength = max;
      input.value = value || '';
      input.addEventListener('input', () => onChange(input.value));
      grid.appendChild(input);
    }
    const doneLabel = make('label', 'checkbox-line');
    doneLabel.style.marginTop = '0';
    const done = make('input');
    done.type = 'checkbox';
    done.checked = Boolean(todo.done);
    done.addEventListener('change', () => { todo.done = done.checked; });
    doneLabel.appendChild(done);
    doneLabel.appendChild(document.createTextNode(' 完成'));
    grid.appendChild(doneLabel);
    row.appendChild(grid);
    list.appendChild(row);
  });
}

function renderAll() {
  if (!session) return;
  showMode(session.mode);
  $('results').classList.remove('hidden');
  $('pipeline-card').classList.remove('hidden');
  $('audio-player').src = `/api/audio/${session.sessionId}`;
  renderStages(session);
  renderTranscript();
  renderMinutes();
  renderMindMap();
  renderTodos();
  $('mindmap-image').onerror = () => setError($('result-error'), '思维导图加载失败，可尝试重新导出。');
}

function collectFailStages() {
  return ['upload', 'transcribe', 'organize']
    .filter((name) => $(`fail-${name}`).checked)
    .join(',');
}

async function uploadFile(file) {
  setError($('upload-error'), '');
  setUploadStatus('准备上传…');
  const format = file.name.toLowerCase().split('.').pop();
  const query = new URLSearchParams({
    filename: file.name,
    format,
    failStage: collectFailStages(),
  });

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/upload?${query.toString()}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        setUploadStatus(`上传中 ${Math.floor((event.loaded / event.total) * 100)}%`);
      }
    };
    xhr.onload = () => {
      let data;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
      } else {
        const error = new Error(data.message || '上传失败。');
        error.data = data;
        reject(error);
      }
    };
    xhr.onerror = () => reject(new Error('网络或连接中断，上传失败。'));
    xhr.send(file);
  });
}

function applySession(next, { keepMinutes = false, keepTodos = false } = {}) {
  session = next;
  if (!keepMinutes) draftMinutes = JSON.parse(JSON.stringify(session.minutes));
  if (!keepTodos) draftTodos = JSON.parse(JSON.stringify(session.todos));
  renderAll();
}

async function handleUploadClick() {
  const file = $('file-input').files[0];
  if (!file) {
    setError($('upload-error'), '请先选择一个 WAV / MP3 / M4A 文件。');
    return;
  }
  $('upload-button').disabled = true;
  try {
    const data = await uploadFile(file);
    setUploadStatus('上传完成，已进入结果页。');
    applySession(data);
    if (data.stages.upload.state !== 'succeeded') {
      setError($('upload-error'), data.stages.upload.error || '上传未成功。');
    }
  } catch (error) {
    const failedSession = error.data && error.data.session;
    if (failedSession) applySession(failedSession);
    if (failedSession?.stages?.upload?.state === 'succeeded') {
      setError($('upload-error'), '');
      setUploadStatus('上传完成，已进入结果页。');
    } else {
      setError($('upload-error'), error.message);
      setUploadStatus('上传未完成，请修正后重试。');
    }
  } finally {
    $('upload-button').disabled = false;
  }
}

async function retryStage(stage) {
  if (!session) return;
  const id = session.sessionId;
  setError($('result-error'), '');
  if (stage === 'upload') {
    setError($('upload-error'), '');
    setUploadStatus('正在重试上传…');
  }
  try {
    const data = await api(`/api/session/${id}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage }),
    });
    if (session?.sessionId !== id) return;
    applySession(data);
    if (stage === 'upload' && data.stages.upload.state === 'succeeded') {
      setUploadStatus('上传完成，已进入结果页。');
    }
  } catch (error) {
    if (session?.sessionId !== id) return;
    if (error.data && error.data.session) applySession(error.data.session);
    if (stage === 'upload') {
      if (error.data?.session?.stages?.upload?.state === 'succeeded') {
        setUploadStatus('上传完成，已进入结果页。');
      } else {
        setError($('upload-error'), error.message);
        setUploadStatus('上传未完成，请修正后重试。');
      }
    }
    setError($('result-error'), error.message);
  }
}

function panelBody(panel) {
  return JSON.stringify(panel === 'minutes' ? draftMinutes : { todos: draftTodos });
}

function savedPanelBody(panel) {
  return JSON.stringify(panel === 'minutes' ? session.minutes : { todos: session.todos });
}

function hasUnsavedChanges() {
  if (!session) return false;
  return panelBody('minutes') !== savedPanelBody('minutes')
    || panelBody('todos') !== savedPanelBody('todos');
}

async function savePanel(panel) {
  if (!session) return;
  const id = session.sessionId;
  const body = panelBody(panel);
  try {
    const data = await api(`/api/session/${id}/${panel}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    if (session?.sessionId !== id) return;
    // The response refreshes the saved panel only, and must not erase edits
    // made while saving or the unsaved draft in the other panel.
    const changedWhileSaving = panelBody(panel) !== body;
    applySession(data, {
      keepMinutes: panel !== 'minutes' || changedWhileSaving,
      keepTodos: panel !== 'todos' || changedWhileSaving,
    });
    setError($('result-error'), '');
  } catch (error) {
    if (session?.sessionId === id) setError($('result-error'), error.message);
  }
}

async function saveMinutes() {
  await savePanel('minutes');
}

async function saveTodos() {
  await savePanel('todos');
}

function draftSnapshot() {
  return {
    sessionId: session.sessionId,
    minutes: panelBody('minutes'),
    todos: panelBody('todos'),
  };
}

function currentSnapshot(snapshot) {
  return session?.sessionId === snapshot.sessionId;
}

function applyDraftResponse(data, snapshot) {
  if (!currentSnapshot(snapshot) || data.sessionId !== snapshot.sessionId) return;
  const keepMinutes = panelBody('minutes') !== snapshot.minutes;
  const keepTodos = panelBody('todos') !== snapshot.todos;
  if (keepTodos) {
    // Merge the server-owned status without replacing text, dates or local deletions.
    const statuses = new Map(data.todos.map((todo) => [todo.id, todo.sourceStatus]));
    for (const todo of draftTodos) {
      if (statuses.has(todo.id)) todo.sourceStatus = statuses.get(todo.id);
    }
  }
  applySession(data, { keepMinutes, keepTodos });
}

async function persistDrafts(snapshot) {
  for (const panel of ['minutes', 'todos']) {
    if (!currentSnapshot(snapshot)) return false;
    await api(`/api/session/${snapshot.sessionId}/${panel}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: snapshot[panel],
    });
  }
  return currentSnapshot(snapshot);
}

async function setSourceStatus(target, id, verified) {
  if (!session) return;
  const snapshot = draftSnapshot();
  try {
    if (!await persistDrafts(snapshot)) return;
    const data = await api(`/api/session/${snapshot.sessionId}/source-status`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, id, status: verified ? 'verified' : 'pending' }),
    });
    if (!currentSnapshot(snapshot)) return;
    applyDraftResponse(data, snapshot);
    setError($('result-error'), '');
  } catch (error) {
    if (currentSnapshot(snapshot)) setError($('result-error'), error.message);
  }
}

async function copyMarkdown() {
  if (!session) return;
  const snapshot = draftSnapshot();
  const unsavedMessage = '检测到未保存的修改，请先保存纪要或待办，再复制 Markdown。';
  if (hasUnsavedChanges()) {
    setCopyStatus(unsavedMessage);
    return;
  }

  const button = $('copy-markdown');
  if (button) button.disabled = true;
  setCopyStatus('正在读取 Markdown…');
  try {
    const response = await fetch(`/api/export/${snapshot.sessionId}/markdown`);
    if (!currentSnapshot(snapshot)) return;
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      if (!currentSnapshot(snapshot)) return;
      if (data.session) applyDraftResponse(data.session, snapshot);
      setCopyStatus(data.message || 'Markdown 导出读取失败，请重试。');
      return;
    }
    if (typeof response.text !== 'function') {
      setCopyStatus('Markdown 导出读取失败，请重试。');
      return;
    }
    let markdown;
    try {
      markdown = await response.text();
    } catch {
      setCopyStatus('无法读取 Markdown 导出内容，请重试。');
      return;
    }
    if (!currentSnapshot(snapshot)) return;
    if (!markdown) {
      setCopyStatus('Markdown 导出内容为空，请重新导出后再复制。');
      return;
    }
    if (hasUnsavedChanges()) {
      setCopyStatus('复制期间出现未保存的修改，请先保存纪要或待办，再复制 Markdown。');
      return;
    }
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      setCopyStatus('当前浏览器不支持写入剪贴板，请手动下载 Markdown 后复制。');
      return;
    }
    try {
      await navigator.clipboard.writeText(markdown);
    } catch (error) {
      setCopyStatus(`写入剪贴板失败：${error?.message || '请检查浏览器权限后重试。'}`);
      return;
    }
    if (!currentSnapshot(snapshot)) return;
    setCopyStatus('Markdown 已复制，可粘贴到钉钉。');
  } catch (error) {
    if (currentSnapshot(snapshot)) {
      setCopyStatus(`复制 Markdown 失败：${error?.message || '请重试。'}`);
    }
  } finally {
    if (button && currentSnapshot(snapshot)) button.disabled = false;
  }
}

async function doExport(format) {
  if (!session) return;
  const snapshot = draftSnapshot();
  const params = $('fail-export').checked ? '?demoFail=1' : '';
  const url = `/api/export/${snapshot.sessionId}/${format}${params}`;
  try {
    if (!await persistDrafts(snapshot)) return;
    const response = await fetch(url);
    if (!currentSnapshot(snapshot)) return;
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      if (!currentSnapshot(snapshot)) return;
      if (data.session) applyDraftResponse(data.session, snapshot);
      setError($('result-error'), data.message || '导出失败，已编辑内容已保留。');
      $('export-status').textContent = '导出失败，可重试；当前编辑内容已保留。';
      return;
    }
    const blob = await response.blob();
    if (!currentSnapshot(snapshot)) return;
    const link = document.createElement('a');
    const objectUrl = URL.createObjectURL(blob);
    link.href = objectUrl;
    link.download = `houhui-youju-${snapshot.sessionId.slice(0, 8)}.${format === 'markdown' ? 'md' : format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
    setError($('result-error'), '');
    const hasNewEdits = panelBody('minutes') !== snapshot.minutes || panelBody('todos') !== snapshot.todos;
    $('export-status').textContent = hasNewEdits
      ? `${format.toUpperCase()} 已导出；导出期间的新编辑已保留，请重新导出以纳入。`
      : `${format.toUpperCase()} 已导出，内容与当前编辑一致。`;
  } catch (error) {
    if (currentSnapshot(snapshot)) setError($('result-error'), error.message);
  }
}

function bindEvents() {
  $('file-input').addEventListener('change', () => {
    $('file-name').textContent = $('file-input').files[0]?.name || '尚未选择文件';
  });
  $('upload-button').addEventListener('click', handleUploadClick);
  $('minutes-title').addEventListener('input', (event) => {
    if (draftMinutes) draftMinutes.title = event.target.value;
  });
  $('minutes-summary').addEventListener('input', (event) => {
    if (draftMinutes) draftMinutes.summary = event.target.value;
  });
  $('save-minutes').addEventListener('click', saveMinutes);
  $('save-todos').addEventListener('click', saveTodos);
  $('copy-markdown').addEventListener('click', copyMarkdown);
  $('add-item').addEventListener('click', () => {
    draftMinutes.items.push({
      id: `m-${Date.now().toString(16)}`,
      kind: 'proposal',
      text: '',
      decided: false,
      status: 'pending',
      sourceRefs: [],
    });
    renderMinutes();
  });
  $('add-todo').addEventListener('click', () => {
    draftTodos.push({
      id: `d-${Date.now().toString(16)}`,
      text: '',
      owner: '待确认',
      due: '待确认',
      sourceRefs: [],
      sourceStatus: 'pending',
      done: false,
    });
    renderTodos();
  });
  for (const button of document.querySelectorAll('[data-export]')) {
    button.addEventListener('click', () => doExport(button.dataset.export));
  }
}

bindEvents();
loadMode();
