/* ============================================================
   js/state/viewer-host.js — 三维查看器宿主协议纯函数（P2 viewer-host 拆分）

   约定：
     - 错误码标题映射、宿主 URL、浮层占位尺寸、加载失败过滤、同源消息来源校验，
       全部为纯函数，不触碰 DOM / webview；由 js/app.js 注入实际窗口与元素值。
     - 导出挂 window.DT_STATE.ViewerHost；index.html 在启动控制器前静态引入。
   ============================================================ */
(function (root) {
  'use strict';

  var NS = root.DT_STATE = root.DT_STATE || {};
  var ERR_TITLE = {
    VIEWER_TIMEOUT: '三维引擎启动超时',
    VIEWER_LOAD_FAIL: '三维视图加载失败',
    VIEWER_BUILD_TIMEOUT: '站场模型构建超时',
    WEBGL_INIT_FAIL: '三维渲染初始化失败',
    WEBGL_CONTEXT_LOST: '三维渲染上下文丢失',
    VIEWER_ERROR: '三维查看器异常'
  };

  function errorTitle(code) {
    return ERR_TITLE[code] || '三维模型加载失败';
  }

  function viewerSrc(editor) {
    return String(editor || '') + '&viewer=1';
  }

  /* 右侧/底部被详情浮层占用的像素：detailOpen 且右栏有宽度才让出，底部固定 48 让开返回按钮 */
  function insets(o) {
    o = o || {};
    var right = 0, bottom = 0;
    if (o.detailOpen && o.panelLeft != null && o.innerWidth != null) {
      var w = o.innerWidth - o.panelLeft + 10;
      if (w > 0) right = Math.round(w);
      bottom = 48;
    }
    return { right: right, bottom: bottom };
  }

  /* did-fail-load 仅关心主框架失败：忽略子资源与 -3 ABORTED */
  function isMainFrameLoadFailure(e) {
    if (!e) return true;
    if (e.isMainFrame === false) return false;
    if (e.errorCode === -3) return false;
    return true;
  }

  function isViewerEvent(e, expectedSource) {
    return !!e && !!expectedSource && e.source === expectedSource;
  }

  NS.ViewerHost = {
    VERSION: 1,
    ERR_TITLE: ERR_TITLE,
    errorTitle: errorTitle,
    viewerSrc: viewerSrc,
    insets: insets,
    isMainFrameLoadFailure: isMainFrameLoadFailure,
    isViewerEvent: isViewerEvent
  };
})(typeof window !== 'undefined' ? window : globalThis);
