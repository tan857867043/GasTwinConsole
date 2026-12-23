// 逐条在真实页面上验入地行为（单条超时宽松，适配软件渲染下的慢帧）
const port = +(process.env.PORT || 9360);
const t = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const pg = t.find(x => x.type === 'page' && /%E7%AE%A1%E9%81%93/.test(x.url)) || t.find(x => x.type === 'page');
const ws = new WebSocket(pg.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') errs.push(String(m.params.exceptionDetails.text).slice(0, 120));
  if (m.id && p.has(m.id)) { p.get(m.id)(m.result ?? m.error); p.delete(m.id); }
};
const send = (method, params = {}) => new Promise(res => { const n = ++id; p.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
const ev = async (expr, ms = 40000) => {
  const r = await Promise.race([send('Runtime.evaluate', { expression: expr, returnByValue: true }), new Promise(r => setTimeout(() => r('TIMEOUT'), ms))]);
  if (r === 'TIMEOUT') return 'TIMEOUT';
  if (r && r.exceptionDetails) return 'ERR ' + String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 160);
  return r && r.result ? r.result.value : r;
};
await send('Runtime.enable');
console.log('pf =', await ev('typeof PF', 90000));

const setup = (H, dn, opt = {}) => `(()=>{
  PF.ST.devices=[]; PF.ST.models=[]; PF.ST.valves=[]; PF.ST.flanges=[];
  PF.ST.groundY=0; PF.ST.groundAuto=true;
  const p={id:'p1',dn:${dn},y:${H},pts:${opt.pts || `[[0,${H},0],[4,${H},0]]`}};
  ${opt.round ? "p.capS='round';p.capE='round';" : ''}
  PF.ST.pipes=[p]; PF.ST.sel=null; PF.rebuild();
  const P=PF.ST.pipes[0];
  const grp=PF.world.children.find(c=>c.userData.sel&&c.userData.sel.type==='pipe');
  const b=grp?new PF.T.Box3().setFromObject(grp):null;
  let mats=0; if(grp) grp.traverse(o=>{ if(o.isMesh&&Array.isArray(o.material)) mats=Math.max(mats,o.material.length); });
  return JSON.stringify({dive:P._dive, tot:+(P._pl?P._pl.total:0).toFixed(2),
    minY:b&&!b.isEmpty()?+b.min.y.toFixed(3):null, overX:b&&!b.isEmpty()?+(b.max.x-4).toFixed(3):null, mats});
})()`;

const cases = [
  ['贴地 y=0', setup(0, 0.4)],
  ['y=0.1', setup(0.1, 0.4)],
  ['y=0.35', setup(0.35, 0.4)],
  ['y=0.55 不触发', setup(0.55, 0.4)],
  ['y=-0.3 地下', setup(-0.3, 0.4)],
  ['圆润封头', setup(0, 0.4, { round: true })],
  ['竖直下弯', setup(1.2, 0.4, { pts: '[[0,1.2,0],[3,1.2,0],[3,0.15,0]]' })]
];
for (const [name, expr] of cases) {
  const v = await ev(expr, 45000);
  console.log(String(name).padEnd(16), typeof v === 'string' ? v : JSON.stringify(v));
}
console.log('errs', errs.length, errs.slice(0, 3));
process.exit(0);
