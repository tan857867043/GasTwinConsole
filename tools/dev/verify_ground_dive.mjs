// 验收：管道贴地自动入地（触发边界 + 入地几何不再"贴地横跑"）
// 1) 端点在 / 贴近 / 高于地面 的触发判定
// 2) 入地后必须真的往下钻：水平外延 ≤ 2.5m、管身最低点 ≤ 地面 -0.4
// 3) 管端已在地下 / 圆润封头 / 竖直下弯 的行为
const port = +(process.env.PORT || 9346);
const url = process.argv[2] || 'http://127.0.0.1:8907/%E7%AE%A1%E9%81%93%E7%A8%8B%E5%BA%8F%E5%8C%96%E5%BB%BA%E6%A8%A1%E5%B7%A5%E5%85%B7.html';

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find(t => t.type === 'page' && /%E7%AE%A1%E9%81%93|%E5%B7%A5%E5%85%B7/.test(t.url)) || targets.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map(); const errs = [];
ws.onmessage = ev => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.text + ' ' + (m.params.exceptionDetails.exception?.description || ''));
  if (m.id && pending.has(m.id)) { const { res } = pending.get(m.id); pending.delete(m.id); res(m.result ?? m.error); }
};
const send = (method, params = {}) => new Promise(res => { const n = ++id; pending.set(n, { res }); ws.send(JSON.stringify({ id: n, method, params })); });
const evaluate = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r && r.exceptionDetails) return { __err: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '') };
  return r && r.result ? r.result.value : r;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
// 不做视口覆盖：软件渲染下重设视口会触发一次全量重绘，把主线程再堵几十秒

// 若目标标签页已经加载好工具，直接复用（软件渲染下首次初始化可能要 1 分钟）
const probe = async (ms = 6000) => Promise.race([evaluate('typeof PF'), new Promise(r => setTimeout(() => r('busy'), ms))]);
const alive = await probe(4000);
if (alive !== 'object') {
  await send('Page.navigate', { url: url + (url.includes('?') ? '&' : '?') + 'nc=' + Date.now() });
  let ready = false;
  for (let i = 0; i < 80; i++) {
    await sleep(2500);
    if (await probe() === 'object') { ready = true; break; }
  }
  if (!ready) { console.log(JSON.stringify({ pass: false, reason: '页面 4 分钟内未就绪' })); process.exit(1); }
}
await sleep(600);

const setup = (H, dn, opt = {}) => `(()=>{
  PF.ST.devices=[]; PF.ST.models=[]; PF.ST.valves=[]; PF.ST.flanges=[];
  PF.ST.groundY=0; PF.ST.groundAuto=true;
  const p = { id:'p1', dn:${dn}, y:${H}, pts:${opt.pts || `[[0,${H},0],[4,${H},0]]`} };
  if (${opt.round ? 'true' : 'false'}) { p.capE='round'; p.capS='round'; }
  PF.ST.pipes=[p]; PF.ST.sel=null; PF.rebuild();
  const P=PF.ST.pipes[0];
  const grp=PF.world.children.find(c=>c.userData.sel&&c.userData.sel.type==='pipe');
  const b=grp?new PF.T.Box3().setFromObject(grp):null;
  let bodyMats=0;
  if (grp) grp.traverse(o=>{ if(o.isMesh && Array.isArray(o.material)) bodyMats=Math.max(bodyMats,o.material.length); });
  return {
    dive: P._dive, tot:+(P._pl?P._pl.total:0).toFixed(2),
    minY: b&&!b.isEmpty()?+b.min.y.toFixed(3):null,
    maxX: b&&!b.isEmpty()?+b.max.x.toFixed(3):null,
    overX: b&&!b.isEmpty()?+(b.max.x-4).toFixed(3):null,
    bodyMats
  };
})()`;

const out = {};

// 1. 端头正好贴地（y=0，DN400）：必须触发，且真的向下钻
out.atGround = await evaluate(setup(0, 0.4));
out.atGround.pass = out.atGround.dive && out.atGround.dive[1] === true && out.atGround.minY <= -0.4 && out.atGround.overX <= 2.5;
// 2. 管底略在地面以下（y=0.1）
out.nearGround = await evaluate(setup(0.1, 0.4));
out.nearGround.pass = out.nearGround.dive && out.nearGround.dive[1] === true && out.nearGround.minY <= -0.4 && out.nearGround.overX <= 2.5;
// 3. 管底离地 0.15（阈值 0.30 内）
out.low15 = await evaluate(setup(0.35, 0.4));
out.low15.pass = out.low15.dive && out.low15.dive[1] === true && out.low15.minY <= -0.4 && out.low15.overX <= 2.5;
// 4. 管底离地 0.35（超出阈值）：不触发，管长不变
out.above = await evaluate(setup(0.55, 0.4));
out.above.pass = out.above.dive && out.above.dive[1] === false && out.above.overX <= 0.35 && out.above.minY >= 0.3;
// 5. 管端已在地下（y=-0.3）：标记入地（不再补封头/端部法兰），但不额外延长
out.below = await evaluate(setup(-0.3, 0.4));
out.below.pass = out.below.dive && out.below.dive[1] === true && Math.abs(out.below.overX) <= 0.2;
// 6. 圆润封头：不自动入地
out.round = await evaluate(setup(0, 0.4, { round: true }));
out.round.pass = out.round.dive && out.round.dive[1] === false && out.round.minY <= 0.0;
// 7. 竖直下弯端（末段竖直向下）：直接钻到地下，水平不外延
out.vertical = await evaluate(setup(1.2, 0.4, { pts: '[[0,1.2,0],[3,1.2,0],[3,0.15,0]]' }));
out.vertical.pass = out.vertical.dive && out.vertical.dive[0] === true && out.vertical.minY <= -0.4 && out.vertical.overX <= 0.3;
// 8. 两端都贴地：两端都入地，长度不暴涨（旧实现两端各多出 6m+）
out.bothEnds = await evaluate(setup(0, 0.4));
out.bothEnds.pass = out.bothEnds.dive && out.bothEnds.dive[0] === true && out.bothEnds.dive[1] === true && out.bothEnds.tot <= 9.0;
// 9. 入地段确实染黑（多材质管身）
out.paint = { bodyMats: out.atGround.bodyMats, pass: out.atGround.bodyMats >= 2 };

out.errs = errs;
out.pass = out.atGround.pass && out.nearGround.pass && out.low15.pass && out.above.pass
  && out.below.pass && out.round.pass && out.vertical.pass && out.bothEnds.pass && out.paint.pass && errs.length === 0;
console.log(JSON.stringify(out, null, 2));
ws.close();
process.exit(out.pass ? 0 : 1);
