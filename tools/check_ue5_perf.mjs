import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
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
await new Promise(r => setTimeout(r, 10000));
// 采样 90 帧间隔（含后处理），统计中位数与 p95
const perf = await ev(`new Promise(resolve=>{
  var t=[],last=0,n=0;
  function tick(now){ if(last){t.push(now-last);} last=now; if(++n<90){requestAnimationFrame(tick);} else {
    t.sort(function(a,b){return a-b;});
    var r=PF.renderer;
    resolve({median:+t[45].toFixed(2),p95:+t[85].toFixed(2),min:+t[0].toFixed(2),max:+t[t.length-1].toFixed(2),
      programs:r.info.programs.length,geometries:r.info.memory.geometries,textures:r.info.memory.textures,
      pixelRatio:r.getPixelRatio(),shadow:r.shadowMap.enabled,post:window.__pfPostDbg()});
  }} requestAnimationFrame(tick);
})`);
console.log('PERF ' + JSON.stringify(perf));
console.log('ERRS ' + JSON.stringify(errs.slice(0, 5)));
ws.close(); process.exit(0);
