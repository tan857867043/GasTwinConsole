import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { ROOT, NODE, runStep } from '../tools/lib/harness.mjs';
import { computeSourceHash } from '../tools/gen_content_manifest.mjs';

const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');

function makeFixture({ extra = false, corrupt = false, badSourceHash = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-release-neg-'));
  const engine = path.join(dir, 'Engine');
  const lic = path.join(engine, 'licenses');
  const content = path.join(dir, 'Content');
  fs.mkdirSync(lic, { recursive: true });
  fs.mkdirSync(content, { recursive: true });
  fs.writeFileSync(path.join(lic, 'THIRD_PARTY_NOTICES.txt'), 'notices');
  const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const sh = badSourceHash ? '0'.repeat(64) : computeSourceHash(ROOT);
  fs.writeFileSync(path.join(engine, 'VERSION.txt'),
    `version=2.0.0\nbuildTime=2026-01-01T00:00:00.000Z\ncommit=${head}\nsourceHash=${sh}\nelectron=45.8.1\n`);
  const pkg = Buffer.from('pkg');
  const res = Buffer.from(corrupt ? 'res-broken' : 'res');
  fs.writeFileSync(path.join(content, 'TST.pkg'), pkg);
  fs.writeFileSync(path.join(content, 'TST.res'), res);
  const manifest = {
    schemaVersion: 2,
    stations: [{
      code: 'TST', complete: true,
      pkg: { name: 'TST.pkg', size: pkg.length, sha256: sha(pkg) },
      res: { name: 'TST.res', size: res.length, sha256: sha(Buffer.from('res')) }
    }]
  };
  fs.writeFileSync(path.join(content, 'manifest.json'), JSON.stringify(manifest, null, 2));
  if (extra) fs.writeFileSync(path.join(content, 'stray.glb'), 'x');
  return dir;
}

function runVerify(dir) {
  return spawnSync(NODE, ['tools/verify_release.mjs', '--dir', dir, '--strict', '--allow-demo'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
}

test('verify_release：Content 夹带清单外多余文件必须失败', () => {
  const dir = makeFixture({ extra: true });
  try {
    const r = runVerify(dir);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /存在清单未登记的多余文件.*stray\.glb/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('verify_release：资源文件被改写导致 sha256 不符必须失败', () => {
  const dir = makeFixture({ corrupt: true });
  try {
    const r = runVerify(dir);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /TST\.res sha256 与清单不一致/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('verify_release：VERSION.txt sourceHash 过期必须失败', () => {
  const dir = makeFixture({ badSourceHash: true });
  try {
    const r = runVerify(dir);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /sourceHash 与当前源码不一致/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('harness.runStep：requireResult 下未输出结果行即使退出码 0 也判失败', () => {
  const r = runStep('neg', NODE, ['-e', 'console.log("no result line")'], { requireResult: true });
  assert.equal(r.status, 0);
  assert.equal(r.parsed, null);
  assert.equal(r.ok, false);
});

test('harness.runStep：requireResult 下输出 ok:false / 非零退出码均判失败，ok:true 才通过', () => {
  const bad = runStep('neg', NODE, ['-e', 'console.log("SMOKE_RESULT " + JSON.stringify({ok:false}))'], { requireResult: true });
  assert.equal(bad.ok, false);
  const good = runStep('pos', NODE, ['-e', 'console.log("DETAIL_RESULT " + JSON.stringify({ok:true}))'], { requireResult: true });
  assert.equal(good.ok, true);
});
