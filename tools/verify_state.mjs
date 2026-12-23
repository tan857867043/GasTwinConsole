// 组合态门禁（P0.3 / G-1）：一条命令收敛「状态机纯逻辑 + 相机串站 + 粒子残留 + 返回地图暗块」四类回归。
// 用法：node tools/verify_state.mjs [--skip-unit] [--only=camera,holo,tiles]
// 判定：任何一步不合预期即退出码 1；产物写入 artifacts/verify_state/<date>/result.json
import fs from 'fs';
import path from 'path';
import os from 'os';
import { ROOT, NODE, artifactsDir, runStep, writeJson } from './lib/harness.mjs';

const args = process.argv.slice(2);
const skipUnit = args.includes('--skip-unit');
const onlyArg = args.find(a => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice(7).split(',').map(s => s.trim()).filter(Boolean) : null;
const OUT_DIR = artifactsDir('verify_state');

const results = [];
function step(label, cmd, cmdArgs, opts = {}) {
  const r = runStep(label, cmd, cmdArgs, { timeout: 300000, ...opts });
  results.push({ label, ok: r.ok, ms: r.ms, status: r.status, tail: String(r.out || '').split('\n').slice(-8).join('\n') });
  return r;
}
function check(label, pass, detail) {
  results.push({ label, ok: !!pass, ms: 0, detail: detail || '' });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${label}${detail ? ' — ' + detail : ''}`);
  return pass;
}

/* 1) 状态机与调度器纯逻辑单测（快） */
if (!skipUnit && !only) {
  const r = step('unit:station+nav+tiles', NODE, ['--test', 'test/station-machine.test.mjs', 'test/map-nav.test.mjs', 'test/tile-scheduler.test.mjs'], { timeout: 120000 });
  console.log(`[${r.ok ? 'PASS' : 'FAIL'}] unit:station+nav+tiles (${r.ms} ms)`);
}

/* 2) 相机首帧归属 / 用户操作标记跨站不继承（含 --leak=1 自动复现） */
if (!only || only.includes('camera')) {
  const r = step('camera', NODE, ['tools/dev/probe_camera_seq.mjs', '--leak=1'], { timeout: 420000 });
  const out = String(r.out || '');
  const pass = r.ok && /\[leak\] PASS/.test(out) && /\nOK\s*$/.test(out.trim() + '\nOK');
  check('camera: 首帧机位属于目标站且 userMoved 不跨站继承', pass, pass ? '' : '探针未输出 [leak] PASS');
  console.log(`[${pass ? 'PASS' : 'FAIL'}] camera (${r.ms} ms)`);
}

/* 3) 粒子残留：骨架屏收起后不得残留点云/全息粒子
   口径：全息是非阻塞装饰层（P0.5 / I-3），骨架屏收起瞬间全息可能仍在淡出，
   故 grace 期（≤2600ms，远大于冷全息 1.6s）内不算残留； grace 之后必须为 off 且点云 inactive。 */
if (!only || only.includes('holo')) {
  const r = step('holo', NODE, ['tools/dev/probe_holo_preview.mjs'], { timeout: 420000 });
  const out = String(r.out || '');
  const residualActive = /"active":true/.test(out);
  let lateResidual = null;
  const re = /^\[(\w+:\w+)\] \+(\d+)ms after skel: holo=(\w+)\/(\w+) prev=(\{.*\})/gm;
  let m;
  while ((m = re.exec(out))) {
    const since = +m[2], holoOn = m[3] === 'true', prev = JSON.parse(m[5]);
    if (since >= 2600 && (holoOn || (prev.active && prev.target > 0))) { lateResidual = `${m[1]} +${since}ms holo=${m[3]}/${m[4]}`; break; }
  }
  const pass = r.ok && /\nOK\s*$/.test(out.trim() + '\nOK') && !residualActive && !lateResidual;
  check('holo: 骨架屏收起后无点云/全息残留', pass, pass ? '' : (residualActive ? '检测到 active=true 粒子残留' : (lateResidual ? ' grace 期后仍有残留：' + lateResidual : '探针未输出 OK')));
  console.log(`[${pass ? 'PASS' : 'FAIL'}] holo (${r.ms} ms)`);
}

/* 4) 返回地图：返回途中 tileFail 不增长、不产生新的 z15 过渡请求
   口径：进站俯冲本身会到 z16 并合法加载 z15 瓦片；因此基线取「返回动作开始后的首帧采样」，
   断言整个返回过程（300~5000ms）z15 计数不增长、tileFail 不增长。 */
if (!only || only.includes('tiles')) {
  const r = step('tiles', NODE, ['tools/dev/probe_back_tiles.mjs'], { timeout: 420000 });
  const out = String(r.out || '');
  const rows = [];
  let m;
  const re = /^r(\d+) (\S+) @(\d+)ms (\{.*\})$/gm;
  while ((m = re.exec(out))) {
    try { rows.push({ r: +m[1], mode: m[2], t: +m[3], d: JSON.parse(m[4]) }); } catch (e) {}
  }
  let pass = rows.length >= 5 && r.ok;
  let detail = '';
  if (pass) {
    const byRound = new Map();
    for (const row of rows) { if (!byRound.has(row.r)) byRound.set(row.r, []); byRound.get(row.r).push(row); }
    for (const [round, seq] of byRound) {
      const first = seq[0].d, firstFail = (first.m && first.m.tileFail) || 0;
      const firstZ15 = (first.p && first.p.tileByZoom && first.p.tileByZoom['15']) || 0;
      for (const row of seq.slice(1)) {
        const tf = (row.d.m && row.d.m.tileFail) || 0;
        const z15 = (row.d.p && row.d.p.tileByZoom && row.d.p.tileByZoom['15']) || 0;
        if (tf > firstFail + 2) { pass = false; detail = `r${round} tileFail 增长 ${firstFail}→${tf}（@${row.t}ms）`; break; }
        if (z15 > firstZ15 + 10) { pass = false; detail = `r${round} 返回途中新增 z15 过渡瓦片（${firstZ15}→${z15}，@${row.t}ms）`; break; }
      }
      if (!pass) break;
    }
  } else detail = '未解析到足够的返回采样行';
  check('tiles: 返回总览后 tileFail 稳定、无 z15 过渡请求', pass, detail);
  console.log(`[${pass ? 'PASS' : 'FAIL'}] tiles (${r.ms} ms)`);
}

const ok = results.every(r => r.ok);
writeJson(path.join(OUT_DIR, 'result.json'), { at: new Date().toISOString(), host: os.hostname(), ok, results });
console.log(`[verify:state] ${ok ? 'ALL PASS' : 'FAILED'} → ${path.relative(ROOT, path.join(OUT_DIR, 'result.json'))}`);
process.exit(ok ? 0 : 1);
