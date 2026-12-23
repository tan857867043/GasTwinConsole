/* js/comm.js 配置默认值 / resetConfig 单元测试（node:test，零依赖；vm + 假 localStorage） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMM_SRC = fs.readFileSync(path.join(ROOT, 'js/comm.js'), 'utf8');
const STORE_KEY = 'dt.comm.cfg.v2';
const DEFAULTS = {
  mode: 'sim', host: '192.168.1.100', port: 502, protocol: 'line', wsUrl: 'ws://127.0.0.1:8765',
  timeoutMs: 2000, connectTimeoutMs: 5000, autoReconnect: true, reconnectDelayMs: 1000, maxReconnectDelayMs: 10000
};

function loadComm(stored) {
  const map = new Map();
  if (stored !== undefined) map.set(STORE_KEY, stored);
  const storage = {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); }
  };
  const sandbox = { console, localStorage: storage, setTimeout() { return 0; }, clearTimeout() {} };
  vm.createContext(sandbox);
  sandbox.window = sandbox;
  vm.runInContext(COMM_SRC, sandbox, { filename: 'js/comm.js' });
  return { comm: sandbox.DTComm, map };
}

test('默认配置齐全且旧配置缺键自动补默认值', () => {
  const { comm } = loadComm(JSON.stringify({ mode: 'tcp', host: '10.1.1.1' }));
  const cfg = JSON.parse(JSON.stringify(comm.getConfig()));
  assert.equal(cfg.mode, 'tcp');
  assert.equal(cfg.host, '10.1.1.1');
  for (const k of Object.keys(DEFAULTS)) {
    if (k === 'mode' || k === 'host') continue;
    assert.deepEqual(cfg[k], DEFAULTS[k], `缺省补全字段 ${k}`);
  }
});

test('resetConfig：恢复 DEFAULT_CFG、丢弃非默认新增键、持久化并派发 config 事件', () => {
  const { comm, map } = loadComm();
  let emitted = null;
  comm.on('config', (c) => { emitted = c; });
  comm.setConfig({ mode: 'ws', wsUrl: 'ws://u:p@h:1', port: 9999, password: 'secret', token: 'tok' });
  assert.equal(comm.getConfig().password, 'secret');

  const back = comm.resetConfig();
  const cfg = JSON.parse(JSON.stringify(back));
  assert.deepEqual(cfg, DEFAULTS);
  assert.equal(comm.getConfig().password, undefined, '非默认键被清除');
  assert.equal(comm.getConfig().token, undefined);
  const stored = JSON.parse(map.get(STORE_KEY));
  assert.deepEqual(stored, DEFAULTS, '持久化内容为默认配置');
  assert.ok(emitted && emitted.mode === 'sim' && emitted.port === 502, 'emit config 事件');
  assert.equal(comm.getState().status, 'disconnected', 'resetConfig 不触碰状态机');
});

test('getConfig 返回副本：外部修改不影响内部配置', () => {
  const { comm } = loadComm();
  const cfg = comm.getConfig();
  cfg.mode = 'tcp';
  cfg.host = '9.9.9.9';
  assert.equal(comm.getConfig().mode, 'sim');
  assert.equal(comm.getConfig().host, '192.168.1.100');
});
