// 交互水准门禁（P0.3 / G-2）：采集冷/热进站耗时并按两档阈值判定。
// 用法：
//   node tools/verify_perf.mjs            # gate 档：回归基线（防止体验回退，未达即红）
//   node tools/verify_perf.mjs --strict   # strict 档：重构计划 §3 交互水准目标（未达即红，用来追踪差距）
//   node tools/verify_perf.mjs --skip-run # 复用上次 artifacts/_verify_perf.json（不重跑探针）
// 指标口径（探针实测，与 docs/重构计划 §3.3 一致）：
//   sceneMs   = 点击站场 → 目标站场景首帧可见/可交互（pf-viewer-switched）
//   elapsedMs = 点击站场 → 完整呈现（pf-holo-done，含全息过渡与相机推进）
// 说明：FPS / longtask(50ms) / 渲染资源曲线的采集由 P0.3 的后续项（浏览器侧 PerformanceObserver）补齐，
// 本脚本只对探针已有且可稳定复现的进站指标做硬判定。
import fs from 'fs';
import path from 'path';
import os from 'os';
import { ROOT, NODE, artifactsDir, runStep, writeJson } from './lib/harness.mjs';

const args = process.argv.slice(2);
const strict = args.includes('--strict');
const skipRun = args.includes('--skip-run');
const SKIP_RUN_MAX_AGE_MS = 15 * 60 * 1000;
const OUT_DIR = artifactsDir('verify_perf');
const PROBE_OUT = path.join(ROOT, 'artifacts', '_verify_perf.json');
const STATIONS = 'zx,pj,wz';

if (!skipRun) {
  console.log('[verify:perf] 运行进站耗时探针（probe_station_load，约 60~90s）…');
  // strict 档跑 2 轮：第 2 轮才是真正的热缓存命中（第 1 轮里后续站可能只是后台已构建未命中/未预热）
  const rounds = strict ? '2' : '1';
  const r = runStep('probe_station_load', NODE, ['tools/dev/probe_station_load.mjs', '--rounds=' + rounds, '--stations=' + STATIONS, '--out=' + PROBE_OUT], { timeout: 420000 });
  if (!r.ok) { console.log('[verify:perf] 探针执行失败'); console.log(String(r.out || '').split('\n').slice(-12).join('\n')); process.exit(1); }
}
if (!fs.existsSync(PROBE_OUT)) { console.log('[verify:perf] 缺少探针输出：' + PROBE_OUT); process.exit(1); }
if (skipRun) {
  const age = Date.now() - fs.statSync(PROBE_OUT).mtimeMs;
  if (age > SKIP_RUN_MAX_AGE_MS) {
    console.log('[verify:perf] 拒绝复用过期探针结果（已生成 ' + Math.round(age / 60000) + ' 分钟，上限 ' + (SKIP_RUN_MAX_AGE_MS / 60000) + ' 分钟）；请去掉 --skip-run 重跑');
    process.exit(1);
  }
}
const data = JSON.parse(fs.readFileSync(PROBE_OUT, 'utf8'));

// 阈值表：gate 保护既有体验（含本机实测余量），strict 对齐重构计划 §3.1
// 注：从地图点击进站包含宿主 120ms 详情展开 + 查看器短版全息 620ms，故「热切」按含壳全链路口径设 ≤700ms / ≤1600ms；
// 纯查看器内切站（已在详情页）预算仍为 ≤300ms，由 PF.getMachineState() 与探针分组校验。
const BUDGET = strict
  ? { cold: { sceneMs: 3000, elapsedMs: 5000 }, hot: { sceneMs: 700, elapsedMs: 1600 } }
  : { cold: { sceneMs: 4500, elapsedMs: 6500 }, hot: { sceneMs: 1000, elapsedMs: 2000 } };

const rows = [];
let ok = true;
for (const st of (data.stations || [])) {
  (st.rounds || []).forEach((rd, idx) => {
    // 第 1 次访问某站即使后台已构建（cache=true）也属首次进站：未预热/未发布缓存，按冷进站口径判定
    const cold = idx === 0 || !rd.cache;
    const b = cold ? BUDGET.cold : BUDGET.hot;
    const sceneMs = rd.sceneMs == null ? Infinity : rd.sceneMs;
    const elapsedMs = rd.elapsedMs == null ? Infinity : rd.elapsedMs;
    const pass = !rd.timeout && sceneMs <= b.sceneMs && elapsedMs <= b.elapsedMs;
    if (!pass) ok = false;
    rows.push({ station: st.id, phase: cold ? 'cold' : 'hot', sceneMs, elapsedMs, budget: b, pass, source: rd.source, timeout: !!rd.timeout });
    console.log(`[${pass ? 'PASS' : 'FAIL'}] ${st.id}(${cold ? '冷进站' : '热切'}) 首帧=${sceneMs}ms (≤${b.sceneMs}) 完整=${elapsedMs}ms (≤${b.elapsedMs}) 来源=${rd.source}`);
  });
}
if (!rows.length) { console.log('[verify:perf] 探针输出为空'); ok = false; }

const cpu = (os.cpus()[0] || {}).model || '';
const summary = {
  at: new Date().toISOString(), host: os.hostname(), platform: os.platform() + ' ' + os.release(),
  cpu, memGB: Math.round(os.totalmem() / 1073741824), mode: strict ? 'strict' : 'gate', ok, rows
};
writeJson(path.join(OUT_DIR, 'result.json'), summary);
console.log(`[verify:perf] ${ok ? 'ALL PASS' : 'FAILED'}（${strict ? 'strict 目标档' : 'gate 回归基线档'}）→ ${path.relative(ROOT, path.join(OUT_DIR, 'result.json'))}`);
if (!strict && ok) {
  console.log('[verify:perf] 提示：gate 档通过仅表示无回退；交互水准目标档请用 --strict 对照 §3.1（当前 strict 未达项见文档）');
}
process.exit(ok ? 0 : 1);
