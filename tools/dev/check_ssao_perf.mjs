import fs from 'fs';
const PORT = 9370, SRV = 8936;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?viewer=1&station=dk&cb=' + Date.now();
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
const s = (m, q = {}, ms = 180000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.exceptionDetails ? { ERR: m.result.exceptionDetails.exception?.description } : m.result?.result?.value; };
await s('Page.enable'); await s('Runtime.enable');
await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 9000));

console.log('VIEWER ' + JSON.stringify(await ev(`({ao: __pfAODbg(), post: __pfPostDbg().enabled, bg: PF.world.parent.background ? PF.world.parent.background.getHexString() : null})`)));

const sample = `new Promise(function(resolve){
  var t=[],last=0,n=0;
  function tick(now){ if(last) t.push(now-last); last=now;
    if(++n<70) requestAnimationFrame(tick);
    else { t.sort(function(a,b){return a-b;});
      resolve({median:+t[35].toFixed(2), p95:+t[66].toFixed(2)}); } }
  requestAnimationFrame(tick);
})`;
console.log('AO_ON ' + JSON.stringify(await ev(sample)));
await ev(`(function(){ __pfSetAO(false); return true; })()`);
await new Promise(r => setTimeout(r, 800));
console.log('AO_OFF ' + JSON.stringify(await ev(sample)));
await ev(`(function(){ __pfSetAO(true); __pfFbx.forceRender(); return true; })()`);
await new Promise(r => setTimeout(r, 400));
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
fs.writeFileSync('E:/PY/管道建模工具/.shot_ssao_viewer.png', Buffer.from(shot.result.data, 'base64'));
console.log('ERRS ' + JSON.stringify(errs.slice(0, 5)));
console.log('DONE');
ws.close(); process.exit(0);
