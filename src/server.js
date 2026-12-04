'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const {
  validateUpload,
  safeResolve,
  MAX_UPLOAD_BYTES,
  ALLOWED_FORMATS,
} = require('./security');
const { SampleRegistry } = require('./registry');
const { createAdapter } = require('./model-adapter');
const { loadModelConfig, describeConfig } = require('./model-config');
const { createModelHttpClient } = require('./model-http');
const { validateBindAndMode } = require('./runtime-guard');
const { SessionStore, publicSession } = require('./storage');
const {
  STAGE_ORDER,
  StageError,
  createStages,
  runFrom,
  canRetry,
  resetFrom,
  markSucceeded,
  markFailed,
} = require('./pipeline');
const { renderExports } = require('./exporter');

const ROOT = path.resolve(__dirname, '..');
const SAMPLES_DIR = path.join(ROOT, 'samples');
const PUBLIC_DIR = path.join(ROOT, 'public');
const RUNTIME_DIR = path.join(ROOT, 'runtime');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const CONTAINER_BIND = process.env.ALLOW_CONTAINER_BIND === '1';

const modelConfig = loadModelConfig(process.env);
const bindCheck = validateBindAndMode({
  host: HOST,
  allowContainerBind: CONTAINER_BIND,
  realModeEnabled: modelConfig.enabled,
});
if (!bindCheck.ok) {
  console.error(bindCheck.message);
  process.exit(1);
}

const registry = SampleRegistry.load(SAMPLES_DIR);
const store = new SessionStore({ rootDir: RUNTIME_DIR });
const modelMode = modelConfig.enabled ? 'dual-model' : 'offline-demo';
const httpClients = modelConfig.enabled
  ? {
      moss: createModelHttpClient({ timeoutMs: modelConfig.moss.timeoutMs }),
      qwen: createModelHttpClient({ timeoutMs: modelConfig.qwen.timeoutMs }),
    }
  : null;
const adapter = createAdapter({
  mode: modelMode,
  sampleId: registry.expected.sampleId,
  expected: registry.expected,
  config: modelConfig,
  httpClients,
});

const STATIC_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
});

const AUDIO_TYPES = Object.freeze({
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
});

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, contentType, extraHeaders = {}) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function clampText(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .slice(0, max);
}

function sanitizeFilename(value) {
  const cleaned = String(value || '').replace(/[\u0000-\u001f\u007f]/g, '');
  return cleaned.split(/[\\/]/).pop().slice(0, 120) || 'upload';
}

function normalizeRefs(value, session) {
  if (!Array.isArray(value)) return [];
  const valid = new Set(session.transcript.map((item) => item.id));
  return [...new Set(value.map((ref) => String(ref).slice(0, 64)))].filter((ref) => valid.has(ref)).slice(0, 20);
}

function readBody(req, onProgress) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    const total = Number(req.headers['content-length'] || 0);
    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > MAX_UPLOAD_BYTES + 4096) {
        reject(new StageError('TOO_LARGE', '文件超过 25 MB 上限。'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
      if (onProgress && total > 0) {
        onProgress(Math.min(99, Math.floor((received / total) * 99)));
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new StageError('BODY_TOO_LARGE', '请求体过大。');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new StageError('BAD_JSON', '请求体必须是 JSON 对象。');
  }
  return parsed;
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
  }
  const decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  let fullPath;
  try {
    fullPath = safeResolve(PUBLIC_DIR, `.${decoded}`);
  } catch {
    return sendJson(res, 403, { error: 'FORBIDDEN_PATH' });
  }
  const ext = path.extname(fullPath).toLowerCase();
  if (!STATIC_TYPES[ext]) return sendJson(res, 404, { error: 'NOT_FOUND' });
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    return sendJson(res, 404, { error: 'NOT_FOUND' });
  }
  const body = fs.readFileSync(fullPath);
  res.writeHead(200, {
    'Content-Type': STATIC_TYPES[ext],
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const deps = { validateUpload, registry, adapter, renderExports };

async function handleUpload(req, res, url) {
  const failStages = String(url.searchParams.get('failStage') || '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => STAGE_ORDER.includes(item));

  let progress = 0;
  const buffer = await readBody(req, (value) => {
    progress = value;
  });

  const declaredRaw = url.searchParams.get('format') || req.headers['x-declared-format'] || null;
  const declaredFormat = declaredRaw && ALLOWED_FORMATS.includes(declaredRaw) ? declaredRaw : null;

  const session = store.create({
    stages: createStages(),
    uploadBuffer: buffer,
    filename: sanitizeFilename(url.searchParams.get('filename') || req.headers['x-file-name'] || 'upload'),
    declaredFormat,
    demoFailStages: failStages,
    mode: modelMode,
  });
  session.stages.upload.state = 'running';
  session.stages.upload.progress = progress;

  try {
    await runFrom(session, 'upload', deps);
    store.saveAudio(session, buffer);
    return sendJson(res, 201, publicSession(session));
  } catch (error) {
    return sendJson(res, 422, {
      error: error.code || 'UPLOAD_FAILED',
      message: error.message || '上传处理失败。',
      session: publicSession(session),
    });
  }
}

async function handleRetry(req, res, session) {
  const body = await readJson(req);
  const stage = String(body.stage || '');
  const check = canRetry(session, stage);
  if (!check.ok) return sendJson(res, 400, { error: 'RETRY_NOT_ALLOWED', message: check.message });
  resetFrom(session, stage);
  try {
    await runFrom(session, stage, deps);
    if (stage === 'upload' && session.sample) {
      store.saveAudio(session, session.artifacts.uploadBuffer);
    }
    return sendJson(res, 200, publicSession(session));
  } catch (error) {
    return sendJson(res, 422, {
      error: error.code || 'RETRY_FAILED',
      message: error.message || '重试失败。',
      session: publicSession(session),
    });
  }
}

async function handleMinutesUpdate(req, res, session) {
  const body = await readJson(req);
  if ('title' in body) session.minutes.title = clampText(body.title, 200);
  if ('summary' in body) session.minutes.summary = clampText(body.summary, 4000);
  if (Array.isArray(body.items)) {
    session.minutes.items = body.items.slice(0, 200).map((item) => {
      const kind = ['decision', 'proposal', 'topic'].includes(item && item.kind) ? item.kind : 'topic';
      return {
        id: clampText(item && item.id, 64) || `m-${Math.random().toString(16).slice(2, 8)}`,
        kind,
        text: clampText(item && item.text, 500),
        decided: kind === 'decision' && Boolean(item && item.decided),
        status: item && item.status === 'confirmed' ? 'confirmed' : 'pending',
        sourceRefs: normalizeRefs(item && item.sourceRefs, session),
      };
    });
  }
  session.artifacts.exports = null;
  return sendJson(res, 200, publicSession(session));
}

async function handleTodosUpdate(req, res, session) {
  const body = await readJson(req);
  if (!Array.isArray(body.todos)) {
    return sendJson(res, 400, { error: 'BAD_TODOS', message: 'todos 必须是数组。' });
  }
  session.todos = body.todos.slice(0, 200).map((todo, index) => ({
    id: clampText(todo && todo.id, 64) || `d-${index + 1}`,
    text: clampText(todo && todo.text, 500),
    owner: clampText(todo && todo.owner, 100) || '待确认',
    ownerStatus: todo && todo.owner === '待确认' ? 'pending' : 'confirmed',
    ownerHint: clampText(todo && todo.ownerHint, 200),
    due: clampText(todo && todo.due, 100) || '待确认',
    dueStatus: todo && todo.due === '待确认' ? 'pending' : 'confirmed',
    dueHint: clampText(todo && todo.dueHint, 200),
    sourceRefs: normalizeRefs(todo && todo.sourceRefs, session),
    sourceStatus: todo && todo.sourceStatus === 'verified' ? 'verified' : 'pending',
    done: Boolean(todo && todo.done),
  }));
  session.artifacts.exports = null;
  return sendJson(res, 200, publicSession(session));
}

async function handleSourceStatus(req, res, session) {
  const body = await readJson(req);
  const target = String(body.target || '');
  const id = clampText(body.id, 64);
  const verified = body.status === 'verified';
  const status = verified ? 'verified' : 'pending';

  if (target === 'transcript') {
    const entry = session.transcript.find((item) => item.id === id);
    if (!entry) return sendJson(res, 404, { error: 'SOURCE_NOT_FOUND' });
    entry.sourceStatus = status;
  } else if (target === 'todo') {
    const entry = session.todos.find((item) => item.id === id);
    if (!entry) return sendJson(res, 404, { error: 'SOURCE_NOT_FOUND' });
    entry.sourceStatus = status;
  } else if (target === 'minutes') {
    const item = (session.minutes.items || []).find((entry) => entry.id === id);
    if (!item) return sendJson(res, 404, { error: 'SOURCE_NOT_FOUND' });
    for (const ref of item.sourceRefs || []) {
      const transcriptItem = session.transcript.find((entry) => entry.id === ref);
      if (transcriptItem) transcriptItem.sourceStatus = status;
    }
  } else {
    return sendJson(res, 400, { error: 'BAD_TARGET', message: 'target 必须是 transcript / minutes / todo。' });
  }
  session.artifacts.exports = null;
  return sendJson(res, 200, publicSession(session));
}

function handleAudio(req, res, session) {
  const filePath = store.audioPath(session);
  if (!filePath || !fs.existsSync(filePath)) {
    return sendJson(res, 404, { error: 'AUDIO_NOT_FOUND' });
  }
  const stat = fs.statSync(filePath);
  const contentType = AUDIO_TYPES[session.sample.format] || 'application/octet-stream';
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (match) {
      const start = Math.min(Number(match[1]), stat.size - 1);
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (start <= end) {
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Cache-Control': 'no-store',
        });
        return fs.createReadStream(filePath, { start, end }).pipe(res);
      }
    }
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
  });
  return fs.createReadStream(filePath).pipe(res);
}

function handleExport(req, res, session, format, url) {
  if (!['markdown', 'svg', 'csv'].includes(format)) {
    return sendJson(res, 404, { error: 'UNSUPPORTED_EXPORT' });
  }
  if (url.searchParams.get('demoFail') === '1') {
    markFailed(session, 'export', new StageError('DEMO_INJECTED_FAILURE', '演示注入的导出失败。'));
    return sendJson(res, 500, {
      error: 'EXPORT_FAILED',
      message: '演示注入的导出失败；已编辑内容已保留，可重新导出。',
      session: publicSession(session),
    });
  }
  const content = renderExports(session)[format];
  markSucceeded(session, 'export');
  const extension = format === 'markdown' ? 'md' : format;
  const contentType = format === 'svg'
    ? 'image/svg+xml; charset=utf-8'
    : format === 'csv'
      ? 'text/csv; charset=utf-8'
      : 'text/markdown; charset=utf-8';
  return sendText(res, 200, content, contentType, {
    'Content-Disposition': `attachment; filename="houhui-youju-${session.sessionId.slice(0, 8)}.${extension}"`,
  });
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;

  if (pathname === '/api/sample/wav' && req.method === 'GET') {
    const samplePath = path.join(SAMPLES_DIR, 'demo-meeting.wav');
    if (!fs.existsSync(samplePath)) {
      return sendJson(res, 404, { error: 'SAMPLE_NOT_FOUND' });
    }
    res.writeHead(200, {
      'Content-Type': 'audio/wav',
      'Content-Disposition': 'attachment; filename="demo-meeting.wav"',
      'Content-Length': fs.statSync(samplePath).size,
      'Cache-Control': 'no-store',
    });
    return fs.createReadStream(samplePath).pipe(res);
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      mode: adapter.mode,
      registeredSamples: registry.size,
      publicShare: false,
    });
  }

  if (pathname === '/api/mode' && req.method === 'GET') {
    const description = describeConfig(modelConfig);
    return sendJson(res, 200, {
      mode: description.mode,
      realModelEnabled: description.enabled,
      mossConfigured: description.mossConfigured,
      qwenConfigured: description.qwenConfigured,
      publicShareEnabled: false,
      retentionPromise: false,
      note: description.enabled
        ? '双模型路径已由服务端显式启用；仅处理已登记合成样例，不向客户端暴露地址或凭据。'
        : '仅离线合成样例；真实模型路径默认关闭。',
    });
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    return handleUpload(req, res, url);
  }

  let match = /^\/api\/session\/([a-f0-9]{32})$/.exec(pathname);
  if (match) {
    const session = store.get(match[1]);
    if (!session) return sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
    if (req.method === 'GET') return sendJson(res, 200, publicSession(session));
    if (req.method === 'DELETE') {
      store.delete(match[1]);
      return sendJson(res, 200, { ok: true });
    }
  }

  match = /^\/api\/session\/([a-f0-9]{32})\/retry$/.exec(pathname);
  if (match && req.method === 'POST') {
    const session = store.get(match[1]);
    if (!session) return sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
    return handleRetry(req, res, session);
  }

  match = /^\/api\/session\/([a-f0-9]{32})\/minutes$/.exec(pathname);
  if (match && req.method === 'PUT') {
    const session = store.get(match[1]);
    if (!session) return sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
    return handleMinutesUpdate(req, res, session);
  }

  match = /^\/api\/session\/([a-f0-9]{32})\/todos$/.exec(pathname);
  if (match && req.method === 'PUT') {
    const session = store.get(match[1]);
    if (!session) return sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
    return handleTodosUpdate(req, res, session);
  }

  match = /^\/api\/session\/([a-f0-9]{32})\/source-status$/.exec(pathname);
  if (match && req.method === 'PUT') {
    const session = store.get(match[1]);
    if (!session) return sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
    return handleSourceStatus(req, res, session);
  }

  match = /^\/api\/audio\/([a-f0-9]{32})$/.exec(pathname);
  if (match && req.method === 'GET') {
    const session = store.get(match[1]);
    if (!session) return sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
    return handleAudio(req, res, session);
  }

  match = /^\/api\/export\/([a-f0-9]{32})\/(markdown|svg|csv)$/.exec(pathname);
  if (match && req.method === 'GET') {
    const session = store.get(match[1]);
    if (!session) return sendJson(res, 404, { error: 'SESSION_NOT_FOUND' });
    return handleExport(req, res, session, match[2], url);
  }

  return sendJson(res, 404, { error: 'NOT_FOUND' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST === '0.0.0.0' ? 'localhost' : HOST}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (error) {
    if (res.headersSent) return res.end();
    return sendJson(res, error instanceof StageError ? 400 : 500, {
      error: error instanceof StageError ? error.code : 'SERVER_ERROR',
      message: error.message || '服务端错误。',
    });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`会后有据（离线演示）已启动：http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}/`);
    console.log(`已登记合成样例：${registry.size} 个；模型路径：${modelMode}。`);
    if (!bindCheck.loopback) {
      console.warn('容器/跨机绑定：仅允许离线合成样例；真实模式与非环回监听组合已在启动时拒绝。');
    }
  });
}

module.exports = { server };
