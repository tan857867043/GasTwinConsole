/* 交付目录独立校验（B-02）：直接读磁盘核验，不依赖 make_release 的中间状态
   检查项：
     1. Engine/ 存在
     2. Engine/VERSION.txt 字段齐全（version/buildTime/commit/sourceHash/electron）
     3. Content/manifest.json 存在、schemaVersion 1/2；每个记录文件 size/sha256 与磁盘一致；
        schemaVersion=2 时额外校验 manifest.assets 中 GLB 的哈希、体积/draw call/贴图预算与 .pkg.assets 一致；
        complete 标志与 pkg/res 存在性一致
     4. 至少 1 个站完整（complete=true）；缺站默认只告警（--strict 视为失败）
     5. 若 node_modules/@electron/asar 可用：比对 dist/win-unpacked/resources/app.asar 内
        index.html / js/app.js / desktop/main.js 的 sha256 与源码是否一致并打印结论（不一致默认告警）
   用法：node tools/verify_release.mjs [--dir <交付目录>] [--strict]
   退出码：0 通过（可带告警）；1 存在硬失败（或 --strict 下存在告警） */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

let dir = path.join(ROOT, 'dist', '川渝输气管网数字孪生监控台');
let strict = false;
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--dir') dir = path.resolve(process.argv[++i] || '');
  else if (a.startsWith('--dir=')) dir = path.resolve(a.slice(6));
  else if (a === '--strict') strict = true;
}

const fails = [];
const warns = [];
function pass(msg) { console.log('[PASS] ' + msg); }
function fail(msg) { fails.push(msg); console.log('[FAIL] ' + msg); }
function warn(msg) { warns.push(msg); console.log('[WARN] ' + msg); }
function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function isHex64(s) { return /^[0-9a-f]{64}$/.test(String(s || '')); }

if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
  console.log('[verify:release] FAILED（交付目录不存在：' + dir + '）');
  process.exit(1);
}
console.log('[verify:release] 校验交付目录：' + dir);

/* 1. Engine/ */
const engineDir = path.join(dir, 'Engine');
if (fs.existsSync(engineDir) && fs.statSync(engineDir).isDirectory()) pass('Engine/ 存在');
else fail('Engine/ 缺失');

/* 2. Engine/VERSION.txt */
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
    if (!isHex64(kv.sourceHash)) warn('VERSION.txt sourceHash 不是 64 位小写 sha256 十六进制：' + kv.sourceHash);
  }
}

/* 3/4. Content/manifest.json 与文件哈希 */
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
      // A-5：GLB 资产哈希、预算与 .pkg.assets 索引一致性
      const ae = manifest.assets && manifest.assets[code];
      if (ae || st.glb) {
        if (!ae) { fail('站 ' + code + ' 有 GLB 但 manifest.assets 缺索引'); continue; }
        const gf = path.join(contentDir, ae.name || code + '.glb');
        if (!fs.existsSync(gf)) { fail('manifest.assets.' + code + ' 文件不存在：' + ae.name); continue; }
        if (fs.statSync(gf).size !== ae.bytes || sha256File(gf) !== ae.sha256) { fail('GLB ' + ae.name + ' 与 manifest.assets 哈希/体积不一致'); continue; }
        if (ae.bytes > 15 * 1024 * 1024) fail('GLB ' + ae.name + ' 超 15MB 预算：' + ae.bytes);
        if (ae.drawCalls > 120) fail('GLB ' + ae.name + ' draw call 超 120 预算：' + ae.drawCalls);
        if (ae.maxTex > 2048) fail('GLB ' + ae.name + ' 贴图超 2K 预算：' + ae.maxTex);
        const pkgFile = path.join(contentDir, code + '.pkg');
        try {
          const zlib = require('node:zlib');
          const pb = fs.readFileSync(pkgFile);
          const body = pb.toString('ascii', 0, 4) === 'GTPK' ? pb.subarray(8) : pb;
          const raw = (pb.toString('ascii', 0, 4) === 'GTPK' && (pb[5] & 1)) ? zlib.gunzipSync(body) : body;
          const pj = JSON.parse(raw.toString('utf8'));
          if (!pj.assets || pj.assets.schemaVersion !== 2 || pj.assets.sha256 !== ae.sha256) fail(code + '.pkg 的 assets 索引与 GLB 不一致');
        } catch (eP) { fail(code + '.pkg assets 校验失败：' + eP.message); }
      }
      if (st && st.complete) completeList.push(code); else missingList.push(code);
    }
    if (!badFiles) pass('manifest 内文件大小与 sha256 全部与磁盘一致（' + manifest.stations.length + ' 站）');
    if (!badFlag) pass('manifest complete 标志与文件存在性一致');
    if (completeList.length >= 1) pass('齐全站场 ' + completeList.length + ' 个：' + completeList.join(', '));
    else fail('无任何齐全站场（complete=true 数量为 0）');
    if (missingList.length) {
      const msg = '缺站资源包：' + missingList.join(', ');
      if (strict) fail(msg + '（--strict 下缺站视为失败）');
      else warn(msg + '（缺站仅告警，--strict 才失败）');
    } else {
      pass('全部 ' + manifest.stations.length + ' 站资源包齐全');
    }
  }
}

/* 5. app.asar 与当前源码一致性（可选依赖；仅在校验源码构建产物时有意义） */
const asarArchive = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app.asar');
const asarTargets = ['index.html', 'js/app.js', 'desktop/main.js', 'js/state/map-nav.js',
  'js/tiles/scheduler.js', 'viewer/state/station-machine.js', 'viewer/vendor/GLTFLoader.js'];
let asarMod = null;
try { asarMod = require('@electron/asar'); } catch (e) { asarMod = null; }
if (!asarMod || typeof asarMod.extractFile !== 'function') {
  warn('未找到 @electron/asar，跳过 app.asar 与源码一致性校验');
} else if (!fs.existsSync(asarArchive)) {
  warn('未找到 dist/win-unpacked/resources/app.asar（未执行 npm run dist？），跳过 app.asar 校验');
} else {
  let mismatched = 0;
  for (const rel of asarTargets) {
    try {
      const packed = asarMod.extractFile(asarArchive, rel);
      const srcBuf = fs.readFileSync(path.join(ROOT, rel));
      const ph = crypto.createHash('sha256').update(packed).digest('hex');
      const sh = crypto.createHash('sha256').update(srcBuf).digest('hex');
      if (ph !== sh) {
        mismatched++;
        warn('app.asar 内 ' + rel + ' 与源码不一致（asar ' + ph.slice(0, 12) + ' ≠ 源码 ' + sh.slice(0, 12) + '，构建产物可能陈旧，请重新 npm run dist）');
      } else {
        pass('app.asar 内 ' + rel + ' sha256 与源码一致');
      }
    } catch (e) {
      mismatched++;
      warn('无法读取 app.asar 内 ' + rel + '：' + (e && e.message ? e.message : String(e)));
    }
  }
  console.log('[asar] 结论：' + (mismatched
    ? 'app.asar 与当前源码存在 ' + mismatched + ' 处不一致（需重新构建后再交付）'
    : 'app.asar 与当前源码一致'));
}

/* 汇总 */
if (strict && warns.length) fails.push('--strict：存在 ' + warns.length + ' 项告警');
console.log('---');
if (fails.length) {
  console.log('[verify:release] FAILED（失败 ' + fails.length + ' 项，告警 ' + warns.length + ' 项）');
  process.exit(1);
}
console.log('[verify:release] PASS（告警 ' + warns.length + ' 项' + (warns.length ? '；告警不阻断，--strict 时视为失败' : '') + '）');
