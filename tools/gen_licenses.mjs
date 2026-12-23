/* 第三方组件声明生成器：扫描 node_modules 与随包 vendor 文件头，输出确定性的 THIRD_PARTY_NOTICES.txt。
   用法：node tools/gen_licenses.mjs [--out <文件>] */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let outFile = path.join(ROOT, 'THIRD_PARTY_NOTICES.txt');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') outFile = path.resolve(process.argv[++i] || outFile);
}

const VENDOR = [
  ['viewer/three.min.js', 'Three.js r149', 'MIT'],
  ['viewer/vendor/GLTFLoader.js', 'three.js r149 GLTFLoader + BufferGeometryUtils', 'MIT'],
  ['viewer/vendor/meshopt_decoder.js', 'meshoptimizer 1.3 meshopt_decoder', 'MIT'],
  ['viewer/pako.js', 'pako 1.0.11', 'MIT'],
  ['viewer/utif.js', 'UTIF.js', 'MIT'],
  ['viewer/fbx-loader.js', 'three.js r149 FBXLoader + TGALoader', 'MIT'],
  ['viewer/sky.js', 'three.js Preetham Sky', 'MIT']
];

function headerSnippet(file, maxLines = 12) {
  let txt = '';
  try {
    txt = fs.readFileSync(path.join(ROOT, file), 'utf8').slice(0, 4000);
  } catch (e) { return []; }
  const lines = txt.split(/\r?\n/).slice(0, maxLines).map(s => s.trim());
  return lines.filter(s => /@license|copyright|spdx|licen[cs]e|\(MIT|MIT[),]|BSD|Apache|based on/i.test(s));
}

function scanNodeModules(dir, acc, seenDirs) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name === '.bin' || ent.name === '.cache') continue;
    const full = path.join(dir, ent.name);
    if (seenDirs.has(full)) continue;
    seenDirs.add(full);
    if (ent.name.startsWith('@')) { scanNodeModules(full, acc, seenDirs); continue; }
    const pj = path.join(full, 'package.json');
    if (fs.existsSync(pj)) {
      try {
        const p = JSON.parse(fs.readFileSync(pj, 'utf8'));
        const lic = typeof p.license === 'string' ? p.license : (p.license && p.license.type) || (Array.isArray(p.licenses) ? p.licenses.map(x => x.type).join(' OR ') : '');
        const key = (p.name || ent.name) + '@' + (p.version || '?');
        if (!acc.has(key)) acc.set(key, { name: p.name || ent.name, version: p.version || '?', license: lic || 'UNKNOWN' });
      } catch (e) {}
      const nested = path.join(full, 'node_modules');
      if (fs.existsSync(nested)) scanNodeModules(nested, acc, seenDirs);
    }
  }
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const mods = new Map();
scanNodeModules(path.join(ROOT, 'node_modules'), mods, new Set());
const sorted = Array.from(mods.values()).sort((a, b) => (a.name + '@' + a.version).localeCompare(b.name + '@' + b.version));

const lines = [];
lines.push('第三方组件声明 / Third-Party Notices');
lines.push('='.repeat(60));
lines.push('项目：' + (pkg.description || pkg.name) + ' ' + (pkg.version || ''));
lines.push('项目自身许可：' + (pkg.license || 'UNLICENSED') + '（内部交付）');
lines.push('生成方式：node tools/gen_licenses.mjs（node_modules 与随包 vendor 文件头自动汇总）');
lines.push('');
lines.push('一、随运行时/安装包分发的第三方组件');
lines.push('-'.repeat(60));
for (const [file, name, lic] of VENDOR) {
  if (!fs.existsSync(path.join(ROOT, file))) continue;
  lines.push('* ' + name + ' — ' + lic + ' — ' + file);
  const snip = headerSnippet(file);
  for (const s of snip.slice(0, 4)) lines.push('    ' + s);
}
const electron = sorted.find(m => m.name === 'electron');
lines.push('* Electron ' + (electron ? electron.version : '') + ' — MIT — Chromium / Node.js（随 Electron 分发，许可见 Engine/licenses/）');
lines.push('');
lines.push('二、node_modules 中的构建/运行依赖（共 ' + sorted.length + ' 项）');
lines.push('-'.repeat(60));
for (const m of sorted) lines.push(m.name + '@' + m.version + ' — ' + m.license);
lines.push('');
lines.push('说明：Electron 分发的 Chromium/Node 许可全文随交付包置于 Engine/licenses/LICENSE.electron.txt 与 LICENSES.chromium.html。');
lines.push('');

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, lines.join('\n'), 'utf8');
console.log('[licenses] 写入 ' + path.relative(ROOT, outFile) + '（node_modules ' + sorted.length + ' 项，vendor ' + VENDOR.length + ' 项）');
