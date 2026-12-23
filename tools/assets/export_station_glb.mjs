// P1 A-1/A-3：从运行中的查看器场景提取站场 GLB（离线资产管线的源数据）
// 原理：走真实 Electron + gt-res:// 读取 Content/<站>.pkg/.res，等站场实体场景构建完成后，
// 调用编辑器同源的 PF.buildStationGLB({ keepJpeg: true }) 导出二进制 GLB，经 CDP 分块回传落盘。
// 用法：node tools/assets/export_station_glb.mjs [--stations=pj,zx,wz] [--out=artifacts/glb_src]
import { spawn } from 'child_process';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const electronPath = require('electron');
const PORT = 9600 + Math.floor(Math.random() * 200);
const arg = (k, d) => { const a = process.argv.find(x => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const STATIONS = (arg('stations', 'pj,zx,wz') || '').split(',').map(s => s.trim()).filter(Boolean);
const OUT = path.resolve(ROOT, arg('out', 'artifacts/glb_src'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-glb-export-'));
let proc = null, ws = null;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  proc = spawn(electronPath, ['.', '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile], { cwd: ROOT, env, stdio: 'ignore' });
  let tabs = null;
  for (let i = 0; i < 100; i++) {
    try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (tabs && tabs.some(t => t.type === 'page' && /index\.html/.test(t.url || ''))) break; } catch (e) {}
    await sleep(400);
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
  let ready = false;
  for (let i = 0; i < 160; i++) {
    if (await ev("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && window.__dtApp.viewerReady && window.__dtApp.viewerReady())") === true) { ready = true; break; }
    await sleep(250);
  }
  if (!ready) throw new Error('宿主/查看器 40s 内未就绪');
  const wvEval = async code => {
    const raw = await ev(`(async function(){try{var el=document.getElementById('modelFrame');if(!el||!el.executeJavaScript)return JSON.stringify({err:'no-wv'});var r=await el.executeJavaScript(${JSON.stringify(code)});return (typeof r==='string')?r:JSON.stringify(r);}catch(e){return JSON.stringify({err:String((e&&e.message)||e)});}})()`);
    if (raw && raw.__err) return { err: raw.__err };
    try { return JSON.parse(raw); } catch (e) { return { err: String(raw).slice(0, 300) }; }
  };

  const result = [];
  for (const id of STATIONS) {
    const t0 = Date.now();
    console.log('[export] 进入站场', id);
    await ev(`window.__dtApp.gotoStation(${JSON.stringify(id)})`);
    let state = null;
    for (let i = 0; i < 240; i++) {
      state = await wvEval("JSON.stringify({phase:(window.PF&&PF.getMachineState&&PF.getMachineState().phase)||'',cur:window.__pfCurrentStation||'',src:window.__viewerSource||'',built:window.__stationSceneBuilt})");
      if (state && state.phase === 'ready' && state.cur === id) break;
      await sleep(300);
    }
    if (!state || state.phase !== 'ready' || state.cur !== id) throw new Error(id + ' 未进入 ready 态：' + JSON.stringify(state));
    console.log('[export] 场景就绪', id, state.src, (Date.now() - t0) + 'ms');
    // 在查看器上下文打包 GLB，结果暂存全局，按 4MB 分块取回
    const gen = await wvEval("(function(){try{var r=PF.buildStationGLB({keepJpeg:true});window.__pfExportBuf=r.bytes;return JSON.stringify({ok:true,stats:r.stats,len:r.bytes.length});}catch(e){return JSON.stringify({ok:false,err:String(e&&e.message||e)});}})()");
    if (!gen || !gen.ok) throw new Error(id + ' GLB 打包失败：' + JSON.stringify(gen));
    const CHUNK = 1024 * 1024;
    const parts = [];
    for (let off = 0; off < gen.len; off += CHUNK) {
      const end = Math.min(off + CHUNK, gen.len);
      const b64 = await wvEval(`(function(){var s=window.__pfExportBuf.subarray(${off},${end});var bin='';for(var i=0;i<s.length;i+=8192)bin+=String.fromCharCode.apply(null,s.subarray(i,i+8192));return JSON.stringify(btoa(bin));})()`);
      if (typeof b64 !== 'string' || !b64) throw new Error(id + ' 分块读取失败 @' + off + ': ' + JSON.stringify(b64));
      parts.push(b64);
    }
    const code = (await ev(`(window.GAS_DATA&&window.GAS_DATA.get(${JSON.stringify(id)})||{}).code||${JSON.stringify(id.toUpperCase())}`)) || id.toUpperCase();
    const file = path.join(OUT, code + '.glb');
    // 每块独立解码再 concat：1MB 不是 3 的倍数，块尾有 '==' 填充，直接拼接 base64 会让解码器提前终止
    const buf = Buffer.concat(parts.map(x => Buffer.from(x, 'base64')));
    if (buf.length !== gen.len) throw new Error(id + ' 字节数不符：' + buf.length + ' != ' + gen.len);
    if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(id + ' GLB 魔数校验失败');
    fs.writeFileSync(file, buf);
    console.log('[export] 写出', file, (buf.length / 1048576).toFixed(2) + 'MB', JSON.stringify(gen.stats));
    result.push({ id, code, file: path.relative(ROOT, file), bytes: buf.length, stats: gen.stats, source: state.src });
    await ev('window.__dtApp.closeDetail()');
    await sleep(600);
  }
  fs.writeFileSync(path.join(OUT, 'export_report.json'), JSON.stringify({ at: new Date().toISOString(), stations: result }, null, 2));
  console.log('[export] DONE', result.length, '站');
}

main().catch(e => { console.error('[export] FAIL', e && e.stack || e); process.exitCode = 1; })
  .finally(() => {
    try { if (ws) ws.close(); } catch (e) {}
    try { if (proc) proc.kill(); } catch (e) {}
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
  });
