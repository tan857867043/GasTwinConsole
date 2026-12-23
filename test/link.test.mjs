/* js/link.js 日志持久化 / 诊断包脱敏与预算裁剪 / 恢复默认 单元测试（node:test，零依赖；vm + 最小假 DOM） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LINK_SRC = fs.readFileSync(path.join(ROOT, 'js/link.js'), 'utf8');
const LOG_KEY = 'dt.link.log.v2';
const DEFAULTS = {
  mode: 'sim', host: '192.168.1.100', port: 502, protocol: 'line', wsUrl: 'ws://127.0.0.1:8765',
  timeoutMs: 2000, connectTimeoutMs: 5000, autoReconnect: true, reconnectDelayMs: 1000, maxReconnectDelayMs: 10000
};

function hostJson(x) { return JSON.parse(JSON.stringify(x)); }

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  let quota = false;
  return {
    map,
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { if (quota) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; } map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    setQuota(v) { quota = v; }
  };
}

function makeComm({ cfg = {}, state = {}, sendImpl } = {}) {
  let cfgObj = Object.assign({}, DEFAULTS, cfg);
  const stateObj = Object.assign({ status: 'connected', mode: 'sim', target: 'sim://gateway', detail: '' }, state);
  const listeners = {};
  const calls = { resetConfig: 0, connect: 0, disconnect: 0 };
  const comm = {
    calls,
    cfg: () => cfgObj,
    sendImpl: sendImpl || (() => Promise.resolve({ ok: true, reply: 'ACK PING' })),
    getState() { return Object.assign({}, stateObj); },
    setState(patch) { Object.assign(stateObj, patch); },
    getConfig() { return Object.assign({}, cfgObj); },
    setConfig(patch) { Object.assign(cfgObj, patch); return Object.assign({}, cfgObj); },
    resetConfig() { calls.resetConfig += 1; cfgObj = Object.assign({}, DEFAULTS); (listeners.config || []).forEach((fn) => fn()); return Object.assign({}, cfgObj); },
    connect() { calls.connect += 1; return Promise.resolve({ ok: true }); },
    disconnect() { calls.disconnect += 1; return undefined; },
    send(payload) { return comm.sendImpl(payload); },
    on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); }
  };
  return comm;
}

function makeEnv({ readyState = 'loading', storage, comm, app } = {}) {
  const els = new Map();
  const timers = [];
  const docListeners = {};
  function el(sel) {
    if (els.has(sel)) return els.get(sel);
    const handlers = {};
    const node = {
      sel, innerHTML: '', textContent: '', value: '', placeholder: '', title: '', className: '',
      hidden: false, disabled: false, children: [], style: {}, dataset: {},
      classList: { add() {}, remove() {}, toggle() { return false; }, contains() { return false; } },
      handlers,
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      removeEventListener() {}, focus() {}, select() {}, closest() { return null; },
      appendChild(child) { this.innerHTML += (child && child.innerHTML) || ''; return child; },
      removeChild(child) { return child; }
    };
    els.set(sel, node);
    return node;
  }
  const documentStub = {
    readyState, activeElement: null,
    body: { classList: { contains() { return false; } } },
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    querySelector(sel) { return el(sel); },
    querySelectorAll() { return []; },
    createElement() { return el('__created__'); }
  };
  const store = storage || makeStorage();
  const sandbox = {
    document: documentStub, localStorage: store, console, navigator: { userAgent: 'NodeUnit/1.0' },
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {}, URL: { createObjectURL() { return 'blob:unit'; }, revokeObjectURL() {} },
    Blob: globalThis.Blob, TextEncoder: globalThis.TextEncoder
  };
  vm.createContext(sandbox);
  sandbox.window = sandbox;
  if (comm) sandbox.DTComm = comm;
  if (app) sandbox.dt = { app };
  vm.runInContext(LINK_SRC, sandbox, { filename: 'js/link.js' });

  function fire(sel, type, ev) {
    const node = el(sel);
    const full = Object.assign({ preventDefault() {}, stopImmediatePropagation() {}, target: { closest() { return null; } } }, ev);
    (node.handlers[type] || []).forEach((fn) => fn.call(node, full));
  }
  return { sandbox, link: sandbox.DTLink, els, el, store, fire, timers };
}

test('日志加载：历史兼容（{t,text,lv}）、非法条目过滤、上限 200、时间戳保留', async () => {
  const arr = [];
  for (let i = 0; i < 250; i++) arr.push({ t: 1700000000000 + i, text: 'm' + i, lv: 'info' });
  arr.splice(3, 0, null, { t: 'bad' }, { text: 'no-ts' }, { t: 1 });
  const storage = makeStorage({ [LOG_KEY]: JSON.stringify(arr) });
  const { link } = makeEnv({ storage, comm: makeComm() });
  const p = hostJson(await link.diagPayload());
  assert.equal(p.logs.length, 200, '最多加载 200 条');
  assert.equal(p.logs[0].text, 'm0');
  assert.equal(p.logs[0].t, 1700000000000);
  assert.equal(typeof p.logs[0].t, 'number');
  assert.ok(p.logs.every((l) => typeof l.t === 'number' && typeof l.text === 'string'));
  assert.equal(p.app.version, 'web', '无 window.dt 时回退 web');
  assert.equal(typeof p.ua, 'string');
  assert.ok(Number.isFinite(Date.parse(p.exportedAt)));
});

test('损坏的 localStorage 内容不影响初始化（静默降级）', async () => {
  const storage = makeStorage({ [LOG_KEY]: '{not-json' });
  const { link } = makeEnv({ storage, comm: makeComm() });
  const p = hostJson(await link.diagPayload());
  assert.deepEqual(p.logs, []);
});

test('诊断包脱敏：配置口令类键名与 URL userinfo，日志口令式键值掩码+截断', async () => {
  const storage = makeStorage({
    [LOG_KEY]: JSON.stringify([
      { t: 1, lv: 'info', text: '发送 → password=abc123 token=tok999 ' + 'x'.repeat(1200) },
      { t: 2, lv: 'ok', text: '普通日志' }
    ])
  });
  const comm = makeComm({
    cfg: { mode: 'ws', wsUrl: 'ws://user:pass@10.0.0.2:8765', password: 'p@ss', token: 'tkn', apiKey: 'ak', nested: { secret: 's', keep: 7 } }
  });
  const { link } = makeEnv({ storage, comm });
  const p = hostJson(await link.diagPayload());
  assert.equal(p.link.config.password, '***');
  assert.equal(p.link.config.token, '***');
  assert.equal(p.link.config.apiKey, '***');
  assert.equal(p.link.config.nested.secret, '***');
  assert.equal(p.link.config.nested.keep, 7);
  assert.equal(p.link.config.wsUrl, 'ws://***@10.0.0.2:8765');
  const t0 = p.logs[0].text;
  assert.ok(t0.includes('password=***'), t0.slice(0, 80));
  assert.ok(t0.includes('token=***'));
  assert.ok(!t0.includes('abc123') && !t0.includes('tok999'));
  assert.ok(t0.length <= 520, `单条日志文本应截断: ${t0.length}`);
  assert.ok(t0.includes('…(+'));
  assert.equal(p.logs[1].text, '普通日志');
});

test('诊断包总字节预算：超 480KB 时裁剪最旧日志并标注 logsTruncated/logsOmitted', async () => {
  const arr = [];
  for (let i = 0; i < 200; i++) arr.push({ t: 1700000000000 + i, lv: 'info', text: 'L' + i + '-' + 'x'.repeat(800) });
  const storage = makeStorage({ [LOG_KEY]: JSON.stringify(arr) });
  const app = { info: async () => ({ version: '2.0.0-test', pad: 'p'.repeat(400 * 1024) }) };
  const { link } = makeEnv({ storage, comm: makeComm(), app });
  const p = await link.diagPayload();
  assert.equal(p.logsTruncated, true);
  assert.ok(p.logsOmitted > 0, `logsOmitted=${p.logsOmitted}`);
  assert.ok(p.logs.length > 0 && p.logs.length < 200, `kept=${p.logs.length}`);
  const bytes = Buffer.byteLength(JSON.stringify(p, null, 2), 'utf8');
  assert.ok(bytes <= 480 * 1024, `bytes=${bytes}`);
  assert.ok(p.logs.every((l) => l.text.length <= 520));
  assert.equal(p.app.version, '2.0.0-test');
});

test('app.info 失败时诊断包回退 web + error 字段', async () => {
  const app = { info: async () => { throw new Error('boom'); } };
  const { link } = makeEnv({ storage: makeStorage(), comm: makeComm(), app });
  const p = hostJson(await link.diagPayload());
  assert.equal(p.app.version, 'web');
  assert.ok(p.app.error.includes('app.info 读取失败'));
});

test('报文日志只写摘要：超长/口令不进日志，addLog 单条 ≤800 截断并写回 localStorage', async () => {
  const storage = makeStorage();
  const comm = makeComm({ sendImpl: () => Promise.resolve({ ok: false, error: 'E'.repeat(1000) }) });
  const env = makeEnv({ readyState: 'complete', storage, comm });
  env.el('#testPayload').value = 'PING';
  env.fire('#testSend', 'click');
  await delay(10);
  let stored = JSON.parse(env.store.getItem(LOG_KEY));
  assert.ok(stored.length >= 2);
  assert.ok(stored[0].text.startsWith('发送失败：'));
  assert.ok(stored[0].text.length <= 810, `len=${stored[0].text.length}`);
  assert.ok(stored[0].text.includes('…(+'));
  assert.equal(stored[1].text, '发送 → PING');

  comm.sendImpl = () => Promise.resolve({ ok: true, reply: 'ACK password=supersecret ' + 'R'.repeat(300) });
  env.fire('#testSend', 'click');
  await delay(10);
  stored = JSON.parse(env.store.getItem(LOG_KEY));
  assert.ok(stored[0].text.startsWith('接收 ←'));
  assert.ok(stored[0].text.includes('password=***'));
  assert.ok(!stored[0].text.includes('supersecret'));
  assert.ok(!stored[0].text.includes('R'.repeat(100)));
  assert.ok(stored[0].text.includes('字符)'));
  assert.ok(env.el('#logBox').innerHTML.includes('接收 ←'));
});

test('localStorage 配额不足/不可用：静默降级，日志仍在内存渲染', async () => {
  const storage = makeStorage();
  const comm = makeComm();
  const env = makeEnv({ readyState: 'complete', storage, comm });
  env.el('#testPayload').value = 'PING';
  env.fire('#testSend', 'click');
  await delay(10);
  const before = env.store.getItem(LOG_KEY);
  assert.ok(before && JSON.parse(before).length >= 2);

  storage.setQuota(true);
  env.fire('#testSend', 'click');
  await delay(10);
  assert.equal(env.store.getItem(LOG_KEY), before, '写入失败时不改动旧值');
  assert.ok(env.el('#logBox').innerHTML.includes('发送 → PING'), '内存日志仍渲染');
  storage.setQuota(false);
});

test('清空日志同时删除 localStorage 键', async () => {
  const storage = makeStorage({ [LOG_KEY]: JSON.stringify([{ t: 1, lv: 'info', text: 'old' }]) });
  const env = makeEnv({ readyState: 'complete', storage, comm: makeComm() });
  assert.ok(env.store.getItem(LOG_KEY));
  env.fire('#logClear', 'click');
  assert.equal(env.store.getItem(LOG_KEY), null);
  assert.ok(env.el('#logBox').innerHTML.includes('log-empty'));
});

test('恢复默认：调用 comm.resetConfig，已连接时断开并按默认配置重连', async () => {
  const storage = makeStorage();
  const comm = makeComm({ cfg: { mode: 'tcp', host: '10.9.9.9', port: 6000, password: 'x' }, state: { status: 'connected', mode: 'tcp' } });
  const env = makeEnv({ readyState: 'complete', storage, comm });
  env.fire('#cfgReset', 'click');
  await delay(30);
  assert.equal(comm.calls.disconnect, 1);
  assert.equal(comm.calls.resetConfig, 1);
  assert.equal(comm.calls.connect, 1);
  assert.deepEqual(hostJson(comm.cfg()), DEFAULTS);
  const logs = JSON.parse(storage.getItem(LOG_KEY));
  assert.ok(logs.some((l) => l.text.includes('已恢复默认配置')));
  assert.ok(logs.some((l) => l.text.includes('链路连接成功')));
  assert.ok(env.el('#toasts').innerHTML.includes('恢复默认'));
  assert.equal(env.el('#cfgReset').disabled, false);
});

test('恢复默认：未连接时不擅自重连；error 状态仅断开清理', async () => {
  const storage = makeStorage();
  const comm = makeComm({ cfg: { mode: 'tcp', host: '10.9.9.9', port: 6000, password: 'x' }, state: { status: 'disconnected', mode: 'tcp' } });
  const env = makeEnv({ readyState: 'complete', storage, comm });
  env.fire('#cfgReset', 'click');
  await delay(30);
  assert.equal(comm.calls.resetConfig, 1);
  assert.equal(comm.calls.connect, 0);
  assert.equal(comm.calls.disconnect, 0);
  let logs = JSON.parse(storage.getItem(LOG_KEY));
  assert.ok(logs.some((l) => l.text.includes('已恢复默认配置（模拟网关）')));

  comm.setState({ status: 'error', mode: 'tcp' });
  comm.calls.disconnect = 0;
  comm.calls.connect = 0;
  env.fire('#cfgReset', 'click');
  await delay(30);
  assert.equal(comm.calls.disconnect, 1, 'error 状态先清理');
  assert.equal(comm.calls.connect, 0, 'error 状态不擅自重连');
  assert.equal(comm.calls.resetConfig, 2);
});
