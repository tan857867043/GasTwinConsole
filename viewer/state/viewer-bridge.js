/* ============================================================
   viewer/state/viewer-bridge.js — 查看器宿主桥接纯函数（P2 bridge 拆分）

   约定：
     - 宿主指令来源校验、pf-* 指令解析、主题白名单、insets 数值净化、回传通道选择
       均为纯函数，不依赖 THREE/DOM；由 viewer/pf-app.js 注入 window/location 调用。
     - 导出挂 window.DT_VIEWER.ViewerBridge，必须在 viewer/pf-app.js 之前加载。
   ============================================================ */
(function (root) {
  'use strict';

  var THEMES = ['light', 'dark', 'real', 'deepday'];

  function themeMode(mode) {
    return THEMES.indexOf(mode) >= 0 ? mode : 'light';
  }

  function isHostMessage(e, win) {
    if (!e) return false;
    if (e.source && e.source !== win.parent && e.source !== win) return false;
    return true;
  }

  function parseCommand(data) {
    if (!data || typeof data.type !== 'string' || data.type.indexOf('pf-') !== 0) return null;
    return data;
  }

  function insetVars(d) {
    return {
      right: Math.max(0, +(d && d.right) || 0),
      bottom: Math.max(0, +(d && d.bottom) || 0)
    };
  }

  function sendReply(win, d, loc) {
    if (win && win.__viewerBridge && typeof win.__viewerBridge.post === 'function') {
      try { win.__viewerBridge.post(d); return 'bridge'; } catch (err) {}
    }
    try {
      var proto = (loc && loc.protocol) || '';
      var target = proto === 'file:' ? '*' : ((loc && loc.origin) || '*');
      win.parent.postMessage(d, target);
      return 'postMessage';
    } catch (err) {
      return 'none';
    }
  }

  var api = {
    VERSION: 1,
    THEMES: THEMES,
    themeMode: themeMode,
    isHostMessage: isHostMessage,
    parseCommand: parseCommand,
    insetVars: insetVars,
    sendReply: sendReply
  };
  if (root) {
    root.DT_VIEWER = root.DT_VIEWER || {};
    root.DT_VIEWER.ViewerBridge = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
