// 采样俯冲过程中站点图标屏幕位置，验证其单调移向屏幕中心（无“先甩远再归位”）
import fs from 'node:fs';
const port = 9333;
const url = process.argv[2] || 'http://127.0.0.1:8906/index.html';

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
  await new Promise(r => setTimeout(r, 2200));

  // 安装采样器：点击后每帧记录图标到中心的距离
  await evaluate(`(() => {
    window.__samples = [];
    const el = document.querySelector(".st-item[data-id='pj']");
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    el.click();
    window.__sampleTimer = setInterval(() => {
      const d = window.__mapDbg('pj');
      if (d && d.sx != null) window.__samples.push({ t: Math.round(performance.now()),
        dist: Math.round(Math.hypot(d.sx - d.cx, d.sy - d.cy)), zoom: +d.zoom.toFixed(2),
        open: document.querySelector('#detailView').classList.contains('open') });
    }, 70);
    return true;
  })()`);
  await new Promise(r => setTimeout(r, 500));
  await snap('icon_mid');
  await new Promise(r => setTimeout(r, 1000));
  await evaluate(`clearInterval(window.__sampleTimer); true`);
  const samples = await evaluate(`window.__samples`);
  const dists = samples.map(s => s.dist);
  // 抽样打印（每 2 帧一个点）
  const pts = samples.filter((_, i) => i % 2 === 0);
  let rises = 0;
  for (let i = 1; i < dists.length; i++) if (dists[i] > dists[i - 1] + 6) rises++;
  console.log(JSON.stringify({
    first: samples[0], last: samples[samples.length - 1],
    firstDist: dists[0], minDist: Math.min(...dists), lastDist: dists[dists.length - 1],
    bigRises: rises, points: pts
  }, null, 2));
  await snap('icon_done');
  ws.close();
}
main().catch(e => { console.error(e); process.exit(1); });
