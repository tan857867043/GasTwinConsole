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
await new Promise(r => setTimeout(r, 11000));
// 把相机拉近到储罐/管线近景，复现用户截图视角
console.log('CAM ' + JSON.stringify(await ev(`(function(){
  var vessel = null;
  PF.ST.devices.forEach(function(d){ if(/vessel/i.test(d.kind||'')) vessel=d; });
  var tx = vessel? vessel.x : 0, tz = vessel? vessel.z : 0;
  PF.cam.target.set(tx, 1.2, tz); PF.cam.radius = 11; PF.cam.theta = 0.85; PF.cam.phi = 1.12;
  PF.applyCam();
  return {vessel:!!vessel, target:[tx,tz], bloom:window.__pfPostDbg().bloom};
})()`)));
await new Promise(r => setTimeout(r, 1500));
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 150000);
fs.writeFileSync('E:/PY/管道建模工具/.shot_bloom_off.png', Buffer.from(shot.result.data, 'base64'));
console.log('ERRS ' + JSON.stringify(errs.slice(0, 5)));
console.log('SHOT ok');
ws.close(); process.exit(0);
