'use strict';

// 启动前的绑定与模式约束。
// 有凭据的真实模式只允许环回监听；容器/跨机绑定只能运行离线合成样例。

const LOOPBACK_HOSTS = Object.freeze(['127.0.0.1', 'localhost', '::1', '[::1]']);

function validateBindAndMode({ host, allowContainerBind, realModeEnabled } = {}) {
  const loopback = LOOPBACK_HOSTS.includes(host);
  const container = host === '0.0.0.0' && allowContainerBind === true;

  if (!loopback && !container) {
    return {
      ok: false,
      code: 'NON_LOOPBACK_BIND',
      message: '拒绝绑定非回环地址；如需容器绑定请显式设置 ALLOW_CONTAINER_BIND=1，且只使用离线合成样例。',
    };
  }
  if (realModeEnabled && !loopback) {
    return {
      ok: false,
      code: 'REAL_MODE_REQUIRES_LOOPBACK',
      message: '有凭据的真实模式只允许环回监听；容器/跨机绑定只能使用离线合成样例。',
    };
  }
  return { ok: true, loopback, container };
}

module.exports = { LOOPBACK_HOSTS, validateBindAndMode };
