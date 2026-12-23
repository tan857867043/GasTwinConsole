// 分步读取验证三类交互缓动（不依赖页面内定时器，避免无头节流）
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
  const cam = () => evaluate(`({r:+PF.cam.radius.toFixed(2), th:+PF.cam.theta.toFixed(5), ph:+PF.cam.phi.toFixed(3)})`);

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(2600);
  await evaluate(`window.postMessage({type:'pf-viewer-dive',dur:300},'*'); true`);
  await sleep(600);

  const out = {};

  // 1. 滚轮缩放：分步读取 radius 轨迹
  out.wheel = [await cam()];
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 400, deltaX: 0, deltaY: -320 });
  for (let i = 0; i < 6; i++) { await sleep(70); out.wheel.push(await cam()); }
  await sleep(300);

  // 回到轴测
  await evaluate(`document.getElementById('vhIso').click(); true`);
  await sleep(900);

  // 2. 视角按钮（俯视）
  out.view = [await cam()];
  await evaluate(`document.getElementById('vhTop').click(); true`);
  for (let i = 0; i < 6; i++) { await sleep(80); out.view.push(await cam()); }
  await sleep(400);

  // 回到轴测
  await evaluate(`document.getElementById('vhIso').click(); true`);
  await sleep(900);

  // 3. 自动旋转启动
  out.spinOn = [];
  await evaluate(`document.getElementById('vhSpin').click(); true`);
  for (let i = 0; i < 8; i++) { await sleep(90); out.spinOn.push((await cam()).th); }
  await evaluate(`document.getElementById('vhSpin').click(); true`);
  await sleep(700);

  // 4. 自动旋转停止
  await evaluate(`document.getElementById('vhSpin').click(); true`);
  await sleep(700);
  out.spinOff = [];
  await evaluate(`document.getElementById('vhSpin').click(); true`);
  for (let i = 0; i < 8; i++) { await sleep(90); out.spinOff.push((await cam()).th); }

  const deltas = arr => arr.slice(1).map((v, i) => +(v - arr[i]).toFixed(5));
  const radiusSeq = out.wheel.map(s => s.r);
  const phiSeq = out.view.map(s => s.ph);
  const midMoved = seq => seq.slice(1, -1).some(v => v !== seq[0] && v !== seq[seq.length - 1]);
  console.log(JSON.stringify({
    wheelRadius: radiusSeq, wheelMidMoved: midMoved(radiusSeq),
    viewPhi: phiSeq, viewMidMoved: midMoved(phiSeq),
    spinOnDeltas: deltas(out.spinOn),
    spinOffDeltas: deltas(out.spinOff)
  }, null, 2));
  ws.close();
}
main().catch(e => { console.error(e); process.exit(1); });
