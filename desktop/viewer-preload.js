/* 三维查看器 webview 的 preload 桥：
 * 宿主 -> guest：ipcRenderer 收到 pf-viewer-command 后，派发为 guest 页的 window message
 *                （查看器现有 window.addEventListener('message') 逻辑无需改动）
 * guest -> 宿主：暴露 __viewerBridge.post，查看器用它回传 pf-viewer-* 事件
 */
'use strict';
const { ipcRenderer, contextBridge } = require('electron');

ipcRenderer.on('pf-viewer-command', (_e, data) => {
  try { window.postMessage(data, '*'); } catch (err) {}
});

contextBridge.exposeInMainWorld('__viewerBridge', {
  post: (data) => ipcRenderer.sendToHost('pf-viewer-event', data)
});
