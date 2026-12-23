// 验收：地面标线（红白 / 黄白相间，程序化条纹贴图，像管道一样创建与编辑）
// 覆盖：程序化贴图、带状几何与 UV、属性卡（配色/带宽/周期）、画标线落点、手柄与单轴拖动、
//       整体拖动、双击插点、撤销重做、序列化往返、删除、BOM、无控制台报错
import { connect, nav, evalJS, shot, sleep, send, events, URL } from './cdp.mjs';

const log = [];
const ok = (name, pass, extra) => log.push((pass ? 'PASS ' : 'FAIL ') + name + (extra == null ? '' : ' | ' + extra));

const toClient = async (x, y, z) => evalJS(`(() => {
  PF.camera.updateMatrixWorld();
  const v = new PF.T.Vector3(${x}, ${y}, ${z}).project(PF.camera);
  const r = PF.renderer.domElement.getBoundingClientRect();
  return { x: r.left + (v.x + 1) * 0.5 * r.width, y: r.top + (-v.y + 1) * 0.5 * r.height };
})()`);

const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }, extra));

async function drag(x0, y0, x1, y1) {
  await mouse('mousePressed', x0, y0);
  for (let i = 1; i <= 10; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x1 - x0) * i / 10, y: y0 + (y1 - y0) * i / 10, button: 'left', buttons: 1 });
    await sleep(16);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 });
}

await connect();
await nav(URL, 4200);

// ---------- 1. 构建：两条红白 + 一条黄白 ----------
const build = await evalJS(`(() => {
  PF.ST.pipes = []; PF.ST.valves = []; PF.ST.flanges = []; PF.ST.devices = []; PF.ST.models = [];
  PF.ST.marks = [
    { id: 'mkR', pts: [[-4, 0, 0], [-1, 0, 0], [-1, 0, 3]], tone: 'red', w: 0.15, seg: 0.6 },
    { id: 'mkY', pts: [[0, 0, 0], [4, 0, 0]], tone: 'yellow', w: 0.2, seg: 0.5 },
    { id: 'mkR2', pts: [[0, 0, 3], [8, 0, 3]], tone: 'red', w: 0.15, seg: 0.6 }
  ];
  PF.ST.sel = null;
  PF.rebuild();
  PF.cam.target.set(0, 0, 1.5); PF.cam.theta = 0; PF.cam.phi = 0.62; PF.cam.radius = 17; PF.applyCam();
  return PF.world.children.filter(c => c.userData.sel && c.userData.sel.type === 'mark').map(c => c.userData.sel.id);
})()`);
ok('mark groups built', Array.isArray(build) && build.length === 3, JSON.stringify(build));

// ---------- 2. 程序化贴图：canvas 按物理尺寸等比生成，居中彩色方块 + 白色留白 ----------
const tex = await evalJS(`(() => {
  const grab = id => {
    const g = PF.world.children.find(c => c.userData.sel && c.userData.sel.id === id);
    let mesh = null; g.traverse(o => { if (o.isMesh) mesh = o; });
    const map = mesh && mesh.material && mesh.material.map;
    if (!map || !map.image) return null;
    const c = map.image, ctx = c.getContext('2d');
    // 色块在周期正中，白底在周期前部（避开 x=0 接缝线）
    const a = ctx.getImageData(Math.round(c.width / 2), Math.round(c.height / 2), 1, 1).data;
    const b = ctx.getImageData(Math.round(c.width * 0.06), Math.round(c.height / 2), 1, 1).data;
    const edge = ctx.getImageData(Math.round(c.width / 2), 2, 1, 1).data; // 色块上留白
    return { w: c.width, h: c.height, type: c.tagName, colorPx: [a[0], a[1], a[2]], whitePx: [b[0], b[1], b[2]], edgePx: [edge[0], edge[1], edge[2]],
      matUuid: mesh.material.uuid, texUuid: map.uuid, isCanvasTex: map.isCanvasTexture === true,
      wrapS: map.wrapS, wrapT: map.wrapT, polyOffset: mesh.material.polygonOffset === true };
  };
  return { red: grab('mkR'), yellow: grab('mkY') };
})()`);
const isRed = p => p && p[0] > 150 && p[1] < 110 && p[2] < 110;
const isYellow = p => p && p[0] > 190 && p[1] > 140 && p[2] < 110;
const isWhite = p => p && p[0] > 190 && p[1] > 190 && p[2] > 180;
// mkR(seg .6,w .15)→W/H≈4，mkY(seg .5,w .2)→W/H≈2.5；物理等比 512px/m
ok('procedural canvas texture (physical UV scale)', !!(tex.red && tex.yellow && tex.red.isCanvasTex && tex.yellow.isCanvasTex
  && tex.red.type === 'CANVAS' && Math.abs(tex.red.w / tex.red.h - 0.6 / 0.15) < 0.05
  && Math.abs(tex.yellow.w / tex.yellow.h - 0.5 / 0.2) < 0.05
  && tex.yellow.matUuid !== tex.red.matUuid && tex.red.texUuid !== tex.yellow.texUuid && tex.red.polyOffset && tex.yellow.polyOffset),
  JSON.stringify({ red: tex.red && { w: tex.red.w, h: tex.red.h }, yellow: tex.yellow && { w: tex.yellow.w, h: tex.yellow.h } }));
ok('centered block + white margin, red/white & yellow/white', isRed(tex.red.colorPx) && isWhite(tex.red.whitePx) && isWhite(tex.red.edgePx)
  && isYellow(tex.yellow.colorPx) && isWhite(tex.yellow.whitePx) && isWhite(tex.yellow.edgePx),
  JSON.stringify({ r: tex.red.colorPx, rw: tex.red.whitePx, re: tex.red.edgePx, y: tex.yellow.colorPx, yw: tex.yellow.whitePx }));

// ---------- 3. 带状几何：处处等宽（无斜接膨胀）、弧长 UV、拐角细分 ----------
const geo = await evalJS(`(() => {
  const grab = id => {
    const g = PF.world.children.find(c => c.userData.sel && c.userData.sel.id === id);
    let mesh = null; g.traverse(o => { if (o.isMesh) mesh = o; });
    const p = mesh.geometry.attributes.position, uv = mesh.geometry.attributes.uv;
    const box = new PF.T.Box3().setFromObject(g);
    const sec = p.count / 2;
    // 检查每个横截面左右顶点距离＝带宽，且 U 严格递增、V 恒为 0/1
    let wmin = 1e9, wmax = -1e9, uMono = true, vOk = true, arc = 0;
    for (let i = 0; i < sec; i++) {
      const L = i * 2, R = i * 2 + 1;
      const d = Math.hypot(p.getX(L) - p.getX(R), p.getZ(L) - p.getZ(R));
      wmin = Math.min(wmin, d); wmax = Math.max(wmax, d);
      if (i && uv.getX(L) < uv.getX(L - 2) - 1e-6) uMono = false;
      if (uv.getY(L) !== 0 || uv.getY(R) !== 1 || uv.getX(L) !== uv.getX(R)) vOk = false;
    }
    // 用中心线近似累计弧长核对 U=弧长/period
    let umin = 1e9, umax = -1e9;
    for (let i = 0; i < uv.count; i++) { const u = uv.getX(i); umin = Math.min(umin, u); umax = Math.max(umax, u); }
    return { verts: p.count, w0: +wmin.toFixed(3), wmax: +wmax.toFixed(3), uMax: +umax.toFixed(3), uMin: +umin.toFixed(3),
      uMono, vOk, box: { x: +(box.max.x - box.min.x).toFixed(3), z: +(box.max.z - box.min.z).toFixed(3) },
      uvV: [uv.getY(0), uv.getY(1)], y: +p.getY(0).toFixed(3), doubleSide: mesh.material.side === PF.T.DoubleSide };
  };
  return { r: grab('mkR'), y: grab('mkY') };
})()`);
// 红白 L 形（1 个拐角圆角细分）：顶点 > 6；处处带宽 0.15（无斜接膨胀）；总长≈6m/周期0.6≈10（圆角使弧长略短）
ok('ribbon geometry & UV (uniform width across corner)', geo.r.verts > 6 && Math.abs(geo.r.w0 - 0.15) < 0.01
  && Math.abs(geo.r.wmax - 0.15) < 0.01 && geo.r.uMono && geo.r.vOk && Math.abs(geo.r.uMax - 10) < 0.25
  && geo.r.box.x > 3.0 && geo.r.box.z > 3.0 && geo.r.uvV[0] === 0 && geo.r.uvV[1] === 1
  && geo.y.verts === 4 && Math.abs(geo.y.w0 - 0.2) < 0.01 && Math.abs(geo.y.wmax - 0.2) < 0.01
  && geo.y.uMono && geo.y.vOk && Math.abs(geo.y.uMax - 8) < 0.05,
  JSON.stringify(geo));

// ---------- 4. 属性卡：配色切换 / 带宽 / 周期 / 总长 ----------
await evalJS(`PF.setSel({ type: 'mark', id: 'mkR' })`);
await sleep(200);
const props0 = await evalJS(`(() => {
  const has = id => !!document.getElementById(id);
  return { tone: (document.getElementById('mkTone') || {}).value, w: (document.getElementById('mkW') || {}).value,
    seg: (document.getElementById('mkSeg') || {}).value, len: (document.getElementById('mkLen') || {}).textContent || '',
    title: (document.querySelector('#props .pttl') || {}).textContent || '',
    insp: (document.getElementById('uiInspType') || {}).textContent || '',
    has: ['mkTone', 'mkW', 'mkSeg', 'mkLen', 'mkDup', 'mkRev', 'mkDel'].filter(id => !has(id)) };
})()`);
ok('mark props panel', props0.tone === 'red' && props0.w === '0.15' && props0.seg === '0.60' && /6\.00 m/.test(props0.len)
  && /地面标线/.test(props0.title) && props0.has.length === 0 && props0.insp === '地面标线', JSON.stringify(props0));

const propsEdit = await evalJS(`(() => {
  const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); };
  const mk = () => PF.ST.marks.find(m => m.id === 'mkR');
  const meshNow = () => { const g = PF.world.children.find(c => c.userData.sel && c.userData.sel.id === 'mkR'); let m = null; g.traverse(o => { if (o.isMesh) m = o; }); return m; };
  set('mkTone', 'yellow');
  const t1 = mk().tone;
  const img = meshNow().material.map.image;
  const c = img.getContext('2d').getImageData(Math.round(img.width / 2), Math.round(img.height / 2), 1, 1).data;
  set('mkTone', 'red');
  set('mkW', '0.30');
  const w = mk().w;
  const p = meshNow().geometry.attributes.position;
  const w0 = +Math.hypot(p.getX(0) - p.getX(1), p.getZ(0) - p.getZ(1)).toFixed(3);
  set('mkSeg', '1.2');
  const seg = mk().seg;
  const uv = meshNow().geometry.attributes.uv;
  let umax = 0; for (let i = 0; i < uv.count; i++) umax = Math.max(umax, uv.getX(i));
  return { t1, yellowPx: [c[0], c[1], c[2]], w, w0, seg, uMax: +umax.toFixed(3), toneBack: mk().tone };
})()`);
ok('props edit updates geometry & texture', propsEdit.t1 === 'yellow' && isYellow(propsEdit.yellowPx) && Math.abs(propsEdit.w - 0.3) < 1e-6
  && Math.abs(propsEdit.w0 - 0.3) < 0.01 && Math.abs(propsEdit.seg - 1.2) < 1e-6 && Math.abs(propsEdit.uMax - 5) < 0.25 && propsEdit.toneBack === 'red',
  JSON.stringify(propsEdit));
// 还原默认尺寸
await evalJS(`(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }; set('mkW', '0.15'); set('mkSeg', '0.6'); return true; })()`);
await sleep(150);

// ---------- 5. 画标线模式：点两下地面 + 结束，生成新标线 ----------
await evalJS(`(() => {
  PF.ST.sel = null; PF.rebuild();
  PF.cam.target.set(0, 0, 1.5); PF.cam.theta = 0; PF.cam.phi = 0.5; PF.cam.radius = 18; PF.applyCam();
  PF.ST.defaults.markTone = 'yellow'; PF.ST.defaults.markW = 0.2; PF.ST.defaults.markSeg = 0.8;
  PF.setMode('mark');
  return { mode: PF.ST.mode, chip: (document.getElementById('modeChip') || {}).textContent };
})()`);
await sleep(350);
const pA = await toClient(-2.0, 0, 4.0);
const pB = await toClient(2.0, 0, 4.0);
await mouse('mousePressed', pA.x, pA.y); await mouse('mouseReleased', pA.x, pA.y);
await sleep(60);
const mid = await evalJS(`({ pts: PF.ST.drawPts.length, hint: (document.getElementById('hint') || {}).textContent || '' })`);
await mouse('mousePressed', pB.x, pB.y); await mouse('mouseReleased', pB.x, pB.y);
await sleep(60);
const mid2 = await evalJS(`({ pts: PF.ST.drawPts.length })`);
const drawn = await evalJS(`(() => {
  PF.finishDraw();
  PF.setMode('select');
  const mk = PF.ST.marks[PF.ST.marks.length - 1];
  const g = PF.world.children.find(c => c.userData.sel && c.userData.sel.id === mk.id);
  return { n: PF.ST.marks.length, id: mk.id, pts: mk.pts, tone: mk.tone, w: mk.w, seg: mk.seg,
    sel: PF.ST.sel && PF.ST.sel.type, hasGroup: !!g, mode: PF.ST.mode, drawPts: PF.ST.drawPts.length };
})()`);
ok('draw mode click-to-create mark', mid.pts === 1 && /画标线/.test(mid.hint) && mid2.pts === 2 && drawn.n === 4 && drawn.hasGroup
  && drawn.tone === 'yellow' && drawn.w === 0.2 && drawn.seg === 0.8 && drawn.sel === 'mark' && drawn.drawPts === 0
  && Math.abs(drawn.pts[0][0] + 2) < 0.4 && Math.abs(drawn.pts[1][0] - 2) < 0.4 && Math.abs(drawn.pts[0][2] - 4) < 0.4,
  JSON.stringify({ mid, mid2, drawn }));

// 5b. Enter 结束绘制、Backspace 退点
await evalJS(`(() => { PF.ST.sel = null; PF.rebuild(); PF.setMode('mark'); return true; })()`);
await sleep(250);
const kA = await toClient(-3, 0, 5.5), kB = await toClient(0, 0, 5.5), kC = await toClient(3, 0, 5.5);
for (const p of [kA, kB, kC]) { await mouse('mousePressed', p.x, p.y); await mouse('mouseReleased', p.x, p.y); await sleep(50); }
const n3 = await evalJS(`PF.ST.drawPts.length`);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
await sleep(100);
const n2 = await evalJS(`PF.ST.drawPts.length`);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
await sleep(250);
const kRes = await evalJS(`(() => { const mk = PF.ST.marks[PF.ST.marks.length - 1]; return { n: PF.ST.marks.length, pts: mk.pts.length, x0: +mk.pts[0][0].toFixed(2), x1: +mk.pts[mk.pts.length - 1][0].toFixed(2), draw: PF.ST.drawPts.length, mode: PF.ST.mode }; })()`);
ok('Backspace pops point & Enter finishes draw', n3 === 3 && n2 === 2 && kRes.n === 5 && kRes.pts === 2 && Math.abs(kRes.x0 + 3) < 0.4 && Math.abs(kRes.x1) < 0.4 && kRes.draw === 0,
  JSON.stringify({ n3, n2, kRes }));
await evalJS(`PF.setMode('select')`); await sleep(150);

// ---------- 6. 选中手柄：每点 1 方块 + X/Z 双轴箭头，无 Y 轴 ----------
const handles = await evalJS(`(() => {
  PF.setSel({ type: 'mark', id: 'mkR' });
  let handles = 0, ax = { x: 0, y: 0, z: 0 }, plane = 0;
  PF.handlesG.traverse(o => {
    if (o.isMesh && o.userData.handle != null) handles++;
    const gz = o.userData.gizmo;
    if (gz) { if (gz.plane) plane++; else if (gz.axis) ax[gz.axis]++; }
  });
  return { handles, ax, plane, children: PF.handlesG.children.length };
})()`);
ok('mark handles: vertex boxes + ground X/Z axes', handles.handles === 3 && handles.ax.x === 3 && handles.ax.z === 3 && handles.ax.y === 0 && handles.plane === 0,
  JSON.stringify(handles));
await sleep(250);

// ---------- 7. 拖 X 箭头：只改该折点 X ----------
const giz = await evalJS(`(() => {
  let ax = null;
  PF.handlesG.traverse(o => { const gz = o.userData.gizmo; if (gz && gz.axis === 'x' && !gz.plane && gz.idx === 1) ax = o; });
  const shaftLen = g => g.children[0].position.length() * 2;
  return { org: [ax.position.x, ax.position.y, ax.position.z], k: ax.scale.x, len: shaftLen(ax) };
})()`);
const beforeAxis = await evalJS(`(() => { const mk = PF.ST.marks.find(m => m.id === 'mkR'); return mk.pts.map(q => q.slice()); })()`);
const s0 = await toClient(giz.org[0] + 0.45 * giz.len * giz.k, giz.org[1], giz.org[2]);
const s1 = await toClient(giz.org[0] + 1.15 * giz.len * giz.k, giz.org[1], giz.org[2]);
await drag(s0.x, s0.y, s1.x, s1.y);
await sleep(300);
const afterAxis = await evalJS(`(() => { const mk = PF.ST.marks.find(m => m.id === 'mkR'); return mk.pts.map(q => q.slice()); })()`);
ok('drag vertex X axis moves only X', Math.abs(afterAxis[1][0] - beforeAxis[1][0]) > 0.5
  && Math.abs(afterAxis[1][2] - beforeAxis[1][2]) < 0.02 && Math.abs(afterAxis[1][1] - beforeAxis[1][1]) < 1e-6
  && Math.abs(afterAxis[0][0] - beforeAxis[0][0]) < 1e-6 && Math.abs(afterAxis[2][0] - beforeAxis[2][0]) < 1e-6,
  JSON.stringify({ before: beforeAxis, after: afterAxis }));
await evalJS(`PF.doUndo()`); await sleep(250);
const undoAxis = await evalJS(`(() => { const mk = PF.ST.marks.find(m => m.id === 'mkR'); return mk.pts.map(q => q.slice()); })()`);
ok('undo restores vertex', Math.abs(undoAxis[1][0] - beforeAxis[1][0]) < 0.03 && Math.abs(undoAxis[1][2] - beforeAxis[1][2]) < 0.03, JSON.stringify(undoAxis));

// ---------- 8. 拖带身：整条沿地面平移 ----------
await evalJS(`PF.setSel({ type: 'mark', id: 'mkR2' })`); await sleep(200);
const beforeMove = await evalJS(`(() => { const mk = PF.ST.marks.find(m => m.id === 'mkR2'); return mk.pts.map(q => q.slice()); })()`);
const b0 = await toClient(5, 0.02, 3);
const b1 = await toClient(6, 0.02, 4);
await drag(b0.x, b0.y, b1.x, b1.y);
await sleep(300);
const afterMove = await evalJS(`(() => { const mk = PF.ST.marks.find(m => m.id === 'mkR2'); return { pts: mk.pts.map(q => q.slice()), sel: PF.ST.sel && PF.ST.sel.id }; })()`);
const dx = afterMove.pts[0][0] - beforeMove[0][0], dz = afterMove.pts[0][2] - beforeMove[0][2];
ok('drag mark body moves whole mark', Math.abs(dx) > 0.5 && Math.abs(dz) > 0.5
  && afterMove.pts.every((q, i) => Math.abs((q[0] - beforeMove[i][0]) - dx) < 1e-6 && Math.abs((q[2] - beforeMove[i][2]) - dz) < 1e-6 && Math.abs(q[1] - beforeMove[i][1]) < 1e-6)
  && afterMove.sel === 'mkR2', JSON.stringify({ before: beforeMove, after: afterMove.pts }));
await evalJS(`PF.doUndo()`); await sleep(250);
const undoMove = await evalJS(`(() => { const mk = PF.ST.marks.find(m => m.id === 'mkR2'); return mk.pts.map(q => q.slice()); })()`);
ok('undo restores mark position', Math.abs(undoMove[0][0] - beforeMove[0][0]) < 0.03 && Math.abs(undoMove[0][2] - beforeMove[0][2]) < 0.03, JSON.stringify(undoMove));

// ---------- 9. 双击标线插入折点 ----------
await evalJS(`PF.setSel({ type: 'mark', id: 'mkR2' })`); await sleep(200);
const insP = await toClient(2, 0.02, 3);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: insP.x, y: insP.y, button: 'left', buttons: 1, clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: insP.x, y: insP.y, button: 'left', buttons: 0, clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: insP.x, y: insP.y, button: 'left', buttons: 1, clickCount: 2 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: insP.x, y: insP.y, button: 'left', buttons: 0, clickCount: 2 });
await sleep(300);
const ins = await evalJS(`(() => { const mk = PF.ST.marks.find(m => m.id === 'mkR2'); return { n: mk.pts.length, pts: mk.pts.map(q => [+q[0].toFixed(2), +q[2].toFixed(2)]) }; })()`);
ok('double-click inserts vertex', ins.n === 3 && Math.abs(ins.pts[1][0] - 2) < 0.4 && Math.abs(ins.pts[1][1] - 3) < 0.4, JSON.stringify(ins));
await evalJS(`PF.doUndo()`); await sleep(250);

// ---------- 10. 序列化往返 + 旧存档兼容 ----------
const persist = await evalJS(`(() => {
  const before = PF.serialize();
  const o = JSON.parse(before);
  PF.applyState(JSON.parse(before));
  const after = PF.serialize();
  const legacy = { v: 3, pipes: [], valves: [], flanges: [], devices: [], models: [] };
  PF.applyState(legacy);
  const legacyMarks = PF.ST.marks.length;
  PF.applyState(JSON.parse(before));
  return { hasMarks: Array.isArray(o.marks) && o.marks.length === 5, same: before === after, legacyMarks,
    tones: PF.ST.marks.map(m => m.tone).join(','), built: PF.world.children.filter(c => c.userData.sel && c.userData.sel.type === 'mark').length };
})()`);
ok('serialize roundtrip & legacy save', persist.hasMarks && persist.same && persist.legacyMarks === 0 && persist.built === 5, JSON.stringify(persist));

// ---------- 11. 列表 / 统计 / BOM ----------
const listInfo = await evalJS(`(() => {
  const rows = Array.from(document.querySelectorAll('#list .row')).filter(r => r.dataset.t === 'mark').length;
  const count = (document.getElementById('count') || {}).textContent || '';
  const bom = PF.buildBOM();
  return { rows, count: /标线 5/.test(count), bom: bom.indexOf('地面标线') >= 0 && bom.indexOf('红白相间') >= 0 && bom.indexOf('黄白相间') >= 0,
    bomRows: bom.split('\\r\\n').filter(x => x.indexOf('地面标线') >= 0) };
})()`);
ok('list / count / BOM include marks', listInfo.rows === 5 && listInfo.count && listInfo.bom, JSON.stringify(listInfo));

// ---------- 12. Delete 删除 + 撤销 ----------
await evalJS(`PF.setSel({ type: 'mark', id: 'mkY' })`); await sleep(200);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
await sleep(250);
const del = await evalJS(`(() => { const n = PF.ST.marks.length; PF.doUndo(); return { n, back: PF.ST.marks.length }; })()`);
ok('Delete removes mark & undo restores', del.n === 4 && del.back === 5, JSON.stringify(del));

// ---------- 12b. 建造面板按钮：标线 / 红白相间 / 黄白相间 ----------
await evalJS(`(() => {
  const b = document.querySelector('#uiActivity [data-view="build"]');
  if (b) b.click();
  return true;
})()`);
await sleep(300);
const ui1 = await evalJS(`(() => {
  const has = id => !!document.getElementById(id);
  const r = { hasAll: ['m_mark', 'vt_mark', 'mkRed', 'mkYellow', 'mkDefW', 'mkDefSeg'].every(has) };
  document.getElementById('mkYellow').click();
  r.afterYellow = { mode: PF.ST.mode, tone: PF.ST.defaults.markTone, on: document.getElementById('mkYellow').classList.contains('on'),
    redOn: document.getElementById('mkRed').classList.contains('on'), chip: (document.getElementById('modeChip') || {}).textContent };
  document.getElementById('mkRed').click();
  r.afterRed = { mode: PF.ST.mode, tone: PF.ST.defaults.markTone, on: document.getElementById('mkRed').classList.contains('on') };
  const w = document.getElementById('mkDefW'); w.value = '0.25'; w.dispatchEvent(new Event('change', { bubbles: true }));
  r.w = PF.ST.defaults.markW;
  w.value = '0.15'; w.dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('m_mark').click();
  r.afterBtn = { mode: PF.ST.mode, on: document.getElementById('m_mark').classList.contains('on') };
  return r;
})()`);
await sleep(200);
const ui2 = await evalJS(`(() => {
  const vt = document.getElementById('vt_mark').classList.contains('on');
  PF.setMode('select');
  return { vt, mode: PF.ST.mode };
})()`);
ok('mark UI buttons & mode', ui1.hasAll && ui1.afterYellow.mode === 'mark' && ui1.afterYellow.tone === 'yellow' && ui1.afterYellow.on && !ui1.afterYellow.redOn
  && ui1.afterYellow.chip === '标线' && ui1.afterRed.tone === 'red' && ui1.afterRed.on && ui1.w === 0.25
  && ui1.afterBtn.mode === 'mark' && ui1.afterBtn.on && ui2.vt && ui2.mode === 'select',
  JSON.stringify({ ui1, ui2 }));
await sleep(200);
const uiShot = await shot('.screenshots/mark_ui.png', 1600, 900, 1);
ok('ui screenshot saved', uiShot > 20000, 'bytes=' + uiShot);

// ---------- 13. 场景展示与截图 ----------
await evalJS(`(() => {
  PF.ST.marks = [
    { id: 's1', pts: [[-5, 0, -1.5], [-1, 0, -1.5], [-1, 0, 2.5]], tone: 'red', w: 0.15, seg: 0.6 },
    { id: 's2', pts: [[-5, 0, 2.5], [5, 0, 2.5]], tone: 'yellow', w: 0.15, seg: 0.6 },
    { id: 's3', pts: [[1, 0, -1.5], [1, 0, 4.5]], tone: 'red', w: 0.15, seg: 0.6 },
    { id: 's4', pts: [[-5, 0, -1.5], [5, 0, -1.5]], tone: 'yellow', w: 0.15, seg: 0.6 }
  ];
  PF.setSel({ type: 'mark', id: 's1' });
  PF.cam.target.set(0, 0, 1.2); PF.cam.theta = 0.55; PF.cam.phi = 0.92; PF.cam.radius = 15; PF.applyCam();
  return true;
})()`);
await sleep(700);
const shotBytes = await shot('.screenshots/mark_scene.png', 1600, 900, 1);
ok('screenshot saved', shotBytes > 20000, 'bytes=' + shotBytes);

const errs = events.filter(x => !/favicon\.ico/.test(x) && !/^CONSOLE warning THREE\.WebGLProgram/.test(x));
ok('no console errors', errs.length === 0, JSON.stringify(errs.slice(0, 5)));

console.log(log.join('\n'));
const fails = log.filter(x => x.startsWith('FAIL'));
console.log('SUMMARY pass=' + (log.length - fails.length) + ' fail=' + fails.length);
process.exit(fails.length ? 1 : 0);
