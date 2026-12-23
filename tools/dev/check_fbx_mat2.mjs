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
  function setR(id,v){var e=document.getElementById(id); if(!e) return false; e.value=v; e.dispatchEvent(new Event('input',{bubbles:true})); return true;}
  function setC(id,v){var e=document.getElementById(id); if(!e) return false; e.checked=v; e.dispatchEvent(new Event('change',{bubbles:true})); return true;}
  function setS(id,v){var e=document.getElementById(id); if(!e) return false; e.value=v; e.dispatchEvent(new Event('change',{bubbles:true})); return true;}
  function M(){ var md=__pfFbx.models().find(m=>m.name==='测试场地'); return md ? __pfFbx.list(md)[0].m : null; }
  function MD(){ return __pfFbx.models().find(m=>m.name==='测试场地'); }
`;

// 1) 造模型，确认新控件都在
console.log('ADD ' + JSON.stringify(await ev(`(function(){
  ${HELPERS}
  var mid = __pfFbx.addTest();
  document.querySelectorAll('details.mtg').forEach(function(d){ d.open = true; });
  var need = ['mtCC','mtCCR','mtSI','mtEnv','mtNs','mtBs','mtRu','mtRv','mtRot','mtSide','mtFlat','mtWire','mtEc','mtReset','mtLock','mtMap'];
  var miss = need.filter(function(k){ return !document.getElementById(k); });
  return { id: mid, missing: miss, groups: document.querySelectorAll('details.mtg').length };
})()`)));

// 2) 清漆滑杆应自动把 Phong 升级成 Physical
console.log('PHYS ' + JSON.stringify(await ev(`(function(){
  ${HELPERS}
  var before = M().type;
  setR('mtCC','0.7');
  var m = M();
  return { before: before, after: m.type, isPhys: !!m.isMeshPhysicalMaterial,
           clearcoat: +(m.clearcoat||0).toFixed(2), colorKept: '#'+m.color.getHexString(),
           label: document.getElementById('mtCCV').textContent };
})()`)));

// 3) 质感参数
console.log('LOOK ' + JSON.stringify(await ev(`(function(){
  ${HELPERS}
  setR('mtCCR','0.35'); setR('mtSI','0.4'); setR('mtEnv','1.8'); setR('mtNs','2.1'); setR('mtBs','0.03');
  var m = M();
  return { ccr:+m.clearcoatRoughness.toFixed(2), si:+m.specularIntensity.toFixed(2),
           env:+m.envMapIntensity.toFixed(2), ns:+m.normalScale.x.toFixed(2), bs:+m.bumpScale.toFixed(3) };
})()`)));

// 4) 贴图平铺 / 旋转（先挂一张贴图）
console.log('TEX ' + JSON.stringify(await ev(`(function(){
  ${HELPERS}
  var m = M();
  var cv = document.createElement('canvas'); cv.width = cv.height = 8;
  var tx = new THREE.CanvasTexture(cv);
  tx.wrapS = tx.wrapT = THREE.RepeatWrapping;
  m.map = tx; m.needsUpdate = true;
  __pfFbx.showProps ? __pfFbx.showProps() : PF.showProps();
  setR('mtRu','2.5'); setR('mtRv','1.5'); setR('mtRot','45');
  var t2 = M().map;
  return { ru:+t2.repeat.x.toFixed(2), rv:+t2.repeat.y.toFixed(2),
           rotDeg:+(t2.rotation*180/Math.PI).toFixed(0),
           center: [+t2.center.x.toFixed(1), +t2.center.y.toFixed(1)] };
})()`)));

// 5) 平铺联动锁
console.log('LOCK ' + JSON.stringify(await ev(`(function(){
  ${HELPERS}
  document.getElementById('mtLock').click();
  setR('mtRu','3.2');
  var t2 = M().map;
  return { lockText: document.getElementById('mtLock').textContent,
           ru:+t2.repeat.x.toFixed(2), rv:+t2.repeat.y.toFixed(2),
           vSlider: document.getElementById('mtRv').value };
})()`)));

// 6) 渲染项
console.log('REND ' + JSON.stringify(await ev(`(function(){
  ${HELPERS}
  setS('mtSide','2'); setC('mtFlat',true); setC('mtWire',true);
  var m = M();
  return { side: m.side, flat: !!m.flatShading, wire: !!m.wireframe };
})()`)));

// 7) 存档字段
console.log('SNAP ' + JSON.stringify(await ev(`(function(){
  ${HELPERS}
  var snap = __pfFbx.snapshot(MD());
  var k = snap.mats ? Object.keys(snap.mats)[0] : null;
  var v = k ? snap.mats[k] : null;
  return { hasMats: !!snap.mats, keys: snap.mats?Object.keys(snap.mats):[],
           fields: v ? Object.keys(v).filter(function(x){return x!=='__o';}) : [],
           hasOrig: !!(v && v.__o) };
})()`)));

// 8) 材质级面朝向要压过模型级「双面」
console.log('SIDEPRI ' + JSON.stringify(await ev(`(function(){
  ${HELPERS}
  var md = MD();
  md.doubleSide = true;
  __pfFbx.applyFlags ? __pfFbx.applyFlags(md) : PF.applyFlags(md);
  var afterModel = M().side;
  setS('mtSide','0');
  __pfFbx.applyFlags ? __pfFbx.applyFlags(md) : PF.applyFlags(md);
  return { modelDoubleSide: md.doubleSide, sideWhenModelDouble: afterModel,
           sideAfterMaterialFront: M().side };
})()`)));

// 9) 存档往返：序列化再读回，参数与出厂快照都要在
console.log('ROUNDTRIP ' + JSON.stringify(await ev(`(function(){
  ${HELPERS}
  var md = MD();
  var raw = __pfFbx.snapshot(md);
  var mats = JSON.parse(JSON.stringify(raw.mats));
  // 清掉内存里的调整，模拟重新打开项目
  md.matTune = null;
  var m = M();
  m.clearcoat = 0; m.side = 0; m.wireframe = false;
  md.matTune = mats;
  __pfFbx.apply(md);
  var m2 = M();
  return { cc:+(m2.clearcoat||0).toFixed(2), side:m2.side, wire:!!m2.wireframe,
           env:+(m2.envMapIntensity||0).toFixed(2), hasOrig: !!(mats[Object.keys(mats)[0]].__o) };
})()`)));

// 10) 重置
console.log('RESET ' + JSON.stringify(await ev(`(function(){
  ${HELPERS}
  PF.showProps();
  var before = { c:'#'+M().color.getHexString(), cc:+M().clearcoat.toFixed(2), side:M().side, wire:!!M().wireframe };
  document.getElementById('mtReset').click();
  var m = M();
  return { before: before, after: { c:'#'+m.color.getHexString(), cc:+(m.clearcoat||0).toFixed(2),
           side: m.side, wire: !!m.wireframe, ru: m.map?+m.map.repeat.x.toFixed(2):null },
           tuneGone: !(MD().matTune && Object.keys(MD().matTune).length) };
})()`)));

console.log('ERRS ' + JSON.stringify(errs.slice(0, 6)));

// 截图：面板展开状态
await ev(`(function(){ document.querySelectorAll('details.mtg').forEach(function(d){ d.open = true; }); return true; })()`);
await new Promise(r => setTimeout(r, 400));
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 150000);
fs.writeFileSync('E:/PY/管道建模工具/.shot_fbx_mat2.png', Buffer.from(shot.result.data, 'base64'));
console.log('SHOT ok');
ws.close(); process.exit(0);
