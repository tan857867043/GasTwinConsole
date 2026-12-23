# 模块文档 · MOD-DESKTOP（桌面主进程与安全）

> Owner：backend · 最后更新：2026-12-23

## 职责

Electron 主进程壳：创建主窗口、持有设备通讯链路（模拟网关 / TCP 直连）、生产日志与崩溃恢复、安全基线（webview / 导航 / 权限 / IPC 校验）与 IPC 桥暴露；**不负责**渲染端界面逻辑（MOD-RENDERER）与查看器内部（MOD-VIEWER）。

## 入口

- `desktop/main.js`（`package.json` `main`）：主进程入口，窗口 / 链路 / 日志 / 恢复 / 安全 / IPC。
- `desktop/preload.js`：向页面暴露 `window.dt`（`isDesktop` / `platform` / `win.*` / `device.*` / `app.*`）。
- `desktop/viewer-preload.js`：查看器 webview 桥（`__viewerBridge.post` + `pf-viewer-command` → `window.postMessage`）。
- `desktop/device-link.js`：`DeviceLink`（EventEmitter：`state` / `unsolicited`；方法 `connect / disconnect / send / getState`）。

## 文件清单

| 文件 | 说明 |
|---|---|
| `desktop/main.js` | 主进程：窗口、日志、崩溃恢复、安全守卫、IPC、自检（`--smoke-test` / `--detail-test`） |
| `desktop/preload.js` | 渲染进程预加载桥（`dt.win` / `dt.device` / `dt.app`） |
| `desktop/viewer-preload.js` | 查看器 webview 预加载桥 |
| `desktop/device-link.js` | 主进程侧 TCP / 模拟网关链路（分帧、重连、定时器与未决 Promise 归属实例） |
| `desktop/crash.html` | 渲染进程崩溃超阈值后的静态中文提示页（「重试」链接回 `../index.html`，无脚本） |
| `desktop/icon.ico` / `desktop/icon.png` | 窗口 / 构建图标（非代码） |

## 接口契约（IPC，只增不改名）

| 通道 | 方向 | 载荷 / 返回 |
|---|---|---|
| `device:connect` | invoke | 入参对象：`mode ∈ {sim,tcp}`、`protocol ∈ {line,raw}`、`host`（无控制字符，≤255）、`port`（1..65535 整数，仅 tcp 必需）、`timeoutMs/connectTimeoutMs` 钳制 200..60000、`reconnectDelayMs/maxReconnectDelayMs` 钳制 50..60000、`autoReconnect` 布尔；返回 `{ok,error?}` |
| `device:disconnect` | invoke | 返回 `{ok:true}`；清理连接超时 / 重连定时器并以 `{ok:false,error:'连接已取消'}` 结算未决 connect |
| `device:send` | invoke | 入参 `{data, protocol?, timeoutMs?}`，`data` ≤64KB；返回 `{ok, reply?, error?}` |
| `device:getState` | invoke | `{status, mode, target, detail}` |
| `device:event` | main→renderer | `{type:'state', status, mode, target, detail}` 或 `{type:'unsolicited', protocol, text, hex}` |
| `app:version` / `app:dataDir` | invoke | 版本号 / Content 目录 |
| `app:info` | invoke | `{version, buildTime, commit, sourceHash, electron, chrome, node, dataDir, logDir, content:{dir, manifestOk, schemaVersion, stations:[{code,complete}], missing:[code]}, recentErrors:[{ts,level,msg,source}]}` |
| `app:report-error` | send | 渲染端上报 `{message|msg, stack?, source?, level?, line?, col?, ts?}`；单字段截断 2KB、整条 ≤8KB，内存保留最近 50 条 |
| `app:recovered` | main→renderer | 自动恢复完成后（下一次 `did-finish-load`）发送 `{attempts, ts}`，`attempts`=10 分钟窗口内累计异常退出次数（1..3） |
| `win:*` | invoke / 事件 | `minimize / maximize / close / isMaximized / win:maximized`（原有不变） |

调用方校验：`device:connect` / `device:send` / `app:info` / `app:report-error` 要求 `senderFrame.url`（或 `sender.getURL()`）解析后位于项目目录内，否则 `device:*` 返回 `{ok:false,error:'非法调用'}`、`app:info` 返回 `null`。

## 关键设计

### 1. 通讯链路健壮性（C-01 主进程侧）

- **定时器与未决 Promise 归属实例**：`connectTimer` / `connectWaiter` / `reconnectTimer` / `rxTimer` / `simTimers` / `pending` 全部挂在 `DeviceLink` 上；`disconnect()` 清理全部定时器、以 `{ok:false,error:'连接已取消'}` 结算未决 connect、以 `'连接已关闭'` 结算未决 send。
- **socket 身份校验**：所有 socket 事件回调第一行 `if (this.socket !== socket) return;`，被替换 / 取消的旧 socket 不得改 `state` 或 resolve。
- **line 分帧**：按 `\n` 循环切帧（去行尾 `\r`）。有 pending 时首帧即应答，其余行与无 pending 的帧 emit `unsolicited {protocol:'line', text, hex}`；无换行的残包保留 120ms 拼包窗口（沿用原行为，到点仍无 `\n` 则整包视为一帧）；`rxBuffer` 超 64KB 清空并让 pending 以 `{ok:false,error:'接收缓冲超过 64 KB 上限，已清空（未收到完整换行应答）'}` 失败。
- **raw**：首块即应答（`toHex`：大写、空格分隔，如 `4F 4B`）；后续块 / 无 pending 块 emit `unsolicited {protocol:'raw', text, hex}`。
- **自动重连（TCP）**：仅「已建立过连接后意外断开」触发（初始建连失败不重连，用户显式 `connect()/disconnect()` 不重连）。`autoReconnect !== false` 时启用，退避 `min(maxReconnectDelayMs, reconnectDelayMs * 2^n)`，默认 1000ms 起、10000ms 封顶；重连期间 `state.status='connecting'`、`detail` 写明「连接中断，Xs 后重连（第 n 次）」；重连成功重置退避并置 `TCP 已重新连接 <target>`。**不发送任何心跳 / 探测报文**（设备协议未给出心跳帧定义，见《项目总纲》第六节）。
- **默认配置**：`connectTimeoutMs: 5000`、`autoReconnect: true`、`reconnectDelayMs: 1000`、`maxReconnectDelayMs: 10000` 写入 `CFG_DEFAULTS`。

### 2. 可观测性与崩溃恢复（E-01 主进程侧）

- **日志**：`path.join(app.getPath('userData'), 'logs', 'main-YYYY-MM-DD.log')`，行格式 `ISO [pid] [level] msg`（换行压成 ` | `）；单文件超过 5MB 轮转为 `.1`（只留一份）；写失败静默不影响主流程；同时保留 console 输出。启动记录 version / packaged / electron / chrome / node / DATA_DIR / logDir，事件记录 ready-to-show、did-fail-load、render-process-gone、unresponsive、window closed、before-quit、link 状态变化、`[renderer]` 上报。
- **崩溃恢复阈值**：`render-process-gone` 非 `clean-exit` 计入 10 分钟滑动窗口；窗口内 ≤3 次 → 500ms 后 `win.reload()`，下一次 `did-finish-load` 向页面 `send('app:recovered', {attempts, ts})`；>3 次 → 加载 `desktop/crash.html` 且不再自动重启。用户在崩溃页点「重试」成功回到 `index.html` 时重置窗口计数与退避状态。
- **加载失败**：`did-fail-load` 忽略 `-3`（aborted），主框架失败记录后 500ms 重试一次加载（成功加载后复位重试标记）。
- **渲染端错误上报**：`app:report-error` 写 `[renderer] level=<level> msg=<msg> source=<source>`（有 stack 另起一行），并保留最近 50 条摘要供 `app:info.recentErrors`。
- **构建信息**：打包模式读 `path.join(path.dirname(process.execPath), 'VERSION.txt')`；开发模式 `app.getVersion()` + `git rev-parse --short HEAD`（execFileSync，2s 超时，失败 `'dev'`）+ package.json mtime 作为 buildTime + 现场 `sourceHash`。

### 3. 安全基线（E-02）

- **webview 白名单**（`app.on('web-contents-created')` → `will-attach-webview`，开发/打包模式都生效）：`src` 解析（相对地址按 `index.html` 所在目录、允许 query/hash）后必须等于 `APP_ROOT/管道程序化建模工具.html`；`webPreferences.preload` 归一化后必须是 `desktop/viewer-preload.js`；否则 `event.preventDefault()`。通过后强制 `nodeIntegration=false`、`nodeIntegrationInSubFrames=false`、`contextIsolation=true`、`webSecurity=true`、`allowRunningInsecureContent=false`、`experimentalFeatures=false`。
- **导航白名单**：所有 webContents 的 `will-navigate` 只放行解析后位于 `APP_ROOT/` 下的 `file://` URL（程序化 `loadURL/loadFile/reload` 不触发该事件）；`setWindowOpenHandler` 保持只把 `https?://` 交给系统浏览器，其余拒绝。
- **权限**：`session.defaultSession.setPermissionRequestHandler` / `setPermissionCheckHandler` 只放行 `fullscreen` 且来源须为本项目目录（页面 F 键全屏），其余一律拒绝并记日志。
- **打包版调试入口屏蔽**：保持原有 F12 / Ctrl+Shift+I / 刷新 / 右键屏蔽（仅 `app.isPackaged`）。

### 4. 已知风险与收紧条件

| 项 | 现状 | 收紧条件 |
|---|---|---|
| `gt-res://` 的 `Access-Control-Allow-Origin: *` | 保留 `*`（查看器 webview 从 `file://` 跨源 `fetch` 需要）。**已接受风险**：未在真机实测 webview `fetch` 前不冒进收紧，避免破坏查看器加载 | 用 `--detail-test` 实测 `checks.fetchTest`；若 webview 请求带 `Origin: null`，改为仅当 `req.headers.get('origin') === 'null'` 时回 `Access-Control-Allow-Origin: null`，其余 403 |
| `viewer-preload.js` 的 `window.postMessage(data, '*')` | 保留（`file://` 页 origin 为 `null`，无法指定精确 targetOrigin）。**已接受风险**，归前端 / 查看器侧评审 | 改 MessageChannel 或通过 `ipcRenderer` 直投，需 MOD-VIEWER 配合 |
| 崩溃页无本地化/主题切换 | 静态单页（深色），与主界面风格一致 | 无 |
| 未签名安装包 | 见 `docs/modules/build.module.md` 已知限制 | 取得代码签名证书后加签名钩子 |

## 依赖

- `electron` `^45.8.1`：`app / BrowserWindow / ipcMain / Menu / shell / protocol / session`
- Node 内置：`path / fs / crypto / child_process / net / events / url / os`（仅 selftest 用 `os`）
- 模块依赖：`./device-link`；被 MOD-RENDERER 通过 `window.dt`（preload 契约）消费

## 影响面

- 改 `desktop/preload.js` 的暴露面 → 影响 `js/comm.js`（`dt.device`）、`js/app.js` / `js/shell.js`（`dt.win` / `dt.app`）。
- 改 `device:event` / `device:*` 契约 → 影响 `js/comm.js`、`js/link.js`。
- 改 `will-attach-webview` / `will-navigate` / 权限策略 → 影响查看器 webview 加载（`js/app.js` `bootViewer`）与 F 键全屏。
- 改 `desktop/main.js` 自检分支 → 影响 `tools/verify_all.mjs`（`npm run verify` 的 smoke / detail）。

## 验收点

1. `node tools/check_static.mjs` PASS（含 `desktop/*.js` 语法）。
2. `node --test` 全绿（`test/device-link.test.mjs` 覆盖建连超时 / 连接中取消 / 旧 socket 守卫 / line 分帧 / 拼包 / 64KB 上限 / raw / unsolicited / 自动重连退避 / 手动断开不重连 / sim）。
3. `--smoke-test`：`ok:true`（链路 connected、ACK PING、6 站、查看器就绪）。
4. `--detail-test`：`ok:true`（webview 隔离、进站/切站无长任务、`fetchTest` 证明 `gt-res` fetch 可用）。
5. 启动后 `userData/logs/main-YYYY-MM-DD.log` 存在且含启动信息 / ready-to-show / before-quit 行。
6. 手动验证：杀渲染进程 ≤3 次自动 reload 并收到 `app:recovered`；第 4 次起显示 `desktop/crash.html`，点「重试」恢复。
7. 安全：注入非白名单 `<webview>` / `location.href='https://…'` 被拦截并写日志；`device:connect` 传非法参数返回中文错误。

## 变更记录

| 日期 | 变更 | 说明 |
|---|---|---|
| 2026-12-23 | 建立本模块文档；C-01 主进程侧（device-link 重写：定时器/未决 Promise 入实例、socket 身份守卫、line 按 `\n` 分帧 + 64KB 上限、raw 首块应答、unsolicited 统一载荷、TCP 指数退避自动重连、默认配置补齐）；E-01 主进程侧（生产日志按天+5MB 轮转、启动信息、崩溃恢复 3 次阈值 + crash.html、did-fail-load 重试、app:report-error、app:info、preload 增 info/reportError/onRecovered、unsolicited 转发）；E-02（will-attach-webview 白名单、导航白名单、权限只放行 fullscreen、device IPC 参数与调用方校验；`gt-res` ACAO 保留 `*` 记为已接受风险） | backend |
