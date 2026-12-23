import fs from 'fs';
import zlib from 'zlib';

// 极简 PNG 解码（8bit RGB/RGBA，非隔行），够用于本地截图对比
function readPNG(p) {
  const b = fs.readFileSync(p);
  let i = 8, w = 0, h = 0, bd = 0, ct = 0, idat = [];
  while (i < b.length) {
    const len = b.readUInt32BE(i); const type = b.toString('ascii', i + 4, i + 8);
    const data = b.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    i += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const ch = ct === 6 ? 4 : ct === 2 ? 3 : 1;
  const stride = w * ch;
  const out = Buffer.alloc(w * h * ch);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, up = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) { const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? pb : pc); }
      cur[x] = v & 255;
    }
    cur.copy(out, y * stride); prev = cur;
  }
  return { w, h, ch, data: out };
}

const A = readPNG(process.argv[2]);
const B = readPNG(process.argv[3]);
if (A.w !== B.w || A.h !== B.h) { console.log('尺寸不一致'); process.exit(1); }

// 只统计三维视口区域（避开左侧面板 x<215 与右侧属性栏 x>855）
const x0 = 220, x1 = 850, y0 = 40, y1 = 640;
let sumA = 0, sumB = 0, n = 0, dark = 0, darkSum = 0, maxD = 0;
const ds = [];
for (let y = y0; y < y1; y++) {
  for (let x = x0; x < x1; x++) {
    const i = (y * A.w + x) * A.ch;
    const la = 0.2126 * A.data[i] + 0.7152 * A.data[i + 1] + 0.0722 * A.data[i + 2];
    const lb = 0.2126 * B.data[i] + 0.7152 * B.data[i + 1] + 0.0722 * B.data[i + 2];
    sumA += la; sumB += lb; n++;
    const d = la - lb;             // A=开AO, B=关AO；负值表示被压暗
    ds.push(d);
    if (d < -2) { dark++; darkSum += d; if (d < maxD) maxD = d; }
  }
}
const meanA = sumA / n, meanB = sumB / n;
console.log(JSON.stringify({
  pixels: n,
  meanOn: +meanA.toFixed(2),
  meanOff: +meanB.toFixed(2),
  overallDropPct: +((meanB - meanA) / meanB * 100).toFixed(2),
  darkenedPct: +(dark / n * 100).toFixed(2),
  avgDarkenOnDarkened: +(darkSum / (dark || 1)).toFixed(1),
  maxDarken: +maxD.toFixed(1),
  pct: pctOf(ds)
}, null, 2));

function pctOf(arr) {
  if (!arr.length) return null;
  arr.sort((a, b) => a - b);
  const q = p => +arr[Math.min(arr.length - 1, Math.floor(arr.length * p))].toFixed(1);
  return { p05: q(0.05), p25: q(0.25), p50: q(0.5), p75: q(0.75), p95: q(0.95) };
}
