// 验证：缩放与旋转固定锚点（cam.target 不随鼠标位置或滚轮漂移）
const port = 9344;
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
  const cam = () => evaluate(`({r:+PF.cam.radius.toFixed(3), th:+PF.cam.theta.toFixed(5), ph:+PF.cam.phi.toFixed(5), tx:+PF.cam.target.x.toFixed(4), ty:+PF.cam.target.y.toFixed(4), tz:+PF.cam.target.z.toFixed(4)})`);
  const wheel = (dy, x, y) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy });
  const drag = async (x0, y0, x1, y1) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 6; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x1 - x0) * i / 6, y: y0 + (y1 - y0) * i / 6, button: 'left', buttons: 1 });
      await sleep(30);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 });
  };
  const delta = (a, b) => Math.max(Math.abs(a.tx - b.tx), Math.abs(a.ty - b.ty), Math.abs(a.tz - b.tz));

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(2800);
  await evaluate(`window.postMessage({type:'pf-viewer-dive',dur:200},'*'); true`);
  await sleep(900);

  const out = { start: await cam(), zoom: [], rotate: [] };

  // 在偏离屏幕中心的位置滚轮：旧实现会按光标射线平移 target，新实现只改半径
  for (const [x, y, dy] of [[320, 260, -100], [900, 560, -100], [420, 620, 100], [1050, 220, 100]]) {
    await wheel(dy, x, y);
    await sleep(500);
    out.zoom.push({ x, y, dy, ...await cam() });
  }
  // 快速连滚，确认阻尼逼近过程中锚点同样不漂移
  for (let i = 0; i < 6; i++) { await wheel(-100, 300 + i * 80, 300 + i * 40); await sleep(60); }
  await sleep(700);
  out.zoom.push({ x: 'fast', y: 'fast', dy: -600, ...await cam() });

  // 从偏心点拖拽旋转：theta/phi 应变化，target 应保持不变
  await drag(360, 280, 720, 460);
  await sleep(800);
  out.rotate.push({ ...await cam() });

  out.maxAnchorDrift = Math.max(delta(out.start, out.zoom[out.zoom.length - 1]), delta(out.start, out.rotate[0]));
  out.pass = out.maxAnchorDrift < 0.01 && Math.abs(out.rotate[0].th - out.start.th) > 0.05;
  console.log(JSON.stringify(out, null, 2));
  ws.close();
  if (!out.pass) process.exitCode = 1;
}
main().catch(e => { console.error(e); process.exit(1); });
