import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
const url = `http://127.0.0.1:${SRV}/index.html`;
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } };
const s = (m, q = {}, ms = 150000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description; };
await s('Page.enable'); await s('Runtime.enable');
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 5000));
// 注入倾斜：只倾斜地图画布，UI 不动。放大画布以覆盖倾斜后露出的区域
await ev(`(function(){
  var c=document.getElementById('mapCanvas');
  var v=document.getElementById('mapView');
  v.style.perspective='1200px';
  v.style.perspectiveOrigin='50% 42%';
  c.style.transformOrigin='50% 42%';
  c.style.transform='rotateX(28deg) scale(1.5)';
  c.style.transition='transform .6s ease';
  return c.style.transform;
})()`);
await new Promise(r => setTimeout(r, 1200));
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
fs.writeFileSync('E:/PY/管道建模工具/.probe_tilt.png', Buffer.from(shot.result.data, 'base64'));
console.log('TILT SHOT ok');
ws.close(); process.exit(0);
