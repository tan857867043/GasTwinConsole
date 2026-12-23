import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } };
const s = (m, q = {}, ms = 150000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description; };
await s('Page.enable'); await s('Runtime.enable');
await s('Page.navigate', { url: `http://127.0.0.1:${SRV}/index.html?cb=` + Date.now() });
await new Promise(r => setTimeout(r, 7000));

const variants = {
  current: '',
  raw: `#mapCanvas{filter:none!important}.map-tint{display:none!important}body::before{display:none!important}body::after{display:none!important}`,
  natural: `#mapCanvas{filter:saturate(1.12) contrast(1.06) brightness(1.04)!important}.map-tint{display:none!important}body::before{background:radial-gradient(130% 100% at 50% 45%,rgba(0,0,0,0) 62%,rgba(0,4,9,.22) 100%)!important}body::after{opacity:.025!important}`,
  soft: `#mapCanvas{filter:saturate(1.05) contrast(1.04) brightness(1.06)!important}.map-tint{background:radial-gradient(140% 100% at 50% 40%,rgba(4,9,14,0) 62%,rgba(3,6,9,.18) 100%)!important}body::before{background:radial-gradient(130% 100% at 50% 45%,rgba(0,0,0,0) 60%,rgba(0,4,9,.26) 100%)!important}body::after{opacity:.03!important}`,
};
for (const [name, css] of Object.entries(variants)) {
  await ev(`(function(){var s=document.getElementById('probeStyle')||document.createElement('style');s.id='probeStyle';s.textContent=${JSON.stringify(css)};document.head.appendChild(s);})()`);
  await new Promise(r => setTimeout(r, 500));
  const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(`E:/PY/管道建模工具/.color_${name}.png`, Buffer.from(shot.result.data, 'base64'));
  console.log('SHOT ' + name);
}
ws.close(); process.exit(0);
