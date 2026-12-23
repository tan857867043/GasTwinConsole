/* ==========================================================================
   川渝输气管网 · 数字孪生监控台 — Electron 桌面端主进程
   --------------------------------------------------------------------------
   职责：
     · 创建无边框主窗口并加载展示端 index.html（同一套页面，浏览器/桌面共用）
     · 窗口控制（最小化 / 最大化 / 关闭）IPC
     · 持有设备通讯链路（DeviceLink：模拟网关 / TCP 直连），通过 IPC 暴露给页面
     · 生产日志（userData/logs/main-YYYY-MM-DD.log，按天 + 5MB 轮转）与崩溃恢复
     · 安全基线：webview 白名单、导航白名单、权限默认拒绝、IPC 参数与调用方校验
     · 诊断包导出（app:export-diag）：文件名/目录由主进程生成，写 userData/logs/diag-*.json
     · 支持 --smoke-test / --detail-test：启动后自检并截图退出，用于自动化验证
   ========================================================================== */
'use strict';
const { app, BrowserWindow, ipcMain, Menu, shell, protocol, session, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { pathToFileURL, fileURLToPath } = require('url');
const { DeviceLink } = require('./device-link');
const { serializeDiag, writeDiagFile } = require('./diag-export');

const APP_ROOT = path.join(__dirname, '..');

/* ---------------- 生产日志（不依赖 GASTWIN_DEBUG）
   userData/logs/main-YYYY-MM-DD.log，行格式：ISO [pid] [level] msg
   单文件超过 5MB 轮转为 .1（只保留一份）；任何写日志失败都不得抛出。 ---------------- */
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const LOG_KEEP_DAYS = 14;
const LOG_DIR_CACHE = { dir: '' };

function pruneOldLogs(dir) {
  try {
    const cutoff = Date.now() - LOG_KEEP_DAYS * 24 * 3600 * 1000;
    for (const name of fs.readdirSync(dir)) {
      if (!/^main-\d{4}-\d{2}-\d{2}\.log(\.\d+)?$/.test(name)) continue;
      const file = path.join(dir, name);
      try { if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file); } catch (e) {}
    }
  } catch (e) {}
}

function logDir() {
  if (LOG_DIR_CACHE.dir) return LOG_DIR_CACHE.dir;
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    pruneOldLogs(dir);
    LOG_DIR_CACHE.dir = dir;
    return dir;
  } catch (e) { return ''; }
}

function logFilePath() {
  const dir = logDir();
  if (!dir) return '';
  const d = new Date();
  const p2 = n => String(n).padStart(2, '0');
  return path.join(dir, 'main-' + d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + '.log');
}

function writeLogFile(level, msg) {
  try {
    const file = logFilePath();
    if (!file) return;
    const line = new Date().toISOString() + ' [' + process.pid + '] [' + level + '] ' +
      String(msg == null ? '' : msg).replace(/\r?\n/g, ' | ') + '\n';
    try {
      const st = fs.statSync(file);
      if (st.size + Buffer.byteLength(line, 'utf8') > LOG_MAX_BYTES) {
        const bak = file + '.1';
        try { if (fs.existsSync(bak)) fs.unlinkSync(bak); } catch (e) {}
        fs.renameSync(file, bak);
      }
    } catch (e) { /* 文件尚不存在，直接追加 */ }
    fs.appendFileSync(file, line, { encoding: 'utf8' });
  } catch (e) { /* 日志失败不影响主流程 */ }
}

function log(level, msg) {
  writeLogFile(level, msg);
  const text = '[main][' + level + '] ' + msg;
  try {
    if (level === 'error') console.error(text);
    else if (level === 'warn') console.warn(text);
    else console.log(text);
  } catch (e) { /* console 失败忽略 */ }
}

/* ---------------- 安全基线辅助：只信任本项目 file:// 目录下的页面 ---------------- */
function samePath(a, b) {
  const ra = path.resolve(String(a || ''));
  const rb = path.resolve(String(b || ''));
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

const APP_ROOT_PREFIX = path.resolve(APP_ROOT) + path.sep;

function isProjectFileUrl(url) {
  try {
    const raw = String(url || '');
    if (!/^file:/i.test(raw)) return false;
    const u = new URL(raw);
    if (u.protocol !== 'file:') return false;
    const p = path.resolve(fileURLToPath(u));
    return process.platform === 'win32'
      ? p.toLowerCase().startsWith(APP_ROOT_PREFIX.toLowerCase())
      : p.startsWith(APP_ROOT_PREFIX);
  } catch (e) { return false; }
}

const VIEWER_PAGE = path.join(APP_ROOT, 'viewer.html');
const VIEWER_PRELOAD = path.join(__dirname, 'viewer-preload.js');

// webview src 只允许本项目查看器页（相对地址按 index.html 所在目录解析；允许 query/hash）
function isAllowedViewerSrc(src) {
  try {
    const raw = String(src == null ? '' : src).trim();
    if (!raw) return false;
    const base = pathToFileURL(path.join(APP_ROOT, 'index.html')).href;
    const u = new URL(raw, base);
    if (u.protocol !== 'file:') return false;
    return samePath(fileURLToPath(u), VIEWER_PAGE);
  } catch (e) { return false; }
}

// webview preload 只允许 desktop/viewer-preload.js（绝对/相对/file URL 三种写法都归一化）
function isAllowedViewerPreload(preload) {
  try {
    const raw = String(preload == null ? '' : preload).trim();
    if (!raw) return false;
    let p = raw;
    if (/^file:/i.test(p)) p = fileURLToPath(new URL(p));
    else if (!path.isAbsolute(p)) p = path.resolve(APP_ROOT, p);
    return samePath(p, VIEWER_PRELOAD);
  } catch (e) { return false; }
}

// IPC 调用方校验：senderFrame 属于本项目目录（senderFrame 失效时回退 sender.getURL）
function isTrustedSender(event) {
  try {
    let url = '';
    if (event && event.senderFrame && event.senderFrame.url) url = event.senderFrame.url;
    else if (event && event.sender && typeof event.sender.getURL === 'function') url = event.sender.getURL();
    return isProjectFileUrl(url);
  } catch (e) { return false; }
}

/* ---------------- 数据目录（站点资源包 Content/<站编号>.pkg/.res） ----------------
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
          // 查看器 webview 从 file:// 跨源 fetch gt-res:// 需要 CORS 放行。当前保留 '*'：
          // 收紧为「仅 Origin === 'null' 时回 'null'」需经 --detail-test 实测 webview fetch，
          // 未实测前不改动，见 docs/modules/desktop.module.md「已接受风险」。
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

// 单实例：客户电脑上重复双击时聚焦已有窗口
const gotLock = app.requestSingleInstanceLock();
log('info', 'gotLock=' + gotLock + ' argv=' + JSON.stringify(process.argv));
if (!gotLock) {
  log('info', 'quit: no lock');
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
  log('info', '[link] status=' + st.status + ' mode=' + st.mode + ' target=' + st.target + ' detail=' + st.detail);
  sendDeviceEvent({ type: 'state', status: st.status, mode: st.mode, target: st.target, detail: st.detail });
});
link.on('unsolicited', info => {
  const payload = info && typeof info === 'object' ? info : { protocol: 'line', text: String(info || ''), hex: '' };
  sendDeviceEvent({ type: 'unsolicited', protocol: payload.protocol, text: payload.text, hex: payload.hex });
});

function readMainLogTail(maxBytes) {
  try {
    const file = logFilePath();
    if (!file || !fs.existsSync(file)) return '';
    const st = fs.statSync(file);
    const len = Math.min(st.size, maxBytes);
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len);
      return buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch (e) { return ''; }
}

/* ---------------- 崩溃状态与窗口几何持久化 ---------------- */
function crashStatePath() { return path.join(app.getPath('userData'), 'crash-state.json'); }
function loadCrashState() {
  try {
    const j = JSON.parse(fs.readFileSync(crashStatePath(), 'utf8'));
    return Array.isArray(j.crashTimes) ? j.crashTimes.filter(x => Number.isFinite(x)) : [];
  } catch (e) { return []; }
}
function saveCrashState() {
  try {
    fs.mkdirSync(path.dirname(crashStatePath()), { recursive: true });
    fs.writeFileSync(crashStatePath(), JSON.stringify({ crashTimes }), 'utf8');
  } catch (e) {}
}
function windowStatePath() { return path.join(app.getPath('userData'), 'window-state.json'); }
function loadWindowState() {
  try {
    const j = JSON.parse(fs.readFileSync(windowStatePath(), 'utf8'));
    if (!j || typeof j !== 'object') return null;
    const b = { x: j.x, y: j.y, width: j.width, height: j.height, maximized: !!j.maximized };
    if (![b.width, b.height].every(Number.isFinite) || b.width < 800 || b.height < 600) return null;
    if (Number.isFinite(b.x) && Number.isFinite(b.y)) {
      let visible = false;
      try {
        visible = screen.getAllDisplays().some(d => {
          const a = d.workArea;
          return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
        });
      } catch (e) { visible = false; }
      if (!visible) { delete b.x; delete b.y; }
    } else { delete b.x; delete b.y; }
    return b;
  } catch (e) { return null; }
}
function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  try {
    const b = win.getBounds();
    const st = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() };
    fs.mkdirSync(path.dirname(windowStatePath()), { recursive: true });
    fs.writeFileSync(windowStatePath(), JSON.stringify(st), 'utf8');
  } catch (e) {}
}

/* ---------------- 崩溃恢复：10 分钟窗口内 ≤3 次自动 reload，超过则加载崩溃提示页 ---------------- */
const CRASH_WINDOW_MS = 10 * 60 * 1000;
const CRASH_MAX_RELOADS = 3;
let crashTimes = [];
let recoveredPending = null;   // 下一次 did-finish-load 后向页面 send app:recovered {attempts, ts}
let crashFallback = false;     // 已落入 desktop/crash.html，不再自动重启
let crashReloadTimer = null;
let quitting = false;

function resetCrashState() {
  const now = Date.now();
  crashTimes = loadCrashState().filter(t => now - t <= CRASH_WINDOW_MS);
  recoveredPending = null;
  crashFallback = false;
  if (crashReloadTimer) { clearTimeout(crashReloadTimer); crashReloadTimer = null; }
}

function loadCrashPage() {
  crashFallback = true;
  recoveredPending = null;
  if (crashReloadTimer) { clearTimeout(crashReloadTimer); crashReloadTimer = null; }
  try {
    const p = win.loadFile(path.join(__dirname, 'crash.html'), { query: { log: logDir() } });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) { log('error', 'load crash.html failed: ' + e.message); }
}

function handleRendererCrash() {
  if (quitting || !win || win.isDestroyed()) return;
  const now = Date.now();
  crashTimes = crashTimes.filter(t => now - t <= CRASH_WINDOW_MS);
  crashTimes.push(now);
  saveCrashState();
  const attempts = crashTimes.length;
  if (attempts <= CRASH_MAX_RELOADS) {
    recoveredPending = { attempts, ts: now };
    if (crashReloadTimer) clearTimeout(crashReloadTimer);
    crashReloadTimer = setTimeout(() => {
      crashReloadTimer = null;
      if (!win || win.isDestroyed() || crashFallback) return;
      log('warn', '渲染进程异常退出，500ms 后自动重新加载（第 ' + attempts + ' 次）');
      try { win.reload(); } catch (e) { log('error', 'automatic reload failed: ' + e.message); }
    }, 500);
    return;
  }
  log('error', '渲染进程 10 分钟内异常退出 ' + attempts + ' 次（阈值 ' + CRASH_MAX_RELOADS + '），停止自动重启并加载崩溃提示页');
  loadCrashPage();
}

/* ---------------- 构建信息（打包读 VERSION.txt，开发模式现算） ----------------
   SOURCE_FILES＝全部第一方运行时源文件（31 项），顺序口径与 tools/gen_content_manifest.mjs 逐项一致
   （test/manifest.test.mjs 有漂移守卫）：入口 html → 样式 → 展示端 js → 编辑器 html → viewer parts →
   查看器主程序/增强脚本 → 主进程/预加载；不含第三方 vendor（three.min.js / pako.js / utif.js / fbx-loader.js）。 */
const SOURCE_FILES = [
  'index.html',
  'css/app.css', 'css/viewer.css',
  'js/app.js', 'js/comm.js', 'js/shell.js', 'js/link.js', 'js/state/map-nav.js', 'js/state/data-snapshot.js', 'js/state/camera-motion.js', 'js/state/map-engine.js', 'js/state/detail-view.js', 'js/state/viewer-host.js',
  '管道程序化建模工具.html',
  'viewer.html',
  'viewer/parts/geo-basic.js', 'viewer/parts/geo-path.js',
  'viewer/parts/geo-vessel.js', 'viewer/parts/geo-ladder.js',
  'viewer/state/station-machine.js',
  'viewer/state/viewer-diag.js', 'viewer/state/viewer-bridge.js',
  'viewer/vendor/meshopt_decoder.js', 'viewer/vendor/GLTFLoader.js',
  'viewer/pf-app.js',
  'viewer/sky.js', 'viewer/ui-v1.js', 'viewer/ui-v2.js', 'viewer/ui-v3.js',
  'viewer/shot-mode.js', 'viewer/audit-mode.js',
  'desktop/main.js', 'desktop/device-link.js', 'desktop/preload.js', 'desktop/diag-export.js'
];
let buildInfoCache = null;

function computeSourceHash(root) {
  const h = crypto.createHash('sha256');
  for (const rel of SOURCE_FILES) {
    let buf;
    try { buf = fs.readFileSync(path.join(root, rel)); } catch (e) { buf = Buffer.alloc(0); }
    h.update(rel + '\0');
    h.update(buf);
    h.update('\0');
  }
  return h.digest('hex');
}

function readVersionFile() {
  try {
    const file = path.join(path.dirname(process.execPath), 'VERSION.txt');
    const txt = fs.readFileSync(file, 'utf8');
    const out = {};
    for (const line of txt.split(/\r?\n/)) {
      const i = line.indexOf('=');
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    return out;
  } catch (e) { return null; }
}

function collectBuildInfo() {
  const pkgPath = path.join(APP_ROOT, 'package.json');
  let pkgVersion = '';
  let pkgMtime = '';
  try { pkgVersion = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || ''; } catch (e) {}
  try { pkgMtime = new Date(fs.statSync(pkgPath).mtimeMs).toISOString(); } catch (e) {}
  const vf = app.isPackaged ? readVersionFile() : null;
  const version = (vf && vf.version) || app.getVersion() || pkgVersion || '0.0.0';
  const buildTime = (vf && vf.buildTime) || (app.isPackaged ? 'unknown' : (pkgMtime || 'dev'));
  let commit = (vf && vf.commit) || '';
  if (!commit) {
    if (app.isPackaged) commit = 'unknown';
    else {
      try {
        commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
          cwd: APP_ROOT, timeout: 2000, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
        }).trim() || 'dev';
      } catch (e) { commit = 'dev'; }
    }
  }
  let sourceHash = (vf && vf.sourceHash) || '';
  if (!sourceHash) sourceHash = app.isPackaged ? 'unknown' : computeSourceHash(APP_ROOT);
  return { version, buildTime, commit, sourceHash };
}

function getBuildInfo() {
  if (!buildInfoCache) buildInfoCache = collectBuildInfo();
  return Object.assign({}, buildInfoCache);
}

/* ---------------- Content 资源清单状态（供关于面板显示） ---------------- */
function readContentInfo() {
  const info = { dir: DATA_DIR || '', manifestOk: false, schemaVersion: null, stations: [], missing: [] };
  try {
    const raw = fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf8');
    const m = JSON.parse(raw);
    if (m && typeof m === 'object' && (m.schemaVersion === 1 || m.schemaVersion === 2) && Array.isArray(m.stations)) {
      info.manifestOk = true;
      info.schemaVersion = m.schemaVersion;
      info.stations = m.stations.map(s => ({ code: String((s && s.code) || ''), complete: !!(s && s.complete) }));
      info.missing = info.stations.filter(s => !s.complete).map(s => s.code);
    } else if (m && m.schemaVersion != null) {
      info.schemaVersion = m.schemaVersion;
    }
  } catch (e) {}
  return info;
}

/* ---------------- 渲染进程错误上报：最近 50 条内存摘要 + 写日志 ---------------- */
const MAX_REPORT_FIELD = 2048;
const MAX_REPORT_TOTAL = 8192;
const MAX_RECENT_ERRORS = 50;
const recentErrors = [];

function clipField(v, max) {
  if (v == null) return '';
  return String(v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
}

function normalizeReport(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const level = payload.level === 'warn' || payload.level === 'info' ? payload.level : 'error';
  const msg = clipField(payload.message != null ? payload.message : payload.msg, MAX_REPORT_FIELD);
  const stack = clipField(payload.stack, MAX_REPORT_FIELD);
  let source = clipField(payload.source, MAX_REPORT_FIELD);
  if (payload.line != null || payload.col != null) {
    const loc = ':' + clipField(payload.line, 12) + ':' + clipField(payload.col, 12);
    source = (source + loc).slice(0, MAX_REPORT_FIELD);
  }
  const entry = { ts: Date.now(), level, msg: msg || '(空错误信息)', source, stack };
  if (JSON.stringify(entry).length > MAX_REPORT_TOTAL) {
    entry.stack = entry.stack.slice(0, 1024);
    entry.msg = entry.msg.slice(0, 1024);
    entry.source = entry.source.slice(0, 512);
  }
  return entry;
}

ipcMain.on('app:report-error', (event, payload) => {
  try {
    if (!isTrustedSender(event)) return;
    const entry = normalizeReport(payload);
    if (!entry) return;
    recentErrors.push(entry);
    while (recentErrors.length > MAX_RECENT_ERRORS) recentErrors.shift();
    const lvl = entry.level === 'error' ? 'error' : entry.level;
    log(lvl, '[renderer] level=' + entry.level + ' msg=' + entry.msg + (entry.source ? ' source=' + entry.source : ''));
    if (entry.stack) log(lvl, '[renderer] stack=' + entry.stack);
  } catch (e) { /* 上报失败不影响主进程 */ }
});

function createWindow() {
  resetCrashState();
  const saved = loadWindowState();
  const winOpts = {
    width: saved ? saved.width : 1480,
    height: saved ? saved.height : 920,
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
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: true,
      // 三维查看器用 <webview> 承载：独立 renderer 进程，切站重建不阻塞地图主线程
      webviewTag: true
    }
  };
  if (saved && saved.x != null && saved.y != null) { winOpts.x = saved.x; winOpts.y = saved.y; }
  win = new BrowserWindow(winOpts);

  const wc = win.webContents;

  win.once('ready-to-show', () => {
    log('info', 'ready-to-show');
    if (saved && saved.maximized) { try { win.maximize(); } catch (e) {} }
    win.show();
  });

  let boundsTimer = null;
  const scheduleSaveBounds = () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => { boundsTimer = null; saveWindowState(); }, 400);
  };
  win.on('resize', scheduleSaveBounds);
  win.on('move', scheduleSaveBounds);
  win.on('maximize', () => { if (win) win.webContents.send('win:maximized', true); });
  win.on('unmaximize', () => { if (win) win.webContents.send('win:maximized', false); });
  win.on('close', () => { if (boundsTimer) { clearTimeout(boundsTimer); boundsTimer = null; } saveWindowState(); });
  win.on('closed', () => {
    log('info', 'window closed');
    if (crashReloadTimer) { clearTimeout(crashReloadTimer); crashReloadTimer = null; }
    win = null;
  });
  win.on('unresponsive', () => log('warn', 'unresponsive'));

  // 加载失败：记录后忽略 -3（取消），主框架失败重试一次，二次失败加载崩溃提示页
  let failRetried = false;
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (code === -3) return;
    log('warn', 'did-fail-load code=' + code + ' desc=' + desc + ' url=' + url + ' main=' + isMainFrame);
    if (isMainFrame === false) return;
    if (failRetried) {
      log('error', 'did-fail-load 二次失败，加载崩溃提示页');
      loadCrashPage();
      return;
    }
    failRetried = true;
    setTimeout(() => {
      if (!win || win.isDestroyed() || crashFallback) return;
      log('warn', 'did-fail-load 重试一次加载：' + (url || 'index.html'));
      try {
        const p = (url && /^file:/i.test(url))
          ? win.loadURL(url)
          : win.loadFile(path.join(APP_ROOT, 'index.html'));
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (e) { log('error', 'retry load failed: ' + e.message); }
    }, 500);
  });

  wc.on('did-finish-load', () => {
    failRetried = false;
    let url = '';
    try { url = wc.getURL() || ''; } catch (e) {}
    if (crashFallback && /index\.html(\?|#|$)/i.test(url)) {
      // 用户从崩溃提示页手动点「重试」成功回来：重置自动恢复预算
      crashFallback = false;
      crashTimes = [];
      saveCrashState();
      log('info', 'manual retry from crash page: crash budget reset');
    }
    if (recoveredPending) {
      const payload = recoveredPending;
      recoveredPending = null;
      try { wc.send('app:recovered', payload); } catch (e) {}
      log('info', 'renderer recovered, attempts=' + payload.attempts);
    }
  });

  wc.on('render-process-gone', (_e, details) => {
    const reason = details && details.reason ? details.reason : 'unknown';
    const exitCode = details && details.exitCode != null ? details.exitCode : '';
    log('error', 'render-process-gone reason=' + reason + ' exitCode=' + exitCode);
    if (reason === 'clean-exit') return;
    handleRendererCrash();
  });

  // 新窗口请求一律拒绝并记录（离线监控台不需要外部浏览器/子窗口）
  wc.setWindowOpenHandler(({ url }) => {
    log('warn', '[security] 拦截新窗口请求：' + String(url || '').slice(0, 200));
    return { action: 'deny' };
  });

  win.loadFile(path.join(APP_ROOT, 'index.html'));
  if (!app.isPackaged && process.argv.includes('--devtools')) wc.openDevTools({ mode: 'detach' });
}

/* ---------------- 窗口控制 ---------------- */
ipcMain.handle('win:minimize', (event) => { if (!isTrustedSender(event)) return; if (win) win.minimize(); });
ipcMain.handle('win:maximize', (event) => {
  if (!isTrustedSender(event)) return false;
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
  return win.isMaximized();
});
ipcMain.handle('win:close', (event) => { if (!isTrustedSender(event)) return; if (win) win.close(); });
ipcMain.handle('win:isMaximized', (event) => isTrustedSender(event) ? !!(win && win.isMaximized()) : false);

/* ---------------- 设备链路（IPC 参数校验 + 调用方校验） ---------------- */
function clampNum(v, min, max, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}
const CTRL_CHARS = /[\u0000-\u001f\u007f]/;

function validateConnectCfg(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '非法参数' };
  const mode = raw.mode === 'sim' ? 'sim' : raw.mode === 'tcp' ? 'tcp' : '';
  if (!mode) return { error: '非法参数：mode 仅支持 sim / tcp' };
  const protocol = raw.protocol == null ? 'line' : raw.protocol;
  if (protocol !== 'line' && protocol !== 'raw') return { error: '非法参数：protocol 仅支持 line / raw' };
  const cfg = {
    mode,
    protocol,
    timeoutMs: clampNum(raw.timeoutMs, 200, 60000, 2000),
    connectTimeoutMs: clampNum(raw.connectTimeoutMs, 200, 60000, 5000),
    autoReconnect: raw.autoReconnect !== false,
    reconnectDelayMs: clampNum(raw.reconnectDelayMs, 50, 60000, 1000),
    maxReconnectDelayMs: clampNum(raw.maxReconnectDelayMs, 50, 60000, 10000),
    host: '',
    port: 0
  };
  if (mode === 'tcp') {
    const host = typeof raw.host === 'string' ? raw.host.trim() : '';
    if (!host || host.length > 255 || CTRL_CHARS.test(host)) return { error: '非法参数：设备地址无效' };
    const port = Number(raw.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: '非法参数：端口需为 1–65535 的整数' };
    cfg.host = host;
    cfg.port = port;
  }
  return { cfg };
}

ipcMain.handle('device:connect', (event, raw) => {
  if (!isTrustedSender(event)) return { ok: false, error: '非法调用' };
  const v = validateConnectCfg(raw);
  if (v.error) return { ok: false, error: v.error };
  return link.connect(v.cfg);
});
ipcMain.handle('device:disconnect', (event) => {
  if (!isTrustedSender(event)) return { ok: false, error: '非法调用' };
  link.disconnect();
  return { ok: true };
});
ipcMain.handle('device:send', (event, payload) => {
  if (!isTrustedSender(event)) return { ok: false, error: '非法调用' };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, error: '非法参数' };
  const protocol = payload.protocol == null ? 'line' : payload.protocol;
  if (protocol !== 'line' && protocol !== 'raw') return { ok: false, error: '非法参数：protocol 仅支持 line / raw' };
  if (payload.data != null && typeof payload.data !== 'string' && typeof payload.data !== 'number') {
    return { ok: false, error: '非法参数：data 需为字符串' };
  }
  const data = payload.data == null ? '' : String(payload.data);
  if (Buffer.byteLength(data, 'utf8') > 64 * 1024) return { ok: false, error: '非法参数：报文超过 64 KB 上限' };
  const timeoutMs = clampNum(payload.timeoutMs, 200, 60000, 2000);
  return link.send({ data, protocol, timeoutMs });
});
ipcMain.handle('device:getState', (event) => {
  if (!isTrustedSender(event)) return { status: 'disconnected', mode: '', target: '', detail: '非法调用' };
  return link.getState();
});
ipcMain.handle('app:version', (event) => isTrustedSender(event) ? app.getVersion() : '');
ipcMain.handle('app:dataDir', (event) => isTrustedSender(event) ? DATA_DIR : '');

/* ---------------- 应用信息（关于面板） ---------------- */
ipcMain.handle('app:info', (event) => {
  if (!isTrustedSender(event)) return null;
  const b = getBuildInfo();
  return {
    version: b.version,
    buildTime: b.buildTime,
    commit: b.commit,
    sourceHash: b.sourceHash,
    electron: process.versions.electron || '',
    chrome: process.versions.chrome || '',
    node: process.versions.node || '',
    dataDir: DATA_DIR,
    logDir: logDir(),
    content: readContentInfo(),
    recentErrors: recentErrors.map(e => ({ ts: e.ts, level: e.level, msg: e.msg, source: e.source }))
  };
});

/* ---------------- 诊断包导出（S-02 链路面板）----------------
   边界（硬约束）：
     · 调用方必须是本项目 file:// 页面（复用 isTrustedSender）
     · payload 只收对象，写盘内容（UTF-8）≤ 512KB；任何异常都转成 {ok:false,error}，不抛出
     · 文件名与目录**全部由主进程生成**（userData/logs/diag-YYYYMMDD-HHMMSS.json，同名加 -N 后缀），
       绝不接受渲染侧传入的路径 / 文件名（纯逻辑在 ./diag-export.js）
     · 主日志只记文件名与字节数，**不记 payload 内容**（诊断包可能含链路/设备信息） ---------------- */
ipcMain.handle('app:export-diag', (event, payload) => {
  try {
    if (!isTrustedSender(event)) return { ok: false, error: '非法调用' };
    let s = serializeDiag(payload);
    if (s.ok) {
      const enriched = Object.assign({}, payload, {
        mainLogTail: readMainLogTail(48 * 1024),
        process: {
          pid: process.pid,
          uptimeSec: Math.round(process.uptime()),
          rssMB: Math.round(process.memoryUsage().rss / 1048576),
          electron: process.versions.electron,
          chrome: process.versions.chrome,
          node: process.versions.node,
          platform: process.platform
        }
      });
      const s2 = serializeDiag(enriched);
      if (s2.ok) s = s2;
    }
    if (!s.ok) return { ok: false, error: s.error };
    const dir = logDir();
    if (!dir) return { ok: false, error: '日志目录不可用，无法写入诊断包' };
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
    const w = writeDiagFile(dir, s.body, new Date());
    if (!w.ok) return { ok: false, error: w.error };
    log('info', '[diag] exported file=' + w.name + ' bytes=' + s.bytes);
    return { ok: true, path: w.path };
  } catch (e) {
    try { log('error', '[diag] export failed: ' + (e && e.message ? e.message : String(e))); } catch (e2) {}
    return { ok: false, error: '导出诊断包失败' };
  }
});

/* ---------------- 安全基线（所有 webContents，含 webview guest） ---------------- */
app.on('web-contents-created', (_e, contents) => {
  // webview 白名单：只允许承载本项目查看器页，preload 只能是 desktop/viewer-preload.js
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    try {
      const p = params || {};
      const src = p.src != null ? p.src : (p.attributes && p.attributes.src) || '';
      const preload = webPreferences && webPreferences.preload;
      if (!isAllowedViewerSrc(src) || !isAllowedViewerPreload(preload)) {
        log('warn', '[security] 拦截 webview：src=' + String(src).slice(0, 200) + ' preload=' + String(preload || '').slice(0, 200));
        event.preventDefault();
        return;
      }
      // 强制安全基线，不信任 <webview> 标签属性
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.allowRunningInsecureContent = false;
      webPreferences.experimentalFeatures = false;
      // 进站俯冲期间查看器被地图层遮挡，仍需在后台推进预热/全息转场 rAF，避免首帧被节流到 1fps
      webPreferences.backgroundThrottling = false;
    } catch (err) {
      try { event.preventDefault(); } catch (e2) {}
    }
  });

  // 导航白名单：只允许本项目目录下的 file:// 页面（loadURL/loadFile/reload 等程序化导航不触发本事件）
  contents.on('will-navigate', (event, url) => {
    if (!isProjectFileUrl(url)) {
      log('warn', '[security] 拦截导航：' + String(url).slice(0, 200));
      event.preventDefault();
    }
  });

  // 打包版屏蔽调试入口（F12 / Ctrl+Shift+I / 刷新 / 查看源码）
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

/* ---------------- 权限：默认拒绝，只放行本项目页面的 fullscreen（F 键全屏） ---------------- */
function setupPermissions() {
  try {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
      let ok = false;
      try {
        const url = (details && details.requestingUrl) ||
          (webContents && typeof webContents.getURL === 'function' ? webContents.getURL() : '');
        ok = permission === 'fullscreen' && isProjectFileUrl(url);
      } catch (e) { ok = false; }
      if (!ok) {
        const from = details && details.requestingUrl ? details.requestingUrl : '';
        log('warn', '[security] 权限请求已拒绝：' + permission + ' from ' + String(from).slice(0, 200));
      }
      try { callback(ok); } catch (e) {}
    });
    ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
      if (permission !== 'fullscreen') return false;
      try {
        if (webContents && typeof webContents.getURL === 'function' && isProjectFileUrl(webContents.getURL())) return true;
        return isProjectFileUrl(requestingOrigin);
      } catch (e) { return false; }
    });
  } catch (e) { log('error', 'setupPermissions failed: ' + e.message); }
}

/* ---------------- 启动 ---------------- */
app.whenReady().then(() => {
  app.setAppUserModelId('com.gastwin.console');
  DATA_DIR = resolveDataDir();
  registerDataProtocol();
  setupPermissions();
  const b = getBuildInfo();
  log('info', 'app ready version=' + b.version + ' packaged=' + app.isPackaged +
    ' electron=' + process.versions.electron + ' chrome=' + process.versions.chrome +
    ' node=' + process.versions.node);
  log('info', 'dataDir=' + DATA_DIR);
  log('info', 'logDir=' + logDir());
  Menu.setApplicationMenu(null);
  createWindow();
  if (SMOKE) runSmokeTest();
  if (DETAIL_TEST) runDetailTest();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('child-process-gone', (_e, details) => {
  try {
    const d = details || {};
    log('error', 'child-process-gone type=' + d.type + ' reason=' + d.reason + ' exitCode=' + d.exitCode);
  } catch (e) {}
});
process.on('uncaughtException', (err) => {
  try { log('error', 'uncaughtException: ' + (err && err.stack ? err.stack : String(err))); } catch (e) {}
});
process.on('unhandledRejection', (reason) => {
  try { log('error', 'unhandledRejection: ' + (reason && reason.stack ? reason.stack : String(reason))); } catch (e) {}
});

app.on('window-all-closed', () => {
  log('info', 'window-all-closed');
  link.disconnect(true);
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => {
  quitting = true;
  log('info', 'before-quit');
  link.disconnect(true);
});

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
        // 诊断包真机 IPC 往返（S-02）：渲染端调 dt.app.exportDiag → 主进程写盘；结果由主进程侧校验
        r.diag = await (async () => { try { return await window.dt.app.exportDiag({ smoke: true, marker: 'SMOKE_DIAG', ts: 'fixed' }); } catch (e) { return { ok: false, error: e.message }; } })();
        return r;
      })()`);
      // 诊断包原始返回含绝对路径，不进 SMOKE_RESULT：先取出 diagRes，再改写到浅拷贝上删掉 diag。
      // 注意：out.checks 不能是 res 的同一引用（delete out.checks.diag 会连带删掉 res.diag，
      // 曾因此让 smoke 误报「exportDiag 未返回 path」）。
      const diagRes = res.diag || {};
      out.checks = Object.assign({}, res);
      delete out.checks.diag;
      // 诊断包落盘校验：{ok:true, path} → 路径在 logDir()（hermetic 临时 userData）、文件名合规、
      // 文件存在且内容可回读（smoke===true / marker==='SMOKE_DIAG'）→ 校验后删除，smoke 不留垃圾文件
      const diagCheck = { ok: false, path: '', verified: false, error: '' };
      let diagPath = '';
      try {
        const dir = logDir();
        if (!diagRes.ok || typeof diagRes.path !== 'string' || !diagRes.path) {
          throw new Error((diagRes && diagRes.error) ? String(diagRes.error) : 'exportDiag 未返回 path');
        }
        diagPath = diagRes.path;
        diagCheck.path = path.basename(diagPath);
        if (!dir || !samePath(path.dirname(diagPath), dir)) {
          throw new Error('导出路径不在日志目录：' + path.dirname(diagPath));
        }
        if (!/^diag-\d{8}-\d{6}(-\d+)?\.json$/.test(path.basename(diagPath))) {
          throw new Error('诊断包文件名不合规：' + path.basename(diagPath));
        }
        if (!fs.existsSync(diagPath)) throw new Error('诊断包未落盘：' + path.basename(diagPath));
        const parsed = JSON.parse(fs.readFileSync(diagPath, 'utf8'));
        if (!parsed || parsed.smoke !== true || parsed.marker !== 'SMOKE_DIAG') {
          throw new Error('诊断包内容不符（smoke/marker）');
        }
        diagCheck.verified = true;
        diagCheck.ok = true;
      } catch (e) {
        diagCheck.error = (e && e.message) ? e.message : String(e);
        out.errors.push('diag: ' + diagCheck.error);
      } finally {
        if (diagPath) { try { fs.rmSync(diagPath, { force: true }); } catch (e2) {} }
      }
      out.checks.diag = diagCheck;
      // 瓦片块数随窗口尺寸/缩放变化，不写死具体值；只要求首屏影像与高程层都已真实解码（> 0）
      const tilesOk = !!(res.perf && res.perf.tiles > 0 && res.perf.hillTiles > 0);
      out.ok = !!(res.desktop && res.hasComm && res.stations === 6 && res.link.status === 'connected' &&
        res.reply && res.reply.ok && res.reply.reply === 'ACK PING' && res.bootDone && res.viewerReady &&
        res.demoLabel && tilesOk && diagCheck.ok && out.errors.length === 0);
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
