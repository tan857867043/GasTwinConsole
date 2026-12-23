/* DeviceLink 单元测试（node:test，零依赖）
   - 真实 net.createServer(127.0.0.1:0)：line 分帧 / 残包拼包 / 64KB 上限 / raw / unsolicited /
     自动重连（指数退避 + 封顶）/ 手动断开不重连 / autoReconnect:false / sim 网关
   - 「建连超时 / 连接中取消 / 旧 socket 身份校验」用本地 FakeSocket 覆盖
     （本机 loopback 无法稳定构造挂起的 TCP 握手，用可控 FakeSocket 保证确定性） */
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DeviceLink } = require('../desktop/device-link.js');

const wait = ms => new Promise(r => setTimeout(r, ms));

async function waitUntil(fn, timeoutMs = 2000, label = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (fn()) return true;
    await wait(10);
  }
  throw new Error('waitUntil 超时：' + label);
}

// 启动真实 TCP 测试服务（127.0.0.1 随机端口）
function listen(onConn) {
  return new Promise(resolve => {
    const sockets = new Set();
    const server = net.createServer(sock => {
      sockets.add(sock);
      sock.on('close', () => sockets.delete(sock));
      sock.on('error', () => {});
      try { onConn(sock, server); } catch (e) {}
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        server,
        sockets,
        close: () => new Promise(r => {
          for (const s of sockets) { try { s.destroy(); } catch (e) {} }
          server.close(() => r());
        })
      });
    });
  });
}

function track(link) {
  const states = [];
  const unsolicited = [];
  link.on('state', s => states.push(Object.assign({}, s)));
  link.on('unsolicited', u => unsolicited.push(u));
  return { states, unsolicited };
}

// 替换 net.Socket（device-link 在 connect 时才 new net.Socket()，因此可注入）
// 挂起的假 socket：connect() 永不回调 connect，用于构造建连超时/连接中取消
function patchNetSocket(opts = {}) {
  const orig = net.Socket;
  const created = [];
  class FakeSocket extends EventEmitter {
    constructor() {
      super();
      created.push(this);
      this.destroyed = false;
      this.written = [];
    }
    setNoDelay() {}
    connect() { /* 永不回调 connect，也不主动报错 */ }
    write(buf) { this.written.push(buf); return true; }
    destroy() { this.destroyed = true; }
    removeAllListeners(ev) {
      if (opts.keepListeners) return this;   // 模拟“事件已排队/监听仍在”的旧 socket
      return super.removeAllListeners(ev);
    }
  }
  net.Socket = FakeSocket;
  return { restore: () => { net.Socket = orig; }, created };
}

/* ---------------- 模拟网关 ---------------- */

test('mode=sim：启动即 connected，send 回显 ACK，默认配置补齐链路参数', async () => {
  const link = new DeviceLink();
  track(link);
  try {
    const res = await link.connect({ mode: 'sim' });
    assert.deepEqual(res, { ok: true });
    assert.equal(link.getState().status, 'connected');
    // cfg 默认值（connectTimeoutMs 等写进默认配置，供 UI/关于面板对齐）
    assert.equal(link.cfg.connectTimeoutMs, 5000);
    assert.equal(link.cfg.autoReconnect, true);
    assert.equal(link.cfg.reconnectDelayMs, 1000);
    assert.equal(link.cfg.maxReconnectDelayMs, 10000);
    const r = await link.send({ data: 'PING' });
    assert.deepEqual(r, { ok: true, reply: 'ACK PING' });
  } finally { link.disconnect(true); }
});

/* ---------------- 建连超时 / 取消 / 旧 socket 身份校验（FakeSocket） ---------------- */

test('TCP 建连超时：置 error 并结算 Promise，超时后不再有状态回写', async () => {
  const patch = patchNetSocket();
  const link = new DeviceLink();
  const t = track(link);
  try {
    const res = await link.connect({ mode: 'tcp', host: '127.0.0.1', port: 65000, connectTimeoutMs: 120 });
    assert.deepEqual(res, { ok: false, error: '连接超时' });
    assert.equal(link.getState().status, 'error');
    assert.match(link.getState().detail, /连接超时/);
    assert.equal(patch.created.length, 1);
    assert.equal(patch.created[0].destroyed, true, '超时后 socket 应被销毁');
    const n = t.states.length;
    await wait(300);
    assert.equal(t.states.length, n, '超时结算后不得再有状态回写');
  } finally { link.disconnect(true); patch.restore(); }
});

test('连接中 disconnect：未决 connect 以「连接已取消」结算，超时定时器清理且无迟到 error', async () => {
  const patch = patchNetSocket();
  const link = new DeviceLink();
  const t = track(link);
  try {
    const p = link.connect({ mode: 'tcp', host: '127.0.0.1', port: 65001, connectTimeoutMs: 150 });
    assert.equal(link.getState().status, 'connecting');
    await wait(30);
    link.disconnect();
    const res = await p;
    assert.deepEqual(res, { ok: false, error: '连接已取消' });
    assert.equal(link.getState().status, 'disconnected');
    const n = t.states.length;
    assert.equal(t.states[n - 1].status, 'disconnected');
    assert.equal(patch.created[0].destroyed, true);
    // 远超 connectTimeoutMs 之后仍不得出现 error 状态（原实现 5s 后仍回写 error）
    await wait(450);
    assert.equal(t.states.length, n, '取消后不得再写状态');
    assert.equal(link.getState().status, 'disconnected');
  } finally { link.disconnect(true); patch.restore(); }
});

test('旧 socket 身份校验：被取消的 socket 回调不得改 state 或 resolve', async () => {
  // keepListeners：模拟监听仍在/事件已排队的旧 socket，验证回调内 this.socket === socket 守卫
  const patch = patchNetSocket({ keepListeners: true });
  const link = new DeviceLink();
  const t = track(link);
  try {
    const p = link.connect({ mode: 'tcp', host: '127.0.0.1', port: 65002, connectTimeoutMs: 500 });
    const old = patch.created[0];
    link.disconnect();
    const res = await p;
    assert.deepEqual(res, { ok: false, error: '连接已取消' });
    const n = t.states.length;
    old.emit('error', Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    old.emit('close');
    assert.equal(link.getState().status, 'disconnected');
    assert.equal(t.states.length, n, '旧 socket 事件不得产生状态事件');
  } finally { link.disconnect(true); patch.restore(); }
});

/* ---------------- line 模式分帧（真实 TCP） ---------------- */

test('line：一次收到 "A\\nB\\n"，pending 得 A，其余 B 走 unsolicited {protocol,text,hex}', async () => {
  const srv = await listen(sock => {
    sock.on('data', () => { sock.write('A\nB\n'); });
  });
  const link = new DeviceLink();
  const t = track(link);
  try {
    const c = await link.connect({ mode: 'tcp', host: '127.0.0.1', port: srv.port, protocol: 'line', connectTimeoutMs: 1000, autoReconnect: false });
    assert.equal(c.ok, true);
    const r = await link.send({ data: 'PING', protocol: 'line', timeoutMs: 1000 });
    assert.deepEqual(r, { ok: true, reply: 'A' });
    await waitUntil(() => t.unsolicited.length >= 1, 1000, 'unsolicited B');
    assert.deepEqual(t.unsolicited[0], { protocol: 'line', text: 'B', hex: '42' });
  } finally { link.disconnect(true); await srv.close(); }
});

test('line：分片 "A" + "B\\n" 拼包为 AB', async () => {
  const srv = await listen(sock => {
    sock.once('data', () => {
      sock.write('A');
      setTimeout(() => sock.write('B\n'), 20);
    });
  });
  const link = new DeviceLink();
  const t = track(link);
  try {
    await link.connect({ mode: 'tcp', host: '127.0.0.1', port: srv.port, protocol: 'line', connectTimeoutMs: 1000, autoReconnect: false });
    const r = await link.send({ data: 'PING', protocol: 'line', timeoutMs: 1000 });
    assert.deepEqual(r, { ok: true, reply: 'AB' });
    assert.equal(t.unsolicited.length, 0);
  } finally { link.disconnect(true); await srv.close(); }
});

test('line：暂无换行时保留 120ms 短超时拼包（整包应答）', async () => {
  const srv = await listen(sock => {
    sock.once('data', () => { sock.write('AB'); });
  });
  const link = new DeviceLink();
  try {
    await link.connect({ mode: 'tcp', host: '127.0.0.1', port: srv.port, protocol: 'line', connectTimeoutMs: 1000, autoReconnect: false });
    const t0 = Date.now();
    const r = await link.send({ data: 'PING', protocol: 'line', timeoutMs: 2000 });
    const dt = Date.now() - t0;
    assert.deepEqual(r, { ok: true, reply: 'AB' });
    assert.ok(dt >= 90, '应等待约 120ms 拼包窗口，实际 ' + dt + ' ms');
  } finally { link.disconnect(true); await srv.close(); }
});

test('line：接收缓冲超过 64KB 清空并以明确中文错误失败', async () => {
  const chunk = Buffer.alloc(40 * 1024, 0x41);   // 40KB 无换行
  const srv = await listen(sock => {
    sock.once('data', () => {
      sock.write(chunk);
      setTimeout(() => sock.write(chunk), 30);   // 累计 80KB > 64KB
    });
  });
  const link = new DeviceLink();
  track(link);
  try {
    await link.connect({ mode: 'tcp', host: '127.0.0.1', port: srv.port, protocol: 'line', connectTimeoutMs: 1000, autoReconnect: false });
    const r = await link.send({ data: 'PING', protocol: 'line', timeoutMs: 2000 });
    assert.equal(r.ok, false);
    assert.match(r.error, /64 KB 上限/);
    assert.match(r.error, /已清空/);
    assert.equal(link.getState().status, 'connected', '超限只清缓冲，不应断开链路');
  } finally { link.disconnect(true); await srv.close(); }
});

/* ---------------- raw 模式 / unsolicited ---------------- */

test('raw：首块即应答（toHex 大写空格分隔），后续块无 pending 时 emit unsolicited', async () => {
  const srv = await listen(sock => {
    sock.once('data', () => {
      sock.write(Buffer.from([0x4F, 0x4B]));
      setTimeout(() => sock.write(Buffer.from('ZZ')), 40);
    });
  });
  const link = new DeviceLink();
  const t = track(link);
  try {
    await link.connect({ mode: 'tcp', host: '127.0.0.1', port: srv.port, protocol: 'raw', connectTimeoutMs: 1000, autoReconnect: false });
    const r = await link.send({ data: '01 02', protocol: 'raw', timeoutMs: 1000 });
    assert.deepEqual(r, { ok: true, reply: '4F 4B' });
    await waitUntil(() => t.unsolicited.length >= 1, 1000, 'raw unsolicited');
    assert.equal(t.unsolicited[0].protocol, 'raw');
    assert.equal(t.unsolicited[0].hex, '5A 5A');
    assert.equal(t.unsolicited[0].text, 'ZZ');
  } finally { link.disconnect(true); await srv.close(); }
});

test('line：无 pending 时收到数据 emit unsolicited（去行尾 \\r\\n）', async () => {
  let sockRef = null;
  const srv = await listen(sock => { sockRef = sock; });
  const link = new DeviceLink();
  const t = track(link);
  try {
    await link.connect({ mode: 'tcp', host: '127.0.0.1', port: srv.port, protocol: 'line', connectTimeoutMs: 1000, autoReconnect: false });
    await waitUntil(() => !!sockRef, 1000, 'server socket');
    sockRef.write('HELLO\r\n');
    await waitUntil(() => t.unsolicited.length >= 1, 1000, 'unsolicited HELLO');
    assert.deepEqual(t.unsolicited[0], { protocol: 'line', text: 'HELLO', hex: '48 45 4C 4C 4F' });
  } finally { link.disconnect(true); await srv.close(); }
});

/* ---------------- 断线自动重连 ---------------- */

test('TCP 意外断线自动重连（50ms 退避）：重新连上后可继续发送，成功后重置退避', async () => {
  let connCount = 0;
  const srv = await listen(sock => {
    connCount++;
    const nth = connCount;
    sock.on('data', () => {
      if (nth === 1) {
        sock.write('BYE\n');
        setTimeout(() => sock.destroy(), 20);   // 服务端主动断开
      } else {
        sock.write('PONG\n');
      }
    });
  });
  const link = new DeviceLink();
  const t = track(link);
  try {
    const c = await link.connect({
      mode: 'tcp', host: '127.0.0.1', port: srv.port, protocol: 'line',
      connectTimeoutMs: 500, reconnectDelayMs: 50, maxReconnectDelayMs: 200
    });
    assert.equal(c.ok, true);
    const r1 = await link.send({ data: 'PING', protocol: 'line', timeoutMs: 1000 });
    assert.deepEqual(r1, { ok: true, reply: 'BYE' });
    // 断开后进入重连：state=connecting 且 detail 写明「连接中断，Xs 后重连」
    await waitUntil(() => t.states.some(s => s.status === 'connecting' && /连接中断，.*后重连/.test(s.detail)), 2000, '重连状态');
    assert.ok(t.states.some(s => /连接中断，0\.05 秒后重连（第 1 次）/.test(s.detail)), '首次退避应为 50ms');
    await waitUntil(() => link.getState().status === 'connected' && connCount >= 2, 3000, '重新连上');
    assert.match(link.getState().detail, /TCP 已重新连接/);
    const r2 = await link.send({ data: 'PING', protocol: 'line', timeoutMs: 1000 });
    assert.deepEqual(r2, { ok: true, reply: 'PONG' });
    // 重连成功后 reconnectAttempt 已重置（下一次意外断线仍从首次退避 50ms 开始）
    assert.equal(link.reconnectAttempt, 0);
  } finally { link.disconnect(true); await srv.close(); }
});

test('重连拨号连续失败：指数退避翻倍并在 maxReconnectDelayMs 封顶', async () => {
  let firstSock = null;
  let first = true;
  const srv = await listen(sock => {
    if (first) { first = false; firstSock = sock; }
  });
  const link = new DeviceLink();
  const t = track(link);
  try {
    await link.connect({
      mode: 'tcp', host: '127.0.0.1', port: srv.port, protocol: 'line',
      connectTimeoutMs: 120, reconnectDelayMs: 40, maxReconnectDelayMs: 90
    });
    await waitUntil(() => !!firstSock, 1000, 'first connected');
    await srv.close();            // 关闭监听：后续重连拨号必然失败（连接被拒/超时）
    firstSock.destroy();          // 断开现有连接，触发自动重连
    await waitUntil(
      () => t.states.some(s => /后重连/.test(s.detail) && /第 3 次/.test(s.detail)),
      6000, '第三次重连调度'
    );
    const delays = t.states
      .map(s => String(s.detail || '').match(/连接中断，([0-9.]+) 秒后重连（第 (\d+) 次）/))
      .filter(Boolean)
      .map(m => ({ sec: Number(m[1]), n: Number(m[2]) }));
    assert.ok(delays.length >= 3, '应有至少 3 次重连调度：' + JSON.stringify(delays));
    assert.equal(delays[0].sec, 0.04);
    assert.equal(delays[1].sec, 0.08);
    assert.equal(delays[2].sec, 0.09, '第 3 次应被 maxReconnectDelayMs 封顶（90ms）');
    assert.equal(delays[delays.length - 1].sec, 0.09, '封顶后不再增长');
  } finally { link.disconnect(true); try { await srv.close(); } catch (e) {} }
});

test('用户显式 disconnect() 后不触发自动重连', async () => {
  let connCount = 0;
  let firstSock = null;
  const srv = await listen(sock => { connCount++; if (!firstSock) firstSock = sock; });
  const link = new DeviceLink();
  const t = track(link);
  try {
    await link.connect({
      mode: 'tcp', host: '127.0.0.1', port: srv.port, protocol: 'line',
      connectTimeoutMs: 500, reconnectDelayMs: 50, maxReconnectDelayMs: 200
    });
    await waitUntil(() => !!firstSock, 1000, 'connected');
    link.disconnect();
    assert.equal(link.getState().status, 'disconnected');
    const n = t.states.length;
    await wait(400);
    assert.equal(connCount, 1, '用户断开后不得再发起新连接');
    assert.equal(link.getState().status, 'disconnected');
    assert.equal(t.states.length, n, 'disconnect 后不得再有状态事件');
  } finally { link.disconnect(true); await srv.close(); }
});

test('autoReconnect:false 时断线不重连，state=disconnected', async () => {
  let connCount = 0;
  let firstSock = null;
  const srv = await listen(sock => { connCount++; if (!firstSock) firstSock = sock; });
  const link = new DeviceLink();
  track(link);
  try {
    await link.connect({
      mode: 'tcp', host: '127.0.0.1', port: srv.port, protocol: 'line',
      connectTimeoutMs: 500, autoReconnect: false
    });
    await waitUntil(() => !!firstSock, 1000, 'connected');
    firstSock.destroy();
    await waitUntil(() => link.getState().status === 'disconnected', 1000, 'disconnected');
    await wait(300);
    assert.equal(connCount, 1);
    assert.equal(link.getState().status, 'disconnected');
  } finally { link.disconnect(true); await srv.close(); }
});
