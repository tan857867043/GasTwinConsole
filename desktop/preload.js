/* 预加载脚本：只向页面暴露最小能力集（窗口控制 + 设备链路 + 应用信息），不暴露 Node / ipcRenderer 原对象 */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const eventSubs = [];
ipcRenderer.on('device:event', (_e, evt) => {
  for (const fn of eventSubs) {
    try { fn(evt); } catch (err) { /* 忽略页面回调异常 */ }
  }
});

contextBridge.exposeInMainWorld('dt', {
  isDesktop: true,
  platform: process.platform,
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
    onMaximizeChange: (cb) => {
      const fn = (_e, max) => { try { cb(!!max); } catch (err) {} };
      ipcRenderer.on('win:maximized', fn);
      return () => ipcRenderer.removeListener('win:maximized', fn);
    }
  },
  device: {
    connect: (cfg) => ipcRenderer.invoke('device:connect', cfg),
    disconnect: () => ipcRenderer.invoke('device:disconnect'),
    send: (payload) => ipcRenderer.invoke('device:send', payload),
    getState: () => ipcRenderer.invoke('device:getState'),
    onEvent: (cb) => {
      if (typeof cb === 'function') eventSubs.push(cb);
      return () => { const i = eventSubs.indexOf(cb); if (i >= 0) eventSubs.splice(i, 1); };
    }
  },
  app: {
    version: () => ipcRenderer.invoke('app:version'),
    info: () => ipcRenderer.invoke('app:info'),
    reportError: (payload) => ipcRenderer.send('app:report-error', payload),
    // 诊断包导出：只传数据，文件名 / 目录由主进程生成，返回 {ok, path|error}
    exportDiag: (payload) => ipcRenderer.invoke('app:export-diag', payload),
    onRecovered: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const fn = (_e, payload) => { try { cb(payload); } catch (err) {} };
      ipcRenderer.on('app:recovered', fn);
      return () => ipcRenderer.removeListener('app:recovered', fn);
    }
  }
});
