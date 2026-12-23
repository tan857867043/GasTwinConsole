// 诊断脚本：采集启动与交互期间的长任务 / 掉帧 / 关键时间点
import { spawn } from 'child_process';
const url = process.argv[2] || 'file:///E:/PY/管道建模工具/index.html';
const port = 9600 + Math.floor(Math.random() * 80);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const userDir = 'E:/PY/管道建模工具/.screenshots/_edge_profile_' + port;
const proc = spawn(EDGE, ['--headless=new', '--no-first-run', '--disable-extensions',
  '--remote-debugging-port=' + port, '--user-data-dir=' + userDir, '--window-size=1600,900', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  let tabs;
  for (let i = 0; i < 40; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch (e) { await sleep(300); } }
  const page = tabs.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map(); const logs = [];
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method === 'Runtime.consoleAPICalled') { logs.push(m.params.type + ': ' + m.params.args.map(a => a.value || a.description || '').join(' ')); } else if (m.method === 'Runtime.exceptionThrown') { logs.push('EXC: ' + (m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || m.params.exceptionDetails.text)); } };
  const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result && r.result.exceptionDetails) return 'ERR:' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description); return r.result && r.result.result ? r.result.result.value : undefined; };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (function(){
      var J = window.__jank = { rafGaps: [], longTasks: [], fps: [] };
      try { new PerformanceObserver(function(list){ list.getEntries().forEach(function(e){ J.longTasks.push({ t: Math.round(e.startTime), d: Math.round(e.duration) }); }); }).observe({ entryTypes: ['longtask'] }); } catch(e) {}
      var last = 0, frames = 0, secStart = performance.now();
      function loop(now){ requestAnimationFrame(loop); frames++;
        if (last && now - last > 34) J.rafGaps.push({ t: Math.round(now), gap: Math.round(now - last) });
        last = now;
        if (now - secStart >= 1000) { J.fps.push({ t: Math.round(now), f: frames }); frames = 0; secStart = now; }
      }
      requestAnimationFrame(loop);
    })();
  ` });
  await send('Page.navigate', { url });
  let bootMs = 0;
  for (let i = 0; i < 100; i++) {
    await sleep(300);
    const st = await ev("JSON.stringify({done: !!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone()), gone: !document.getElementById('bootScreen')})");
    if (st && JSON.parse(st).done && JSON.parse(st).gone) { bootMs = await ev('Math.round(performance.now())'); break; }
  }
  await sleep(2200); // 开场动画结束
  const boot = JSON.parse(await ev(`JSON.stringify({
    nav: (function(){var n=performance.getEntriesByType('navigation')[0]||{};return {dcl:Math.round(n.domContentLoadedEventEnd||0),load:Math.round(n.loadEventEnd||0),resp:Math.round(n.responseEnd||0)}})(),
    paints: performance.getEntriesByType('paint').map(function(p){return {n:p.name,t:Math.round(p.startTime)}}),
    jank: window.__jank, perf: window.__dtApp.perf()
  })`));
  boot.bootMs = bootMs;
  await ev(`(function(){ var J=window.__jank; J.rafGaps.length=0; J.longTasks.length=0; J.fps.length=0; })()`);
  // 拖拽 + 滚轮缩放
  await ev(`(function(){var c=document.querySelector('#mapCanvas');var r=c.getBoundingClientRect();var cx=r.left+r.width/2,cy=r.top+r.height/2;window.__wt=setInterval(function(){c.dispatchEvent(new WheelEvent('wheel',{deltaY:(window.__wi=(window.__wi||0)+1)%3===0?120:-120,clientX:cx,clientY:cy,bubbles:true,cancelable:true}));},70);})()`);
  await sleep(2400);
  await ev(`clearInterval(window.__wt)`);
  await sleep(700);
  const zoomJank = JSON.parse(await ev(`JSON.stringify({ rafGaps: window.__jank.rafGaps, longTasks: window.__jank.longTasks, fps: window.__jank.fps, perf: window.__dtApp.perf() })`));
  await ev("document.querySelector('#fitBtn').click()");
  await sleep(1800);
  await ev(`(function(){ var J=window.__jank; J.rafGaps.length=0; J.longTasks.length=0; J.fps.length=0; })()`);
  // 进入详情（第一站，已预载场景）
  await ev("window.__clickT=Math.round(performance.now());document.querySelectorAll('.st-item')[2].click()");
  await sleep(4500);
  const detailJank = JSON.parse(await ev(`JSON.stringify({ clickT: window.__clickT, rafGaps: window.__jank.rafGaps, longTasks: window.__jank.longTasks, fps: window.__jank.fps, perf: window.__dtApp.perf(), skel: !document.getElementById('stageSkel').classList.contains('hide') })`));
  await ev(`(function(){ var J=window.__jank; J.rafGaps.length=0; J.longTasks.length=0; J.fps.length=0; })()`);
  // 详情内切站（需重建三维场景）
  await ev("document.querySelector('#dtNext').click()");
  await sleep(3200);
  const switchJank = JSON.parse(await ev(`JSON.stringify({ rafGaps: window.__jank.rafGaps, longTasks: window.__jank.longTasks, fps: window.__jank.fps, skel: !document.getElementById('stageSkel').classList.contains('hide') })`));
  console.log(JSON.stringify({ boot, zoomJank, detailJank, switchJank, logs: logs.slice(0, 10) }, null, 1));
  ws.close(); proc.kill(); process.exit(0);
}
main().catch(e => { console.error(e); proc.kill(); process.exit(1); });
