// 验收“先拉近底图、再出现站点模型”的进站转场（CDP，无第三方依赖）
const port = 9333;
const url = process.argv[2] || 'http://127.0.0.1:8905/index.html';
const outDir = 'E:/PY/管道建模工具/.screenshots';
import fs from 'node:fs';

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
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`${outDir}/${name}.png`, Buffer.from(r.data, 'base64'));
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await new Promise(r => setTimeout(r, 2200));

  const before = await evaluate(`({ zoom: window.__dbgZoom ? window.__dbgZoom() : null, open: document.querySelector('#detailView').classList.contains('open') })`);
  await evaluate(`document.querySelector(".st-item[data-id='pj']").dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))`);
  await new Promise(r => setTimeout(r, 250));
  await evaluate(`document.querySelector(".st-item[data-id='pj']").click()`);
  await new Promise(r => setTimeout(r, 520));
  const mid = await evaluate(`({ open: document.querySelector('#detailView').classList.contains('open'), diving: document.querySelector('#mapView').classList.contains('diving') })`);
  await snap('dive_mid');
  await new Promise(r => setTimeout(r, 900));
  const done = await evaluate(`({ open: document.querySelector('#detailView').classList.contains('open'), name: document.querySelector('#dtName').textContent, frame: document.querySelector('#modelFrame').contentDocument?.querySelector('#vhName')?.textContent })`);
  await snap('dive_done');
  console.log(JSON.stringify({ before, mid, done }, null, 2));
  ws.close();
}
main().catch(e => { console.error(e); process.exit(1); });
