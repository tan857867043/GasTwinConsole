/* Content 清单生成器单元测试（node:test，零依赖） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildManifest, writeManifest, loadStations, computeSourceHash, SOURCE_FILES } from '../tools/gen_content_manifest.mjs';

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

test('computeSourceHash：对固定 32 文件输出 64 位 hex，且内容变化会改变结果', () => {
  const dir = tmpDir('gastwin-src-');
  try {
    const files = ['index.html',
      'css/app.css', 'css/viewer.css',
      'js/app.js', 'js/comm.js', 'js/shell.js', 'js/link.js', 'js/state/map-nav.js', 'js/state/data-snapshot.js', 'js/state/camera-motion.js', 'js/state/map-engine.js',
      '管道程序化建模工具.html', 'viewer.html',
      'viewer/parts/geo-basic.js', 'viewer/parts/geo-path.js',
      'viewer/parts/geo-vessel.js', 'viewer/parts/geo-ladder.js',
      'viewer/state/station-machine.js', 'viewer/state/viewer-diag.js',
      'viewer/vendor/meshopt_decoder.js', 'viewer/vendor/GLTFLoader.js',
      'viewer/pf-app.js',
      'viewer/sky.js', 'viewer/ui-v1.js', 'viewer/ui-v2.js', 'viewer/ui-v3.js',
      'viewer/shot-mode.js', 'viewer/audit-mode.js',
      'desktop/main.js', 'desktop/device-link.js', 'desktop/preload.js', 'desktop/diag-export.js'];
    assert.equal(files.length, 32, '固定清单应为 32 项');
    assert.equal(files.length, SOURCE_FILES.length, '此处列出的固定文件应与 SOURCE_FILES 等长');
    assert.deepEqual(files, Array.from(SOURCE_FILES), '顺序口径需与 SOURCE_FILES 一致');
    for (const rel of files) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, 'content:' + rel);
    }
    const h1 = computeSourceHash(dir);
    assert.match(h1, /^[0-9a-f]{64}$/);
    assert.equal(computeSourceHash(dir), h1, '同一输入应确定性输出');
    // 任一参与文件变化都要改变结果：抽查样式 / 展示端脚本 / 查看器 parts / 主进程 / 预加载
    const mutated = [];
    for (const rel of ['desktop/device-link.js', 'viewer/parts/geo-basic.js', 'viewer/parts/geo-ladder.js',
      'css/app.css', 'js/link.js', 'desktop/preload.js', 'viewer/shot-mode.js']) {
      const abs = path.join(dir, rel);
      const old = fs.readFileSync(abs, 'utf8');
      fs.writeFileSync(abs, old + ':changed');
      assert.notEqual(computeSourceHash(dir), h1, rel + ' 内容变化应改变 sourceHash');
      fs.writeFileSync(abs, old);
      mutated.push(rel);
    }
    assert.equal(mutated.length, 7);
    assert.equal(computeSourceHash(dir), h1, '复原后应回到同一 hash');
    // 缺文件（读取失败按空内容）也要确定性：删掉一个 parts 不得抛异常
    fs.rmSync(path.join(dir, 'viewer/parts/geo-vessel.js'));
    assert.match(computeSourceHash(dir), /^[0-9a-f]{64}$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('SOURCE_FILES 覆盖面口径：32 项、按分组顺序、排除第三方 vendor、每个目录至少一项', () => {
  const list = Array.from(SOURCE_FILES);
  assert.equal(list.length, 32, 'SOURCE_FILES 应为 32 项（全部第一方运行时源文件）');
  assert.equal(new Set(list).size, 32, '不得有重复项');
  // 排除第三方 vendor（其版本升级不走 sourceHash 口径）
  for (const vendor of ['viewer/three.min.js', 'viewer/pako.js', 'viewer/utif.js', 'viewer/fbx-loader.js']) {
    assert.equal(list.includes(vendor), false, '第三方 vendor 不应进入 SOURCE_FILES：' + vendor);
  }
  // 每个目录分组至少一项
  const has = re => list.some(x => re.test(x));
  assert.ok(has(/^index\.html$/) && has(/^管道程序化建模工具\.html$/) && has(/^viewer\.html$/), '入口/编辑器/查看器三份 html 都要在');
  assert.ok(has(/^css\//), 'css/ 至少一项');
  assert.ok(has(/^js\//), 'js/ 至少一项');
  assert.ok(has(/^viewer\/parts\//), 'viewer/parts/ 至少一项');
  assert.ok(has(/^viewer\/(?!parts\/)/), 'viewer/ 主程序或增强脚本至少一项');
  assert.ok(has(/^desktop\//), 'desktop/ 至少一项');
  // 分组顺序：入口 html → 样式 → 展示端 js → 编辑器 html → viewer parts → viewer 主程序/增强 → desktop
  const at = sub => list.findIndex(x => x.indexOf(sub) === 0);
  const iApp = list.indexOf('index.html');
  const iCss = at('css/');
  const iJs = at('js/');
  const iViewerHtml = list.indexOf('管道程序化建模工具.html');
  const iParts = at('viewer/parts/');
  const iPf = list.indexOf('viewer/pf-app.js');
  const iDesktop = at('desktop/');
  assert.ok(iApp < iCss && iCss < iJs && iJs < iViewerHtml && iViewerHtml < iParts && iParts < iPf && iPf < iDesktop,
    '分组顺序应为 入口html → css → js → 编辑器html → viewer parts → viewer 主程序/增强 → desktop');
  assert.ok(list.lastIndexOf('viewer/sky.js') < iDesktop, 'viewer 增强脚本都要排在 desktop/ 之前');
  // 所有项均为相对路径且用正斜杠（跨平台确定性）
  for (const rel of list) {
    assert.equal(/^[A-Za-z]:|^\/|\\/.test(rel), false, '相对路径且正斜杠：' + rel);
  }
});

test('SOURCE_FILES 漂移守卫：desktop/main.js 与 gen_content_manifest 的顺序清单逐项一致', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'desktop', 'main.js'), 'utf8');
  const m = /const SOURCE_FILES = \[([\s\S]*?)\];/.exec(src);
  assert.ok(m, 'desktop/main.js 中未找到 SOURCE_FILES 字面量');
  const desktop = Array.from(m[1].matchAll(/'([^']+)'/g), x => x[1]);
  assert.deepEqual(desktop, Array.from(SOURCE_FILES),
    'desktop/main.js 的 SOURCE_FILES 与 tools/gen_content_manifest.mjs 不一致（sourceHash 口径会分裂）');
  assert.equal(desktop.length, 32, 'desktop/main.js 侧也应是 32 项');
  assert.ok(desktop.includes('viewer/parts/geo-basic.js') && desktop.includes('viewer/parts/geo-vessel.js'),
    'viewer/parts/* 必须纳入 sourceHash');
  assert.ok(desktop.indexOf('viewer/parts/geo-basic.js') < desktop.indexOf('viewer/pf-app.js'),
    'parts 顺序应排在 viewer/pf-app.js 之前');
});
