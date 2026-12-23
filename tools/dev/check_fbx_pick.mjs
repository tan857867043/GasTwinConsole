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
const s = (m, q = {}, ms = 60000) => new Promise((res, rej) => {
  const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms);
  p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q }));
});
const ev = async e => {
  const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  if (m.result?.exceptionDetails) return { ERR: m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text };
  return m.result?.result?.value;
};
await s('Page.enable'); await s('Runtime.enable');
await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 6000));

// 1) 造模型并取两个网格的屏幕坐标
const info = await ev(`(function(){
  var id = __pfFbx.addTest();
  // 相机是随项目存档的，别的测试可能改过，这里固定一个能同时看到两个盒子的视角
  PF.cam.target.set(0, 3, 0);
  PF.cam.radius = 34; PF.cam.theta = 0.6; PF.cam.phi = 1.2;
  PF.applyCam();
  __pfFbx.forceRender();
  return { id: id, m0: __pfFbx.screenOf(id,0), m1: __pfFbx.screenOf(id,1),
           rect: (function(){var r=document.querySelector('canvas').getBoundingClientRect();return {l:Math.round(r.left),t:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)};})() };
})()`);
console.log('INFO ' + JSON.stringify(info));

// 2) 直接用射线验证材质定位（不经过 UI）
console.log('PICK ' + JSON.stringify(await ev(`(function(){
  var g0 = __pfFbx.pickAt(${info.m0.x}, ${info.m0.y});
  var g1 = __pfFbx.pickAt(${info.m1.x}, ${info.m1.y});
  return { left: g0 ? { idx: g0.idx, name: __pfFbx.list(g0.md)[g0.idx].name } : null,
           right: g1 ? { idx: g1.idx, name: __pfFbx.list(g1.md)[g1.idx].name } : null };
})()`)));

// 3) 开启吸管，检查按钮文案与状态
console.log('ON ' + JSON.stringify(await ev(`(function(){
  document.getElementById('mtPick').click();
  var st = __pfFbx.state();
  return { matPick: st.matPick, cursor: st.cursor, btnText: document.getElementById('mtPick').textContent };
})()`)));

// 4) 真实鼠标点击右侧部件 → 应切到材质 1
await s('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.m1.x, y: info.m1.y, button: 'left', clickCount: 1 });
await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.m1.x, y: info.m1.y, button: 'left', clickCount: 1 });
await new Promise(r => setTimeout(r, 300));
console.log('CLICK ' + JSON.stringify(await ev(`(function(){
  var st = __pfFbx.state();
  var sel = document.getElementById('mtSel');
  return { matPick: st.matPick, matSel: st.matSel, selValue: sel ? sel.value : null,
           flashing: st.flashing, cursor: st.cursor,
           hint: document.getElementById('hint').textContent };
})()`)));

// 5) 再开吸管，用 Esc 取消
console.log('ESC ' + JSON.stringify(await ev(`(function(){
  document.getElementById('mtPick').click();
  var a = __pfFbx.state().matPick;
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  var b = __pfFbx.state();
  return { before: a, after: b.matPick, cursor: b.cursor, btnText: document.getElementById('mtPick') ? document.getElementById('mtPick').textContent : null };
})()`)));

// 6) 高亮截图（点击后 950ms 内）
await ev(`(function(){
  var md = __pfFbx.models().find(function(m){ return m.name === '测试场地'; });
  __pfFbx.selectMat(md, 0);
  __pfFbx.flash(md, __pfFbx.list(md)[0], 30000);
  return true;
})()`);
await new Promise(r => setTimeout(r, 250));
await ev(`__pfFbx.forceRender()`);
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 150000);
fs.writeFileSync('E:/PY/管道建模工具/.shot_fbx_pick.png', Buffer.from(shot.result.data, 'base64'));
console.log('ERRS ' + JSON.stringify(errs.slice(0, 6)));
console.log('SHOT ok');
ws.close(); process.exit(0);
