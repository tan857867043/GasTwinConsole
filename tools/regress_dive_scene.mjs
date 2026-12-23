// 快速回归：入地改动后，多管+阀门+法兰+设备+梯子的整体重建仍然正常
const port = +(process.env.PORT || 9360);
const t = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const pg = t.find(x => x.type === 'page' && /%E7%AE%A1%E9%81%93/.test(x.url)) || t.find(x => x.type === 'page');
const ws = new WebSocket(pg.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') errs.push(String(m.params.exceptionDetails.text).slice(0, 140));
  if (m.id && p.has(m.id)) { p.get(m.id)(m.result ?? m.error); p.delete(m.id); }
};
const send = (method, params = {}) => new Promise(res => { const n = ++id; p.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
const ev = async (expr, ms = 60000) => {
  const r = await Promise.race([send('Runtime.evaluate', { expression: expr, returnByValue: true }), new Promise(r => setTimeout(() => r('TIMEOUT'), ms))]);
  if (r === 'TIMEOUT') return 'TIMEOUT';
  if (r && r.exceptionDetails) return 'ERR ' + String(r.exceptionDetails.exception?.description || '').slice(0, 200);
  return r && r.result ? r.result.value : r;
};
await send('Runtime.enable');

console.log(await ev(`(()=>{
  PF.ST.pipes=[
    {id:'a',dn:0.4,y:0.2,pts:[[-6,0.2,-3],[2,0.2,-3]],color:'yellow'},
    {id:'b',dn:0.3,y:0.2,pts:[[2,0.2,-3],[2,0.2,2],[2,3.2,2]],color:'red'}
  ];
  PF.ST.valves=[{id:'v1',pipe:'a',t:0.5,kind:'auto'}];
  PF.ST.flanges=[{id:'f1',pipe:'a',t:0.8}];
  PF.ST.devices=[
    {id:'d1',kind:'vesselV',x:6,z:-3,y:0,dn:0.7,h:2.4},
    {id:'l1',kind:'ladder',x:-2,z:3,y:0,form:'platform',h:2.2,steps:7,w:0.95,len:2.6,tone:'yellow',rot:0,rail:true,guard:true}
  ];
  PF.ST.models=[]; PF.ST.groundY=0; PF.ST.groundAuto=true; PF.ST.sel=null;
  PF.rebuild();
  const stat=PF.ST.pipes.map(p=>({id:p.id,dive:p._dive,tot:+p._pl.total.toFixed(2)}));
  const bom=(PF.buildBOM?PF.buildBOM():'')+'';
  return JSON.stringify({stat, valves:PF.ST.valves.length, flanges:PF.ST.flanges.length,
    bomLines: bom.split('\\n').length, ih: PF.world.children.length});
})()`, 90000));

// 序列化/反序列化往返 + DXF 导出不报错
console.log(await ev(`(()=>{
  const s=PF.serialize(); PF.applyState(JSON.parse(s));
  const dwg = (typeof PF.dxfString==='function')? PF.dxfString().length : -1;
  return JSON.stringify({roundtrip:true, pipes:PF.ST.pipes.length, dive:PF.ST.pipes.map(p=>p._dive), dxfLen:dwg});
})()`, 90000));

console.log('errs', errs.length, errs.slice(0, 3));
process.exit(0);
