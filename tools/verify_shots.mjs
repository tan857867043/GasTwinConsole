// L5 视觉基线（T-05）：无头 Edge 固定 1600×900 抓取 6 个关键视图归档，并与 docs/shots/ 基准图做差异提示
// 用法：
//   node tools/verify_shots.mjs                   抓取 → artifacts/shots/<date>/ + report.json；与基准差异仅提示
//   node tools/verify_shots.mjs --update-baseline 抓取并更新 docs/shots/ 基准图 + manifest.json（须人工目检后提交）
//   node tools/verify_shots.mjs --no-diff         只抓取不比对
// 口径：像素差异仅作提示（顶栏实时时钟区域不参与比对），不作硬门禁；门禁只要求六视图抓取成功且状态断言通过
// 退出码：0 通过；1 抓取/状态失败；2 环境错误（无 Edge）
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { ROOT, artifactsDir, launchEdge, sleep, writeJson } from './lib/harness.mjs';

const W = 1600, H = 900, DSF = 1, JPEG_QUALITY = 82;
const SETTLE_MS = 3000;       // 骨架屏收起后再等的稳定时间（覆盖缓存命中的全息转场/相机推进）
const TOP_MASK_PX = 72;      // 顶栏含实时时钟，不参与像素差异
const HINT = { meanPct: 0.35, changedPct: 1.5 };   // 差异提示阈值（非门禁）
const BASELINE_DIR = path.join(ROOT, 'docs', 'shots');
const OUT_DIR = artifactsDir('shots');
const UPDATE = process.argv.includes('--update-baseline');
const NO_DIFF = process.argv.includes('--no-diff');
const tRun = Date.now();

const VIEW_META = {
  '01-boot':     { id: '01-boot',     name: '启动加载界面',   file: '01-boot.jpg',     state: '启动加载页（进度条推进中）', expect: '深色启动页、标题与进度条可见，无花屏/白屏' },
  '02-overview': { id: '02-overview', name: '总览',           file: '02-overview.jpg', state: '启动完成、开场动画结束后的地图总览', expect: '6 站与 5 条管段可见，左右 6 块面板在位，顶栏“演示数据”标识可见' },
  '03-detail':   { id: '03-detail',   name: '站场详情',       file: '03-detail.jpg',   state: '屏锦输气站详情（三维场景已切站并完成实体化）', expect: '标题为屏锦输气站，中央三维站场渲染正常，左右面板无遮挡，无加载骨架屏残留' },
  '04-switch':   { id: '04-switch',   name: '切站',           file: '04-switch.jpg',   state: '详情内切至下一站（忠县输气站）并完成实体化', expect: '标题切为忠县输气站，三维场景已重建，无加载骨架屏残留' },
  '05-editor':   { id: '05-editor',   name: '编辑器工作区',   file: '05-editor.jpg',   state: '建模编辑器默认工作区（空工程）', expect: '顶部菜单/工具栏、左侧活动栏与场景大纲、中间网格视图、右侧检查器齐全' },
  '06-library':  { id: '06-library',  name: '模型库',         file: '06-library.jpg',  state: '编辑器内打开通用模型库浮窗', expect: '模型库浮窗停靠在右侧，搜索框与资产缩略图网格渲染正常' }
};
const VIEW_ORDER = ['01-boot', '02-overview', '03-detail', '04-switch', '05-editor', '06-library'];
const SKEL_DONE = "(function(){var e=document.querySelector('#stageSkel'); return !e || !e.classList.contains('run') || e.classList.contains('hide');})()";

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const pageUrl = rel => 'file:///' + path.join(ROOT, rel).replace(/\\/g, '/');

const report = {
  ok: false,
  at: new Date().toISOString(),
  mode: UPDATE ? 'update-baseline' : (NO_DIFF ? 'capture-only' : 'compare'),
  viewport: [W, H], dsf: DSF, maskTopPx: TOP_MASK_PX,
  baselineDir: path.relative(ROOT, BASELINE_DIR).replace(/\\/g, '/'),
  outputDir: path.relative(ROOT, OUT_DIR).replace(/\\/g, '/'),
  baselineUpdated: false,
  views: [], problems: [], warnings: [], pageErrors: [], elapsedMs: 0
};

// 在当前页面里用 canvas 做 320×180 降采样比对；跳过顶部时钟带
async function diffInPage(s, curBuf, baseBuf) {
  const a = curBuf.toString('base64');
  const b = baseBuf.toString('base64');
  const skipRows = Math.round(180 * TOP_MASK_PX / H);
  const expr = `(async function(){
    function load(b64){ return new Promise(function(res, rej){ var im = new Image(); im.onload = function(){ res(im); }; im.onerror = function(){ rej(new Error('img load fail')); }; im.src = 'data:image/jpeg;base64,' + b64; }); }
    var pair = await Promise.all([load(${JSON.stringify(a)}), load(${JSON.stringify(b)})]);
    var cw = 320, ch = 180, skip = ${skipRows};
    var cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(pair[0], 0, 0, cw, ch);
    var da = ctx.getImageData(0, 0, cw, ch).data;
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(pair[1], 0, 0, cw, ch);
    var db = ctx.getImageData(0, 0, cw, ch).data;
    var sum = 0, changed = 0, n = 0;
    for (var y = skip; y < ch; y++) {
      for (var x = 0; x < cw; x++) {
        var i = (y * cw + x) * 4;
        var d = (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2])) / 3;
        sum += d; if (d > 18) changed++; n++;
      }
    }
    return { meanPct: Math.round(sum / n / 255 * 10000) / 100, changedPct: Math.round(changed / n * 10000) / 100 };
  })()`;
  const r = await s.ev(expr);
  if (r && typeof r === 'object' && r.__err) return { error: r.__err };
  if (typeof r === 'string') { try { return JSON.parse(r); } catch (e) { return { error: 'bad diff result' }; } }
  return r;
}

const capturedBufs = new Map();

async function capture(s, id, extra = {}) {
  const meta = VIEW_META[id];
  const buf = await s.shot('jpeg', JPEG_QUALITY);
  const file = path.join(OUT_DIR, meta.file);
  fs.writeFileSync(file, buf);
  capturedBufs.set(id, buf);
  const rec = {
    id, name: meta.name, file: path.relative(ROOT, file).replace(/\\/g, '/'),
    bytes: buf.length, sha256: sha256(buf), state: meta.state, ...extra
  };
  const basePath = path.join(BASELINE_DIR, meta.file);
  if (!UPDATE && !NO_DIFF) {
    if (fs.existsSync(basePath)) {
      try {
        const baseBuf = fs.readFileSync(basePath);
        rec.baseline = path.relative(ROOT, basePath).replace(/\\/g, '/');
        rec.baselineSha256 = sha256(baseBuf);
        const d = await diffInPage(s, buf, baseBuf);
        if (d && d.error) {
          rec.diff = null;
          report.warnings.push(id + ' 差异比对不可用：' + d.error);
        } else if (d) {
          rec.diff = d;
          rec.hint = d.meanPct > HINT.meanPct || d.changedPct > HINT.changedPct;
          if (rec.hint) report.warnings.push(`${id} ${meta.name} 与基准存在视觉差异（均值 ${d.meanPct}% / 显著变化 ${d.changedPct}%），请人工复核`);
        }
      } catch (e) {
        rec.diff = null;
        report.warnings.push(id + ' 差异比对异常：' + (e && e.message || e));
      }
    } else {
      rec.baseline = null;
      report.warnings.push(id + ' 缺少基准图（可用 --update-baseline 建立）');
    }
  }
  report.views.push(rec);
  const dTxt = rec.diff ? ` diff mean=${rec.diff.meanPct}% changed=${rec.diff.changedPct}%${rec.hint ? ' [提示]' : ''}` : '';
  console.log(`[shot] ${id} ${meta.name} ${buf.length} B  +${Date.now() - tRun} ms${dTxt}`);
  return rec;
}

let s = null;
try {
  s = await launchEdge({ width: W, height: H, dsf: DSF, extraArgs: ['--allow-file-access-from-files'] });

  // 1) 启动：页面导航后抢先捕获启动加载页（#bootScreen 存在期间）
  await s.navigate(pageUrl('index.html'));
  let bootSeen = false;
  {
    const t = Date.now();
    while (Date.now() - t < 12000) {
      const v = await s.ev("!!document.getElementById('bootScreen')");
      if (v === true) { bootSeen = true; break; }
      await sleep(40);
    }
  }
  if (bootSeen) { await sleep(150); await capture(s, '01-boot'); }
  else report.problems.push('未捕获到启动加载界面（#bootScreen 未出现）');

  // 2) 总览：启动完成 + 开场动画结束
  const booted = await s.wait("!!(document.getElementById('bootScreen') === null && window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && window.__dtApp.viewerReady && window.__dtApp.viewerReady())", 40000);
  if (!booted) report.problems.push('启动未在 40s 内完成（bootDone/viewerReady）');
  await sleep(1900);
  await capture(s, '02-overview', { detail: { booted } });

  // 3) 详情：进入屏锦，等场景切换 + 全息实体化完成（骨架屏收起）
  await s.ev("window.__dtApp.gotoStation('pj')");
  await s.wait("window.__dtApp.isDetailOpen() && window.__dtApp.currentStation() === 'pj'", 6000);
  const pjScene = await s.wait("document.body.dataset.scene === 'pj'", 15000);
  const pjSkel = await s.wait(SKEL_DONE, 26000);
  // 命中后台预构建缓存时骨架屏会立即收起，查看器的缩短版全息转场与相机推进仍在播放 → 统一再等稳定
  await sleep(SETTLE_MS);
  const stDetail = {
    scene: await s.ev('document.body.dataset.scene'),
    skeletonHidden: pjSkel,
    viewerError: await s.ev('window.__dtApp.viewerError()')
  };
  if (!pjScene) report.problems.push('详情场景未切到 pj');
  if (!pjSkel) report.problems.push('详情加载骨架屏未在 26s 内收起');
  if (stDetail.viewerError) report.problems.push('详情查看器错误态：' + JSON.stringify(stDetail.viewerError));
  await capture(s, '03-detail', { detail: stDetail });

  // 4) 切站：详情内切到下一站（忠县）
  await s.ev("window.__dtApp.stepStation(1)");
  const zxStation = await s.wait("window.__dtApp.currentStation() === 'zx'", 6000);
  const zxScene = await s.wait("document.body.dataset.scene === 'zx'", 15000);
  const zxSkel = await s.wait(SKEL_DONE, 26000);
  await sleep(SETTLE_MS);
  const stSwitch = {
    station: await s.ev('window.__dtApp.currentStation()'),
    scene: await s.ev('document.body.dataset.scene'),
    skeletonHidden: zxSkel,
    viewerError: await s.ev('window.__dtApp.viewerError()')
  };
  if (!zxStation) report.problems.push('切站后当前站未变为 zx');
  if (!zxScene) report.problems.push('切站场景未切到 zx');
  if (!zxSkel) report.problems.push('切站加载骨架屏未在 26s 内收起');
  if (stSwitch.viewerError) report.problems.push('切站查看器错误态：' + JSON.stringify(stSwitch.viewerError));
  await capture(s, '04-switch', { detail: stSwitch });

  // 5) 编辑器工作区：独立页面（空工程默认视图，不依赖用户存档）
  await s.navigate(pageUrl('管道程序化建模工具.html'));
  const pfReady = await s.wait("typeof PF === 'object' && !!PF.renderer && !!PF.ST", 40000);
  if (!pfReady) report.problems.push('编辑器未就绪（PF.renderer）');
  await sleep(2500);
  await capture(s, '05-editor', { detail: { editorReady: pfReady } });

  // 6) 模型库：点击顶部“模型库”入口，等浮窗展开
  await s.ev("(function(){var b=document.getElementById('tbQuickLib'); if (!b) return false; b.click(); return true;})()");
  const libOn = await s.wait("(function(){var e=document.getElementById('libMgr'); return !!e && e.classList.contains('on') && e.getBoundingClientRect().width > 100;})()", 8000);
  if (!libOn) report.problems.push('模型库浮窗未打开');
  await sleep(1200);
  await capture(s, '06-library', { detail: { libraryOpen: libOn } });
} catch (e) {
  report.problems.push('脚本异常：' + (e && e.stack || e));
} finally {
  if (s) {
    report.pageErrors = s.errors.slice(0, 20);
    try { await s.close(); } catch (e) {}
  }
}

const orderOk = VIEW_ORDER.every(id => report.views.some(v => v.id === id));
const ok = orderOk && report.problems.length === 0;

if (UPDATE && ok) {
  fs.mkdirSync(BASELINE_DIR, { recursive: true });
  for (const v of report.views) {
    fs.writeFileSync(path.join(BASELINE_DIR, VIEW_META[v.id].file), capturedBufs.get(v.id));
  }
  writeJson(path.join(BASELINE_DIR, 'manifest.json'), {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    viewport: [W, H],
    dsf: DSF,
    format: 'jpeg',
    jpegQuality: JPEG_QUALITY,
    maskTopPx: TOP_MASK_PX,
    diffHint: HINT,
    runtime: { headless: true, browser: 'Microsoft Edge (headless)', node: process.version, platform: process.platform + '-' + process.arch },
    views: report.views.map(v => ({ id: v.id, name: v.name, file: VIEW_META[v.id].file, bytes: v.bytes, sha256: v.sha256, state: VIEW_META[v.id].state, expect: VIEW_META[v.id].expect }))
  });
  report.baselineUpdated = true;
}

report.ok = ok;
report.elapsedMs = Date.now() - tRun;
writeJson(path.join(OUT_DIR, 'report.json'), report);
console.log(`[shots] ${ok ? 'OK' : 'FAIL'} views=${report.views.length}/${VIEW_ORDER.length} warnings=${report.warnings.length} problems=${report.problems.length}${report.baselineUpdated ? ' baseline=updated' : ''} (${report.elapsedMs} ms)`);
for (const p of report.problems) console.log('  ! ' + p);
for (const w of report.warnings) console.log('  ~ ' + w);
console.log(`[shots] report → ${path.relative(ROOT, path.join(OUT_DIR, 'report.json')).replace(/\\/g, '/')}`);
process.exit(ok ? 0 : 1);
