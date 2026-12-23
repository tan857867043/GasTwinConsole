// 一键验收（L0 静态 + L1 单测 + L3 交互 + L5 视觉基线 + L2 桌面冒烟 + L2 详情自检 + L4 组合态/交互水准/资源 + 交付校验）
// 用法：node tools/verify_all.mjs [--skip-static] [--skip-unit] [--skip-ui] [--skip-shots] [--skip-detail] [--skip-state] [--skip-perf] [--skip-resource] [--skip-release]
// 产物：artifacts/verify/<YYYY-MM-DD>/result.json + smoke.png / detail.png（视觉基线截图在 artifacts/shots/<date>/）
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawnSync } from 'child_process';
import { ROOT, NODE, artifactsDir, cleanEnv, electronBinary, runStep, writeJson } from './lib/harness.mjs';

const args = process.argv.slice(2);
const skipStatic = args.includes('--skip-static');
const skipUnit = args.includes('--skip-unit');
const skipUi = args.includes('--skip-ui');
const skipShots = args.includes('--skip-shots');
const skipDetail = args.includes('--skip-detail');
const skipState = args.includes('--skip-state');
const skipPerf = args.includes('--skip-perf');
const skipResource = args.includes('--skip-resource');
const skipRelease = args.includes('--skip-release');
const OUT_DIR = artifactsDir('verify');

const results = [];
function step(label, cmd, cmdArgs, opts = {}) {
  const r = runStep(label, cmd, cmdArgs, opts);
  const out = r.out;
  console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.label} (${r.ms} ms)`);
  if (!r.ok) console.log(out.split('\n').slice(-12).join('\n'));
  results.push({ label: r.label, ok: r.ok, ms: r.ms, status: r.status, parsed: r.parsed, tail: out.split('\n').slice(-6).join('\n') });
  return r;
}
function cleanupElectron() {
  if (process.platform !== 'win32') return;
  try { spawnSync('taskkill', ['/IM', 'electron.exe', '/F', '/T'], { windowsHide: true, stdio: 'ignore', timeout: 8000 }); } catch (e) {}
}

if (!skipStatic) step('static', NODE, ['tools/check_static.mjs'], { timeout: 60000 });
if (!skipUnit) step('unit', NODE, ['--test'], { timeout: 180000 });
if (!skipUi) step('ui', NODE, ['tools/verify_display.mjs'], { timeout: 220000 });
if (!skipShots) step('shots', NODE, ['tools/verify_shots.mjs'], { timeout: 180000 });

const electronPath = electronBinary();
if (electronPath && fs.existsSync(electronPath)) {
  step('smoke', electronPath, ['.', '--smoke-test'], {
    timeout: 120000,
    requireResult: true,
    env: cleanEnv({ SMOKE_OUT: path.join(OUT_DIR, 'smoke.png') })
  });
  cleanupElectron();
  if (!skipDetail) {
    step('detail', electronPath, ['.', '--detail-test'], {
      timeout: 150000,
      requireResult: true,
      env: cleanEnv({ DETAIL_OUT: path.join(OUT_DIR, 'detail.png') })
    });
    cleanupElectron();
  }
} else {
  results.push({ label: 'smoke', ok: false, ms: 0, status: -1, parsed: null, tail: 'electron 二进制未安装（node_modules/electron）' });
  if (!skipDetail) results.push({ label: 'detail', ok: false, ms: 0, status: -1, parsed: null, tail: 'electron 二进制未安装' });
}

// L4 门禁（P0.3）：组合态（相机/粒子/返回地图）+ 交互水准（冷热进站耗时，strict 目标档）+ 资源闭环
if (!skipState) { step('state', NODE, ['tools/verify_state.mjs'], { timeout: 900000 }); cleanupElectron(); }
if (!skipPerf) { step('perf', NODE, ['tools/verify_perf.mjs', '--strict'], { timeout: 600000 }); cleanupElectron(); }
if (!skipResource) { step('resource', NODE, ['tools/verify_resource.mjs'], { timeout: 600000 }); cleanupElectron(); }
// 当前 Content 缺 3 站资源包：按演示口径校验（--allow-demo）；补齐资源包后可去掉该参数
if (!skipRelease) step('release', NODE, ['tools/verify_release.mjs', '--strict', '--allow-demo'], { timeout: 120000 });

const ok = results.every(r => r.ok);
const summary = { at: new Date().toISOString(), host: os.hostname(), node: process.version, ok, results };
writeJson(path.join(OUT_DIR, 'result.json'), summary);
console.log(`[verify] ${ok ? 'ALL PASS' : 'FAILED'} → ${path.relative(ROOT, path.join(OUT_DIR, 'result.json'))}`);
process.exit(ok ? 0 : 1);
