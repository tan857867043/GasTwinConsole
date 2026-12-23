// P2 E-2 资源闭环门禁：连续切站后 renderer.info.memory 与缓存统计不单调增长
// 用法：node tools/verify_resource.mjs [--cycles=2] [--stations=zx,pj,wz]
import { spawn } from 'child_process';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronPath = require('electron');
const PORT = 9800 + Math.floor(Math.random() * 150);
const arg = (k, d) => { const a = process.argv.find(x => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const CYCLES = +arg('cycles', 2);
const STATIONS = (arg('stations', 'zx,pj,wz')).split(',').map(x => x.trim()).filter(Boolean);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const env = Object.assign({}, process.env); delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-res-probe-'));
let proc = null, ws = null;

async function main() {
  proc = spawn(electronPath, ['.', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile], { cwd: ROOT, env, stdio: 'ignore' });
  let tabs = null;
  for (let i = 0; i < 100; i++) {
    try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs && tabs.some(t => t.type === 'page' && /index\.html/.test(t.url || ''))) break; } catch (e) {}
    await sleep(400);
  }
  const page = (tabs || []).find(t => t.type === 'page' && /index\.html/.test(t.url || ''));
  if (!page) throw new Error('未找到宿主页面');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('ws timeout')), 12000); ws.onopen = () => { clearTimeout(t); res(); }; ws.onerror = () => { clearTimeout(t); rej(new Error('ws fail')); }; });
  let id = 0; const pending = new Map();
  ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (err) { return; } if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; pending.set(n, msg => msg.error ? rej(new Error(method + ':' + JSON.stringify(msg.error))) : res(msg)); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) return { __err: String(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || r.result.exceptionDetails.text) };
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  await send('Runtime.enable');
  for (let i = 0; i < 160; i++) { if (await ev("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && window.__dtApp.viewerReady && window.__dtApp.viewerReady())") === true) break; await sleep(250); }
  const wvEval = async code => {
    const raw = await ev(`(async function(){try{var el=document.getElementById('modelFrame');if(!el||!el.executeJavaScript)return '{}';return await el.executeJavaScript(${JSON.stringify(code)});}catch(e){return '{}';}})()`);
    try { return JSON.parse(raw); } catch (e) { return {}; }
  };
  const stats = () => wvEval("JSON.stringify({cache:PF.cacheStats?PF.cacheStats():null,m:PF.getMachineState?PF.getMachineState():null})");
  // 先等后台预构建/预热收敛：否则切站采样期间后台仍在为其它站点上传几何/贴图，被误判为泄漏增长
  for (let i = 0; i < 120; i++) {
    const p = await wvEval("JSON.stringify({done:!!window.__pfPreloadDone,state:window.__pfPreloadState||null})");
    if (p.done) break;
    await sleep(250);
  }
  const samples = [];
  for (let c = 0; c < CYCLES; c++) {
    for (const st of STATIONS) {
      await ev(`window.__dtApp.gotoStation(${JSON.stringify(st)})`);
      // 等本站 ready（最多 12s）：必须同时匹配目标站 id，避免切站尚未开始就读到上一站的 ready 与缓存快照
      for (let i = 0; i < 80; i++) {
        const s = await stats();
        if (s.m && s.m.stationId === st && s.m.phase === 'ready') break;
        await sleep(150);
      }
      await sleep(260);
      const s = await stats();
      samples.push({ cycle: c + 1, station: st, cache: s.cache });
      console.log(`[res] c${c + 1} ${st}`, JSON.stringify(s.cache));
      await ev('window.__dtApp.closeDetail()');
      for (let i = 0; i < 40; i++) { if (await ev('!window.__dtApp.isDetailOpen()') === true) break; await sleep(120); }
      await sleep(240);
    }
  }
  const tail = samples.slice(STATIONS.length);
  const first = tail[0] && tail[0].cache, last = tail[tail.length - 1] && tail[tail.length - 1].cache;
  let ok = !!(first && last && tail.length >= STATIONS.length);
  const reasons = [];
  if (ok) {
    if (last.geometries > first.geometries + 2) { ok = false; reasons.push(`geometries 增长 ${first.geometries}→${last.geometries}`); }
    if (last.textures > first.textures + 2) { ok = false; reasons.push(`textures 增长 ${first.textures}→${last.textures}`); }
    if (typeof first.assetsBytes === 'number' && typeof last.assetsBytes === 'number' && last.assetsBytes > first.assetsBytes + 1024 * 1024) {
      ok = false; reasons.push(`assetsBytes 增长 ${first.assetsBytes}→${last.assetsBytes}`);
    }
    if (last.count > 6) { ok = false; reasons.push(`缓存站数超预算：${last.count}`); }
  } else reasons.push('采样不足');
  const out = { at: new Date().toISOString(), ok, reasons, samples };
  const dir = path.join(ROOT, 'artifacts', 'verify_resource');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(out, null, 2));
  console.log(`[verify:resource] ${ok ? 'ALL PASS' : 'FAILED'} → artifacts/verify_resource/result.json` + (reasons.length ? '（' + reasons.join('；') + '）' : ''));
  process.exitCode = ok ? 0 : 1;
}
main().catch(e => { console.error('[verify:resource] FAIL', e && e.stack || e); process.exitCode = 1; })
  .finally(() => { try { if (ws) ws.close(); } catch (e) {} try { if (proc) proc.kill(); } catch (e) {} try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} });
