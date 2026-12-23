import fs from 'fs';
const PORT = 9370, SRV = 8936;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?cb=' + Date.now();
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
await new Promise(r => setTimeout(r, 7000));

await ev(`(function(){
  PF.cam.target.set(0, 0.55, 0);
  PF.cam.radius = 5.5; PF.cam.theta = 0.72; PF.cam.phi = 1.16;
  PF.applyCam();
  return true;
})()`);
await new Promise(r => setTimeout(r, 400));

console.log('post.enabled=' + await ev(`(function(){try{return PF.post?PF.post.enabled:'nopost':'(pf.post undefined)'}catch(e){return 'err:'+e.message}})()`));
console.log('state=' + JSON.stringify(await ev(`(function(){return {postEnabled: (typeof post!=='undefined')?post.enabled:null, aoEnabled: ao.enabled, aoOk: ao.ok, strength: ao.strength}})()`)));

const shots = [
  ['off', `__pfSetAO(false); __pfFbx.forceRender();`],
  ['on0', `__pfSetAO(true); __pfSetAOStrength(0); __pfFbx.forceRender();`],
  ['on7', `__pfSetAO(true); __pfSetAOStrength(0.7); __pfFbx.forceRender();`]
];
for (const [name, js] of shots) {
  await ev(`(function(){${js} return __pfAODbg();})()`);
  await new Promise(r => setTimeout(r, 350));
  const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(`E:/PY/管道建模工具/.shot_ao3_${name}.png`, Buffer.from(shot.result.data, 'base64'));
  console.log(name + ' -> ' + JSON.stringify(await ev(`__pfAODbg()`)));
}
console.log('ERRS ' + JSON.stringify(errs.slice(0, 5)));
ws.close(); process.exit(0);
