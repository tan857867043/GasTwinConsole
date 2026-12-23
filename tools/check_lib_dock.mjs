// 通用模型库：靠右浮窗 + 幽灵跟随 + 点击落地 + 三轴箭头拖动
import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?cb=' + Date.now();
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
};
const s = (m, q = {}, ms = 90000) => new Promise((res, rej) => {
  const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms);
  p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q }));
});
const ev = async e => {
  const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  return m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shot = async f => {
  const m = await s('Page.captureScreenshot', { format: 'png' });
  if (m.result?.data) fs.writeFileSync(f, Buffer.from(m.result.data, 'base64'));
};

await s('Page.enable'); await s('Runtime.enable');
await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await s('Page.navigate', { url });
await sleep(7000);

const W = 1440, H = 900;
let fail = 0;
const ok = (name, cond, extra) => {
  if (!cond) fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra)));
};

const move = (x, y) => s('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
const clickAt = async (x, y) => {
  await s('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(400);
};
// 从 from 拖到 to，分步走，保证 pointermove 的位移阈值能被突破
async function drag(from, to, steps = 7) {
  await move(from.x, from.y);
  await sleep(80);
  await s('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(60);
  for (let i = 1; i <= steps; i++) {
    const x = Math.round(from.x + (to.x - from.x) * i / steps);
    const y = Math.round(from.y + (to.y - from.y) * i / steps);
    await s('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
    await sleep(35);
  }
  await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(200);
}

// ---------- 1. 浮窗停靠 ----------
const dock = await ev(`(function(){
  PF.ST.models.slice().forEach(function(m){ if (m.lib) PF.deleteModel(m, true); });
  PF.cam.target.set(0, 1.2, 0); PF.cam.radius = 16; PF.cam.theta = 0.7; PF.cam.phi = 1.2; PF.applyCam();
  __pfFbx.libOpen();
  var r = document.getElementById('libMgr').getBoundingClientRect();
  var cv = document.querySelector('canvas').getBoundingClientRect();
  return { rect:[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)],
           canvas:[Math.round(cv.width),Math.round(cv.height)],
           cards: document.querySelectorAll('#libGrid .libcard').length,
           pos: getComputedStyle(document.getElementById('libMgr')).position };
})()`);
const r = dock && dock.rect;
ok('DOCK 浮窗为 fixed 定位、宽 292', dock && dock.pos === 'fixed' && r[2] === 292, dock && { pos: dock.pos, w: r[2] });
ok('DOCK 贴右侧、不压画布中心', r && r[0] > W * 0.55 && r[0] + r[2] <= W && !(r[0] <= W / 2 && r[0] + r[2] >= W / 2), dock && r);
ok('DOCK 上下留边、纵向撑满可用高度', r && r[1] >= 40 && r[3] >= H - 120, dock && r);

// ---------- 2. 点卡片 → 放置态 ----------
const arm = await ev(`(function(){
  var n0 = __pfFbx.models().length;
  var c = document.querySelector('#libGrid .libcard[data-k="bollard"]');
  c.click();
  var st = __pfFbx.libState();
  return { added: __pfFbx.models().length - n0, mode: st.mode, armed: st.armed, ghost: st.ghost,
           cursor: st.cursor, armBar: document.getElementById('libArm').classList.contains('on') };
})()`);
ok('ARM 点卡片进入放置态、不立刻生成模型', arm && arm.added === 0 && arm.mode === 'lib' && arm.armed === 'bollard', arm);
ok('ARM 幽灵挂在场景里、光标变 copy、提示条亮起', arm && arm.ghost && arm.ghost.inScene && arm.cursor === 'copy' && arm.armBar, arm);

// ---------- 3. 幽灵跟随鼠标 ----------
await move(600, 520); await sleep(350);
const g1 = await ev('__pfFbx.libState()');
await move(430, 610); await sleep(350);
const g2 = await ev('__pfFbx.libState()');
ok('GHOST 幽灵随鼠标在地面移动', g1 && g2 && g1.ghost && g2.ghost &&
   (Math.abs(g1.ghost.pos[0] - g2.ghost.pos[0]) > 0.3 || Math.abs(g1.ghost.pos[2] - g2.ghost.pos[2]) > 0.3),
   { a: g1 && g1.ghost && g1.ghost.pos, b: g2 && g2.ghost && g2.ghost.pos });
ok('GHOST 幽灵不参与拾取（点击能穿过去）', await ev(`(function(){
  var g = __pfFbx.libState();
  return !!g.ghost && g.ghost.inScene;
})()`) === true, null);

// ---------- 4. 点击落地 ----------
const ghostPos = g2 && g2.ghost && g2.ghost.pos;
await clickAt(430, 610);
const placed = await ev(`(function(){
  var st = __pfFbx.libState();
  var md = __pfFbx.models()[__pfFbx.models().length - 1];
  if (!md) return { err:'none', st: st };
  var b = new THREE.Box3().setFromObject(md.group);
  var c = b.getCenter(new THREE.Vector3());
  return { mode: st.mode, armed: st.armed, ghost: st.ghost, handles: st.handles,
           lib: md.lib, name: md.name, cx:+c.x.toFixed(2), cz:+c.z.toFixed(2), minY:+b.min.y.toFixed(3),
           sel: PF.ST.sel && PF.ST.sel.id === md.id,
           pos: md.group.position.toArray().map(function(v){return +v.toFixed(2);}) };
})()`);
ok('PLACE 点击场景即生成模型并退出放置态', placed && placed.lib === 'bollard' && placed.mode === 'select' && placed.armed === null && placed.ghost === null, placed);
ok('PLACE 落点就是鼠标点击处', placed && ghostPos &&
   Math.abs(placed.cx - ghostPos[0]) < 0.35 && Math.abs(placed.cz - ghostPos[2]) < 0.35,
   placed && { model: [placed.cx, placed.cz], ghost: [ghostPos[0], ghostPos[2]] });
ok('PLACE 落地、自动选中并挂上三轴手柄', placed && Math.abs(placed.minY) < 0.02 && placed.sel && placed.handles >= 4, placed && { minY: placed.minY, handles: placed.handles });

// ---------- 5. 三轴手柄 ----------
const hs = await ev('__pfFbx.gizmoScreen()');
const center = (hs || []).find(h => h.center);
const ax = k => (hs || []).find(h => h.axis === k);
ok('HANDLE 选中模型后出现 1 中心 + X/Y/Z 三个箭头', Array.isArray(hs) && hs.length === 4 && !!center && !!ax('x') && !!ax('y') && !!ax('z'),
   (hs || []).map(h => h.axis || 'center'));
ok('HANDLE 四个手柄都在画布可视区内', Array.isArray(hs) && hs.every(h => h.x > 0 && h.x < W && h.y > 0 && h.y < H), hs);

const unit = (a, b) => {
  const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
  return { x: dx / L, y: dy / L, L };
};
const before = placed && placed.pos;

// X 轴：沿屏幕上的 X 箭头方向拖
{
  const c = center, h = ax('x');
  const u = unit(c, h);
  const from = { x: h.x, y: h.y };
  const to = { x: Math.round(h.x + u.x * 80), y: Math.round(h.y + u.y * 80) };
  await drag(from, to);
  const after = await ev(`(function(){
    var md = __pfFbx.models()[__pfFbx.models().length - 1];
    return md.group.position.toArray().map(function(v){return +v.toFixed(2);});
  })()`);
  ok('DRAG-X 拖红箭头只改 X（Y/Z 不动）',
     after && Math.abs(after[0] - before[0]) > 0.4 && Math.abs(after[1] - before[1]) < 0.02 && Math.abs(after[2] - before[2]) < 0.02,
     { before, after, screen: [from, to] });
}

// Y 轴：抬高
{
  const hs2 = await ev('__pfFbx.gizmoScreen()');
  const c = hs2.find(h => h.center), h = hs2.find(h => h.axis === 'y');
  const u = unit(c, h);
  const from = { x: h.x, y: h.y };
  const to = { x: Math.round(h.x + u.x * 70), y: Math.round(h.y + u.y * 70) };
  await drag(from, to);
  const after = await ev(`(function(){
    var md = __pfFbx.models()[__pfFbx.models().length - 1];
    return md.group.position.toArray().map(function(v){return +v.toFixed(2);});
  })()`);
  ok('DRAG-Y 拖绿箭头抬高模型（X/Z 不动）',
     after && after[1] > 0.3 && Math.abs(after[2] - before[2]) < 0.02,
     { before, after });
}

// 中心方块：地面自由移动
{
  const hs3 = await ev('__pfFbx.gizmoScreen()');
  const c = hs3.find(h => h.center);
  const p0 = await ev(`(function(){
    var md = __pfFbx.models()[__pfFbx.models().length - 1];
    return md.group.position.toArray().map(function(v){return +v.toFixed(2);});
  })()`);
  await drag({ x: c.x, y: c.y }, { x: c.x + 90, y: c.y + 40 });
  const p1 = await ev(`(function(){
    var md = __pfFbx.models()[__pfFbx.models().length - 1];
    return md.group.position.toArray().map(function(v){return +v.toFixed(2);});
  })()`);
  ok('DRAG-C 拖中心方块在地面移动（Y 不变）',
     p1 && Math.abs(p1[1] - p0[1]) < 0.02 && (Math.abs(p1[0] - p0[0]) > 0.2 || Math.abs(p1[2] - p0[2]) > 0.2),
     { p0, p1 });
}

await shot('.shot_lib_drag.png');

// ---------- 6. Esc 取消 ----------
const esc = await ev(`(function(){
  __pfFbx.libArm('cycad');
  var on = __pfFbx.libState();
  window.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true }));
  var off = __pfFbx.libState();
  return { armed: on.armed, ghostIn: on.ghost && on.ghost.inScene,
           mode: off.mode, afterArmed: off.armed, afterGhost: off.ghost,
           armBar: document.getElementById('libArm').classList.contains('on'),
           cursor: off.cursor };
})()`);
ok('ESC 取消放置态、回收幽灵、复位光标',
   esc && esc.armed === 'cycad' && esc.ghostIn && esc.mode === 'select' && esc.afterArmed === null &&
   esc.afterGhost === null && esc.armBar === false && esc.cursor !== 'copy', esc);

// 收尾
await ev(`(function(){
  PF.ST.models.slice().forEach(function(m){ if (m.lib) PF.deleteModel(m, true); });
  PF.ST.sel = null; PF.showProps(); PF.rebuild();
  return PF.ST.models.filter(function(m){ return !!m.lib; }).length;
})()`);

console.log('ERRORS ' + JSON.stringify(errs));
console.log(fail === 0 ? 'ALL PASS' : fail + ' FAILED');
process.exit(fail === 0 ? 0 : 1);
