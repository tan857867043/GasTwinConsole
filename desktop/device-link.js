/* ==========================================================================
   TCP / 模拟网关链路（主进程）
   --------------------------------------------------------------------------
   · 展示端通过 IPC 调用 connect / disconnect / send，不直接接触 socket
   · 支持两种报文格式：
       line —— 文本行，发送时追加 \n，接收按 \n 分帧；暂无换行的残包保留 120ms 拼包窗口
       raw  —— 原始字节，按十六进制字符串收发；首块即视为一条应答，其余块转 unsolicited
   · mode=sim 时为内置模拟网关（收到报文回 ACK），用于无硬件环境联调
   · TCP 意外断线后按指数退避自动重连（autoReconnect / reconnectDelayMs / maxReconnectDelayMs）；
     设备协议未给出心跳帧定义，本模块不发送任何心跳/探测报文（见《项目总纲》第六节）
   · 定时器、未决 Promise、接收缓冲统一挂在实例上，disconnect() 一并清理；
     所有 socket 事件回调先校验 this.socket === socket，被替换/取消的旧 socket 不得再改状态
   ========================================================================== */
'use strict';
const net = require('net');
const { EventEmitter } = require('events');

const CFG_DEFAULTS = {
  mode: 'sim',
  host: '',
  port: 0,
  protocol: 'line',             // line | raw
  timeoutMs: 2000,              // 单条指令应答超时
  connectTimeoutMs: 5000,       // TCP 建连超时
  autoReconnect: true,          // TCP 意外断线自动重连
  reconnectDelayMs: 1000,       // 首次重连等待，逐次翻倍
  maxReconnectDelayMs: 10000    // 重连等待上限
};
const RX_LIMIT = 64 * 1024;     // 文本行残包 / 接收缓冲上限
const RX_FLUSH_MS = 120;        // 文本行暂无换行时的拼包窗口（沿用原行为）

// 秒数展示：50ms -> 0.05，1000ms -> 1，10000ms -> 10
function fmtSec(ms) {
  return String(Math.round(ms) / 1000);
}
// 时长参数：非正数/非数值回落到默认值，再做上下限钳制
function clampDur(v, min, max, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return dflt;
  return Math.min(max, Math.max(min, n));
}
function toHex(buf) {
  return Array.from(buf).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}
function parseHex(str) {
  const clean = String(str || '').replace(/[\s,]/g, '');
  if (!clean || clean.length % 2 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
  return Buffer.from(clean, 'hex');
}

class DeviceLink extends EventEmitter {
  constructor() {
    super();
    this.socket = null;
    this.state = { status: 'disconnected', mode: 'sim', target: '', detail: '' };
    this.pending = null;          // { resolve, protocol, timer }
    this.simTimers = new Set();
    this.cfg = null;
    this.rxBuffer = Buffer.alloc(0);
    this.rxTimer = null;
    this.connectTimer = null;
    this.connectWaiter = null;    // { socket, resolve }
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.manualStop = false;      // 用户显式 disconnect()/connect() 后为 true，不得自动重连
  }

  getState() { return Object.assign({}, this.state); }

  setState(patch) {
    const prev = this.state.status;
    this.state = Object.assign({}, this.state, patch);
    this.emit('state', Object.assign({}, this.state, { changed: prev !== this.state.status }));
  }

  connect(cfg) {
    this.disconnect(true);
    this.cfg = Object.assign({}, CFG_DEFAULTS, cfg || {});
    this.cfg.protocol = this.cfg.protocol === 'raw' ? 'raw' : 'line';
    this.manualStop = false;
    if (this.cfg.mode === 'sim') {
      this.reconnectAttempt = 0;
      this.setState({ status: 'connected', mode: 'sim', target: 'sim://gateway', detail: '内置模拟网关（主进程，回显 ACK）' });
      return Promise.resolve({ ok: true });
    }
    if (this.cfg.mode !== 'tcp') {
      this.setState({ status: 'error', mode: this.cfg.mode, target: '', detail: '桌面端仅支持模拟网关与 TCP 直连' });
      return Promise.resolve({ ok: false, error: '不支持的通讯方式' });
    }
    const host = String(this.cfg.host || '');
    const port = Number(this.cfg.port);
    if (!host || !Number.isInteger(port) || !(port > 0 && port < 65536)) {
      this.setState({ status: 'error', mode: 'tcp', target: '', detail: '设备地址或端口无效' });
      return Promise.resolve({ ok: false, error: '设备地址或端口无效' });
    }
    const target = host + ':' + port;
    this.reconnectAttempt = 0;
    this.setState({ status: 'connecting', mode: 'tcp', target, detail: '正在连接 ' + target + ' …' });
    return this._dial(target, host, port, false);
  }

  /* 建立一条 TCP 连接。isReconnect=true 表示自动重连拨号：
     拨号失败不落终态，由 _scheduleReconnect 继续退避重试。
     返回 Promise<{ok, error?}>；被 disconnect() 取消时以 {ok:false,error:'连接已取消'} 结算。 */
  _dial(target, host, port, isReconnect) {
    return new Promise(resolve => {
      const socket = new net.Socket();
      let settled = false;
      const waiter = {
        socket,
        resolve: res => {
          if (settled) return;
          settled = true;
          if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
          if (this.connectWaiter === waiter) this.connectWaiter = null;
          resolve(res);
        }
      };
      this.connectWaiter = waiter;
      this.socket = socket;
      socket.setNoDelay(true);

      // 拨号失败收尾：清掉定时器/销毁 socket 并结算 Promise；socket 已被替换时不再生效
      const failDial = (detail, errText) => {
        if (this.socket !== socket) return false;
        this.socket = null;
        try { socket.removeAllListeners(); socket.destroy(); } catch (e) {}
        if (isReconnect) {
          waiter.resolve({ ok: false, error: errText });
        } else {
          this.setState({ status: 'error', mode: 'tcp', target, detail });
          waiter.resolve({ ok: false, error: errText });
        }
        return true;
      };

      this.connectTimer = setTimeout(() => {
        if (this.socket !== socket) return;
        if (failDial('连接超时（' + target + ' 无响应）', '连接超时') && isReconnect) {
          this._scheduleReconnect(target);
        }
      }, clampDur(this.cfg && this.cfg.connectTimeoutMs, 50, 60000, CFG_DEFAULTS.connectTimeoutMs));

      socket.once('connect', () => {
        if (this.socket !== socket) return;
        if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
        this.reconnectAttempt = 0;
        this.rxBuffer = Buffer.alloc(0);
        this.setState({
          status: 'connected',
          mode: 'tcp',
          target,
          detail: (isReconnect ? 'TCP 已重新连接 ' : 'TCP 已连接 ') + target
        });
        waiter.resolve({ ok: true });
      });
      socket.on('data', chunk => {
        if (this.socket !== socket) return;
        this._onData(chunk);
      });
      socket.on('error', err => {
        if (this.socket !== socket) return;
        const msg = (err && err.code ? err.code + ' · ' : '') + (err && err.message ? err.message : '连接错误');
        if (this.connectWaiter && this.connectWaiter.socket === socket) {
          // 尚未建立连接就出错
          if (failDial('连接失败：' + msg, '连接失败：' + msg) && isReconnect) this._scheduleReconnect(target);
          return;
        }
        this._onSocketLost(socket, '链路异常：' + msg);
      });
      socket.on('close', () => {
        if (this.socket !== socket) return;
        if (this.connectWaiter && this.connectWaiter.socket === socket) {
          if (failDial('连接已关闭', '连接已关闭') && isReconnect) this._scheduleReconnect(target);
          return;
        }
        this._onSocketLost(socket, '设备已断开连接');
      });
      try {
        socket.connect({ host, port });
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        failDial('连接失败：' + msg, msg);
      }
    });
  }

  /* 已建立的连接意外丢失（error / close）。只有当前 socket 才能进入这里。 */
  _onSocketLost(socket, detail) {
    if (this.socket !== socket) return;
    this.socket = null;
    const target = this.state.target || '';
    this._failPending('连接已断开');
    this._clearRx();
    const wasConnected = this.state.status === 'connected';
    if (wasConnected && !this.manualStop && this.cfg && this.cfg.mode === 'tcp' && this.cfg.autoReconnect !== false) {
      this._scheduleReconnect(target);
      return;
    }
    this.setState({ status: 'disconnected', mode: 'tcp', target: '', detail });
  }

  /* 指数退避重连：delay = min(maxReconnectDelayMs, reconnectDelayMs * 2^attempt) */
  _scheduleReconnect(target) {
    if (this.manualStop) return;
    const cfg = this.cfg || {};
    if (cfg.mode !== 'tcp' || cfg.autoReconnect === false) return;
    if (this.reconnectTimer) return;
    const base = clampDur(cfg.reconnectDelayMs, 20, 60000, CFG_DEFAULTS.reconnectDelayMs);
    const cap = Math.max(base, clampDur(cfg.maxReconnectDelayMs, 20, 60000, CFG_DEFAULTS.maxReconnectDelayMs));
    const delay = Math.min(cap, base * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 30);
    this.setState({
      status: 'connecting',
      mode: 'tcp',
      target,
      detail: '连接中断，' + fmtSec(delay) + ' 秒后重连（第 ' + this.reconnectAttempt + ' 次）'
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualStop || !this.cfg || this.cfg.mode !== 'tcp') return;
      if (this.socket) return;
      const host = String(this.cfg.host || '');
      const port = Number(this.cfg.port);
      if (!host || !Number.isInteger(port) || !(port > 0 && port < 65536)) {
        this.setState({ status: 'error', mode: 'tcp', target, detail: '设备地址或端口无效，无法重连' });
        return;
      }
      this.setState({
        status: 'connecting',
        mode: 'tcp',
        target,
        detail: '正在重新连接 ' + target + ' …（第 ' + this.reconnectAttempt + ' 次）'
      });
      this._dial(target, host, port, true).catch(() => {});
    }, delay);
  }

  disconnect(silent) {
    this.manualStop = true;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
    const waiter = this.connectWaiter;
    this.connectWaiter = null;
    this.reconnectAttempt = 0;
    this._failPending('连接已关闭');
    for (const t of this.simTimers) clearTimeout(t);
    this.simTimers.clear();
    this._clearRx();
    if (this.socket) {
      const s = this.socket;
      this.socket = null;
      try { s.removeAllListeners(); s.destroy(); } catch (e) {}
    }
    if (waiter) {
      // 取消进行中的连接：结算未决 Promise；旧 socket 回调因 this.socket 已置空而全部失效
      waiter.resolve({ ok: false, error: '连接已取消' });
    }
    if (!silent) {
      const mode = this.state.mode;
      this.setState({ status: 'disconnected', mode, target: '', detail: '链路已断开' });
    }
  }

  _failPending(reason) {
    if (!this.pending) return;
    const p = this.pending;
    this.pending = null;
    clearTimeout(p.timer);
    p.resolve({ ok: false, error: reason });
  }

  _clearRx() {
    this.rxBuffer = Buffer.alloc(0);
    if (this.rxTimer) { clearTimeout(this.rxTimer); this.rxTimer = null; }
  }

  _clearRxTimer() {
    if (this.rxTimer) { clearTimeout(this.rxTimer); this.rxTimer = null; }
  }

  _onData(chunk) {
    if (!chunk || !chunk.length) return;
    const p = this.pending;
    // raw：首块即完整应答；无 pending 的块按 unsolicited 抛出
    if (p && p.protocol === 'raw') {
      this.pending = null;
      clearTimeout(p.timer);
      p.resolve({ ok: true, reply: toHex(chunk) });
      return;
    }
    if (!p && this.cfg && this.cfg.protocol === 'raw') {
      this._emitUnsolicited('raw', chunk);
      return;
    }
    // line：按 \n 分帧，未成行的残包留在 rxBuffer
    this.rxBuffer = this.rxBuffer.length ? Buffer.concat([this.rxBuffer, chunk]) : chunk;
    this._drainLines();
    if (this.rxBuffer.length > RX_LIMIT) {
      this._clearRx();
      const pend = this.pending;
      if (pend) {
        this.pending = null;
        clearTimeout(pend.timer);
        pend.resolve({ ok: false, error: '接收缓冲超过 64 KB 上限，已清空（未收到完整换行应答）' });
      }
      return;
    }
    if (this.rxBuffer.length === 0) { this._clearRxTimer(); return; }
    this._armRxTimer();
  }

  /* 逐行取出完整帧：有 pending 时首帧即应答，其余行 / 无 pending 时一律转 unsolicited */
  _drainLines() {
    let start = 0;
    let idx;
    while ((idx = this.rxBuffer.indexOf(0x0A, start)) >= 0) {
      let end = idx;
      if (end > start && this.rxBuffer[end - 1] === 0x0D) end--;
      const lineBuf = Buffer.from(this.rxBuffer.subarray(start, end));
      start = idx + 1;
      const pend = this.pending;
      if (pend) {
        this.pending = null;
        clearTimeout(pend.timer);
        this._clearRxTimer();
        pend.resolve({ ok: true, reply: lineBuf.toString('utf8') });
      } else {
        this.emit('unsolicited', { protocol: 'line', text: lineBuf.toString('utf8'), hex: toHex(lineBuf) });
      }
    }
    if (start > 0) this.rxBuffer = Buffer.from(this.rxBuffer.subarray(start));
  }

  _armRxTimer() {
    this._clearRxTimer();
    this.rxTimer = setTimeout(() => {
      this.rxTimer = null;
      this._flushRx();
    }, RX_FLUSH_MS);
  }

  /* 120ms 拼包窗口到点：残包按一条完整帧处理（沿用原「文本行暂无换行」行为） */
  _flushRx() {
    if (!this.rxBuffer.length) return;
    let lineBuf = this.rxBuffer;
    this.rxBuffer = Buffer.alloc(0);
    if (lineBuf[lineBuf.length - 1] === 0x0D) lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
    const text = lineBuf.toString('utf8');
    const pend = this.pending;
    if (pend) {
      this.pending = null;
      clearTimeout(pend.timer);
      pend.resolve({ ok: true, reply: text });
    } else {
      this.emit('unsolicited', { protocol: 'line', text, hex: toHex(lineBuf) });
    }
  }

  _emitUnsolicited(protocol, buf) {
    let trimmed = buf;
    while (trimmed.length && (trimmed[trimmed.length - 1] === 0x0A || trimmed[trimmed.length - 1] === 0x0D)) {
      trimmed = trimmed.subarray(0, trimmed.length - 1);
    }
    this.emit('unsolicited', { protocol, text: trimmed.toString('utf8'), hex: toHex(buf) });
  }

  send(payload) {
    const data = payload && payload.data != null ? String(payload.data) : '';
    const protocol = (payload && payload.protocol) || (this.cfg && this.cfg.protocol) || 'line';
    const timeoutMs = Math.max(200, Number(payload && payload.timeoutMs) || 2000);
    if (this.state.status !== 'connected') return Promise.resolve({ ok: false, error: '链路未连接' });

    if (this.cfg && this.cfg.mode === 'sim') {
      return new Promise(resolve => {
        const t = setTimeout(() => {
          this.simTimers.delete(t);
          if (this.state.status !== 'connected') return resolve({ ok: false, error: '链路已断开' });
          if (protocol === 'raw') {
            if (!parseHex(data)) return resolve({ ok: false, error: '十六进制报文格式不正确' });
            resolve({ ok: true, reply: '4F 4B' });          // "OK"
          } else {
            resolve({ ok: true, reply: 'ACK ' + (data || 'PING') });
          }
        }, 120);
        this.simTimers.add(t);
      });
    }

    if (!this.socket) return Promise.resolve({ ok: false, error: '链路未连接' });
    if (this.pending) return Promise.resolve({ ok: false, error: '上一条指令尚未应答，请稍后再试' });
    let buf;
    if (protocol === 'raw') {
      buf = parseHex(data);
      if (!buf) return Promise.resolve({ ok: false, error: '十六进制报文格式不正确（示例：01 03 00 00 00 01 84 0A）' });
    } else {
      buf = Buffer.from(data + '\n', 'utf8');
    }
    return new Promise(resolve => {
      const p = { resolve, protocol, timer: 0 };
      p.timer = setTimeout(() => {
        if (this.pending !== p) return;
        this.pending = null;
        resolve({ ok: false, error: '设备应答超时（' + timeoutMs + ' ms）' });
      }, timeoutMs);
      this.pending = p;
      try { this.socket.write(buf); }
      catch (err) {
        if (this.pending === p) this.pending = null;
        clearTimeout(p.timer);
        resolve({ ok: false, error: '发送失败：' + err.message });
      }
    });
  }
}

module.exports = { DeviceLink };
