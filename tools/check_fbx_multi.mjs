const PORT = 9370, SRV = 8936;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?cb=' + Date.now();
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
const s = (m, q = {}, ms = 60000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.exceptionDetails ? { ERR: m.result.exceptionDetails.exception?.description } : m.result?.result?.value; };
await s('Page.enable'); await s('Runtime.enable');
await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 6000));
console.log('MULTI ' + JSON.stringify(await ev(`(function(){
  var id = __pfFbx.addTestMulti();
  var sc = __pfFbx.screenOf(id, 0);
  var hit = {};
  for (var dx = -26; dx <= 26; dx += 13) {
    for (var dy = -26; dy <= 26; dy += 13) {
      var g = __pfFbx.pickAt(sc.x + dx, sc.y + dy);
      if (g) { var k = g.idx + ':' + __pfFbx.list(g.md)[g.idx].name; hit[k] = (hit[k] || 0) + 1; }
    }
  }
  var md = __pfFbx.models().find(function(m){ return m.name === '多材质测试'; });
  var sel = document.getElementById('mtSel');
  return { screen: sc, dist: hit, matCount: __pfFbx.list(md).length,
           selOptions: sel ? sel.options.length : 0 };
})()`)));
console.log('ERRS ' + JSON.stringify(errs.slice(0, 5)));
ws.close(); process.exit(0);
