import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?cb=' + Date.now();
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } };
const s = (m, q = {}, ms = 150000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description; };
await s('Page.enable'); await s('Runtime.enable');
await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 6000));
console.log('LAYOUT ' + JSON.stringify(await ev(`(function(){
  __pfFbx.addTest();
  var w=document.getElementById('propsWrap');
  var sel=document.getElementById('mtSel');
  var r=sel.getBoundingClientRect();
  return { wrapH:Math.round(w.getBoundingClientRect().height), scrollH:w.scrollHeight, clientH:w.clientHeight,
           mtSelTop:Math.round(r.top), mtSelVisible:r.top>0&&r.top<window.innerHeight };
})()`)));
// 滚到材质区
await ev(`(function(){var w=document.getElementById('propsWrap'); var s=document.getElementById('mtSel'); w.scrollTop = s.offsetTop - 120; return w.scrollTop;})()`);
await new Promise(r => setTimeout(r, 500));
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
fs.writeFileSync('E:/PY/管道建模工具/.shot_fbx_panel.png', Buffer.from(shot.result.data, 'base64'));
console.log('SHOT ok');
ws.close(); process.exit(0);
