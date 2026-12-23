/* ==========================================================================
   通讯层（展示端侧）— window.DTComm
   --------------------------------------------------------------------------
   定位：只负责“链路”，不包含任何业务指令（继电器等设备控制后续在此之上扩展）。
   传输通道：
     · bridge : Electron 桌面端 —— preload 注入的 window.dt.device 走 IPC，
                由主进程 net.Socket 持有 TCP 长连接
     · sim    : 浏览器演示环境 —— 内置模拟网关，收到报文后回 ACK
     · ws     : WebSocket 网关（浏览器 / 桌面均可用，JSON 报文）
   事件：state（链路状态）· config（配置变更）
   接口：getState / getConfig / setConfig / connect / disconnect / send
   ========================================================================== */
(function (global) {
  'use strict';

  var STORE_KEY = 'dt.comm.cfg.v2';
  var DEFAULT_CFG = {
    mode: 'sim',              // sim | tcp | ws
    host: '192.168.1.100',
    port: 502,
    protocol: 'line',         // line：文本行（\n 结尾）| raw：十六进制字节
    wsUrl: 'ws://127.0.0.1:8765',
    timeoutMs: 2000
  };
  var cfg = loadCfg();
  var bridge = (global.dt && global.dt.device) ? global.dt.device : null;
  var state = { status: 'disconnected', mode: cfg.mode, target: '', detail: '', since: Date.now() };
  var listeners = {};
  var sim = null, ws = null, wsSeq = 0, wsPending = {};

  function loadCfg() {
    var out = Object.assign({}, DEFAULT_CFG);
    try {
      var raw = global.localStorage && localStorage.getItem(STORE_KEY);
      if (raw) {
        var o = JSON.parse(raw);
        Object.keys(DEFAULT_CFG).forEach(function (k) { if (o[k] !== undefined) out[k] = o[k]; });
      }
    } catch (e) {}
    return out;
  }
  function saveCfg() {
    try { if (global.localStorage) localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch (e) {}
  }
  function on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); return function () { off(evt, fn); }; }
  function off(evt, fn) {
    var a = listeners[evt]; if (!a) return;
    var i = a.indexOf(fn); if (i >= 0) a.splice(i, 1);
  }
  function emit(evt, payload) {
    (listeners[evt] || []).slice().forEach(function (fn) { try { fn(payload); } catch (e) { console.warn('DTComm listener error', e); } });
  }
  function getState() {
    return { status: state.status, mode: state.mode, target: state.target, detail: state.detail, since: state.since, desktop: !!bridge };
  }
  function setState(patch) {
    var prev = state.status;
    Object.assign(state, patch);
    if (patch.status && patch.status !== prev) state.since = Date.now();
    emit('state', getState());
  }
  function getConfig() { return Object.assign({}, cfg); }
  function setConfig(patch) {
    Object.assign(cfg, patch);
    saveCfg();
    emit('config', getConfig());
    return getConfig();
  }

  /* ---------------- 浏览器模拟网关 ---------------- */
  function startSim() {
    stopSim();
    sim = {
      alive: true,
      reply: function (data, protocol) {
        return new Promise(function (resolve) {
          setTimeout(function () {
            if (!sim || !sim.alive) return resolve({ ok: false, error: '链路已断开' });
            var p = String(data == null ? '' : data);
            if (protocol === 'raw') {
              resolve({ ok: true, reply: '4F 4B' });   // "OK"
            } else {
              resolve({ ok: true, reply: 'ACK ' + (p || 'PING') });
            }
          }, 120 + Math.random() * 80);
        });
      }
    };
    setState({ status: 'connected', mode: 'sim', target: 'sim://gateway', detail: '模拟网关（回显 ACK）' });
  }
  function stopSim() { if (sim) { sim.alive = false; sim = null; } }

  /* ---------------- WebSocket 网关 ---------------- */
  function closeWs() {
    Object.keys(wsPending).forEach(function (k) { wsPending[k]({ ok: false, error: '连接已关闭' }); });
    if (ws) { try { ws.onclose = null; ws.close(); } catch (e) {} }
    ws = null;
  }
  function openWs(url) {
    return new Promise(function (resolve) {
      try { ws = new WebSocket(url); } catch (e) { return resolve({ ok: false, error: '地址无效: ' + e.message }); }
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return; settled = true;
        try { ws.close(); } catch (e) {}
        setState({ status: 'error', mode: 'ws', target: url, detail: '连接超时 ' + url });
        resolve({ ok: false, error: '连接超时' });
      }, 4000);
      ws.onopen = function () {
        if (settled) return; settled = true; clearTimeout(timer);
        setState({ status: 'connected', mode: 'ws', target: url, detail: 'WebSocket 网关' });
        resolve({ ok: true });
      };
      ws.onerror = function () {
        if (settled) return; settled = true; clearTimeout(timer);
        setState({ status: 'error', mode: 'ws', target: url, detail: '无法连接 ' + url });
        resolve({ ok: false, error: '无法连接 ' + url });
      };
      ws.onclose = function () {
        if (!settled) return;
        if (state.mode === 'ws') setState({ status: 'disconnected', mode: 'ws', target: '', detail: '连接已断开' });
      };
      ws.onmessage = function (ev) {
        var msg = null;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (msg && msg.id && wsPending[msg.id]) { wsPending[msg.id](msg); return; }
        if (msg && msg.type === 'state' && msg.status) {
          setState({ status: msg.status, mode: 'ws', target: url, detail: msg.detail || '' });
        }
      };
    });
  }
  function wsSend(data, protocol) {
    return new Promise(function (resolve) {
      if (!ws || ws.readyState !== 1) return resolve({ ok: false, error: 'WebSocket 未连接' });
      var id = ++wsSeq, done = false;
      var timer = setTimeout(function () {
        if (done) return; done = true; delete wsPending[id];
        resolve({ ok: false, error: '应答超时' });
      }, cfg.timeoutMs || 2000);
      wsPending[id] = function (msg) {
        if (done) return; done = true; clearTimeout(timer); delete wsPending[id];
        if (msg.ok === false) resolve({ ok: false, error: msg.error || '网关返回失败' });
        else resolve({ ok: true, reply: msg.reply != null ? String(msg.reply) : '' });
      };
      try { ws.send(JSON.stringify({ id: id, type: 'send', data: data, protocol: protocol || 'line' })); }
      catch (e) { clearTimeout(timer); delete wsPending[id]; resolve({ ok: false, error: '发送失败: ' + e.message }); }
    });
  }

  /* ---------------- Electron 主进程桥 ---------------- */
  if (bridge && bridge.onEvent) {
    bridge.onEvent(function (evt) {
      if (!evt || !evt.type) return;
      if (evt.type === 'state') {
        setState({ status: evt.status, mode: evt.mode || cfg.mode, target: evt.target || '', detail: evt.detail || '' });
      }
    });
  }

  /* ---------------- 对外接口 ---------------- */
  function connect(override) {
    if (override) setConfig(override);
    if (state.status === 'connecting') return Promise.resolve({ ok: false, error: '正在连接中' });
    closeWs();
    stopSim();
    if (cfg.mode === 'ws') {
      setState({ status: 'connecting', mode: 'ws', target: cfg.wsUrl, detail: '正在连接 ' + cfg.wsUrl + ' …' });
      return openWs(cfg.wsUrl);
    }
    if (bridge) {
      var target = cfg.mode === 'tcp' ? cfg.host + ':' + cfg.port : 'sim://gateway';
      setState({ status: 'connecting', mode: cfg.mode, target: target, detail: cfg.mode === 'tcp' ? '正在连接 ' + target + ' …' : '正在启动模拟网关…' });
      return bridge.connect(cfg).then(function (res) {
        if (res && res.ok === false) setState({ status: 'error', mode: cfg.mode, target: target, detail: res.error || '连接失败' });
        return res || { ok: true };
      });
    }
    // 纯浏览器：无法直接建立 TCP
    if (cfg.mode === 'tcp') {
      setState({ status: 'error', mode: 'tcp', target: cfg.host + ':' + cfg.port, detail: '浏览器环境无法直接建立 TCP 连接，请使用桌面端或改用 WebSocket 网关' });
      return Promise.resolve({ ok: false, error: '浏览器环境无法直接建立 TCP 连接，请使用桌面端' });
    }
    startSim();
    return Promise.resolve({ ok: true });
  }

  function disconnect() {
    closeWs();
    stopSim();
    if (bridge) { try { bridge.disconnect(); } catch (e) {} }
    setState({ status: 'disconnected', mode: cfg.mode, target: '', detail: '链路已断开' });
  }

  // 发送一条报文，返回 { ok, reply?, error? }
  function send(data, protocol) {
    if (state.status !== 'connected') return Promise.resolve({ ok: false, error: '链路未连接' });
    var proto = protocol || cfg.protocol || 'line';
    if (cfg.mode === 'ws') return wsSend(data, proto);
    if (bridge) return bridge.send({ data: data, protocol: proto, timeoutMs: cfg.timeoutMs || 2000 });
    if (sim) return sim.reply(data, proto);
    return Promise.resolve({ ok: false, error: '链路未就绪' });
  }

  global.DTComm = {
    isDesktop: !!bridge,
    getConfig: getConfig,
    setConfig: setConfig,
    getState: getState,
    connect: connect,
    disconnect: disconnect,
    send: send,
    on: on,
    off: off
  };

  // 启动时按已保存配置自动连接：模拟网关直接就绪；TCP 仅在桌面端尝试
  setTimeout(function () {
    if (cfg.mode === 'tcp' && !bridge) {
      setState({ status: 'disconnected', mode: 'tcp', target: cfg.host + ':' + cfg.port, detail: '浏览器环境不支持 TCP 直连，请在桌面端运行或切换模拟网关' });
      return;
    }
    if (cfg.mode === 'ws') return;
    connect();
  }, 0);
})(window);
