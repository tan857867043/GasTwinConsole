/* ==========================================================================
   通讯链路面板 — window.DTLink
   --------------------------------------------------------------------------
   依赖：window.DTComm（通讯层）
   负责：顶栏链路状态胶囊、通讯链路抽屉（方式切换 / 地址配置 / 连接 / 收发测试 / 日志）
   说明：本面板只做“链路”，不包含继电器等业务控制；后续设备控制可直接复用 DTComm.send。
   ========================================================================== */
(function (global) {
  'use strict';

  var C = global.DTComm;
  var LOG_KEY = 'dt.link.log.v2';
  var MAX_LOG = 60;
  var logs = loadLogs();

  function $(s, el) { return (el || document).querySelector(s); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function hhmmss(d) {
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  /* ---------------- Toast ---------------- */
  function toast(msg, type) {
    var box = $('#toasts');
    if (!box) return;
    var el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.innerHTML = '<i></i><span>' + esc(msg) + '</span>';
    box.appendChild(el);
    while (box.children.length > 4) box.removeChild(box.firstChild);
    setTimeout(function () {
      el.classList.add('out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 260);
    }, 2400);
  }

  /* ---------------- 日志 ---------------- */
  function loadLogs() {
    try {
      var raw = localStorage.getItem(LOG_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.slice(0, MAX_LOG) : [];
    } catch (e) { return []; }
  }
  function saveLogs() { try { localStorage.setItem(LOG_KEY, JSON.stringify(logs.slice(0, MAX_LOG))); } catch (e) {} }
  function addLog(text, level) {
    logs.unshift({ t: Date.now(), text: text, lv: level || 'info' });
    if (logs.length > MAX_LOG) logs.length = MAX_LOG;
    saveLogs();
    renderLogs();
  }
  function renderLogs() {
    var box = $('#logBox');
    if (!box) return;
    if (!logs.length) { box.innerHTML = '<div class="log-empty">暂无记录</div>'; return; }
    box.innerHTML = logs.map(function (l) {
      return '<div class="log-row"><time>' + hhmmss(new Date(l.t)) + '</time><span class="' + esc(l.lv) + '">' + esc(l.text) + '</span></div>';
    }).join('');
  }

  /* ---------------- 状态展示 ---------------- */
  function renderState() {
    var st = C.getState();
    var cfg = C.getConfig();
    var pill = $('#linkPill');
    var pillTxt = $('#linkPillTxt');
    var cls = 'chip link ', label = '未连接';
    if (st.status === 'connected') {
      if (st.mode === 'sim') { cls += 'sim'; label = '模拟网关'; }
      else if (st.mode === 'tcp') { cls += 'on'; label = 'TCP 已连接'; }
      else { cls += 'on'; label = 'WS 已连接'; }
    } else if (st.status === 'connecting') { cls += 'connecting'; label = '连接中…'; }
    else if (st.status === 'error') { cls += 'off'; label = '链路异常'; }
    else { cls += 'off'; label = '链路未连接'; }
    if (pill) { pill.className = cls; pill.title = (st.target || '未连接') + ' · 点击查看通讯链路'; }
    if (pillTxt) pillTxt.textContent = label;

    var stateEl = $('#linkState');
    if (stateEl) {
      var kind = st.status === 'connected' ? 'ok' : st.status === 'connecting' ? 'connecting' : st.status === 'error' ? 'off' : '';
      stateEl.className = 'link-state ' + kind;
      var head = st.status === 'connected' ? (st.mode === 'sim' ? '模拟网关已连接' : '已连接 · ' + st.target)
        : st.status === 'connecting' ? '正在连接…' : st.status === 'error' ? '连接失败' : '未连接';
      stateEl.innerHTML = '<b>' + esc(head) + '</b><span>' + esc(st.detail || (st.status === 'connected' ? st.target : '点击右侧按钮建立链路')) + '</span>';
    }
    var hint = $('#linkModeHint');
    if (hint) hint.textContent = cfg.mode === 'sim' ? '模拟网关' : cfg.mode === 'tcp' ? (st.mode === 'tcp' && st.status === 'connected' ? 'TCP ' + st.target : '主进程 TCP 客户端') : 'WebSocket 网关';
    var tgl = $('#linkToggle');
    if (tgl) {
      var on = st.status === 'connected' || st.status === 'connecting';
      tgl.textContent = st.status === 'connecting' ? '取消' : on ? '断开' : '连接';
      tgl.className = 'btn sm ' + (on ? '' : 'primary');
    }
    var ab = $('#abLink');
    if (ab) ab.textContent = label;
  }

  /* ---------------- 配置表单 ---------------- */
  function syncConfigUI() {
    var cfg = C.getConfig();
    var seg = $('#modeSeg');
    if (seg) Array.prototype.forEach.call(seg.children, function (b) { b.classList.toggle('on', b.dataset.mode === cfg.mode); });
    var fields = $('#tcpFields');
    if (fields) fields.style.display = cfg.mode === 'sim' ? 'none' : '';
    var host = $('#cfgHost'), port = $('#cfgPort'), proto = $('#cfgProto');
    var hostLabel = $('#cfgHostLabel'), portField = $('#cfgPortField');
    if (cfg.mode === 'ws') {
      if (hostLabel) hostLabel.textContent = '网关地址';
      if (host) { host.placeholder = 'ws://127.0.0.1:8765'; if (document.activeElement !== host) host.value = cfg.wsUrl; }
      if (portField) portField.style.display = 'none';
    } else {
      if (hostLabel) hostLabel.textContent = '设备地址';
      if (host) { host.placeholder = '192.168.1.100'; if (document.activeElement !== host) host.value = cfg.host; }
      if (portField) portField.style.display = '';
      if (port && document.activeElement !== port) port.value = cfg.port;
    }
    if (proto) proto.value = cfg.protocol;
  }
  function readConfigUI() {
    var onBtn = $('#modeSeg .on');
    var mode = onBtn && onBtn.dataset ? onBtn.dataset.mode : 'sim';
    var host = ($('#cfgHost').value || '').trim();
    var port = parseInt($('#cfgPort').value, 10);
    var patch = {
      mode: mode,
      host: host || (mode === 'ws' ? 'ws://127.0.0.1:8765' : '192.168.1.100'),
      port: isNaN(port) ? 502 : port,
      protocol: $('#cfgProto').value || 'line'
    };
    if (mode === 'ws') patch.wsUrl = host || 'ws://127.0.0.1:8765';
    return patch;
  }

  function doConnect() {
    var st = C.getState();
    if (st.status === 'connected' || st.status === 'connecting') {
      C.disconnect();
      addLog('链路已断开', 'info');
      return;
    }
    var patch = readConfigUI();
    if (patch.mode === 'tcp') {
      if (!patch.host) { toast('请填写设备地址', 'warn'); return; }
      if (!(patch.port > 0 && patch.port < 65536)) { toast('端口范围应为 1–65535', 'warn'); return; }
    }
    C.setConfig(patch);
    addLog('正在连接 ' + (patch.mode === 'tcp' ? 'TCP ' + patch.host + ':' + patch.port : patch.mode === 'ws' ? patch.wsUrl : '模拟网关'), 'info');
    C.connect(patch).then(function (res) {
      if (res && res.ok) addLog('链路连接成功（' + patch.mode.toUpperCase() + '）', 'ok');
      else addLog('链路连接失败：' + ((res && res.error) || '未知错误'), 'fail');
    });
  }

  /* ---------------- 链路测试 ---------------- */
  function doTestSend() {
    if (C.getState().status !== 'connected') { toast('链路未连接，请先建立连接', 'warn'); return; }
    var cfg = C.getConfig();
    var input = $('#testPayload');
    var raw = (input.value || '').trim();
    var payload;
    if (cfg.protocol === 'raw') {
      payload = raw || '01 03 00 00 00 01 84 0A';
      var clean = payload.replace(/[\s,]/g, '');
      if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2) { toast('十六进制报文格式不正确（示例：01 03 00 00 00 01 84 0A）', 'warn'); return; }
    } else {
      payload = raw || 'PING';
    }
    if (input && !input.value) input.value = payload;
    var replyEl = $('#testReply');
    if (replyEl) { replyEl.className = 'link-state'; replyEl.innerHTML = '<b>已发送</b><span>' + esc(payload) + '</span>'; }
    addLog('发送 → ' + payload, 'info');
    C.send(payload).then(function (res) {
      if (res && res.ok) {
        var rep = res.reply != null && res.reply !== '' ? res.reply : '(无应答内容)';
        if (replyEl) { replyEl.className = 'link-state ok'; replyEl.innerHTML = '<b>收到应答</b><span>' + esc(rep) + '</span>'; }
        addLog('接收 ← ' + rep, 'ok');
      } else {
        var err = (res && res.error) || '发送失败';
        if (replyEl) { replyEl.className = 'link-state off'; replyEl.innerHTML = '<b>发送失败</b><span>' + esc(err) + '</span>'; }
        addLog('发送失败：' + err, 'fail');
        toast('发送失败：' + err, 'err');
      }
    });
  }

  /* ---------------- 抽屉开关 ---------------- */
  function openDrawer() {
    renderState(); renderLogs(); syncConfigUI();
    $('#linkDrawer').classList.add('open');
    $('#linkDrawer').setAttribute('aria-hidden', 'false');
    $('#linkMask').classList.add('open');
  }
  function closeDrawer() {
    $('#linkDrawer').classList.remove('open');
    $('#linkDrawer').setAttribute('aria-hidden', 'true');
    $('#linkMask').classList.remove('open');
  }
  function isDrawerOpen() { return $('#linkDrawer').classList.contains('open'); }

  function bind() {
    $('#linkPill').addEventListener('click', openDrawer);
    $('#linkDrawerClose').addEventListener('click', closeDrawer);
    $('#linkMask').addEventListener('click', closeDrawer);

    $('#modeSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-mode]');
      if (!b) return;
      Array.prototype.forEach.call(this.children, function (x) { x.classList.toggle('on', x === b); });
      // 切换通讯方式时先断开旧链路，避免“已连接”状态与新方式不一致
      if (C.getState().status !== 'disconnected') { C.disconnect(); addLog('切换通讯方式，已断开原链路', 'info'); }
      C.setConfig({ mode: b.dataset.mode });
      syncConfigUI();
      renderState();
    });
    ['#cfgHost', '#cfgPort'].forEach(function (sel) {
      $(sel).addEventListener('change', function () { C.setConfig(readConfigUI()); syncConfigUI(); });
    });
    $('#cfgProto').addEventListener('change', function () { C.setConfig({ protocol: this.value }); });
    $('#linkToggle').addEventListener('click', doConnect);
    $('#testSend').addEventListener('click', doTestSend);
    $('#testPayload').addEventListener('keydown', function (e) { if (e.key === 'Enter') doTestSend(); });
    $('#logClear').addEventListener('click', function () { logs = []; saveLogs(); renderLogs(); });

    C.on('state', function () { renderState(); });
    C.on('config', function () { syncConfigUI(); });

    // Esc：优先关闭链路抽屉（capture 阶段先于 app.js 注册并阻止其继续处理）
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (isDrawerOpen()) { closeDrawer(); e.stopImmediatePropagation(); e.preventDefault(); }
    }, true);

    // 初始化：DOMContentLoaded 可能晚于通讯层的自动连接，这里主动同步一次界面
    renderState(); renderLogs(); syncConfigUI();
  }

  global.DTLink = {
    openDrawer: openDrawer,
    closeDrawer: closeDrawer,
    isDrawerOpen: isDrawerOpen,
    toast: toast,
    refresh: renderState
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})(window);
