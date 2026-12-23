# -*- coding: utf-8 -*-
"""幂等补丁：为建模工具的 viewer=1 模式加入分站场三维场景与展示 HUD。"""
import io, re

PATH = r'E:/PY/管道建模工具/管道程序化建模工具.html'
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
  /* ============ 交付版三维展示 HUD ============ */
  .viewer-hud { display:none; position:absolute; inset:0; z-index:5; pointer-events:none;
    font-family:"Bahnschrift","Segoe UI","Microsoft YaHei",sans-serif; }
  body.viewer .viewer-hud { display:block; }
  body.viewer .inspector { display:none !important; }
  .vh-head { position:absolute; left:18px; top:15px; display:flex; align-items:center; gap:10px; }
  .vh-mark { width:28px; height:28px; border:1px solid rgba(92,225,247,.5); border-radius:2px;
    display:grid; place-items:center; color:#5CE1F7; background:rgba(92,225,247,.08); }
  .vh-mark svg { width:15px; height:15px; }
  .vh-title b { display:block; font-size:15px; font-weight:600; letter-spacing:.06em; color:#e9f4fb; }
  .vh-title span { display:block; font-size:9px; letter-spacing:.16em; color:#6f8a9c; margin-top:2px; }
  .vh-status { margin-left:6px; padding:3px 8px; border-radius:2px; font-size:9.5px; letter-spacing:.08em;
    border:1px solid rgba(53,208,127,.35); color:#35D07F; background:rgba(53,208,127,.08); }
  .vh-status.warn { border-color:rgba(229,162,58,.42); color:#E5A23A; background:rgba(229,162,58,.1); }
  .vh-panel { position:absolute; right:16px; top:15px; width:186px; padding:11px 12px;
    border:1px solid rgba(158,205,232,.18); border-radius:2px;
    background:linear-gradient(180deg,rgba(6,17,27,.86),rgba(4,11,18,.8)); backdrop-filter:blur(8px); }
  .vh-panel h4 { font-size:9px; letter-spacing:.2em; color:#5CE1F7; margin:0 0 8px; font-weight:600; }
  .vh-eq { display:flex; align-items:center; gap:7px; padding:4px 0; font-size:10px; color:#a8bfd0; }
  .vh-eq i { width:5px; height:5px; border-radius:50%; background:#5CE1F7; box-shadow:0 0 6px #5CE1F7; }
  .vh-eq span { margin-left:auto; font-family:Consolas,monospace; font-size:9px; color:#6f8a9c; }
  .vh-alarm { margin-top:9px; padding:7px 8px; border:1px solid rgba(229,162,58,.35);
    background:rgba(229,162,58,.08); color:#E5A23A; font-size:9.5px; line-height:1.5; }
  .vh-tools { position:absolute; right:16px; bottom:16px; display:flex; gap:5px; pointer-events:auto; }
  .vh-tools button { height:27px; min-width:41px; padding:0 8px; border:1px solid rgba(158,205,232,.22);
    border-radius:2px; background:rgba(5,13,21,.82); color:#a8bfd0; font-size:10px; letter-spacing:.04em; }
  .vh-tools button:hover, .vh-tools button.on { border-color:rgba(92,225,247,.55); color:#B8F4FF;
    background:rgba(92,225,247,.12); }
  .vh-foot { position:absolute; left:18px; bottom:16px; display:flex; gap:6px; }
  .vh-foot span { padding:3px 7px; border:1px solid rgba(158,205,232,.16); border-radius:2px;
    background:rgba(5,13,21,.72); font-size:9px; color:#6f8a9c; letter-spacing:.03em; }
  .vh-stats { position:absolute; left:18px; top:58px; font-family:Consolas,monospace;
    font-size:9px; color:#6f8a9c; letter-spacing:.06em; }
  .vh-stats b { color:#a8bfd0; font-weight:500; }
'''
rep('</style>', CSS + '\n</style>', '注入三维 HUD 样式')

HUD = r'''
  <div class="viewer-hud" id="viewerHud">
    <div class="vh-head">
      <div class="vh-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 17h5a4 4 0 0 0 4-4V9a4 4 0 0 1 4-4h4"/><circle cx="3" cy="17" r="1.4"/><circle cx="21" cy="5" r="1.4"/></svg></div>
      <div class="vh-title"><b id="vhName">站场三维模型</b><span id="vhCode">STATION MODEL / DEMO</span></div>
      <span class="vh-status" id="vhStatus">运行正常</span>
    </div>
    <div class="vh-stats" id="vhStats"></div>
    <div class="vh-panel"><h4>主要设备 / EQUIPMENT</h4><div id="vhEquip"></div><div id="vhAlarm"></div></div>
    <div class="vh-foot"><span>左键旋转</span><span>滚轮缩放</span><span>右键平移</span></div>
    <div class="vh-tools">
      <button id="vhIso" class="on">轴测</button><button id="vhTop">俯视</button>
      <button id="vhFront">正视</button><button id="vhSpin">自动旋转</button>
    </div>
  </div>
'''
rep('<div id="app">', '<div id="app">' + HUD, '注入三维 HUD 结构')

rep('''<script>/**
 * @license
 * Copyright 2010-2023 Three.js Authors''',
    '<script src="station-data.js"></script>\n<script>/**\n * @license\n * Copyright 2010-2023 Three.js Authors''',
    '引入统一站场数据')

BUILDER = r'''
  /* ---------------- 交付版：按站场配置生成差异化三维场景 ---------------- */
  function buildStationScene(id, cfg) {
    const s = (window.GAS_DATA && window.GAS_DATA.get(id)) || null;
    const sc = cfg.scale || 1;
    const k = v => +(v * sc).toFixed(3);
    ST.pipes = []; ST.valves = []; ST.flanges = []; ST.devices = [];
    ST.models = []; ST.modelMeta = []; ST.sel = null;
    const P = (pts, o) => Object.assign({
      id: nid(), pts: pts.map(q => [k(q[0]), q[1], k(q[2])]), dn: 0.42 * sc,
      y: 1.25, bend: 2.6, fl: 2, sup: 3.0, color: 'yellow',
      capS: 'flat', capE: 'flat'
    }, o || {});
    const add = (pts, o) => { ST.pipes.push(P(pts, o)); return ST.pipes.length - 1; };
    const addV = (i, t, kind, color) => ST.valves.push({ id: nid(), pipe: ST.pipes[i].id, t: t,
      kind: kind || 'plug', color: color || '' });
    const dev = (kind, x, z, o) => ST.devices.push(Object.assign({ id: nid(), kind: kind,
      x: k(x), z: k(z), dn: 0.8 * sc, h: 3.4, len: 3.2, baseH: 0.9, tag: '' }, o || {}));

    const lanes = cfg.lanes || 3;
    const kind = cfg.kind;
    const y = 1.25;
    const halfX = kind === 'distribution' ? 26 : 40;
    const laneGap = kind === 'distribution' ? 7 : 9;
    const z0 = -((lanes - 1) * laneGap) / 2;

    // 主干汇管（所有站场共有，尺寸随站场规模变化）
    const h1 = add([[-halfX, 1.5, k(z0 - 13)], [halfX, 1.5, k(z0 - 13)]],
      { dn: 0.78 * sc, sup: 3.2, fl: 5, capS: 'round', capE: 'round' });
    const h2 = add([[-halfX, 1.5, k(z0 - 9)], [halfX - 6, 1.5, k(z0 - 9)]],
      { dn: 0.56 * sc, sup: 3.2, fl: 4, capS: 'round' });
    [-0.8, -0.58, -0.35, -0.12, 0.12, 0.38, 0.64, 0.86].forEach((t, i) =>
      addV(h1, t, i % 3 === 0 ? 'wheel' : 'plug', i % 3 === 0 ? 'red' : 'yellow'));
    [-0.72, -0.3, 0.18, 0.68].forEach(t => addV(h2, t, 'plug', 'yellow'));

    // 工艺支路：每座站场的路数、阀型与颜色不同
    for (let i = 0; i < lanes; i++) {
      const z = k(z0 + i * laneGap);
      const alarm = i === cfg.alarmLane;
      const idx = add([[-halfX + 5, y, z], [halfX - 3, y, z]], {
        dn: (kind === 'distribution' ? 0.34 : 0.46) * sc, sup: 3.0, fl: 4,
        color: alarm ? 'red' : 'yellow'
      });
      addV(idx, 0.26, alarm ? 'wheel' : 'auto', alarm ? 'red' : 'steel');
      addV(idx, 0.68, 'plug', alarm ? 'red' : 'yellow');
      // 与汇管的联络短节
      const link = add([[-halfX + 5, y, k(z0 - 9)], [-halfX + 5, y, z]], { dn: 0.26 * sc, sup: 0 });
      addV(link, 0.5, 'plug', 'yellow');
    }

    if (kind === 'gateway' || kind === 'compressor') {
      // 计量调压区：纵向阀组 + 立式分离器
      for (let i = 0; i < Math.min(4, lanes); i++) {
        const x = k(-18 + i * 11);
        const idx = add([[x, y, k(z0 + lanes * laneGap - 3)], [x, 3.0, k(z0 + lanes * laneGap - 3)]],
          { dn: 0.3 * sc, sup: 0, capE: 'round' });
        addV(idx, 0.55, 'auto', 'steel');
      }
      for (let i = 0; i < cfg.vessels; i++) {
        const x = k(-24 + i * 15), z = k(z0 + lanes * laneGap + 6);
        dev('vesselV', x, z, { dn: 0.86 * sc, h: (3.6 + i * 0.2), len: 2.6, yellow: true });
        const feed = add([[x, 1.25, z], [x, 1.25, k(z0 + lanes * laneGap - 2)]], { dn: 0.26 * sc, sup: 0 });
        addV(feed, 0.5, 'plug', 'yellow');
      }
      // 清管球筒（卧式）
      dev('vesselH', k(halfX - 8), k(z0 - 18), { dn: 0.9 * sc, h: 2.4, len: 5.2 });
      const pig = add([[k(halfX - 18), 1.2, k(z0 - 18)], [k(halfX - 8), 1.2, k(z0 - 18)]],
        { dn: 0.34 * sc, sup: 0, fl: 3 });
      addV(pig, 0.35, 'wheel', 'red');
    } else if (kind === 'filter') {
      for (let i = 0; i < cfg.vessels; i++) {
        const x = k(-18 + i * 24), z = k(z0 + lanes * laneGap + 6);
        const warn = i === 1;
        dev('vesselV', x, z, { dn: 0.92 * sc, h: 4.3, len: 3.0, yellow: !warn });
        const feed = add([[x, 1.25, z], [x, 1.25, k(z0 + lanes * laneGap - 2)]],
          { dn: 0.3 * sc, sup: 0, color: warn ? 'red' : 'yellow' });
        addV(feed, 0.5, warn ? 'wheel' : 'auto', warn ? 'red' : 'steel');
        // U 形旁通，突出过滤区工艺特征
        add([[x - 3, 1.25, k(z - 5)], [x - 3, 3.0, k(z - 5)], [x + 3, 3.0, k(z - 5)], [x + 3, 1.25, k(z - 5)]],
          { dn: 0.2 * sc, bend: 3.0, sup: 0 });
      }
    } else if (kind === 'regulation') {
      const riser = add([[-halfX + 12, 1.25, k(z0 - 3)], [-halfX + 12, 4.2, k(z0 - 3)],
        [k(halfX - 12), 4.2, k(z0 - 3)], [k(halfX - 12), 1.25, k(z0 - 3)]],
        { dn: 0.36 * sc, bend: 2.8, sup: 0, fl: 4 });
      addV(riser, 0.24, 'auto', 'steel');
      addV(riser, 0.75, 'wheel', 'red');
      dev('vesselV', k(halfX - 20), k(z0 + lanes * laneGap + 5),
        { dn: 0.74 * sc, h: 3.2, len: 2.4, yellow: true });
    } else if (kind === 'distribution') {
      for (let i = 0; i < lanes; i++) {
        const z = k(z0 + i * laneGap);
        const out = add([[k(halfX - 10), y, z], [k(halfX + 4), y, z], [k(halfX + 4), y, k(z + 9)]],
          { dn: 0.24 * sc, bend: 2.6, sup: 2.6, fl: 2 });
        addV(out, 0.35, 'auto', 'steel');
        addV(out, 0.72, 'plug', 'yellow');
      }
    }

    // 放空立管（配气站较矮）
    dev('vent', k(halfX + 6), k(z0 - 13),
      { dn: 0.12 * sc, h: kind === 'distribution' ? 6.5 : 9.5, tag: '' });

    rebuild();

    // 展示 HUD 数据
    const nameEl = document.getElementById('vhName');
    const codeEl = document.getElementById('vhCode');
    const statusEl = document.getElementById('vhStatus');
    const statsEl = document.getElementById('vhStats');
    const eqEl = document.getElementById('vhEquip');
    const alarmEl = document.getElementById('vhAlarm');
    if (nameEl && s) nameEl.textContent = s.name;
    if (codeEl && s) codeEl.textContent = s.code + ' / ' + s.type + ' / ' + GAS_DATA.meta.dataLabel;
    if (statusEl && s) {
      statusEl.textContent = s.status === 'warn' ? '存在预警' : '运行正常';
      statusEl.className = 'vh-status' + (s.status === 'warn' ? ' warn' : '');
    }
    if (statsEl) statsEl.innerHTML = '管段 <b>' + ST.pipes.length + '</b> · 阀门 <b>' + ST.valves.length +
      '</b> · 设备 <b>' + ST.devices.length + '</b> · 站场规模 <b>' + Math.round(s ? s.capacity : 100) + ' 万Nm³/d</b>';
    if (eqEl && s) eqEl.innerHTML = s.equipment.map(function (e) {
      return '<div class="vh-eq"><i></i>' + e.name + '<span>' + e.count + '</span></div>';
    }).join('');
    if (alarmEl && s && s.status === 'warn') {
      const a = (s.events || []).filter(function (x) { return x.level === 'warn'; })[0];
      alarmEl.innerHTML = a ? '⚠ ' + a.text : '';
    } else if (alarmEl) alarmEl.innerHTML = '';

    cam.target = V3(0, 1.2, k(2));
    cam.theta = 0.62;
    cam.phi = 0.90;
    cam.radius = cfg.radius || 90;
    applyCam();
  }
'''
rep('''  /* 可视化嵌入（viewer=1）：切换为深色展示环境 */
  if (document.body.classList.contains('viewer')) {''',
    BUILDER + '''
  /* 可视化嵌入（viewer=1）：切换为深色展示环境 */
  if (document.body.classList.contains('viewer')) {
    try {
      var sid = new URLSearchParams(location.search).get('station');
      var scfg = sid && window.GAS_DATA ? (window.GAS_DATA.get(sid) || {}).model : null;
      if (scfg) buildStationScene(sid, scfg);
    } catch (err) { console.warn('站场场景构建失败', err); }''',
    '注入分站场场景构建')

TAIL = r'''
<script>
(function () {
  'use strict';
  if (!document.body.classList.contains('viewer') || !window.PF) return;
  var sid = new URLSearchParams(location.search).get('station');
  var cfg = sid && window.GAS_DATA ? (window.GAS_DATA.get(sid) || {}).model : null;
  var base = { radius: (cfg && cfg.radius) || 90 };
  var spin = null;
  function setView(theta, phi, radius, btn) {
    PF.cam.theta = theta; PF.cam.phi = phi; PF.cam.radius = radius;
    PF.applyCam();
    ['vhIso', 'vhTop', 'vhFront'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.classList.toggle('on', id === btn);
    });
  }
  function stopSpin() {
    if (spin) { clearInterval(spin); spin = null; }
    var el = document.getElementById('vhSpin');
    if (el) el.classList.remove('on');
  }
  var iso = document.getElementById('vhIso');
  var top = document.getElementById('vhTop');
  var front = document.getElementById('vhFront');
  var spinBtn = document.getElementById('vhSpin');
  if (iso) iso.onclick = function () { stopSpin(); setView(0.62, 0.90, base.radius, 'vhIso'); };
  if (top) top.onclick = function () { stopSpin(); setView(0, 0.10, base.radius * 1.05, 'vhTop'); };
  if (front) front.onclick = function () { stopSpin(); setView(0, 1.28, base.radius * 0.95, 'vhFront'); };
  if (spinBtn) spinBtn.onclick = function () {
    if (spin) { stopSpin(); return; }
    spinBtn.classList.add('on');
    spin = setInterval(function () { PF.cam.theta += 0.0035; PF.applyCam(); }, 16);
  };
})();
</script>
'''
rep('</body>', TAIL + '\n</body>', '注入三维视角控制脚本')

with io.open(PATH, 'w', encoding='utf-8') as f:
    f.write(src)

o, c = src.count('<div'), src.count('</div>')
ids = re.findall(r'id="([^"]+)"', src)
dup = sorted(set(i for i in ids if ids.count(i) > 1))
print('\n'.join(log))
print('div 开 %d / 闭 %d / 差 %d' % (o, c, o - c))
print('重复 id: %s' % (dup if dup else '无'))
print('PATCH_RESULT=%s' % ('PASS' if all('MISS' not in x for x in log) and o == c and not dup else 'FAIL'))
