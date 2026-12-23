// 一键验收（L0 静态 + L2 桌面冒烟 + L2 详情自检）
// 用法：node tools/verify_all.mjs [--skip-detail]
// 产物：artifacts/verify/<YYYY-MM-DD>/result.json + smoke.png / detail.png
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawnSync } from 'child_process';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const NODE = process.execPath;
const skipDetail = process.argv.includes('--skip-detail');
const date = new Date().toISOString().slice(0, 10);
const OUT_DIR = path.join(ROOT, 'artifacts', 'verify', date);
fs.mkdirSync(OUT_DIR, { recursive: true });

function run(label, cmd, args, opts = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: opts.timeout || 180000, env: opts.env || process.env });
  const ms = Date.now() - t0;
  const out = (r.stdout || '') + (r.stderr || '');
  let parsed = null;
  const m = out.match(/(SMOKE_RESULT|DETAIL_RESULT) (\{.*\})/);
  if (m) { try { parsed = JSON.parse(m[2]); } catch (e) {} }
  const ok = r.status === 0 && (!parsed || parsed.ok === true);
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label} (${ms} ms)`);
  if (!ok) console.log(out.split('\n').slice(-12).join('\n'));
  return { label, ok, ms, status: r.status, parsed, tail: out.split('\n').slice(-6).join('\n') };
}

let electronPath = '';
try { electronPath = require('electron'); } catch (e) { electronPath = ''; }
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;   // WorkBuddy 等宿主会注入该变量，导致 electron 以纯 Node 运行

const results = [];
results.push(run('static', NODE, ['tools/check_static.mjs'], { timeout: 60000 }));
if (!process.argv.includes('--skip-ui')) {
  results.push(run('ui', NODE, ['tools/verify_display.mjs'], { timeout: 220000 }));
}

if (electronPath && fs.existsSync(electronPath)) {
  results.push(run('smoke', electronPath, ['.', '--smoke-test'], {
    timeout: 120000,
    env: { ...env, SMOKE_OUT: path.join(OUT_DIR, 'smoke.png') }
  }));
  if (!skipDetail) {
    results.push(run('detail', electronPath, ['.', '--detail-test'], {
      timeout: 150000,
      env: { ...env, DETAIL_OUT: path.join(OUT_DIR, 'detail.png') }
    }));
  }
} else {
  results.push({ label: 'smoke', ok: false, ms: 0, status: -1, parsed: null, tail: 'electron 二进制未安装（node_modules/electron）' });
  if (!skipDetail) results.push({ label: 'detail', ok: false, ms: 0, status: -1, parsed: null, tail: 'electron 二进制未安装' });
}

const ok = results.every(r => r.ok);
const summary = { at: new Date().toISOString(), host: os.hostname(), node: process.version, ok, results };
fs.writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify(summary, null, 2));
console.log(`[verify] ${ok ? 'ALL PASS' : 'FAILED'} → ${path.relative(ROOT, path.join(OUT_DIR, 'result.json'))}`);
process.exit(ok ? 0 : 1);
