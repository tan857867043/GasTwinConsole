// L0 静态门禁：语法检查 + 关键文件存在性 + 数据文件可解析 + 查看器脚本加载顺序
// 用法：node tools/check_static.mjs
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_FILES = [
  'js/app.js', 'js/shell.js', 'js/comm.js', 'js/link.js', 'js/state/map-nav.js', 'js/state/data-snapshot.js', 'js/state/camera-motion.js', 'js/state/map-engine.js', 'js/state/detail-view.js', 'js/state/viewer-host.js', 'js/tiles/scheduler.js',
  'desktop/main.js', 'desktop/device-link.js', 'desktop/preload.js', 'desktop/viewer-preload.js',
  'station-data.js', 'basemap-data.js', 'admin-data.js', 'viewer/pf-app.js',
  'viewer/parts/geo-basic.js', 'viewer/parts/geo-path.js',
  'viewer/parts/geo-vessel.js', 'viewer/parts/geo-ladder.js',
  'viewer/state/station-machine.js',
  'viewer/state/viewer-diag.js', 'viewer/state/viewer-bridge.js',
  'viewer/vendor/meshopt_decoder.js', 'viewer/vendor/GLTFLoader.js'
];
const REQUIRED = ['index.html', '管道程序化建模工具.html', 'viewer.html', 'package.json', 'css/app.css', 'css/viewer.css', 'tiles'];
const fails = [];
const t0 = Date.now();

/* 查看器脚本顺序断言（V-05 拆分后纯几何工厂在 viewer/parts/）：
   只做必需路径断言，不追求通用 HTML 解析——把 HTML 里的 <script src="viewer/…"> 按出现顺序列出来，
   校验 4 个 parts 各被引用一次、都在 viewer/pf-app.js 之前，且 geo-basic 先于 geo-path / geo-ladder，
   并且 viewer/three.min.js 先于全部 parts（parts 直接依赖全局 THREE）。
   HTML 注释里的 script 不算加载（先剥注释），src 上的 ?v= 缓存串不参与比较。 */
const VIEWER_HTML = 'viewer.html';
const EDITOR_HTML = '管道程序化建模工具.html';
const VIEWER_APP = 'viewer/pf-app.js';
const VIEWER_THREE = 'viewer/three.min.js';
const VIEWER_PARTS = [
  'viewer/parts/geo-basic.js', 'viewer/parts/geo-path.js',
  'viewer/parts/geo-vessel.js', 'viewer/parts/geo-ladder.js'
];
// P0.1 状态机模块：必须恰好引用一次且早于 pf-app.js（pf-app 在 IIFE 顶部读取 window.PF_STATE.StationMachine）
const VIEWER_STATE = ['viewer/state/station-machine.js', 'viewer/state/viewer-diag.js', 'viewer/state/viewer-bridge.js'];
// P1 A-4：GLB 解码器与 GLTFLoader（r149 官方适配）必须早于 pf-app.js、晚于 three.min.js
const VIEWER_VENDOR = ['viewer/vendor/meshopt_decoder.js', 'viewer/vendor/GLTFLoader.js'];
function checkViewerScriptOrder() {
  const out = [];
  let html = '';
  try { html = fs.readFileSync(path.join(ROOT, VIEWER_HTML), 'utf8'); }
  catch (e) { return [`无法读取 ${VIEWER_HTML}: ${e.message}`]; }
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const order = [];
  for (const tag of (clean.match(/<script\b[^>]*>/gi) || [])) {
    const m = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!m) continue;
    const src = m[1].trim().split(/[?#]/)[0];
    if (/^viewer\//i.test(src)) order.push(src);
  }
  const pos = name => order.indexOf(name);
  const cnt = name => order.filter(x => x === name).length;
  for (const p of [...VIEWER_STATE, ...VIEWER_VENDOR, ...VIEWER_PARTS, VIEWER_APP]) {
    const n = cnt(p);
    if (n === 0) out.push(`${VIEWER_HTML} 未引用 ${p}`);
    else if (n > 1) out.push(`${VIEWER_HTML} 重复引用 ${p}（${n} 次）`);
  }
  if (out.length) return out;
  const nThree = cnt(VIEWER_THREE);
  if (nThree === 0) out.push(`${VIEWER_HTML} 未引用 ${VIEWER_THREE}`);
  else if (nThree > 1) out.push(`${VIEWER_HTML} 重复引用 ${VIEWER_THREE}（${nThree} 次）`);
  else if (VIEWER_PARTS.some(p => pos(VIEWER_THREE) > pos(p))) {
    out.push(`${VIEWER_THREE} 必须在 viewer/parts/* 之前加载（parts 依赖全局 THREE）`);
  }
  for (const p of [...VIEWER_STATE, ...VIEWER_VENDOR]) {
    if (pos(VIEWER_THREE) > pos(p)) out.push(`${VIEWER_THREE} 必须在 ${p} 之前加载（依赖全局 THREE）`);
    if (pos(p) > pos(VIEWER_APP)) out.push(`${p} 必须在 ${VIEWER_APP} 之前加载（位置 ${pos(p)} > ${pos(VIEWER_APP)}）`);
  }
  for (const p of VIEWER_PARTS) {
    if (pos(p) > pos(VIEWER_APP)) out.push(`${p} 必须在 ${VIEWER_APP} 之前加载（位置 ${pos(p)} > ${pos(VIEWER_APP)}）`);
  }
  for (const dep of ['viewer/parts/geo-path.js', 'viewer/parts/geo-ladder.js']) {
    if (pos('viewer/parts/geo-basic.js') > pos(dep)) out.push(`viewer/parts/geo-basic.js 必须先于 ${dep} 加载`);
  }
  return out;
}

for (const f of JS_FILES) {
  const abs = path.join(ROOT, f);
  if (!fs.existsSync(abs)) { fails.push(`缺少文件 ${f}`); continue; }
  try {
    execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe' });
  } catch (e) {
    const msg = String(e.stderr || e.message || '').split('\n').slice(0, 4).join(' | ');
    fails.push(`语法错误 ${f}: ${msg}`);
  }
}
for (const f of REQUIRED) {
  if (!fs.existsSync(path.join(ROOT, f))) fails.push(`缺少必需文件/目录 ${f}`);
}
fails.push(...checkViewerScriptOrder());
/* CSP 内联脚本哈希校验：index.html 与查看器页的 CSP 用 sha256 白名单放行内联脚本；
   内联脚本一改而哈希忘更，会导致整段启动逻辑被 CSP 拦截（__dtApp 不存在、smoke/detail 全红）。
   同时禁止 connect-src 放行任意 http:/https:。 */
function checkInlineCspHash() {
  const out = [];
  for (const file of ['index.html', VIEWER_HTML, EDITOR_HTML]) {
    try {
      const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
      const meta = /<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*content="([^"]*)"/i.exec(html);
      if (!meta) { out.push(`${file} 缺少 Content-Security-Policy meta`); continue; }
      const allow = Array.from(meta[1].matchAll(/sha256-([A-Za-z0-9+/=]+)/g), m => m[1]);
      const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
      let m;
      while ((m = re.exec(html))) {
        const h = crypto.createHash('sha256').update(m[1], 'utf8').digest('base64');
        if (!allow.includes(h)) out.push(`${file} 内联脚本 sha256(${h.slice(0, 12)}…) 未在 CSP 白名单中（CSP 会拦截该脚本）`);
      }
      const conn = /connect-src([^;]*)/i.exec(meta[1]);
      if (conn && /(^|\s)https?:/i.test(conn[1])) out.push(`${file} CSP connect-src 不应放行任意 http:/https:`);
    } catch (e) { out.push(`${file} CSP 校验失败: ${e.message}`); }
  }
  return out;
}
fails.push(...checkInlineCspHash());
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  if (!pkg.scripts || !pkg.scripts.smoke) fails.push('package.json 缺少 scripts.smoke');
  if (!pkg.build || !Array.isArray(pkg.build.files)) fails.push('package.json 缺少 build.files 白名单');
} catch (e) { fails.push('package.json 解析失败: ' + e.message); }

const ms = Date.now() - t0;
if (fails.length) {
  console.log(`[check] FAIL (${fails.length})`);
  fails.forEach(f => console.log('  - ' + f));
  process.exit(1);
}
console.log(`[check] PASS (${JS_FILES.length} JS files, ${REQUIRED.length} required paths, ${ms} ms)`);
