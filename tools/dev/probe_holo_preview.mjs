// 回归探针：观察进站（冷/热）后骨架屏已收起时，查看器是否仍残留点云预览/全息粒子
// 重点覆盖：点击时目标站正在后台预构建 → 构建完成走缓存分支切站，点云预览必须随短版全息淡出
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
const STATIONS = (arg('stations', 'pj,zx,wz')).split(',').filter(Boolean);
const OUTDIR = path.join(ROOT, 'artifacts', 'probe_holo');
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-holo-probe-'));
  proc = spawn(electronPath, ['.', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile], { cwd: ROOT, env, stdio: 'ignore' });
  proc._profile = profile;
  let tabs = null;
  for (let i = 0; i < 80; i++) {
    try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs && tabs.some(t => t.type === 'page' && /index\.html/.test(t.url || ''))) break; } catch (e) {}
    await sleep(500);
  }
  const tab = (tabs || []).find(t => t.type === 'page' && /index\.html/.test(t.url || ''));
  if (!tab) throw new Error('no page target');
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('ws connect timeout')), 12000); ws.onopen = () => { clearTimeout(t); res(); }; ws.onerror = () => { clearTimeout(t); rej(new Error('ws fail')); }; });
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
  const h = JSON.parse(await ev("JSON.stringify({open:window.__dtApp.isDetailOpen(),scene:document.body.dataset.scene||'',skelHidden:document.getElementById('stageSkel').classList.contains('hide'),skelPct:(document.getElementById('skelPct')||{}).textContent||'',pct:document.getElementById('skelPct')?document.getElementById('skelPct').textContent:''})"));
  const w = await wvEval("JSON.stringify((function(){var g=(window.PF&&PF.getViewState)?PF.getViewState():null;var hs=(window.PF&&PF.pfPreviewState)?PF.pfPreviewState():null;var qi=(typeof window.__pfQualityInfo==='function')?window.__pfQualityInfo():null;return {cur:window.__pfCurrentStation||null,pend:window.__pfPendingStation||'',holoOn:window.__pfHolo?window.__pfHolo.on:null,phase:window.__pfHolo?window.__pfHolo.phase:null,reveal:window.__pfHolo?window.__pfHolo.reveal:null,solid:window.__pfHolo?window.__pfHolo.solid:null,holoFlag:qi?qi.holo:null,paused:qi?qi.paused:null,running:qi?qi.running:null,prev:hs,holoView:g?g.holo:null,pv:g?g.preview:null,pvShownFor:window.__pfPreviewShownFor||''};})())");
  return { h, w };
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 75 });
  if (r && r.result && r.result.data) { const f = path.join(OUTDIR, name + '.jpg'); fs.writeFileSync(f, Buffer.from(r.result.data, 'base64')); return f; }
}

async function run(station, tag) {
  const t0 = now();
  const runRec = { station, tag, samples: [], shots: [] };
  await ev(`window.__dtApp.gotoStation(${JSON.stringify(station)})`);
  let skelHideAt = null, doneAt = null, shotTaken = 0;
  const marks = [0, 300, 800, 1500, 2500, 4000, 6000];
  for (let i = 0; i < 500; i++) {
    const s = await sample();
    const t = now() - t0;
    runRec.samples.push({ t, ...s });
    if (skelHideAt === null && s.h.skelHidden) {
      skelHideAt = t;
      log(`[${tag}:${station}] skel hidden @${t}ms  wv=${JSON.stringify(s.w)}`);
      runRec.shots.push(await shot(`${tag}-${station}-skelhide`));
    }
    if (skelHideAt !== null) {
      const since = t - skelHideAt;
      if (shotTaken < marks.length && since >= marks[shotTaken]) {
        const w = s.w || {};
        const busy = w.holoOn || (w.prev && w.prev.active && w.prev.target > 0);
        log(`[${tag}:${station}] +${since}ms after skel: holo=${w.holoOn}/${w.phase} prev=${JSON.stringify(w.prev)} paused=${w.paused} run=${w.running} cur=${w.cur} pend=${w.pend}`);
        runRec.shots.push(await shot(`${tag}-${station}-h+${since}`));
        shotTaken++;
      }
      if (since > (marks[marks.length - 1] + 500)) break;
    }
    if (t > 40000) break;
    await sleep(100);
  }
  runRec.skelHideMs = skelHideAt;
  out.runs.push(runRec);
  log(`[${tag}:${station}] DONE skelHide=${skelHideAt}`);
}

async function back() {
  await ev('window.__dtApp.closeDetail()');
  for (let i = 0; i < 80; i++) { const open = await ev('window.__dtApp.isDetailOpen()'); if (!open) break; await sleep(120); }
  await sleep(1000);
}

try {
  await boot();
  for (const id of STATIONS) {
    await run(id, 'cold');
    await back();
    await run(id, 'warm');
    await back();
  }
  await sleep(500);
  log('OK');
} catch (e) {
  log('ERR', (e && e.stack) || e);
} finally {
  try { fs.writeFileSync(path.join(OUTDIR, 'state.json'), JSON.stringify(out, null, 1)); } catch (e) {}
  try { if (ws) ws.close(); } catch (e) {}
  try { if (proc) proc.kill(); } catch (e) {}
  try { if (proc && proc._profile) fs.rmSync(proc._profile, { recursive: true, force: true }); } catch (e) {}
  await sleep(500);
  process.exit(0);
}
