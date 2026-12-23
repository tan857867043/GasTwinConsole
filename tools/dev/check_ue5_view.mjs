import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
const sid = process.env.STATION || 'dk';
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + `?viewer=1&station=${sid}`;
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
const s = (m, q = {}, ms = 60000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description; };
await s('Page.enable'); await s('Runtime.enable');
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 12000));
console.log('UE5 ' + JSON.stringify(await ev(`(function(){
  var scene = PF.world.parent;
  var lights = {dir:0, hemi:0, physical:0, clearcoat:0, envMap:!!scene.environment};
  scene.traverse(function(o){
    if(o.isDirectionalLight) lights.dir++;
    if(o.isHemisphereLight) lights.hemi++;
    if(o.isMesh && o.material){
      var ms = Array.isArray(o.material)?o.material:[o.material];
      ms.forEach(function(m){ if(m.isMeshPhysicalMaterial){lights.physical++; if(m.clearcoat>0) lights.clearcoat++;} });
    }
  });
  var dbg = window.__pfPostDbg();
  var ground=null; PF.world.parent.traverse(function(o){ if(o.isMesh && o.geometry && o.geometry.type==='PlaneGeometry') ground=o; });
  return {post:dbg, lights:lights, pipes:PF.ST.pipes.length,
          terrainDataLoaded:!!window.PF_TERRAIN,
          groundSegs:ground?ground.geometry.parameters.widthSegments:null,
          groundHasMap:!!(ground&&ground.material&&ground.material.map)};
})()`)));
console.log('ERRS ' + JSON.stringify(errs.slice(0, 5)));
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 150000);
fs.writeFileSync('E:/PY/管道建模工具/.shot_ue5.png', Buffer.from(shot.result.data, 'base64'));
console.log('SHOT ok');
ws.close(); process.exit(0);
