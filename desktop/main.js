/* ==========================================================================
   川渝输气管网 · 数字孪生监控台 — Electron 桌面端主进程
   --------------------------------------------------------------------------
   职责：
     · 创建无边框主窗口并加载展示端 index.html（同一套页面，浏览器/桌面共用）
     · 窗口控制（最小化 / 最大化 / 关闭）IPC
     · 持有设备通讯链路（DeviceLink：模拟网关 / TCP 直连），通过 IPC 暴露给页面
     · 支持 --smoke-test：启动后自检并截图退出，用于自动化验证打包产物
   ========================================================================== */
'use strict';
const { app, BrowserWindow, ipcMain, Menu, shell, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const { DeviceLink } = require('./device-link');

const APP_ROOT = path.join(__dirname, '..');

/* 数据目录（站点资源包 Content/<站编号>.pkg/.res）：
   程序与数据分离——exe 不带模型，运行时按优先级找外置 Content 目录：
   1. 开发模式：项目根 Content/
   2. 便携版：exe 所在目录 Content/（PORTABLE_EXECUTABLE_DIR 由启动器注入）
   3. 打包目录版：exe 同级 Content/
   4. 兜底：resources/Content → userData/Content
   更新模型只需替换客户机 exe 旁边的 Content 文件夹，不用重新打包。 */
let DATA_DIR = '';
function resolveDataDir() {
  const cands = [];
  if (!app.isPackaged) cands.push(path.join(APP_ROOT, 'Content'));
  if (process.env.PORTABLE_EXECUTABLE_DIR) cands.push(path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'Content'));
  if (app.isPackaged) cands.push(path.join(path.dirname(process.execPath), 'Content'));
  try { cands.push(path.join(process.resourcesPath, 'Content')); } catch (e) {}
  try { cands.push(path.join(app.getPath('userData'), 'Content')); } catch (e) {}
  for (const d of cands) {
    try { if (fs.existsSync(d) && fs.statSync(d).isDirectory()) return d; } catch (e) {}
  }
  return cands[0];
}

// 站场数据包协议：gt-res://station/<站编号>.pkg | .res
// 渲染进程（含 webview 里的三维查看器）用 fetch 读取二进制包，不暴露明文脚本
protocol.registerSchemesAsPrivileged([{
  scheme: 'gt-res',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
}]);
function registerDataProtocol() {
  protocol.handle('gt-res', async (req) => {
    try {
      const u = new URL(req.url);
      const name = decodeURIComponent((u.pathname || '').replace(/^\/+/, ''));
      if (u.hostname !== 'station' || !/^[A-Za-z0-9._-]+$/.test(name)) return new Response('', { status: 404 });
      const file = path.join(DATA_DIR, name);
      if (!file.startsWith(DATA_DIR + path.sep)) return new Response('', { status: 403 });
      let buf;
      try { buf = await fs.promises.readFile(file); } catch (e) { return new Response('', { status: 404 }); }
      return new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store'
        }
      });
    } catch (e) { return new Response('', { status: 500 }); }
  });
}
// portable exe 的命令行参数透传不可靠，环境变量作为等价触发方式（两者取其一）
const SMOKE = process.argv.includes('--smoke-test') || process.env.GASTWIN_SMOKE === '1';
const DETAIL_TEST = process.argv.includes('--detail-test') || process.env.GASTWIN_DETAIL_TEST === '1';
const SMOKE_OUT = process.env.SMOKE_OUT || path.join(APP_ROOT, 'artifacts', 'electron_smoke.png');
const DETAIL_OUT = process.env.DETAIL_OUT || path.join(APP_ROOT, 'artifacts', 'electron_detail.png');

// 自检隔离（hermetic）：self-test 每次使用全新临时 userData，
// 不读取、不污染真实客户机的 localStorage / 缓存 / 已保存链路配置（曾因残留 TCP 配置导致冒烟失败）。
if (SMOKE || DETAIL_TEST) {
  try {
    const os = require('os');
    const tmpRoot = path.join(os.tmpdir(), 'gastwin-selftest');
    fs.mkdirSync(tmpRoot, { recursive: true });
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'run-'));
    app.setPath('userData', dir);
    console.log('[selftest] userData=' + dir);
  } catch (e) { console.log('[selftest] userData setup failed: ' + e.message); }
}

let win = null;
const link = new DeviceLink();

// 启动诊断日志（GASTWIN_DEBUG=1 时写入 %APPDATA%/GasTwinConsole/boot.log）
const DBG = process.env.GASTWIN_DEBUG === '1';
function dbg(msg) {
  if (!DBG) return;
  try {
    const dir = path.join(process.env.APPDATA || require('os').tmpdir(), 'GasTwinConsole');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'boot.log'), new Date().toISOString() + ' [' + process.pid + '] ' + msg + '\n');
  } catch (e) {}
}

// 单实例：客户电脑上重复双击时聚焦已有窗口
const gotLock = app.requestSingleInstanceLock();
dbg('gotLock=' + gotLock + ' argv=' + JSON.stringify(process.argv));
if (!gotLock) {
  dbg('quit: no lock');
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
}

function sendDeviceEvent(evt) {
  if (win && !win.isDestroyed() && win.webContents) {
    win.webContents.send('device:event', evt);
  }
}

link.on('state', st => {
  sendDeviceEvent({ type: 'state', status: st.status, mode: st.mode, target: st.target, detail: st.detail });
});

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1180,
    minHeight: 720,
    show: false,
    frame: false,
    backgroundColor: '#080c11',
    title: '川渝输气管网 · 数字孪生监控台',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: true,
      // 三维查看器用 <webview> 承载：独立 renderer 进程，切站重建不阻塞地图主线程
      webviewTag: true
    }
  });

  win.once('ready-to-show', () => {
    dbg('ready-to-show');
    win.show();
  });

  win.on('maximize', () => { if (win) win.webContents.send('win:maximized', true); });
  win.on('unmaximize', () => { if (win) win.webContents.send('win:maximized', false); });
  win.on('closed', () => { dbg('window closed'); win = null; });
  win.webContents.on('did-fail-load', (_e, code, desc) => dbg('did-fail-load ' + code + ' ' + desc));
  win.webContents.on('render-process-gone', (_e, details) => dbg('render-gone ' + JSON.stringify(details)));
  win.on('unresponsive', () => dbg('unresponsive'));

  // 外部链接一律交给系统浏览器，禁止页面内导航到其他地址
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });

  win.loadFile(path.join(APP_ROOT, 'index.html'));
  if (!app.isPackaged && process.argv.includes('--devtools')) win.webContents.openDevTools({ mode: 'detach' });
}

/* ---------------- 窗口控制 ---------------- */
ipcMain.handle('win:minimize', () => { if (win) win.minimize(); });
ipcMain.handle('win:maximize', () => {
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
  return win.isMaximized();
});
ipcMain.handle('win:close', () => { if (win) win.close(); });
ipcMain.handle('win:isMaximized', () => !!(win && win.isMaximized()));

/* ---------------- 设备链路 ---------------- */
ipcMain.handle('device:connect', (_e, cfg) => link.connect(cfg));
ipcMain.handle('device:disconnect', () => { link.disconnect(); return { ok: true }; });
ipcMain.handle('device:send', (_e, payload) => link.send(payload));
ipcMain.handle('device:getState', () => link.getState());
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('app:dataDir', () => DATA_DIR);

/* ---------------- 打包版屏蔽调试入口（F12 / Ctrl+Shift+I / 刷新 / 查看源码） ---------------- */
app.on('web-contents-created', (_e, contents) => {
  if (!app.isPackaged) return;
  contents.on('before-input-event', (ev, input) => {
    if (input.type !== 'keyDown') return;
    const k = String(input.key || '').toLowerCase();
    const block = k === 'f12' || k === 'f5' ||
      (input.control && input.shift && (k === 'i' || k === 'j' || k === 'c')) ||
      (input.control && (k === 'r' || k === 'u'));
    if (block) ev.preventDefault();
  });
  contents.on('before-input-event', (ev, input) => {
    // 屏蔽右键菜单（Chromium 在 Electron 里默认不弹，双保险）
    if (input.type === 'contextMenu') ev.preventDefault();
  });
});

/* ---------------- 启动 ---------------- */
app.whenReady().then(() => {
  dbg('whenReady packaged=' + app.isPackaged + ' userData=' + app.getPath('userData'));
  app.setAppUserModelId('com.gastwin.console');
  DATA_DIR = resolveDataDir();
  registerDataProtocol();
  console.log('[data] ' + DATA_DIR);
  dbg('dataDir=' + DATA_DIR);
  Menu.setApplicationMenu(null);
  createWindow();
  if (SMOKE) runSmokeTest();
  if (DETAIL_TEST) runDetailTest();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  dbg('window-all-closed');
  link.disconnect(true);
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => dbg('before-quit'));

/* ---------------- 冒烟自检：验证预加载桥、链路与页面关键元素 ---------------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(wc, expr, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if (await wc.executeJavaScript('!!(' + expr + ')')) return true; } catch (e) {}
    await sleep(200);
  }
  return false;
}
function collectErrors(wc, out, prefix) {
  wc.on('console-message', (_e, level, message) => {
    if (level >= 3) out.errors.push((prefix || '') + String(message).slice(0, 300));
  });
}

function runSmokeTest() {
  const out = { ok: false, checks: {}, errors: [] };
  const wc = win.webContents;
  collectErrors(wc, out);
  wc.once('did-finish-load', async () => {
    try {
      // 等待启动管线完成（脚本加载 → 瓦片预热 → 查看器就绪 → 首帧），不用固定 sleep 赌时间
      out.checks.bootDone = await waitFor(wc, 'window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone()', 25000);
      await waitFor(wc, 'window.__dtApp && window.__dtApp.viewerReady && window.__dtApp.viewerReady()', 15000);
      await sleep(600);   // 让首帧与链路自动连接（sim 120ms 回执之外的初始化）稳定下来
      const res = await wc.executeJavaScript(`(async () => {
        const r = {};
        r.desktop = !!(window.dt && window.dt.isDesktop);
        r.hasComm = typeof window.DTComm === 'object';
        r.stations = document.querySelectorAll('#stationList .st-item').length;
        r.link = window.DTComm.getState();
        try { r.reply = await window.DTComm.send('PING'); } catch (e) { r.reply = { ok: false, error: e.message }; }
        r.win = !!(window.dt && window.dt.win);
        r.bootDone = !!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone());
        r.viewerReady = !!(window.__dtApp && window.__dtApp.viewerReady && window.__dtApp.viewerReady());
        r.demoLabel = !!document.querySelector('[data-demo-label]');
        r.perf = window.__dtPerf ? window.__dtPerf() : null;
        return r;
      })()`);
      out.checks = res;
      // 瓦片块数随窗口尺寸/缩放变化，不写死具体值；只要求首屏影像与高程层都已真实解码（> 0）
      const tilesOk = !!(res.perf && res.perf.tiles > 0 && res.perf.hillTiles > 0);
      out.ok = !!(res.desktop && res.hasComm && res.stations === 6 && res.link.status === 'connected' &&
        res.reply && res.reply.ok && res.reply.reply === 'ACK PING' && res.bootDone && res.viewerReady &&
        res.demoLabel && tilesOk && out.errors.length === 0);
      try {
        const img = await wc.capturePage();
        fs.mkdirSync(path.dirname(SMOKE_OUT), { recursive: true });
        fs.writeFileSync(SMOKE_OUT, img.toPNG());
        out.screenshot = SMOKE_OUT;
      } catch (e) { out.errors.push('capture: ' + e.message); }
    } catch (e) {
      out.errors.push('smoke: ' + (e && e.message ? e.message : String(e)));
    }
    console.log('SMOKE_RESULT ' + JSON.stringify(out));
    link.disconnect(true);
    app.exit(out.ok ? 0 : 1);
  });
}

/* ---------------- 详情页独立进程自检：验证 webview 隔离 + 进站/切站无长任务 ---------------- */
function runDetailTest() {
  const out = { ok: false, checks: {}, errors: [] };
  const wc = win.webContents;
  collectErrors(wc, out);
  wc.once('did-finish-load', async () => {
    try {
      await waitFor(wc, 'window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone()', 25000);
      await waitFor(wc, 'window.__dtApp && window.__dtApp.viewerReady && window.__dtApp.viewerReady()', 15000);
      await sleep(1200);
      // 进程隔离
      const gwc = () => require('electron').webContents.getAllWebContents().find(w => w.getType() === 'webview');
      const view = gwc();
      if (view) view.on('console-message', (_e, level, message) => { if (level >= 2) out.errors.push('guest: ' + String(message).slice(0, 300)); });
      out.checks.webview = !!view;
      out.checks.isolated = !!view && view.getProcessId() !== wc.getProcessId();
      // 注入长任务监控
      await wc.executeJavaScript(`(function(){window.__dtLong=[];try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){window.__dtLong.push(Math.round(e.duration));});}).observe({entryTypes:['longtask']});}catch(e){}})()`);
      // 进入首站（走 __dtApp 公共 API，不依赖易碎的 DOM 按钮）
      await wc.executeJavaScript("window.__dtApp.gotoStation('dk')");
      await waitFor(wc, 'window.__dtApp.isDetailOpen()', 6000);
      await waitFor(wc, "document.body.dataset.scene === 'dk'", 12000);
      await sleep(2500);   // 等全息实体化收尾，避免把转场耗时算进交互长任务
      out.checks.detailOpen = await wc.executeJavaScript('window.__dtApp.isDetailOpen()');
      out.checks.viewerReady = await wc.executeJavaScript('window.__dtApp.viewerReady()');
      out.checks.viewerError = await wc.executeJavaScript('window.__dtApp.viewerError ? window.__dtApp.viewerError() : null');
      out.checks.sceneFirst = await wc.executeJavaScript('document.body.dataset.scene || ""');
      const enterLong = JSON.parse(await wc.executeJavaScript('JSON.stringify(window.__dtLong)'));
      out.checks.enterNoLong = enterLong.filter(d => d > 120).length === 0;
      // 进入首站后的模型来源（published = 读到 Content/*.pkg 资源包）
      try {
        const v1 = gwc();
        if (v1) {
          out.checks.viewerSourceFirst = await v1.executeJavaScript('window.__viewerSource || ""');
          out.checks.viewerSavedFirst = await v1.executeJavaScript('window.__viewerUsingSaved || ""');
          out.checks.assetsKeys = await v1.executeJavaScript('(window.PF_STATION_ASSETS && window.PF_STATION_ASSETS.dk) ? Object.keys(window.PF_STATION_ASSETS.dk).join(",") : ""');
          out.checks.loadTimingFirst = await v1.executeJavaScript('window.__pfLoadTiming || null');
        }
      } catch (e) {}
      // 切站：通过公共 API 切到下一站，等 dataset.scene 真正变化
      await wc.executeJavaScript('window.__dtLong.length=0');
      await wc.executeJavaScript('window.__dtApp.stepStation(1)');
      await sleep(300);
      await waitFor(wc, "document.body.dataset.scene && document.body.dataset.scene !== 'dk'", 12000);
      await sleep(2200);
      out.checks.scene = await wc.executeJavaScript('document.body.dataset.scene || ""');
      out.checks.sceneChanged = !!out.checks.scene && out.checks.scene !== out.checks.sceneFirst;
      const switchLong = JSON.parse(await wc.executeJavaScript('JSON.stringify(window.__dtLong)'));
      out.checks.switchNoLong = switchLong.filter(d => d > 120).length === 0;
      out.checks.enterLong = enterLong.slice(0, 20);
      out.checks.switchLong = switchLong.slice(0, 20);
      // 记录三维查看器模型来源：published = 读到 Content/*.pkg 资源包；空 = 回退演示场景
      try {
        const v2 = gwc();
        if (v2) {
          out.checks.viewerSource = await v2.executeJavaScript('window.__viewerSource || ""');
          out.checks.viewerSaved = await v2.executeJavaScript('window.__viewerUsingSaved || ""');
          out.checks.fetchTest = await v2.executeJavaScript("fetch('gt-res://station/CK-01.pkg').then(function(r){return 'ok '+r.status+' '+r.headers.get('content-type');}).catch(function(e){return 'err '+e.message;})");
          out.checks.loadTimingSwitch = await v2.executeJavaScript('window.__pfLoadTiming || null');
        }
      } catch (e) {}
      out.ok = !!(out.checks.webview && out.checks.isolated && out.checks.detailOpen && out.checks.viewerReady &&
        !out.checks.viewerError && out.checks.sceneChanged && out.checks.enterNoLong && out.checks.switchNoLong && out.errors.length === 0);
      try {
        const img = await wc.capturePage();
        fs.mkdirSync(path.dirname(DETAIL_OUT), { recursive: true });
        fs.writeFileSync(DETAIL_OUT, img.toPNG());
        out.screenshot = DETAIL_OUT;
      } catch (e) { out.errors.push('capture: ' + e.message); }
    } catch (e) {
      out.errors.push('detail: ' + (e && e.message ? e.message : String(e)));
    }
    console.log('DETAIL_RESULT ' + JSON.stringify(out));
    link.disconnect(true);
    app.exit(out.ok ? 0 : 1);
  });
}
