import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8931;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?viewer=1&station=dk';
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
const s = (m, q = {}, ms = 60000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description; };
await s('Page.enable'); await s('Runtime.enable');
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 11000));
console.log('STATE ' + JSON.stringify(await ev(`(function(){
  let g=null; PF.world.parent.traverse(o=>{ if(o.isMesh && o.geometry && o.geometry.type==='PlaneGeometry' && o.rotation.x<-1) g=o; });
  return { terrain: !!(window.PF_TERRAIN&&window.PF_TERRAIN.dk),
           plane: g ? {segs:g.geometry.parameters.widthSegments, span:g.geometry.parameters.width,
                       hasMap:!!g.material.map, minZ:Math.min(...Array.from(g.geometry.attributes.position.array).filter((_,i)=>i%3===2)).toFixed(2),
                       maxZ:Math.max(...Array.from(g.geometry.attributes.position.array).filter((_,i)=>i%3===2)).toFixed(2)} : null,
           gridVisible: !!PF.grid.visible, pipes: PF.ST.pipes.length };
})()`)));
console.log('ERRS ' + JSON.stringify(errs.slice(0, 5)));
await ev(`PF.renderer.shadowMap.enabled=false;PF.renderer.setPixelRatio(1);`);
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 150000);
fs.writeFileSync('E:/PY/管道建模工具/.shot_terrain.png', Buffer.from(shot.result.data, 'base64'));
console.log('SHOT ok');
ws.close(); process.exit(0);
