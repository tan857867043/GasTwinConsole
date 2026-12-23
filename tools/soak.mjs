// 长稳浸泡（soak）：Electron 真实宿主 + webview 查看器，循环进站/返回并周期采样内存/几何/纹理/缓存/日志体积
// 用法：node tools/soak.mjs [--seconds=3600] [--interval=10] [--cycle=40] [--stations=pj,zx,wz] [--dwell=8]
// 8 小时验收：node tools/soak.mjs --seconds=28800
// 判定：末轮相对稳定基线，geometries/textures 增长 ≤2、assetsBytes ≤+1MB、缓存站数 ≤6、宿主堆增长 ≤120MB、无新增运行时错误
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { artifactsDir, sleep, writeJson } from './lib/harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const electronPath = require('electron');
const arg = (k, d) => { const a = process.argv.find(x => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const SECONDS = Math.max(10, +arg('seconds', 60));
const INTERVAL = Math.max(1, +arg('interval', 10));
const CYCLE = Math.max(5, +arg('cycle', 40));
const DWELL = Math.max(1, +arg('dwell', 8));
const STATIONS = String(arg('stations', 'pj,zx,wz')).split(',').map(x => x.trim()).filter(Boolean);
const PORT = 9900 + Math.floor(Math.random() * 80);
const OUT = artifactsDir('soak');
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-soak-'));
let proc = null, ws = null;

function dirBytes(dir) {
  let total = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) total += dirBytes(p);
      else { try { total += fs.statSync(p).size; } catch (err) {} }
    }
  } catch (err) {}
  return total;
}

async function main() {
  proc = spawn(electronPath, [
    '.', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile, '--enable-precise-memory-info'
  ], { cwd: ROOT, env, stdio: 'ignore' });
  let tabs = null;
  for (let i = 0; i < 120; i++) {
    try {
      tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      if (tabs && tabs.some(t => t.type === 'page' && /index\.html/.test(t.url || ''))) break;
    } catch (e) {}
    await sleep(400);
  }
  const page = (tabs || []).find(t => t.type === 'page' && /index\.html/.test(t.url || ''));
  if (!page) throw new Error('未找到宿主页面');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('ws timeout')), 12000);
    ws.onopen = () => { clearTimeout(t); res(); };
    ws.onerror = () => { clearTimeout(t); rej(new Error('ws fail')); };
  });
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = e => {
    let m;
    try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails || {};
      const txt = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception';
      if (errors.length < 50) errors.push('EXC ' + String(txt).slice(0, 160));
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      const txt = (m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 160);
      if (errors.length < 50) errors.push('CONSOLE ' + txt);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id;
    pending.set(n, msg => msg.error ? rej(new Error(method + ':' + JSON.stringify(msg.error))) : res(msg));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) return { __err: String((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || r.result.exceptionDetails.text) };
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable');
  for (let i = 0; i < 200; i++) {
    if (await ev("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && window.__dtApp.viewerReady && window.__dtApp.viewerReady())") === true) break;
    await sleep(250);
  }
  const wvEval = async code => {
    const raw = await ev(`(async function(){try{var el=document.getElementById('modelFrame');if(!el||!el.executeJavaScript)return '{}';return await el.executeJavaScript(${JSON.stringify(code)});}catch(e){return '{}';}})()`);
    try { return JSON.parse(raw); } catch (e) { return {}; }
  };
  let logDir = '';
  try {
    const info = await ev("(async function(){try{return await window.dt.app.info();}catch(e){return null;}})()");
    logDir = info && info.logDir || '';
  } catch (e) {}

  const snapshot = async () => {
    const host = await ev("JSON.stringify({heapMB: performance.memory ? +(performance.memory.usedJSHeapSize/1048576).toFixed(1) : null, perf: window.__dtPerf ? window.__dtPerf() : null, detail: window.__dtApp.isDetailOpen()})");
    let h = {};
    try { h = JSON.parse(host); } catch (e) {}
    const wv = await wvEval("JSON.stringify({cache: PF.cacheStats ? PF.cacheStats() : null, machine: PF.getMachineState ? PF.getMachineState() : null})");
    return {
      at: Date.now(), heapMB: h.heapMB, tiles: h.perf && h.perf.tiles, hillTiles: h.perf && h.perf.hillTiles,
      cache: wv.cache || null, phase: wv.machine && wv.machine.phase,
      logBytes: logDir ? dirBytes(logDir) : null, errors: errors.length
    };
  };

  const started = Date.now();
  const deadline = started + SECONDS * 1000;
  const samples = [];
  let cycle = 0, stIdx = 0;
  let lastCycleAt = 0;
  let stop = false;
  let lastSampleAt = 0;
  console.log(`[soak] start seconds=${SECONDS} interval=${INTERVAL} cycle=${CYCLE} stations=${STATIONS.join(',')}`);
  while (!stop && Date.now() < deadline) {
    const now = Date.now();
    if (now - lastCycleAt >= CYCLE * 1000) {
      lastCycleAt = now;
      cycle++;
      const st = STATIONS[stIdx++ % STATIONS.length];
      if (await ev('window.__dtApp.isDetailOpen()') === true) await ev('window.__dtApp.closeDetail()');
      for (let i = 0; i < 50; i++) { if (await ev('!window.__dtApp.isDetailOpen()') === true) break; await sleep(120); }
      await sleep(250);
      await ev(`window.__dtApp.gotoStation(${JSON.stringify(st)})`);
      let ready = false;
      for (let i = 0; i < 100; i++) {
        const s = await wvEval("JSON.stringify({m:PF.getMachineState?PF.getMachineState():null})");
        if (s.m && s.m.stationId === st && s.m.phase === 'ready') { ready = true; break; }
        await sleep(150);
      }
      await sleep(DWELL * 1000);
      const snap = await snapshot();
      snap.cycle = cycle; snap.station = st; snap.ready = ready;
      samples.push(snap);
      console.log(`[soak] c${cycle} ${st} ready=${ready} heap=${snap.heapMB}MB geo=${snap.cache && snap.cache.geometries} tex=${snap.cache && snap.cache.textures} cache=${snap.cache && snap.cache.count} log=${snap.logBytes}`);
      await ev('window.__dtApp.closeDetail()');
      for (let i = 0; i < 50; i++) { if (await ev('!window.__dtApp.isDetailOpen()') === true) break; await sleep(120); }
      await sleep(300);
      lastSampleAt = now;
    } else if (now - lastSampleAt >= INTERVAL * 1000) {
      lastSampleAt = now;
      const snap = await snapshot();
      samples.push(Object.assign({ cycle: cycle, station: null, idle: true }, snap));
    }
    await sleep(200);
    if (process.env.GT_SOAK_STOP_FILE && fs.existsSync(process.env.GT_SOAK_STOP_FILE)) stop = true;
  }

  const cyc = samples.filter(s => !s.idle && s.cycle > 0 && s.cache);
  const reasons = [];
  let ok = cyc.length >= 2;
  if (!ok) reasons.push('完成进站周期不足（需要至少 2 轮，分钟数过短？）');
  else {
    // 稳定基线取完成一整轮站点访问后的那一轮（后台预热/首次构建会把缓存填到稳态）
    const baseIdx = Math.min(Math.max(STATIONS.length - 1, 1), cyc.length - 1);
    const first = cyc[baseIdx], last = cyc[cyc.length - 1];
    const geo0 = first.cache.geometries, geo1 = last.cache.geometries;
    const tex0 = first.cache.textures, tex1 = last.cache.textures;
    const by0 = first.cache.assetsBytes, by1 = last.cache.assetsBytes;
    const cnt1 = last.cache.count;
    if (typeof geo0 === 'number' && typeof geo1 === 'number' && geo1 > geo0 + 2) { ok = false; reasons.push(`geometries 增长 ${geo0}→${geo1}`); }
    if (typeof tex0 === 'number' && typeof tex1 === 'number' && tex1 > tex0 + 2) { ok = false; reasons.push(`textures 增长 ${tex0}→${tex1}`); }
    if (typeof by0 === 'number' && typeof by1 === 'number' && by1 > by0 + 1024 * 1024) { ok = false; reasons.push(`assetsBytes 增长 ${by0}→${by1}`); }
    if (cnt1 > 6) { ok = false; reasons.push(`缓存站数超预算 ${cnt1}`); }
    const heaps = cyc.map(s => s.heapMB).filter(x => typeof x === 'number');
    if (heaps.length >= 2) {
      const h0 = heaps[0], h1 = heaps[heaps.length - 1];
      if (h1 - h0 > 120) { ok = false; reasons.push(`宿主堆增长 ${h0}→${h1}MB（>120MB）`); }
    }
    const badReady = cyc.filter(s => !s.ready);
    if (badReady.length) { ok = false; reasons.push(`有 ${badReady.length} 轮进站未在超时内 ready`); }
    const err0 = first.errors || 0, err1 = last.errors || 0;
    if (err1 > err0) { ok = false; reasons.push(`新增运行时错误 ${err0}→${err1}`); }
  }
  const result = {
    at: new Date().toISOString(), ok, reasons, seconds: SECONDS, interval: INTERVAL, cycle: CYCLE,
    stations: STATIONS, cyclesDone: cycle, samples, errors: errors.slice(0, 50),
    env: { node: process.version, platform: process.platform, electron: require('electron/package.json').version }
  };
  writeJson(path.join(OUT, 'result.json'), result);
  console.log(`[soak] ${ok ? 'PASS' : 'FAILED'}（${cycle} 轮 / ${SECONDS}s / 采样 ${samples.length}）${reasons.length ? '：' + reasons.join('；') : ''} → ${path.relative(ROOT, path.join(OUT, 'result.json'))}`);
  process.exitCode = ok ? 0 : 1;
}

main().catch(e => { console.error('[soak] FAIL', e && e.stack || e); process.exitCode = 1; })
  .finally(() => {
    try { if (ws) ws.close(); } catch (e) {}
    try { if (proc) proc.kill(); } catch (e) {}
    setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} process.exit(process.exitCode || 0); }, 300);
  });
