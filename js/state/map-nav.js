/* ============================================================
   js/state/map-nav.js — 宿主「地图总览 ↔ 站场详情」导航状态机（P0.1，零依赖纯 JS）

   背景：宿主侧进站/返回由 detailSeq + enterTimer + sceneTimer + detailOpen + diving class 等多个
   布尔量与定时器各自决策，快速连点、加载中打断、俯冲途中取消等组合路径容易残留。
   本模块把宿主导航收敛为五态判别联合：

     overview ──SELECT──> diving ──OPEN──> detail-loading ──SCENE_READY/HOLO_DONE──> detail-ready
        ▲                    │                   │                                        │
        │                    └── CLOSE(取消俯冲) ──┴──────────── CLOSE ────> returning ──┘
        └───────────────────────────── RETURN_DONE ─────────────────────────────┘

   约定：
     - 纯函数 transition(state, event) → { state, actions, changed, accepted, reason }；
       不修改入参、不触碰 DOM / 定时器；可直接 node --test。
     - epoch 每次 SELECT / CLOSE / RETRY 递增，宿主据此作为 detailSeq，丢弃过期定时器与回执。
     - 副作用由 actions 声明式给出（startDive / openDetailLater / openDetail / sceneReady /
       holoDone / cancelTimers / returnToMap / clearActive / showError / retryBuild），运行时由 app.js 落成。
     - 导出挂在 window.DT_STATE.MapNav；加载顺序见 index.html 启动控制器（在 js/app.js 之前）。
   ============================================================ */
(function (root) {
  'use strict';

  var PHASES = ['overview', 'diving', 'detail-loading', 'detail-ready', 'returning'];
  var EVENTS = ['SELECT', 'OPEN', 'SCENE_READY', 'HOLO_DONE', 'FAIL', 'CLEAR_ERROR', 'RETRY', 'CLOSE', 'RETURN_DONE'];

  function initial() {
    return { phase: 'overview', stationId: null, epoch: 0, error: null, errorMessage: '' };
  }

  function clone(s) {
    return { phase: s.phase, stationId: s.stationId, epoch: s.epoch, error: s.error, errorMessage: s.errorMessage };
  }

  function sameState(a, b) {
    return a.phase === b.phase && a.stationId === b.stationId && a.epoch === b.epoch &&
      a.error === b.error && a.errorMessage === b.errorMessage;
  }

  function ignore(state, reason) {
    return { state: state, actions: [], changed: false, accepted: false, reason: reason || 'ignored' };
  }

  function accept(prev, next, actions) {
    return { state: next, actions: actions || [], changed: !sameState(prev, next), accepted: true, reason: '' };
  }

  function isDetail(p) { return p === 'detail-loading' || p === 'detail-ready'; }

  function doSelect(s, ev) {
    if (!ev.id) return ignore(s, 'missing-id');
    var id = String(ev.id);
    var n = clone(s);
    n.epoch = s.epoch + 1;
    n.stationId = id;
    n.error = null;
    n.errorMessage = '';
    // 详情已打开（上下站切换 / 导航树直选）或显式 direct：直接换详情内容，不再走地图俯冲
    if (isDetail(s.phase) || ev.direct === true) {
      var ready = !!(ev.ready || ev.cached);
      n.phase = ready ? 'detail-ready' : 'detail-loading';
      return accept(s, n, [{ type: 'openDetail', id: id, direct: true }]);
    }
    // 总览 / 返回途中 / 俯冲途中：一律重新俯冲（epoch 递增使旧 enterTimer 失效）
    n.phase = 'diving';
    return accept(s, n, [{ type: 'startDive', id: id }, { type: 'openDetailLater', id: id }]);
  }

  function doOpen(s, ev) {
    if (s.phase !== 'diving' && s.phase !== 'detail-loading') return ignore(s, 'phase');
    if (ev.id != null && (s.stationId == null || String(ev.id) !== s.stationId)) return ignore(s, 'stale');
    var n = clone(s);
    n.error = null;
    n.errorMessage = '';
    var ready = !!ev.ready;
    if (s.phase === 'detail-loading' && !ready) return accept(s, n, []);
    n.phase = ready ? 'detail-ready' : 'detail-loading';
    return accept(s, n, [{ type: 'openDetail', id: s.stationId, ready: ready }]);
  }

  function doSceneReady(s, ev, actionType) {
    if (s.phase !== 'detail-loading') return ignore(s, 'phase');
    if (ev.id != null && (s.stationId == null || String(ev.id) !== s.stationId)) return ignore(s, 'stale');
    if (ev.epoch != null && ev.epoch !== s.epoch) return ignore(s, 'stale');
    var n = clone(s);
    n.phase = 'detail-ready';
    n.error = null;
    n.errorMessage = '';
    return accept(s, n, [{ type: actionType, id: s.stationId }]);
  }

  function doFail(s, ev) {
    var code = String(ev.code || 'VIEWER_ERROR');
    var msg = ev.message != null ? String(ev.message) : '';
    if (s.error === code && s.errorMessage === msg) return ignore(s, 'noop');
    var n = clone(s);
    n.error = code;
    n.errorMessage = msg;
    return accept(s, n, [{ type: 'showError', code: code, message: msg }]);
  }

  function doClearError(s) {
    if (s.error == null && !s.errorMessage) return ignore(s, 'noop');
    var n = clone(s);
    n.error = null;
    n.errorMessage = '';
    return accept(s, n, [{ type: 'clearError' }]);
  }

  function doRetry(s, ev) {
    if (!isDetail(s.phase) || !s.stationId) return ignore(s, 'phase');
    var n = clone(s);
    n.epoch = s.epoch + 1;
    n.phase = 'detail-loading';
    n.error = null;
    n.errorMessage = '';
    return accept(s, n, [{ type: 'retryBuild', id: s.stationId }]);
  }

  function doClose(s) {
    if (s.phase === 'overview') return ignore(s, 'phase');
    if (s.phase === 'returning') return ignore(s, 'already-returning');
    var n = clone(s);
    n.epoch = s.epoch + 1;
    n.phase = 'returning';
    n.error = null;
    n.errorMessage = '';
    return accept(s, n, [{ type: 'cancelTimers' }, { type: 'returnToMap', from: s.phase }]);
  }

  function doReturnDone(s) {
    if (s.phase !== 'returning') return ignore(s, 'phase');
    var n = clone(s);
    n.phase = 'overview';
    n.stationId = null;
    n.error = null;
    n.errorMessage = '';
    return accept(s, n, [{ type: 'clearActive' }]);
  }

  function transition(state, event) {
    if (!state || typeof state !== 'object') return ignore(state, 'bad-state');
    if (!event || typeof event.type !== 'string') return ignore(state, 'bad-event');
    switch (event.type) {
      case 'SELECT': return doSelect(state, event);
      case 'OPEN': return doOpen(state, event);
      case 'SCENE_READY': return doSceneReady(state, event, 'sceneReady');
      case 'HOLO_DONE': return doSceneReady(state, event, 'holoDone');
      case 'FAIL': return doFail(state, event);
      case 'CLEAR_ERROR': return doClearError(state);
      case 'RETRY': return doRetry(state, event);
      case 'CLOSE': return doClose(state);
      case 'RETURN_DONE': return doReturnDone(state);
      default: return ignore(state, 'unknown-event');
    }
  }

  function invariants(s) {
    var out = [];
    if (!s || typeof s !== 'object') return ['state 不是对象'];
    if (PHASES.indexOf(s.phase) < 0) out.push('未知 phase: ' + s.phase);
    if (!(typeof s.epoch === 'number' && s.epoch >= 0 && Math.floor(s.epoch) === s.epoch)) out.push('epoch 非法: ' + s.epoch);
    if (s.phase === 'overview' && s.stationId != null) out.push('overview 态不应有 stationId');
    if (s.phase === 'diving' && (s.stationId == null || s.stationId === '')) out.push('diving 态必须有 stationId');
    if (isDetail(s.phase) && (s.stationId == null || s.stationId === '')) out.push(s.phase + ' 态必须有 stationId');
    if (s.phase === 'returning' && (s.stationId == null || s.stationId === '')) out.push('returning 态必须保留 stationId');
    if (s.error != null && typeof s.error !== 'string') out.push('error 必须是字符串或 null');
    return out;
  }

  /* S-5：环形事件日志（最近 100 条），记录 event/迁移前后 phase/epoch/actions，供探针与诊断包回放断点 */
  var LOG_MAX = 100;
  function create() {
    var state = initial();
    var log = [];
    function push(ev, res) {
      log.push({
        t: (typeof performance !== 'undefined' && performance.now) ? Math.round(performance.now()) : Date.now(),
        event: ev && ev.type ? ev.type : String(ev),
        from: state.phase,
        to: res.state.phase,
        epoch: res.state.epoch,
        accepted: !!res.accepted,
        reason: res.reason || '',
        actions: (res.actions || []).map(function (a) { return a.type; })
      });
      if (log.length > LOG_MAX) log.shift();
    }
    return {
      getState: function () { return clone(state); },
      state: function () { return clone(state); },
      getLog: function () { return log.slice(); },
      dispatch: function (event) {
        var res = transition(state, event);
        push(event, res);
        state = res.state;
        return res;
      },
      reset: function () { state = initial(); log.length = 0; return clone(state); }
    };
  }

  root.DT_STATE = root.DT_STATE || {};
  root.DT_STATE.MapNav = {
    VERSION: 1,
    PHASES: PHASES.slice(),
    EVENTS: EVENTS.slice(),
    initial: initial,
    transition: transition,
    invariants: invariants,
    create: create
  };
})(typeof window !== 'undefined' ? window : globalThis);
