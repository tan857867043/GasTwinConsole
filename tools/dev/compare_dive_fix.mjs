// 对比：入地中心线「旧实现 vs 修好后」——侧视投影 + 关键数字
// 旧实现（已删除）从源码里保留的公式等价复写；新实现直接从 HTML 抽取 groundDivePts
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../管道程序化建模工具.html', import.meta.url), 'utf8');
function extractFn(src, name) {
  const at = src.indexOf('function ' + name + '(');
  let i = src.indexOf('{', at), depth = 0;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === '{') depth++; else if (c === '}') { depth--; if (depth === 0) return src.slice(at, j + 1); }
  }
  throw new Error('函数未闭合');
}
class Vec {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  clone() { return new Vec(this.x, this.y, this.z); }
  normalize() { const l = Math.hypot(this.x, this.y, this.z) || 1; this.x /= l; this.y /= l; this.z /= l; return this; }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
}
const V3 = (x, y, z) => new Vec(x, y, z);
const D2R = Math.PI / 180, GROUND_DIVE_DEG = 34;
const newFn = new Function('V3', 'D2R', 'GROUND_DIVE_DEG', `return (${extractFn(html, 'groundDivePts')});`)(V3, D2R, GROUND_DIVE_DEG);

// 旧实现（原样复写）
function oldFn(p0, out0, r, gy) {
  const up = V3(0, 1, 0);
  const d0 = out0.clone().normalize();
  const depth = Math.max(0.75, r * 2.6);
  const hl = Math.hypot(d0.x, d0.z);
  if (hl < 1e-4) return [p0.clone(), V3(p0.x, gy - depth, p0.z)];
  const h = V3(d0.x / hl, 0, d0.z / hl);
  const alpha = Math.atan2(-d0.y, hl);
  const Rb = Math.max(0.55, r * 3.0);
  let theta = GROUND_DIVE_DEG * D2R;
  if (theta < alpha) theta = alpha;
  const clear = Math.max(0, p0.y - gy);
  const need = Rb * (Math.cos(alpha) - Math.cos(theta));
  if (need > clear * 0.9) {
    const c = Math.cos(alpha) - clear * 0.9 / Rb;
    theta = Math.acos(Math.max(-0.95, Math.min(1, c)));
    if (theta < alpha) theta = alpha;
  }
  const pts = [p0.clone()];
  if (theta > alpha + 1e-3) {
    const u = h.clone().multiplyScalar(-Math.sin(alpha)).addScaledVector(up, -Math.cos(alpha));
    const cen = p0.clone().addScaledVector(u, Rb);
    const N = Math.max(5, Math.ceil((theta - alpha) / (5 * D2R)));
    for (let i = 1; i <= N; i++) {
      const f = alpha + (theta - alpha) * i / N;
      pts.push(cen.clone().addScaledVector(h, Rb * Math.sin(f)).addScaledVector(up, Rb * Math.cos(f)));
    }
  }
  const dt = h.clone().multiplyScalar(Math.cos(theta)).addScaledVector(up, -Math.sin(theta));
  const cur = pts[pts.length - 1];
  const L = Math.min(14, Math.max(0.25, (cur.y - gy + depth) / Math.max(0.12, -dt.y)));
  const M = Math.max(2, Math.ceil(L / 0.2));
  for (let i = 1; i <= M; i++) pts.push(cur.clone().addScaledVector(dt, L * i / M));
  return pts;
}

const stat = (pts, p0, gy) => {
  const minY = Math.min(...pts.map(p => p.y));
  const ext = Math.hypot(pts[pts.length - 1].x - p0.x, pts[pts.length - 1].z - p0.z);
  const endY = pts[pts.length - 1].y;
  return { n: pts.length, minY: +minY.toFixed(3), ext: +ext.toFixed(3), endY: +endY.toFixed(3) };
};

const cases = [0, 0.05, 0.1, 0.2, 0.3];
const rows = [];
const paths = [];
for (const clear of cases) {
  const p0 = V3(0, clear, 0), out = V3(1, 0, 0), r = 0.2, gy = 0;
  const a = oldFn(p0.clone(), out.clone(), r, gy);
  const b = newFn(p0.clone(), out.clone(), r, gy);
  rows.push({ clear, old: stat(a, p0, gy), new: stat(b, p0, gy) });
  if (clear === 0 || clear === 0.1) paths.push({ clear, old: a, new: b });
}
console.log('clear  旧: 水平外延 / 最深  新: 水平外延 / 最深');
for (const r of rows) {
  console.log(String(r.clear).padEnd(6),
    (r.old.ext + ' m / ' + r.old.minY + ' m').padEnd(22),
    r.new.ext + ' m / ' + r.new.minY + ' m',
    r.old.minY >= -0.05 ? '   ← 旧：压根没下去' : '');
}

// 侧视 SVG：横轴 x（0..7 m），纵轴 y（+0.4 .. -1.0 m）
const W = 680, H = 300, PADL = 46, PADR = 16, PADT = 18, PADB = 34;
const xMax = 7, yTop = 0.4, yBot = -1.0;
const sx = x => PADL + (x / xMax) * (W - PADL - PADR);
const sy = y => PADT + ((yTop - y) / (yTop - yBot)) * (H - PADT - PADB);
const poly = pts => pts.map(p => `${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="Segoe UI, Microsoft YaHei, sans-serif">`;
svg += `<rect x="0" y="0" width="${W}" height="${H}" fill="#f7f9fb"/>`;
// 地面
svg += `<rect x="${PADL}" y="${sy(0)}" width="${W - PADL - PADR}" height="${sy(yBot) - sy(0)}" fill="#e6ecf1"/>`;
svg += `<line x1="${PADL}" y1="${sy(0)}" x2="${W - PADR}" y2="${sy(0)}" stroke="#8794a1" stroke-width="1.2" stroke-dasharray="5 4"/>`;
svg += `<text x="${W - PADR - 4}" y="${sy(0) - 6}" font-size="11" fill="#5b6b7a" text-anchor="end">地面 (y=0)</text>`;
// 坐标刻度
for (let x = 0; x <= xMax; x += 1) {
  svg += `<line x1="${sx(x)}" y1="${sy(0)}" x2="${sx(x)}" y2="${sy(0) + 4}" stroke="#9aa8b5"/>`;
  svg += `<text x="${sx(x)}" y="${sy(0) + 17}" font-size="10" fill="#7b8896" text-anchor="middle">${x}</text>`;
}
svg += `<text x="${PADL}" y="${H - 6}" font-size="10" fill="#7b8896">管端从这里开始入地 → 沿管轴方向的水平距离 (m)</text>`;
// 曲线
for (const p of paths) {
  const y0 = p.clear;
  svg += `<text x="${PADL + 6}" y="${sy(y0) - 8}" font-size="11" fill="#9aa8b5">管端 y=${p.clear}</text>`;
  svg += `<polyline points="${poly(p.old)}" fill="none" stroke="#d9534f" stroke-width="2.6" opacity="0.85"/>`;
  svg += `<polyline points="${poly(p.new)}" fill="none" stroke="#2f7fd4" stroke-width="2.6"/>`;
}
svg += `<g font-size="11.5">
  <rect x="${PADL + 10}" y="${PADT + 2}" width="196" height="42" rx="6" fill="#ffffff" stroke="#dbe2e9"/>
  <line x1="${PADL + 20}" y1="${PADT + 16}" x2="${PADL + 46}" y2="${PADT + 16}" stroke="#d9534f" stroke-width="2.6"/>
  <text x="${PADL + 52}" y="${PADT + 20}" fill="#5b6b7a">旧：贴地横跑 6 m，无弯头</text>
  <line x1="${PADL + 20}" y1="${PADT + 34}" x2="${PADL + 46}" y2="${PADT + 34}" stroke="#2f7fd4" stroke-width="2.6"/>
  <text x="${PADL + 52}" y="${PADT + 38}" fill="#5b6b7a">新：34° 下弯，1.2 m 入地</text>
</g>`;
svg += `</svg>`;
fs.writeFileSync(new URL('../.screenshots/dive_fix_compare.svg', import.meta.url), svg);
console.log('\nSVG → .screenshots/dive_fix_compare.svg');
