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

console.log('UI ' + JSON.stringify(await ev(`(function(){
  var cb = document.getElementById('chkAO');
  return { exists: !!cb, checked: cb ? cb.checked : null,
           label: cb ? cb.closest('.kv').querySelector('label').textContent : null,
           ao: __pfAODbg() };
})()`)));

console.log('TOGGLE ' + JSON.stringify(await ev(`(function(){
  var cb = document.getElementById('chkAO');
  cb.checked = false; cb.dispatchEvent(new Event('change',{bubbles:true}));
  var off = __pfAODbg().enabled;
  var rowHidden = document.getElementById('aoRangeRow').style.display === 'none';
  cb.checked = true; cb.dispatchEvent(new Event('change',{bubbles:true}));
  var on = __pfAODbg().enabled;
  var rowBack = document.getElementById('aoRangeRow').style.display !== 'none';
  return { afterOff: off, afterOn: on, rowHiddenWhenOff: rowHidden, rowBackWhenOn: rowBack };
})()`)));

console.log('SLIDER ' + JSON.stringify(await ev(`(function(){
  var r = document.getElementById('aoRange');
  if (!r) return { ERR: 'no slider' };
  var init = { value: r.value, label: document.getElementById('aoRangeV').textContent, strength: __pfAODbg().strength };
  r.value = '1.2'; r.dispatchEvent(new Event('input', { bubbles: true }));
  var hi = { label: document.getElementById('aoRangeV').textContent, strength: __pfAODbg().strength, comp: __pfAODbg().compStrength };
  r.value = '0'; r.dispatchEvent(new Event('input', { bubbles: true }));
  var lo = { label: document.getElementById('aoRangeV').textContent, strength: __pfAODbg().strength, comp: __pfAODbg().compStrength };
  r.value = '0.65'; r.dispatchEvent(new Event('input', { bubbles: true }));
  return { min: r.min, max: r.max, step: r.step, init: init, atHi: hi, atZero: lo, restored: __pfAODbg().strength };
})()`)));

// 既有功能回归：吸管拾取
console.log('REGRESS ' + JSON.stringify(await ev(`(function(){
  var id = __pfFbx.addTest();
  var sc = __pfFbx.screenOf(id, 1);
  var g = __pfFbx.pickAt(sc.x, sc.y);
  return { pick: g ? { idx: g.idx, name: __pfFbx.list(g.md)[g.idx].name } : null,
           matCount: __pfFbx.list(__pfFbx.models().find(function(m){return m.id===id;})).length };
})()`)));

// 「显示」区块截图，确认滑杆可见
const shot = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
fs.writeFileSync('E:/PY/管道建模工具/.shot_ao_ui.png', Buffer.from(shot.result.data, 'base64'));

console.log('ERRS ' + JSON.stringify(errs.slice(0, 6)));
ws.close(); process.exit(0);
