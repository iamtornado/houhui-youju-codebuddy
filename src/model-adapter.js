'use strict';

const { createMossTranscriber } = require('./moss-adapter');
const { createQwenOrganizer } = require('./qwen-adapter');

// 模型适配的隔离接口。
// 默认仍只启用离线合成样例适配器：不配置地址、密钥，不发起网络请求。
// 双模型路径（MOSS -> Qwen）必须由服务端环境变量显式启用，并注入网络实现；
// 当前版本不发起任何真实请求，仅在测试中通过 mock 验证。

class ModelAdapter {
  get mode() {
    return 'unconfigured';
  }

  async transcribe() {
    throw new Error('模型适配器未配置；当前仅支持离线合成样例。');
  }

  async organize() {
    throw new Error('模型适配器未配置；当前仅支持离线合成样例。');
  }
}

class OfflineDemoAdapter {
  constructor({ sampleId, expected }) {
    if (!sampleId || !expected) {
      throw new Error('离线适配器缺少已登记的样例结果。');
    }
    this.sampleId = sampleId;
    this.expected = expected;
  }

  get mode() {
    return 'offline-demo';
  }

  async transcribe() {
    return JSON.parse(JSON.stringify(this.expected.transcript));
  }

  async organize() {
    return {
      minutes: JSON.parse(JSON.stringify(this.expected.minutes)),
      mindMap: JSON.parse(JSON.stringify(this.expected.mindMap)),
      todos: JSON.parse(JSON.stringify(this.expected.todos)),
    };
  }
}

class DualModelAdapter {
  constructor({ config, httpClient, httpClients } = {}) {
    if (!config || !config.enabled || !config.moss || !config.qwen) {
      throw new Error('双模型配置不完整；不会回退到离线结果或默认地址。');
    }
    const mossHttp = (httpClients && httpClients.moss) || httpClient;
    const qwenHttp = (httpClients && httpClients.qwen) || httpClient;
    if (!mossHttp || typeof mossHttp.post !== 'function' || !qwenHttp || typeof qwenHttp.post !== 'function') {
      throw new Error('缺少可注入的网络实现；不会发起默认网络请求。');
    }
    this.moss = createMossTranscriber({ config: config.moss, http: mossHttp });
    this.qwen = createQwenOrganizer({ config: config.qwen, http: qwenHttp });
  }

  get mode() {
    return 'dual-model';
  }

  async transcribe(buffer, format) {
    return this.moss.transcribe(buffer, format);
  }

  async organize(transcript) {
    return this.qwen.organize(transcript);
  }
}

function createAdapter({ mode = 'offline-demo', sampleId, expected, config, httpClient, httpClients } = {}) {
  if (mode === 'offline-demo') {
    return new OfflineDemoAdapter({ sampleId, expected });
  }
  if (mode === 'dual-model') {
    return new DualModelAdapter({ config, httpClient, httpClients });
  }
  if (mode === 'internal-model') {
    throw new Error('旧内部模型路径未启用；请使用显式配置的双模型适配器。');
  }
  throw new Error(`未知模型模式：${mode}`);
}

module.exports = { ModelAdapter, OfflineDemoAdapter, DualModelAdapter, createAdapter };
