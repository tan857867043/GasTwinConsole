// 验收：平移跟手程度——拖 N 像素，场景固定点应在屏幕上正好移动 N 像素
const port = 9344;
const url = process.argv[2] || 'http://127.0.0.1:8907/%E7%AE%A1%E9%81%93%E7%A8%8B%E5%BA%8F%E5%8C%96%E5%BB%BA%E6%A8%A1%E5%B7%A5%E5%85%B7.html';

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
  const drag = async (x0, y0, x1, y1, opt = {}) => {
    const { button = 'right', buttons = 2, modifiers = 0 } = opt;
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button, buttons, clickCount: 1, modifiers });
    for (let i = 1; i <= 10; i++) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: x0 + (x1 - x0) * i / 10, y: y0 + (y1 - y0) * i / 10,
        button, buttons, modifiers
      });
      await sleep(18);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button, buttons: 0, clickCount: 1, modifiers });
  };
  const setView = (phi, theta) => evaluate(`(() => {
    PF.cam.target.set(0, 0, 0); PF.cam.phi = ${phi}; PF.cam.theta = ${theta}; PF.cam.radius = 24;
    PF.applyCam();
    const ray = new PF.T.Raycaster();
    ray.setFromCamera(new PF.T.Vector2(0, 0), PF.camera);
    const plane = new PF.T.Plane(new PF.T.Vector3(0, 1, 0), 0);
    const p = new PF.T.Vector3();
    ray.ray.intersectPlane(plane, p);
    window.__PAN_ANCHOR = p.clone();
    return { x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3) };
  })()`);
  const proj = () => evaluate(`(() => {
    PF.camera.updateMatrixWorld();
    const v = window.__PAN_ANCHOR.clone().project(PF.camera);
    const r = PF.renderer.domElement.getBoundingClientRect();
    return { x: +(r.left + (v.x + 1) * 0.5 * r.width).toFixed(2), y: +(r.top + (-v.y + 1) * 0.5 * r.height).toFixed(2) };
  })()`);

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(3200);

  const out = {};
  const measure = async (label, phi, theta, dx, dy, opt) => {
    await setView(phi, theta);
    const a = await proj();
    await drag(640, 400, 640 + dx, 400 + dy, opt);
    await sleep(120);
    const b = await proj();
    const res = { wantX: dx, wantY: dy, gotX: +(b.x - a.x).toFixed(2), gotY: +(b.y - a.y).toFixed(2) };
    res.errX = +(res.gotX - dx).toFixed(2);
    res.errY = +(res.gotY - dy).toFixed(2);
    res.pass = Math.abs(res.errX) < 10 && Math.abs(res.errY) < 10;
    out[label] = res;
  };

  // 斜视：水平、垂直分别拖动，场景固定点应同向等量移动，且不串到另一轴
  await measure('isoRight', 0.86, 0.78, 100, 0);
  await measure('isoDown', 0.86, 0.78, 0, 60);
  // 顶视：旧实现 up=世界 Y，视线与世界 Y 平行，垂直拖动几乎不动；新实现应正常
  await measure('topRight', 0.06, 0, 100, 0);
  await measure('topDown', 0.06, 0, 0, 60);
  // 快速连拖：累积位移仍应与总拖动量一致
  await setView(0.86, 0.78);
  const qa = await proj();
  for (let i = 0; i < 4; i++) await drag(500, 350 + i * 10, 560, 350 + i * 10);
  await sleep(120);
  const qb = await proj();
  out.multiDrag = {
    wantX: 240, gotX: +(qb.x - qa.x).toFixed(2), errX: +(qb.x - qa.x - 240).toFixed(2),
    pass: Math.abs(qb.x - qa.x - 240) < 12
  };
  // Shift+滚轮平移：方向与拖拽一致
  await setView(0.86, 0.78);
  const wa = await proj();
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 400, deltaX: 0, deltaY: 120, modifiers: 8 });
  await sleep(160);
  const wb = await proj();
  out.shiftWheel = {
    wantY: 120, gotY: +(wb.y - wa.y).toFixed(2), pass: Math.abs(wb.y - wa.y - 120) < 14
  };

  out.pass = ['isoRight', 'isoDown', 'topRight', 'topDown', 'multiDrag', 'shiftWheel'].every(k => out[k].pass);
  console.log(JSON.stringify(out, null, 2));
  ws.close();
  if (!out.pass) process.exitCode = 1;
}
main().catch(e => { console.error(e); process.exit(1); });
