/* js/state/viewer-host.js 查看器宿主协议纯函数单元测试（node:test，零依赖） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js/state/viewer-host.js'), 'utf8'), { filename: 'viewer-host.js' });
const VH = globalThis.DT_STATE.ViewerHost;

test('errorTitle：已知错误码映射中文标题，未知回退通用标题', () => {
  assert.equal(VH.errorTitle('VIEWER_TIMEOUT'), '三维引擎启动超时');
  assert.equal(VH.errorTitle('WEBGL_CONTEXT_LOST'), '三维渲染上下文丢失');
  assert.equal(VH.errorTitle('WHATEVER'), '三维模型加载失败');
  assert.equal(VH.errorTitle(null), '三维模型加载失败');
});

test('viewerSrc：在编辑器地址后追加 viewer=1 标记', () => {
  assert.equal(VH.viewerSrc('viewer.html?v=1'), 'viewer.html?v=1&viewer=1');
  assert.equal(VH.viewerSrc(''), '&viewer=1');
});

test('insets：仅在详情打开且有右栏宽度时让出右侧与底部', () => {
  assert.deepEqual(VH.insets({ detailOpen: false, panelLeft: 1200, innerWidth: 1600 }), { right: 0, bottom: 0 });
  assert.deepEqual(VH.insets({ detailOpen: true, panelLeft: null, innerWidth: 1600 }), { right: 0, bottom: 0 });
  assert.deepEqual(VH.insets({ detailOpen: true, panelLeft: 1200, innerWidth: 1600 }), { right: 410, bottom: 48 });
  assert.deepEqual(VH.insets({ detailOpen: true, panelLeft: 1650, innerWidth: 1600 }), { right: 0, bottom: 48 });
});

test('isMainFrameLoadFailure：忽略子资源与 -3 ABORTED，其余视为失败', () => {
  assert.equal(VH.isMainFrameLoadFailure(null), true);
  assert.equal(VH.isMainFrameLoadFailure({ isMainFrame: false, errorCode: -6 }), false);
  assert.equal(VH.isMainFrameLoadFailure({ isMainFrame: true, errorCode: -3 }), false);
  assert.equal(VH.isMainFrameLoadFailure({ isMainFrame: true, errorCode: -6 }), true);
});

test('isViewerEvent：仅接受预期窗口来源的消息', () => {
  const win = {};
  assert.equal(VH.isViewerEvent({ source: win }, win), true);
  assert.equal(VH.isViewerEvent({ source: {} }, win), false);
  assert.equal(VH.isViewerEvent(null, win), false);
  assert.equal(VH.isViewerEvent({ source: win }, null), false);
  assert.equal(VH.VERSION, 1);
});
