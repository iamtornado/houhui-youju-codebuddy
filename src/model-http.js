'use strict';

// 模型网络层：实现由调用方注入，测试可注入 mock。
// 禁止重定向、限制超时与响应大小；错误信息不包含地址、凭据或请求体内容。

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;

class ModelHttpError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ModelHttpError';
    this.code = code;
  }
}

function createModelHttpClient({
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
} = {}) {
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') {
    throw new ModelHttpError('NO_FETCH', '未注入可用的网络实现；不会发起请求。');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ModelHttpError('BAD_LIMIT', '超时设置无效。');
  }
  if (!Number.isFinite(maxResponseBytes) || maxResponseBytes <= 0) {
    throw new ModelHttpError('BAD_LIMIT', '响应大小上限无效。');
  }

  async function readCapped(response) {
    if (!response.body || typeof response.body.getReader !== 'function') {
      throw new ModelHttpError('BAD_RESPONSE', '模型响应不可读。');
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxResponseBytes) {
          await reader.cancel().catch(() => {});
          throw new ModelHttpError('RESPONSE_TOO_LARGE', '模型响应超过大小上限。');
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      if (reader.releaseLock) reader.releaseLock();
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function post(url, { headers, body } = {}) {
    let response;
    try {
      response = await doFetch(url, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error && error.name === 'TimeoutError') {
        throw new ModelHttpError('TIMEOUT', '模型请求超时。');
      }
      throw new ModelHttpError('NETWORK_ERROR', '模型请求未能完成。');
    }

    if (!response || typeof response.ok !== 'boolean') {
      throw new ModelHttpError('BAD_RESPONSE', '模型响应格式无效。');
    }
    if (!response.ok) {
      throw new ModelHttpError('HTTP_ERROR', `模型接口返回状态码 ${response.status}。`);
    }

    const text = await readCapped(response);
    try {
      return JSON.parse(text);
    } catch {
      throw new ModelHttpError('BAD_JSON', '模型响应不是合法 JSON。');
    }
  }

  return {
    post,
    timeoutMs,
    maxResponseBytes,
  };
}

module.exports = {
  ModelHttpError,
  createModelHttpClient,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BYTES,
};
