'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateBindAndMode } = require('../src/runtime-guard');

test('环回监听允许离线与显式启用的真实模式', () => {
  assert.deepEqual(
    validateBindAndMode({ host: '127.0.0.1', allowContainerBind: false, realModeEnabled: true }),
    { ok: true, loopback: true, container: false }
  );
  assert.equal(
    validateBindAndMode({ host: 'localhost', allowContainerBind: false, realModeEnabled: true }).ok,
    true
  );
});

test('容器/跨机绑定只允许离线合成样例', () => {
  const rejected = validateBindAndMode({
    host: '0.0.0.0',
    allowContainerBind: true,
    realModeEnabled: true,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'REAL_MODE_REQUIRES_LOOPBACK');
  assert.match(rejected.message, /离线合成样例/);

  const offline = validateBindAndMode({
    host: '0.0.0.0',
    allowContainerBind: true,
    realModeEnabled: false,
  });
  assert.deepEqual(offline, { ok: true, loopback: false, container: true });
});

test('非回环且未显式允许容器绑定时拒绝启动', () => {
  const result = validateBindAndMode({
    host: '0.0.0.0',
    allowContainerBind: false,
    realModeEnabled: false,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NON_LOOPBACK_BIND');

  assert.equal(
    validateBindAndMode({ host: '192.168.1.10', allowContainerBind: true, realModeEnabled: false }).ok,
    false
  );
});
