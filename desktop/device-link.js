/* ==========================================================================
   TCP / 模拟网关链路（主进程）
   --------------------------------------------------------------------------
   · 展示端通过 IPC 调用 connect / disconnect / send，不直接接触 socket
   · 支持两种报文格式：
       line —— 文本行，发送时追加 \n，收到首个数据块或换行即视为一条应答
       raw  —— 原始字节，按十六进制字符串收发
   · mode=sim 时为内置模拟网关（收到报文回 ACK），用于无硬件环境联调
   · 后续扩展设备控制（继电器等）只需在 send 的报文上做业务封装，链路层不变
   ========================================================================== */
'use strict';
const net = require('net');
const { EventEmitter } = require('events');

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
    this.pending = null;          // { resolve, timer, buffer }
    this.simTimers = new Set();
    this.cfg = null;
  }

  getState() { return Object.assign({}, this.state); }

  setState(patch) {
    const prev = this.state.status;
    this.state = Object.assign({}, this.state, patch);
    this.emit('state', Object.assign({}, this.state, { changed: prev !== this.state.status }));
  }

  connect(cfg) {
    this.disconnect(true);
    this.cfg = Object.assign({ mode: 'sim', host: '', port: 0, protocol: 'line', timeoutMs: 2000 }, cfg || {});
    if (this.cfg.mode === 'sim') {
      this.setState({ status: 'connected', mode: 'sim', target: 'sim://gateway', detail: '内置模拟网关（主进程，回显 ACK）' });
      return Promise.resolve({ ok: true });
    }
    if (this.cfg.mode !== 'tcp') {
      this.setState({ status: 'error', mode: this.cfg.mode, target: '', detail: '桌面端仅支持模拟网关与 TCP 直连' });
      return Promise.resolve({ ok: false, error: '不支持的通讯方式' });
    }
    const host = this.cfg.host, port = Number(this.cfg.port);
    if (!host || !(port > 0 && port < 65536)) {
      this.setState({ status: 'error', mode: 'tcp', target: '', detail: '设备地址或端口无效' });
      return Promise.resolve({ ok: false, error: '设备地址或端口无效' });
    }
    const target = host + ':' + port;
    this.setState({ status: 'connecting', mode: 'tcp', target, detail: '正在连接 ' + target + ' …' });
    return new Promise(resolve => {
      let settled = false;
      const finish = res => { if (settled) return; settled = true; clearTimeout(timer); resolve(res); };
      const socket = new net.Socket();
      this.socket = socket;
      socket.setNoDelay(true);
      const timer = setTimeout(() => {
        try { socket.destroy(); } catch (e) {}
        this.socket = null;
        this.setState({ status: 'error', mode: 'tcp', target, detail: '连接超时（' + target + ' 无响应）' });
        finish({ ok: false, error: '连接超时' });
      }, Math.max(1000, Number(this.cfg.connectTimeoutMs) || 5000));
      socket.once('connect', () => {
        clearTimeout(timer);
        this.setState({ status: 'connected', mode: 'tcp', target, detail: 'TCP 已连接 ' + target });
        finish({ ok: true });
      });
      socket.on('data', chunk => this._onData(chunk));
      socket.on('error', err => {
        const msg = (err && err.code ? err.code + ' · ' : '') + (err && err.message ? err.message : '连接错误');
        if (this.socket === socket) this.socket = null;
        this._failPending('链路异常：' + msg);
        if (this.state.status === 'connecting') {
          this.setState({ status: 'error', mode: 'tcp', target, detail: '连接失败：' + msg });
          finish({ ok: false, error: '连接失败：' + msg });
        } else {
          this.setState({ status: 'error', mode: 'tcp', target, detail: '链路异常：' + msg });
        }
      });
      socket.on('close', () => {
        if (this.socket === socket) this.socket = null;
        this._failPending('连接已断开');
        if (this.state.status === 'connected' || this.state.status === 'connecting') {
          this.setState({ status: 'disconnected', mode: 'tcp', target, detail: '设备已断开连接' });
          finish({ ok: false, error: '连接已关闭' });
        }
      });
      try { socket.connect({ host, port }); }
      catch (err) {
        clearTimeout(timer);
        this.setState({ status: 'error', mode: 'tcp', target, detail: '连接失败：' + err.message });
        finish({ ok: false, error: err.message });
      }
    });
  }

  disconnect(silent) {
    this._failPending('连接已关闭');
    for (const t of this.simTimers) clearTimeout(t);
    this.simTimers.clear();
    if (this.socket) {
      const s = this.socket;
      this.socket = null;
      try { s.removeAllListeners(); s.destroy(); } catch (e) {}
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

  _onData(chunk) {
    if (!this.pending) {
      this.emit('unsolicited', chunk);
      return;
    }
    const p = this.pending;
    p.buffer = Buffer.concat([p.buffer, chunk]);
    // 文本行模式：遇到换行或短超时后收包；原始字节模式：首个数据块即视为完整应答
    const text = p.buffer.toString('utf8');
    const hasLine = text.indexOf('\n') >= 0;
    if (p.protocol === 'raw' || hasLine) {
      clearTimeout(p.timer);
      this.pending = null;
      const reply = p.protocol === 'raw' ? toHex(p.buffer) : text.replace(/[\r\n]+$/g, '');
      p.resolve({ ok: true, reply });
      return;
    }
    // 文本行但暂无换行：等 120ms 看看是否还有后续分片
    clearTimeout(p.timer);
    p.timer = setTimeout(() => {
      if (this.pending !== p) return;
      this.pending = null;
      p.resolve({ ok: true, reply: text.replace(/[\r\n]+$/g, '') });
    }, 120);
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
      const p = { resolve, buffer: Buffer.alloc(0), protocol, timer: 0 };
      p.timer = setTimeout(() => {
        if (this.pending !== p) return;
        this.pending = null;
        resolve({ ok: false, error: '设备应答超时（' + timeoutMs + ' ms）' });
      }, timeoutMs);
      this.pending = p;
      try { this.socket.write(buf); }
      catch (err) {
        this.pending = null;
        clearTimeout(p.timer);
        resolve({ ok: false, error: '发送失败：' + err.message });
      }
    });
  }
}

module.exports = { DeviceLink };
