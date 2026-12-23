/* app:export-diag 契约测试（node:test，零依赖，不启动 Electron）
   做法：拦截 require('electron') 得到最小 stub，require 真实 desktop/main.js →
   捕获 ipcMain.handle 注册的处理函数，用伪造 event（senderFrame.url）直接调用；
   再 require 真实 desktop/preload.js（stub contextBridge/ipcRenderer）确认通道名一致。
   覆盖：通道名一致 / 调用方校验 / 参数校验 / 512KB 上限 / 写入 userData/logs/diag-*.json /
        绝不使用渲染侧传入的路径或文件名 / 落盘内容可回读 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import Module from 'node:module';

const require = createRequire(import.meta.url);
const APP_ROOT = path.resolve(import.meta.dirname, '..');
const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gastwin-ipc-diag-'));
const TRUSTED_URL = 'file:///' + path.join(APP_ROOT, 'index.html').replace(/\\/g, '/');
const UNTRUSTED_URL = 'https://evil.example/index.html';

const handled = new Map();
const ipcMainStub = {
  handle(channel, fn) { handled.set(channel, fn); },
  on() {}
};
const electronStub = {
  app: {
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    getPath: () => USER_DATA,
    setPath: () => {},
    getVersion: () => '0.0.0-test',
    whenReady: () => new Promise(() => {}),   // 永不 resolve：不进入窗口/链路启动流程
    on: () => {},
    quit: () => {},
    setAppUserModelId: () => {}
  },
  BrowserWindow: class {},
  ipcMain: ipcMainStub,
  Menu: { setApplicationMenu: () => {} },
  shell: { openExternal: () => {} },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
  session: { defaultSession: { setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {} } }
};

const origLoad = Module._load;
let electronOverride = electronStub;
Module._load = function (request) {
  if (request === 'electron') return electronOverride;
  return origLoad.apply(this, arguments);
};
require('../desktop/main.js');
const handleExportDiag = handled.get('app:export-diag');

function makeEvent(url) {
  return { senderFrame: { url }, sender: { getURL: () => url } };
}

test('主进程已注册 app:export-diag，且 preload 的 dt.app.exportDiag 指向同一通道', async () => {
  assert.equal(typeof handleExportDiag, 'function', '未注册 app:export-diag');
  const calls = [];
  const exposed = {};
  electronOverride = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
    ipcRenderer: {
      on: () => {},
      removeListener: () => {},
      send: (ch, ...a) => calls.push({ ch, a }),
      invoke: (ch, ...a) => { calls.push({ ch, a }); return Promise.resolve({ ok: true }); }
    }
  };
  require('../desktop/preload.js');
  Module._load = origLoad;   // 还原，避免影响后续用例 / 其他模块
  const api = exposed.dt && exposed.dt.app;
  assert.equal(typeof api.exportDiag, 'function', 'preload 未暴露 dt.app.exportDiag');
  await api.exportDiag({ probe: 1 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].ch, 'app:export-diag', 'preload 通道名与主进程注册名不一致');
  assert.deepEqual(calls[0].a[0], { probe: 1 });
});

test('调用方校验：非本项目页面一律 {ok:false,error:"非法调用"}，不写任何文件', () => {
  const before = fs.readdirSync(path.join(USER_DATA, 'logs'));
  for (const ev of [makeEvent(UNTRUSTED_URL), makeEvent('file:///C:/Windows/win.ini'), { senderFrame: null, sender: null }]) {
    const r = handleExportDiag(ev, { a: 1 });
    assert.deepEqual(r, { ok: false, error: '非法调用' });
  }
  assert.deepEqual(fs.readdirSync(path.join(USER_DATA, 'logs')), before);
});

test('参数校验：非对象 / 数组 / 串 一律拒绝，且不接受渲染侧路径或文件名', () => {
  for (const bad of [null, undefined, 'diag-x.json', 42, ['a'], true]) {
    const r = handleExportDiag(makeEvent(TRUSTED_URL), bad);
    assert.equal(r.ok, false);
    assert.match(r.error, /诊断数据需为对象/);
  }
  // 带 filename/path 字段也只被当作普通数据，落盘名仍由主进程生成
  const r = handleExportDiag(makeEvent(TRUSTED_URL), { filename: '../../evil.json', path: 'C:/Windows/evil.json', n: 1 });
  assert.equal(r.ok, true);
  const base = path.basename(r.path);
  assert.match(base, /^diag-\d{8}-\d{6}(-\d+)?\.json$/);
  assert.equal(path.dirname(r.path), path.join(USER_DATA, 'logs'));
  assert.match(fs.readFileSync(r.path, 'utf8'), /"filename": "..\/..\/evil.json"/, '请求字段只作为数据保存');
  fs.rmSync(r.path, { force: true });
});

test('超过 512KB 上限直接拒绝，不落盘', () => {
  const before = fs.readdirSync(path.join(USER_DATA, 'logs'));
  const r = handleExportDiag(makeEvent(TRUSTED_URL), { blob: 'x'.repeat(600 * 1024) });
  assert.equal(r.ok, false);
  assert.match(r.error, /512 KB/);
  assert.deepEqual(fs.readdirSync(path.join(USER_DATA, 'logs')), before);
});

test('正常导出：写入 userData/logs/diag-*.json，返回绝对路径且内容为美化 JSON（含主日志尾部与进程信息）', () => {
  const payload = { app: 'GasTwinConsole', link: { status: 'connected', mode: 'sim' }, logs: ['a', 'b'] };
  const r = handleExportDiag(makeEvent(TRUSTED_URL), payload);
  assert.equal(r.ok, true);
  assert.equal(path.isAbsolute(r.path), true);
  assert.equal(path.dirname(r.path), path.join(USER_DATA, 'logs'));
  assert.match(path.basename(r.path), /^diag-\d{8}-\d{6}(-\d+)?\.json$/);
  const text = fs.readFileSync(r.path, 'utf8');
  const parsed = JSON.parse(text);
  for (const k of Object.keys(payload)) assert.deepEqual(parsed[k], payload[k], '请求字段应原样保留');
  assert.equal(typeof parsed.mainLogTail, 'string', '诊断包应附带主日志尾部');
  assert.equal(typeof parsed.process, 'object', '诊断包应附带进程信息');
  assert.match(text, /\n  "app": "GasTwinConsole"/, '落盘应为美化 JSON');
  // 主日志记录了导出文件名/字节数，但不含 payload 内容
  const mainLog = fs.readdirSync(path.join(USER_DATA, 'logs')).find(f => /^main-\d{4}-\d{2}-\d{2}\.log$/.test(f));
  assert.ok(mainLog, '主日志文件应存在');
  const logText = fs.readFileSync(path.join(USER_DATA, 'logs', mainLog), 'utf8');
  assert.match(logText, /\[diag\] exported file=diag-/);
  assert.equal(logText.includes('"link"'), false, '主日志不得写入 payload 内容');
  fs.rmSync(r.path, { force: true });
});

test('smoke 自检载荷：{smoke:true,marker:"SMOKE_DIAG"} 落盘可回读、路径在日志目录、文件名合规', () => {
  // 与 desktop/main.js runSmokeTest() 的断言同口径：保证 smoke 的判定条件不会因处理器改动而飘
  const r = handleExportDiag(makeEvent(TRUSTED_URL), { smoke: true, marker: 'SMOKE_DIAG', ts: 'fixed' });
  assert.equal(r.ok, true);
  assert.equal(path.dirname(r.path), path.join(USER_DATA, 'logs'), '路径必须在 userData/logs');
  assert.match(path.basename(r.path), /^diag-\d{8}-\d{6}(-\d+)?\.json$/);
  const parsed = JSON.parse(fs.readFileSync(r.path, 'utf8'));
  assert.equal(parsed.smoke, true);
  assert.equal(parsed.marker, 'SMOKE_DIAG');
  fs.rmSync(r.path, { force: true });
});

test('同秒重复导出不覆盖既有诊断包（后缀递增）', () => {
  const payload = { n: 1 };
  const a = handleExportDiag(makeEvent(TRUSTED_URL), payload);
  const b = handleExportDiag(makeEvent(TRUSTED_URL), payload);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.notEqual(a.path, b.path, '同秒导出应写入不同文件');
  assert.ok(fs.existsSync(a.path) && fs.existsSync(b.path));
  fs.rmSync(a.path, { force: true });
  fs.rmSync(b.path, { force: true });
});
