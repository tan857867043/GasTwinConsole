/* check_static 的查看器脚本顺序断言 —— 负向验证（node:test，零依赖）
   做法：把真实的 tools/check_static.mjs 复制到临时根目录，按它的 JS_FILES / REQUIRED 造最小夹具，
   再改夹具里的 viewer.html 顺序，断言门禁会失败且报错指向顺序问题。
   （正向用例：当前真实工作区的 npm run check 已覆盖；这里保证「门禁真的会红」。） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE_SRC = path.join(ROOT, 'tools', 'check_static.mjs');

function listFromGate(source, name) {
  const m = new RegExp('const ' + name + ' = \\[([\\s\\S]*?)\\];').exec(source);
  assert.ok(m, 'check_static.mjs 中未找到 ' + name);
  return Array.from(m[1].matchAll(/'([^']+)'/g), x => x[1]);
}

const GOOD_SCRIPTS = [
  '<script src="viewer/three.min.js?v=20261222o"></script>',
  '<script src="viewer/parts/geo-basic.js?v=20261222o"></script>',
  '<script src="viewer/parts/geo-path.js?v=20261222o"></script>',
  '<script src="viewer/parts/geo-vessel.js?v=20261222o"></script>',
  '<script src="viewer/parts/geo-ladder.js?v=20261222o"></script>',
  '<script src="viewer/vendor/meshopt_decoder.js?v=20261223p1"></script>',
  '<script src="viewer/vendor/GLTFLoader.js?v=20261223p1"></script>',
  '<script src="viewer/state/station-machine.js?v=20261223d"></script>',
  '<script src="viewer/state/viewer-diag.js?v=20261224a"></script>',
  '<script src="viewer/pf-app.js?v=20261222o"></script>'
];

// 在临时根目录造一份最小项目 + 真实 check_static.mjs，返回 { dir, run }
function makeFixture(scripts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gastwin-gate-'));
  const gateSource = fs.readFileSync(GATE_SRC, 'utf8');
  fs.mkdirSync(path.join(dir, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tools', 'check_static.mjs'), gateSource);
  for (const rel of listFromGate(gateSource, 'JS_FILES')) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, '/* fixture */\n');
  }
  for (const rel of listFromGate(gateSource, 'REQUIRED')) {
    if (rel === 'tiles') { fs.mkdirSync(path.join(dir, 'tiles'), { recursive: true }); continue; }
    if (rel === 'package.json') continue;   // 单独写
    if (/\.(html)$/i.test(rel)) continue;   // 单独写
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, '/* fixture */\n');
  }
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'fixture', scripts: { smoke: 'electron .' }, build: { files: ['desktop/**/*'] }
  }, null, 2));
  const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; connect-src \'self\' gt-res:;">';
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><head>' + csp + '</head><title>fixture</title>');
  fs.writeFileSync(path.join(dir, 'viewer.html'),
    '<!doctype html><head>' + csp + '</head><title>viewer</title>\n' + scripts.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, '管道程序化建模工具.html'),
    '<!doctype html><head>' + csp + '</head><title>editor</title>');
  function run() {
    try {
      const out = execFileSync(process.execPath, [path.join(dir, 'tools', 'check_static.mjs')], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
      });
      return { ok: true, out };
    } catch (e) {
      return { ok: false, out: String((e.stdout || '') + (e.stderr || '')) };
    }
  }
  return { dir, run };
}

function withFixture(scripts, fn) {
  const f = makeFixture(scripts);
  try { fn(f); } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
}

test('顺序正确（含 ?v= 查询串）：门禁放行', () => {
  withFixture(GOOD_SCRIPTS, ({ run }) => {
    const r = run();
    assert.equal(r.ok, true, '正确顺序应 PASS，实际输出：' + r.out);
    assert.match(r.out, /\[check\] PASS/);
  });
});

test('geo-ladder 排到 geo-basic 之前：门禁失败并指出依赖被破坏', () => {
  const scripts = GOOD_SCRIPTS.slice();
  [scripts[1], scripts[4]] = [scripts[4], scripts[1]];   // basic ↔ ladder 互换
  withFixture(scripts, ({ run }) => {
    const r = run();
    assert.equal(r.ok, false, '顺序错误必须让门禁失败');
    assert.match(r.out, /geo-basic\.js 必须先于 viewer\/parts\/geo-ladder\.js 加载/);
  });
});

test('parts 排到 pf-app.js 之后：门禁失败并指出加载顺序', () => {
  const scripts = GOOD_SCRIPTS.slice();
  scripts.push(scripts.splice(2, 1)[0]);   // geo-path 挪到末尾（pf-app 之后）
  withFixture(scripts, ({ run }) => {
    const r = run();
    assert.equal(r.ok, false);
    assert.match(r.out, /viewer\/parts\/geo-path\.js 必须在 viewer\/pf-app\.js 之前加载/);
  });
});

test('缺 parts 引用 / 只在 HTML 注释里引用：门禁失败并报「未引用」', () => {
  const missing = GOOD_SCRIPTS.filter(s => !s.includes('geo-vessel'));
  withFixture(missing, ({ run }) => {
    const r = run();
    assert.equal(r.ok, false);
    assert.match(r.out, /未引用 viewer\/parts\/geo-vessel\.js/);
  });
  const commented = GOOD_SCRIPTS.map(s =>
    s.includes('geo-vessel') ? '<!-- <script src="viewer/parts/geo-vessel.js?v=1"></script> -->' : s);
  withFixture(commented, ({ run }) => {
    const r = run();
    assert.equal(r.ok, false);
    assert.match(r.out, /未引用 viewer\/parts\/geo-vessel\.js/, '注释掉的 script 不算加载');
  });
});

test('重复引用同一 parts：门禁失败并报重复次数', () => {
  const dup = GOOD_SCRIPTS.concat(['<script src="viewer/parts/geo-basic.js"></script>']);
  withFixture(dup, ({ run }) => {
    const r = run();
    assert.equal(r.ok, false);
    assert.match(r.out, /重复引用 viewer\/parts\/geo-basic\.js（2 次）/);
  });
});

test('缺 viewer/pf-app.js 引用：门禁失败', () => {
  const noApp = GOOD_SCRIPTS.filter(s => !s.includes('pf-app.js'));
  withFixture(noApp, ({ run }) => {
    const r = run();
    assert.equal(r.ok, false);
    assert.match(r.out, /未引用 viewer\/pf-app\.js/);
  });
});

test('viewer/three.min.js 缺失：门禁失败并报「未引用」', () => {
  const noThree = GOOD_SCRIPTS.filter(s => !s.includes('three.min.js'));
  withFixture(noThree, ({ run }) => {
    const r = run();
    assert.equal(r.ok, false);
    assert.match(r.out, /未引用 viewer\/three\.min\.js/);
  });
});

test('viewer/three.min.js 排在 parts 之后：门禁失败（parts 依赖全局 THREE）', () => {
  const lateThree = GOOD_SCRIPTS.slice();
  const three = lateThree.splice(0, 1)[0];              // 取出 three.min.js
  lateThree.splice(4, 0, three);                        // 插到 geo-ladder 之后、station-machine/pf-app 之前
  withFixture(lateThree, ({ run }) => {
    const r = run();
    assert.equal(r.ok, false);
    assert.match(r.out, /viewer\/three\.min\.js 必须在 viewer\/parts\/\* 之前加载/);
  });
});

test('station-machine 排到 pf-app.js 之后：门禁失败并指出加载顺序', () => {
  const scripts = GOOD_SCRIPTS.slice();
  const i = scripts.findIndex(s => s.includes('station-machine'));
  const sm = scripts.splice(i, 1)[0];
  scripts.push(sm);   // 挪到末尾（pf-app.js 之后）
  withFixture(scripts, ({ run }) => {
    const r = run();
    assert.equal(r.ok, false);
    assert.match(r.out, /viewer\/state\/station-machine\.js 必须在 viewer\/pf-app\.js 之前加载/);
  });
});
