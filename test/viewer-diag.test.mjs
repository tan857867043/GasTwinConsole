/* viewer/state/viewer-diag.js 诊断环/只读门面/诊断钩子单元测试（node:test，零依赖） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'viewer/state/viewer-diag.js'), 'utf8');
const sandbox = { performance: { now: () => 123 }, window: null };
sandbox.window = sandbox;
vm.runInNewContext(src, sandbox);
const VD = sandbox.DT_VIEWER.ViewerDiag;

test('pushError/listErrors：环形裁剪到上限且返回副本', () => {
  const arr = [];
  for (let i = 0; i < 5; i++) VD.pushError(arr, { code: 'E', message: String(i) }, 3);
  assert.deepEqual(arr.map((e) => e.message), ['2', '3', '4']);
  const copy = VD.listErrors(arr);
  assert.deepEqual(Array.from(copy), arr);
  copy.pop();
  assert.equal(arr.length, 3);
  assert.deepEqual(Array.from(VD.listErrors(null)), []);
});

test('formatErrorEvent/formatRejectionEvent：截断超长文本并兼容空值', () => {
  const err = VD.formatErrorEvent({ message: 'x'.repeat(400), filename: 'f'.repeat(200), lineno: 42 });
  assert.equal(err.code, 'ERROR');
  assert.equal(err.message.length, 300);
  assert.equal(err.src.length, 160);
  assert.equal(err.line, 42);
  assert.equal(err.t, 123);
  const rej = VD.formatRejectionEvent({ reason: { message: 'boom' } });
  assert.equal(rej.code, 'PROMISE');
  assert.equal(rej.message, 'boom');
  assert.equal(VD.formatRejectionEvent(null).message, 'rejection');
});

test('installErrorCapture：采集 error/unhandledrejection 并推送环形缓冲', () => {
  const listeners = {};
  const win = {
    __pfErrors: null,
    addEventListener(type, fn) { listeners[type] = fn; }
  };
  const arr = VD.installErrorCapture(win, 2);
  assert.equal(win.__pfErrors, arr);
  listeners.error({ message: 'e1', filename: 'a.js', lineno: 1 });
  listeners.error({ message: 'e2' });
  listeners.unhandledrejection({ reason: 'r3' });
  assert.equal(arr.length, 2);
  assert.deepEqual(Array.from(arr, (e) => e.message), ['e2', 'r3']);
});

test('readFacade：只暴露白名单且屏蔽写入成员', () => {
  const pf = { T: 1, hidden: 2, dispose: () => 'ok' };
  const pub = VD.readFacade(pf, ['T', 'dispose']);
  assert.equal(pub.T, 1);
  assert.equal(pub.dispose(), 'ok');
  assert.equal('hidden' in pub, false);
  pf.T = 9;
  assert.equal(pub.T, 9, '门面应为只读转发当前值');
});

test('createDiag：聚合错误/画质/机位/状态机/当前站点', () => {
  const win = { __pfErrors: [{ message: 'm' }], __pfCurrentStation: 'ZX-04', __pfQualityInfo: () => ({ tier: 'high' }) };
  const pf = {
    cacheStats: () => ({ cached: 6 }),
    getViewState: () => ({ theta: 0.5 }),
    getMachineState: () => ({ phase: 'ready' }),
    getMachineLog: () => [{ ev: 'HOLO_DONE' }]
  };
  const diag = VD.createDiag(pf, win);
  assert.deepEqual(diag.errors(), [{ message: 'm' }]);
  assert.deepEqual(diag.cacheStats(), { cached: 6 });
  assert.deepEqual(diag.quality(), { tier: 'high' });
  assert.deepEqual(diag.view(), { theta: 0.5 });
  assert.deepEqual(diag.machine(), { phase: 'ready' });
  assert.deepEqual(diag.machineLog(), [{ ev: 'HOLO_DONE' }]);
  assert.equal(diag.station(), 'ZX-04');
  assert.equal(VD.VERSION, 1);
});
