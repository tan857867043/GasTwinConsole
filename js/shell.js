/* ==========================================================================
   展示端桌面外壳交互 — 菜单栏 / 工具栏 / 停靠面板分隔条 / 检查器标签页
   --------------------------------------------------------------------------
   仅负责外壳行为与占位数据渲染；地图、站场详情、三维视图由 js/app.js 驱动。
   占位数据集中在本文件 PLACEHOLDER 中，后续接入实时数据源时替换即可。
   ========================================================================== */
(function (global) {
  'use strict';

  function $(s, el) { return (el || document).querySelector(s); }
  function $$(s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------- 占位数据（只保留字段名与结构，数值位统一以 "—" 呈现） ----------------
     管段名称等业务标识一律从 GAS_DATA 派生（单一数据源），不再在本文件重复硬编码。 */
  function linkNames() {
    var g = global.GAS_DATA;
    if (!g || !Array.isArray(g.links) || !g.links.length) return [];
    return g.links.map(function (l) { return l.name || (l.a + '—' + l.b); });
  }
  var PLACEHOLDER = {
    // 管线段压力排行：管段名称来自 GAS_DATA.links
    get pressures() { return linkNames().map(function (name) { return { name: name }; }); },
    // 月度输量对比：保留月份轴
    compare: {
      months: ['一月', '二月', '三月', '四月', '五月', '六月', '七月']
    },
    // 管网运行参数：保留字段名
    params: ['平均管压', '平均管温', '今日累计输量', '计量偏差', '在线设备', '通讯中断']
  };

  /* ---------------- 主菜单浮层 ---------------- */
  function visibleMenuItems() {
    return $$('#menubar .menu-item').filter(function (el) { return el.offsetParent !== null && !el.disabled; });
  }
  function openMenu(focusFirst) {
    var bar = $('#menubar'), btn = $('#menuBtn');
    if (!bar) return;
    bar.classList.add('open');
    if (btn) { btn.classList.add('on'); btn.setAttribute('aria-expanded', 'true'); }
    if (focusFirst) {
      var items = visibleMenuItems();
      if (items.length) items[0].focus();
    }
  }
  function closeMenus(restoreFocus) {
    var bar = $('#menubar'), btn = $('#menuBtn');
    if (bar) bar.classList.remove('open');
    if (btn) {
      btn.classList.remove('on');
      btn.setAttribute('aria-expanded', 'false');
      if (restoreFocus) btn.focus();
    }
  }
  function toggleMenu(focusFirst) {
    var bar = $('#menubar');
    if (!bar) return;
    var open = !bar.classList.contains('open');
    closeMenus(false);
    if (open) openMenu(focusFirst);
    else { var btn = $('#menuBtn'); if (btn) btn.focus(); }
  }
  /* ---------------- 命令表（唯一分发入口） ----------------
     菜单点击（data-cmd）、外壳快捷键与脚本调用统一走 runCmd() → resolveCommand() 查表；
     命令实现只登记在 COMMANDS / DYNAMIC_COMMANDS 中，不再用 if/else 串字符串判断。
     · 静态命令 COMMANDS[cmd] = { label?, run(app, arg) }
     · 动态命令 DYNAMIC_COMMANDS.<name> = { prefix, label?, run(app, arg) }（station:<id>）
     · 行为约定（与拆分前一致）：__dtApp 未就绪或缺成员时静默跳过；纯 DOM 命令走元素 click。
     占位数据渲染（PLACEHOLDER / renderOverview 等）在本文件下半部分，与命令分发互不依赖。 */
  function clickEl(sel) { var el = $(sel); if (el) el.click(); return !!el; }
  function callApp(app, name, arg) {
    if (app && typeof app[name] === 'function') return arg === undefined ? app[name]() : app[name](arg);
    return undefined;
  }

  var COMMANDS = {
    menu: { label: '设置菜单', run: function () { clickEl('#menuBtn'); } },
    full: { label: '全屏显示', run: function (app) { callApp(app, 'toggleFullscreen'); } },
    side: { label: '左侧面板', run: function () { clickEl('#sideToggle'); } },
    insp: { label: '右侧面板', run: function () { clickEl('#inspToggle'); } },
    tilt: { label: '2.5D 倾斜沙盘', run: function (app) { callApp(app, 'toggleTilt'); } },
    hill: { label: '地形起伏', run: function (app) { callApp(app, 'toggleHill'); } },
    fit: { label: '视角复位（全览）', run: function (app) { callApp(app, 'fitOverview'); } },
    perf: { label: '性能监视面板', run: function (app) { callApp(app, 'togglePerfHud'); } },
    link: { label: '通讯链路设置', run: function () { clickEl('#linkPill'); } },
    linktest: {
      label: '链路收发测试',
      run: function () {
        clickEl('#linkPill');
        setTimeout(function () { var inp = $('#testPayload'); if (inp) { inp.focus(); inp.select(); } }, 60);
      }
    },
    about: { label: '使用说明与关于', run: function () { clickEl('#aboutBtn'); } },
    exit: {
      label: '退出程序',
      run: function () {
        var wc = $('#winClose');
        if (wc && document.body.classList.contains('desktop')) wc.click();
        else if (global.close) global.close();
      }
    },
    back: { label: '返回管网总览', run: function (app) { callApp(app, 'closeDetail'); } },
    prev: { label: '上一站', run: function (app) { callApp(app, 'stepStation', -1); } },
    next: { label: '下一站', run: function (app) { callApp(app, 'stepStation', 1); } }
  };
  var DYNAMIC_COMMANDS = {
    station: {
      prefix: 'station:',
      label: '站场切换',
      run: function (app, arg) { if (arg) callApp(app, 'gotoStation', arg); }
    }
  };
  /* 外壳快捷键 → 命令名（与菜单共用同一张命令表，不单独实现逻辑） */
  var KEY_COMMANDS = [
    { match: function (e) { return e.key === 'F1'; }, cmd: 'about' },
    { match: function (e) { return (e.ctrlKey || e.metaKey) && e.key === '1'; }, cmd: 'side' },
    { match: function (e) { return (e.ctrlKey || e.metaKey) && e.key === '2'; }, cmd: 'insp' },
    { match: function (e) { return e.key === 'F10'; }, cmd: 'menu' }
  ];

  function resolveCommand(cmd) {
    if (typeof cmd !== 'string' || !cmd) return null;
    if (Object.prototype.hasOwnProperty.call(COMMANDS, cmd)) return { name: cmd, arg: undefined, entry: COMMANDS[cmd] };
    var keys = Object.keys(DYNAMIC_COMMANDS);
    for (var i = 0; i < keys.length; i++) {
      var d = DYNAMIC_COMMANDS[keys[i]];
      if (cmd.indexOf(d.prefix) === 0 && cmd.length > d.prefix.length) {
        return { name: keys[i], arg: cmd.slice(d.prefix.length), entry: d };
      }
    }
    return null;
  }
  function runCmd(cmd) {
    var hit = resolveCommand(cmd);
    if (!hit) return false;
    hit.entry.run(global.__dtApp, hit.arg);
    return true;
  }
  function fillStationMenu() {
    var box = $('#menuStations');
    if (!box || !global.GAS_DATA) return;
    var prefix = DYNAMIC_COMMANDS.station.prefix;
    box.innerHTML = GAS_DATA.stations.map(function (s) {
      return '<button type="button" class="menu-item" data-cmd="' + esc(prefix + s.id) + '">' +
        '<span><i class="mi-dot ' + esc(s.status) + '"></i>' + esc(s.name) + '</span><kbd>' + esc(s.code) + '</kbd></button>';
    }).join('');
  }
  function bindMenus() {
    var bar = $('#menubar'), btn = $('#menuBtn');
    if (!bar || !btn) return;
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-haspopup', 'true');
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      toggleMenu(true);
    });
    bar.addEventListener('click', function (e) {
      var item = e.target.closest('.menu-item');
      if (!item) return;
      var cmd = item.dataset.cmd;
      closeMenus(true);
      if (cmd) runCmd(cmd);
    });
    bar.addEventListener('keydown', function (e) {
      var k = e.key;
      if (k === 'Escape') { closeMenus(true); e.preventDefault(); e.stopPropagation(); return; }
      var items = visibleMenuItems();
      if (!items.length) return;
      var idx = items.indexOf(document.activeElement);
      if (k === 'ArrowDown' || k === 'ArrowRight') {
        items[(idx + 1 + items.length) % items.length].focus(); e.preventDefault();
      } else if (k === 'ArrowUp' || k === 'ArrowLeft') {
        items[(idx - 1 + items.length) % items.length].focus(); e.preventDefault();
      } else if (k === 'Home') {
        items[0].focus(); e.preventDefault();
      } else if (k === 'End') {
        items[items.length - 1].focus(); e.preventDefault();
      } else if (k === 'Tab') {
        // 菜单打开时将焦点限制在菜单项内，Tab/Shift+Tab 首尾循环
        if (idx < 0) { items[0].focus(); e.preventDefault(); return; }
        if (e.shiftKey && idx === 0) { items[items.length - 1].focus(); e.preventDefault(); }
        else if (!e.shiftKey && idx === items.length - 1) { items[0].focus(); e.preventDefault(); }
      }
    });
    document.addEventListener('mousedown', function (e) {
      if (!e.target.closest('#menubar') && !e.target.closest('#menuBtn')) closeMenus(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && bar.classList.contains('open')) closeMenus(true);
    });
  }

  function notifyChromeLayout() {
    if (window.__dtApp && window.__dtApp.onChromeLayoutChange) window.__dtApp.onChromeLayoutChange();
  }

  /* ---------------- 分隔条拖拽 ---------------- */
  function bindSplitters() {
    $$('.splitter').forEach(function (sp) {
      sp.addEventListener('pointerdown', function (e) {
        if (e.button !== 0) return;
        e.preventDefault();
        var varName = sp.dataset.var;
        if (!varName) return;
        var sign = sp.dataset.sign === '-1' ? -1 : 1;
        var min = +sp.dataset.min || 180, max = +sp.dataset.max || 480;
        var cs = getComputedStyle(document.documentElement);
        var start = parseFloat(cs.getPropertyValue(varName)) || 260;
        var x0 = e.clientX;
        sp.classList.add('drag');
        try { sp.setPointerCapture(e.pointerId); } catch (err) {}
        function move(ev) {
          var w = Math.max(min, Math.min(max, start + sign * (ev.clientX - x0)));
          document.documentElement.style.setProperty(varName, Math.round(w) + 'px');
          notifyChromeLayout();
        }
        function up() {
          sp.classList.remove('drag');
          sp.removeEventListener('pointermove', move);
          sp.removeEventListener('pointerup', up);
          sp.removeEventListener('pointercancel', up);
        }
        sp.addEventListener('pointermove', move);
        sp.addEventListener('pointerup', up);
        sp.addEventListener('pointercancel', up);
      });
      sp.addEventListener('dblclick', function () {
        document.documentElement.style.removeProperty(sp.dataset.var);
        notifyChromeLayout();
      });
    });
  }

  /* ---------------- 面板开关 / 工具栏按钮 ---------------- */
  function bindToggles() {
    var insp = $('#inspector'), btn = $('#inspToggle');
    if (btn && insp) {
      btn.addEventListener('click', function () {
        var off = insp.classList.toggle('collapsed');
        btn.classList.toggle('on', !off);
        notifyChromeLayout();
      });
    }
  }

  /* ---------------- 检查器标签页 ---------------- */
  function bindTabs() {
    var tabs = $('#inspTabs');
    if (!tabs) return;
    tabs.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-tab]');
      if (!b) return;
      $$('button', tabs).forEach(function (x) { x.classList.toggle('on', x === b); });
      $$('.insp-pane').forEach(function (p) { p.classList.toggle('on', p.id === 'pane-' + b.dataset.tab); });
    });
  }

  /* ---------------- 占位数据渲染 ----------------
     客户尚未确定要展示的指标内容：侧栏数据位统一以占位符 "—" 呈现，
     只保留标题、字段名、图表框架与布局；后续确定字段后替换这里即可。 */
  var PH = '—';
  function renderOverview() {
    var sts = global.GAS_DATA ? GAS_DATA.stations : [];
    var sub = $('#ovStationsSub');
    if (sub) sub.innerHTML = PH;
    // 设备详情卡片（站场 / 日输量由 app.js 的 fillAbout 写入，这里补管线段）
    var ovl = $('#ovLinks');
    if (ovl) ovl.innerHTML = PH + '<em>段</em>';
    // 管网运行环绕徽章
    var bdS = $('#bdStations'), bdL = $('#bdLinks'), bdV = $('#bdValves'), bdD = $('#bdDevices');
    if (bdS) bdS.textContent = PH;
    if (bdL) bdL.textContent = PH;
    if (bdV) bdV.textContent = PH;
    if (bdD) bdD.textContent = PH;
    renderLinkBars();
    renderWeek();
    renderCompare();
    renderSpark();
    // 巡检实施进程：位置列保留站场名（项目数据），其余列占位
    var tb = $('#linkTable');
    if (tb) {
      var rows = [];
      for (var i = 0; i < 5; i++) rows.push(sts[i] ? sts[i].name : PH);
      tb.innerHTML = rows.map(function (pos) {
        return '<tr><td title="' + esc(pos) + '">' + esc(pos) + '</td><td>' + PH + '</td>' +
          '<td class="mono">' + PH + '</td><td>' + PH + '</td></tr>';
      }).join('');
    }
    var pg = $('#ovParams');
    if (pg) {
      pg.innerHTML = PLACEHOLDER.params.map(function (label) {
        return '<div class="pr"><span>' + esc(label) + '</span><b>' + PH + '</b></div>';
      }).join('');
    }
    var feed = $('#alarmFeed');
    if (feed) {
      var feedHtml = function () {
        return '<div class="feed-row info"><i></i><div class="fr-main"><p>' + PH + '</p><em>' + PH + '</em></div><time>' + PH + '</time></div>';
      };
      feed.innerHTML = [0, 1, 2].map(feedHtml).join('');
      var ovf = $('#ovFeed');
      if (ovf) ovf.innerHTML = [0, 1].map(feedHtml).join('');
    }
  }

  /* ---------------- 管线段压力排行（管段名称来自单一数据源，数值占位） ---------------- */
  function renderLinkBars() {
    var box = $('#linkBars');
    if (!box) return;
    var list = PLACEHOLDER.pressures;
    if (!list.length) { box.innerHTML = '<div class="list-empty">暂无管段数据</div>'; return; }
    box.innerHTML = list.map(function (p) {
      return '<div class="bl-row" title="' + esc(p.name) + '">' +
        '<span class="bl-name">' + esc(p.name) + '</span>' +
        '<div class="bl-track"></div>' +
        '<b class="bl-val">' + PH + '</b></div>';
    }).join('');
  }

  /* ---------------- 近 7 日输量柱状图（占位：保留网格与星期，柱位为虚线占位槽） ---------------- */
  function renderWeek() {
    var box = $('#weekChart');
    if (!box) return;
    var days = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    var ticks = [0, 1, 2, 3, 4, 5];
    box.innerHTML = '<div class="wk-plot">' +
      '<div class="wk-yaxis">' + ticks.map(function () { return '<span>' + PH + '</span>'; }).join('') + '</div>' +
      '<div class="wk-main">' +
        '<div class="wk-grid">' + ticks.map(function () { return '<i></i>'; }).join('') + '</div>' +
        '<div class="wk-bars">' + days.map(function (d) {
          return '<div class="wk-col ph" title="' + d + '"><i></i></div>';
        }).join('') + '</div>' +
      '</div>' +
      '<div class="wk-xaxis">' + days.map(function (d) { return '<span>' + d + '</span>'; }).join('') + '</div>' +
    '</div>';
  }

  /* ---------------- 输量对比（占位：保留图例 / 月份轴，折线为虚线占位线） ---------------- */
  function renderCompare() {
    var svg = $('#cmpSvg');
    if (!svg) return;
    var c = PLACEHOLDER.compare;
    var W = 280, H = 122, padL = 26, padR = 6, padT = 6, padB = 18;
    var plotW = W - padL - padR, plotH = H - padT - padB;
    var x = function (i) { return padL + i * plotW / (c.months.length - 1); };
    var grid = '', axis = '';
    for (var gi = 0; gi <= 4; gi++) {
      var gy = (padT + gi * plotH / 4).toFixed(1);
      grid += '<line class="c-grid" x1="' + padL + '" y1="' + gy + '" x2="' + (W - padR) + '" y2="' + gy + '"/>';
      axis += '<text class="c-axis" x="' + (padL - 5) + '" y="' + (+gy + 3) + '" text-anchor="end">' + PH + '</text>';
    }
    c.months.forEach(function (m, i) {
      axis += '<text class="c-axis" x="' + x(i).toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle">' + esc(m) + '</text>';
    });
    var phLine = function (f) {
      var y = (padT + plotH * f).toFixed(1);
      return 'x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '"';
    };
    svg.innerHTML = grid +
      '<line class="c-line ph b" ' + phLine(0.42) + '/>' +
      '<line class="c-line ph a" ' + phLine(0.62) + '/>' + axis;
  }

  /* ---------------- 24H 输量趋势（占位：保留网格，折线为虚线占位线） ---------------- */
  function renderSpark() {
    var svg = $('#ovSpark');
    if (!svg) return;
    var W = 280, H = 84, grid = '';
    for (var g = 1; g <= 2; g++) {
      var gy = (8 + (H - 16) * g / 3).toFixed(1);
      grid += '<line class="sp-grid" x1="0" y1="' + gy + '" x2="' + W + '" y2="' + gy + '"/>';
    }
    svg.innerHTML = grid +
      '<line class="t-line ph" x1="4" y1="52" x2="' + (W - 4) + '" y2="52" stroke="#5ab9e6" stroke-width="1.5" stroke-dasharray="4 4"/>';
  }

  /* ---------------- 站场属性（随悬停 / 选中切换） ---------------- */
  function renderProps(id) {
    var box = $('#propGrid');
    if (!box || !global.GAS_DATA) return;
    var s = GAS_DATA.get(id);
    if (!s) return;
    var rows = [
      ['站场名称', s.name],
      ['站场编号', s.code],
      ['站场类型', s.type],
      ['运行状态', PH],
      ['进站压力', PH + ' MPa'],
      ['出站压力', PH + ' MPa'],
      ['瞬时流量', PH + ' 万Nm³/d'],
      ['介质温度', PH + ' °C'],
      ['设计压力', PH + ' MPa'],
      ['设计输量', PH + ' 万Nm³/d'],
      ['投运年份', PH + ' 年'],
      ['值班定员', PH + ' 人'],
      ['站场坐标', s.lon.toFixed(4) + ', ' + s.lat.toFixed(4)]
    ];
    box.innerHTML = rows.map(function (r) {
      return '<div class="pr"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>';
    }).join('');
    var t = $('#propTitle'); if (t) t.textContent = s.name;
    var sub = $('#propSub'); if (sub) sub.textContent = s.code + ' · ' + s.type;
  }

  /* ---------------- 状态栏性能读数 ---------------- */
  function startFps() {
    setInterval(function () {
      var el = $('#fpsTxt');
      if (!el) return;
      var p = global.__dtPerf ? global.__dtPerf() : null;
      el.textContent = (p && p.fps ? Math.round(p.fps) : '--') + ' FPS';
    }, 1000);
  }

  /* ---------------- 全局快捷键（外壳，统一走命令表） ---------------- */
  function bindKeys() {
    document.addEventListener('keydown', function (e) {
      for (var i = 0; i < KEY_COMMANDS.length; i++) {
        if (KEY_COMMANDS[i].match(e)) { e.preventDefault(); runCmd(KEY_COMMANDS[i].cmd); return; }
      }
    });
  }

  /* ---------------- 演示数据标识 ----------------
     数据层声明 dataMode=DEMO 时在标题栏固定展示标识，避免现场把演示样例误读为实时生产数据；
     接入真实数据源后把 meta.dataMode 改为 'LIVE'（或删除），标识自动隐藏。 */
  function renderDemoLabel() {
    var el = $('[data-demo-label]');
    if (!el) return;
    var meta = (global.GAS_DATA && global.GAS_DATA.meta) || {};
    var demo = meta.dataMode === 'DEMO';
    el.hidden = !demo;
    el.title = demo ? (meta.source || '当前为演示数据，非实时生产数据') : '';
  }

  function init() {
    fillStationMenu();
    bindMenus();
    bindSplitters();
    bindToggles();
    bindTabs();
    renderDemoLabel();
    renderOverview();
    var firstSt = global.GAS_DATA && global.GAS_DATA.stations && global.GAS_DATA.stations[0];
    renderProps(firstSt ? firstSt.id : null);
    document.addEventListener('dt:hover', function (e) { if (e.detail && e.detail.id) renderProps(e.detail.id); });
    document.addEventListener('dt:select', function (e) { if (e.detail && e.detail.id) renderProps(e.detail.id); });
    startFps();
    bindKeys();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  global.DTShell = { renderProps: renderProps, placeholder: PLACEHOLDER, runCmd: runCmd };
  // 可单测入口：命令表 / 动态命令 / 快捷键映射 / 解析与分发（不覆盖既有全局）
  global.__dtShell = {
    runCmd: runCmd,
    resolve: resolveCommand,
    commands: COMMANDS,
    dynamic: DYNAMIC_COMMANDS,
    keyCommands: KEY_COMMANDS
  };
})(window);
