// 验收：模型上左键拖动可旋转、单击仍可选中、工具模式 Alt+左键旋转、右键平移、锚点不漂移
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
  const cam = () => evaluate(`({
    r:+PF.cam.radius.toFixed(3), th:+PF.cam.theta.toFixed(5), ph:+PF.cam.phi.toFixed(5),
    tx:+PF.cam.target.x.toFixed(4), ty:+PF.cam.target.y.toFixed(4), tz:+PF.cam.target.z.toFixed(4),
    mode:PF.ST.mode, sel:PF.ST.sel&&PF.ST.sel.id, drawPts:PF.ST.drawPts.length,
    cursor:PF.renderer.domElement.style.cursor
  })`);
  const drag = async (x0, y0, x1, y1, opt = {}) => {
    const { button = 'left', buttons = 1, modifiers = 0 } = opt;
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button, buttons, clickCount: 1, modifiers });
    for (let i = 1; i <= 6; i++) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: x0 + (x1 - x0) * i / 6, y: y0 + (y1 - y0) * i / 6,
        button, buttons, modifiers
      });
      await sleep(25);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button, buttons: 0, clickCount: 1, modifiers });
  };
  const project = () => evaluate(`(() => {
    const mesh = PF.modelsG.getObjectByName('CONTROL_PROBE');
    PF.camera.updateMatrixWorld();
    mesh.updateMatrixWorld();
    const v = mesh.position.clone().project(PF.camera);
    const r = PF.renderer.domElement.getBoundingClientRect();
    const x = Math.round(r.left + (v.x + 1) * 0.5 * r.width);
    const y = Math.round(r.top + (-v.y + 1) * 0.5 * r.height);
    const hit = PF.pickLoose({ clientX: x, clientY: y });
    return { x, y, hit: hit && hit.id };
  })()`);

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(3200);

  const out = {};
  out.init = await evaluate(`(() => {
    if (!window.PF) return { error: 'PF missing' };
    const T = PF.T;
    const dir = new T.Vector3().subVectors(PF.camera.position, PF.cam.target).normalize();
    const mesh = new T.Mesh(new T.BoxGeometry(7, 7, 7), new T.MeshBasicMaterial({ color: 0xff0000 }));
    mesh.position.copy(PF.cam.target).addScaledVector(dir, 6);
    mesh.userData.sel = { type: 'model', id: 'probe' };
    mesh.name = 'CONTROL_PROBE';
    PF.modelsG.add(mesh);
    return { ok: true };
  })()`);
  if (!out.init.ok) throw new Error(JSON.stringify(out.init));

  // 1) 模型上左键拖动：应旋转，锚点不动
  let p = await project();
  out.probeHit = p.hit;
  const a0 = await cam();
  await drag(p.x, p.y, p.x + 90, p.y + 25);
  await sleep(600);
  const a1 = await cam();
  out.dragOnModel = {
    dTh: +(a1.th - a0.th).toFixed(5), dPh: +(a1.ph - a0.ph).toFixed(5),
    dTarget: +Math.max(Math.abs(a1.tx - a0.tx), Math.abs(a1.ty - a0.ty), Math.abs(a1.tz - a0.tz)).toFixed(4),
    pass: Math.abs(a1.th - a0.th) > 0.05 && Math.abs(a1.th - a0.th) < 1 &&
          Math.max(Math.abs(a1.tx - a0.tx), Math.abs(a1.ty - a0.ty), Math.abs(a1.tz - a0.tz)) < 0.01
  };

  // 2) 模型上单击：仍应选中模型
  p = await project();
  await drag(p.x, p.y, p.x, p.y);
  await sleep(350);
  out.clickSelect = await evaluate(`({ sel: PF.ST.sel && PF.ST.sel.id })`);
  out.clickSelect.pass = out.clickSelect.sel === 'probe';

  // 3) 画管模式下 Alt+左键拖动：应旋转且不落点
  await evaluate(`PF.setMode('draw'); true`);
  await sleep(200);
  p = await project();
  const b0 = await cam();
  await drag(p.x, p.y, p.x + 80, p.y + 10, { modifiers: 1 });
  await sleep(600);
  const b1 = await cam();
  out.altRotateInDraw = {
    dTh: +(b1.th - b0.th).toFixed(5), drawPts: b1.drawPts - b0.drawPts,
    pass: Math.abs(b1.th - b0.th) > 0.05 && b1.drawPts === b0.drawPts
  };

  // 4) 右键拖动：应平移（target 变化），不改变旋转
  await evaluate(`PF.setMode('select'); true`);
  p = await project();
  const c0 = await cam();
  await drag(p.x, p.y, p.x + 70, p.y + 30, { button: 'right', buttons: 2 });
  await sleep(400);
  const c1 = await cam();
  out.rightPan = {
    dTarget: +Math.max(Math.abs(c1.tx - c0.tx), Math.abs(c1.ty - c0.ty), Math.abs(c1.tz - c0.tz)).toFixed(4),
    pass: Math.max(Math.abs(c1.tx - c0.tx), Math.abs(c1.ty - c0.ty), Math.abs(c1.tz - c0.tz)) > 0.05
  };

  // 5) 光标反馈
  out.cursors = await evaluate(`(() => {
    const c = PF.renderer.domElement;
    const r = c.getBoundingClientRect();
    c.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + 30, clientY: r.top + 30, buttons: 0 }));
    const selectCursor = c.style.cursor;
    PF.setMode('draw');
    c.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + 30, clientY: r.top + 30, buttons: 0 }));
    const drawCursor = c.style.cursor;
    PF.setMode('select');
    return { selectCursor, drawCursor };
  })()`);
  out.cursors.pass = out.cursors.selectCursor === 'grab' && out.cursors.drawCursor === 'crosshair';

  // 6) 中键拖动＝环绕（Blender 惯例）：只改角度，不改 target
  p = await project();
  const m0 = await cam();
  await drag(p.x, p.y, p.x + 80, p.y + 20, { button: 'middle', buttons: 4 });
  await sleep(600);
  const m1 = await cam();
  const mDrift = Math.max(Math.abs(m1.tx - m0.tx), Math.abs(m1.ty - m0.ty), Math.abs(m1.tz - m0.tz));
  out.middleOrbit = {
    dTh: +(m1.th - m0.th).toFixed(5), dTarget: +mDrift.toFixed(4),
    pass: Math.abs(m1.th - m0.th) > 0.05 && mDrift < 0.01
  };

  // 7) Shift+中键＝平移：target 变化，角度不变
  p = await project();
  const sm0 = await cam();
  await drag(p.x, p.y, p.x + 70, p.y + 20, { button: 'middle', buttons: 4, modifiers: 8 });
  await sleep(400);
  const sm1 = await cam();
  const smDrift = Math.max(Math.abs(sm1.tx - sm0.tx), Math.abs(sm1.ty - sm0.ty), Math.abs(sm1.tz - sm0.tz));
  out.shiftMiddlePan = {
    dTh: +(sm1.th - sm0.th).toFixed(5), dTarget: +smDrift.toFixed(4),
    pass: Math.abs(sm1.th - sm0.th) < 0.01 && smDrift > 0.05
  };

  // 8) Shift+滚轮＝平移：target 变化，半径不变
  const sw0 = await cam();
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 600, y: 400, deltaX: 0, deltaY: 120, modifiers: 8 });
  await sleep(400);
  const sw1 = await cam();
  const swDrift = Math.max(Math.abs(sw1.tx - sw0.tx), Math.abs(sw1.ty - sw0.ty), Math.abs(sw1.tz - sw0.tz));
  out.shiftWheelPan = {
    dR: +(sw1.r - sw0.r).toFixed(4), dTarget: +swDrift.toFixed(4),
    pass: Math.abs(sw1.r - sw0.r) < 0.01 && swDrift > 0.05
  };

  // 9) Home 全览 / Shift+F 对准选中
  const h0 = await cam();
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', code: 'Home', bubbles: true })); true`);
  await sleep(300);
  const h1 = await cam();
  out.homeFit = {
    dTarget: +Math.max(Math.abs(h1.tx - h0.tx), Math.abs(h1.ty - h0.ty), Math.abs(h1.tz - h0.tz)).toFixed(4),
    pass: Math.max(Math.abs(h1.tx - h0.tx), Math.abs(h1.ty - h0.ty), Math.abs(h1.tz - h0.tz)) > 0.05
  };
  await evaluate(`(() => {
    const m = PF.modelsG.getObjectByName('CONTROL_PROBE');
    if (!PF.ST.models.some(x => x.id === 'probe')) PF.ST.models.push({ id: 'probe', group: m });
    PF.setSel({ type: 'model', id: 'probe' });
    return true;
  })()`);
  await sleep(200);
  const f0 = await cam();
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', shiftKey: true, bubbles: true })); true`);
  await sleep(300);
  const f1 = await cam();
  out.shiftFocus = {
    dTarget: +Math.max(Math.abs(f1.tx - f0.tx), Math.abs(f1.ty - f0.ty), Math.abs(f1.tz - f0.tz)).toFixed(4),
    dR: +(f1.r - f0.r).toFixed(4),
    pass: Math.max(Math.abs(f1.tx - f0.tx), Math.abs(f1.ty - f0.ty), Math.abs(f1.tz - f0.tz)) > 0.1 || Math.abs(f1.r - f0.r) > 0.1
  };

  out.pass = ['dragOnModel', 'clickSelect', 'altRotateInDraw', 'rightPan', 'cursors',
              'middleOrbit', 'shiftMiddlePan', 'shiftWheelPan', 'homeFit', 'shiftFocus']
             .every(k => out[k].pass) && out.probeHit === 'probe';
  console.log(JSON.stringify(out, null, 2));
  ws.close();
  if (!out.pass) process.exitCode = 1;
}
main().catch(e => { console.error(e); process.exit(1); });
