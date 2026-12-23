// 一次性只读探针：读取查看器 renderer.info / 帧率 / 连续切站资源计数（不修改业务代码）
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const url = 'file:///E:/PY/管道建模工具/index.html';
const port = 9700 + Math.floor(Math.random() * 60);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = path.join(os.tmpdir(), 'gt_probe_viewer_' + port);
const proc = spawn(EDGE, ['--headless=new', '--no-first-run', '--disable-extensions', '--allow-file-access-from-files',
  '--enable-precise-memory-info', '--remote-debugging-port=' + port, '--user-data-dir=' + profile,
  '--window-size=1600,900', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const tabs = await (async () => { for (let i = 0; i < 40; i++) { try { return await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch (e) { await sleep(300); } } })();
const page = tabs.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pending = new Map(); const errs = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; } if (m.method === 'Runtime.exceptionThrown') errs.push('EXC ' + (m.params.exceptionDetails.text || '')); };
const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result && r.result.exceptionDetails) return { __err: String(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || r.result.exceptionDetails.text) }; return r.result && r.result.result ? r.result.result.value : undefined; };

await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
for (let i = 0; i < 140; i++) {
  const ok = await ev("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && window.__dtApp.viewerReady && window.__dtApp.viewerReady())");
  if (ok === true) break;
  await sleep(250);
}
await sleep(1500);

const SNAP = `(()=>{try{
  const f=document.getElementById('modelFrame'); const w=f&&f.contentWindow; const PF=w&&w.PF;
  if(!PF||!PF.renderer) return JSON.stringify({err:'no PF/renderer', tag:(f&&f.tagName)});
  const info=PF.renderer.info; const gl=PF.renderer.getContext(); let gpu='';
  try{const ext=gl.getExtension('WEBGL_debug_renderer_info'); gpu=ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);}catch(e){}
  return JSON.stringify({calls:info.render.calls,tris:info.render.triangles,points:info.render.points,lines:info.render.lines,geos:info.memory.geometries,texs:info.memory.textures,programs:(info.programs||[]).length,
    canvas:[PF.renderer.domElement.width,PF.renderer.domElement.height],dpr:Math.round(PF.renderer.getPixelRatio()*100)/100,gpu:gpu,
    heap:performance.memory?Math.round(performance.memory.usedJSHeapSize/1048576):null,heapMax:performance.memory?Math.round(performance.memory.jsHeapSizeLimit/1048576):null,
    ready:!!w.__pfViewerReady,station:w.__pfCurrentStation||null});
}catch(e){return JSON.stringify({err:String(e&&e.message||e)});}})()`;

const FPS = `(async()=>{const w=document.getElementById('modelFrame').contentWindow; return await new Promise(res=>{let n=0;const t0=performance.now();function step(t){n++;if(t-t0<2000)w.requestAnimationFrame(step);else res(Math.round(n/((t-t0)/1000)*10)/10);}w.requestAnimationFrame(step);});})()`;

const out = { env: {}, before: null, fpsIdle: null, switches: [], final: null };
out.env = JSON.parse(await ev("JSON.stringify({ua:navigator.userAgent,w:innerWidth,h:innerHeight,dpr:devicePixelRatio})"));
out.before = JSON.parse(await ev(SNAP));
out.fpsIdle = await ev(FPS);

const seq = ['dk', 'pj', 'zx'];
for (const sid of seq) {
  const t0 = Date.now();
  await ev(`window.__dtApp.gotoStation(${JSON.stringify(sid)})`);
  let ready = false;
  for (let i = 0; i < 100; i++) {
    const st = await ev(`(function(){try{var w=document.getElementById('modelFrame').contentWindow;return JSON.stringify({s:w.__pfCurrentStation||window.__dtApp.currentStation()||null,open:window.__dtApp.isDetailOpen()});}catch(e){return '{}';}})()`);
    try { const o = JSON.parse(st); if (o.s === sid && o.open) { ready = true; break; } } catch (e) {}
    await sleep(250);
  }
  await sleep(1200);
  const sw = JSON.parse(await ev(SNAP));
  sw.id = sid; sw.ms = Date.now() - t0; sw.reached = ready;
  sw.fps = await ev(FPS);
  out.switches.push(sw);
}
out.final = JSON.parse(await ev(SNAP));
out.errs = errs.slice(0, 5);
console.log(JSON.stringify(out, null, 1));
try { proc.kill(); } catch (e) {}
process.exit(0);
