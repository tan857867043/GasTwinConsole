import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?cb=' + Date.now();
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
const s = (m, q = {}, ms = 90000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.exceptionDetails ? { ERR: m.result.exceptionDetails.exception?.description } : m.result?.result?.value; };
await s('Page.enable'); await s('Runtime.enable');
await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 7000));

console.log('WEBGL ' + JSON.stringify(await ev(`({webgl2: PF.renderer.capabilities.isWebGL2, depthTex: !!PF.renderer.extensions.get('WEBGL_depth_texture'), dpr: PF.renderer.getPixelRatio()})`)));
console.log('AO ' + JSON.stringify(await ev(`window.__pfAODbg ? window.__pfAODbg() : 'no hook'`)));

// 开 AO 渲染
await ev(`(function(){ __pfSetAO(true); __pfFbx.forceRender(); return true; })()`);
await new Promise(r => setTimeout(r, 500));
let shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 180000);
fs.writeFileSync('E:/PY/管道建模工具/.shot_ssao_on.png', Buffer.from(shot.result.data, 'base64'));
console.log('SHOT on');

// 关 AO 渲染（对照）
await ev(`(function(){ __pfSetAO(false); __pfFbx.forceRender(); return true; })()`);
await new Promise(r => setTimeout(r, 500));
shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 180000);
fs.writeFileSync('E:/PY/管道建模工具/.shot_ssao_off.png', Buffer.from(shot.result.data, 'base64'));
console.log('SHOT off');

console.log('ERRS ' + JSON.stringify(errs.slice(0, 6)));
ws.close(); process.exit(0);
