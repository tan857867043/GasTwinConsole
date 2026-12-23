// V-05 第一批（pf-app.js → viewer/parts/geo-*.js）**旧/新实现等价性 A/B 探针**（开发探针，非交付门禁）
//
// 用途：
//   把「搬迁后的 viewer/parts/*.js 导出」与「搬迁前的原实现」逐函数比对返回值指纹（数值 6 位小数、
//   BufferGeometry 的 position/normal/uv/index/groups/boundingBox、Matrix4/Quaternion/Vector、
//   Mesh/Group 子对象树与材质类型），用来证明 V-05 纯搬迁**零行为变更**。
//   只做证据采集；不参与 `npm run verify`，不作为门禁，退出码仅反映本次比对是否全一致。
//
// 前提：
//   - 需要一份「搬迁前」的 viewer/pf-app.js 作为旧源。解析顺序：
//       1) `--old=<绝对或相对路径>` 显式指定（推荐：搬迁前备份）；
//       2) `E:/PY/_v05_backup/pf-app.js.bak`（本轮搬迁前的本机备份，存在即用）；
//       3) `git show <rev>:viewer/pf-app.js`（`<rev>` 由 `--rev=` 指定，默认 HEAD）。
//     注意：本批提交之后 HEAD 已不含原实现，届时必须用 `--old=` 指向搬迁前备份或
//     `--rev=<搬迁前提交>`（例如 `--rev=4bb293a`），否则脚本会明确报「旧源里找不到函数」。
//   - Node 20+（全局 WebSocket 未用到；本脚本只读文件、不联网、不开浏览器）。
//   - 依赖仓库内 `viewer/three.min.js`（r149 核心：几何/向量/矩阵，无 DOM 需求），**不依赖 Electron**。
//
// 用法：
//   node tools/dev/ab_parts_equiv.mjs                       # 自动选旧源
//   node tools/dev/ab_parts_equiv.mjs --old=E:/PY/_v05_backup/pf-app.js.bak
//   node tools/dev/ab_parts_equiv.mjs --rev=4bb293a         # 用 git 历史版本当旧源
//
// 口径与已知边界：
//   - 只覆盖本批搬出的 42 个顶层函数/常量（另 5 个 `textSprite` / `vesselLabel` / `vesselHLabel` /
//     `mkCapRedPlate` / `mkCapPlateTex` 依赖 canvas，Node 无 DOM，不在此比对——它们靠「逐行与原文件一致」+ 语法门禁保证）；
//   - 旧实现的操作数、新实现的操作数各自独立构造（不同 THREE 实例），所以比的是**几何/数值结果**，
//     不是对象同一性（对象同一性对纯搬迁无意义）。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = k => {
  const hit = process.argv.find(a => a.startsWith('--' + k + '='));
  return hit ? hit.slice(k.length + 3) : '';
};
const DEFAULT_BACKUP = 'E:/PY/_v05_backup/pf-app.js.bak';
const REV = arg('rev') || 'HEAD';

// 本批搬出的 φ 函数/常量（顺序与原文件一致）
const NAMES = ['tube', 'boxAt', 'p3', 'trs', 'frameFor', 'densifyPath', 'clipMeshSDF', 'clipBelowGround',
  'paintMeshSDF', 'groundDivePts', 'GROUND_CLEAR', 'GROUND_DIVE_DEG', 'GROUND_SLANT_DEG',
  'buildPath', 'samplePath', 'nearestOnPath', 'valveBodyRadius', 'plugBodyRadius', 'roundedPlateGeo',
  'vesselVGeom', 'vesselVSurfacePoint', 'vesselVOutsideFactor', 'devYaw', 'devLocalP', 'devWorldP', 'devWorldD',
  'manualNozzleSpecV', 'vesselHGeom', 'vesselHSurfacePoint', 'vesselHOutsideFactor', 'manualNozzleSpecH',
  'ladderClamp', 'ladderDims', 'ladderWarn', 'ladderParts', 'ladderBox', 'ladderBeam', 'ladderRound',
  'ladderFlight', 'ladderDeck', 'ladderRungs', 'ladderVertical'];
const PARTS = ['geo-basic', 'geo-path', 'geo-vessel', 'geo-ladder'];

// ---- 旧源解析 ----
function loadOldSource() {
  const explicit = arg('old');
  if (explicit) {
    const p = path.isAbsolute(explicit) ? explicit : path.join(ROOT, explicit);
    return { text: fs.readFileSync(p, 'utf8'), from: p };
  }
  if (fs.existsSync(DEFAULT_BACKUP)) return { text: fs.readFileSync(DEFAULT_BACKUP, 'utf8'), from: DEFAULT_BACKUP };
  try {
    const text = execFileSync('git', ['show', REV + ':viewer/pf-app.js'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { text, from: 'git ' + REV + ':viewer/pf-app.js' };
  } catch (e) {
    throw new Error('找不到旧源：请用 --old=<搬迁前 pf-app.js> 或 --rev=<搬迁前提交>（' + (e && e.message) + '）');
  }
}

// 去注释 / 字符串 / 模板字面量（仅用于括号码匹配，不用于求值）
function stripCode(s) {
  let out = '', i = 0;
  while (i < s.length) {
    const c = s[i], n = s[i + 1];
    if (c === '/' && n === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i += 2; continue; }
    if (c === "'" || c === '"') { const q = c; i++; while (i < s.length && s[i] !== q) { if (s[i] === '\\') i++; i++; } i++; out += ' '; continue; }
    if (c === '`') { i++; let d = 0; while (i < s.length) { if (s[i] === '\\') { i += 2; continue; } if (s[i] === '`' && d === 0) { i++; break; } if (s[i] === '$' && s[i + 1] === '{') { d++; i += 2; continue; } if (d > 0 && s[i] === '}') { d--; i++; continue; } i++; } out += ' '; continue; }
    out += c; i++;
  }
  return out;
}

// 按名字从旧源里切出顶层函数/常量块（2 空格缩进的 function/const 声明 + 花括号配对）
function extractBlocks(lines, names) {
  const found = {};
  for (const name of names) {
    const decl = new RegExp('^  (function\\s+' + name + '\\b|const\\s+' + name + '\\s*=)');
    let start = -1;
    for (let i = 0; i < lines.length; i++) if (decl.test(lines[i])) { start = i; break; }
    if (start < 0) throw new Error('旧源里找不到 ' + name + '（旧源可能已是搬迁后的版本，请用 --old/--rev 指向搬迁前的文件）');
    // 单行声明（无花括号、以分号结束，如 const GROUND_CLEAR = 0.30; 或 const trs = ...;）
    const headLine = stripCode(lines[start]).trim();
    if (!headLine.includes('{') && headLine.endsWith(';')) { found[name] = [lines[start]]; continue; }
    let depth = 0, opened = false, end = -1;
    for (let i = start; i < lines.length && end < 0; i++) {
      for (const ch of stripCode(lines[i])) {
        if (ch === '{') { depth++; opened = true; }
        else if (ch === '}') { depth--; }
      }
      if (opened && depth === 0) end = i;
    }
    if (end < 0) throw new Error('旧源块未闭合：' + name);
    found[name] = lines.slice(start, end + 1);
  }
  return found;
}

// ---- 沙箱：每个实现各加载一份 three.min.js ----
const THREE_SRC = fs.readFileSync(path.join(ROOT, 'viewer/three.min.js'), 'utf8');
function makeSandbox() {
  const sb = { console, Math, Date, performance: { now: () => 0 }, setTimeout, clearTimeout };
  sb.self = sb; sb.window = sb; sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(THREE_SRC, sb, { filename: 'three.min.js' });
  return sb;
}

const oldSrc = loadOldSource();
const oldLines = oldSrc.text.split(/\r?\n/);
const blocks = extractBlocks(oldLines, NAMES);
console.log('旧源：' + oldSrc.from + '（' + oldLines.length + ' 行）');
console.log('已从旧源切出 ' + Object.keys(blocks).length + ' 个顶层块');

const oldSb = makeSandbox();
vm.runInContext(`(function () {
  'use strict';
  const T = THREE;
  const PI = Math.PI, D2R = PI / 180;
  const V3 = (x, y, z) => new T.Vector3(x, y, z);
${NAMES.map(n => blocks[n].join('\n')).join('\n')}
  window.OLD = { ${NAMES.map(n => n + ': ' + n).join(', ')} };
})();`, oldSb, { filename: 'old-blocks.js' });
const OLD = oldSb.OLD;

const newSb = makeSandbox();
for (const f of PARTS) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'viewer/parts', f + '.js'), 'utf8'), newSb, { filename: f + '.js' });
}
const NP = newSb.PF_PARTS;
const NEW = Object.assign({}, NP.geoBasic, NP.geoPath, NP.geoVessel, NP.geoLadder);

// ---- 指纹 ----
const r6 = v => (typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(6)) : String(v));
function sig(o, depth = 0) {
  if (depth > 12) return '…deep';
  if (o === null || o === undefined) return String(o);
  const t = typeof o;
  if (t === 'number') return r6(o);
  if (t === 'string' || t === 'boolean') return JSON.stringify(o);
  if (t === 'function') return 'fn';
  if (Array.isArray(o)) return '[' + o.map(x => sig(x, depth + 1)).join(',') + ']';
  if (o.isVector3) return 'V3(' + [o.x, o.y, o.z].map(r6).join(',') + ')';
  if (o.isVector2) return 'V2(' + [o.x, o.y].map(r6).join(',') + ')';
  if (o.isQuaternion) return 'Q(' + [o.x, o.y, o.z, o.w].map(r6).join(',') + ')';
  if (o.isMatrix4) return 'M4(' + Array.from(o.elements).map(r6).join(',') + ')';
  if (o.isBufferGeometry) {
    const at = k => o.attributes[k] ? '[' + Array.from(o.attributes[k].array).map(r6).join(',') + ']' : '-';
    return 'GEO(' + at('position') + '|' + at('normal') + '|' + at('uv') +
      '|idx:' + (o.index ? Array.from(o.index.array).join(',') : 'none') +
      '|grp:' + JSON.stringify(o.groups) + '|bb:' + (o.boundingBox ? sig(o.boundingBox) : '') + ')';
  }
  if (o.isMesh || o.isGroup || o.isObject3D) {
    let s = (o.type || 'O') + '{n:' + JSON.stringify(o.name || '') + '|p:' + sig(o.position, depth + 1) +
      '|q:' + sig(o.quaternion, depth + 1) + '|s:' + sig(o.scale, depth + 1) + '}';
    if (o.geometry) s += ' <' + sig(o.geometry, depth + 1) + '>';
    const m = o.material;
    if (m) s += ' m:' + (Array.isArray(m) ? m.map(x => x.type + ':' + (x.color ? x.color.getHexString() : '')).join('+')
      : (m.type + ':' + (m.color ? m.color.getHexString() : '')));
    s += ' f:' + (o.castShadow ? 1 : 0) + (o.receiveShadow ? 1 : 0);
    if (o.children && o.children.length) s += ' (' + o.children.map(c => sig(c, depth + 1)).join(';') + ')';
    return s;
  }
  if (o.isMaterial) return o.type + ':' + (o.color ? o.color.getHexString() : '');
  if (t === 'object') return '{' + Object.keys(o).sort().map(k => k + ':' + sig(o[k], depth + 1)).join(',') + '}';
  return String(o);
}

// ---- 用例（每个用例拿到 sb：含该实现的导出、THREE、V 构造器、mat 占位材质） ----
const cases = [];
const add = (name, fn) => cases.push([name, fn]);

add('tube', sb => { const m = sb.tube(sb.V(0, 0, 0), sb.V(3, 1, 2), 0.2, sb.mat, 16); return m && m.geometry.attributes.position.count; });
add('boxAt', sb => sb.boxAt(1, 2, 3, 1, 2, 3, sb.mat, 0.4));
add('p3', sb => [sb.p3([1, 2]), sb.p3([1, 2, 3]), sb.p3(null, 1.5), sb.p3(sb.V(1, 2, 3), 0)]);
add('trs', sb => sb.trs(1, 2, 3));
add('frameFor', sb => sb.frameFor(sb.V(0.3, 1, -0.2)));
add('densifyPath', sb => sb.densifyPath([sb.V(0, 0, 0), sb.V(4, 0, 0), sb.V(4, 0, 3)], 0.5));

add('buildPath', sb => sb.buildPath([[0, 0], [5, 0], [5, 4], [9, 4, 2]], 0.4, 1.6, 1.2));
add('buildPath-dense', sb => sb.buildPath([[0, 0, 1], [3, 0, 1], [3, 0, 3.2], [1, 0, 6], [1, 2, 6]], 0.25, 2.0, 0));
add('samplePath', sb => { const pl = sb.buildPath([[0, 0], [5, 0], [5, 4]], 0.4, 1.6, 1.2); return [0, 0.5, 2.2, 5.4, pl.total - 1e-4].map(s => sb.samplePath(pl, s)); });
add('nearestOnPath', sb => { const pl = sb.buildPath([[0, 0], [5, 0], [5, 4]], 0.4, 1.6, 1.2); return [sb.nearestOnPath(pl, sb.V(2, 1, 1), 3), sb.nearestOnPath(pl, sb.V(4.6, 0.2, 2.5), 3), sb.nearestOnPath(pl, sb.V(20, 0, 0), 2)]; });
add('valveBodyRadius', sb => ['plug', 'slurry', 'globe', 'butterfly', 'gate'].map(k => sb.valveBodyRadius(0.4, k)));
add('plugBodyRadius', sb => { const f = sb.plugBodyRadius(0.2, 0.33, 0.9); return [-0.45, -0.42, -0.14, -0.05, 0, 0.05, 0.14, 0.42, 0.45].map(y => f(y)); });
add('roundedPlateGeo', sb => sb.roundedPlateGeo(1.2, 0.8, 0.04, 0.1));

const gridMesh = sb => new sb.THREE.Mesh(new sb.THREE.BoxGeometry(2, 2, 2, 2, 2, 2), [sb.mat, sb.mat]);
add('clipMeshSDF', sb => { const m = gridMesh(sb); sb.clipMeshSDF(m, (x, y) => y - 0.15 * x); return m.geometry; });
add('clipBelowGround', sb => { const m = gridMesh(sb); sb.clipBelowGround(m, (x, y, z) => -0.1 + 0.02 * z); return m.geometry; });
add('paintMeshSDF', sb => { const m = gridMesh(sb); sb.paintMeshSDF(m, (x, y, z) => z - 0.1); return m.geometry; });

add('groundDivePts-1', sb => sb.groundDivePts(sb.V(0, 0.5, 0), sb.V(1, 0, 0), 0.2, 0));
add('groundDivePts-2', sb => sb.groundDivePts(sb.V(0, 1.4, 0), sb.V(1, -0.05, 0.2), 0.3, 0));
add('groundDivePts-3', sb => sb.groundDivePts(sb.V(0, 0.25, 0), sb.V(0.2, -0.75, 0), 0.15, 0));

add('vesselVGeom', sb => [sb.vesselVGeom({ dn: 0.8, h: 3.2 }), sb.vesselVGeom({ dn: 0.7, h: 2.2, baseH: 1.0 }), sb.vesselVGeom({ dn: 1.0, h: 4.5, baseH: 5 })]);
add('vesselVSurfacePoint', sb => { const d = { x: 1, z: -2, dn: 0.8, h: 3.2 }; const G = sb.vesselVGeom(d); return [sb.V(2, 5, -1), sb.V(1, 0.2, -1.5), sb.V(1.4, 1.5, -1.5), sb.V(1, 1.5, -1.9)].map(q => sb.vesselVSurfacePoint(d, G, q)); });
add('vesselVOutsideFactor', sb => { const d = { x: 1, z: -2, dn: 0.8, h: 3.2 }; const G = sb.vesselVGeom(d); return [sb.V(2, 5, -1), sb.V(1, 0.2, -1.5), sb.V(1.4, 1.5, -1.5)].map(q => sb.vesselVOutsideFactor(d, G, q)); });
add('devTransform', sb => { const d = { x: 2, z: -3, rot: 33 }; const p = sb.V(4, 1, -1), v = sb.V(1, 0.2, -0.5); return [sb.devYaw(d), sb.devLocalP(d, p), sb.devWorldP(d, p), sb.devWorldD(d, v), sb.devLocalP({ x: 0, z: 0, rot: 0 }, p)]; });
add('manualNozzleSpecV', sb => { const d = { kind: 'vesselV', x: 1, z: 2, dn: 0.8, h: 3.2 }; return [{ mode: 'top' }, { mode: 'bottom' }, { mode: 'side', ang: 40, hy: 0.7, dn: 0.2, len: 0.4 }].map(nz => sb.manualNozzleSpecV(d, nz)); });
add('vesselHGeom', sb => [sb.vesselHGeom({ x: 3, dn: 0.7, len: 4 }), sb.vesselHGeom({ x: -2, dn: 1.1, len: 6 })]);
add('vesselHSurfacePoint', sb => { const d = { x: 3, z: 1, dn: 0.7, len: 4 }; const G = sb.vesselHGeom(d); return [sb.V(6, 2.2, 1.2), sb.V(0.4, 1.6, 1.4), sb.V(3.2, 1.8, 1.3)].map(q => sb.vesselHSurfacePoint(d, G, q)); });
add('vesselHOutsideFactor', sb => { const d = { x: 3, z: 1, dn: 0.7, len: 4 }; const G = sb.vesselHGeom(d); return [sb.V(6, 2.2, 1.2), sb.V(0.4, 1.6, 1.4), sb.V(3.2, 1.8, 1.3)].map(q => sb.vesselHOutsideFactor(d, G, q)); });
add('manualNozzleSpecH', sb => { const d = { kind: 'vesselH', x: 3, z: 1, dn: 0.7, len: 4 }; return [{ mode: 'top' }, { mode: 'bottom' }, { mode: 'end' }, { mode: 'side', ang: 30, hy: 0.3, dn: 0.15, len: 0.5 }].map(nz => sb.manualNozzleSpecH(d, nz)); });

add('ladderDims', sb => {
  const out = [];
  for (const form of ['platform', 'rung', 'switchback', 'vertical', 'nope'])
    for (const h of [1.2, 1.6, 3.4, 20])
      for (const steps of [3, 5, 9])
        for (const len of [0, 1.0, 2.8, 40])
          out.push(sb.ladderDims({ form, h, steps, w: 0.85, len, angle: 62 }));
  return out;
});
add('ladderWarn', sb => ['platform', 'rung', 'switchback', 'vertical'].map(form => {
  const D = sb.ladderDims({ form, h: 2.2, steps: 7, w: 0.85, len: 3.2, angle: 70 });
  return sb.ladderWarn(D) + '|' + sb.ladderWarn({ form, angle: 80, tread: 0.15, rise: 0.35 });
}));

// 梯子 parts 装配（与 pf-app.js 的 ladderMesh 同构：按 form 分发到四个装配函数）
const ladderPartsCase = (sb, d) => {
  const D = sb.ladderDims(d), parts = sb.ladderParts();
  const rail = d.rail !== false, guard = d.guard !== false;
  const grate = !(d.tone === 'wood') && D.form !== 'vertical';
  if (D.form === 'vertical') sb.ladderVertical(parts, D, rail, guard, grate, { stair: !!d.hideStair, side: !!d.hideSide, tail: !!d.hideTail, tailStair: !!d.tailStair });
  else if (D.form === 'rung') sb.ladderRungs(parts, D.H, D.W, D.n, D.run, rail);
  else if (D.form === 'switchback') {
    const n1 = D.n1, n2 = D.n2, gap = 0.18, depth = D.deckD, zMid = n1 * D.tread, zTop = (n1 - n2) * D.tread;
    sb.ladderFlight(parts, { x0: 0, z0: 0, dir: 1, count: n1, baseY: 0, rise: D.rise, tread: D.tread, w: D.W, rail });
    sb.ladderDeck(parts, 0, zMid + depth / 2, D.W, depth, n1 * D.rise, false, grate);
    sb.ladderFlight(parts, { x0: D.W + gap, z0: zMid, dir: -1, count: n2, baseY: n1 * D.rise, rise: D.rise, tread: D.tread, w: D.W, rail });
    sb.ladderDeck(parts, D.W + gap, zTop, D.W, depth, D.H, guard, grate);
  } else {
    sb.ladderFlight(parts, { x0: 0, z0: 0, dir: 1, count: D.n, baseY: 0, rise: D.rise, tread: D.tread, w: D.W, rail });
    sb.ladderDeck(parts, 0, D.run + D.deckD / 2, D.W, D.deckD, D.H, guard, grate);
  }
  const out = {};
  for (const k of Object.keys(parts)) out[k] = parts[k].map(it => sig(it));
  return out;
};
for (const form of ['platform', 'rung', 'switchback', 'vertical']) {
  add('ladderParts:' + form, sb => ladderPartsCase(sb, { form, h: 2.4, steps: 6, w: 0.9, len: 3.0, tone: 'yellow', rail: true, guard: true, angle: 66 }));
}
add('ladderParts:vertical-hide', sb => ladderPartsCase(sb, { form: 'vertical', h: 3.0, steps: 8, w: 0.8, len: 3.4, tone: 'steel', rail: true, guard: true, hideSide: true, tailStair: true, angle: 70 }));

// ---- 跑 ----
const mkMat = T => new T.MeshBasicMaterial({ color: 0x336699 });
let pass = 0, fail = 0;
for (const [name, fn] of cases) {
  const sbOld = Object.assign({}, OLD, { THREE: oldSb.THREE, V: (x, y, z) => new oldSb.THREE.Vector3(x, y, z), mat: mkMat(oldSb.THREE) });
  const sbNew = Object.assign({}, NEW, { THREE: newSb.THREE, V: (x, y, z) => new newSb.THREE.Vector3(x, y, z), mat: mkMat(newSb.THREE) });
  let a, b, ea = null, eb = null;
  try { a = sig(fn(sbOld)); } catch (e) { ea = String((e && e.message) || e); }
  try { b = sig(fn(sbNew)); } catch (e) { eb = String((e && e.message) || e); }
  const same = ea ? (ea === eb) : (a === b);
  if (same) { pass++; console.log('SAME  ' + name + '  (指纹长度 ' + String(a !== undefined ? a.length : (ea && ea.length) || 0).padStart(6) + ')'); }
  else {
    fail++;
    console.log('DIFF  ' + name);
    console.log('   old:', ea || String(a).slice(0, 400));
    console.log('   new:', eb || String(b).slice(0, 400));
  }
}
console.log('\nA/B 结果：一致 ' + pass + ' / 不一致 ' + fail + '（共 ' + cases.length + ' 项）');
if (!fail) console.log('结论：' + PARTS.length + ' 个 parts 文件导出的 ' + NAMES.length + ' 个标识符与旧实现行为一致（本探针口径内）。');
process.exit(fail ? 1 : 0);
