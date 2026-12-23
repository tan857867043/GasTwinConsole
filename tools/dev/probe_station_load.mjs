// 站场模型加载稳定性探针（Electron + CDP）：记录每次进站的加载阶段耗时、模型来源、是否回退演示场景。
// 用法：node tools/dev/probe_station_load.mjs [--rounds=2] [--out=artifacts/_probe_station_load.json]
// 说明：用真实 Electron 主进程（走 gt-res:// Content 资源包），不修改应用代码，
// 通过页面公开 API __dtApp.gotoStation/closeDetail 驱动，通过 webview.executeJavaScript 读查看器状态。
import { spawn } from 'child_process';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const electronPath = require('electron');
const PORT = 9300 + Math.floor(Math.random() * 200);
const arg = (k, d) => { const a = process.argv.find(x => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const ROUNDS = +arg('rounds', 2);
const OUT = arg('out', path.join(ROOT, 'artifacts', '_probe_station_load.json'));
const STATION_ALL = ['dk', 'nb', 'pj', 'zx', 'wz', 'wzp'];
const STATIONS = (arg('stations', '') || '').split(',').map(s => s.trim()).filter(Boolean);
if (!STATIONS.length) STATIONS.push(...STATION_ALL);
const SKIP_PRELOAD_WAIT = process.argv.includes('--skip-preload-wait');
const VISIT_TIMEOUT = +arg('visit-timeout', 32000);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => Date.now();

const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;

let proc = null, ws = null;
const report = { ok: false, rounds: ROUNDS, at: new Date().toISOString(), timeline: [], stations: [], errors: [], meta: {} };

function log(...a) { console.log(...a); }

const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-station-probe-'));

try {
  proc = spawn(electronPath, ['.', '--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE], { cwd: ROOT, env, stdio: 'ignore' });
  let tabs = null;
  for (let i = 0; i < 80; i++) {
    try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs && tabs.some(t => t.type === 'page' && /index\.html/.test(t.url || ''))) break; } catch (e) {}
    await sleep(500);
  }
  const pageTab = (tabs || []).find(t => t.type === 'page' && /index\.html/.test(t.url || ''));
  if (!pageTab) throw new Error('未找到 index.html 页面 target');

  ws = new WebSocket(pageTab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP WS 连接失败')); });
  let msgId = 0; const pending = new Map();
  ws.onmessage = e => {
    let m; try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++msgId;
    pending.set(n, msg => msg.error ? rej(new Error(method + ': ' + JSON.stringify(msg.error))) : res(msg));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    const res = r.result || {};
    if (res.exceptionDetails) return { __err: String((res.exceptionDetails.exception && res.exceptionDetails.exception.description) || res.exceptionDetails.text || 'eval err') };
    return res.result ? res.result.value : undefined;
  };
  await send('Runtime.enable');
  await send('Page.enable');

  // 等宿主与查看器就绪
  let ready = false;
  for (let i = 0; i < 160; i++) {
    const ok = await ev("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && window.__dtApp.viewerReady && window.__dtApp.viewerReady())");
    if (ok === true) { ready = true; break; }
    await sleep(250);
  }
  if (!ready) throw new Error('宿主/查看器 40s 内未就绪');
  report.meta.bootedAt = now();

  const wvEval = async code => {
    const raw = await ev(`(async function(){try{var el=document.getElementById('modelFrame');if(!el||!el.executeJavaScript)return JSON.stringify({err:'no-wv'});var r=await el.executeJavaScript(${JSON.stringify(code)});return (typeof r==='string')?r:JSON.stringify(r);}catch(e){return JSON.stringify({err:String((e&&e.message)||e)});}})()`);
    if (raw && raw.__err) return { err: raw.__err };
    try { return JSON.parse(raw); } catch (e) { return { err: String(raw).slice(0, 200) }; }
  };
  const hostState = async () => {
    const r = await ev("JSON.stringify({open:window.__dtApp.isDetailOpen(),scene:document.body.dataset.scene||'',cur:window.__dtApp.currentStation(),skelHidden:document.getElementById('stageSkel').classList.contains('hide'),skelRun:document.getElementById('stageSkel').classList.contains('run'),err:(window.__dtApp.viewerError&&window.__dtApp.viewerError())||null})");
    try { return JSON.parse(r); } catch (e) { return { err: String(r) }; }
  };
  const wvState = async () => {
    return await wvEval("JSON.stringify({cur:window.__pfCurrentStation||null,pend:window.__pfPendingStation||'',timing:window.__pfLoadTiming||null,src:window.__viewerSource||'',usingSaved:window.__viewerUsingSaved||'',cached:!!(window.__pfCache&&window.__pfCache[window.__pfCurrentStation]),preloadDone:!!window.__pfPreloadDone,pstate:window.__pfPreloadState||null,inc:(window.__pfIncompleteAssets&&Object.keys(window.__pfIncompleteAssets))||[],glb:window.__pfProfGlb||null,holo:(typeof window.__pfQualityInfo==='function'?window.__pfQualityInfo().holo:null),quality:(typeof window.__pfQualityInfo==='function'?(window.__pfQualityInfo().level):null),qi:(typeof window.__pfQualityInfo==='function'?window.__pfQualityInfo():null),holoInfo:(window.__pfHolo||null),loop:(window.__pfLoopInfo?window.__pfLoopInfo():null),errs:(window.__pfErrors||[]).slice(-3),cache:(window.PF&&PF.cacheStats?PF.cacheStats():null)})");
  };

  async function visit(id, round, raw) {
    const t0 = now();
    const g = await ev(`window.__dtApp.gotoStation(${JSON.stringify(id)})`);
    const clickAt = now();
    const st = { id, round, clickAt, clickDelayMs: clickAt - t0, gotoErr: (g && g.__err) || null, sceneAt: null, detailAt: null, loadedAt: null, holoAt: null, skelHideAt: null, timeout: false, lastHost: null, lastWv: null, timing: null };
    let stage = 0;
    for (let i = 0; i < 400; i++) {
      const h = await hostState();
      const w = await wvState();
      st.lastHost = h; st.lastWv = w;
      if (!st.detailAt && h.open) st.detailAt = now();
      if (!st.sceneAt && h.scene === id) st.sceneAt = now();
      if (!st.loadedAt && w && w.cur === id && w.timing && w.timing.station === id && !w.pend) { st.loadedAt = now(); st.timing = w.timing; }
      if (!st.skelHideAt && h.skelHidden) st.skelHideAt = now();
      if (!st.holoAt && w && w.holo === false && st.loadedAt) st.holoAt = now();
      if (st.sceneAt && st.loadedAt && st.holoAt && st.skelHideAt && !raw) { stage = 3; break; }
      if (st.sceneAt && st.loadedAt && st.holoAt && st.skelHideAt && raw && now() - t0 > 4000) { stage = 3; break; }
      if (now() - t0 > VISIT_TIMEOUT) { st.timeout = true; break; }
      await sleep(120);
    }
    const tEnd = now();
    st.elapsedMs = tEnd - t0;
    st.detailMs = st.detailAt ? st.detailAt - t0 : null;
    st.sceneMs = st.sceneAt ? st.sceneAt - t0 : null;
    st.loadedMs = st.loadedAt ? st.loadedAt - t0 : null;
    st.holoMs = st.holoAt ? st.holoAt - t0 : null;
    st.skelHideMs = st.skelHideAt ? st.skelHideAt - t0 : null;
    const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
    if (shot && shot.result && shot.result.data) {
      const dir = path.join(ROOT, 'artifacts', 'probe_station_load');
      fs.mkdirSync(dir, { recursive: true });
      st.shot = path.join(dir, `r${round}-${id}-${st.timeout ? 'timeout' : 'done'}.jpg`);
      fs.writeFileSync(st.shot, Buffer.from(shot.result.data, 'base64'));
    }
    log(`[r${round}] ${id}: elapsed=${st.elapsedMs}ms detail=${st.detailMs} scene=${st.sceneMs} loaded=${st.loadedMs} holo=${st.holoMs} skelHide=${st.skelHideMs} timeout=${st.timeout} src=${st.timing && st.timing.source} cache=${st.timing && st.timing.cache} build=${st.timing && st.timing.buildMs} probe=${st.timing && st.timing.probeMs} apply=${st.timing && st.timing.applyMs} warm=${st.timing && st.timing.prof && st.timing.prof.warm ? (st.timing.prof.warm.ms+'ms/'+st.timing.prof.warm.chunks+'c/peak'+st.timing.prof.warm.peakMs) : '-'} holo=${st.timing && st.timing.prof && st.timing.prof.holo ? st.timing.prof.holo.totalMs + 'ms(c' + st.timing.prof.holo.compileMs + ')' : '-'}`);
    return st;
  }
  async function back() {
    await ev('window.__dtApp.closeDetail()');
    for (let i = 0; i < 60; i++) { const h = await hostState(); if (!h.open) break; await sleep(120); }
    await sleep(900);
  }

  // 等后台预加载完成（用于区分冷/热）
  const PRELOAD_WAIT_MAX = +arg('preload-wait', 150000);
  async function waitPreload(maxMs) {
    const t0 = now(), lim = Math.min(maxMs, PRELOAD_WAIT_MAX);
    let lastLog = 0;
    while (now() - t0 < lim) {
      const w = await wvState();
      if (w && w.preloadDone) return { done: true, ms: now() - t0, cache: w.cache };
      if (now() - lastLog > 5000) {
        lastLog = now();
        log('[preload] wait ' + Math.round(now() - t0) + 'ms err=' + ((w && (w.err || w.__err)) || '-') + ' cnt=' + (w && w.cache ? w.cache.count : '?') + ' state=' + JSON.stringify(w && w.pstate));
      }
      await sleep(500);
    }
    const w = await wvState();
    return { done: false, ms: now() - t0, cache: w && w.cache, preloadDone: w && w.preloadDone, pstate: w && w.pstate };
  }

  for (let r = 1; r <= ROUNDS; r++) {
    if (r === 1) {
      // 第一轮：冷启动后立刻进站（预加载尚未完成）
      report.meta.coldStartAt = now();
      report.preloadAtFirstClick = await wvState();
      for (const id of STATIONS) {
        const st = await visit(id, r);
        report.timeline.push(st);
        await back();
      }
      // 第二轮前等预加载全部完成
      report.preloadWait = await waitPreload(PRELOAD_WAIT_MAX);
      log('[preload] ' + JSON.stringify(report.preloadWait));
    } else {
      report.meta.warmStartAt = now();
      for (const id of STATIONS) {
        const st = await visit(id, r);
        report.timeline.push(st);
        await back();
      }
    }
  }

  // 汇总每站各轮加载耗时与来源
  for (const id of STATIONS) {
    const rows = report.timeline.filter(x => x.id === id);
    report.stations.push({
      id, rounds: rows.map(x => ({ round: x.round, loadedMs: x.loadedMs, sceneMs: x.sceneMs, detailMs: x.detailMs, holoMs: x.holoMs, elapsedMs: x.elapsedMs, timeout: x.timeout, source: x.timing && x.timing.source, cache: x.timing && x.timing.cache, buildMs: x.timing && x.timing.buildMs, probeMs: x.timing && x.timing.probeMs, applyMs: x.timing && x.timing.applyMs, holoMs2: x.timing && x.timing.holoMs, prof: x.timing && x.timing.prof ? { holo: x.timing.prof.holo, warm: x.timing.prof.warm ? { ms: x.timing.prof.warm.ms, chunks: x.timing.prof.warm.chunks, peakMs: x.timing.prof.warm.peakMs, chunkMs: (x.timing.prof.warm.chunkMs||[]).slice(0,8), groups: x.timing.prof.warm.groups } : null } : null, assetMiss: x.lastWv && x.lastWv.inc }))
    });
  }
  report.ok = true;
} catch (e) {
  report.errors.push(String((e && e.stack) || e));
  log('ERR ' + report.errors[report.errors.length - 1]);
} finally {
  try { if (ws) ws.close(); } catch (e) {}
  try { if (proc) proc.kill(); } catch (e) {}
  await sleep(600);
  try { fs.writeFileSync(OUT, JSON.stringify(report, null, 1)); } catch (e) {}
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) {}
  console.log('OUT ' + OUT);
  process.exit(report.errors.length ? 1 : 0);
}
