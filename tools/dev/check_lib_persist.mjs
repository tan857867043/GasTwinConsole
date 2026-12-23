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

let fail = 0;
const ok = (n, c, x) => { if (!c) fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (x === undefined ? '' : '  ' + JSON.stringify(x))); };

// 清场 + 插入三件，改朝向与材质色
const before = await ev(`(function(){
  PF.ST.models.slice().forEach(function(m){ if (m.lib) PF.deleteModel(m, true); });
  var a = __pfFbx.libAdd('monitor', { quiet:true, x:2, z:0 });
  var b = __pfFbx.libAdd('cycad',   { quiet:true, x:5, z:2 });
  var c = __pfFbx.libAdd('firebox', { quiet:true, x:-2, z:3 });
  b.rotY = 30; b.scale = 1.4;
  __pfFbx.applyFlags(b);
  // 改一个材质颜色，验证 matTune 也能存回来
  var it = __pfFbx.list(c)[1];
  c.matTune = {}; c.matTune[it.key] = { c: '#1F8A4C' };
  __pfFbx.apply(c);
  PF.ST.sel = null; PF.showProps(); PF.rebuild();
  PF.projSaveCurrent();
  return { a:a.id, b:b.id, c:c.id, color:'#' + __pfFbx.list(c)[1].m.color.getHexString(),
           pos: { a:[+a.group.position.x.toFixed(2), +a.group.position.z.toFixed(2)],
                  b:[+b.group.position.x.toFixed(2), +b.group.position.z.toFixed(2)],
                  c:[+c.group.position.x.toFixed(2), +c.group.position.z.toFixed(2)] } };
})()`);

// 重新加载页面，看是否从存档恢复
await s('Page.navigate', { url: url + '&r=1' });
await new Promise(r => setTimeout(r, 7000));
const after = await ev(`(function(){
  var out = {};
  PF.ST.models.forEach(function(m){
    if (!m.lib) return;
    var b = new THREE.Box3().setFromObject(m.group);
    out[m.id] = { lib:m.lib, name:m.name, rotY:+m.rotY, scale:+m.scale,
                  x:+m.group.position.x.toFixed(2), z:+m.group.position.z.toFixed(2),
                  minY:+b.min.y.toFixed(3), tris:m.tris, mats:__pfFbx.list(m).length,
                  color:'#' + __pfFbx.list(m)[1].m.color.getHexString() };
  });
  return { count:Object.keys(out).length, all:out, inScene: PF.ST.models.filter(function(m){return m.lib;}).every(function(m){return !!m.group.parent;}) };
})()`);

const A = after && after.all ? after.all[before.a] : null;
const B = after && after.all ? after.all[before.b] : null;
const C = after && after.all ? after.all[before.c] : null;
ok('PERSIST 刷新后三件模型库构件全部恢复', after && after.count === 3 && A && B && C, after && { count: after.count, keys: Object.keys(after.all || {}) });
ok('PERSIST 类型与名称正确', A && A.lib === 'monitor' && B && B.lib === 'cycad' && C && C.lib === 'firebox', after && Object.values(after.all || {}).map(v => v.lib));
ok('PERSIST 位置保留', A && Math.abs(A.x - before.pos.a[0]) < 0.01 && Math.abs(A.z - before.pos.a[1]) < 0.01 &&
   B && Math.abs(B.x - before.pos.b[0]) < 0.01 && Math.abs(B.z - before.pos.b[1]) < 0.01 &&
   C && Math.abs(C.x - before.pos.c[0]) < 0.01 && Math.abs(C.z - before.pos.c[1]) < 0.01,
   { was: before.pos, now: { a: A && [A.x, A.z], b: B && [B.x, B.z], c: C && [C.x, C.z] } });
ok('PERSIST 旋转/缩放保留', B && B.rotY === 30 && B.scale === 1.4, B && { rotY: B.rotY, scale: B.scale });
ok('PERSIST 落地（底面 y≈0）', A && Math.abs(A.minY) < 0.02 && B && Math.abs(B.minY) < 0.02, { A: A && A.minY, B: B && B.minY });
ok('PERSIST 材质微调保留', C && C.color === before.color && C.color !== '#ffffff', { now: C && C.color, was: before.color });
ok('PERSIST 已挂回场景且材质完整', after && after.inScene && A && A.mats >= 4, after && { inScene: after.inScene, mats: A && A.mats });

// 收尾
await ev(`(function(){ PF.ST.models.slice().forEach(function(m){ if (m.lib) PF.deleteModel(m, true); }); PF.ST.sel=null; PF.showProps(); PF.rebuild(); PF.projSaveCurrent(); return true; })()`);

console.log('ERRORS ' + JSON.stringify(errs));
console.log(fail === 0 ? 'ALL PASS' : fail + ' FAILED');
process.exit(fail === 0 ? 0 : 1);
