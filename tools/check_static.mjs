// L0 静态门禁：语法检查 + 关键文件存在性 + 数据文件可解析
// 用法：node tools/check_static.mjs
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JS_FILES = [
  'js/app.js', 'js/shell.js', 'js/comm.js', 'js/link.js',
  'desktop/main.js', 'desktop/device-link.js', 'desktop/preload.js', 'desktop/viewer-preload.js',
  'station-data.js', 'basemap-data.js', 'admin-data.js', 'viewer/pf-app.js'
];
const REQUIRED = ['index.html', '管道程序化建模工具.html', 'package.json', 'css/app.css', 'css/viewer.css', 'tiles'];
const fails = [];
const t0 = Date.now();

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
