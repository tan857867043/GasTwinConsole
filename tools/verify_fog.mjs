// 打开站场 viewer，触发进站俯冲后截图，用于确认雾浓度视觉效果
import fs from 'node:fs';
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
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await new Promise(r => setTimeout(r, 3000));
  // viewer 页面给自己发 dive 指令，触发俯冲到最终视角
  await evaluate(`window.postMessage({type:'pf-viewer-dive',dur:900},'*'); true`);
  await new Promise(r => setTimeout(r, 1200));
  const info = await evaluate(`({ radius: window.PF ? +window.PF.cam.radius.toFixed(1) : 'n/a', name: document.querySelector('#vhName')?.textContent })`);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('E:/PY/管道建模工具/.screenshots/fog_fixed.png', Buffer.from(r.data, 'base64'));
  console.log(JSON.stringify(info));
  ws.close();
}
main().catch(e => { console.error(e); process.exit(1); });
