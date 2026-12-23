// V-02 / V-03 验收探针：切站资源释放闭环 + 画质降级矩阵 + 暂停停 rAF（无头 Edge + CDP，Node 无依赖）
// 用法：node tools/probe_viewer_resources.mjs [--json-out=<path>]
// 口径说明：
//  - 浏览器（iframe）路径：没有 Electron 的 gt-res:// 协议，站点走演示/缓存路径（对应用户浏览器预览），
//    桌面交付包的 Content/*.pkg / *.res 路径 20 次切站由主理人用 Electron 补测。
//  - 无头 Edge 的 GPU 取决于本机驱动（常回落 SwiftShader 软件光栅），绝对 FPS 不作硬门槛，只记录。
//  - 临时 profile 写 os.tmpdir()，退出时删除；不往仓库写任何文件（除非显式 --json-out）。
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_URL = 'file:///' + path.join(ROOT, 'index.html').replace(/\\/g, '/');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9700 + Math.floor(Math.random() * 200);
const PROFILE = path.join(os.tmpdir(), 'gt_probe_viewer_res_' + PORT);
const jsonOutArg = process.argv.find(a => a.startsWith('--json-out='));
const JSON_OUT = jsonOutArg ? jsonOutArg.slice('--json-out='.length) : '';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const tStart = Date.now();

// 画质降级矩阵期望值（与 docs/modules/viewer.module.md 的矩阵表保持一致）
const QEXP = {
  0: { ao: false, ssr: false, bloom: false, fxaa: false, shadow: 1024, dprCap: 0.8 },
  1: { ao: true, ssr: false, bloom: true, fxaa: true, shadow: 2048, dprCap: 1.25 },
  2: { ao: true, ssr: true, bloom: true, fxaa: true, shadow: 4096, dprCap: 2 }
};
// 资源判定容差：同一站场两次重建之间允许的小幅对象数抖动（大于它即视为泄漏累积）
const TOL = { geoDrift: 8, texDrift: 8 };

const out = {
  ok: false, reasons: [],
  meta: { at: new Date().toISOString(), page: PAGE_URL, viewport: [1600, 900], dsf: 1, port: PORT },
  env: null, preload: null, qualityMatrix: null, pause: null,
  stages: {}, series: {}, errors: { exceptions: [], consoleErrors: [] },
  warnings: [], elapsedMs: 0
};
const fail = m => out.reasons.push(m);

let proc = null;
let ws = null;
try {
  proc = spawn(EDGE, ['--headless=new', '--no-first-run', '--disable-extensions', '--allow-file-access-from-files',
    '--enable-precise-memory-info', '--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE,
    '--window-size=1600,900', 'about:blank'], { stdio: 'ignore' });

  const tabs = await (async () => {
    for (let i = 0; i < 60; i++) {
      try { return await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch (e) { await sleep(300); }
    }
    return null;
  })();
  if (!tabs) throw new Error('Edge CDP 端口未就绪');
  const pageTab = tabs.find(t => t.type === 'page');
  if (!pageTab) throw new Error('未找到 page 目标');

  ws = new WebSocket(pageTab.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP WebSocket 连接失败')); });
  let msgId = 0;
  const pending = new Map();
  const seenErr = new Set();
  const seenWarn = new Set();
  function argText(a) {
    if (!a) return '';
    if (a.value !== undefined) return String(a.value);
    if (a.description !== undefined) return String(a.description);
    return String(a.type || '');
  }
  ws.onmessage = e => {
    let m;
    try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params && m.params.exceptionDetails || {};
      const txt = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception';
      const key = String(txt).slice(0, 200);
      if (!seenErr.has('EXC:' + key)) {
        seenErr.add('EXC:' + key);
        if (out.errors.exceptions.length < 20) out.errors.exceptions.push('EXC ' + key);
      }
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      const p = m.params || {};
      const text = (p.args || []).map(argText).join(' ').slice(0, 240);
      if (p.type === 'error') {
        if (!seenErr.has('CE:' + text)) {
          seenErr.add('CE:' + text);
          if (out.errors.consoleErrors.length < 20) out.errors.consoleErrors.push('CE ' + text);
        }
      } else if (p.type === 'warning' || p.type === 'warn') {
        if (!seenWarn.has(text)) {
          seenWarn.add(text);
          if (out.warnings.length < 20) out.warnings.push(text);
        }
      }
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++msgId;
    pending.set(n, msg => msg.error ? rej(new Error(method + ': ' + JSON.stringify(msg.error))) : res(msg));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    const res = r.result || {};
    if (res.exceptionDetails) {
      return { __err: String((res.exceptionDetails.exception && res.exceptionDetails.exception.description) || res.exceptionDetails.text || 'eval error') };
    }
    return res.result ? res.result.value : undefined;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: PAGE_URL });

  // 等宿主启动完成 + 查看器引擎就绪（与 tools/_probe_viewer_perf.mjs 一致）
  let booted = false;
  for (let i = 0; i < 160; i++) {
    const ok = await ev("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && window.__dtApp.viewerReady && window.__dtApp.viewerReady())");
    if (ok === true) { booted = true; break; }
    await sleep(250);
  }
  if (!booted) throw new Error('宿主/查看器在 40s 内未就绪');
  out.env = JSON.parse(await ev("JSON.stringify({ua:navigator.userAgent,w:innerWidth,h:innerHeight,dpr:devicePixelRatio})") || '{}');
  // 确认查看器 URL 带 viewer=1（VIEWER 模式开关，决定暂停消息是否生效）
  out.env.viewerMode = await ev(`(function(){try{var w=document.getElementById('modelFrame').contentWindow;return !!(w&&w.document&&w.document.body&&w.document.body.classList.contains('viewer'));}catch(e){return null;}})()`);
  if (out.env.viewerMode !== true) fail('查看器未处于 viewer 模式（body.viewer）');

  const SNAP = `(()=>{try{
    const f=document.getElementById('modelFrame'); const w=f&&f.contentWindow; const PF=w&&w.PF;
    if(!PF||!PF.renderer) return JSON.stringify({err:'no PF/renderer', tag:(f&&f.tagName)});
    const info=PF.renderer.info; const cv=PF.renderer.domElement;
    return JSON.stringify({
      station:(w.__pfCurrentStation||null), pending:(w.__pfPendingStation||''),
      loadStation:(w.__pfLoadTiming&&w.__pfLoadTiming.station)||null,
      cache:(PF.cacheStats?PF.cacheStats():null),
      geos:info.memory.geometries, texs:info.memory.textures,
      calls:info.render.calls, frame:info.render.frame, programs:(info.programs||[]).length,
      canvas:[cv.width,cv.height], client:[cv.clientWidth,cv.clientHeight],
      dpr:Math.round(PF.renderer.getPixelRatio()*1000)/1000,
      rawDpr:(w.devicePixelRatio||1),
      heapMB:(w.performance&&w.performance.memory)?Math.round(w.performance.memory.usedJSHeapSize/1048576):null,
      heapLimitMB:(w.performance&&w.performance.memory)?Math.round(w.performance.memory.jsHeapSizeLimit/1048576):null,
      quality:(typeof w.__pfQualityInfo==='function')?w.__pfQualityInfo():null
    });
  }catch(e){return JSON.stringify({err:String((e&&e.message)||e)});}})()`;
  const snap = async () => { try { return JSON.parse(await ev(SNAP)); } catch (e) { return { err: String(e && e.message || e) }; } };

  async function waitStation(sid, timeoutMs = 30000) {
    const t0 = Date.now();
    let last = null;
    for (;;) {
      const raw = await ev(`(function(){try{var w=document.getElementById('modelFrame').contentWindow;
        return JSON.stringify({s:w.__pfCurrentStation||null,p:w.__pfPendingStation||'',ld:(w.__pfLoadTiming&&w.__pfLoadTiming.station)||null,open:window.__dtApp.isDetailOpen()});}catch(e){return '{}';}})()`);
      try { last = JSON.parse(raw); } catch (e) { last = {}; }
      if (last && last.s === sid && last.ld === sid && !last.p && last.open) return { reached: true, ms: Date.now() - t0 };
      if (Date.now() - t0 > timeoutMs) return { reached: false, ms: Date.now() - t0, last: last };
      await sleep(120);
    }
  }
  async function gotoAndWait(sid, settleMs = 160) {
    const t0 = Date.now();
    await ev(`window.__dtApp.gotoStation(${JSON.stringify(sid)})`);
    const w = await waitStation(sid);
    if (settleMs) await sleep(settleMs);
    return { station: sid, reached: w.reached, waitMs: w.ms, totalMs: Date.now() - t0, last: w.last };
  }

  // 阶段 0：等后台把 6 个站都预构建进缓存（之后切站全部命中缓存；暂停时也不会再有后台预热抢资源/渲染）
  const tp0 = Date.now();
  let preloadDone = false;
  for (let i = 0; i < 360; i++) {
    const r = await ev(`(function(){try{var w=document.getElementById('modelFrame').contentWindow;var PF=w&&w.PF;
      return JSON.stringify({done:!!w.__pfPreloadDone,cache:PF&&PF.cacheStats?PF.cacheStats():null});}catch(e){return '{}';}})()`);
    let o = {};
    try { o = JSON.parse(r); } catch (e) {}
    if (o.done === true) { preloadDone = true; out.preload = { done: true, ms: Date.now() - tp0, cache: o.cache }; break; }
    if (i % 8 === 0) out.preload = { done: false, waitedMs: Date.now() - tp0, cache: o.cache };
    await sleep(250);
  }
  if (!preloadDone) { out.preload = out.preload || {}; out.preload.done = false; out.preload.waitedMs = Date.now() - tp0; }
  await sleep(300);

  // 资源序列测量期间固定手动档位=2（高档全开），避免自适应质量在无头低帧率下悄悄降档造成阴影/RT 抖动
  const hasQualityHook = await ev("(function(){try{return typeof document.getElementById('modelFrame').contentWindow.__pfSetQuality==='function';}catch(e){return false;}})()");
  out.meta.qualityHook = !!hasQualityHook;
  if (hasQualityHook) await ev("(function(){try{document.getElementById('modelFrame').contentWindow.__pfSetQuality(2);}catch(e){}})()");

  // 阶段 1：三站预热（都已预构建，命中缓存）后回到 dk 取 baseline
  {
    const warm = [];
    for (const sid of ['dk', 'pj', 'zx', 'dk']) {
      const r = await gotoAndWait(sid);
      if (!r.reached) fail('阶段1 未到达站场 ' + sid);
      warm.push({ station: r.station, reached: r.reached, waitMs: r.waitMs });
    }
    await sleep(400);
    out.stages.baseline = { warm: warm, snap: await snap() };
    if (out.stages.baseline.snap && out.stages.baseline.snap.err) fail('baseline 采样失败: ' + out.stages.baseline.snap.err);
  }

  const CYCLE = ['dk', 'pj', 'zx'];
  const sampleSeries = async (n, label) => {
    const arr = [];
    // 从当前站（阶段1 结束时为 dk）的下一站开始轮转
    const cur = (out.stages.baseline.snap && out.stages.baseline.snap.station) || 'dk';
    let idx = CYCLE.indexOf(cur);
    for (let i = 0; i < n; i++) {
      idx = (idx + 1) % CYCLE.length;
      const sid = CYCLE[idx];
      const r = await gotoAndWait(sid);
      if (!r.reached) fail(label + ' 第 ' + (i + 1) + ' 次切站未到达 ' + sid);
      const s = await snap();
      arr.push({
        i: i + 1, station: sid, reached: r.reached, waitMs: r.waitMs,
        geos: s.geos, texs: s.texs, frame: s.frame, heapMB: s.heapMB,
        cacheCount: s.cache && s.cache.count, dpr: s.dpr, quality: s.quality && s.quality.level
      });
    }
    return arr;
  };
  const summarize = arr => {
    const vals = k => arr.map(x => x[k]).filter(v => typeof v === 'number');
    const g = vals('geos'), t = vals('texs'), h = vals('heapMB');
    const stat = a => a.length ? { min: Math.min(...a), max: Math.max(...a), first: a[0], final: a[a.length - 1] } : null;
    // 同站场「首访 vs 末访」漂移：泄漏累积会让同一站每次重建后都比上一次多
    const byStation = {};
    for (const x of arr) {
      if (!byStation[x.station]) byStation[x.station] = [];
      byStation[x.station].push(x);
    }
    const drift = {};
    for (const k of Object.keys(byStation)) {
      const list = byStation[k];
      if (list.length < 2) continue;
      const a = list[0], b = list[list.length - 1];
      drift[k] = { visits: list.length, dGeos: b.geos - a.geos, dTexs: b.texs - a.texs, firstGeos: a.geos, lastGeos: b.geos, firstTexs: a.texs, lastTexs: b.texs };
    }
    return { geos: stat(g), texs: stat(t), heapMB: stat(h), drift: drift };
  };

  // 阶段 2：默认缓存预算（6）下连续切站 20 次（全部命中缓存，不应有任何新资源累积）
  {
    const arr = await sampleSeries(20, '阶段2');
    out.series.defaultBudget = arr;
    out.stages.defaultBudget = summarize(arr);
  }

  // 阶段 3：强制淘汰（缓存预算=1），连续切站 20 次（每次都淘汰上一站后重建当前站）
  {
    const budgetInfo = await ev("(function(){try{var PF=document.getElementById('modelFrame').contentWindow.PF;PF.setCacheBudget(1);return JSON.stringify(PF.cacheStats());}catch(e){return String(e);}})()");
    out.stages.evictBudget = { budgetSet: budgetInfo };
    await sleep(200);
    const arr = await sampleSeries(20, '阶段3');
    out.series.evictBudget = arr;
    out.stages.evictBudget.summary = summarize(arr);
    const after = await snap();
    out.stages.evictBudget.afterSnap = after;
    const restore = await ev("(function(){try{var PF=document.getElementById('modelFrame').contentWindow.PF;PF.setCacheBudget(6);return JSON.stringify(PF.cacheStats());}catch(e){return String(e);}})()");
    out.stages.evictBudget.restored = restore;
    // 判定：同站场首访 vs 末访的 geos/texs 漂移超过容差 ⇒ 资源未释放闭环（泄漏累积）
    const dr = out.stages.evictBudget.summary.drift;
    let worstG = 0, worstT = 0;
    for (const k of Object.keys(dr)) { worstG = Math.max(worstG, dr[k].dGeos); worstT = Math.max(worstT, dr[k].dTexs); }
    out.stages.evictBudget.driftWorst = { geos: worstG, texs: worstT, tol: TOL };
    if (worstG > TOL.geoDrift) fail(`阶段3 同站重建几何数累积（${worstG} > ${TOL.geoDrift}）`);
    if (worstT > TOL.texDrift) fail(`阶段3 同站重建贴图数累积（${worstT} > ${TOL.texDrift}）`);
    // 默认预算阶段也检查同站漂移（缓存命中不应新增资源）
    const dr2 = out.stages.defaultBudget.drift;
    for (const k of Object.keys(dr2)) {
      if (Math.abs(dr2[k].dGeos) > TOL.geoDrift) fail(`阶段2 同站几何数漂移（${k}: ${dr2[k].dGeos}）`);
      if (Math.abs(dr2[k].dTexs) > TOL.texDrift) fail(`阶段2 同站贴图数漂移（${k}: ${dr2[k].dTexs}）`);
    }
    if (!dr2 || !Object.keys(dr2).length) fail('阶段2 无同站对比样本');
  }

  // 阶段 4a：画质降级矩阵（0/1/2 逐档生效，auto 恢复自适应）
  {
    const rows = [];
    const qeval = expr => ev(`(function(){try{var w=document.getElementById('modelFrame').contentWindow;${expr}}catch(e){return JSON.stringify({err:String((e&&e.message)||e)});}})()`);
    for (const lvl of [0, 1, 2]) {
      const r = await qeval(`var ret=w.__pfSetQuality(${lvl});return JSON.stringify({ret:ret||null});`);
      await sleep(320);
      const s = await snap();
      const q = s.quality || null;
      const exp = QEXP[lvl];
      const expDpr = Math.min(exp.dprCap, s.rawDpr || 1);
      const row = { level: lvl, info: q, canvas: s.canvas, client: s.client, rawDpr: s.rawDpr,
        geos: s.geos, texs: s.texs, expectedDpr: Math.round(expDpr * 1000) / 1000,
        setReturn: (() => { try { return JSON.parse(r || '{}').ret; } catch (e) { return null; } })(),
        callResult: typeof r === 'string' ? r.slice(0, 200) : r };
      rows.push(row);
      if (!q) { fail('__pfQualityInfo 不可用（缺少 V-03 诊断钩子）'); continue; }
      if (q.level !== lvl) fail(`画质档位未切换：期望 ${lvl} 实际 ${q.level}`);
      if (q.auto !== false) fail(`手动档 ${lvl} 后 auto 应为 false，实际 ${q.auto}`);
      if (Math.abs((q.dpr || 0) - expDpr) > 0.02) fail(`档 ${lvl} dpr 不符：期望 ${expDpr} 实际 ${q.dpr}`);
      if ((q.ao ? true : false) !== exp.ao) fail(`档 ${lvl} ao 不符：期望 ${exp.ao} 实际 ${q.ao}`);
      if ((q.ssr ? true : false) !== exp.ssr) fail(`档 ${lvl} ssr 不符：期望 ${exp.ssr} 实际 ${q.ssr}`);
      if ((q.bloom ? true : false) !== exp.bloom) fail(`档 ${lvl} bloom 不符：期望 ${exp.bloom} 实际 ${q.bloom}`);
      if ((q.fxaa ? true : false) !== exp.fxaa) fail(`档 ${lvl} fxaa 不符：期望 ${exp.fxaa} 实际 ${q.fxaa}`);
      if (q.shadow !== exp.shadow) fail(`档 ${lvl} 阴影贴图不符：期望 ${exp.shadow} 实际 ${q.shadow}`);
      if (s.canvas && s.client && (Math.abs(s.canvas[0] - Math.round(s.client[0] * expDpr)) > 2)) {
        fail(`档 ${lvl} 画布像素宽不符：期望 ~${Math.round(s.client[0] * expDpr)} 实际 ${s.canvas[0]}`);
      }
    }
    const autoRet = await qeval('var ret=w.__pfSetQuality("auto");return JSON.stringify({ret:ret||null});');
    await sleep(200);
    const aSnap = await snap();
    const autoRow = { autoReturn: (() => { try { return JSON.parse(autoRet || '{}').ret; } catch (e) { return null; } })(), info: aSnap.quality };
    if (!aSnap.quality || aSnap.quality.auto !== true) fail('__pfSetQuality("auto") 后 auto 未恢复为 true');
    out.qualityMatrix = { rows, auto: autoRow };
  }

  // 阶段 4b：暂停/恢复（viewer 模式下 pf-viewer-pause 应停止主循环 rAF，resume 后恢复）
  {
    await sleep(300);
    const curSid = await ev("(function(){try{return document.getElementById('modelFrame').contentWindow.__pfCurrentStation||null;}catch(e){return null;}})()");
    const qf = async () => JSON.parse(await ev(`(function(){try{var w=document.getElementById('modelFrame').contentWindow;var PF=w&&w.PF;
      return JSON.stringify({quality:(typeof w.__pfQualityInfo==='function')?w.__pfQualityInfo():null, frame:PF&&PF.renderer?PF.renderer.info.render.frame:null, station:w.__pfCurrentStation||null});}catch(e){return JSON.stringify({err:String(e)});}})()`) || '{}');
    // 全息转场期间主循环按设计必须持续运行（pfHolo.on 时不能停 rAF），先等本站全息播完再验证暂停
    let holoOff = false;
    for (let i = 0; i < 80; i++) {
      const q = await qf();
      if (q.quality && q.quality.holo === false) { holoOff = true; break; }
      await sleep(150);
    }
    if (!holoOff) fail('等待全息转场结束超时，无法验证暂停停 rAF');
    const before = await qf();
    await sleep(400);
    const before2 = await qf();
    const runFrameDelta = (before2.frame != null && before.frame != null) ? before2.frame - before.frame : null;

    const postPause = await ev("(function(){try{document.getElementById('modelFrame').contentWindow.postMessage({type:'pf-viewer-pause'},'*');return true;}catch(e){return String(e);}})()");
    await sleep(160);
    const p1 = await qf();
    await sleep(340);
    const p2 = await qf();
    await sleep(120);
    const pInfo = await qf();
    const pausedFrameDelta = (p2.frame != null && p1.frame != null) ? p2.frame - p1.frame : null;

    const postResume = await ev(`(function(){try{document.getElementById('modelFrame').contentWindow.postMessage({type:'pf-viewer-resume',id:${JSON.stringify(curSid)}},'*');return true;}catch(e){return String(e);}})()`);
    await sleep(500);
    const r1 = await qf();
    await sleep(400);
    const r2 = await qf();
    const resumedFrameDelta = (r2.frame != null && r1.frame != null) ? r2.frame - r1.frame : null;

    out.pause = {
      station: curSid, holoOffBeforePause: holoOff, postPause: postPause, postResume: postResume,
      beforeRunning: before.quality ? before.quality.running : null, runningFrameDelta: runFrameDelta,
      pausedInfo: pInfo.quality, pausedFrameDelta: pausedFrameDelta,
      resumedInfo: r2.quality, resumedFrameDelta: resumedFrameDelta
    };
    if (!pInfo.quality) fail('暂停验证缺少 __pfQualityInfo');
    else {
      if (pInfo.quality.running !== false) fail('pf-viewer-pause 后 running 应为 false，实际 ' + pInfo.quality.running);
      if (pInfo.quality.paused !== true) fail('pf-viewer-pause 后 paused 应为 true');
      if (pausedFrameDelta != null && pausedFrameDelta !== 0) fail('暂停期间 renderer.info.render.frame 仍在增长：+' + pausedFrameDelta);
    }
    if (!r2.quality) fail('恢复验证缺少 __pfQualityInfo');
    else {
      if (r2.quality.running !== true) fail('pf-viewer-resume 后 running 应为 true，实际 ' + r2.quality.running);
      if (r2.quality.paused !== false) fail('pf-viewer-resume 后 paused 应为 false');
    }
    if (resumedFrameDelta != null && !(resumedFrameDelta > 0)) fail('恢复后 renderer.info.render.frame 未增长：' + resumedFrameDelta);
    if (runFrameDelta != null && !(runFrameDelta > 0)) fail('暂停前 renderer.info.render.frame 未增长（主循环本来就没跑？）');
  }

  // auto 档位恢复（探针期间一直手动锁 2，这里恢复自适应）
  if (hasQualityHook) await ev("(function(){try{document.getElementById('modelFrame').contentWindow.__pfSetQuality('auto');}catch(e){}})()");

  if (out.errors.exceptions.length) fail('存在未捕获异常（见 errors.exceptions）');
  if (out.errors.consoleErrors.length) fail('存在 console.error（见 errors.consoleErrors）');
  out.ok = out.reasons.length === 0;
} catch (e) {
  fail('探针异常：' + String((e && e.message) || e));
  out.ok = false;
} finally {
  out.elapsedMs = Date.now() - tStart;
  try { if (ws) ws.close(); } catch (e) {}
  try { if (proc) proc.kill(); } catch (e) {}
  await sleep(250);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) {}
}
if (JSON_OUT) {
  try { fs.writeFileSync(JSON_OUT, JSON.stringify(out, null, 1)); } catch (e) {}
}
console.log(JSON.stringify(out, null, 1));
process.exit(out.ok ? 0 : 1);
