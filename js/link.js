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
  // 会话日志镜像到 localStorage（带版本 key）：初始化加载历史，追加即写回，清空同步删除；
  // 存储不可用/超限时静默降级（内存日志仍可用，不影响链路业务）
  var LOG_KEY = 'dt.link.log.v2';
  var MAX_LOG = 200;
  var MAX_LOG_TEXT = 800;   // 单条日志上限：防止大报文/长堆栈把 localStorage 与诊断包撑爆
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

  /* ---------------- 日志（内存 + localStorage 镜像，最多 MAX_LOG 条，保留时间戳） ---------------- */
  function normalizeLogs(arr) {
    if (!Array.isArray(arr)) return [];
    var out = [];
    for (var i = 0; i < arr.length && out.length < MAX_LOG; i++) {
      var l = arr[i];
      if (l && typeof l === 'object' && typeof l.t === 'number' && isFinite(l.t)) {
        out.push({ t: l.t, text: l.text == null ? '' : String(l.text), lv: l.lv == null ? 'info' : String(l.lv) });
      }
    }
    return out;
  }
  function loadLogs() {
    try {
      var ls = global.localStorage;
      var raw = ls && ls.getItem(LOG_KEY);
      return raw ? normalizeLogs(JSON.parse(raw)) : [];
    } catch (e) { return []; }
  }
  function saveLogs() {
    try {
      var ls = global.localStorage;
      if (!ls) return;
      ls.setItem(LOG_KEY, JSON.stringify(logs.slice(0, MAX_LOG)));
    } catch (e) {
      // 配额不足 / 存储被禁用：降到最近 1/4 再试一次，仍失败则静默放弃（日志不影响业务）
      try {
        var ls2 = global.localStorage;
        if (ls2) ls2.setItem(LOG_KEY, JSON.stringify(logs.slice(0, Math.max(1, MAX_LOG >> 2))));
      } catch (e2) {}
    }
  }
  function clearLogs() {
    try { var ls = global.localStorage; if (ls) ls.removeItem(LOG_KEY); } catch (e) {}
  }
  function clipText(s, max) {
    s = s == null ? '' : String(s);
    return s.length > max ? s.slice(0, max) + '…(+' + (s.length - max) + ')' : s;
  }
  function addLog(text, level) {
    logs.unshift({ t: Date.now(), text: clipText(text, MAX_LOG_TEXT), lv: level || 'info' });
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

  /* ---------------- 报文摘要（日志/诊断包脱敏） ----------------
     日志与诊断包不写报文原文：常见口令式键值先掩码，再截成前 N 字符摘要并附原文长度。
     不追求对任意自由文本的可靠脱敏（做不到），因此原则上只记摘要，不落原文。 */
  var LOG_PAYLOAD_PREVIEW = 48;
  var SENSITIVE_TEXT = /((?:pass(?:word|wd)?|pwd|secret|token|auth|api[-_]?key|private[-_]?key)\s*[:=]\s*)([^\s,;&]+)/ig;
  function maskSensitiveText(s) {
    return String(s == null ? '' : s).replace(SENSITIVE_TEXT, '$1***');
  }
  function summarizePayload(s) {
    var raw = String(s == null ? '' : s);
    var masked = maskSensitiveText(raw);
    if (masked.length <= LOG_PAYLOAD_PREVIEW) return masked;
    return masked.slice(0, LOG_PAYLOAD_PREVIEW) + '…(共' + raw.length + ' 字符)';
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
    if (replyEl) { replyEl.className = 'link-state'; replyEl.innerHTML = '<b>已发送</b><span>' + esc(summarizePayload(payload)) + '</span>'; }
    addLog('发送 → ' + summarizePayload(payload), 'info');
    C.send(payload).then(function (res) {
      if (res && res.ok) {
        var rep = res.reply != null && res.reply !== '' ? res.reply : '(无应答内容)';
        if (replyEl) { replyEl.className = 'link-state ok'; replyEl.innerHTML = '<b>收到应答</b><span>' + esc(rep) + '</span>'; }
        addLog('接收 ← ' + summarizePayload(rep), 'ok');
      } else {
        var err = (res && res.error) || '发送失败';
        if (replyEl) { replyEl.className = 'link-state off'; replyEl.innerHTML = '<b>发送失败</b><span>' + esc(err) + '</span>'; }
        addLog('发送失败：' + err, 'fail');
        toast('发送失败：' + err, 'err');
      }
    });
  }

  /* ---------------- 恢复默认配置（S-02） ----------------
     走 DTComm.resetConfig()（重置为 DEFAULT_CFG 并持久化）；当前已连接/连接中先按既有逻辑
     断开再用默认配置重连（默认模拟网关即时就绪），处于 error 状态则仅断开清理，不擅自重连。 */
  function configSummary(cfg) {
    if (cfg.mode === 'ws') return 'WebSocket ' + (cfg.wsUrl || '');
    if (cfg.mode === 'tcp') return 'TCP ' + (cfg.host || '') + ':' + (cfg.port || '');
    return '模拟网关';
  }
  function doResetConfig() {
    var st = C.getState();
    var wasActive = st.status === 'connected' || st.status === 'connecting';
    var btn = $('#cfgReset');
    if (btn) btn.disabled = true;
    // disconnect() 当前为同步实现，这里仍按 Promise 串行（兼容后续异步化），避免 IPC 时序假设
    var closing = (wasActive || st.status === 'error') ? C.disconnect() : null;
    Promise.resolve(closing).catch(function () { return null; }).then(function () {
      var cfg = C.resetConfig();
      syncConfigUI();
      renderState();
      if (wasActive) {
        addLog('已恢复默认配置（' + configSummary(cfg) + '），正在重新连接…', 'info');
        toast('已恢复默认配置，正在重新连接', 'ok');
        return Promise.resolve(C.connect()).then(function (res) {
          if (res && res.ok) addLog('链路连接成功（' + String(cfg.mode).toUpperCase() + '）', 'ok');
          else addLog('链路连接失败：' + ((res && res.error) || '未知错误'), 'fail');
        }, function (err) {
          addLog('链路连接失败：' + errText(err), 'fail');
        });
      }
      addLog('已恢复默认配置（' + configSummary(cfg) + '）', 'info');
      toast('已恢复默认配置', 'ok');
      return null;
    }).catch(function (err) {
      toast('恢复默认配置失败：' + errText(err), 'err');
    }).then(function () { if (btn) btn.disabled = false; });
  }

  /* ---------------- 导出诊断包（S-02） ----------------
     载荷：app（dt.app.info()；无桌面桥回退 {version:'web'}）/ exportedAt(ISO) / ua /
           link（链路状态 + 脱敏配置）/ logs（最近日志，逐条脱敏+截断，并按总字节预算裁剪）。
     落盘：桌面端 dt.app.exportDiag(payload) → Promise<{ok:true,path}|{ok:false,error}>（主进程写
           userData/logs/diag-<YYYYMMDD-HHMMSS>.json，契约上限 512 KB）；无该 API 时回退 Blob 下载同名 JSON。
     脱敏：配置/状态中口令类键名统一掩码，URL 内嵌 userinfo 与日志中的口令式键值同样掩码；
           日志只存报文摘要（前 48 字符 + 原始长度），诊断包不外发、仍含链路行为日志，外发前需人工确认。
     预算：按格式化后 JSON 字节 ≤ DIAG_BUDGET_BYTES 裁剪最旧日志，触发时标注 logsTruncated/logsOmitted。 */
  var SENSITIVE_KEY = /(pass(word|wd)?|pwd|secret|token|auth|credential|api[-_]?key|private[-_]?key)/i;
  var DIAG_MAX_LOG_TEXT = 500;
  var DIAG_BUDGET_BYTES = 480 * 1024;   // 契约 512 KB 上限留 32 KB 余量
  function maskUrl(s) { return s.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/@]*@)/i, '$1***@'); }
  function sanitize(v) {
    if (typeof v === 'string') return maskUrl(v);
    if (Array.isArray(v)) return v.map(sanitize);
    if (v && typeof v === 'object') {
      var out = {};
      Object.keys(v).forEach(function (k) { out[k] = SENSITIVE_KEY.test(k) ? '***' : sanitize(v[k]); });
      return out;
    }
    return v;
  }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function stampCompact(d) {
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
      pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  }
  function errText(err) { return (err && err.message) ? err.message : String(err); }
  function collectAppInfo() {
    var app = global.dt && global.dt.app;
    if (!app || typeof app.info !== 'function') return Promise.resolve({ version: 'web' });
    try {
      return Promise.resolve(app.info()).then(function (info) {
        return info && typeof info === 'object' ? info : { version: 'web' };
      }, function (err) {
        return { version: 'web', error: 'app.info 读取失败：' + errText(err) };
      });
    } catch (e) {
      return Promise.resolve({ version: 'web', error: 'app.info 调用失败：' + errText(e) });
    }
  }
  function byteLen(s) {
    try { if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length; } catch (e) {}
    try { return unescape(encodeURIComponent(s)).length; } catch (e) { return s.length; }
  }
  function trimDiagToBudget(payload) {
    if (byteLen(JSON.stringify(payload, null, 2)) <= DIAG_BUDGET_BYTES) return payload;
    var all = payload.logs;
    payload.logsTruncated = true;
    // 二分保留最近的 N 条日志，使格式化 JSON 落在预算内
    var lo = 0, hi = all.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      payload.logs = all.slice(0, mid);
      if (byteLen(JSON.stringify(payload, null, 2)) <= DIAG_BUDGET_BYTES) lo = mid; else hi = mid - 1;
    }
    payload.logs = all.slice(0, lo);
    payload.logsOmitted = all.length - lo;
    return payload;
  }
  function buildDiagPayload() {
    return collectAppInfo().then(function (appInfo) {
      var payload = {
        schema: 1,
        exportedAt: new Date().toISOString(),
        ua: (global.navigator && global.navigator.userAgent) || '',
        app: sanitize(appInfo),
        link: { state: sanitize(C.getState()), config: sanitize(C.getConfig()) },
        // S-5：宿主导航与查看器切站状态机事件序列（环形缓冲最近 100 条），便于断点回放
        nav: global.__dtApp && global.__dtApp.navState
          ? { state: sanitize(global.__dtApp.navState()), log: sanitize(global.__dtApp.navLog ? global.__dtApp.navLog() : []) }
          : undefined,
        logs: logs.slice(0, MAX_LOG).map(function (l) {
          return { t: l.t, lv: l.lv, text: maskSensitiveText(clipText(l.text, DIAG_MAX_LOG_TEXT)) };
        })
      };
      return trimDiagToBudget(payload);
    });
  }
  function browserDownloadDiag(text, fileName) {
    var blob = new Blob([text], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 0);
    }, 0);
  }
  function doExportDiag() {
    var btn = $('#diagExport');
    if (btn) btn.disabled = true;
    var fileName = 'diag-' + stampCompact(new Date()) + '.json';
    function done(ok, msg) {
      if (btn) btn.disabled = false;
      if (ok) { addLog(msg, 'ok'); toast(msg, 'ok'); }
      else { addLog('诊断包导出失败：' + msg, 'fail'); toast('诊断包导出失败：' + msg, 'err'); }
    }
    buildDiagPayload().then(function (payload) {
      var app = global.dt && global.dt.app;
      if (app && typeof app.exportDiag === 'function') {
        return Promise.resolve(app.exportDiag(payload)).then(function (res) {
          if (res && res.ok) done(true, '诊断包已导出（本机路径）：' + (res.path || fileName));
          else done(false, (res && res.error) || '主进程未返回导出路径');
        });
      }
      // 浏览器预览 / 无桌面导出能力：Blob 触发下载
      browserDownloadDiag(JSON.stringify(payload, null, 2), fileName);
      done(true, '诊断包已下载：' + fileName);
    }).catch(function (err) {
      done(false, errText(err));
    });
  }

  /* ---------------- 抽屉开关 ---------------- */
  var drawerReturnFocus = null;
  function drawerFocusables() {
    var root = $('#linkDrawer');
    if (!root) return [];
    return Array.prototype.slice.call(root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter(function (x) {
      return !x.disabled && x.offsetParent !== null;
    });
  }
  function openDrawer() {
    renderState(); renderLogs(); syncConfigUI();
    drawerReturnFocus = document.activeElement;
    $('#linkDrawer').classList.add('open');
    $('#linkDrawer').setAttribute('aria-hidden', 'false');
    $('#linkMask').classList.add('open');
    var f = drawerFocusables();
    if (f.length) f[0].focus();
  }
  function closeDrawer() {
    $('#linkDrawer').classList.remove('open');
    $('#linkDrawer').setAttribute('aria-hidden', 'true');
    $('#linkMask').classList.remove('open');
    if (drawerReturnFocus && drawerReturnFocus.focus) { try { drawerReturnFocus.focus(); } catch (e) {} }
    drawerReturnFocus = null;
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
    $('#cfgReset').addEventListener('click', doResetConfig);
    $('#diagExport').addEventListener('click', doExportDiag);
    $('#logClear').addEventListener('click', function () { logs = []; clearLogs(); renderLogs(); });

    C.on('state', function () { renderState(); });
    C.on('config', function () { syncConfigUI(); });

    // Esc：优先关闭链路抽屉（capture 阶段先于 app.js 注册并阻止其继续处理）
    document.addEventListener('keydown', function (e) {
      if (!isDrawerOpen()) return;
      if (e.key === 'Escape') { closeDrawer(); e.stopImmediatePropagation(); e.preventDefault(); return; }
      if (e.key === 'Tab') {
        var f = drawerFocusables();
        if (!f.length) return;
        var idx = f.indexOf(document.activeElement);
        if (e.shiftKey && idx <= 0) { f[f.length - 1].focus(); e.preventDefault(); }
        else if (!e.shiftKey && idx === f.length - 1) { f[0].focus(); e.preventDefault(); }
      }
    }, true);

    // 初始化：DOMContentLoaded 可能晚于通讯层的自动连接，这里主动同步一次界面
    renderState(); renderLogs(); syncConfigUI();
  }

  global.DTLink = {
    openDrawer: openDrawer,
    closeDrawer: closeDrawer,
    isDrawerOpen: isDrawerOpen,
    toast: toast,
    refresh: renderState,
    resetConfig: doResetConfig,
    exportDiag: doExportDiag,
    diagPayload: buildDiagPayload
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})(window);
