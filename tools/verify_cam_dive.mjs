// 采样进入详情后三维相机半径变化，验证有平滑俯冲拉近（远 -> 近）且衔接主界面
import fs from 'node:fs';
const port = 9344;
const url = process.argv[2] || 'http://127.0.0.1:8907/index.html';

async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find(t => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id;
    pending.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };
  const snap = async name => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`E:/PY/管道建模工具/.screenshots/${name}.png`, Buffer.from(r.data, 'base64'));
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await new Promise(r => setTimeout(r, 2400));

  // 点击进站，立即安装采样器记录三维相机半径
  await evaluate(`(() => {
    window.__camSamples = [];
    const el = document.querySelector(".st-item[data-id='pj']");
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    el.click();
    window.__camTimer = setInterval(() => {
      const f = document.querySelector('#modelFrame');
      let r = null, phi = null;
      try { if (f.contentWindow && f.contentWindow.PF) { r = +f.contentWindow.PF.cam.radius.toFixed(1); phi = +f.contentWindow.PF.cam.phi.toFixed(2); } } catch (e) {}
      window.__camSamples.push({ t: Math.round(performance.now()), r, phi,
        open: document.querySelector('#detailView').classList.contains('open') });
    }, 70);
    return true;
  })()`);
  await new Promise(r => setTimeout(r, 400));
  await snap('cam_dive_start');
  await new Promise(r => setTimeout(r, 1500));
  await evaluate(`clearInterval(window.__camTimer); true`);
  await snap('cam_dive_end');
  const samples = await evaluate(`window.__camSamples`);
  const radii = samples.filter(s => s.r != null).map(s => s.r);
  const pts = samples.filter((_, i) => i % 2 === 0);
  let rises = 0;
  for (let i = 1; i < radii.length; i++) if (radii[i] > radii[i - 1] + 3) rises++;
  console.log(JSON.stringify({
    firstR: radii[0], lastR: radii[radii.length - 1],
    minR: Math.min(...radii), maxR: Math.max(...radii),
    rises, points: pts
  }, null, 2));
  ws.close();
}
main().catch(e => { console.error(e); process.exit(1); });
