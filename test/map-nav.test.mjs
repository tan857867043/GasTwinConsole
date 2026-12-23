/* js/state/map-nav.js 宿主导航状态机单元测试（node:test，零依赖）
   覆盖：5 态 × 9 事件矩阵、进站/返回全流程、连点打断、返回途中再进站、Esc 取消俯冲、
        直选上下站、错误态与重试、过期定时器/回执丢弃、纯函数性与外壳隔离。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/state/map-nav.js'), 'utf8');

function load() {
  // 在主 realm 执行模块（跨 realm 的数组/对象原型不同，会干扰 assert 深比较）
  vm.runInThisContext(SRC, { filename: 'js/state/map-nav.js' });
  return globalThis.DT_STATE.MapNav;
}
const NAV = load();

function pureTransition(state, event) {
  const before = JSON.stringify(state);
  const res = NAV.transition(state, event);
  assert.equal(JSON.stringify(state), before, 'transition 不得修改入参 state');
  assert.deepEqual(NAV.invariants(res.state), [], '迁移结果必须满足不变量');
  assert.ok(Array.isArray(res.actions), 'actions 必须是数组');
  return res;
}
function step(state, event) { return pureTransition(state, event).state; }

function stateAt(phase) {
  switch (phase) {
    case 'overview': return NAV.initial();
    case 'diving': return step(NAV.initial(), { type: 'SELECT', id: 'pj' });
    case 'detail-loading': {
      let s = step(stateAt('diving'), { type: 'OPEN', id: 'pj', ready: false });
      return s;
    }
    case 'detail-ready': return step(stateAt('detail-loading'), { type: 'SCENE_READY', id: 'pj' });
    case 'returning': return step(stateAt('detail-ready'), { type: 'CLOSE' });
    default: throw new Error('unknown phase ' + phase);
  }
}

function eventFor(phase, type) {
  const s = stateAt(phase);
  const id = s.stationId || 'pj';
  switch (type) {
    case 'SELECT': return { type: 'SELECT', id: 'zx' };
    case 'OPEN': return { type: 'OPEN', id: id, ready: true };
    case 'SCENE_READY': return { type: 'SCENE_READY', id: id, epoch: s.epoch };
    case 'HOLO_DONE': return { type: 'HOLO_DONE', id: id, epoch: s.epoch };
    case 'FAIL': return { type: 'FAIL', code: 'E_TEST', message: 'boom' };
    case 'CLEAR_ERROR': return { type: 'CLEAR_ERROR' };
    case 'RETRY': return { type: 'RETRY' };
    case 'CLOSE': return { type: 'CLOSE' };
    case 'RETURN_DONE': return { type: 'RETURN_DONE' };
    default: throw new Error('no sample for ' + type);
  }
}

test('模块导出结构完整', () => {
  assert.equal(NAV.VERSION, 1);
  assert.deepEqual(NAV.PHASES, ['overview', 'diving', 'detail-loading', 'detail-ready', 'returning']);
  assert.deepEqual(NAV.EVENTS, ['SELECT', 'OPEN', 'SCENE_READY', 'HOLO_DONE', 'FAIL', 'CLEAR_ERROR', 'RETRY', 'CLOSE', 'RETURN_DONE']);
  assert.deepEqual(NAV.invariants(NAV.initial()), []);
});

test('全矩阵：5 态 × 9 事件不抛错、不改入参、结果恒满足不变量', () => {
  for (const phase of NAV.PHASES) {
    for (const type of NAV.EVENTS) {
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
  const s = NAV.initial();
  assert.equal(NAV.transition(s, null).accepted, false);
  assert.equal(NAV.transition(s, { type: 'NOPE' }).accepted, false);
  assert.equal(NAV.transition(s, { type: 'SELECT' }).reason, 'missing-id');
  assert.equal(NAV.transition(null, { type: 'CLOSE' }).accepted, false);
});

test('完整流程：overview → diving → detail-loading → detail-ready → returning → overview', () => {
  let s = NAV.initial();
  let r = pureTransition(s, { type: 'SELECT', id: 'pj' });
  assert.equal(r.state.phase, 'diving');
  assert.equal(r.state.epoch, 1);
  assert.equal(r.state.stationId, 'pj');
  assert.deepEqual(r.actions, [{ type: 'startDive', id: 'pj' }, { type: 'openDetailLater', id: 'pj' }]);

  r = pureTransition(r.state, { type: 'OPEN', id: 'pj', ready: false });
  assert.equal(r.state.phase, 'detail-loading');
  assert.equal(r.state.epoch, 1, 'OPEN 不应改变 epoch（进入详情时沿用本次导航代次）');
  assert.deepEqual(r.actions, [{ type: 'openDetail', id: 'pj', ready: false }]);

  r = pureTransition(r.state, { type: 'SCENE_READY', id: 'pj', epoch: 1 });
  assert.equal(r.state.phase, 'detail-ready');
  assert.deepEqual(r.actions, [{ type: 'sceneReady', id: 'pj' }]);

  r = pureTransition(r.state, { type: 'CLOSE' });
  assert.equal(r.state.phase, 'returning');
  assert.equal(r.state.epoch, 2);
  assert.equal(r.state.stationId, 'pj');
  assert.deepEqual(r.actions, [{ type: 'cancelTimers' }, { type: 'returnToMap', from: 'detail-ready' }]);

  r = pureTransition(r.state, { type: 'RETURN_DONE' });
  assert.equal(r.state.phase, 'overview');
  assert.equal(r.state.stationId, null);
  assert.equal(r.state.epoch, 2);
  assert.deepEqual(r.actions, [{ type: 'clearActive' }]);
});

test('缓存命中 / 场景已就绪：OPEN(ready=true) 直接进入 detail-ready', () => {
  let s = stateAt('diving');
  const r = pureTransition(s, { type: 'OPEN', id: 'pj', ready: true });
  assert.equal(r.state.phase, 'detail-ready');
  assert.deepEqual(r.actions, [{ type: 'openDetail', id: 'pj', ready: true }]);
  // HOLO_DONE 也可推进 detail-loading → detail-ready
  let s2 = stateAt('detail-loading');
  const r2 = pureTransition(s2, { type: 'HOLO_DONE', id: 'pj', epoch: s2.epoch });
  assert.equal(r2.state.phase, 'detail-ready');
  assert.deepEqual(r2.actions, [{ type: 'holoDone', id: 'pj' }]);
});

test('连点切站：epoch 递增，旧站的 OPEN / SCENE_READY 回执被丢弃', () => {
  let s = step(NAV.initial(), { type: 'SELECT', id: 'pj' });   // epoch 1
  let r = pureTransition(s, { type: 'SELECT', id: 'zx' });      // epoch 2，俯冲途中改点
  assert.equal(r.state.phase, 'diving');
  assert.equal(r.state.stationId, 'zx');
  assert.equal(r.state.epoch, 2);
  const lateOpen = pureTransition(r.state, { type: 'OPEN', id: 'pj', ready: false });
  assert.equal(lateOpen.accepted, false);
  assert.equal(lateOpen.reason, 'stale');
  const lateReady = pureTransition(r.state, { type: 'SCENE_READY', id: 'pj', epoch: 1 });
  assert.equal(lateReady.accepted, false);
});

test('Esc 取消俯冲：diving → returning(from=diving)，再进站可打断返回', () => {
  let s = stateAt('diving');
  let r = pureTransition(s, { type: 'CLOSE' });
  assert.equal(r.state.phase, 'returning');
  assert.equal(r.state.epoch, 2);
  assert.deepEqual(r.actions, [{ type: 'cancelTimers' }, { type: 'returnToMap', from: 'diving' }]);
  // 返回动画途中再点其他站：直接进入新的 diving，旧 RETURN_DONE 到达时被忽略
  r = pureTransition(r.state, { type: 'SELECT', id: 'wz' });
  assert.equal(r.state.phase, 'diving');
  assert.equal(r.state.epoch, 3);
  assert.equal(r.state.stationId, 'wz');
  const lateDone = pureTransition(r.state, { type: 'RETURN_DONE' });
  assert.equal(lateDone.accepted, false);
  assert.equal(lateDone.reason, 'phase');
});

test('重复 CLOSE 幂等：returning 上的第二次 CLOSE 与 overview 上的 CLOSE 均忽略', () => {
  assert.equal(NAV.transition(stateAt('returning'), { type: 'CLOSE' }).accepted, false);
  assert.equal(NAV.transition(stateAt('returning'), { type: 'CLOSE' }).reason, 'already-returning');
  assert.equal(NAV.transition(stateAt('overview'), { type: 'CLOSE' }).accepted, false);
  assert.equal(NAV.transition(stateAt('overview'), { type: 'RETURN_DONE' }).accepted, false);
});

test('详情内直选上下站（SELECT direct）：不重新俯冲，按就绪状态直接进入 detail-*', () => {
  let s = stateAt('detail-ready');
  let r = pureTransition(s, { type: 'SELECT', id: 'wz', ready: false });
  assert.equal(r.state.phase, 'detail-loading');
  assert.equal(r.state.stationId, 'wz');
  assert.equal(r.state.epoch, 2);
  assert.deepEqual(r.actions, [{ type: 'openDetail', id: 'wz', direct: true }]);
  // 命中缓存则直接 ready
  r = pureTransition(stateAt('detail-ready'), { type: 'SELECT', id: 'zx', cached: true });
  assert.equal(r.state.phase, 'detail-ready');
  assert.equal(r.state.epoch, 2);
});

test('返回总览后再进站：epoch 继续递增，旧详情回执不会影响新导航', () => {
  let s = stateAt('overview');
  let r = pureTransition(s, { type: 'SELECT', id: 'dk' });
  assert.equal(r.state.epoch, 1);
  r = pureTransition(r.state, { type: 'CLOSE' });
  assert.equal(r.state.phase, 'returning');
  assert.equal(r.state.epoch, 2);
  r = pureTransition(r.state, { type: 'RETURN_DONE' });
  assert.equal(r.state.epoch, 2);
  r = pureTransition(r.state, { type: 'SELECT', id: 'nb' });
  assert.equal(r.state.phase, 'diving');
  assert.equal(r.state.epoch, 3);
  // 上一轮（epoch 1 已关闭）的 SCENE_READY / HOLO_DONE 均被丢弃
  const late = pureTransition(r.state, { type: 'SCENE_READY', id: 'dk', epoch: 1 });
  assert.equal(late.accepted, false);
});

test('错误态：FAIL 记录错误，CLEAR_ERROR 清除；SCENE_READY / SELECT 也会清掉残留错误', () => {
  let s = stateAt('detail-loading');
  let r = pureTransition(s, { type: 'FAIL', code: 'VIEWER_BUILD_TIMEOUT', message: '三维模型超时' });
  assert.equal(r.state.error, 'VIEWER_BUILD_TIMEOUT');
  assert.equal(r.state.errorMessage, '三维模型超时');
  assert.equal(r.state.phase, 'detail-loading');
  assert.deepEqual(r.actions, [{ type: 'showError', code: 'VIEWER_BUILD_TIMEOUT', message: '三维模型超时' }]);
  // 重复 FAIL 相同内容为 noop
  assert.equal(pureTransition(r.state, { type: 'FAIL', code: 'VIEWER_BUILD_TIMEOUT', message: '三维模型超时' }).accepted, false);
  // 重试：epoch 递增、回到 loading、错误清空
  const rt = pureTransition(r.state, { type: 'RETRY' });
  assert.equal(rt.state.phase, 'detail-loading');
  assert.equal(rt.state.epoch, s.epoch + 1);
  assert.equal(rt.state.error, null);
  assert.deepEqual(rt.actions, [{ type: 'retryBuild', id: 'pj' }]);
  // CLEAR_ERROR
  const again = pureTransition(rt.state, { type: 'FAIL', code: 'E', message: 'x' });
  const cl = pureTransition(again.state, { type: 'CLEAR_ERROR' });
  assert.equal(cl.state.error, null);
  assert.equal(cl.accepted, true);
  assert.equal(pureTransition(cl.state, { type: 'CLEAR_ERROR' }).accepted, false);
  // SCENE_READY 清除错误
  const errState = pureTransition(stateAt('detail-loading'), { type: 'FAIL', code: 'E2', message: 'y' }).state;
  const ready = pureTransition(errState, { type: 'SCENE_READY', id: 'pj', epoch: errState.epoch });
  assert.equal(ready.state.phase, 'detail-ready');
  assert.equal(ready.state.error, null);
});

test('错误在总览态也可记录（启动期查看器失败），不改变 phase', () => {
  const s = stateAt('overview');
  const r = pureTransition(s, { type: 'FAIL', code: 'VIEWER_TIMEOUT', message: '加载超时' });
  assert.equal(r.state.phase, 'overview');
  assert.equal(r.state.error, 'VIEWER_TIMEOUT');
  const cl = pureTransition(r.state, { type: 'CLEAR_ERROR' });
  assert.equal(cl.state.error, null);
});

test('RETRY 仅在详情态有效；SCENE_READY 幂等（detail-ready 上重复回执被忽略）', () => {
  assert.equal(NAV.transition(stateAt('overview'), { type: 'RETRY' }).accepted, false);
  assert.equal(NAV.transition(stateAt('diving'), { type: 'RETRY' }).accepted, false);
  assert.equal(NAV.transition(stateAt('detail-ready'), { type: 'SCENE_READY', id: 'pj', epoch: 1 }).accepted, false);
  assert.equal(NAV.transition(stateAt('detail-ready'), { type: 'HOLO_DONE', id: 'pj', epoch: 1 }).accepted, false);
});

test('OPEN 错站 / 过期被忽略；detail-ready 上重复 OPEN 被忽略', () => {
  const s = stateAt('diving');
  assert.equal(NAV.transition(s, { type: 'OPEN', id: 'other', ready: true }).accepted, false);
  assert.equal(NAV.transition(s, { type: 'OPEN', id: 'other', ready: true }).reason, 'stale');
  assert.equal(NAV.transition(stateAt('detail-ready'), { type: 'OPEN', id: 'pj', ready: true }).accepted, false);
});

test('create() 外壳：快照隔离、dispatch 返回结果、reset 复位、实例互不影响', () => {
  const m = NAV.create();
  assert.equal(m.getState().phase, 'overview');
  const r1 = m.dispatch({ type: 'SELECT', id: 'dk' });
  assert.equal(r1.accepted, true);
  assert.equal(m.getState().epoch, 1);
  const snap = m.getState();
  snap.phase = 'returning';
  snap.epoch = 99;
  assert.equal(m.getState().phase, 'diving');
  assert.equal(m.getState().epoch, 1);
  const m2 = NAV.create();
  assert.equal(m2.getState().epoch, 0);
  m.reset();
  assert.equal(m.getState().phase, 'overview');
  assert.equal(m.getState().epoch, 0);
});

test('不变量自检能抓出典型违规状态', () => {
  assert.ok(NAV.invariants(Object.assign(NAV.initial(), { stationId: 'pj' })).length > 0);
  assert.ok(NAV.invariants(Object.assign(stateAt('diving'), { stationId: null })).length > 0);
  assert.ok(NAV.invariants(Object.assign(stateAt('returning'), { stationId: '' })).length > 0);
  assert.ok(NAV.invariants(Object.assign(stateAt('detail-ready'), { error: 123 })).length > 0);
});

test('模型测试：固定种子随机事件序列（含返回打断/过期回执/直选）恒满足不变量', () => {
  let seed = 0xabcdef01;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const ids = ['dk', 'nb', 'pj', 'zx', 'wz', 'wzp'];
  for (let run = 0; run < 200; run++) {
    const m = NAV.create();
    for (let i = 0; i < 60; i++) {
      const st = m.getState();
      const id = pick(ids);
      let ev;
      switch (Math.floor(rnd() * 9)) {
        case 0: ev = { type: 'SELECT', id, direct: rnd() < 0.15, ready: rnd() < 0.4, cached: rnd() < 0.3 }; break;
        case 1: ev = { type: 'OPEN', id: rnd() < 0.8 ? (st.stationId || id) : id, ready: rnd() < 0.4 }; break;
        case 2: ev = { type: 'SCENE_READY', id: rnd() < 0.8 ? (st.stationId || id) : id, epoch: rnd() < 0.8 ? st.epoch : Math.max(0, st.epoch - 1) }; break;
        case 3: ev = { type: 'HOLO_DONE', id: rnd() < 0.8 ? (st.stationId || id) : id, epoch: rnd() < 0.8 ? st.epoch : Math.max(0, st.epoch - 1) }; break;
        case 4: ev = { type: 'FAIL', code: pick(['E1', 'E2', 'VIEWER_TIMEOUT']), message: 'm' }; break;
        case 5: ev = { type: 'CLEAR_ERROR' }; break;
        case 6: ev = { type: 'RETRY' }; break;
        case 7: ev = { type: 'CLOSE' }; break;
        default: ev = { type: 'RETURN_DONE' };
      }
      const res = m.dispatch(ev);
      assert.ok(res && Array.isArray(res.actions), 'dispatch 必须返回结果');
      assert.deepEqual(NAV.invariants(res.state), [], 'run ' + run + ' step ' + i + ' ' + JSON.stringify(ev));
    }
  }
});

test('S-5 环形事件日志：记录宿主导航事件序列与动作，上限 100 且返回副本', () => {
  const m = NAV.create();
  m.dispatch({ type: 'SELECT', id: 'pj', ready: true });
  m.dispatch({ type: 'OPEN', id: 'pj', ready: true });
  m.dispatch({ type: 'SCENE_READY', id: 'pj', epoch: 1 });
  const log = m.getLog();
  assert.equal(log.length, 3);
  assert.deepEqual(log.map(x => x.event), ['SELECT', 'OPEN', 'SCENE_READY']);
  assert.ok(log.every(x => typeof x.epoch === 'number' && typeof x.t === 'number' && Array.isArray(x.actions)));
  log.push({ event: 'TAMPER' });
  assert.equal(m.getLog().length, 3);
  for (let i = 0; i < 130; i++) m.dispatch({ type: 'CLEAR_ERROR' });
  assert.equal(m.getLog().length, 100);
  m.reset();
  assert.equal(m.getLog().length, 0);
});
