/* ============================================================
   viewer/state/viewer-diag.js — 查看器诊断/只读门面纯模块（P2 调试面拆分）

   职责：
     - 错误环形缓冲（window.__pfErrors 兼容为普通数组）
     - 安装全局 error / unhandledrejection 采集
     - 构造只读 PF 门面（属性 getter 转发，屏蔽编辑器写入接口）
     - 聚合 __pfDiag 诊断钩子，供宿主与验收探针读取

   约定：纯函数/轻量适配，不依赖 THREE/DOM；挂在 window.DT_VIEWER.ViewerDiag，
   必须在 viewer/pf-app.js 之前加载。
   ============================================================ */
(function (root) {
  'use strict';

  function pushError(list, entry, max) {
    var arr = list || [];
    max = max || 50;
    arr.push(entry);
    while (arr.length > max) arr.shift();
    return arr;
  }

  function listErrors(list) {
    return (list || []).slice();
  }

  function formatErrorEvent(ev) {
    return {
      t: Math.round(performance.now()),
      code: 'ERROR',
      message: String((ev && ev.message) || (ev && ev.error) || 'error').slice(0, 300),
      src: String((ev && ev.filename) || '').slice(0, 160),
      line: (ev && ev.lineno) || 0
    };
  }

  function formatRejectionEvent(ev) {
    var r = ev && ev.reason;
    return {
      t: Math.round(performance.now()),
      code: 'PROMISE',
      message: String((r && r.message) || r || 'rejection').slice(0, 300)
    };
  }

  function installErrorCapture(win, max) {
    var arr = win.__pfErrors = win.__pfErrors || [];
    max = max || 50;
    try {
      win.addEventListener('error', function (ev) {
        try { pushError(arr, formatErrorEvent(ev), max); } catch (e) {}
      });
      win.addEventListener('unhandledrejection', function (ev) {
        try { pushError(arr, formatRejectionEvent(ev), max); } catch (e) {}
      });
    } catch (e) {}
    return arr;
  }

  function readFacade(pf, names) {
    var pub = {};
    (names || []).forEach(function (k) {
      Object.defineProperty(pub, k, { enumerable: true, get: function () { return pf[k]; } });
    });
    return pub;
  }

  function createDiag(pf, win) {
    return {
      errors: function () { return listErrors(win.__pfErrors); },
      cacheStats: function () { return (typeof pf.cacheStats === 'function') ? pf.cacheStats() : null; },
      quality: function () { return (typeof win.__pfQualityInfo === 'function') ? win.__pfQualityInfo() : null; },
      view: function () { return (typeof pf.getViewState === 'function') ? pf.getViewState() : null; },
      machine: function () { return (typeof pf.getMachineState === 'function') ? pf.getMachineState() : null; },
      machineLog: function () { return (typeof pf.getMachineLog === 'function') ? pf.getMachineLog() : []; },
      station: function () { return win.__pfCurrentStation || null; }
    };
  }

  var api = {
    VERSION: 1,
    pushError: pushError,
    listErrors: listErrors,
    formatErrorEvent: formatErrorEvent,
    formatRejectionEvent: formatRejectionEvent,
    installErrorCapture: installErrorCapture,
    readFacade: readFacade,
    createDiag: createDiag
  };
  if (root) {
    root.DT_VIEWER = root.DT_VIEWER || {};
    root.DT_VIEWER.ViewerDiag = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
