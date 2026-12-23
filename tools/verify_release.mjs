/* 交付目录独立校验（B-02）：直接读磁盘核验，不依赖 make_release 的中间状态
   检查项（任一不满足即硬失败）：
     1. Engine/ 与 Engine/VERSION.txt 字段齐全
     2. VERSION.txt.sourceHash 与当前源码重算值一致；commit 与 git HEAD 一致（有 git 时）
     3. Content/manifest.json 存在、schemaVersion 1/2；记录文件 size/sha256 与磁盘一致；
        schemaVersion=2 时校验 manifest.assets 中 GLB 的哈希、体积/draw call/贴图预算与 .pkg.assets 一致；
        complete 标志与 pkg/res 存在性一致
     4. Content/ 文件集合与 manifest 完全一致：清单未登记的多余文件直接失败
     5. 缺站资源包默认失败；仅显式 --allow-demo 时放行（演示交付口径）
     6. 读取交付目录自身 Engine/resources/app.asar，比对第一方运行时文件 sha256 与当前源码
   用法：node tools/verify_release.mjs [--dir <交付目录>] [--strict] [--allow-demo]
   退出码：0 通过；1 存在失败 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { computeSourceHash, SOURCE_FILES } from './gen_content_manifest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

let dir = path.join(ROOT, 'dist', '川渝输气管网数字孪生监控台');
let strict = false;
let allowDemo = false;
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--dir') dir = path.resolve(process.argv[++i] || '');
  else if (a.startsWith('--dir=')) dir = path.resolve(a.slice(6));
  else if (a === '--strict') strict = true;
  else if (a === '--allow-demo') allowDemo = true;
}

const fails = [];
function pass(msg) { console.log('[PASS] ' + msg); }
function fail(msg) { fails.push(msg); console.log('[FAIL] ' + msg); }
function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function isHex64(s) { return /^[0-9a-f]{64}$/.test(String(s || '')); }
function gitHead() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: ROOT, encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch (e) { return ''; }
}

if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
  console.log('[verify:release] FAILED（交付目录不存在：' + dir + '）');
  process.exit(1);
}
console.log('[verify:release] 校验交付目录：' + dir);

/* 1. Engine/ */
const engineDir = path.join(dir, 'Engine');
if (fs.existsSync(engineDir) && fs.statSync(engineDir).isDirectory()) pass('Engine/ 存在');
else fail('Engine/ 缺失');
const licNotice = path.join(engineDir, 'licenses', 'THIRD_PARTY_NOTICES.txt');
if (fs.existsSync(licNotice)) pass('Engine/licenses/THIRD_PARTY_NOTICES.txt 存在');
else fail('Engine/licenses/THIRD_PARTY_NOTICES.txt 缺失（开源组件声明未随包）');

/* 2. Engine/VERSION.txt 与源码一致性 */
const versionFile = path.join(engineDir, 'VERSION.txt');
if (!fs.existsSync(versionFile)) {
  fail('Engine/VERSION.txt 缺失');
} else {
  const kv = {};
  for (const line of fs.readFileSync(versionFile, 'utf8').split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const need = ['version', 'buildTime', 'commit', 'sourceHash', 'electron'];
  const miss = need.filter(k => !kv[k]);
  if (miss.length) {
    fail('Engine/VERSION.txt 缺少字段：' + miss.join(', '));
  } else {
    pass('Engine/VERSION.txt 字段齐全（version=' + kv.version + ' · commit=' + kv.commit + ' · electron=' + kv.electron + '）');
    if (!isHex64(kv.sourceHash)) {
      fail('VERSION.txt sourceHash 不是 64 位小写 sha256 十六进制：' + kv.sourceHash);
    } else {
      const expected = computeSourceHash(ROOT);
      if (kv.sourceHash !== expected) fail('VERSION.txt sourceHash 与当前源码不一致（交付 ' + kv.sourceHash.slice(0, 12) + ' ≠ 源码 ' + expected.slice(0, 12) + '，交付物已过期）');
      else pass('VERSION.txt sourceHash 与当前源码一致');
    }
    const head = gitHead();
    if (head && kv.commit !== head) fail('VERSION.txt commit 与当前 HEAD 不一致（交付 ' + kv.commit + ' ≠ HEAD ' + head + '）');
    else if (head) pass('VERSION.txt commit 与当前 HEAD 一致（' + head + '）');
  }
}

/* 3/4. Content/manifest.json、文件哈希、文件集合、缺站口径 */
const contentDir = path.join(dir, 'Content');
const manifestFile = path.join(contentDir, 'manifest.json');
let manifest = null;
if (!fs.existsSync(manifestFile)) {
  fail('Content/manifest.json 缺失');
} else {
  try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); }
  catch (e) { fail('Content/manifest.json 解析失败：' + e.message); }
}
if (manifest) {
  if (manifest.schemaVersion !== 1 && manifest.schemaVersion !== 2) fail('manifest.schemaVersion 应为 1 或 2，实际 ' + manifest.schemaVersion);
  else pass('manifest.schemaVersion = ' + manifest.schemaVersion);
  if (!Array.isArray(manifest.stations) || !manifest.stations.length) {
    fail('manifest.stations 为空或非数组');
  } else {
    const allowed = new Set(['manifest.json']);
    let badFiles = 0;
    let badFlag = 0;
    const completeList = [];
    const missingList = [];
    for (const st of manifest.stations) {
      const code = String((st && st.code) || '');
      for (const kind of ['pkg', 'res', 'glb']) {
        const ent = st && st[kind];
        if (!ent) continue;
        const name = String(ent.name || '');
        const expectName = code + '.' + kind;
        const file = path.join(contentDir, name);
        if (name !== expectName) {
          badFiles++;
          fail('manifest 中 ' + code + ' 的 ' + kind + ' 文件名异常：' + name + '（应为 ' + expectName + '）');
          continue;
        }
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
          badFiles++;
          fail('manifest 记录的文件不存在：' + name);
          continue;
        }
        allowed.add(name);
        const st2 = fs.statSync(file);
        if (st2.size !== ent.size) {
          badFiles++;
          fail(name + ' 大小与清单不一致（磁盘 ' + st2.size + '，清单 ' + ent.size + '）');
          continue;
        }
        if (sha256File(file) !== ent.sha256) {
          badFiles++;
          fail(name + ' sha256 与清单不一致（文件被替换或损坏）');
          continue;
        }
      }
      const isComplete = !!(st && st.pkg && st.res);
      if (!!(st && st.complete) !== isComplete) {
        badFlag++;
        fail('站 ' + code + ' 的 complete 标志与 pkg/res 存在性不一致');
      }
      const ae = manifest.assets && manifest.assets[code];
      if (ae || st.glb) {
        if (!ae) { fail('站 ' + code + ' 有 GLB 但 manifest.assets 缺索引'); continue; }
        const glbName = ae.name || code + '.glb';
        const gf = path.join(contentDir, glbName);
        if (!fs.existsSync(gf)) { fail('manifest.assets.' + code + ' 文件不存在：' + glbName); continue; }
        allowed.add(glbName);
        if (fs.statSync(gf).size !== ae.bytes || sha256File(gf) !== ae.sha256) { fail('GLB ' + glbName + ' 与 manifest.assets 哈希/体积不一致'); continue; }
        if (ae.bytes > 15 * 1024 * 1024) fail('GLB ' + glbName + ' 超 15MB 预算：' + ae.bytes);
        if (ae.drawCalls > 120) fail('GLB ' + glbName + ' draw call 超 120 预算：' + ae.drawCalls);
        if (ae.maxTex > 2048) fail('GLB ' + glbName + ' 贴图超 2K 预算：' + ae.maxTex);
        const pkgFile = path.join(contentDir, code + '.pkg');
        try {
          const pb = fs.readFileSync(pkgFile);
          const body = pb.toString('ascii', 0, 4) === 'GTPK' ? pb.subarray(8) : pb;
          const raw = (pb.toString('ascii', 0, 4) === 'GTPK' && (pb[5] & 1)) ? zlib.gunzipSync(body) : body;
          const pj = JSON.parse(raw.toString('utf8'));
          if (!pj.assets || pj.assets.schemaVersion !== 2 || pj.assets.sha256 !== ae.sha256) fail(code + '.pkg 的 assets 索引与 GLB 不一致');
        } catch (eP) { fail(code + '.pkg assets 校验失败：' + eP.message); }
      }
      if (st && st.complete) completeList.push(code); else missingList.push(code);
    }
    // Content/ 文件集合：清单外多余文件直接失败（防止夹带未登记模型/临时文件）
    if (fs.existsSync(contentDir)) {
      const lowerAllowed = new Set(Array.from(allowed, n => n.toLowerCase()));
      const extras = fs.readdirSync(contentDir, { withFileTypes: true })
        .filter(e => e.isFile() && !lowerAllowed.has(e.name.toLowerCase()))
        .map(e => e.name);
      if (extras.length) fail('Content/ 存在清单未登记的多余文件：' + extras.join(', '));
      else pass('Content/ 文件集合与 manifest 一致（无多余文件）');
    }
    if (!badFiles) pass('manifest 内文件大小与 sha256 全部与磁盘一致（' + manifest.stations.length + ' 站）');
    if (!badFlag) pass('manifest complete 标志与文件存在性一致');
    if (completeList.length >= 1) pass('齐全站场 ' + completeList.length + ' 个：' + completeList.join(', '));
    else fail('无任何齐全站场（complete=true 数量为 0）');
    if (missingList.length) {
      const msg = '缺站资源包：' + missingList.join(', ');
      if (allowDemo) pass(msg + '（--allow-demo 演示交付已显式放行）');
      else fail(msg + '（缺站需补齐资源包，或显式加 --allow-demo 按演示口径交付）');
    } else {
      pass('全部 ' + manifest.stations.length + ' 站资源包齐全');
    }
  }
}

/* 5. 交付目录自身的 app.asar 与当前源码一致性 */
const asarArchive = path.join(engineDir, 'resources', 'app.asar');
const asarTargets = [...new Set([
  ...SOURCE_FILES,
  'desktop/viewer-preload.js', 'js/tiles/scheduler.js',
  'station-data.js', 'basemap-data.js', 'admin-data.js'
])];
let asarMod = null;
try { asarMod = require('@electron/asar'); } catch (e) { asarMod = null; }
if (!asarMod || typeof asarMod.extractFile !== 'function') {
  fail('未找到 @electron/asar，无法校验交付 app.asar 与源码一致性');
} else if (!fs.existsSync(asarArchive)) {
  fail('交付目录缺少 Engine/resources/app.asar：' + asarArchive);
} else {
  let mismatched = 0;
  for (const rel of asarTargets) {
    try {
      let packed = null;
      try { packed = asarMod.extractFile(asarArchive, rel); } catch (e1) { packed = asarMod.extractFile(asarArchive, rel.split('/').join(path.sep)); }
      const srcBuf = fs.readFileSync(path.join(ROOT, rel));
      const ph = crypto.createHash('sha256').update(packed).digest('hex');
      const sh = crypto.createHash('sha256').update(srcBuf).digest('hex');
      if (ph !== sh) {
        mismatched++;
        fail('app.asar 内 ' + rel + ' 与源码不一致（asar ' + ph.slice(0, 12) + ' ≠ 源码 ' + sh.slice(0, 12) + '）');
      }
    } catch (e) {
      mismatched++;
      fail('无法读取 app.asar 内 ' + rel + '：' + (e && e.message ? e.message : String(e)));
    }
  }
  if (!mismatched) pass('交付目录 app.asar 与当前源码一致（' + asarTargets.length + ' 个第一方文件）');
}

/* 汇总 */
console.log('---');
if (fails.length) {
  console.log('[verify:release] FAILED（失败 ' + fails.length + ' 项）');
  process.exit(1);
}
console.log('[verify:release] PASS' + (strict ? '（strict）' : ''));
