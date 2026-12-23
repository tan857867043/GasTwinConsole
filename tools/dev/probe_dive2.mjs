// 探针2：竖直下弯端 / 端点已在地下 / 单点管
const port = +(process.env.PORT || 9346);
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
await send('Page.navigate', { url: url + '?nc=' + Date.now() }); await sleep(3200);

const cases = {
  verticalDown: [[0,1.2,0],[3,1.2,0],[3,0.15,0]],
  belowGround:  [[0,1.2,0],[3,1.2,0],[3,-0.3,0]],
  slopeInto:    [[0,2.0,0],[4,0.4,0]],
  lowLong:      [[0,0.25,0],[8,0.25,0]]
};
for (const [name, pts] of Object.entries(cases)) {
  const r = await ev(`(()=>{
    PF.ST.devices=[]; PF.ST.models=[]; PF.ST.valves=[]; PF.ST.flanges=[];
    PF.ST.groundY=0; PF.ST.groundAuto=true;
    PF.ST.pipes=[{id:'p1',dn:0.4,y:1.2,pts:${JSON.stringify(pts)}}];
    PF.ST.sel=null; PF.rebuild();
    const p=PF.ST.pipes[0];
    const grp=PF.world.children.find(c=>c.userData.sel&&c.userData.sel.type==='pipe');
    const b=grp?new PF.T.Box3().setFromObject(grp):null;
    const pl=p._pl;
    return { dive:p._dive, tot:+(pl?pl.total:0).toFixed(2), minY:b&&!b.isEmpty()?+b.min.y.toFixed(2):null,
             stat:p._stat, n0:pl?pl.pts.length:0 };
  })()`);
  console.log(name.padEnd(13), JSON.stringify(r));
}
ws.close(); process.exit(0);
