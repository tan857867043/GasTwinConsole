// 交付恢复演练：把交付目录的 Engine/VERSION、licenses、app.asar 与 Content 以硬链接映射到临时沙箱，
// 依次制造半写 GLB、缺失 pkg、未登记多余文件、损坏 manifest，确认 verify_release --strict 能逐项拦截，
// 恢复原文件后再次校验必须 PASS。全程不修改真实交付目录。
// 用法：node tools/drill_release_recovery.mjs [--dir <交付目录>]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, artifactsDir, writeJson } from './lib/harness.mjs';
import { fileURLToPath } from 'node:url';

let dir = path.join(ROOT, 'dist', '川渝输气管网数字孪生监控台');
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--dir') dir = path.resolve(process.argv[++i] || '');
  else if (a.startsWith('--dir=')) dir = path.resolve(a.slice(6));
}
if (!fs.existsSync(dir)) {
  console.error('[recovery] 交付目录不存在：' + dir);
  process.exit(2);
}

const OUT = artifactsDir('recovery');
const sandbox = path.join(OUT, 'sandbox-' + process.pid);
function linkOrCopy(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try { fs.linkSync(src, dst); } catch (e) { fs.copyFileSync(src, dst); }
}
function mirror(srcDir, dstDir) {
  for (const e of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, e.name), dst = path.join(dstDir, e.name);
    if (e.isDirectory()) mirror(src, dst);
    else if (e.isFile()) linkOrCopy(src, dst);
  }
}
function restoreFile(rel) {
  const src = path.join(dir, rel), dst = path.join(sandbox, rel);
  try { fs.unlinkSync(dst); } catch (e) {}
  linkOrCopy(src, dst);
}
function runVerify() {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'verify_release.mjs'), '--dir', sandbox, '--strict', '--allow-demo'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, windowsHide: true
  });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.mkdirSync(sandbox, { recursive: true });
  for (const rel of ['Engine/VERSION.txt', 'Engine/resources/app.asar']) linkOrCopy(path.join(dir, rel), path.join(sandbox, rel));
  mirror(path.join(dir, 'Engine', 'licenses'), path.join(sandbox, 'Engine', 'licenses'));
  mirror(path.join(dir, 'Content'), path.join(sandbox, 'Content'));

  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'Content', 'manifest.json'), 'utf8'));
  const complete = (manifest.stations || []).find(s => s && s.complete && s.glb && s.pkg);
  if (!complete) throw new Error('交付目录中没有齐全站场，无法演练');
  const glbRel = path.join('Content', complete.glb.name);
  const pkgRel = path.join('Content', complete.pkg.name);
  const cases = [];

  const base = runVerify();
  cases.push({ name: '基线：未破坏沙箱', expect: 'pass', ok: base.status === 0, detail: base.out.trim().split(/\r?\n/).slice(-2).join(' | ') });
  if (base.status !== 0) throw new Error('沙箱基线校验失败：\n' + base.out);

  // 1) 半写 GLB：只写前 4KB，模拟断电截断
  {
    const buf = fs.readFileSync(path.join(dir, glbRel));
    const dst = path.join(sandbox, glbRel);
    fs.unlinkSync(dst);
    fs.writeFileSync(dst, buf.subarray(0, Math.min(4096, buf.length)));
    const r = runVerify();
    cases.push({
      name: '半写 GLB（截断至 4KB）', expect: 'fail',
      ok: r.status !== 0 && /大小与清单不一致|sha256 与清单不一致|哈希\/体积不一致/.test(r.out),
      detail: (r.out.match(/\[FAIL\][^\n]*/) || [''])[0]
    });
    restoreFile(glbRel);
  }

  // 2) 缺 pkg：模拟换包中断丢失文件
  {
    fs.unlinkSync(path.join(sandbox, pkgRel));
    const r = runVerify();
    cases.push({
      name: '缺失 pkg 文件', expect: 'fail',
      ok: r.status !== 0 && /文件不存在/.test(r.out),
      detail: (r.out.match(/\[FAIL\][^\n]*/) || [''])[0]
    });
    restoreFile(pkgRel);
  }

  // 3) 未登记多余文件：模拟现场误放的旧模型
  {
    const extraRel = path.join('Content', '管道模型.glb');
    fs.writeFileSync(path.join(sandbox, extraRel), Buffer.from('not registered'));
    const r = runVerify();
    cases.push({
      name: 'Content 多余未登记文件', expect: 'fail',
      ok: r.status !== 0 && /多余文件/.test(r.out),
      detail: (r.out.match(/\[FAIL\][^\n]*/) || [''])[0]
    });
    fs.unlinkSync(path.join(sandbox, extraRel));
  }

  // 4) manifest 半写：模拟 JSON 截断
  {
    const mf = path.join(sandbox, 'Content', 'manifest.json');
    const buf = fs.readFileSync(path.join(dir, 'Content', 'manifest.json'));
    fs.unlinkSync(mf);
    fs.writeFileSync(mf, buf.subarray(0, Math.max(16, Math.floor(buf.length / 2))));
    const r = runVerify();
    cases.push({
      name: 'manifest 半写截断', expect: 'fail',
      ok: r.status !== 0 && /manifest\.json 解析失败/.test(r.out),
      detail: (r.out.match(/\[FAIL\][^\n]*/) || [''])[0]
    });
    restoreFile(path.join('Content', 'manifest.json'));
  }

  const restored = runVerify();
  cases.push({ name: '恢复原文件后再次校验', expect: 'pass', ok: restored.status === 0, detail: restored.out.trim().split(/\r?\n/).slice(-1)[0] });

  const ok = cases.every(c => c.ok);
  const result = {
    at: new Date().toISOString(), ok, dir: path.relative(ROOT, dir), completeStation: complete.code,
    cases,
    env: { node: process.version, platform: process.platform }
  };
  writeJson(path.join(OUT, 'result.json'), result);
  for (const c of cases) console.log(`[recovery] ${c.ok ? 'PASS' : 'FAIL'} ${c.name}（期望 ${c.expect}）→ ${c.detail}`);
  console.log(`[recovery] ${ok ? 'PASS' : 'FAILED'} → ${path.relative(ROOT, path.join(OUT, 'result.json'))}`);
  fs.rmSync(sandbox, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}

try { main(); }
catch (e) {
  console.error('[recovery] FAIL', e && e.stack || e);
  try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (err) {}
  process.exit(1);
}
