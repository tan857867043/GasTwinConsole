// 探查山海鲸云托管真实大屏的 UI 实现：等待加载 → 截图 → dump DOM/图片/CSS/网络资源
import { spawn } from 'child_process';
import fs from 'fs';
const url = 'https://hosting.shanhaibi.com/p3je1jpgv90o/';
const port = 9470 + Math.floor(Math.random() * 40);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const userDir = 'E:/PY/管道建模工具/.screenshots/_edge_shb_' + port;
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu-sandbox', '--no-first-run', '--disable-extensions',
  '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
  '--remote-debugging-port=' + port, '--user-data-dir=' + userDir, '--window-size=1600,900', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  let tabs;
  for (let i = 0; i < 40; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch (e) { await sleep(300); } }
  const page = tabs.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map(); const reqs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Network.responseReceived') { const u = m.params.response.url; reqs.push({ t: m.params.type, u, status: m.params.response.status }); }
  };
  const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return r.result && r.result.result && r.result.result.value; };
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  for (let t = 0; t < 6; t++) {
    await sleep(5000);
    const st = await ev(`({title:document.title, imgs:document.querySelectorAll('img').length, canvases:document.querySelectorAll('canvas').length, inner:document.body.innerText.slice(0,200)})`);
    console.log('t=' + ((t + 1) * 5) + 's', JSON.stringify(st));
  }
  const dump = await ev(`(function(){
    var out={title:document.title, html:document.documentElement.outerHTML.slice(0,6000)};
    out.imgs=[...document.querySelectorAll('img')].map(i=>({src:i.src,cls:i.className,w:i.naturalWidth,h:i.naturalHeight}));
    out.bgs=[...document.querySelectorAll('*')].map(e=>getComputedStyle(e).backgroundImage).filter(v=>v&&v!=='none').slice(0,60);
    out.svgs=document.querySelectorAll('svg').length;
    out.canvases=[...document.querySelectorAll('canvas')].map(c=>({w:c.width,h:c.height,cls:c.className}));
    out.iframes=[...document.querySelectorAll('iframe')].map(f=>f.src);
    return out;
  })()`);
  fs.writeFileSync('.screenshots/_shb_dump.json', JSON.stringify(dump, null, 2));
  fs.writeFileSync('.screenshots/_shb_reqs.json', JSON.stringify(reqs, null, 2));
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync('.screenshots/_shb_hosting2.png', Buffer.from(shot.result.data, 'base64'));
  console.log('saved dump, reqs(' + reqs.length + '), screenshot');
  ws.close(); proc.kill(); process.exit(0);
}
main().catch(e => { console.error(e); proc.kill(); process.exit(1); });