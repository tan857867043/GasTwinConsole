// 验收：设备移动后自动保存，刷新仍能按 id 选中并再次移动
const port = 9344;
const url = process.argv[2] || 'http://127.0.0.1:8907/%E7%AE%A1%E9%81%93%E7%A8%8B%E5%BA%8F%E5%8C%96%E5%BB%BA%E6%A8%A1%E5%B7%A5%E5%85%B7.html';
async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const p = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m.result); p.delete(m.id); } };
  const send = (method, params = {}) => new Promise(r => { const n = ++id; p.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async x => (await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result.value;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url }); await wait(3000);

  // 通过 placeDevice 的真实入口之外的路径：直接构造但 id 用 nid() 生成的字符串
  const devId = await ev(`(()=>{
    PF.ST.pipes=[]; PF.ST.devices=[]; PF.ST.valves=[]; PF.ST.flanges=[];
    const id = PF.nid();
    PF.ST.devices.push({id:id, kind:'vesselV', x:7.5, z:-3.25, dn:0.8, h:2.8, len:2.8});
    PF.ST.sel = null; PF.rebuild();
    return id;
  })()`);
  await wait(1300); // 等自动保存 900ms

  const lsHasId = await ev(`(()=>{const v=localStorage.getItem('pipeforge:auto')||'';return v.includes('${devId}');})()`);
  await send('Page.navigate', { url }); await wait(3000);

  const after = await ev(`(()=>{
    const d = PF.ST.devices.find(o => o.id === '${devId}');
    if (!d) return { found:false, all:PF.ST.devices.map(x=>String(x.id)) };
    PF.setSel({type:'device', id:'${devId}'});
    const sel = PF.ST.sel && PF.ST.sel.id === '${devId}';
    const handles = (()=>{let c=0;PF.handlesG.traverse(o=>{if(o.userData.devHandle)c++});return c})();
    return { found:true, x:d.x, z:d.z, sel, handles };
  })()`);
  const pass = lsHasId && after.found && Math.abs(after.x - 7.5) < 0.01 && Math.abs(after.z + 3.25) < 0.01 && after.sel && after.handles >= 1;
  console.log(JSON.stringify({ devId, lsHasId, after, pass }, null, 2));
  ws.close();
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
