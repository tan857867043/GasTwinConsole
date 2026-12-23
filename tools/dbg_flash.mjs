const PORT = 9370, SRV = 8936;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?cb=' + Date.now();
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } };
const s = (m, q = {}, ms = 60000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout')), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.exceptionDetails ? { ERR: m.result.exceptionDetails.exception?.description } : m.result?.result?.value; };
await s('Page.enable'); await s('Runtime.enable');
await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 6000));
console.log('SETUP ' + JSON.stringify(await ev(`(function(){
  var id=__pfFbx.addTest();
  var md=__pfFbx.models().find(function(m){return m.id===id;});
  var it=__pfFbx.list(md)[0];
  __pfFbx.flash(md, it);
  var out=[]; md.group.traverse(function(o){ if(o.isMesh) out.push(Array.isArray(o.material)?'multi':o.material.type); });
  return { matName: it.name, types: out, flashing: __pfFbx.state().flashing,
           visible: md.group.visible, parentVisible: md.group.parent ? md.group.parent.visible : null };
})()`)));
ws.close(); process.exit(0);
