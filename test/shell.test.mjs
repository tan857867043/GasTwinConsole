/* js/shell.js 命令表单元测试（node:test，零依赖；vm + 最小假 DOM）
   覆盖：菜单 data-cmd 与命令表一致、动态命令 station:<id> 解析、各命令分派行为与拆分前一致、
        未知/缺 __dtApp 安全降级、快捷键与菜单共用同一命令表、站场菜单由同一动态前缀渲染。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHELL_SRC = fs.readFileSync(path.join(ROOT, 'js/shell.js'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const EXPECTED_STATIC = [
  'tilt', 'hill', 'perf', 'fit', 'back', 'prev', 'next', 'full', 'exit',
  'linktest', 'side', 'insp', 'link', 'about'
];

function makeShell({ readyState = 'loading', desktop = false, withApp = true } = {}) {
  const clicked = [];
  const focused = [];
  const timers = [];
  const docListeners = {};
  const els = new Map();
  const bodyClasses = new Set(desktop ? ['desktop'] : []);

  function stubEl(sel) {
    if (els.has(sel)) return els.get(sel);
    const el = {
      sel,
      innerHTML: '', textContent: '', title: '', hidden: false,
      dataset: {}, style: {},
      classList: { add() {}, remove() {}, toggle() { return false; }, contains() { return false; } },
      addEventListener() {}, removeEventListener() {}, setAttribute() {}, removeAttribute() {},
      querySelector() { return null; }, querySelectorAll() { return []; },
      click() { clicked.push(sel); },
      focus() { focused.push(sel); },
      select() { focused.push(sel + ':select'); },
      appendChild() {}, removeChild() {}, closest() { return null; }
    };
    els.set(sel, el);
    return el;
  }

  const documentStub = {
    readyState,
    body: { classList: { contains: (c) => bodyClasses.has(c) } },
    documentElement: { style: { setProperty() {}, removeProperty() {} } },
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    removeEventListener() {},
    querySelector(sel) { return stubEl(sel); },
    querySelectorAll() { return []; },
    createElement() { return stubEl('__created__'); }
  };

  const sandbox = {
    document: documentStub,
    console,
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {},
    getComputedStyle() { return { getPropertyValue() { return ''; } }; },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    addEventListener() {}
  };
  vm.createContext(sandbox);
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  let closed = 0;
  sandbox.close = () => { closed += 1; };

  if (withApp) {
    const calls = [];
    const app = {};
    ['toggleTilt', 'toggleHill', 'togglePerfHud', 'fitOverview', 'closeDetail',
      'stepStation', 'toggleFullscreen', 'gotoStation'].forEach((name) => {
      app[name] = function () { calls.push([name].concat(Array.from(arguments))); };
    });
    sandbox.__dtApp = app;
    sandbox.__calls = calls;
  }

  if (readyState === 'complete') {
    const stations = [
      { id: 'pj', name: '屏锦输气站', code: 'PJ-03', status: 'normal', type: '分输站', lon: 107.1, lat: 30.2 },
      { id: 'zx', name: '忠县输气站', code: 'ZX-04', status: 'normal', type: '压气站', lon: 108.0, lat: 30.3 }
    ];
    sandbox.GAS_DATA = {
      stations,
      links: [{ name: '南坝—屏锦干线' }],
      meta: { dataMode: 'DEMO', source: '演示数据' },
      get(id) { return stations.find((s) => s.id === id); }
    };
  }

  vm.runInContext(SHELL_SRC, sandbox, { filename: 'js/shell.js' });

  function dispatchKey(ev) {
    const full = Object.assign({ ctrlKey: false, metaKey: false, target: null, defaultPrevented: false }, ev);
    full.preventDefault = function () { full.defaultPrevented = true; };
    full.stopPropagation = function () {};
    (docListeners.keydown || []).forEach((fn) => fn(full));
    return full;
  }

  return { sandbox, shell: sandbox.__dtShell, clicked, focused, timers, els, dispatchKey, closed: () => closed };
}

test('index.html 全部菜单 data-cmd 都能在命令表解析（含原有全部静态命令）', () => {
  const { shell } = makeShell();
  const menuCmds = Array.from(INDEX_HTML.matchAll(/data-cmd="([^"]+)"/g)).map((m) => m[1]);
  assert.ok(menuCmds.length >= EXPECTED_STATIC.length, 'index.html 应有菜单 data-cmd');
  for (const cmd of menuCmds) {
    const hit = shell.resolve(cmd);
    assert.ok(hit, `菜单命令 ${cmd} 必须存在于命令表`);
    assert.equal(typeof hit.entry.run, 'function', `${cmd} 必须有 run`);
  }
  for (const cmd of EXPECTED_STATIC) {
    assert.ok(shell.commands[cmd], `原命令 ${cmd} 不得遗漏`);
    assert.equal(typeof shell.commands[cmd].label, 'string');
  }
  assert.equal(typeof shell.commands.menu.run, 'function', 'F10 菜单命令存在');
  assert.equal(shell.dynamic.station.prefix, 'station:');
});

test('动态命令 station:<id> 解析与分发', () => {
  const { shell, sandbox } = makeShell();
  const hit = shell.resolve('station:pj');
  assert.ok(hit);
  assert.equal(hit.name, 'station');
  assert.equal(hit.arg, 'pj');
  assert.equal(shell.runCmd('station:zj'), true);
  assert.deepEqual(sandbox.__calls[sandbox.__calls.length - 1], ['gotoStation', 'zj']);
  // 非法/空/未知命令不命中、不抛错
  for (const bad of ['station:', 'station', '', null, undefined, 'nope', '__proto__', 'toString']) {
    assert.equal(shell.resolve(bad), null, `应拒绝 ${String(bad)}`);
    assert.equal(shell.runCmd(bad), false);
  }
});

test('场景/详情/地图命令分派到 __dtApp 对应方法（参数与拆分前一致）', () => {
  const { shell, sandbox } = makeShell();
  const cases = [
    ['tilt', ['toggleTilt']],
    ['hill', ['toggleHill']],
    ['perf', ['togglePerfHud']],
    ['fit', ['fitOverview']],
    ['back', ['closeDetail']],
    ['prev', ['stepStation', -1]],
    ['next', ['stepStation', 1]],
    ['full', ['toggleFullscreen']]
  ];
  for (const [cmd, expect] of cases) {
    sandbox.__calls.length = 0;
    assert.equal(shell.runCmd(cmd), true);
    assert.deepEqual(sandbox.__calls, [expect], `${cmd} 分派`);
  }
});

test('DOM 命令走元素 click（side/insp/link/about/menu/linktest）', () => {
  const { shell, clicked, focused, timers } = makeShell();
  const map = { side: '#sideToggle', insp: '#inspToggle', link: '#linkPill', about: '#aboutBtn', menu: '#menuBtn' };
  for (const [cmd, sel] of Object.entries(map)) {
    clicked.length = 0;
    assert.equal(shell.runCmd(cmd), true);
    assert.deepEqual(clicked, [sel], `${cmd} → click ${sel}`);
  }
  clicked.length = 0;
  shell.runCmd('linktest');
  assert.deepEqual(clicked, ['#linkPill']);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 60);
  timers[0].fn();
  assert.deepEqual(focused, ['#testPayload', '#testPayload:select']);
});

test('exit：桌面端点击窗口关闭按钮，浏览器回退 window.close()', () => {
  const web = makeShell();
  web.shell.runCmd('exit');
  assert.equal(web.closed(), 1);
  assert.deepEqual(web.clicked, []);

  const desk = makeShell({ desktop: true });
  desk.shell.runCmd('exit');
  assert.equal(desk.closed(), 0);
  assert.deepEqual(desk.clicked, ['#winClose']);
});

test('__dtApp 未就绪或缺成员时静默跳过，DOM 命令仍可用', () => {
  const bare = makeShell({ withApp: false });
  for (const cmd of ['tilt', 'hill', 'perf', 'fit', 'back', 'prev', 'next', 'full', 'station:pj']) {
    assert.doesNotThrow(() => bare.shell.runCmd(cmd), `${cmd} 不应抛错`);
  }
  bare.shell.runCmd('side');
  assert.deepEqual(bare.clicked, ['#sideToggle']);

  const partial = makeShell();
  delete partial.sandbox.__dtApp.gotoStation;
  delete partial.sandbox.__dtApp.toggleTilt;
  assert.doesNotThrow(() => partial.shell.runCmd('station:pj'));
  assert.doesNotThrow(() => partial.shell.runCmd('tilt'));
});

test('快捷键与菜单共用同一命令表（F1/Ctrl+1/Ctrl+2/F10 → 表中命令）', () => {
  const { shell, sandbox, clicked, dispatchKey } = makeShell({ readyState: 'complete' });

  // 快捷键表里的每个命令都必须在命令表可解析
  assert.deepEqual(Array.from(shell.keyCommands, (k) => k.cmd), ['about', 'side', 'insp', 'menu']);
  for (const k of shell.keyCommands) assert.ok(shell.resolve(k.cmd), `快捷键命令 ${k.cmd} 必须在命令表`);

  clicked.length = 0;
  sandbox.__calls.length = 0;
  const f1 = dispatchKey({ key: 'F1' });
  assert.equal(f1.defaultPrevented, true);
  assert.deepEqual(clicked, ['#aboutBtn']);

  clicked.length = 0;
  dispatchKey({ key: '1', ctrlKey: true });
  assert.deepEqual(clicked, ['#sideToggle']);

  clicked.length = 0;
  dispatchKey({ key: '2', metaKey: true });
  assert.deepEqual(clicked, ['#inspToggle']);

  clicked.length = 0;
  dispatchKey({ key: 'F10' });
  assert.deepEqual(clicked, ['#menuBtn']);
});

test('站场菜单由同一动态命令前缀 station: 渲染（data-cmd 可被 resolve）', () => {
  const { shell, els } = makeShell({ readyState: 'complete' });
  const box = els.get('#menuStations');
  assert.ok(box, '站场菜单容器应被写入');
  assert.ok(box.innerHTML.includes('data-cmd="station:pj"'), box.innerHTML);
  assert.ok(box.innerHTML.includes('屏锦输气站'));
  assert.ok(box.innerHTML.includes('data-cmd="station:zx"'));
  const cmds = Array.from(box.innerHTML.matchAll(/data-cmd="([^"]+)"/g)).map((m) => m[1]);
  assert.deepEqual(cmds, ['station:pj', 'station:zx']);
  for (const c of cmds) {
    const hit = shell.resolve(c);
    assert.ok(hit && hit.name === 'station' && hit.arg.length > 0);
  }
});
