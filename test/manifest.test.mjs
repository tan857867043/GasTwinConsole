/* Content 清单生成器单元测试（node:test，零依赖） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildManifest, writeManifest, loadStations, computeSourceHash } from '../tools/gen_content_manifest.mjs';

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

test('loadStations：从 station-data.js 读得 6 站资源代号', () => {
  const list = loadStations();
  assert.equal(list.length, 6);
  assert.deepEqual(list.map(s => s.code), ['CK-01', 'NB-02', 'PJ-03', 'ZX-04', 'WZ-05', 'WP-06']);
  assert.ok(list.every(s => s.id), '每站都应有 id');
});

test('buildManifest：pkg+res 齐全才 complete，sha256/size 与磁盘一致，缺包字段为 null', () => {
  const dir = tmpDir('gastwin-manifest-');
  try {
    const pkgBuf = Buffer.from('pkg-demo-ck');
    const resBuf = Buffer.from('res-demo-ck');
    fs.writeFileSync(path.join(dir, 'CK-01.pkg'), pkgBuf);
    fs.writeFileSync(path.join(dir, 'CK-01.res'), resBuf);
    fs.writeFileSync(path.join(dir, 'NB-02.pkg'), Buffer.from('only-pkg'));

    const m = buildManifest(dir, [{ code: 'CK-01' }, { code: 'NB-02' }, { code: 'PJ-03' }]);
    assert.equal(m.schemaVersion, 1);
    assert.ok(typeof m.generatedAt === 'string' && m.generatedAt.length > 0);
    assert.equal(m.stations.length, 3);

    const ck = m.stations[0];
    assert.equal(ck.code, 'CK-01');
    assert.equal(ck.complete, true);
    assert.deepEqual(ck.pkg, { name: 'CK-01.pkg', size: pkgBuf.length, sha256: sha256(pkgBuf) });
    assert.deepEqual(ck.res, { name: 'CK-01.res', size: resBuf.length, sha256: sha256(resBuf) });

    const nb = m.stations[1];
    assert.equal(nb.complete, false);
    assert.equal(nb.pkg.name, 'NB-02.pkg');
    assert.equal(nb.res, null);

    const pj = m.stations[2];
    assert.equal(pj.complete, false);
    assert.equal(pj.pkg, null);
    assert.equal(pj.res, null);

    assert.deepEqual(m.missing, ['NB-02', 'PJ-03']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('writeManifest：落盘 manifest.json 可回读且与内存一致', () => {
  const dir = tmpDir('gastwin-manifest-w-');
  try {
    fs.writeFileSync(path.join(dir, 'CK-01.pkg'), 'p');
    fs.writeFileSync(path.join(dir, 'CK-01.res'), 'r');
    const m = buildManifest(dir, [{ code: 'CK-01' }]);
    const out = writeManifest(dir, m);
    assert.equal(out.file, path.join(dir, 'manifest.json'));
    const back = JSON.parse(fs.readFileSync(out.file, 'utf8'));
    assert.deepEqual(back, m);
    assert.equal(back.stations[0].complete, true);
    assert.deepEqual(back.missing, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('computeSourceHash：对固定 6 文件输出 64 位 hex，且内容变化会改变结果', () => {
  const dir = tmpDir('gastwin-src-');
  try {
    const files = ['index.html', 'js/app.js', 'js/comm.js', 'viewer/pf-app.js', 'desktop/main.js', 'desktop/device-link.js'];
    for (const rel of files) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, 'content:' + rel);
    }
    const h1 = computeSourceHash(dir);
    assert.match(h1, /^[0-9a-f]{64}$/);
    assert.equal(computeSourceHash(dir), h1, '同一输入应确定性输出');
    fs.writeFileSync(path.join(dir, 'desktop/device-link.js'), 'changed');
    const h2 = computeSourceHash(dir);
    assert.notEqual(h2, h1, '任一文件内容变化应改变 sourceHash');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
