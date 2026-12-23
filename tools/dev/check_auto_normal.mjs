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

// 一次性把辅助函数装到 window，后续用例复用，避免每个 case 重复拼字符串
await ev(`window.__T = (function(){
  function M(){ var md=__pfFbx.models().find(m=>m.name==='测试场地'); return md ? __pfFbx.list(md)[0].m : null; }
  function MD(){ return __pfFbx.models().find(m=>m.name==='测试场地'); }
  function key(){ var md=MD(); return md ? __pfFbx.list(md)[0].key : null; }
  function mkTex(kind){
    var cv=document.createElement('canvas'); cv.width=cv.height=64;
    var c=cv.getContext('2d');
    if(kind==='flat'){ c.fillStyle='#808080'; c.fillRect(0,0,64,64); }
    else if(kind==='grid'){
      for(var y=0;y<8;y++) for(var x=0;x<8;x++){
        c.fillStyle=((x+y)%2)?'#f0f0f0':'#202020'; c.fillRect(x*8,y*8,8,8);
      }
    } else {
      for(var x2=0;x2<64;x2++){ var v=Math.round(x2/63*255); c.fillStyle='rgb('+v+','+v+','+v+')'; c.fillRect(x2,0,1,64); }
    }
    var t=new THREE.CanvasTexture(cv); t.wrapS=t.wrapT=THREE.RepeatWrapping; return t;
  }
  function setTex(kind){
    var m=M(); m.map=mkTex(kind); m.needsUpdate=true; PF.showProps();
  }
  // 依据按钮文案判断当前开关状态，保证幂等
  function autoIsOn(){ var b=document.getElementById('mtAutoN'); return !!b && b.textContent.indexOf('关闭')>=0; }
  function auto(on){ var b=document.getElementById('mtAutoN'); if(!b) return 'no-btn';
    if(autoIsOn()!==!!on) b.click();
    return autoIsOn(); }
  function statN(nt){
    if(!nt||!nt.image||!nt.image.getContext) return null;
    var cv=nt.image, ctx=cv.getContext('2d');
    var d=ctx.getImageData(0,0,cv.width,cv.height).data;
    var sr=0,sg=0,sb=0,dev=0,n=cv.width*cv.height,maxDev=0;
    for(var i=0,p=0;i<n;i++,p+=4){
      sr+=d[p]; sg+=d[p+1]; sb+=d[p+2];
      var e=Math.abs(d[p]-128)+Math.abs(d[p+1]-128)+Math.abs(d[p+2]-255);
      if(e>12) dev++;
      if(e>maxDev) maxDev=e;
    }
    return { w:cv.width, h:cv.height, r:+(sr/n).toFixed(1), g:+(sg/n).toFixed(1), b:+(sb/n).toFixed(1),
             devPct:+(dev/n*100).toFixed(1), maxDev:maxDev };
  }
  return { M:M, MD:MD, key:key, mkTex:mkTex, setTex:setTex, auto:auto, autoIsOn:autoIsOn, statN:statN };
})(); true`);

console.log('SETUP ' + JSON.stringify(await ev(`(function(){
  __pfFbx.addTest();
  __T.setTex('flat');
  return { hasBtn: !!document.getElementById('mtAutoN'),
           btnText: document.getElementById('mtAutoN').textContent,
           disabled: document.getElementById('mtAutoN').disabled };
})()`)));

// 1) 纯色贴图 -> 应几乎全是基准法线 (128,128,255)，说明没有假凹凸
console.log('FLAT ' + JSON.stringify(await ev(`(function(){
  __T.auto(true);
  return { isCanvas: !!(__T.M().normalMap && __T.M().normalMap.isCanvasTexture), stat: __T.statN(__T.M().normalMap) };
})()`)));

// 2) 棋盘格 -> 边缘应有强烈法线起伏
console.log('GRID ' + JSON.stringify(await ev(`(function(){
  __T.auto(false); __T.setTex('grid'); __T.auto(true);
  return { stat: __T.statN(__T.M().normalMap), an: __T.MD().matTune[__T.key()].an };
})()`)));

// 3) 水平渐变 -> 法线沿 X 倾斜，R 通道偏离 128
console.log('RAMP ' + JSON.stringify(await ev(`(function(){
  __T.auto(false); __T.setTex('ramp'); __T.auto(true);
  var nt=__T.M().normalMap;
  var d=nt.image.getContext('2d').getImageData(32,32,1,1).data;
  return { midPixel:[d[0],d[1],d[2]], stat: __T.statN(nt) };
})()`)));

// 4) 关闭 -> 恢复原法线（原本没有 -> null），按钮文案回到「生成」
console.log('OFF ' + JSON.stringify(await ev(`(function(){
  __T.auto(false);
  var m=__T.M();
  return { normalMapNull: m.normalMap === null, anOwnNull: !m.userData.__anOwn,
           btnText: document.getElementById('mtAutoN').textContent,
           tuneHasAn: !!(__T.MD().matTune[__T.key()]||{}).an };
})()`)));

// 5) 换源贴图后重新开启 -> 应按新贴图重算（源签名变化）
console.log('REBUILD ' + JSON.stringify(await ev(`(function(){
  __T.setTex('grid'); __T.auto(true);
  var sig1 = __T.M().userData.__anSig;
  var st1 = __T.statN(__T.M().normalMap);
  __T.setTex('ramp'); __T.auto(false); __T.auto(true);
  var sig2 = __T.M().userData.__anSig;
  var st2 = __T.statN(__T.M().normalMap);
  return { sigChanged: sig1 !== sig2, gridDev: st1.devPct, rampDev: st2.devPct };
})()`)));

// 6) 平铺同步：自动法线要跟漫反射同样的 repeat / rotation
console.log('ALIGN ' + JSON.stringify(await ev(`(function(){
  var m=__T.M();
  m.map.repeat.set(3, 2); m.map.rotation = 0.5; m.map.center.set(0.5,0.5);
  __T.auto(false); __T.auto(true);
  var nt=__T.M().normalMap;
  return { mapRepeat:[+m.map.repeat.x, +m.map.repeat.y], nRepeat:[+nt.repeat.x, +nt.repeat.y],
           rotSame: Math.abs(nt.rotation - m.map.rotation) < 1e-6,
           centerSame: Math.abs(nt.center.x-0.5)<1e-6 && Math.abs(nt.center.y-0.5)<1e-6 };
})()`)));

// 7) 没有漫反射贴图时按钮应禁用
console.log('NOMAP ' + JSON.stringify(await ev(`(function(){
  __T.auto(false);
  var m=__T.M(); m.userData.map0 = m.map; m.map = null; m.needsUpdate = true;
  PF.showProps();
  var b=document.getElementById('mtAutoN');
  return { disabled: b.disabled, text: b.textContent };
})()`)));

console.log('ERRS ' + JSON.stringify(errs.slice(0, 6)));
ws.close(); process.exit(0);
