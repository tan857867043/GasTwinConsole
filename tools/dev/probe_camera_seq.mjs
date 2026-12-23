// 相机时序探针：逐站记录 overview / finalView / cam / userMoved / holo 阶段，定位首站正常、后续站异常
import { spawn } from 'child_process';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const electronPath = require('electron');
const PORT = 9400 + Math.floor(Math.random() * 100);
const arg = (k, d) => { const a = process.argv.find(x => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const STATIONS = (arg('stations', 'dk,pj,zx,wz')).split(',').filter(Boolean);
const OUTDIR = path.join(ROOT, 'artifacts', 'probe_camera');
fs.mkdirSync(OUTDIR, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => Date.now();

const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;

let proc = null, ws = null, msgId = 0; const pending = new Map();
let send, ev, wvEval;
const log = (...a) => console.log(...a);
const out = { at: new Date().toISOString(), runs: [] };

async function boot() {
  // 独立 userData：用户可能正开着交付版 exe，避免单实例锁把探针挤掉（也不碰用户进程）
  const udir = fs.mkdtempSync(path.join(os.tmpdir(), 'dt-cam-'));
  proc = spawn(electronPath, ['.', '--remote-debugging-port=' + PORT, '--user-data-dir=' + udir], { cwd: ROOT, env, stdio: 'ignore' });
  let tabs = null;
  for (let i = 0; i < 80; i++) {
    try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs && tabs.some(t => t.type === 'page' && /index\.html/.test(t.url || ''))) break; } catch (e) {}
    await sleep(500);
  }
  const tab = (tabs || []).find(t => t.type === 'page' && /index\.html/.test(t.url || ''));
  if (!tab) throw new Error('no page target');
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws fail')); });
  ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (err) { return; } if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  send = (method, params = {}) => new Promise((res, rej) => { const n = ++msgId; pending.set(n, msg => msg.error ? rej(new Error(method + ':' + JSON.stringify(msg.error))) : res(msg)); ws.send(JSON.stringify({ id: n, method, params })); });
  ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    const res = r.result || {};
    if (res.exceptionDetails) return { __err: String((res.exceptionDetails.exception && res.exceptionDetails.exception.description) || res.exceptionDetails.text) };
    return res.result ? res.result.value : undefined;
  };
  await send('Runtime.enable'); await send('Page.enable');
  for (let i = 0; i < 200; i++) {
    const ok = await ev("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && window.__dtApp.viewerReady && window.__dtApp.viewerReady())");
    if (ok === true) break;
    await sleep(250);
  }
  wvEval = async code => {
    const raw = await ev(`(async function(){try{var el=document.getElementById('modelFrame');if(!el||!el.executeJavaScript)return JSON.stringify({err:'no-wv'});var r=await el.executeJavaScript(${JSON.stringify(code)});return (typeof r==='string')?r:JSON.stringify(r);}catch(e){return JSON.stringify({err:String((e&&e.message)||e)});}})()`);
    if (raw && raw.__err) return { err: raw.__err };
    try { return JSON.parse(raw); } catch (e) { return { err: String(raw).slice(0, 200) }; }
  };
}

async function sample() {
  const h = JSON.parse(await ev("JSON.stringify({open:window.__dtApp.isDetailOpen(),scene:document.body.dataset.scene||'',skelHidden:document.getElementById('stageSkel').classList.contains('hide'),pct:(document.getElementById('skelPct')||{}).textContent||''})"));
  const w = await wvEval("JSON.stringify((function(){var g=(window.PF&&PF.getViewState)?PF.getViewState():null;var hs=(window.PF&&PF.pfPreviewState)?PF.pfPreviewState():null;var sid=g?g.stationId:null;var ui=(window.__pfSiteUi&&sid)?window.__pfSiteUi[sid]:null;var rec=(window.PF_STATIONS&&sid)?window.PF_STATIONS[sid]:null;return {cur:window.__pfCurrentStation||null,pend:window.__pfPendingStation||'',holo:window.__pfHolo?window.__pfHolo.phase:'off',prev:hs,view:g,siteCam:(ui&&ui.siteCam)||(rec&&rec.ui&&rec.ui.siteCam)||null,aspect:window.PF&&PF.camera?+PF.camera.aspect.toFixed(3):null,size:window.PF&&PF.renderer?PF.renderer.domElement.width+'x'+PF.renderer.domElement.height:null};})())");
  return { h, w };
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 72 });
  if (r && r.result && r.result.data) { const f = path.join(OUTDIR, name + '.jpg'); fs.writeFileSync(f, Buffer.from(r.result.data, 'base64')); return f; }
}
function brief(s) {
  const v = s.w && s.w.view, p = s.w && s.w.prev;
  return { t: s.t, skel: s.h.skelHidden, open: s.h.open, cur: s.w && s.w.cur, pend: s.w && s.w.pend,
    holo: s.w && s.w.holo, siteCam: s.w && s.w.siteCam,
    overview: v && v.overview, final: v && v.finalView, cam: v && v.cam,
    inOv: v && v.inOverview, um: v && v.userMoved, aa: v && v.autoAdvance, adv: v && v.advancing,
    prev: p && { a: p.active, o: +p.opacity.toFixed(2), um: p.userMoved },
    aspect: s.w && s.w.aspect, size: s.w && s.w.size };
}
async function run(station, tag) {
  const t0 = now();
  const rec = { station, tag, samples: [], shots: [] };
  await ev(`window.__dtApp.gotoStation(${JSON.stringify(station)})`);
  let skelHideAt = null, shotTaken = 0;
  const marks = [0, 600, 1500, 2600, 4200];
  for (let i = 0; i < 450; i++) {
    const s = await sample();
    const t = now() - t0;
    const b = brief({ t, ...s });
    rec.samples.push(b);
    if (skelHideAt === null && s.h.skelHidden) skelHideAt = t;
    if (skelHideAt !== null) {
      const since = t - skelHideAt;
      if (shotTaken < marks.length && since >= marks[shotTaken]) {
        rec.shots.push(await shot(`${tag}-${station}-h+${since}`));
        shotTaken++;
      }
      if (since > 4500) break;
    }
    if (t > 40000) break;
    await sleep(100);
  }
  rec.skelHideMs = skelHideAt;
  out.runs.push(rec);
  const sc = rec.samples.find(x => x.siteCam)?.siteCam;
  log(`[${tag}:${station}] skelHide=${skelHideAt} siteCam=${JSON.stringify(sc)} first=${JSON.stringify(rec.samples[0])} last=${JSON.stringify(rec.samples[rec.samples.length-1])}`);
}
async function back() {
  await ev('window.__dtApp.closeDetail()');
  for (let i = 0; i < 80; i++) { const open = await ev('window.__dtApp.isDetailOpen()'); if (!open) break; await sleep(120); }
  await sleep(900);
}
// 复现「上一站手动调过镜头 → 点击后台预构建中的下一站」：验证 userMoved 不跨站继承、
// 加载期初始机位立刻切到目标站 overview（修复前会一直沿用上一站 cam，且 autoAdvance=false）
async function leakCase() {
  const first = STATIONS[0];
  await ev(`window.__dtApp.gotoStation(${JSON.stringify(first)})`);
  for (let i = 0; i < 160; i++) {
    const ok = await ev(`window.__dtApp.isDetailOpen() && document.body.dataset.scene===${JSON.stringify(first)} && document.getElementById('stageSkel').classList.contains('hide')`);
    if (ok) break;
    await sleep(250);
  }
  await sleep(2400);
  await wvEval('PF.markUserMoved(); true');
  log(`[leak] marked userMoved on ${first}`);
  await back();
  let target = '';
  for (let i = 0; i < 200; i++) {
    const s = await sample();
    const p = s.w && s.w.view && s.w.view.preloading;
    if (p && p !== first) { target = p; break; }
    await sleep(100);
  }
  log(`[leak] preloading target=${target}`);
  if (!target) return;
  await ev(`window.__dtApp.gotoStation(${JSON.stringify(target)})`);
  // 等查看器真正收到切换指令（后台预加载阶段 view.preloading 也可能等于 target，不能用它判定）：
  // 以宿主详情已打开且目标站进入 pending/current 为准，避免首帧采在旧站状态上产生假阳性
  for (let i = 0; i < 120; i++) {
    const s = await sample();
    const v = s.w && s.w.view;
    if (s.h.open && ((v && v.cur === target) || s.w.cur === target || s.w.pend === target || (v && v.stationId === target))) break;
    await sleep(50);
  }
  const rec = { station: target, tag: 'leak', samples: [], shots: [] };
  for (let i = 0; i < 8; i++) {
    const s = await sample();
    rec.samples.push(brief({ t: i * 350, ...s }));
    await sleep(350);
  }
  out.runs.push(rec);
  const b = rec.samples[0];
  const ok = b && !b.um && b.aa && b.cam && b.overview &&
    Math.abs(b.cam.theta - b.overview.theta) < 0.01 && Math.abs(b.cam.radius - b.overview.radius) < 0.5;
  log(`[leak] ${ok ? 'PASS' : 'FAIL'} first=${JSON.stringify(b)}`);
}

try {
  await boot();
  if (arg('leak', '0') === '1') await leakCase();
  else for (const id of STATIONS) { await run(id, 'cold'); await back(); await run(id, 'warm'); await back(); }
  log('OK');
} catch (e) { log('ERR', (e && e.stack) || e); }
finally {
  try { fs.writeFileSync(path.join(OUTDIR, 'state.json'), JSON.stringify(out, null, 1)); } catch (e) {}
  try { if (ws) ws.close(); } catch (e) {}
  try { if (proc) proc.kill(); } catch (e) {}
  await sleep(500);
  process.exit(0);
}
