'use strict';

// 真实模型路径只由服务端环境变量显式启用。
// 不提供任何默认地址、默认密钥，也不允许客户端上传指定目标地址。

const { DEFAULT_TIMEOUT_MS } = require('./model-http');

const REQUIRED_KEYS = Object.freeze({
  moss: Object.freeze(['MOSS_BASE_URL', 'MOSS_API_KEY', 'MOSS_MODEL']),
  qwen: Object.freeze(['QWEN_BASE_URL', 'QWEN_API_KEY', 'QWEN_MODEL']),
});

const TIMEOUT_KEYS = Object.freeze({
  moss: 'MOSS_TIMEOUT_MS',
  qwen: 'QWEN_TIMEOUT_MS',
});

const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 60000;

function isValidBaseUrl(value) {
  if (typeof value !== 'string' || value.includes('?') || value.includes('#')) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (!url.hostname) return false;
  if (url.username || url.password) return false;
  if (url.search || url.hash) return false;
  return true;
}

function resolveTimeout(env, key) {
  const raw = env[key];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_TIMEOUT_MS;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < MIN_TIMEOUT_MS || value > MAX_TIMEOUT_MS) {
    throw new Error(`${key}格式不合法`);
  }
  return value;
}

function loadModelConfig(env = process.env) {
  if (env.ENABLE_REAL_MODE !== 'true') {
    return {
      enabled: false,
      mode: 'offline-demo',
      moss: null,
      qwen: null,
      missing: [],
    };
  }

  const required = [...REQUIRED_KEYS.moss, ...REQUIRED_KEYS.qwen];
  const missing = required.filter((key) => {
    const value = env[key];
    return typeof value !== 'string' || value.trim() === '';
  });

  const normalized = {};
  const timeouts = {};
  for (const [group, keys] of Object.entries(REQUIRED_KEYS)) {
    const raw = env[keys[0]];
    const value = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
    if (value && !isValidBaseUrl(value)) missing.push(`${keys[0]}格式不合法`);
    normalized[group] = value;
    try {
      timeouts[group] = resolveTimeout(env, TIMEOUT_KEYS[group]);
    } catch (error) {
      missing.push(error.message);
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `真实模式未配置完整：${missing.join('、')}；不会使用默认地址、默认密钥或静默回退到离线结果。`
    );
  }

  return {
    enabled: true,
    mode: 'dual-model',
    moss: {
      baseUrl: normalized.moss,
      apiKey: env.MOSS_API_KEY.trim(),
      model: env.MOSS_MODEL.trim(),
      timeoutMs: timeouts.moss,
    },
    qwen: {
      baseUrl: normalized.qwen,
      apiKey: env.QWEN_API_KEY.trim(),
      model: env.QWEN_MODEL.trim(),
      timeoutMs: timeouts.qwen,
    },
    missing: [],
  };
}

function describeConfig(config) {
  return {
    mode: config.mode,
    enabled: config.enabled,
    mossConfigured: Boolean(config.moss),
    qwenConfigured: Boolean(config.qwen),
  };
}

module.exports = {
  REQUIRED_KEYS,
  TIMEOUT_KEYS,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  loadModelConfig,
  describeConfig,
};
