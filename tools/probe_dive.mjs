// 探针：管端贴地自动入地的触发边界与实际几何（多高度 × 多端头朝向 × 管径）
const port = 9344;
const url = process.argv[2] || 'http://127.0.0.1:8907/%E7%AE%A1%E9%81%93%E7%A8%8B%E5%BA%8F%E5%8C%96%E5%BB%BA%E6%A8%A1%E5%B7%A5%E5%85%B7.html';

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const { res } = pending.get(m.id); pending.delete(m.id); res(m.result ?? m.error); } };
const send = (method, params = {}) => new Promise(res => { const n = ++id; pending.set(n, { res }); ws.send(JSON.stringify({ id: n, method, params })); });
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) return { __err: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '') }; return r.result.value; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: url + (url.includes('?') ? '&' : '?') + 'nc=' + Date.now() });

await sleep(3200);

// 单管：从 (0,H,0) 水平走到 (4,H,0)，两端都自由
const caseProbe = (H, dn, tail) => `(()=>{
  PF.ST.devices=[]; PF.ST.models=[]; PF.ST.valves=[]; PF.ST.flanges=[];
  PF.ST.groundY=0; PF.ST.groundAuto=true;
  PF.ST.pipes=[{id:'p1', dn:${dn}, y:${H}, pts:${tail ? `[[0,${H},0],[4,${H},0],[4,${H},-2]]` : `[[0,${H},0],[4,${H},0]]`}}];
  PF.ST.sel=null; PF.rebuild();
  const p=PF.ST.pipes[0];
  const grp=PF.world.children.find(c=>c.userData.sel&&c.userData.sel.type==='pipe');
  const b=grp?new PF.T.Box3().setFromObject(grp):null;
  return { dive:p._dive, minY:b&&!b.isEmpty()?+b.min.y.toFixed(3):null, maxY:b&&!b.isEmpty()?+b.max.y.toFixed(3):null,
           tot:+(p._pl?p._pl.total:0).toFixed(2) };
})()`;

const out = [];
for (const dn of [0.4, 0.2, 0.8]) {
  const r = dn / 2;
  for (const H of [0, 0.05, 0.1, 0.2, 0.3, 0.35, 0.45, 0.5, 0.55, 0.6, 0.8, 1.2]) {
    const res = await ev(caseProbe(H, dn, false));
    out.push({ dn, H, gapC: +(H).toFixed(2), gapBottom: +(H - r).toFixed(2), ...res });
  }
}
console.log('dn   H    底间隙  dive        minY     maxY');
for (const o of out) {
  console.log(String(o.dn).padEnd(5), String(o.H).padEnd(5), String(o.gapBottom).padEnd(7),
    JSON.stringify(o.dive).padEnd(12), String(o.minY).padEnd(8), String(o.maxY));
}
ws.close();
process.exit(0);
