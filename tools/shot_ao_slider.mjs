import fs from 'fs';
const PORT = 9370, SRV = 8936;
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

// 选中第一段管，打开右侧「视图」页
console.log(JSON.stringify(await ev(`(function(){
  var row = document.querySelector('#outline .row, #outline [data-id], .out-row') || document.querySelector('[data-id]');
  var seg = PF.ST.segs && PF.ST.segs[0];
  if (seg) PF.setSel({ t: 'seg', id: seg.id });
  var b = document.querySelector('#piTabs button[data-pi="piView"]');
  if (b) b.click();
  return { sel: !!seg, tabClicked: !!b };
})()`)));
await new Promise(r => setTimeout(r, 600));
console.log(JSON.stringify(await ev(`(function(){
  var r = document.getElementById('aoRange');
  if (!r) return { ERR: 'no slider' };
  var b = r.getBoundingClientRect();
  r.scrollIntoView({ block: 'center' });
  var b2 = r.getBoundingClientRect();
  return { rect: {x:b2.x|0,y:b2.y|0,w:b2.width|0,h:b2.height|0}, value: r.value, visible: b2.width>0 };
})()`)));
await new Promise(r => setTimeout(r, 400));
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
fs.writeFileSync('E:/PY/管道建模工具/.shot_ao_ui2.png', Buffer.from(shot.result.data, 'base64'));
console.log('ERRS ' + JSON.stringify(errs.slice(0, 4)));
ws.close(); process.exit(0);
