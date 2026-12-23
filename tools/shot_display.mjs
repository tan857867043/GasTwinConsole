// 截图展示端：用无头 Edge 打开指定 URL，等页面稳定后截图
// 用法: node tools/shot_display.mjs <url> <out.png> [w] [h] [waitMs] [evalJs]
import { spawn } from 'child_process';
import fs from 'fs';
const url = process.argv[2] || 'file:///E:/PY/管道建模工具/index.html';
const out = process.argv[3] || '.screenshots/display.png';
const w = Number(process.argv[4] || 1600), h = Number(process.argv[5] || 900);
const waitMs = Number(process.argv[6] || 6000);
const evalJs = process.argv[7] || '';
const port = 9400 + Math.floor(Math.random() * 80);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const userDir = 'E:/PY/管道建模工具/.screenshots/_edge_profile_' + port;
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu-sandbox', '--no-first-run', '--disable-extensions',
  '--remote-debugging-port=' + port, '--user-data-dir=' + userDir, '--window-size=' + w + ',' + h, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  let tabs;
  for (let i = 0; i < 40; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch (e) { await sleep(300); } }
  const page = tabs.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(waitMs);
  if (evalJs) {
    const r = await send('Runtime.evaluate', { expression: evalJs, awaitPromise: true, returnByValue: true });
    console.log('eval:', JSON.stringify(r.result && r.result.result && r.result.result.value));
    await sleep(Number(process.argv[8]||2500));
  }
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log('saved', out, fs.statSync(out).size);
  ws.close(); proc.kill();
  process.exit(0);
}
main().catch(e => { console.error(e); proc.kill(); process.exit(1); });
