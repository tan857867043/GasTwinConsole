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
await s('Page.enable'); await s('Runtime.enable');
await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 6500));

const HELPERS = `
  function libKeys(){ return __pfFbx.libList().map(function(d){return d.key;}); }
  function byKey(k){ return __pfFbx.models().filter(function(m){return m.lib===k;}); }
  function box(md){
    var b = new THREE.Box3().setFromObject(md.group);
    var c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3());
    return { minY:+b.min.y.toFixed(3), cx:+c.x.toFixed(3), cz:+c.z.toFixed(3),
             w:+s.x.toFixed(2), h:+s.y.toFixed(2), d:+s.z.toFixed(2) };
  }
`;

const LIB_COUNT = 9;   // 模型库条目数，加模型时改这一处

let fail = 0;
const ok = (name, cond, extra) => {
  if (!cond) fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra)));
};

// 1) 清单
const list = await ev(`(function(){ return __pfFbx.libList(); })()`);
ok('LIB 清单 ' + LIB_COUNT + ' 条且 key 唯一', Array.isArray(list) && list.length === LIB_COUNT && new Set(list.map(d => d.key)).size === LIB_COUNT, list && list.map(d => d.key));
ok('LIB 每条都有名称/分类', Array.isArray(list) && list.every(d => d.name && d.cat), list && list.map(d => d.cat));

// 2) 逐个构建，检查落地与居中（插进场景量包围盒，量完立刻撤掉）
const geo = await ev(`(function(){
  ${HELPERS}
  var out = [];
  __pfFbx.libList().forEach(function(d){
    var g = null;
    try { g = __pfFbx.libAdd(d.key, { quiet:true, x:0, z:0 }); } catch(e){ out.push({k:d.key, err:String(e)}); return; }
    if (!g) { out.push({k:d.key, err:'null'}); return; }
    var b = box(g);
    out.push({ k:d.key, name:g.name, minY:b.minY, cx:b.cx, cz:b.cz, w:b.w, h:b.h, d:b.d,
               meshes:g.meshes, tris:g.tris, mats:__pfFbx.list(g).length,
               matNames:__pfFbx.list(g).map(function(x){return x.name;}) });
    // 量完撤掉，避免污染后续用例
    if (g.group && g.group.parent) g.group.parent.remove(g.group);
    PF.ST.models = PF.ST.models.filter(function(o){ return o.id !== g.id; });
  });
  return out;
})()`);
const bad = (geo || []).filter(g => g.err || Math.abs(g.minY) > 0.02 || Math.abs(g.cx) > 0.02 || Math.abs(g.cz) > 0.02);
ok('GEO 全部构建成功且底面贴地、X/Z 居中', Array.isArray(geo) && geo.length === LIB_COUNT && bad.length === 0, bad.length ? bad : (geo || []).map(g => g.k + ' h=' + g.h));
ok('GEO 每个模型 ≥3 个部件、≥2 个材质', Array.isArray(geo) && geo.every(g => !g.err && g.meshes >= 3 && g.mats >= 2), (geo || []).map(g => g && g.k + ':' + g.meshes + '/' + g.mats));
ok('GEO 尺寸合理（0.2~7 m）', Array.isArray(geo) && geo.every(g => !g.err && g.h > 0.2 && g.h < 7.5 && g.w < 4 && g.d < 4), (geo || []).map(g => g && g.k + ' ' + g.w + 'x' + g.h + 'x' + g.d));
ok('GEO 材质有中文名（属性卡可辨识）', Array.isArray(geo) && geo.every(g => !g.err && g.matNames.every(n => n && n.length > 0)), (geo || [])[0] && (geo || [])[0].matNames);

// 3) 插入到当前视角中心并落地
const ins = await ev(`(function(){
  ${HELPERS}
  PF.cam.target.set(3, 0, -2);
  var n0 = __pfFbx.models().length;
  var md = __pfFbx.libAdd('monitor', {});
  var b = box(md);
  return { added: __pfFbx.models().length - n0, id: md.id, name: md.name, lib: md.lib,
           cx: b.cx, cz: b.cz, minY: b.minY, inScene: !!md.group.parent,
           sel: PF.ST.sel && PF.ST.sel.id === md.id,
           hasSelTag: !!md.group.userData.sel, tris: md.tris };
})()`);
ok('INS 插入 1 件并落在视角中心', ins && ins.added === 1 && Math.abs(ins.cx - 3) < 0.05 && Math.abs(ins.cz + 2) < 0.05, ins);
ok('INS 已落地（底面 y≈0）且已进场景', ins && Math.abs(ins.minY) < 0.02 && ins.inScene, ins && { minY: ins.minY, inScene: ins.inScene });
ok('INS 插入后自动选中，可点选', ins && ins.sel && ins.hasSelTag, ins && { sel: ins.sel, tag: ins.hasSelTag });

// 4) 材质面板可用
const panel = await ev(`(function(){
  ${HELPERS}
  var md = byKey('monitor').pop();
  PF.ST.sel = { type:'model', id: md.id };
  PF.showProps();
  var need = ['mtColor','mtR','mtMt','mtCC','mtNs','mtMap','mX','mY','mZ','mRotY','mScale','mDel'];
  var miss = need.filter(function(k){ return !document.getElementById(k); });
  return { missing: miss, title: (document.querySelector('#props .pttl')||{}).textContent,
           mats: __pfFbx.list(md).length, rows: document.querySelectorAll('#props .kv').length };
})()`);
ok('PANEL 材质微调控件齐全', panel && panel.missing.length === 0, panel);
ok('PANEL 属性卡标题为「模型参数」', panel && panel.title === '模型参数', panel && panel.title);

// 5) 缩略图非空且不是全黑
const thumb = await ev(`(function(){
  var url = __pfFbx.libThumb('monitor');
  if (!url || url.indexOf('data:image/png') !== 0) return { url: (url||'').slice(0,24), ok:false };
  return new Promise(function(res){
    var im = new Image();
    im.onload = function(){
      var cv = document.createElement('canvas'); cv.width = im.width; cv.height = im.height;
      var g = cv.getContext('2d'); g.drawImage(im, 0, 0);
      var d = g.getImageData(0, 0, im.width, im.height).data;
      var sum = 0, n = 0, mx = 0;
      for (var i = 0; i < d.length; i += 4) { var l = (d[i]+d[i+1]+d[i+2])/3; sum += l; n++; if (l > mx) mx = l; }
      res({ ok:true, w:im.width, h:im.height, len:url.length, avg:+(sum/n).toFixed(1), max:mx });
    };
    im.onerror = function(){ res({ ok:false, err:'decode' }); };
    im.src = url;
  });
})()`);
ok('THUMB 生成有效 PNG 且非全黑', thumb && thumb.ok && thumb.avg > 12 && thumb.max > 90, thumb);

// 6) 每个模型都能出缩略图
const thumbs = await ev(`(function(){
  var out = {};
  __pfFbx.libList().forEach(function(d){ var u = __pfFbx.libThumb(d.key); out[d.key] = u ? u.length : 0; });
  return out;
})()`);
ok('THUMB 全部模型都有缩略图', thumbs && Object.values(thumbs).every(v => v > 2000), thumbs);

// 7) 存档往返：快照带 lib 字段，删掉后按快照重建
const round = await ev(`(function(){
  ${HELPERS}
  var md = byKey('monitor').pop();
  md.rotY = 45; md.scale = 1.25;
  __pfFbx.applyFlags(md);
  var snap = __pfFbx.snapshot(md);
  var before = box(md);
  var px = +md.group.position.x.toFixed(2), pz = +md.group.position.z.toFixed(2);
  var keepId = md.id;
  __pfFbx.models().slice().forEach(function(m){ if (m.id === keepId) { m.group.parent && m.group.parent.remove(m.group); PF.ST.models = PF.ST.models.filter(function(o){return o.id !== m.id;}); } });
  var gone = __pfFbx.models().filter(function(m){return m.id===keepId;}).length;
  return __pfFbx.restore([snap]).then(function(){
    var back = __pfFbx.models().filter(function(m){return m.id===keepId;})[0];
    if (!back) return { snapLib: snap.lib, gone: gone, back: false };
    var after = box(back);
    return { snapLib: snap.lib, gone: gone, back: true, lib: back.lib, name: back.name,
             rotY: back.rotY, scale: back.scale, px: px, pz: pz,
             ax: +back.group.position.x.toFixed(2), az: +back.group.position.z.toFixed(2),
             before: before, after: after, inScene: !!back.group.parent };
  });
})()`);
ok('SAVE 快照写入 lib 字段', round && round.snapLib === 'monitor', round && round.snapLib);
ok('SAVE 删除后能按快照重建', round && round.gone === 0 && round.back && round.inScene, round);
ok('SAVE 重建后旋转/缩放/位置一致', round && round.back && round.rotY === 45 && round.scale === 1.25 &&
   Math.abs(round.after.h - round.before.h * 1.25) < 0.03 && Math.abs(round.after.minY) < 0.02 &&
   round.ax === round.px && round.az === round.pz,
   round && { before: round.before, after: round.after, px: round.px, ax: round.ax, pz: round.pz, az: round.az });

// 8) 删除
const del = await ev(`(function(){
  ${HELPERS}
  var md = byKey('monitor').pop();
  var n0 = __pfFbx.models().length;
  __pfFbx.models();
  PF.ST.sel = { type:'model', id: md.id };
  // 走界面删除按钮
  PF.showProps();
  var b = document.getElementById('mDel');
  if (!b) return { err:'no mDel' };
  window.confirm = function(){ return true; };
  b.click();
  return { before: n0, after: __pfFbx.models().length, inScene: !!md.group.parent };
})()`);
ok('DEL 删除按钮生效且移出场景', del && del.after === del.before - 1 && del.inScene === false, del);

// 9) 弹窗与卡片
const ui = await ev(`(function(){
  __pfFbx.libOpen();
  var on = document.getElementById('libMgr').classList.contains('on');
  var cards = document.querySelectorAll('#libGrid .libcard').length;
  var cats = document.querySelectorAll('#libGrid .libcard .cat').length;
  var cnt = (document.getElementById('libCount')||{}).textContent;
  // 搜索过滤
  var si = document.getElementById('libSearch');
  si.value = '消防'; si.dispatchEvent(new Event('input', {bubbles:true}));
  var hit = document.querySelectorAll('#libGrid .libcard').length;
  si.value = ''; si.dispatchEvent(new Event('input', {bubbles:true}));
  return { on: on, cards: cards, cats: cats, cnt: cnt, hit: hit };
})()`);
ok('UI 弹窗打开、' + LIB_COUNT + ' 张卡片、每张带分类标签', ui && ui.on && ui.cards === LIB_COUNT && ui.cats >= 4, ui);
ok('UI 搜索「消防」命中 3 条', ui && ui.hit === 3, ui && ui.hit);

// 9b) 点卡片 = 进入放置态（不再直接插入，也不关窗）
const arm = await ev(`(function(){
  ${HELPERS}
  var n0 = __pfFbx.models().length;
  var c = document.querySelector('#libGrid .libcard[data-k="hydrant"]');
  if (!c) return { err:'no card' };
  c.click();
  var st = __pfFbx.libState();
  return { added: __pfFbx.models().length - n0, mode: st.mode, armed: st.armed,
           ghost: st.ghost, cursor: st.cursor, handles: st.handles,
           open: document.getElementById('libMgr').classList.contains('on'),
           onCard: c.classList.contains('on'),
           armBar: document.getElementById('libArm').classList.contains('on'),
           armName: (document.getElementById('libArmName')||{}).textContent };
})()`);
ok('ARM 点卡片进入放置态、不直接插入模型', arm && arm.added === 0 && arm.mode === 'lib' && arm.armed === 'hydrant', arm);
ok('ARM 幽灵已入场景并带 copy 光标', arm && arm.ghost && arm.ghost.inScene === true && arm.cursor === 'copy', arm && { ghost: arm.ghost, cursor: arm.cursor });
ok('ARM 浮窗保持打开、卡片高亮、提示条显示模型名', arm && arm.open && arm.onCard && arm.armBar && arm.armName === '消防栓', arm);

// 9c) 鼠标在场景里点一下 → 落在点击位置（不是视角中心）
const PX = 560, PY = 560;
await s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: PX, y: PY, button: 'none', buttons: 0 });
await new Promise(r => setTimeout(r, 350));
const follow = await ev(`(function(){
  ${HELPERS}
  var st = __pfFbx.libState();
  if (!st.ghost) return { err:'no ghost' };
  return { pos: st.ghost.pos, inScene: st.ghost.inScene };
})()`);
ok('GHOST 幽灵跟随鼠标在地面移动（不贴原点）', follow && follow.inScene && (Math.abs(follow.pos[0]) > 0.05 || Math.abs(follow.pos[2]) > 0.05), follow);

await s('Input.dispatchMouseEvent', { type: 'mousePressed', x: PX, y: PY, button: 'left', buttons: 1, clickCount: 1 });
await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: PX, y: PY, button: 'left', buttons: 0, clickCount: 1 });
await new Promise(r => setTimeout(r, 600));
const click = await ev(`(function(){
  ${HELPERS}
  var st = __pfFbx.libState();
  var md = __pfFbx.models()[__pfFbx.models().length - 1];
  if (!md) return { err:'no model', st: st };
  var b = box(md);
  return { mode: st.mode, armed: st.armed, ghost: st.ghost, handles: st.handles,
           lib: md.lib, name: md.name, cx: b.cx, cz: b.cz, minY: b.minY,
           ghostPos: ${JSON.stringify(follow && follow.pos)},
           sel: PF.ST.sel && PF.ST.sel.id === md.id,
           open: document.getElementById('libMgr').classList.contains('on') };
})()`);
ok('PLACE 点击场景生成模型并退出放置态', click && click.lib === 'hydrant' && click.mode === 'select' && click.armed === null && click.ghost === null, click);
ok('PLACE 落点 = 鼠标点击位置（不是视角中心）', click && Math.abs(click.cx - click.ghostPos[0]) < 0.35 && Math.abs(click.cz - click.ghostPos[2]) < 0.35,
   click && { model: [click.cx, click.cz], ghost: [click.ghostPos[0], click.ghostPos[2]] });
ok('PLACE 落地、自动选中并挂上三轴手柄', click && Math.abs(click.minY) < 0.02 && click.sel && click.handles >= 4, click && { minY: click.minY, sel: click.sel, handles: click.handles });

// 9d) Esc 取消放置态，不留残影
const esc = await ev(`(function(){
  ${HELPERS}
  __pfFbx.libArm('cycad');
  var on = __pfFbx.libState();
  window.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true }));
  var off = __pfFbx.libState();
  return { armed: on.armed, ghostIn: on.ghost && on.ghost.inScene,
           afterMode: off.mode, afterArmed: off.armed, afterGhost: off.ghost,
           armBar: document.getElementById('libArm').classList.contains('on') };
})()`);
ok('ESC 取消放置态并回收幽灵', esc && esc.armed === 'cycad' && esc.ghostIn && esc.afterMode === 'select' && esc.afterArmed === null && esc.afterGhost === null && esc.armBar === false, esc);

// 10) 同一模型插两次材质互不影响
const indep = await ev(`(function(){
  var a = __pfFbx.libAdd('bollard', { quiet:true, ground:false });
  var b = __pfFbx.libAdd('bollard', { quiet:true, ground:false });
  var ma = __pfFbx.list(a)[0].m, mb = __pfFbx.list(b)[0].m;
  var same = ma.uuid === mb.uuid;
  var c0 = '#' + mb.color.getHexString();
  ma.color.set('#123456');
  return { sameInstance: same, a: '#' + ma.color.getHexString(), b: '#' + mb.color.getHexString(), bOrig: c0,
           geoShared: __pfFbx.list(a)[0].m === __pfFbx.list(b)[0].m };
})()`);
ok('IND 两次插入的材质是独立实例', indep && indep.sameInstance === false && indep.b === indep.bOrig, indep);

// 11) 撤销 / 重做
const undo = await ev(`(function(){
  ${HELPERS}
  PF.ST.models.slice().forEach(function(m){ if(m.lib) PF.deleteModel(m, true); });
  PF.ST.sel = null; PF.showProps(); PF.rebuild();
  var n0 = __pfFbx.models().length;
  __pfFbx.libAdd('sign', {});
  var n1 = __pfFbx.models().length;
  PF.doUndo();
  var n2 = __pfFbx.models().length;
  PF.doRedo();
  return new Promise(function(res){
    setTimeout(function(){ res({ n0:n0, afterAdd:n1, afterUndo:n2, afterRedo:__pfFbx.models().length }); }, 400);
  });
})()`);
ok('UNDO 插入可撤销、可重做', undo && undo.afterAdd === undo.n0 + 1 && undo.afterUndo === undo.n0 && undo.afterRedo === undo.n0 + 1, undo);

// 12) Ctrl+D 复制模型库构件
const dup = await ev(`(function(){
  ${HELPERS}
  var md = byKey('sign').pop();
  if (!md) return { err:'no sign' };
  PF.setSel({ type:'model', id: md.id });
  var n0 = __pfFbx.models().length;
  window.dispatchEvent(new KeyboardEvent('keydown', { key:'d', ctrlKey:true, bubbles:true }));
  var n1 = __pfFbx.models().length;
  var last = __pfFbx.models()[__pfFbx.models().length - 1];
  return { before:n0, after:n1, lib:last.lib, sameName: last.name === md.name,
           distinct: last.id !== md.id, offset: [+(last.group.position.x - md.group.position.x).toFixed(2)] };
})()`);
ok('DUP Ctrl+D 可复制模型库构件', dup && dup.after === dup.before + 1 && dup.lib === 'sign' && dup.distinct, dup);

// 收尾：清掉本轮插入的库构件
await ev(`(function(){
  PF.ST.models.slice().forEach(function(m){ if (m.lib) PF.deleteModel(m, true); });
  PF.ST.sel = null; PF.showProps(); PF.rebuild();
  return PF.ST.models.filter(function(m){ return !!m.lib; }).length;
})()`);

await s('Page.captureScreenshot', { format: 'png' }).then(m => {
  if (m.result?.data) fs.writeFileSync('.shot_model_lib_check.png', Buffer.from(m.result.data, 'base64'));
});

console.log('ERRORS ' + JSON.stringify(errs));
console.log(fail === 0 ? 'ALL PASS' : fail + ' FAILED');
process.exit(fail === 0 ? 0 : 1);
