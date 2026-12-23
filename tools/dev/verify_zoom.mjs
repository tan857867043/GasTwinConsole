// 验证：滚轮缩放无反向 + 俯冲期间滚轮互斥 + 旋转灵敏度降低
const port = 9333;
const url = process.argv[2];

async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find(t => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id); pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id; pending.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const cam = () => evaluate(`({r:+PF.cam.radius.toFixed(2), th:+PF.cam.theta.toFixed(5), tx:+PF.cam.target.x.toFixed(2), tz:+PF.cam.target.z.toFixed(2)})`);
  const wheel = (dy, x=640, y=400) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(2800);
  await evaluate(`window.postMessage({type:'pf-viewer-dive',dur:200},'*'); true`);
  await sleep(700);

  const out = {};
  const sample = async (n, gap) => { const a=[await cam()]; for(let i=0;i<n;i++){await sleep(gap);a.push(await cam());} return a; };
  const analyze = seq => {
    const rs = seq.map(s=>s.r);
    const dirs = rs.slice(1).map((v,i)=>Math.sign(+(v-rs[i]).toFixed(2))).filter(d=>d!==0);
    let rev=0; for(let i=1;i<dirs.length;i++) if(dirs[i]!==dirs[i-1]) rev++;
    return { radii: rs, reversals: rev, dirs };
  };

  // 场景A：进站俯冲中立刻反向滚轮（页面内同步派发 wheel，避免 CDP 往返延迟；页面外采样）
  await evaluate(`window.postMessage({type:'pf-viewer-dive',dur:1400},'*'); true`);
  await sleep(150);
  const aBefore = await cam();
  // 同步派发：wheel 处理立即取消俯冲并从当前真实状态起算
  await evaluate(`(() => { const el=PF.renderer.domElement, rc=el.getBoundingClientRect();
    el.dispatchEvent(new WheelEvent('wheel',{deltaY:240,clientX:rc.left+rc.width/2,clientY:rc.top+rc.height/2,bubbles:true,cancelable:true}));
    return true; })()`);
  const a = [aBefore, await cam()];
  for (let i=0;i<12;i++){ await sleep(45); a.push(await cam()); }
  out.diveReverseWheel = analyze(a);

  // 场景B：连续快速滚轮（放大）后停一会再反向滚，检查新基准不残留
  await sleep(600);
  await evaluate(`window.postMessage({type:'pf-viewer-dive',dur:200},'*'); true`);
  await sleep(600);
  const b = [await cam()];
  await wheel(-240); await sleep(80); await wheel(-240); await sleep(80); await wheel(-240);
  for (let i=0;i<12;i++){ await sleep(45); b.push(await cam()); }
  await sleep(900);                        // 间隔超过 400ms
  const baseBefore = (await cam()).r;
  await wheel(240);                        // 新一轮应基于当前真实 radius 放大，不跳变
  const b2 = [await cam()];
  for (let i=0;i<10;i++){ await sleep(45); b2.push(await cam()); }
  out.rapidWheel = analyze(b);
  out.afterGap = { baseBefore, ...analyze(b2) };

  // 场景C：旋转灵敏度 —— 模拟拖拽 120px，测 theta 变化量
  await sleep(600);
  await evaluate(`window.postMessage({type:'pf-viewer-dive',dur:200},'*'); true`);
  await sleep(600);
  const th0 = (await cam()).th;
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 640, y: 400, button: 'left', buttons: 1, clickCount: 1 });
  for (let i=1;i<=6;i++){ await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640 + i*20, y: 400, button: 'left', buttons: 1 }); }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 760, y: 400, button: 'left', buttons: 0, clickCount: 1 });
  const th1 = (await cam()).th;
  out.rotate = { deltaTheta: +(th1-th0).toFixed(4), per120px: +(th1-th0).toFixed(4) };

  console.log(JSON.stringify(out, null, 2));
  ws.close();
}
main().catch(e => { console.error(e); process.exit(1); });
