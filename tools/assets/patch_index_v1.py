# -*- coding: utf-8 -*-
"""幂等补丁：把 index.html 从原型升级为可交付的离线可视化总览页。"""
import io, os, re

PATH = r'E:/PY/管道建模工具/index.html'

with io.open(PATH, 'r', encoding='utf-8') as f:
    src = f.read()

log = []

def rep(old, new, label):
    global src
    if new in src and old not in src:
        log.append('SKIP  ' + label)
        return
    if old not in src:
        log.append('MISS  ' + label)
        return
    src = src.replace(old, new, 1)
    log.append('OK    ' + label)

CSS = r'''
  /* ============ 交付版新增界面 ============ */
  .side-search{display:flex;align-items:center;gap:7px;margin:10px 12px 4px;padding:0 9px;height:29px;
    border:1px solid var(--line);border-radius:2px;background:rgba(4,10,16,.5);transition:.15s}
  .side-search:focus-within{border-color:rgba(92,225,247,.5);background:rgba(92,225,247,.05)}
  .side-search svg{width:13px;height:13px;color:var(--txt-4);flex:0 0 13px}
  .side-search input{flex:1;min-width:0;height:100%;border:0;outline:0;background:transparent;
    color:var(--txt);font-size:11px;font-family:var(--font)}
  .side-search input::placeholder{color:var(--txt-4)}
  .side-stats b em{font-size:8.5px;letter-spacing:0}
  .chip.about-btn{height:30px;cursor:pointer;font-family:var(--font)}
  .chip.about-btn:hover{border-color:var(--acc);color:var(--acc);background:rgba(92,225,247,.1)}
  .st-item.filtered-out{display:none}
  .list-empty{padding:20px 10px;text-align:center;color:var(--txt-4);font-size:10.5px}

  .modal{position:fixed;inset:0;z-index:80;display:none;align-items:center;justify-content:center;
    background:rgba(1,5,9,.72);backdrop-filter:blur(6px);padding:24px}
  .modal.open{display:flex}
  .modal-box{width:min(620px,100%);max-height:min(720px,92vh);overflow-y:auto;
    background:linear-gradient(180deg,#0a1a27,#06111b);border:1px solid var(--line-2);border-radius:3px;
    box-shadow:0 30px 90px rgba(0,0,0,.65);padding:22px 24px 20px;position:relative}
  .modal-box::before,.modal-box::after{content:'';position:absolute;width:12px;height:12px;pointer-events:none}
  .modal-box::before{left:0;top:0;border-left:1px solid var(--acc);border-top:1px solid var(--acc)}
  .modal-box::after{right:0;bottom:0;border-right:1px solid var(--acc);border-bottom:1px solid var(--acc)}
  .modal-head{display:flex;align-items:baseline;gap:12px;padding-bottom:12px;border-bottom:1px solid var(--line)}
  .modal-head h3{font-size:16px;font-weight:600;letter-spacing:.08em}
  .modal-head span{font-size:9.5px;letter-spacing:.16em;color:var(--acc)}
  .modal-close{position:absolute;right:16px;top:14px;width:26px;height:26px;border:1px solid var(--line);
    border-radius:2px;color:var(--txt-3);font-size:15px;line-height:1}
  .modal-close:hover{border-color:var(--acc);color:var(--acc)}
  .modal-sec{margin-top:16px}
  .modal-sec h4{font-size:10.5px;letter-spacing:.14em;color:var(--acc);margin-bottom:8px}
  .modal-sec p,.modal-sec li{font-size:11px;line-height:1.85;color:var(--txt-2)}
  .modal-sec ul{padding-left:17px}
  .modal-kv{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-top:12px}
  .modal-kv div{border:1px solid var(--line);padding:9px 11px;background:rgba(92,225,247,.025)}
  .modal-kv span{display:block;font-size:9px;letter-spacing:.12em;color:var(--txt-4)}
  .modal-kv b{display:block;font-family:var(--mono);font-size:12px;font-weight:500;margin-top:4px}
  .modal-note{margin-top:16px;padding:10px 12px;border:1px dashed rgba(229,162,58,.35);
    background:rgba(229,162,58,.06);font-size:10.5px;line-height:1.7;color:#d9b783}

  @media print{
    html,body{height:auto;overflow:visible;background:#fff;color:#12212b}
    body::after,body::before,#mapView,#warp,.topbar,.side,.map-ctrl,.map-bottom,.map-hint,
    .offline-tag,.map-tip,.bmp-card,.modal,.stage,.dt-back,.dt-actions{display:none !important}
    .detail{position:static;opacity:1;transform:none;background:#fff;color:#12212b;display:block}
    .detail.open{pointer-events:auto}
    .dt-top{height:auto;padding:10px 0;border-bottom:2px solid #12212b;background:#fff}
    .dt-id h2,.dt-crumb,.dt-status{color:#12212b}
    .dt-body{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:12px 0}
    .card{background:#fff;border:1px solid #b9c9d3;color:#12212b;break-inside:avoid}
    .card::before,.card::after{display:none}
    .card-head,.card-body,.flow-note,.info-box,.alarm-box,.eq-list{background:#fff}
    .card-head .nm,.card-head .cap,.flow-svg .fl-name,.flow-svg .fl-val,
    .kpi .k-val,.alarm-row p,.info-row,.info-row b,.eq-row{color:#12212b}
    .trend-box,.alarm-box,.info-box,.eq-list{border-color:#b9c9d3}
    .print-only{display:block !important;font-size:10px;color:#526674;margin:8px 0}
  }
  .print-only{display:none}
'''

rep('</style>', CSS + '\n</style>', '注入交付版 CSS')
rep('<title>川渝输气管网 · 数字孪生可视化（原型）</title>',
    '<title>川渝输气管网 · 数字孪生可视化</title>', '更新页面标题')
rep('<script>/* pako 1.0.11 (MIT) - TIFF Deflate 解压 */',
    '<script src="station-data.js"></script>\n<script>/* pako 1.0.11 (MIT) - TIFF Deflate 解压 */',
    '引入统一站场数据')
rep('<span class="chip demo">原型 · 示例数据</span>',
    '<span class="chip demo" id="dataModeChip">演示数据 · 离线</span>', '更新数据标识')
rep('<span class="chip clock" id="clockEl">--:--:--</span>',
    '<button class="chip about-btn" id="aboutBtn">使用说明</button>\n      <span class="chip clock" id="clockEl">--:--:--</span>',
    '添加说明入口')
rep('<div class="side-stats">',
    '<div class="side-search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg><input id="stationSearch" placeholder="搜索站场 / 编号" autocomplete="off"></div>\n    <div class="side-stats">',
    '添加站场搜索框')
rep('<div><b>6<em>座</em></b><span>站场</span></div>\n      <div><b>6<em>个</em></b><span>定位点</span></div>\n      <div><b>100<em>%</em></b><span>在线率</span></div>',
    '<div><b id="ovStations">—<em>座</em></b><span>站场</span></div>\n      <div><b id="ovFlow">—<em>万m³</em></b><span>日输量</span></div>\n      <div><b id="ovAlarm">—<em>项</em></b><span>预警事件</span></div>',
    '概览 KPI 改为数据驱动')
rep('<div class="side-foot"><span>底图 © Esri</span><span>KML · 2026-11-19</span></div>',
    '<div class="side-foot"><span>本地离线 · 内置影像</span><span id="dataVersion">DEMO v1.0</span></div>',
    '更新页脚')
rep('<div class="dt-actions">\n      <button class="btn" id="fullBtn">',
    '<div class="dt-actions">\n      <button class="btn" id="reportBtn">运行简报</button>\n      <button class="btn" id="fullBtn">',
    '添加运行简报按钮')
rep('<div class="flow-note">流程与设备为原型示例，后续接入站场实际工艺图纸与模型数据。</div>',
    '<div class="flow-note">流程与运行参数来自统一演示数据层；接入 SCADA 后可直接替换为实时点位。</div>',
    '更新流程说明')

ABOUT = r'''
<div class="modal" id="aboutModal" role="dialog" aria-modal="true" aria-label="使用说明">
  <div class="modal-box">
    <button class="modal-close" id="aboutClose" aria-label="关闭">×</button>
    <div class="modal-head"><h3>川渝输气管网数字孪生</h3><span>USER GUIDE / V1.0</span></div>
    <div class="modal-kv">
      <div><span>站场数量</span><b id="abStations">—</b></div>
      <div><span>管线区段</span><b id="abLinks">—</b></div>
      <div><span>数据模式</span><b id="abMode">—</b></div>
      <div><span>离线瓦片</span><b id="abTiles">—</b></div>
    </div>
    <div class="modal-sec"><h4>如何浏览</h4>
      <ul>
        <li>管网总览：拖拽平移、滚轮缩放；点击站场标记或左侧列表进入站场。</li>
        <li>站场详情：中部为可交互三维模型，左键旋转、滚轮缩放、右键平移。</li>
        <li>三维视图右上角可切换俯视 / 轴测 / 复位，并可开启自动旋转。</li>
        <li>按 Esc 返回总览；「运行简报」可打印或另存为 PDF。</li>
      </ul>
    </div>
    <div class="modal-sec"><h4>交付说明</h4>
      <p>本包为纯前端离线应用，双击 index.html 即可运行，不需要服务器或外网。内置矢量行政边界、站场点位、卫星影像瓦片与三维站场模型；如需在线高清影像，可在地址后添加 <code>?online=1</code>。</p>
    </div>
    <div class="modal-note" id="abNote"></div>
  </div>
</div>
'''
rep('</body>', ABOUT + '\n</body>', '添加使用说明弹窗')

# ---- JavaScript ----
rep('''  var STATIONS = [
    { id: 'dk',  name: '渡口河输气站', short: '渡口河',  type: '输气站', code: 'CK-01', lon: 107.97128629, lat: 31.36387420, status: 'normal' },
    { id: 'nb',  name: '南坝',         short: '南坝',    type: '输气站', code: 'NB-02', lon: 107.98134397, lat: 31.36398306, status: 'normal' },
    { id: 'pj',  name: '屏锦输气站',   short: '屏锦',    type: '输气站', code: 'PJ-03', lon: 107.55966578, lat: 30.59202300, status: 'warn' },
    { id: 'zx',  name: '忠县站',       short: '忠县',    type: '输气站', code: 'ZX-04', lon: 108.05741066, lat: 30.34776021, status: 'normal' },
    { id: 'wz',  name: '万州输气站',   short: '万州输气', type: '输气站', code: 'WZ-05', lon: 108.31906835, lat: 30.70260303, status: 'normal' },
    { id: 'wzp', name: '万州配气站',   short: '万州配气', type: '配气站', code: 'WP-06', lon: 108.40194473, lat: 30.74724897, status: 'normal' }
  ];
  var DETAILS = {
    dk: { pIn: 6.28, pOut: 5.46, flow: 92.6, temp: 16.8, delta: 0.04, year: 2012, designP: 6.3, capacity: 120, staff: 4 },
    nb: { pIn: 6.24, pOut: 5.41, flow: 88.2, temp: 17.1, delta: -0.02, year: 2013, designP: 6.3, capacity: 120, staff: 3 },
    pj: { pIn: 5.96, pOut: 5.12, flow: 64.8, temp: 17.4, delta: -0.06, year: 2010, designP: 6.3, capacity: 90, staff: 4 },
    zx: { pIn: 5.82, pOut: 4.98, flow: 71.5, temp: 18.6, delta: 0.03, year: 2011, designP: 6.3, capacity: 100, staff: 4 },
    wz: { pIn: 5.74, pOut: 4.62, flow: 83.9, temp: 19.2, delta: -0.01, year: 2009, designP: 6.3, capacity: 110, staff: 5 },
    wzp:{ pIn: 4.62, pOut: 1.62, flow: 46.3, temp: 19.5, delta: 0.02, year: 2009, designP: 4.0, capacity: 60, staff: 3 }
  };''',
    '''  var STATIONS = GAS_DATA.stations;
  var LINKS = GAS_DATA.links;
  var DETAILS = {};
  STATIONS.forEach(function (s) { DETAILS[s.id] = s; });''',
    '站场数据改为统一数据源')

rep('''  var localFirst = location.protocol === 'file:' || /[?&]local=1/.test(location.search);
  var netDead = (navigator.onLine === false) || /[?&]offline=1/.test(location.search);''',
    '''  // 交付版默认纯离线：只读取本地瓦片包；显式 ?online=1 才允许补拉远程影像
  var netAllowed = /[?&]online=1/.test(location.search) && location.protocol !== 'file:';
  var localFirst = true;
  var netDead = !netAllowed;''',
    '默认离线加载')

rep("if (off) offlineTag.textContent = tileOk > 0 ? '离线模式 · 本地卫星瓦片' : '离线模式 · 内置矢量底图';",
    "if (off) offlineTag.textContent = tileOk > 0 ? '本地离线 · 内置卫星影像' : '本地离线 · 内置矢量底图';",
    '离线提示文案')

NETWORK = r'''
  // 管网连线：按数据中定义的管段顺序绘制，带流向动画
  function drawNetwork(now) {
    var pts = LINKS.map(function (l) {
      return {
        l: l,
        a: toScreen(GAS_DATA.byId[l.a].lon, GAS_DATA.byId[l.a].lat),
        b: toScreen(GAS_DATA.byId[l.b].lon, GAS_DATA.byId[l.b].lat)
      };
    });
    ctx.save();
    ctx.lineCap = 'round';
    pts.forEach(function (o) {
      var mx = (o.a.x + o.b.x) / 2, my = (o.a.y + o.b.y) / 2;
      var dx = o.b.x - o.a.x, dy = o.b.y - o.a.y;
      var bend = Math.min(46, Math.hypot(dx, dy) * 0.13);
      var len = Math.hypot(dx, dy) || 1;
      var cx = mx - dy / len * bend, cy = my + dx / len * bend;
      ctx.beginPath();
      ctx.moveTo(o.a.x, o.a.y);
      ctx.quadraticCurveTo(cx, cy, o.b.x, o.b.y);
      ctx.strokeStyle = 'rgba(92,225,247,.08)';
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(92,225,247,.34)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([7, 6]);
      ctx.lineDashOffset = -(now / 42) % 13;
      ctx.stroke();
      ctx.setLineDash([]);
      // 流向光点
      var t = (now / 4200 + LINKS.indexOf(o.l) * 0.17) % 1;
      var u = 1 - t;
      var px = u * u * o.a.x + 2 * u * t * cx + t * t * o.b.x;
      var py = u * u * o.a.y + 2 * u * t * cy + t * t * o.b.y;
      ctx.fillStyle = 'rgba(168,242,255,.92)';
      ctx.shadowColor = '#5CE1F7';
      ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.arc(px, py, 2.1, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
    });
    ctx.restore();
  }
'''
rep('  function drawStations(now) {', NETWORK + '\n  function drawStations(now) {', '注入管网连线绘制')
rep('''    drawBmp();
    drawStations(now);''', '''    drawBmp();
    drawNetwork(now);
    drawStations(now);''', '调用管网连线绘制')

LIST_JS = '''  function renderList() {
    var q = ($('#stationSearch').value || '').trim().toLowerCase();
    var shown = 0;
    var html = STATIONS.map(function (s, i) {
      var d = DETAILS[s.id];
      var hit = !q || (s.name + s.short + s.code + s.type).toLowerCase().indexOf(q) >= 0;
      if (hit) shown++;
      return '<button class="st-item' + (hit ? '' : ' filtered-out') + '" data-id="' + s.id + '">' +
        '<span class="st-idx">' + String(i + 1).padStart(2, '0') + '</span>' +
        '<span class="st-main"><b>' + esc(s.name) + '</b><em>' + esc(s.type) + ' · ' + esc(s.code) + '</em></span>' +
        '<span class="st-meta"><i class="dot ' + s.status + '"></i><span>' + ST_TEXT[s.status] + '</span><em>' + d.pOut.toFixed(2) + ' MPa</em></span>' +
        '</button>';
    }).join('');
    var box = $('#stationList');
    box.innerHTML = html + (shown ? '' : '<div class="list-empty">未找到匹配站场</div>');
  }
'''
old_list_start = src.find('  function renderList() {')
if old_list_start >= 0:
    old_list_end = src.find('\n  }\n', old_list_start) + len('\n  }\n')
    old_block = src[old_list_start:old_list_end]
    if 'stationSearch' in old_block:
        log.append('SKIP  改造站场列表与搜索')
    else:
        src = src[:old_list_start] + LIST_JS + '\n' + src[old_list_end:]
        log.append('OK    改造站场列表与搜索')
else:
    log.append('MISS  改造站场列表与搜索')

# 列表事件绑定（只绑定一次，放在 renderList 之后）
rep('''  /* ======================= 详情页 ======================= */''',
    '''  var listBox = $('#stationList');
  listBox.addEventListener('click', function (e) {
    var b = e.target.closest('.st-item');
    if (!b) return;
    var s = STATIONS.find(function (x) { return x.id === b.dataset.id; });
    if (s) enterStation(s);
  });
  listBox.addEventListener('mouseover', function (e) {
    var b = e.target.closest('.st-item');
    if (!b) return;
    var s = STATIONS.find(function (x) { return x.id === b.dataset.id; });
    if (s) { hoverId = s.id; activeId = s.id; }
  });
  listBox.addEventListener('mouseleave', function () {
    hoverId = null; activeId = null; setHover(null);
  });
  $('#stationSearch').addEventListener('input', renderList);

  /* ======================= 详情页 ======================= */''',
    '列表事件与搜索联动')

rep('''    $('#eqList').innerHTML = EQUIP.map(function (e) {
      return '<div class="eq-row"><i></i>' + esc(e[0]) + '<span>' + esc(e[1]) + '</span></div>';
    }).join('');''',
    '''    $('#eqList').innerHTML = (st.equipment || EQUIP).map(function (e) {
      return '<div class="eq-row"><i></i>' + esc(e.name || e[0]) +
        '<span>' + esc(e.note ? (e.count + ' · ' + e.note) : (e.count || e[1])) + '</span></div>';
    }).join('');''',
    '设备清单接入统一数据')

OLD_ALARMS = '''    var alarms = [];
    if (st.status === 'warn') {
      alarms.push({ lv: 'warn', t: '2# 过滤分离器差压 0.18 MPa，高于预警值 0.15 MPa', time: '14:06' });
      alarms.push({ lv: 'ok', t: '已通知值班人员现场确认', time: '14:11' });
      alarms.push({ lv: 'ok', t: 'A 路计量支路自动切换完成', time: '11:32' });
    } else {
      alarms.push({ lv: 'ok', t: '全部工艺参数在正常范围内', time: '' });
      alarms.push({ lv: 'ok', t: '计量橇 B 路流量计校核完成', time: '12:40' });
      alarms.push({ lv: 'ok', t: '出站调压支路切换（备用→工作）', time: '09:15' });
    }'''
rep(OLD_ALARMS, '    var alarms = st.events || [];', '事件列表接入统一数据')
rep("var col = a.lv === 'warn' ? 'var(--warn)' : 'var(--ok)';",
    "var col = a.level === 'warn' ? 'var(--warn)' : 'var(--ok)';", '事件等级字段适配')

rep("$('#infoRows').innerHTML = [\n      ['投运年份', d.year + ' 年'],",
    "$('#infoRows').innerHTML = [\n      ['站场类型', st.type],\n      ['投运年份', d.year + ' 年'],", '补充站场类型')

rep("document.title = '川渝输气管网 · 数字孪生可视化（原型）';",
    "document.title = '川渝输气管网 · 数字孪生可视化';", '关闭详情时标题同步')

EXTRA_JS = r'''
  /* ======================= 交付版交互 ======================= */
  function fillAbout() {
    $('#abStations').textContent = STATIONS.length + ' 座';
    $('#abLinks').textContent = LINKS.length + ' 段';
    $('#abMode').textContent = GAS_DATA.meta.dataLabel;
    $('#abTiles').textContent = tileOk > 0 ? '已加载' : '内置';
    $('#abNote').textContent = GAS_DATA.meta.source + '。版本 ' + GAS_DATA.meta.version + '，更新于 ' + GAS_DATA.meta.updated + '。';
    $('#dataVersion').textContent = GAS_DATA.meta.dataLabel + ' v' + GAS_DATA.meta.version;
    var flow = STATIONS.reduce(function (a, s) { return a + DETAILS[s.id].flow; }, 0);
    $('#ovStations').innerHTML = STATIONS.length + '<em>座</em>';
    $('#ovFlow').innerHTML = flow.toFixed(0) + '<em>万m³</em>';
    var warns = STATIONS.reduce(function (a, s) {
      return a + (s.events || []).filter(function (e) { return e.level === 'warn'; }).length;
    }, 0);
    $('#ovAlarm').innerHTML = warns + '<em>项</em>';
  }
  var aboutModal = $('#aboutModal');
  $('#aboutBtn').addEventListener('click', function () { fillAbout(); aboutModal.classList.add('open'); });
  $('#aboutClose').addEventListener('click', function () { aboutModal.classList.remove('open'); });
  aboutModal.addEventListener('click', function (e) {
    if (e.target === aboutModal) aboutModal.classList.remove('open');
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && aboutModal.classList.contains('open')) aboutModal.classList.remove('open');
  });
  $('#reportBtn').addEventListener('click', function () { window.print(); });
'''
rep('''  /* ======================= 启动 ======================= */''', EXTRA_JS + '\n  /* ======================= 启动 ======================= */', '添加说明与简报交互')

rep('  function init() {\n    resize();\n    renderList();',
    '  function init() {\n    resize();\n    renderList();\n    fillAbout();', '初始化概览数据')

# ---- 校验 ----
with io.open(PATH, 'w', encoding='utf-8') as f:
    f.write(src)

o, c = src.count('<div'), src.count('</div>')
ids = re.findall(r'id="([^"]+)"', src)
dup = sorted(set(i for i in ids if ids.count(i) > 1))
print('\n'.join(log))
print('div 开 %d / 闭 %d / 差 %d' % (o, c, o - c))
print('重复 id: %s' % (dup if dup else '无'))
print('PATCH_RESULT=%s' % ('PASS' if all('MISS' not in x for x in log) and o == c and not dup else 'FAIL'))
