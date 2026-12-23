/* viewer/state/station-machine.js 切站状态机单元测试（node:test，零依赖）
   覆盖：全 phase × event 矩阵不变量、冷/热进站全流程与动作表、点云预览保留、竞态（过期 epoch / 错站 id）、
        任意阶段打断、重复切换与重复回执、失败与重试、纯函数性（不修改入参）、外壳实例隔离。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'viewer/state/station-machine.js'), 'utf8');

function load() {
  // 在主 realm 执行模块（跨 realm 的数组/对象原型不同，会干扰 assert 深比较）
  vm.runInThisContext(SRC, { filename: 'viewer/state/station-machine.js' });
  return globalThis.PF_STATE.StationMachine;
}
const SM = load();

function start(over) { return Object.assign(SM.initial(), over || {}); }
function pureTransition(state, event) {
  const before = JSON.stringify(state);
  const res = SM.transition(state, event);
  assert.equal(JSON.stringify(state), before, 'transition 不得修改入参 state');
  assert.deepEqual(SM.invariants(res.state), [], '迁移结果必须满足不变量');
  assert.ok(Array.isArray(res.actions), 'actions 必须是数组');
  return res;
}
function step(state, event) { return pureTransition(state, event).state; }

/* ---------- 各阶段代表状态 ---------- */
function stateAt(phase) {
  switch (phase) {
    case 'idle': return start();
    case 'loading': return step(start(), { type: 'SWITCH', id: 'pj' });
    case 'holo': return step(stateAt('loading'), { type: 'BUILD_DONE', id: 'pj', epoch: 1 });
    case 'ready': return step(stateAt('holo'), { type: 'HOLO_DONE', id: 'pj', epoch: 1 });
    case 'error': return step(stateAt('load' + 'ing'), { type: 'FAIL', id: 'pj', epoch: 1, error: 'BOOM' });
    default: throw new Error('unknown phase ' + phase);
  }
}

function eventFor(phase, type) {
  const s = stateAt(phase);
  const id = s.stationId || 'pj';
  switch (type) {
    case 'SWITCH': return { type: 'SWITCH', id: 'zx' };
    case 'PREVIEW_SHOWN': return { type: 'PREVIEW_SHOWN', id: id, epoch: s.epoch };
    case 'BUILD_DONE': return { type: 'BUILD_DONE', id: id, epoch: s.epoch, cached: s.cached };
    case 'HOLO_DONE': return { type: 'HOLO_DONE', id: id, epoch: s.epoch };
    case 'USER_CAMERA': return { type: 'USER_CAMERA' };
    case 'CLOSE': return { type: 'CLOSE' };
    case 'FAIL': return { type: 'FAIL', id: id, epoch: s.epoch, error: 'E' };
    case 'RETRY': return { type: 'RETRY' };
    default: throw new Error('no sample for ' + type);
  }
}

test('模块导出结构完整', () => {
  assert.equal(SM.VERSION, 1);
  assert.deepEqual(SM.PHASES, ['idle', 'loading', 'holo', 'ready', 'error']);
  assert.deepEqual(SM.EVENTS, ['SWITCH', 'PREVIEW_SHOWN', 'BUILD_DONE', 'HOLO_DONE', 'USER_CAMERA', 'CLOSE', 'FAIL', 'RETRY']);
  assert.equal(typeof SM.create, 'function');
  assert.equal(typeof SM.transition, 'function');
  assert.equal(typeof SM.invariants, 'function');
});

test('初始状态满足不变量', () => {
  const s = SM.initial();
  assert.equal(s.phase, 'idle');
  assert.equal(s.epoch, 0);
  assert.equal(s.stationId, null);
  assert.deepEqual(SM.invariants(s), []);
});

test('全矩阵：5 态 × 8 事件不抛错、不改入参、结果恒满足不变量', () => {
  for (const phase of SM.PHASES) {
    for (const type of SM.EVENTS) {
      const s = stateAt(phase);
      const ev = eventFor(phase, type);
      const res = pureTransition(s, ev);
      if (res.accepted) {
        assert.equal(res.changed, true, `${phase} + ${type} 接受但状态未变化`);
      } else {
        assert.equal(res.changed, false);
        assert.equal(res.state, s, '被忽略的事件必须原样返回状态引用');
        assert.ok(res.reason, '被忽略事件必须给出 reason');
        assert.deepEqual(res.actions, []);
      }
    }
  }
});

test('非法事件与非法状态安全降级', () => {
  const s = start();
  assert.equal(SM.transition(s, null).accepted, false);
  assert.equal(SM.transition(s, { type: 'NOPE' }).accepted, false);
  assert.equal(SM.transition(s, { type: 'SWITCH' }).reason, 'missing-id');
  assert.equal(SM.transition(null, { type: 'SWITCH', id: 'a' }).accepted, false);
});

test('冷进站全流程：idle → loading → holo(full) → ready，动作表逐项断言', () => {
  let s = start();
  let r = pureTransition(s, { type: 'SWITCH', id: 'pj' });
  assert.deepEqual(r.actions, [
    { type: 'cancelCamAnim' }, { type: 'stopHolo' }, { type: 'clearPreview' }, { type: 'resetView' },
    { type: 'enterLoading', cached: false, warm: false }
  ]);
  s = r.state;
  assert.equal(s.phase, 'loading');
  assert.equal(s.epoch, 1);
  assert.equal(s.stationId, 'pj');
  assert.equal(s.cached, false);

  r = pureTransition(s, { type: 'PREVIEW_SHOWN', id: 'pj', epoch: 1 });
  assert.equal(r.state.previewShown, true);
  assert.deepEqual(r.actions, []);
  s = r.state;

  r = pureTransition(s, { type: 'BUILD_DONE', id: 'pj', epoch: 1 });
  assert.equal(r.state.phase, 'holo');
  assert.equal(r.state.holoKind, 'full');
  assert.equal(r.state.warm, true);
  assert.deepEqual(r.actions, [
    { type: 'fadePreview', fast: false },
    { type: 'enterHolo', kind: 'full' }
  ]);
  s = r.state;

  r = pureTransition(s, { type: 'HOLO_DONE', id: 'pj', epoch: 1 });
  assert.equal(r.state.phase, 'ready');
  assert.equal(r.state.holoKind, null);
  assert.deepEqual(r.actions, [{ type: 'advanceFinal' }]);
});

test('热缓存命中：BUILD_DONE 直接进入短版全息与快速淡出点云', () => {
  let s = start();
  let r = pureTransition(s, { type: 'SWITCH', id: 'zx', cached: true, warm: true });
  assert.equal(r.state.phase, 'loading');
  assert.equal(r.state.cached, true);
  assert.equal(r.state.warm, true);
  assert.deepEqual(r.actions, [
    { type: 'cancelCamAnim' }, { type: 'stopHolo' }, { type: 'clearPreview' }, { type: 'resetView' },
    { type: 'enterLoading', cached: true, warm: true }
  ]);
  r = pureTransition(r.state, { type: 'BUILD_DONE', id: 'zx', epoch: r.state.epoch });
  assert.equal(r.state.phase, 'holo');
  assert.equal(r.state.holoKind, 'short');
  assert.deepEqual(r.actions, [
    { type: 'fadePreview', fast: true },
    { type: 'enterHolo', kind: 'short' }
  ]);
});

test('缓存已入但未预热：先 loading 分片预热，BUILD_DONE 后才进入短版全息', () => {
  let s = start();
  let r = pureTransition(s, { type: 'SWITCH', id: 'wz', cached: true, warm: false });
  assert.equal(r.state.phase, 'loading');
  assert.equal(r.state.warm, false);
  assert.deepEqual(r.actions[4], { type: 'enterLoading', cached: true, warm: false });
  r = pureTransition(r.state, { type: 'BUILD_DONE', id: 'wz', epoch: r.state.epoch });
  assert.equal(r.state.holoKind, 'short');
  assert.equal(r.state.warm, true);
});

test('点云预览保留：SWITCH(previewActive) 不清理预览、不重置用户等待期镜头', () => {
  let s = step(start(), { type: 'SWITCH', id: 'pj' });
  s = step(s, { type: 'BUILD_DONE', id: 'pj', epoch: 1 });
  s = step(s, { type: 'HOLO_DONE', id: 'pj', epoch: 1 });
  s = step(s, { type: 'USER_CAMERA' });
  assert.equal(s.userMoved, true);
  assert.equal(s.autoAdvance, false);
  // 再次切到同一站且点云已在显示：保留 userMoved，仅停旧缓动/全息
  const r = pureTransition(s, { type: 'SWITCH', id: 'pj', previewActive: true });
  assert.equal(r.state.phase, 'loading');
  assert.equal(r.state.previewShown, true);
  assert.equal(r.state.userMoved, true);
  assert.equal(r.state.autoAdvance, false);
  assert.equal(r.state.epoch, 2);
  assert.deepEqual(r.actions, [
    { type: 'cancelCamAnim' }, { type: 'stopHolo' },
    { type: 'enterLoading', cached: false, warm: false }
  ]);
});

test('重复切换同一站（无预览）：epoch 递增、清预览、重置镜头标记', () => {
  let s = step(start(), { type: 'SWITCH', id: 'pj', cached: true, warm: true });
  s = step(s, { type: 'USER_CAMERA' });
  const r = pureTransition(s, { type: 'SWITCH', id: 'pj', cached: true, warm: true });
  assert.equal(r.state.epoch, 2);
  assert.equal(r.state.previousId, null, '同站重复切换不应把本站记作上一站');
  assert.equal(r.state.userMoved, false);
  assert.equal(r.state.autoAdvance, true);
  assert.ok(r.actions.some(a => a.type === 'resetView'));
  assert.ok(r.actions.some(a => a.type === 'clearPreview'));
});

test('竞态：旧 epoch 的构建/全息/预览回执一律丢弃', () => {
  let s = step(start(), { type: 'SWITCH', id: 'pj' });      // epoch 1
  s = step(s, { type: 'SWITCH', id: 'zx' });                // epoch 2，打断 pj
  const oldPreview = pureTransition(s, { type: 'PREVIEW_SHOWN', id: 'pj', epoch: 1 });
  assert.equal(oldPreview.accepted, false);
  assert.equal(oldPreview.reason, 'stale');
  const oldBuild = pureTransition(s, { type: 'BUILD_DONE', id: 'pj', epoch: 1 });
  assert.equal(oldBuild.accepted, false);
  assert.equal(oldBuild.reason, 'stale');
  // 当前 epoch 但错站 id 同样丢弃
  const wrongId = pureTransition(s, { type: 'BUILD_DONE', id: 'pj', epoch: 2 });
  assert.equal(wrongId.accepted, false);
  // 缺 epoch 字段时仅按 id 校验（兼容宿主旧路径）
  const byId = pureTransition(s, { type: 'BUILD_DONE', id: 'zx' });
  assert.equal(byId.accepted, true);
});

test('竞态：全息播放中被新 SWITCH 打断，旧 HOLO_DONE 不会把新站判成 ready', () => {
  let s = step(start(), { type: 'SWITCH', id: 'pj' });
  s = step(s, { type: 'BUILD_DONE', id: 'pj', epoch: 1 });
  assert.equal(s.phase, 'holo');
  let r = pureTransition(s, { type: 'SWITCH', id: 'wz' });
  assert.equal(r.state.phase, 'loading');
  assert.equal(r.state.epoch, 2);
  assert.ok(r.actions.some(a => a.type === 'stopHolo'));
  const late = pureTransition(r.state, { type: 'HOLO_DONE', id: 'pj', epoch: 1 });
  assert.equal(late.accepted, false);
  assert.equal(late.state.phase, 'loading');
  // 新站构建完成后正常进入全息
  const nb = pureTransition(late.state, { type: 'BUILD_DONE', id: 'wz', epoch: 2 });
  assert.equal(nb.state.phase, 'holo');
  assert.equal(nb.state.holoKind, 'full');
});

test('连续快速切换 6 站：只保留最后一次目标且每次 epoch 严格递增', () => {
  let s = start();
  const ids = ['dk', 'nb', 'pj', 'zx', 'wz', 'wzp'];
  ids.forEach((id, i) => {
    const r = pureTransition(s, { type: 'SWITCH', id: id });
    s = r.state;
    assert.equal(s.epoch, i + 1);
    assert.equal(s.stationId, id);
    assert.equal(s.phase, 'loading');
    // 旧站迟到的构建回执全部应被丢弃
    for (let k = 0; k < i; k++) {
      const stale = SM.transition(s, { type: 'BUILD_DONE', id: ids[k], epoch: k + 1 });
      assert.equal(stale.accepted, false);
    }
  });
});

test('重复回执幂等：ready 后再来 HOLO_DONE / BUILD_DONE 均被忽略', () => {
  let s = stateAt('ready');
  const again = pureTransition(s, { type: 'HOLO_DONE', id: 'pj', epoch: 1 });
  assert.equal(again.accepted, false);
  assert.equal(again.reason, 'phase');
  const lateBuild = pureTransition(s, { type: 'BUILD_DONE', id: 'pj', epoch: 1 });
  assert.equal(lateBuild.accepted, false);
  const latePreview = pureTransition(s, { type: 'PREVIEW_SHOWN', id: 'pj', epoch: 1 });
  assert.equal(latePreview.accepted, false);
});

test('PREVIEW_SHOWN 只在 loading 有效，重复展示为 noop', () => {
  let s = stateAt('loading');
  let r = pureTransition(s, { type: 'PREVIEW_SHOWN', id: 'pj', epoch: 1 });
  assert.equal(r.changed, true);
  const dup = pureTransition(r.state, { type: 'PREVIEW_SHOWN', id: 'pj', epoch: 1 });
  assert.equal(dup.accepted, false);
  assert.equal(dup.reason, 'noop');
  // holo 阶段的点云事件不再修改状态
  const holo = stateAt('holo');
  assert.equal(pureTransition(holo, { type: 'PREVIEW_SHOWN', id: 'pj', epoch: 1 }).accepted, false);
});

test('USER_CAMERA：任意阶段都可标记，重复调用 noop；下一次 SWITCH 重置', () => {
  for (const phase of ['loading', 'holo', 'ready', 'idle']) {
    const s = stateAt(phase);
    const r = pureTransition(s, { type: 'USER_CAMERA' });
    assert.equal(r.accepted, true, phase + ' 应接受 USER_CAMERA');
    assert.equal(r.state.userMoved, true);
    assert.equal(r.state.autoAdvance, false);
    assert.deepEqual(r.actions, [{ type: 'markUserMoved' }]);
    const dup = pureTransition(r.state, { type: 'USER_CAMERA' });
    assert.equal(dup.accepted, false);
    assert.equal(dup.reason, 'noop');
  }
  let s = step(stateAt('ready'), { type: 'USER_CAMERA' });
  s = step(s, { type: 'SWITCH', id: 'zx' });
  assert.equal(s.userMoved, false);
  assert.equal(s.autoAdvance, true);
});

test('CLOSE：任意非 idle 阶段回到 idle，epoch 递增、预览与缓存标记清空、保留 lastStationId', () => {
  for (const phase of ['loading', 'holo', 'ready', 'error']) {
    const s = stateAt(phase);
    const r = pureTransition(s, { type: 'CLOSE' });
    assert.equal(r.accepted, true);
    assert.equal(r.state.phase, 'idle');
    assert.equal(r.state.epoch, s.epoch + 1);
    assert.equal(r.state.stationId, 'pj');
    assert.equal(r.state.previewShown, false);
    assert.equal(r.state.cached, false);
    assert.equal(r.state.warm, false);
    assert.equal(r.state.error, null);
    assert.deepEqual(r.actions, [{ type: 'cancelCamAnim' }, { type: 'stopHolo' }, { type: 'clearPreview' }]);
    // 关闭后旧回执失效
    assert.equal(SM.transition(r.state, { type: 'BUILD_DONE', id: 'pj', epoch: s.epoch }).accepted, false);
  }
  // idle 上重复 CLOSE 忽略
  assert.equal(SM.transition(start(), { type: 'CLOSE' }).accepted, false);
  // idle 后重新切同一站可正常重建
  let s = step(stateAt('ready'), { type: 'CLOSE' });
  s = step(s, { type: 'SWITCH', id: 'pj' });
  assert.equal(s.phase, 'loading');
  assert.equal(s.cached, false);
});

test('FAIL：loading/holo 进入 error 并清理预览与全息；error 态迟到回执失效、RETRY 重新加载', () => {
  for (const phase of ['loading', 'holo']) {
    const s = stateAt(phase);
    const r = pureTransition(s, { type: 'FAIL', id: 'pj', epoch: s.epoch, error: 'WEBGL_LOST' });
    assert.equal(r.accepted, true);
    assert.equal(r.state.phase, 'error');
    assert.equal(r.state.error, 'WEBGL_LOST');
    assert.equal(r.state.holoKind, null);
    assert.equal(r.state.previewShown, false);
    assert.deepEqual(r.actions, [{ type: 'cancelCamAnim' }, { type: 'stopHolo' }, { type: 'clearPreview' }]);
    assert.equal(SM.transition(r.state, { type: 'BUILD_DONE', id: 'pj', epoch: s.epoch }).accepted, false);
    assert.equal(SM.transition(r.state, { type: 'HOLO_DONE', id: 'pj', epoch: s.epoch }).accepted, false);
    // RETRY 等价冷路径重新加载
    const rt = pureTransition(r.state, { type: 'RETRY' });
    assert.equal(rt.accepted, true);
    assert.equal(rt.state.phase, 'loading');
    assert.equal(rt.state.epoch, s.epoch + 1);
    assert.equal(rt.state.error, null);
    assert.ok(rt.actions.some(a => a.type === 'enterLoading'));
  }
  // ready / idle 不接受 FAIL
  assert.equal(SM.transition(stateAt('ready'), { type: 'FAIL', error: 'X', epoch: 1, id: 'pj' }).accepted, false);
  assert.equal(SM.transition(stateAt('idle'), { type: 'FAIL', error: 'X' }).accepted, false);
  // 非 error 态 RETRY 忽略
  assert.equal(SM.transition(stateAt('loading'), { type: 'RETRY' }).accepted, false);
});

test('previousId 只在真正换站时更新，用于打断后回溯', () => {
  let s = step(start(), { type: 'SWITCH', id: 'pj' });
  assert.equal(s.previousId, null);
  s = step(s, { type: 'BUILD_DONE', id: 'pj', epoch: 1 });
  s = step(s, { type: 'HOLO_DONE', id: 'pj', epoch: 1 });
  s = step(s, { type: 'SWITCH', id: 'zx' });
  assert.equal(s.previousId, 'pj');
  assert.equal(s.stationId, 'zx');
  s = step(s, { type: 'SWITCH', id: 'zx' });
  assert.equal(s.previousId, 'pj', '连续切同一站不应覆盖 previousId');
});

test('create() 外壳：状态快照隔离、dispatch 返回迁移结果、reset 复位', () => {
  const m = SM.create();
  assert.equal(m.getState().phase, 'idle');
  const r1 = m.dispatch({ type: 'SWITCH', id: 'dk' });
  assert.equal(r1.accepted, true);
  assert.equal(r1.state.epoch, 1);
  assert.equal(m.getState().stationId, 'dk');
  // 外部修改快照不影响内部状态
  const snap = m.getState();
  snap.phase = 'ready';
  snap.epoch = 999;
  assert.equal(m.getState().phase, 'loading');
  assert.equal(m.getState().epoch, 1);
  // 两个实例互不影响
  const m2 = SM.create();
  assert.equal(m2.getState().epoch, 0);
  m.reset();
  assert.equal(m.getState().phase, 'idle');
  assert.equal(m.getState().epoch, 0);
});

test('不变量自检能抓出典型违规状态', () => {
  const bad1 = Object.assign(start(), { phase: 'holo', stationId: 'pj', holoKind: null, warm: true });
  assert.ok(SM.invariants(bad1).length > 0);
  const bad2 = Object.assign(stateAt('ready'), { previewShown: true });
  assert.ok(SM.invariants(bad2).length > 0);
  const bad3 = Object.assign(start(), { userMoved: true, autoAdvance: true });
  assert.ok(SM.invariants(bad3).length > 0);
  const bad4 = Object.assign(stateAt('error'), { error: null });
  assert.ok(SM.invariants(bad4).length > 0);
});

test('模型测试：固定种子随机事件序列（含打断/过期回执/重复点击）恒满足不变量', () => {
  let seed = 0x12345678;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const ids = ['dk', 'nb', 'pj', 'zx', 'wz', 'wzp'];
  for (let run = 0; run < 200; run++) {
    const m = SM.create();
    for (let i = 0; i < 60; i++) {
      const st = m.getState();
      const id = pick(ids);
      let ev;
      switch (Math.floor(rnd() * 8)) {
        case 0: ev = { type: 'SWITCH', id, cached: rnd() < 0.5, warm: rnd() < 0.5, previewActive: rnd() < 0.2 }; break;
        case 1: ev = { type: 'PREVIEW_SHOWN', id, epoch: rnd() < 0.8 ? st.epoch : Math.max(0, st.epoch - 1) }; break;
        case 2: ev = { type: 'BUILD_DONE', id, epoch: rnd() < 0.8 ? st.epoch : st.epoch + 1, cached: rnd() < 0.5 }; break;
        case 3: ev = { type: 'HOLO_DONE', id: rnd() < 0.8 ? (st.stationId || id) : id, epoch: rnd() < 0.8 ? st.epoch : Math.max(0, st.epoch - 1) }; break;
        case 4: ev = { type: 'USER_CAMERA' }; break;
        case 5: ev = { type: 'CLOSE' }; break;
        case 6: ev = { type: 'FAIL', id, epoch: st.epoch, error: 'E' }; break;
        default: ev = { type: 'RETRY' };
      }
      const res = m.dispatch(ev);
      assert.ok(res && Array.isArray(res.actions), 'dispatch 必须返回结果');
      assert.deepEqual(SM.invariants(res.state), [], 'run ' + run + ' step ' + i + ' ' + JSON.stringify(ev));
    }
  }
});

test('S-5 环形事件日志：记录 event/phase/epoch/actions，上限 100 且不暴露内部数组', () => {
  const m = SM.create();
  m.dispatch({ type: 'SWITCH', id: 'pj', cached: true, warm: true });
  m.dispatch({ type: 'BUILD_DONE', id: 'pj', epoch: 1, cached: true });
  m.dispatch({ type: 'HOLO_DONE', id: 'pj', epoch: 1 });
  const log = m.getLog();
  assert.equal(log.length, 3);
  assert.deepEqual(log.map(x => x.event), ['SWITCH', 'BUILD_DONE', 'HOLO_DONE']);
  assert.deepEqual(log.map(x => x.to), ['loading', 'holo', 'ready']);
  assert.ok(Array.isArray(log[0].actions) && log[0].actions.length > 0);
  log.push({ event: 'TAMPER' });
  assert.equal(m.getLog().length, 3, 'getLog 必须返回副本');
  for (let i = 0; i < 130; i++) m.dispatch({ type: 'USER_CAMERA' });
  assert.equal(m.getLog().length, 100, '日志环形缓冲上限 100');
  m.reset();
  assert.equal(m.getLog().length, 0);
});
