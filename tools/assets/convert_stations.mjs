// P1 A-3：离线资产压缩管线（编辑器/查看器导出的源 GLB → Content/<站>.glb）
// 管线：dedup → instance → join → prune → textureCompress(WebP ≤2K) → meshopt
// 同时把新格式索引写入 Content/manifest.json 与各 .pkg 的 assets 段（schemaVersion=2），
// 旧 .res 保持原样作为回退。KTX2 因本机无 KTX-Software CLI，按计划 §4.3.1 走 WebP 退路。
// 用法：node tools/assets/convert_stations.mjs [--src=artifacts/glb_src] [--stations=PJ-03,ZX-04,WZ-05]
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, EXTTextureWebP } from '@gltf-transform/extensions';
import { dedup, instance, join, prune, textureCompress, meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONTENT = path.join(ROOT, 'Content');
const arg = (k, d) => { const a = process.argv.find(x => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const SRC = path.resolve(ROOT, arg('src', 'artifacts/glb_src'));
const STATIONS = (arg('stations', 'PJ-03,ZX-04,WZ-05')).split(',').map(s => s.trim()).filter(Boolean);
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_DRAWCALLS = 120;
const MAX_TEX = 2048;

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function glbStats(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('GLB 魔数无效');
  const jsonLen = dv.getUint32(12, true);
  const j = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  let triangles = 0, drawCalls = 0, maxTex = 0;
  const acc = j.accessors || [];
  for (const m of j.meshes || []) for (const p of m.primitives || []) {
    drawCalls++;
    const idx = p.indices != null ? acc[p.indices] : null;
    const pos = acc[p.attributes && p.attributes.POSITION];
    if (idx) triangles += Math.floor(idx.count / 3);
    else if (pos) triangles += Math.floor(pos.count / 3);
  }
  return { meshes: (j.meshes || []).length, materials: (j.materials || []).length,
    textures: (j.images || []).length, triangles, drawCalls,
    extensionsUsed: j.extensionsUsed || [], extensionsRequired: j.extensionsRequired || [] };
}
async function glbMaxTex(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const j = JSON.parse(buf.subarray(20, 20 + dv.getUint32(12, true)).toString('utf8'));
  let max = 0;
  for (const img of j.images || []) {
    const bv = (j.bufferViews || [])[img.bufferView];
    if (!bv) continue;
    const binOff = 20 + dv.getUint32(12, true) + 8;
    const slice = buf.subarray(binOff + (bv.byteOffset || 0), binOff + (bv.byteOffset || 0) + bv.byteLength);
    try { const m = await sharp(slice).metadata(); max = Math.max(max, m.width || 0, m.height || 0); } catch (e) {}
  }
  return max;
}

// GTPK 容器（GTPK 头 8B + gzip JSON）；与 viewer/pf-app.js pkgBytes 保持一致
function packGtpk(obj) {
  const raw = Buffer.from(JSON.stringify(obj), 'utf8');
  const gz = zlib.gzipSync(raw, { level: 9 });
  const head = Buffer.alloc(8);
  head.write('GTPK', 0, 'ascii');
  head[4] = 1; head[5] = 1;   // version=1, flags=1(gzip)
  return Buffer.concat([head, gz]);
}
function unpackGtpk(buf) {
  const gz = buf.length >= 8 && buf.toString('ascii', 0, 4) === 'GTPK' ? !!(buf[5] & 1) : false;
  const body = buf.length >= 8 && buf.toString('ascii', 0, 4) === 'GTPK' ? buf.subarray(8) : buf;
  const raw = gz ? zlib.gunzipSync(body) : body;
  return JSON.parse(raw.toString('utf8'));
}

async function main() {
  const manifestPath = path.join(CONTENT, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.schemaVersion = 2;
  manifest.assets = manifest.assets || {};
  manifest.assets.generatedAt = new Date().toISOString();
  manifest.assets.pipeline = 'editor-GLB → dedup/instance/join/prune → WebP(<=2K) → meshopt';
  let failed = 0;

  for (const code of STATIONS) {
    const src = path.join(SRC, code + '.glb');
    if (!fs.existsSync(src)) { console.error('[convert] 缺少源 GLB:', src); failed++; continue; }
    const raw = fs.readFileSync(src);
    const before = glbStats(raw);
    const doc = await io.read(src);
    await doc.transform(
      dedup(),
      instance({ min: 2 }),                // 重复构件（法兰/螺栓/立管）实例合并，降 draw call
      join({ keepNamed: false }),          // 静态站场不依赖节点名：元数据在 .pkg.scene 中
      prune(),
      textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [MAX_TEX, MAX_TEX], quality: 82 }),
      meshopt({ encoder: MeshoptEncoder, level: 'medium' })
    );
    // 声明所需扩展，确保运行时按标准解析
    doc.createExtension(EXTMeshoptCompression).setRequired(true);
    if ((doc.getRoot().listTextures() || []).some(t => /webp/i.test(t.getMimeType() || ''))) {
      doc.createExtension(EXTTextureWebP).setRequired(true);
    }
    const dst = path.join(CONTENT, code + '.glb');
    await io.write(dst, doc);
    const out = fs.readFileSync(dst);
    const stats = glbStats(out);
    const maxTex = await glbMaxTex(out);
    const alerts = [];
    if (out.length > MAX_BYTES) alerts.push('体积 ' + (out.length / 1048576).toFixed(2) + 'MB > 15MB');
    if (stats.drawCalls > MAX_DRAWCALLS) alerts.push('draw call ' + stats.drawCalls + ' > ' + MAX_DRAWCALLS);
    if (maxTex > MAX_TEX) alerts.push('贴图 ' + maxTex + 'px > 2K');
    const entry = { name: code + '.glb', bytes: out.length, sha256: sha256(out),
      triangles: stats.triangles, drawCalls: stats.drawCalls, textures: stats.textures,
      maxTex, extensionsUsed: stats.extensionsUsed, extensionsRequired: stats.extensionsRequired,
      alerts, sourceBytes: raw.length, sourceSha256: sha256(raw) };
    manifest.assets[code] = entry;
    const station = (manifest.stations || []).find(s => s.code === code);
    if (station) station.glb = { name: entry.name, size: entry.bytes, sha256: entry.sha256 };

    // 同步在 .pkg 追加 assets 段（schemaVersion=2），旧字段原样保留供 .res 回退
    const pkgPath = path.join(CONTENT, code + '.pkg');
    if (fs.existsSync(pkgPath)) {
      const pkg = unpackGtpk(fs.readFileSync(pkgPath));
      pkg.assets = { schemaVersion: 2, glb: entry.name, sha256: entry.sha256,
        bytes: entry.bytes, drawCalls: entry.drawCalls, triangles: entry.triangles };
      fs.writeFileSync(pkgPath, packGtpk(pkg));
      const st2 = (manifest.stations || []).find(s => s.code === code);
      if (st2 && st2.pkg) {
        const pb = fs.readFileSync(pkgPath);
        st2.pkg.size = pb.length; st2.pkg.sha256 = sha256(pb);
      }
    }
    console.log(`[convert] ${code}: ${(raw.length / 1048576).toFixed(2)}MB → ${(out.length / 1048576).toFixed(2)}MB` +
      ` | tris ${before.triangles}→${stats.triangles} | draw ${before.drawCalls}→${stats.drawCalls}` +
      ` | tex ${stats.textures} (max ${maxTex}px) | ext ${stats.extensionsRequired.join(',')}` +
      (alerts.length ? ' | ⚠ ' + alerts.join('；') : ' | OK'));
    if (alerts.length) failed++;
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log('[convert] 已更新', manifestPath);
  if (failed) { console.error('[convert] 存在超预算站点：', failed); process.exitCode = 1; }
}
main().catch(e => { console.error('[convert] FAIL', e && e.stack || e); process.exitCode = 1; });
