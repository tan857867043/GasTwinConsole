// 单元验收：直接从 HTML 里抽出 groundDivePts 跑数学检查（不依赖页面加载）
// 关注点：
//   1) 管端贴地时不能退化成「贴地横跑」——必须真的往下钻，水平外延有界；
//   2) 常规入地（管底离地 0~0.3 m，即触发区间）弯头应在地面以上做完、落地接近竖直，
//      不能出现「浅角度斜飘两三米才落地」；
//   3) 起点与管端走向相切，无 NaN。
import fs from 'node:fs';

// 主程序已拆到 viewer/pf-app.js（HTML 只留外链），这里优先读拆分后的文件，兼容旧单文件形态
const appFile = new URL('../viewer/pf-app.js', import.meta.url);
const html = fs.existsSync(appFile)
  ? fs.readFileSync(appFile, 'utf8')
  : fs.readFileSync(new URL('../管道程序化建模工具.html', import.meta.url), 'utf8');

function extractFn(src, name) {
  const at = src.indexOf('function ' + name + '(');
  if (at < 0) throw new Error('找不到函数 ' + name);
  let i = src.indexOf('{', at), depth = 0;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(at, j + 1); }
  }
  throw new Error('函数未闭合 ' + name);
}

class Vec {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  clone() { return new Vec(this.x, this.y, this.z); }
  normalize() { const l = Math.hypot(this.x, this.y, this.z) || 1; this.x /= l; this.y /= l; this.z /= l; return this; }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
}
const V3 = (x, y, z) => new Vec(x, y, z);
const D2R = Math.PI / 180;
const GROUND_DIVE_DEG = +(/GROUND_DIVE_DEG\s*=\s*([\d.]+)/.exec(html)?.[1] || 34);
const GROUND_SLANT_DEG = +(/GROUND_SLANT_DEG\s*=\s*([\d.]+)/.exec(html)?.[1] || 12);

const fnSrc = extractFn(html, 'groundDivePts');
const groundDivePts = new Function('V3', 'D2R', 'GROUND_DIVE_DEG', 'GROUND_SLANT_DEG', `return (${fnSrc});`)(V3, D2R, GROUND_DIVE_DEG, GROUND_SLANT_DEG);

const cases = [];
// opts.slant=管端自身下倾角度(度)：这类「斜着入地」必须保持原倾角直插，不能被弯头掰成竖直
const push = (name, p0, out, r, gy, maxExt, opts = {}) => {
  const pts = groundDivePts(V3(p0[0], p0[1], p0[2]), V3(out[0], out[1], out[2]), r, gy);
  const minY = Math.min(...pts.map(p => p.y));
  const ext = Math.hypot(pts[pts.length - 1].x - p0[0], pts[pts.length - 1].z - p0[2]);
  // 起点切线方向 vs 管端走向
  const tan = new Vec(pts[1].x - pts[0].x, pts[1].y - pts[0].y, pts[1].z - pts[0].z).normalize();
  const want = new Vec(out[0], out[1], out[2]).normalize();
  const cosA = tan.x * want.x + tan.y * want.y + tan.z * want.z;
  // 穿地面处（最后一处 y 由正变负）的入地角，0=水平 90=垂直
  let entryDeg = null;
  for (let i = 1; i < pts.length; i++) {
    if (!(pts[i - 1].y > gy && pts[i].y <= gy)) continue;
    const dx = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    const dy = Math.abs(pts[i].y - pts[i - 1].y);
    entryDeg = Math.atan2(dy, Math.max(1e-6, dx)) / D2R;
  }
  // 地面以上的水平外延（真正「飘多远才落地」）
  const extAbove = Math.hypot(
    (pts.find(p => p.y <= gy) || pts[0]).x - p0[0],
    (pts.find(p => p.y <= gy) || pts[0]).z - p0[2]);
  const nan = pts.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z));
  // 斜插：入地角必须贴着管端自身倾角（±3°），且地下只探一小截（不是旧实现那种贴地横穿）
  const ok = !nan && ext <= maxExt && cosA > 0.99 && extAbove <= maxExt
    && (opts.slant === undefined
      ? minY <= gy - 0.2
      : ((entryDeg === null ? p0[1] <= gy + 1e-9 : Math.abs(entryDeg - opts.slant) <= 3)
         && minY <= gy - 0.02 && minY >= gy - 0.6));
  if (!ok) cases.bad = (cases.bad || 0) + 1;
  cases.push({
    name, ok, n: pts.length, minY: +minY.toFixed(3), ext: +ext.toFixed(3),
    extAbove: +extAbove.toFixed(3), entry: entryDeg === null ? '-' : +entryDeg.toFixed(1),
    tangentCos: +cosA.toFixed(4), nan
  });
};

// DN400（r=0.2）：自动入地触发区间是管轴离地 0 ~ 0.5 m，正常操作落在 0.3~0.5
push('DN400 clear=0.50', [0, 0.50, 0], [1, 0, 0], 0.2, 0, 0.70);
push('DN400 clear=0.45', [0, 0.45, 0], [1, 0, 0], 0.2, 0, 0.70);
push('DN400 clear=0.35', [0, 0.35, 0], [1, 0, 0], 0.2, 0, 0.80);
push('DN400 clear=0.25', [0, 0.25, 0], [1, 0, 0], 0.2, 0, 1.00);
push('DN400 clear=0.10', [0, 0.10, 0], [1, 0, 0], 0.2, 0, 1.60);
push('DN400 clear=0.00', [0, 0.00, 0], [1, 0, 0], 0.2, 0, 1.60);
// DN100（r=0.05）：触发区间 0 ~ 0.35
push('DN100 clear=0.35', [0, 0.35, 0], [1, 0, 0], 0.05, 0, 0.70);
push('DN100 clear=0.20', [0, 0.20, 0], [1, 0, 0], 0.05, 0, 0.90);
push('DN100 clear=0.00', [0, 0.00, 0], [1, 0, 0], 0.05, 0, 1.60);
// 管端已经向下 10°
push('下倾10° clear=0.15', [0, 0.15, 0], [1, -0.176, 0], 0.2, 0, 1.20);
// 管端已经很陡 60°（斜着入地：必须顺着 60° 斜插，不能掰成 90°）
push('下倾60° clear=0.50', [0, 0.50, 0], [0.5, -0.866, 0], 0.2, 0, 0.70, { slant: 60 });
// 现场那种 ~48° 斜插管（截图同款）
push('下倾48° clear=0.35', [0, 0.35, 0], [0.696, -0.718, 0], 0.2, 0, 0.60, { slant: 48 });
// 斜插贴地（端点正好在地面）
push('下倾48° clear=0.00', [0, 0.00, 0], [0.696, -0.718, 0], 0.2, 0, 0.25, { slant: 48 });
// 缓坡 20°：低于斜插阈值（30°），改走弯头下扎（不能以 15°~20° 缓角直插，否则切地面拉成尖楔）
push('下倾20° clear=0.35', [0, 0.35, 0], [0.94, -0.342, 0], 0.2, 0, 1.40);
// 35° 斜插：刚过阈值，保持原倾角直插
push('下倾35° clear=0.35', [0, 0.35, 0], [0.819, -0.574, 0], 0.2, 0, 0.90, { slant: 35 });
// 管端上仰 10°（仍允许入地）
push('上仰10° clear=0.20', [0, 0.20, 0], [1, 0.176, 0], 0.2, 0, 1.20);
// 大管径 DN800
push('DN800 clear=0.20', [0, 0.20, 0], [1, 0, 0], 0.4, 0, 1.60);
// 竖直向下
push('竖直向下', [0, 0.4, 0], [0, -1, 0], 0.2, 0, 0.60);
// 地面 -1.0（手填默认地面）
push('地面-1.0 clear=0.40', [0, -0.6, 0], [1, 0, 0], 0.2, -1.0, 0.90);

let bad = 0;
for (const c of cases) {
  if (!c.ok) bad++;
  console.log((c.ok ? 'PASS' : 'FAIL') + ' | ' + c.name.padEnd(20),
    'n=' + String(c.n).padEnd(4), 'minY=' + String(c.minY).padEnd(7),
    'ext=' + String(c.ext).padEnd(6), 'above=' + String(c.extAbove).padEnd(6),
    'entry=' + String(c.entry).padEnd(5) + '°',
    'tanCos=' + String(c.tangentCos).padEnd(7), c.nan ? 'NaN!' : '');
}
console.log(bad === 0 ? `ALL PASS (${cases.length})` : `FAILED ${bad}/${cases.length}`);
process.exit(bad === 0 ? 0 : 1);
