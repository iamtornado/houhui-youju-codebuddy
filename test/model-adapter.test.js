'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  loadModelConfig,
  describeConfig,
  TIMEOUT_KEYS,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
} = require('../src/model-config');
const { createModelHttpClient, DEFAULT_TIMEOUT_MS } = require('../src/model-http');
const { createAdapter } = require('../src/model-adapter');
const {
  normalizeDue,
  normalizeOrganized,
  orderTodoSources,
  REASONING_EFFORT,
  MAX_TOKENS,
} = require('../src/qwen-adapter');
const { SampleRegistry } = require('../src/registry');
const { validateUpload } = require('../src/security');
const { createStages, runFrom } = require('../src/pipeline');
const { renderExports } = require('../src/exporter');
const { publicSession } = require('../src/storage');

const expected = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'samples', 'expected.json'), 'utf8')
);

const CONFIG = {
  enabled: true,
  mode: 'dual-model',
  moss: { baseUrl: 'https://moss.invalid/v1', apiKey: 'UNIT_MOSS_KEY', model: 'moss-test' },
  qwen: { baseUrl: 'https://qwen.invalid/v1', apiKey: 'UNIT_QWEN_KEY', model: 'qwen-test' },
};

function mockFetch(handler) {
  const calls = [];
  async function fetchImpl(url, init) {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  }
  fetchImpl.calls = calls;
  return fetchImpl;
}

function jsonResponse(object, status = 200) {
  return new Response(JSON.stringify(object), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function completion(content) {
  return { choices: [{ message: { content: JSON.stringify(content) } }] };
}

function makeAdapter(fetchImpl, overrides = {}) {
  const http = createModelHttpClient({ fetchImpl, ...overrides });
  return createAdapter({ mode: 'dual-model', config: CONFIG, httpClient: http });
}

function makeTranscript() {
  return [
    { id: 't1', speaker: 'S1', startSec: 0, endSec: 2, text: '开始吧', sourceStatus: 'pending' },
    { id: 't2', speaker: 'S2', startSec: 2, endSec: 4, text: '周四前修好', sourceStatus: 'pending' },
    { id: 't3', speaker: 'S1', startSec: 4, endSec: 6, text: '新需求下次再议', sourceStatus: 'pending' },
  ];
}

const FULL_ENV = {
  ENABLE_REAL_MODE: 'true',
  MOSS_BASE_URL: 'https://moss.invalid/v1/',
  MOSS_API_KEY: 'unit-moss-key',
  MOSS_MODEL: 'moss-test',
  QWEN_BASE_URL: 'https://qwen.invalid/v1',
  QWEN_API_KEY: 'unit-qwen-key',
  QWEN_MODEL: 'qwen-test',
};

test('真实模式默认关闭，离线演示不受影响', async () => {
  const config = loadModelConfig({});
  assert.equal(config.enabled, false);
  assert.equal(config.mode, 'offline-demo');
  assert.equal(config.moss, null);
  assert.deepEqual(describeConfig(config), {
    mode: 'offline-demo',
    enabled: false,
    mossConfigured: false,
    qwenConfigured: false,
  });

  const adapter = createAdapter({
    mode: 'offline-demo',
    sampleId: expected.sampleId,
    expected,
  });
  assert.equal(adapter.mode, 'offline-demo');
  assert.equal((await adapter.transcribe()).length, 7);
});

test('未配置或地址不合法时显式失败，不使用默认地址或密钥', () => {
  assert.throws(() => loadModelConfig({ ENABLE_REAL_MODE: 'true' }), (error) => {
    assert.match(error.message, /MOSS_BASE_URL/);
    assert.match(error.message, /QWEN_API_KEY/);
    assert.doesNotMatch(error.message, /https?:\/\//);
    return true;
  });
  assert.throws(() => loadModelConfig({ ...FULL_ENV, MOSS_BASE_URL: 'not-a-url' }), /格式不合法/);

  const enabled = loadModelConfig(FULL_ENV);
  assert.equal(enabled.moss.baseUrl, 'https://moss.invalid/v1');
  assert.equal(describeConfig(enabled).qwenConfigured, true);

  assert.throws(
    () => createAdapter({ mode: 'dual-model', config: CONFIG }),
    /网络实现/
  );
  assert.throws(
    () => createAdapter({ mode: 'dual-model', config: { enabled: false, moss: null, qwen: null }, httpClient: {} }),
    /配置不完整/
  );
});

test('基础 URL 禁止用户名密码、查询与片段，但允许私有测试端点', () => {
  const forbidden = [
    'https://user:pass@moss.invalid/v1',
    'https://moss.invalid/v1?token=abc',
    'https://moss.invalid/v1#frag',
    'http://moss.invalid/v1?',
    'ftp://moss.invalid/v1',
  ];
  for (const baseUrl of forbidden) {
    assert.throws(
      () => loadModelConfig({ ...FULL_ENV, MOSS_BASE_URL: baseUrl }),
      (error) => {
        assert.match(error.message, /MOSS_BASE_URL格式不合法/);
        assert.doesNotMatch(error.message, /user:pass|token=abc|frag/);
        return true;
      },
      baseUrl
    );
  }

  const privateEndpoint = loadModelConfig({
    ...FULL_ENV,
    MOSS_BASE_URL: 'http://127.0.0.1:8080/internal/v1',
    QWEN_BASE_URL: 'http://10.0.0.8:9000/v1',
  });
  assert.equal(privateEndpoint.moss.baseUrl, 'http://127.0.0.1:8080/internal/v1');
  assert.equal(privateEndpoint.qwen.baseUrl, 'http://10.0.0.8:9000/v1');
});

test('MOSS/Qwen 超时可分别配置且有上下限，错误信息不泄漏值', () => {
  const defaults = loadModelConfig(FULL_ENV);
  assert.equal(defaults.moss.timeoutMs, DEFAULT_TIMEOUT_MS);
  assert.equal(defaults.qwen.timeoutMs, DEFAULT_TIMEOUT_MS);
  assert.equal(TIMEOUT_KEYS.moss, 'MOSS_TIMEOUT_MS');

  const custom = loadModelConfig({ ...FULL_ENV, MOSS_TIMEOUT_MS: '3000', QWEN_TIMEOUT_MS: '9000' });
  assert.equal(custom.moss.timeoutMs, 3000);
  assert.equal(custom.qwen.timeoutMs, 9000);

  for (const bad of ['0', '999', '60001', 'abc', '1.5']) {
    assert.throws(
      () => loadModelConfig({ ...FULL_ENV, QWEN_TIMEOUT_MS: bad }),
      (error) => {
        assert.match(error.message, /QWEN_TIMEOUT_MS格式不合法/);
        assert.ok(!error.message.includes(bad));
        return true;
      },
      bad
    );
  }
  assert.ok(MIN_TIMEOUT_MS < MAX_TIMEOUT_MS);
});

test('两个模型分别使用各自的注入客户端与超时', async () => {
  const config = loadModelConfig({ ...FULL_ENV, MOSS_TIMEOUT_MS: '2000', QWEN_TIMEOUT_MS: '5000' });
  const mossFetch = mockFetch(() => jsonResponse({
    segments: [{ text: '周四前修好', start: 1, end: 3, speaker: '甲' }],
  }));
  const qwenFetch = mockFetch(() => jsonResponse(completion({
    title: '纪要',
    summary: 'Summary',
    items: [{kind:'topic',text:'Topic',sourceRefs:['t1']}],
    mindMap: {root:'Title',nodes:[{id:'n1',parent:'root',kind:'topic',label:'Topic',sourceRefs:['t1']}]},
    todos: [{ text: '修登录', owner: '待确认', due: '待确认', sourceRefs: ['t1'] }],
  })));
  const mossHttp = createModelHttpClient({ fetchImpl: mossFetch, timeoutMs: config.moss.timeoutMs });
  const qwenHttp = createModelHttpClient({ fetchImpl: qwenFetch, timeoutMs: config.qwen.timeoutMs });

  const adapter = createAdapter({
    mode: 'dual-model',
    config,
    httpClients: { moss: mossHttp, qwen: qwenHttp },
  });
  const transcript = await adapter.transcribe(Buffer.from('audio'), 'wav');
  const organized = await adapter.organize(transcript);

  assert.equal(mossFetch.calls.length, 1);
  assert.equal(qwenFetch.calls.length, 1);
  assert.equal(mossHttp.timeoutMs, 2000);
  assert.equal(qwenHttp.timeoutMs, 5000);
  assert.equal(organized.todos.length, 1);
  assert.deepEqual(organized.todos[0].sourceRefs, ['t1']);
});

test('客户端上传参数不能指定模型目标地址或凭据', () => {
  const config = loadModelConfig({
    ENABLE_REAL_MODE: 'false',
    MOSS_BASE_URL: 'https://evil.invalid/v1',
    MOSS_API_KEY: 'client-supplied',
  });
  assert.equal(config.enabled, false);
  assert.equal(config.moss, null);

  const adapter = createAdapter({
    mode: 'offline-demo',
    sampleId: expected.sampleId,
    expected,
    baseUrl: 'https://evil.invalid/v1',
    apiKey: 'client-supplied',
  });
  assert.equal(adapter.mode, 'offline-demo');
  assert.equal(adapter.baseUrl, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(adapter, 'apiKey'), false);
});

test('MOSS 使用 multipart 与 diarized_json，并归一化说话人和时间戳', async () => {
  const fetchImpl = mockFetch(() => jsonResponse({
    segments: [
      { text: '开始吧', start: 0, end: 2, speaker: '说话人甲' },
      { text: '我建议推迟', start: 2, end: 4.5, speaker: '说话人乙' },
      { text: '就定周五', start: 4.5, end: 6, speaker: '说话人甲' },
    ],
  }));
  const result = await makeAdapter(fetchImpl).transcribe(Buffer.from('UNIT_AUDIO_SENTINEL'), 'wav');

  assert.deepEqual(result.map((item) => item.speaker), ['S1', 'S2', 'S1']);
  assert.deepEqual(result.map((item) => item.id), ['t1', 't2', 't3']);
  assert.deepEqual(result.map((item) => item.startSec), [0, 2, 4.5]);
  assert.ok(result.every((item) => item.sourceStatus === 'pending'));

  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://moss.invalid/v1/audio/transcriptions');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.redirect, 'error');
  assert.equal(call.init.body.get('response_format'), 'diarized_json');
  assert.equal(call.init.body.get('model'), 'moss-test');
  assert.equal(call.init.body.get('file').name, 'audio.wav');
  assert.equal(call.init.headers.Authorization, 'Bearer UNIT_MOSS_KEY');
});

test('MOSS 坏时间戳与转写失败不会回退到离线结果', async () => {
  const bad = mockFetch(() => jsonResponse({ segments: [{ text: 'x', start: 3, end: 2, speaker: '甲' }] }));
  await assert.rejects(
    () => makeAdapter(bad).transcribe(Buffer.from('audio'), 'wav'),
    (error) => error.code === 'BAD_TIMESTAMP'
  );

  const nonNumeric = mockFetch(() => jsonResponse({ segments: [{ text: 'x', start: 'abc', end: 2, speaker: '甲' }] }));
  await assert.rejects(
    () => makeAdapter(nonNumeric).transcribe(Buffer.from('audio'), 'wav'),
    (error) => error.code === 'BAD_TIMESTAMP'
  );

  const failed = mockFetch(() => jsonResponse({ error: 'server' }, 500));
  let caught;
  try {
    await makeAdapter(failed).transcribe(Buffer.from('UNIT_AUDIO_SENTINEL'), 'wav');
  } catch (error) {
    caught = error;
  }
  assert.equal(caught.code, 'HTTP_ERROR');
  assert.doesNotMatch(caught.message, /UNIT_MOSS_KEY/);
  assert.doesNotMatch(caught.message, /UNIT_AUDIO_SENTINEL/);
});

test('Qwen 生成结构化结果：中文截止日期更正生效，明确搁置不生成待办', async () => {
  const content = {
    title: '发布安排',
    summary: '摘要',
    items: [
      { kind: 'decision', text: '周五灰度', sourceRefs: ['t1'] },
      { kind: 'proposal', text: '客户新需求', sourceRefs: ['t3'] },
    ],
    mindMap: {
      root: '发布安排',
      nodes: [
        { id: 'n1', parent: null, kind: 'topic', label: '议题', sourceRefs: ['t1'] },
        { id: 'n2', parent: 'n1', kind: 'todo', label: '修登录', sourceRefs: ['t2'] },
      ],
    },
    todos: [
      {
        text: '修登录问题',
        owner: '',
        due: '截止日期更正为周五',
        dueHint: '周四前',
        sourceRefs: ['t2'],
      },
      {
        text: '新需求下次再议',
        owner: '待确认',
        due: '待确认',
        sourceRefs: ['t3'],
        deferred: true,
      },
    ],
  };
  const fetchImpl = mockFetch(() => jsonResponse(completion(content)));
  const organized = await makeAdapter(fetchImpl).organize(makeTranscript());

  assert.equal(organized.todos.length, 1);
  assert.equal(organized.todos[0].text, '修登录问题');
  assert.equal(organized.todos[0].due, '周五');
  assert.equal(organized.todos[0].dueStatus, 'confirmed');
  assert.equal(organized.todos[0].dueHint, '周四前');
  assert.equal(organized.todos[0].owner, '待确认');
  assert.equal(organized.todos[0].ownerStatus, 'pending');
  assert.deepEqual(organized.todos[0].sourceRefs, ['t2']);
  assert.equal(organized.todos[0].sourceStatus, 'pending');

  const decisions = organized.minutes.items.filter((item) => item.kind === 'decision');
  const proposals = organized.minutes.items.filter((item) => item.kind === 'proposal');
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].decided, true);
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].decided, false);
  assert.equal(organized.mindMap.nodes[1].parentId, 'n1');
  assert.ok(JSON.stringify(organized).includes('n1'));

  const body = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(body.model, 'qwen-test');
  assert.equal(body.temperature, 0);
  assert.equal(body.reasoning_effort, REASONING_EFFORT);
  assert.equal(body.reasoning_effort, 'none');
  assert.equal(body.max_tokens, MAX_TOKENS);
  assert.equal(body.max_tokens, 1400);
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, 'Bearer UNIT_QWEN_KEY');
});

test('Qwen 坏来源引用被拒绝，不伪造来源或来源时间', async () => {
  const badRef = completion({
    title: 'x',
    todos: [{ text: '待办', owner: '待确认', due: '待确认', sourceRefs: ['t99'] }],
  });
  await assert.rejects(
    () => makeAdapter(mockFetch(() => jsonResponse(badRef))).organize(makeTranscript()),
    (error) => error.code === 'BAD_SOURCE_REF'
  );

  const emptyRef = completion({
    title: 'x',
    todos: [{ text: '待办', owner: '待确认', due: '待确认', sourceRefs: [] }],
  });
  await assert.rejects(
    () => makeAdapter(mockFetch(() => jsonResponse(emptyRef))).organize(makeTranscript()),
    (error) => error.code === 'BAD_SOURCE_REF'
  );

  const badMinutesRef = completion({
    title: 'x',
    items: [{ kind: 'decision', text: '决定', sourceRefs: ['t404'] }],
  });
  await assert.rejects(
    () => makeAdapter(mockFetch(() => jsonResponse(badMinutesRef))).organize(makeTranscript()),
    (error) => error.code === 'BAD_SOURCE_REF'
  );
});

test('Qwen 生成失败与坏 JSON 不回退到离线结果', async () => {
  await assert.rejects(
    () => makeAdapter(mockFetch(() => jsonResponse({}, 503))).organize(makeTranscript()),
    (error) => error.code === 'HTTP_ERROR'
  );
  await assert.rejects(
    () => makeAdapter(mockFetch(() => jsonResponse({ choices: [{ message: { content: 'not json' } }] }))).organize(makeTranscript()),
    (error) => error.code === 'BAD_JSON'
  );
});

test('网络层限制超时与响应大小，且不记录密钥', async () => {
  const timeoutFetch = mockFetch(async () => {
    const error = new Error('aborted');
    error.name = 'TimeoutError';
    throw error;
  });
  await assert.rejects(
    () => makeAdapter(timeoutFetch).transcribe(Buffer.from('audio'), 'wav'),
    (error) => error.code === 'TIMEOUT'
  );

  const largeFetch = mockFetch(() => new Response('x'.repeat(200), { status: 200 }));
  await assert.rejects(
    () => makeAdapter(largeFetch, { maxResponseBytes: 64 }).transcribe(Buffer.from('audio'), 'wav'),
    (error) => error.code === 'RESPONSE_TOO_LARGE'
  );
  assert.equal(largeFetch.calls[0].init.redirect, 'error');
});

test('中文截止日期更正归一化只剥离明确的更正前缀', () => {
  assert.equal(normalizeDue('截止日期更正为周五', '周四前').due, '周五');
  assert.equal(normalizeDue('改为下周一', '').due, '下周一');
  assert.equal(normalizeDue('周五', '').dueStatus, 'confirmed');
  assert.equal(normalizeDue('待确认', '').dueStatus, 'pending');
});

test('截止日期更正时优先回听支持最终日期的片段，且不硬编码样例', async () => {
  const transcript = [
    { id: 'a1', speaker: 'S1', startSec: 0, endSec: 2, text: '先按周三准备吧', sourceStatus: 'pending' },
    { id: 'a2', speaker: 'S2', startSec: 2, endSec: 4, text: '最终定在下周二', sourceStatus: 'pending' },
    { id: 'a3', speaker: 'S1', startSec: 4, endSec: 6, text: '短信提醒先搁置', sourceStatus: 'pending' },
  ];
  const content = {
    title: '排期',
    summary: '综述',
    items: [{ kind: 'topic', text: '整理', sourceRefs: ['a1'] }],
    mindMap: { root: '会议', nodes: [{ id: 'n1', parent: 'root', kind: 'topic', label: '议题', sourceRefs: ['a1'] }] },
    todos: [
      { text: '准备材料', owner: '待确认', due: '截止日期更正为下周二', sourceRefs: ['a1', 'a2'] },
      { text: '短信提醒', owner: '待确认', due: '待确认', sourceRefs: ['a3'], deferred: true },
    ],
  };
  const organized = await makeAdapter(mockFetch(() => jsonResponse(completion(content)))).organize(transcript);

  assert.equal(organized.todos.length, 1);
  assert.equal(organized.todos[0].due, '下周二');
  assert.deepEqual(organized.todos[0].sourceRefs, ['a2', 'a1']);
  assert.equal(organized.todos[0].sourceStatus, 'pending');
  const first = transcript.find((item) => item.id === organized.todos[0].sourceRefs[0]);
  assert.ok(first.text.includes('下周二'));

  const plain = normalizeOrganized(
    { todos: [{ text: '照原计划', due: '周三', sourceRefs: ['a1', 'a2'] }] },
    transcript
  );
  assert.deepEqual(plain.todos[0].sourceRefs, ['a1', 'a2']);
  assert.equal(orderTodoSources(['a1', 'a2'], transcript, { corrected: false, due: '下周二' }).join(','), 'a1,a2');
});

test('双模型流水线保持现有客户端响应结构且待办来源可回听', async () => {
  const wav = fs.readFileSync(path.join(__dirname, '..', 'samples', 'demo-meeting.wav'));
  const samplesDir = path.join(__dirname, '..', 'samples');
  const registry = SampleRegistry.load(samplesDir);
  const mock = mockFetch((url) => {
    if (url.endsWith('/audio/transcriptions')) {
      return jsonResponse({
        segments: [
          { text: '周四前修好登录', start: 1, end: 3, speaker: '甲' },
          { text: '周五灰度', start: 3, end: 5, speaker: '乙' },
        ],
      });
    }
    return jsonResponse(completion({
      title: '发布安排',
      summary: '摘要',
      items: [{ kind: 'decision', text: '周五灰度', sourceRefs: ['t2'] }],
      mindMap: { root: '发布安排', nodes: [{ id: 'n1', parent: null, kind: 'todo', label: '修登录', sourceRefs: ['t1'] }] },
      todos: [{ text: '修登录', owner: '待确认', due: '待确认', sourceRefs: ['t1'] }],
    }));
  });

  const session = {
    sessionId: 'a'.repeat(32),
    createdAt: new Date().toISOString(),
    schemaVersion: 1,
    mode: 'dual-model',
    sample: null,
    stages: createStages(),
    transcript: [],
    minutes: {},
    mindMap: {},
    todos: [],
    artifacts: {
      uploadBuffer: wav,
      filename: 'demo-meeting.wav',
      declaredFormat: 'wav',
      demoFailStages: [],
      exports: null,
    },
  };

  await runFrom(session, 'upload', {
    validateUpload,
    registry,
    adapter: makeAdapter(mock),
    renderExports,
  });

  const view = publicSession(session);
  assert.deepEqual(Object.keys(view).sort(), [
    'schemaVersion', 'sessionId', 'createdAt', 'mode', 'stages',
    'sample', 'transcript', 'minutes', 'mindMap', 'todos',
  ].sort());
  assert.equal(view.mode, 'dual-model');
  assert.equal(view.transcript.length, 2);
  assert.equal(view.todos.length, 1);
  const source = view.transcript.find((item) => item.id === view.todos[0].sourceRefs[0]);
  assert.ok(source);
  assert.ok(source.endSec > source.startSec);
  assert.equal(mock.calls.length, 2);
});

test('Qwen must not silently accept a response missing its todo list', async () => {
  const result = {title:'Title', summary:'Summary',
    items:[{kind:'topic',text:'Topic',sourceRefs:['t1']}],
    mindMap:{root:'Title',nodes:[{id:'n1',parent:'root',kind:'topic',label:'Topic',sourceRefs:['t1']}]}};
  await assert.rejects(
    () => makeAdapter(mockFetch(() => jsonResponse(completion(result)))).organize(makeTranscript()),
    (error) => error.code === 'BAD_STRUCTURE'
  );
});
