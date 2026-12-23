// 展示端性能采样：无头 Edge 打开页面，采集静止 / 拖拽 / 详情 三阶段 FPS、绘制耗时、瓦片缓存与内存
// 用法: node tools/perf_display.mjs [url]
import { spawn } from 'child_process';
const url = process.argv[2] || 'file:///E:/PY/管道建模工具/index.html';
const port = 9600 + Math.floor(Math.random() * 80);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const userDir = 'E:/PY/管道建模工具/.screenshots/_edge_profile_' + port;
const proc = spawn(EDGE, ['--headless=new', '--no-first-run', '--disable-extensions', '--enable-precise-memory-info',
  '--remote-debugging-port=' + port, '--user-data-dir=' + userDir, '--window-size=1600,900', 'about:blank'], { stdio: 'ignore' });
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
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  // 等待启动预加载与加载界面淡出完成（无头环境较慢，最多等 30s）
  for (let i = 0; i < 120; i++) {
    const ok = await ev("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && !document.getElementById('bootScreen'))");
    if (ok) break;
    await sleep(250);
  }
  await sleep(2000); // 开场总览动画结束
  const nav = await ev("(()=>{const n=performance.getEntriesByType('navigation')[0]||{};return {dcl:Math.round(n.domContentLoadedEventEnd||0),load:Math.round(n.loadEventEnd||0)}})()");

  async function sample(label, ms) {
    const t0 = Date.now(); const acc = [];
    while (Date.now() - t0 < ms) {
      const p = await ev("window.__dtApp && window.__dtApp.perf ? JSON.stringify(window.__dtApp.perf()) : ''");
      if (p) acc.push(JSON.parse(p));
      await sleep(250);
    }
    const avg = k => +(acc.reduce((a, x) => a + (x[k] || 0), 0) / acc.length).toFixed(1);
    const last = acc[acc.length - 1] || {};
    return { label, fps: avg('fps'), drawMs: avg('ms'), tiles: last.tiles, hillTiles: last.hillTiles, memMB: last.memMB, zoom: last.zoom };
  }

  const idle = await sample('静止（总览）', 3500);

  // 模拟拖拽：在画布中心按下并来回拖动 2.4s
  await ev(`(()=>{const c=document.querySelector('#mapCanvas');const r=c.getBoundingClientRect();const cx=r.left+r.width/2,cy=r.top+r.height/2;c.dispatchEvent(new PointerEvent('pointerdown',{clientX:cx,clientY:cy,pointerId:1,bubbles:true}));window.__dragT=setInterval(()=>{window.__dragI=(window.__dragI||0)+1;const dx=Math.sin(window.__dragI/6)*160,dy=Math.cos(window.__dragI/9)*70;c.dispatchEvent(new PointerEvent('pointermove',{clientX:cx+dx,clientY:cy+dy,pointerId:1,bubbles:true}));},16);})()`);
  const dragging = await sample('拖拽（总览）', 2400);
  await ev(`(()=>{clearInterval(window.__dragT);const c=document.querySelector('#mapCanvas');const r=c.getBoundingClientRect();c.dispatchEvent(new PointerEvent('pointerup',{clientX:r.left+r.width/2,clientY:r.top+r.height/2,pointerId:1,bubbles:true}));})()`);
  await sleep(1500);

  // 进入详情（含三维 iframe）
  await ev("document.querySelector('.st-item').click()");
  await sleep(8000);
  const detail = await sample('详情（三维模型）', 3000);
  const dperf = await ev("JSON.stringify(window.__dtPerf ? window.__dtPerf() : {})");

  console.log(JSON.stringify({ nav, idle, dragging, detail, detailPerf: JSON.parse(dperf || '{}') }, null, 2));
  ws.close(); proc.kill(); process.exit(0);
}
main().catch(e => { console.error(e); proc.kill(); process.exit(1); });
