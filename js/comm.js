/* ==========================================================================
   通讯层（展示端侧）— window.DTComm
   --------------------------------------------------------------------------
   定位：只负责“链路”，不包含任何业务指令（继电器等设备控制后续在此之上扩展）。
   传输通道：
     · bridge : Electron 桌面端 —— preload 注入的 window.dt.device 走 IPC，
                由主进程 net.Socket 持有 TCP 长连接
     · sim    : 浏览器演示环境 —— 内置模拟网关，收到报文后回 ACK
     · ws     : WebSocket 网关（浏览器 / 桌面均可用，JSON 报文）
   事件（on(evt, fn) 订阅）：
     · state  { status, mode, target, detail, since, desktop } 链路状态
     · config { ...cfg } 配置变更（setConfig 后）
     · data   { protocol, text, hex, ts } 设备主动上报
              （主进程 device:event 的 {type:'unsolicited', protocol, text, hex}
              载荷，ts 为渲染进程接收时刻；渲染进程不轮询、不直接碰 socket）
   接口：getState / getConfig / setConfig / resetConfig / connect / disconnect / send / on / off
   状态机约定：
     · 连接代次 connSeq：每次 connect / disconnect 递增；在途的 bridge IPC 回调、
       ws 定时器与 socket 回调只有在代次一致时才能改 state（修复“连接中取消后
       5 s 又被写回 error”与 Promise 悬挂）。
     · connect() 返回的 Promise 在 disconnect() 时兜底结算为
       { ok:false, error:'连接已取消' }，调用方不会悬挂等待。
     · ws 错误态锁定：onerror 置 error 后用闭包局部 failed 标记锁定，随后同一
       socket 的 onclose 只做收尾与重连排程，不再覆写成 disconnected；旧 socket
       的 onclose / onerror 通过闭包 socket 与当前 ws 比较，不参与新连接状态。
     · 自动重连：仅限渲染侧自持的 ws 通道（桌面 TCP / 模拟网关的链路状态与
       重连归主进程 device-link），按 reconnectDelayMs 起、每轮 ×2、
       封顶 maxReconnectDelayMs 指数退避；cfg.autoReconnect=false 关闭。
     · 心跳：设备协议帧格式未提供，暂不实现（见项目总纲第六节知识缺口）。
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
    timeoutMs: 2000,          // 单条报文应答超时
    connectTimeoutMs: 5000,   // 建链超时（ws 握手 / 桌面桥等待）
    autoReconnect: true,      // 异常断开后是否自动重连
    reconnectDelayMs: 1000,   // 首次重连延迟
    maxReconnectDelayMs: 10000 // 重连退避上限
  };
  var cfg = loadCfg();
  var bridge = (global.dt && global.dt.device) ? global.dt.device : null;
  var state = { status: 'disconnected', mode: cfg.mode, target: '', detail: '', since: Date.now() };
  var listeners = {};
  var sim = null, ws = null, wsSeq = 0, wsPending = {};
  var connSeq = 0;            // 连接代次：在途异步回调的代次校验依据
  var pending = null;         // 当前 connect() 的 Promise 结算句柄 { seq, settled, resolve }
  var wsTimer = 0;            // ws 握手超时定时器（disconnect 时清理）
  var reconnectTimer = 0;     // 自动重连定时器
  var reconnectAttempt = 0;   // 当前连续重连次数（用于指数退避）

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
  // 恢复默认配置（DEFAULT_CFG）：仅重置配置并持久化/通知，不触碰链路状态机
  // （是否断开/重连由调用方按当前状态决定，见 js/link.js 的恢复默认按钮）
  function resetConfig() {
    cfg = Object.assign({}, DEFAULT_CFG);
    saveCfg();
    emit('config', getConfig());
    return getConfig();
  }

  /* ---------------- connect() 结算句柄（防悬挂） ---------------- */
  function settlePending(seq, res) {
    var p = pending;
    if (!p || p.seq !== seq || p.settled) return;
    p.settled = true;
    pending = null;
    try { p.resolve(res); } catch (e) {}
  }
  function cancelPending(res) {
    var p = pending;
    if (!p || p.settled) return;
    p.settled = true;
    pending = null;
    try { p.resolve(res || { ok: false, error: '连接已取消' }); } catch (e) {}
  }

  /* ---------------- 自动重连（仅渲染侧自持的 ws 通道） ---------------- */
  function cancelReconnect() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = 0; }
  }
  function scheduleReconnect(seq) {
    if (!cfg.autoReconnect) return;
    if (seq !== connSeq) return;
    if (reconnectTimer) return;
    if (cfg.mode !== 'ws') return;   // 桌面桥 / 模拟网关的重连不归本层
    var base = Math.max(200, Number(cfg.reconnectDelayMs) || 1000);
    var cap = Math.max(base, Number(cfg.maxReconnectDelayMs) || 10000);
    var delay = Math.min(cap, base * Math.pow(2, reconnectAttempt));
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(function () {
      reconnectTimer = 0;
      if (seq !== connSeq) return;
      if (state.status === 'connected' || state.status === 'connecting') return;
      if (cfg.mode !== 'ws') return;
      connect();
    }, delay);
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
    if (wsTimer) { clearTimeout(wsTimer); wsTimer = 0; }
    Object.keys(wsPending).forEach(function (k) { wsPending[k]({ ok: false, error: '连接已关闭' }); });
    if (ws) { try { ws.onclose = null; ws.close(); } catch (e) {} }
    ws = null;
  }
  function openWs(url, seq) {
    var sock;
    try { sock = new WebSocket(url); } catch (e) {
      var bad = '地址无效: ' + e.message;
      if (seq === connSeq) {
        setState({ status: 'error', mode: 'ws', target: url, detail: bad });
        settlePending(seq, { ok: false, error: bad });
      }
      return;
    }
    ws = sock;
    var settled = false;   // onopen / onerror / 超时只结算一次
    var failed = false;    // 错误态锁定：置 error 后 onclose 不得覆写为 disconnected
    var opened = false;
    var wait = Math.max(500, Number(cfg.connectTimeoutMs) || 5000);
    wsTimer = setTimeout(function () {
      wsTimer = 0;
      if (settled || ws !== sock) return;
      settled = true; failed = true;
      try { sock.close(); } catch (e) {}
      if (seq !== connSeq) return;
      setState({ status: 'error', mode: 'ws', target: url, detail: '连接超时 ' + url });
      settlePending(seq, { ok: false, error: '连接超时' });
      scheduleReconnect(seq);
    }, wait);
    sock.onopen = function () {
      if (settled || ws !== sock) return;
      settled = true; opened = true;
      if (wsTimer) { clearTimeout(wsTimer); wsTimer = 0; }
      if (seq !== connSeq) return;
      reconnectAttempt = 0;
      setState({ status: 'connected', mode: 'ws', target: url, detail: 'WebSocket 网关' });
      settlePending(seq, { ok: true });
    };
    sock.onerror = function () {
      if (ws !== sock) return;
      if (settled) {
        // 已连接后出错：锁定 error；onclose 只负责收尾与重连排程，不得改写状态
        if (opened && !failed) {
          failed = true;
          if (seq === connSeq) setState({ status: 'error', mode: 'ws', target: url, detail: '连接异常 ' + url });
        }
        return;
      }
      settled = true; failed = true;
      if (wsTimer) { clearTimeout(wsTimer); wsTimer = 0; }
      if (seq !== connSeq) return;
      setState({ status: 'error', mode: 'ws', target: url, detail: '无法连接 ' + url });
      settlePending(seq, { ok: false, error: '无法连接 ' + url });
      scheduleReconnect(seq);
    };
    sock.onclose = function () {
      if (ws !== sock) return;                // 新连接已接管，旧 socket 关闭不参与状态
      if (wsTimer) { clearTimeout(wsTimer); wsTimer = 0; }
      ws = null;
      if (seq !== connSeq) return;
      if (!settled) {                         // 既未 open 也未 error 就关闭
        settled = true; failed = true;
        setState({ status: 'error', mode: 'ws', target: url, detail: '连接已关闭 ' + url });
        settlePending(seq, { ok: false, error: '连接已关闭' });
        scheduleReconnect(seq);
        return;
      }
      if (failed) {                           // 错误态已锁定：保留 error 只排程重连
        scheduleReconnect(seq);
        return;
      }
      if (!opened) return;
      setState({ status: 'disconnected', mode: 'ws', target: '', detail: '连接已断开' });
      scheduleReconnect(seq);
    };
    sock.onmessage = function (ev) {
      if (ws !== sock) return;
      var msg = null;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg && msg.id && wsPending[msg.id]) { wsPending[msg.id](msg); return; }
      if (msg && msg.type === 'state' && msg.status) {
        if (seq === connSeq) setState({ status: msg.status, mode: 'ws', target: url, detail: msg.detail || '' });
      }
    };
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
      } else if (evt.type === 'unsolicited') {
        // 主进程主动上报（心跳/告警等）：只做转发，不参与状态机
        emit('data', {
          protocol: evt.protocol == null ? '' : String(evt.protocol),
          text: evt.text == null ? '' : String(evt.text),
          hex: evt.hex == null ? '' : String(evt.hex),
          ts: Date.now()
        });
      }
    });
  }

  /* ---------------- 对外接口 ---------------- */
  function connect(override) {
    if (override) setConfig(override);
    if (state.status === 'connecting') return Promise.resolve({ ok: false, error: '正在连接中' });
    cancelReconnect();
    var seq = ++connSeq;
    cancelPending({ ok: false, error: '连接被新的请求取代' });
    closeWs();
    stopSim();
    var done = new Promise(function (resolve) {
      pending = { seq: seq, settled: false, resolve: resolve };
    });
    if (cfg.mode === 'ws') {
      setState({ status: 'connecting', mode: 'ws', target: cfg.wsUrl, detail: '正在连接 ' + cfg.wsUrl + ' …' });
      openWs(cfg.wsUrl, seq);
      return done;
    }
    if (bridge) {
      var target = cfg.mode === 'tcp' ? cfg.host + ':' + cfg.port : 'sim://gateway';
      setState({ status: 'connecting', mode: cfg.mode, target: target, detail: cfg.mode === 'tcp' ? '正在连接 ' + target + ' …' : '正在启动模拟网关…' });
      var call;
      try { call = bridge.connect(cfg); } catch (e) { call = Promise.reject(e); }
      Promise.resolve(call).then(function (res) {
        if (seq !== connSeq) return;   // 已被 disconnect / 新一轮 connect 取代：不得改 state
        if (res && res.ok === false) setState({ status: 'error', mode: cfg.mode, target: target, detail: res.error || '连接失败' });
        settlePending(seq, res || { ok: true });
      }, function (err) {
        if (seq !== connSeq) return;
        var msg = '连接失败：' + (err && err.message ? err.message : String(err));
        setState({ status: 'error', mode: cfg.mode, target: target, detail: msg });
        settlePending(seq, { ok: false, error: msg });
      });
      return done;
    }
    // 纯浏览器：无法直接建立 TCP
    if (cfg.mode === 'tcp') {
      setState({ status: 'error', mode: 'tcp', target: cfg.host + ':' + cfg.port, detail: '浏览器环境无法直接建立 TCP 连接，请使用桌面端或改用 WebSocket 网关' });
      settlePending(seq, { ok: false, error: '浏览器环境无法直接建立 TCP 连接，请使用桌面端' });
      return done;
    }
    startSim();
    settlePending(seq, { ok: true });
    return done;
  }

  function disconnect() {
    connSeq += 1;                              // 使所有在途连接回调失效
    cancelReconnect();
    cancelPending({ ok: false, error: '连接已取消' });
    closeWs();
    stopSim();
    reconnectAttempt = 0;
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
    resetConfig: resetConfig,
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
