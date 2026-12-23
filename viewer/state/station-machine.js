/* ============================================================
   viewer/state/station-machine.js — 查看器切站状态机（P0.1，零依赖纯 JS）

   背景：切站/返回曾经由散落布尔量（userMoved / __pfPendingStation / __pfPreviewShownFor /
   stationSeq 等）与 6+ 条并行分支驱动，后台预构建与用户交互写同一组状态，导致竞态与残留。
   本模块把「站场生命周期」收敛为单一所有者的判别联合状态机：

     idle ──SWITCH──> loading ──BUILD_DONE──> holo ──HOLO_DONE──> ready
      ▲                  │                      │                  │
      └────── CLOSE ─────┴──────────────────────┴── SWITCH(打断) ──┘
     loading/holo ──FAIL──> error ──RETRY/SWITCH──> loading

   约定：
     - 纯函数 transition(state, event) → { state, actions, changed, accepted, reason }；
       transition 不修改入参、不触碰 DOM / three / 定时器，可直接 node --test。
     - 副作用只在迁移时由 actions 声明式给出，由宿主（viewer/pf-app.js 的 smSend）落成真实调用：
         cancelCamAnim / stopHolo / clearPreview / resetView / fadePreview / enterHolo /
         advanceFinal / markUserMoved / enterLoading
     - 五条不变量见 invariants()：epoch 唯一；epoch 变动即令过期回调失效；holoKind 只在 holo 态存在；
       previewShown 只在 loading 态有效；userMoved 与 autoAdvance 互斥。
     - 异步回调（预构建完成、全息结束、点云就绪）携带 epoch 与 id 进入，两者任一不符即判 stale 丢弃。
     - 导出挂在 window.PF_STATE.StationMachine；加载顺序见 管道程序化建模工具.html（在 pf-app.js 之前）。
   ============================================================ */
(function (root) {
  'use strict';

  var PHASES = ['idle', 'loading', 'holo', 'ready', 'error'];
  var EVENTS = ['SWITCH', 'PREVIEW_SHOWN', 'BUILD_DONE', 'HOLO_DONE', 'USER_CAMERA', 'CLOSE', 'FAIL', 'RETRY'];
  var HOLO_KINDS = ['short', 'full'];

  function initial(opts) {
    opts = opts || {};
    return {
      phase: 'idle',
      stationId: opts.stationId != null ? String(opts.stationId) : null,
      previousId: null,
      epoch: 0,
      cached: false,
      warm: false,
      previewShown: false,
      holoKind: null,
      userMoved: false,
      autoAdvance: true,
      error: null
    };
  }

  function clone(s) {
    return {
      phase: s.phase,
      stationId: s.stationId,
      previousId: s.previousId,
      epoch: s.epoch,
      cached: s.cached,
      warm: s.warm,
      previewShown: s.previewShown,
      holoKind: s.holoKind,
      userMoved: s.userMoved,
      autoAdvance: s.autoAdvance,
      error: s.error
    };
  }

  function sameState(a, b) {
    return a.phase === b.phase && a.stationId === b.stationId && a.previousId === b.previousId &&
      a.epoch === b.epoch && a.cached === b.cached && a.warm === b.warm &&
      a.previewShown === b.previewShown && a.holoKind === b.holoKind &&
      a.userMoved === b.userMoved && a.autoAdvance === b.autoAdvance && a.error === b.error;
  }

  // 未迁移/无效事件：状态原样返回（changed=false），供宿主判定是否需要丢弃迟到回调
  function ignore(state, reason) {
    return { state: state, actions: [], changed: false, accepted: false, reason: reason || 'ignored' };
  }

  function accept(prev, next, actions) {
    return { state: next, actions: actions || [], changed: !sameState(prev, next), accepted: true, reason: '' };
  }

  // 异步事件的新鲜度校验：带 epoch 时必须等于当前 epoch；带 id 时必须等于当前站场
  function isStale(s, ev) {
    if (ev.epoch != null && ev.epoch !== s.epoch) return true;
    if (ev.id != null && (s.stationId == null || String(ev.id) !== s.stationId)) return true;
    return false;
  }

  function enterLoadingActions(cached, warm) {
    return [{ type: 'cancelCamAnim' }, { type: 'stopHolo' }, { type: 'clearPreview' }, { type: 'resetView' },
      { type: 'enterLoading', cached: !!cached, warm: !!warm }];
  }

  function doSwitch(s, ev) {
    if (!ev.id) return ignore(s, 'missing-id');
    var id = String(ev.id);
    var same = s.stationId === id;
    var cached = !!ev.cached;
    var warm = !!(cached && ev.warm);
    // 宿主确认点云预览当前正显示的就是目标站：保留点云与用户等待期的手动镜头，不重置视图
    var keepPreview = !!ev.previewActive;
    var n = clone(s);
    n.epoch = s.epoch + 1;
    n.previousId = same ? s.previousId : s.stationId;
    n.stationId = id;
    n.cached = cached;
    n.warm = warm;
    n.previewShown = keepPreview;
    n.holoKind = null;
    n.error = null;
    if (keepPreview) {
      // 目标站点云已在显示：保留用户等待期手动调整的镜头（userMoved/autoAdvance 不动）
      n.phase = 'loading';
      return accept(s, n, [
        { type: 'cancelCamAnim' }, { type: 'stopHolo' },
        { type: 'enterLoading', cached: cached, warm: warm }
      ]);
    }
    n.userMoved = false;
    n.autoAdvance = true;
    n.phase = 'loading';
    return accept(s, n, enterLoadingActions(cached, warm));
  }

  function doBuildDone(s, ev) {
    if (s.phase !== 'loading') return ignore(s, 'phase');
    if (isStale(s, ev)) return ignore(s, 'stale');
    var n = clone(s);
    n.phase = 'holo';
    n.warm = true;
    n.holoKind = s.cached ? 'short' : 'full';
    n.previewShown = false;   // 点云已交由 fadePreview 原地淡出，预览阶段结束
    return accept(s, n, [
      { type: 'fadePreview', fast: s.cached },
      { type: 'enterHolo', kind: n.holoKind }
    ]);
  }

  function doHoloDone(s, ev) {
    if (s.phase !== 'holo') return ignore(s, 'phase');
    if (isStale(s, ev)) return ignore(s, 'stale');
    var n = clone(s);
    n.phase = 'ready';
    n.holoKind = null;
    return accept(s, n, [{ type: 'advanceFinal' }]);
  }

  function doPreviewShown(s, ev) {
    if (s.phase !== 'loading') return ignore(s, 'phase');
    if (isStale(s, ev)) return ignore(s, 'stale');
    if (s.previewShown) return ignore(s, 'noop');
    var n = clone(s);
    n.previewShown = true;
    return accept(s, n, []);
  }

  function doUserCamera(s) {
    if (s.userMoved && !s.autoAdvance) return ignore(s, 'noop');
    var n = clone(s);
    n.userMoved = true;
    n.autoAdvance = false;
    return accept(s, n, [{ type: 'markUserMoved' }]);
  }

  function doClose(s) {
    if (s.phase === 'idle') return ignore(s, 'phase');
    var n = clone(s);
    n.epoch = s.epoch + 1;
    n.phase = 'idle';
    n.cached = false;
    n.warm = false;
    n.previewShown = false;
    n.holoKind = null;
    n.error = null;
    n.userMoved = false;
    n.autoAdvance = true;
    return accept(s, n, [{ type: 'cancelCamAnim' }, { type: 'stopHolo' }, { type: 'clearPreview' }]);
  }

  function doFail(s, ev) {
    if (s.phase !== 'loading' && s.phase !== 'holo') return ignore(s, 'phase');
    if (isStale(s, ev)) return ignore(s, 'stale');
    var n = clone(s);
    n.phase = 'error';
    n.holoKind = null;
    n.previewShown = false;
    n.error = String(ev.error || ev.code || 'unknown');
    return accept(s, n, [{ type: 'cancelCamAnim' }, { type: 'stopHolo' }, { type: 'clearPreview' }]);
  }

  function doRetry(s, ev) {
    if (s.phase !== 'error' || !s.stationId) return ignore(s, 'phase');
    // 重试等价于对同一站场重新 SWITCH（冷路径：重新走加载与完整全息）
    return doSwitch(s, { type: 'SWITCH', id: s.stationId, cached: false });
  }

  /* 核心迁移函数：纯函数，不修改入参 state */
  function transition(state, event) {
    if (!state || typeof state !== 'object') return ignore(state, 'bad-state');
    if (!event || typeof event.type !== 'string') return ignore(state, 'bad-event');
    switch (event.type) {
      case 'SWITCH': return doSwitch(state, event);
      case 'PREVIEW_SHOWN': return doPreviewShown(state, event);
      case 'BUILD_DONE': return doBuildDone(state, event);
      case 'HOLO_DONE': return doHoloDone(state, event);
      case 'USER_CAMERA': return doUserCamera(state);
      case 'CLOSE': return doClose(state);
      case 'FAIL': return doFail(state, event);
      case 'RETRY': return doRetry(state, event);
      default: return ignore(state, 'unknown-event');
    }
  }

  /* 不变量断言：返回违规描述数组（空数组 = 合法）。单测与探针复用。 */
  function invariants(s) {
    var out = [];
    if (!s || typeof s !== 'object') return ['state 不是对象'];
    if (PHASES.indexOf(s.phase) < 0) out.push('未知 phase: ' + s.phase);
    if (!(typeof s.epoch === 'number' && s.epoch >= 0 && Math.floor(s.epoch) === s.epoch)) out.push('epoch 非法: ' + s.epoch);
    if (s.phase === 'loading' || s.phase === 'holo' || s.phase === 'ready' || s.phase === 'error') {
      if (s.stationId == null || s.stationId === '') out.push(s.phase + ' 态必须有 stationId');
    }
    if (s.phase === 'holo') {
      if (s.holoKind !== 'short' && s.holoKind !== 'full') out.push('holo 态必须有合法 holoKind');
      if (!s.warm) out.push('holo 态必须已预热（warm=true）');
    } else if (s.holoKind != null) {
      out.push('非 holo 态不应有 holoKind: ' + s.holoKind);
    }
    if (s.previewShown && s.phase !== 'loading') out.push('previewShown 只允许出现在 loading 态');
    if (s.phase === 'idle' && (s.cached || s.warm || s.previewShown || s.error != null)) out.push('idle 态不应带缓存/预览/错误残留');
    if (s.phase === 'ready' && !s.warm) out.push('ready 态必须已预热（warm=true）');
    if (s.phase === 'error' && (s.error == null || s.error === '')) out.push('error 态必须有 error 描述');
    if (s.userMoved && s.autoAdvance) out.push('userMoved=true 与 autoAdvance=true 互斥');
    if (s.holoKind != null && HOLO_KINDS.indexOf(s.holoKind) < 0) out.push('未知 holoKind');
    return out;
  }

  /* 有状态外壳：持有当前状态，dispatch 返回迁移结果（含 actions）
     S-5：环形事件日志（最近 100 条），记录 event/迁移前后 phase/epoch/actions，供探针与诊断包回放断点 */
  var LOG_MAX = 100;
  function create(opts) {
    var state = initial(opts);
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
      reset: function () { state = initial(opts); log.length = 0; return clone(state); }
    };
  }

  root.PF_STATE = root.PF_STATE || {};
  root.PF_STATE.StationMachine = {
    VERSION: 1,
    PHASES: PHASES.slice(),
    EVENTS: EVENTS.slice(),
    HOLO_KINDS: HOLO_KINDS.slice(),
    initial: initial,
    transition: transition,
    invariants: invariants,
    create: create
  };
})(typeof window !== 'undefined' ? window : globalThis);
