/* Content 资源清单生成器（B-01 / A-01 机制部分）：
   - 用 node:vm 读取 station-data.js（浏览器全局写法），取得全部站场与其资源代号（code，如 CK-01）
   - 扫描 Content 目录下的 <CODE>.pkg / <CODE>.res，生成 manifest.json：
     {
       schemaVersion: 1,
       generatedAt: ISO 时间,
       stations: [{ code, complete, pkg: { name, size, sha256 } | null, res: { name, size, sha256 } | null }],
       missing: [缺包站代号...]
     }
   - complete 判定：pkg 与 res 同时存在；缺失的包字段为 null
   - 用法：node tools/gen_content_manifest.mjs [--dir <Content 目录>]（默认扫描项目根 Content/）
   - 同时导出 buildManifest / writeManifest / computeSourceHash / loadStations 供发布与校验脚本复用
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 源码哈希的固定文件顺序（VERSION.txt.sourceHash 与 app:info 开发模式共用此口径）
// 覆盖面＝全部第一方运行时源文件（31 项）：入口 html → 样式 → 展示端 js → 编辑器 html →
// 查看器 parts（按 HTML 加载顺序）→ 查看器主程序/增强脚本 → 主进程/预加载。
// 不含第三方 vendor（three.min.js / pako.js / utif.js / fbx-loader.js）。
// 排序只服务确定性哈希，不要求等于 HTML 加载顺序（后者由 tools/check_static.mjs 断言）。
// 必须与 desktop/main.js 内的 SOURCE_FILES 逐项一致（test/manifest.test.mjs 有漂移守卫）。
export const SOURCE_FILES = [
  'index.html',
  'css/app.css', 'css/viewer.css',
  'js/app.js', 'js/comm.js', 'js/shell.js', 'js/link.js', 'js/state/map-nav.js', 'js/state/data-snapshot.js', 'js/state/camera-motion.js', 'js/state/map-engine.js', 'js/state/detail-view.js', 'js/state/viewer-host.js',
  '管道程序化建模工具.html',
  'viewer.html',
  'viewer/parts/geo-basic.js', 'viewer/parts/geo-path.js',
  'viewer/parts/geo-vessel.js', 'viewer/parts/geo-ladder.js',
  'viewer/state/station-machine.js',
  'viewer/state/viewer-diag.js', 'viewer/state/viewer-bridge.js',
  'viewer/vendor/meshopt_decoder.js', 'viewer/vendor/GLTFLoader.js',
  'viewer/pf-app.js',
  'viewer/sky.js', 'viewer/ui-v1.js', 'viewer/ui-v2.js', 'viewer/ui-v3.js',
  'viewer/shot-mode.js', 'viewer/audit-mode.js',
  'desktop/main.js', 'desktop/device-link.js', 'desktop/preload.js', 'desktop/diag-export.js'
];

export function computeSourceHash(root = ROOT) {
  const h = crypto.createHash('sha256');
  for (const rel of SOURCE_FILES) {
    let buf;
    try { buf = fs.readFileSync(path.join(root, rel)); } catch (e) { buf = Buffer.alloc(0); }
    h.update(rel + '\0');
    h.update(buf);
    h.update('\0');
  }
  return h.digest('hex');
}

export function loadStations() {
  const file = path.join(ROOT, 'station-data.js');
  const src = fs.readFileSync(file, 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(src, sandbox, { filename: 'station-data.js', timeout: 2000 });
  const data = sandbox.window && sandbox.window.GAS_DATA;
  if (!data || !Array.isArray(data.stations)) throw new Error('station-data.js 未提供 GAS_DATA.stations');
  // Array.from 在主 realm 生成新数组（vm 里 map 出来的数组原型不同，deepStrictEqual 会判不等）
  return Array.from(data.stations, s => ({
    id: String((s && s.id) || ''),
    name: String((s && s.name) || ''),
    code: String((s && s.code) || '').trim()
  }));
}

const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

function scanFile(dir, fileName) {
  if (!SAFE_NAME.test(fileName)) return null;
  const file = path.join(dir, fileName);
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    return { name: fileName, size: st.size, sha256 };
  } catch (e) { return null; }
}

export function buildManifest(contentDir, stationsOverride) {
  const dir = path.resolve(contentDir);
  const stations = Array.isArray(stationsOverride) ? stationsOverride : loadStations();
  // A-5：保留离线压缩产物索引（assets 段），避免发行构建重写 manifest.json 时丢失 GLB 哈希/预算
  let prevAssets = null;
  try { prevAssets = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).assets || null; } catch (e) {}
  const entries = [];
  const missing = [];
  let hasGlb = false;
  for (const st of stations) {
    const code = String((st && st.code) || '').trim();
    if (!code || !SAFE_NAME.test(code)) {
      // 数据源缺少资源代号：记为不完整，不参与文件扫描
      const label = code || String((st && st.id) || 'unknown');
      entries.push({ code: label, complete: false, pkg: null, res: null });
      missing.push(label);
      continue;
    }
    const pkg = scanFile(dir, code + '.pkg');
    const res = scanFile(dir, code + '.res');
    const glb = scanFile(dir, code + '.glb');
    if (glb) hasGlb = true;
    const complete = !!(pkg && res);
    entries.push(glb ? { code, complete, pkg, res, glb } : { code, complete, pkg, res });
    if (!complete) missing.push(code);
  }
  const out = { schemaVersion: hasGlb ? 2 : 1, generatedAt: new Date().toISOString(), stations: entries, missing };
  if (hasGlb && prevAssets) out.assets = prevAssets;
  return out;
}

export function writeManifest(contentDir, manifest) {
  const dir = path.resolve(contentDir);
  const m = manifest || buildManifest(dir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'manifest.json');
  fs.writeFileSync(file, JSON.stringify(m, null, 2) + '\n', 'utf8');
  return { file, manifest: m };
}

function isMainModule() {
  try {
    const a = path.resolve(process.argv[1] || '');
    const b = path.resolve(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch (e) { return false; }
}

function comparableManifest(m) {
  const c = JSON.parse(JSON.stringify(m || {}));
  delete c.generatedAt;
  if (c.assets) delete c.assets.generatedAt;
  return JSON.stringify(c);
}

if (isMainModule()) {
  try {
    let dir = path.join(ROOT, 'Content');
    let ifChanged = false;
    for (let i = 2; i < process.argv.length; i++) {
      const a = process.argv[i];
      if (a === '--dir') dir = path.resolve(process.argv[++i] || '');
      else if (a.startsWith('--dir=')) dir = path.resolve(a.slice(6));
      else if (a === '--if-changed') ifChanged = true;
    }
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      console.error('[manifest] 目录不存在：' + dir);
      process.exit(1);
    }
    const m = buildManifest(dir);
    const file = path.join(dir, 'manifest.json');
    if (ifChanged && fs.existsSync(file)) {
      let prev = null;
      try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
      if (prev && comparableManifest(prev) === comparableManifest(m)) {
        console.log('[manifest] 无变化，跳过写入 ' + file);
        process.exit(0);
      }
    }
    writeManifest(dir, m);
    const ok = m.stations.filter(s => s.complete).map(s => s.code);
    console.log('[manifest] 写入 ' + file);
    console.log('[manifest] 站场 ' + m.stations.length + ' · 齐全 ' + ok.length + ' [' + ok.join(', ') + ']' +
      ' · 缺包 ' + m.missing.length + ' [' + m.missing.join(', ') + ']');
    process.exit(0);
  } catch (e) {
    console.error('[manifest] 生成失败：' + (e && e.message ? e.message : String(e)));
    process.exit(1);
  }
}
