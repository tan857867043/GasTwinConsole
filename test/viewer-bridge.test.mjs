/* viewer/state/viewer-bridge.js 桥接纯函数单元测试（node:test，零依赖） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'viewer/state/viewer-bridge.js'), 'utf8'), { filename: 'viewer-bridge.js' });
const VB = globalThis.DT_VIEWER.ViewerBridge;

test('themeMode：仅放行白名单主题，其余回退 light', () => {
  for (const m of ['light', 'dark', 'real', 'deepday']) assert.equal(VB.themeMode(m), m);
  assert.equal(VB.themeMode('neon'), 'light');
  assert.equal(VB.themeMode(undefined), 'light');
});

test('isHostMessage/parseCommand：来源与 pf- 前缀校验', () => {
  const parent = {};
  const win = { parent };
  assert.equal(VB.isHostMessage(null, win), false);
  assert.equal(VB.isHostMessage({ source: {} }, win), false);
  assert.equal(VB.isHostMessage({ source: parent }, win), true);
  assert.equal(VB.isHostMessage({ source: win }, win), true);
  assert.equal(VB.isHostMessage({}, win), true, '无 source（preload 转发）放行');
  assert.equal(VB.parseCommand({ type: 'pf-switch-station', id: 'a' }).id, 'a');
  assert.equal(VB.parseCommand({ type: 'rebuild' }), null);
  assert.equal(VB.parseCommand(null), null);
});

test('insetVars：负值/非数字归零，字符串数字可解析', () => {
  assert.deepEqual(VB.insetVars({ right: 410.6, bottom: 48 }), { right: 410.6, bottom: 48 });
  assert.deepEqual(VB.insetVars({ right: -5, bottom: 'x' }), { right: 0, bottom: 0 });
  assert.deepEqual(VB.insetVars(null), { right: 0, bottom: 0 });
  assert.deepEqual(VB.insetVars({ right: '12', bottom: '3' }), { right: 12, bottom: 3 });
});

test('sendReply：优先 bridge.post，其次 parent.postMessage（file 用通配）', () => {
  const posted = [];
  const win = { __viewerBridge: { post: (d) => posted.push(['bridge', d]) }, parent: { postMessage: (d, t) => posted.push(['parent', d, t]) } };
  assert.equal(VB.sendReply(win, { type: 'a' }, { protocol: 'file:', origin: 'null' }), 'bridge');
  assert.deepEqual(posted.shift(), ['bridge', { type: 'a' }]);
  win.__viewerBridge = null;
  assert.equal(VB.sendReply(win, { type: 'b' }, { protocol: 'file:', origin: 'null' }), 'postMessage');
  assert.deepEqual(posted.shift(), ['parent', { type: 'b' }, '*']);
  assert.equal(VB.sendReply(win, { type: 'c' }, { protocol: 'https:', origin: 'https://x.test' }), 'postMessage');
  assert.deepEqual(posted.shift(), ['parent', { type: 'c' }, 'https://x.test']);
  assert.equal(VB.VERSION, 1);
});
