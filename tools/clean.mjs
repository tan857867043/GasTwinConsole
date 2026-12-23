// 清理可重建产物（不触碰交付目录与源码）
// 用法：node tools/clean.mjs [--all]
//   默认：删除 dist/win-unpacked*、dist/builder-debug.yml、dist/builder-effective-config.yaml
//   --all：额外删除 dist/ 下全部内容（含交付目录，需随后重新 release）
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const all = process.argv.includes('--all');
let freed = 0;

function dirSize(p) {
  let total = 0;
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.size;
    for (const f of fs.readdirSync(p)) total += dirSize(path.join(p, f));
  } catch (e) {}
  return total;
}
function rm(p) {
  if (!fs.existsSync(p)) return;
  const sz = dirSize(p);
  fs.rmSync(p, { recursive: true, force: true });
  freed += sz;
  console.log('  removed ' + path.relative(ROOT, p) + ' (' + (sz / 1048576).toFixed(1) + ' MB)');
}

if (!fs.existsSync(DIST)) { console.log('[clean] dist/ 不存在，无需清理'); process.exit(0); }
if (all) {
  for (const f of fs.readdirSync(DIST)) rm(path.join(DIST, f));
} else {
  for (const name of ['win-unpacked', 'win-unpacked.tmp', 'builder-debug.yml', 'builder-effective-config.yaml']) {
    rm(path.join(DIST, name));
  }
}
console.log(`[clean] 释放约 ${(freed / 1048576).toFixed(1)} MB`);
