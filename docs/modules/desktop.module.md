# 模块文档 · MOD-DESKTOP（桌面主进程与安全）

> Owner：backend · 最后更新：2026-12-23

## 职责

Electron 主进程壳：创建主窗口、持有设备通讯链路（模拟网关 / TCP 直连）、生产日志与崩溃恢复、安全基线（webview / 导航 / 权限 / IPC 校验）与 IPC 桥暴露；**不负责**渲染端界面逻辑（MOD-RENDERER）与查看器内部（MOD-VIEWER）。

## 入口

- `desktop/main.js`（`package.json` `main`）：主进程入口，窗口 / 链路 / 日志 / 恢复 / 安全 / IPC。
- `desktop/preload.js`：向页面暴露 `window.dt`（`isDesktop` / `platform` / `win.*` / `device.*` / `app.*`）。
- `desktop/viewer-preload.js`：查看器 webview 桥（`__viewerBridge.post` + `pf-viewer-command` → `window.postMessage`）。
- `desktop/device-link.js`：`DeviceLink`（EventEmitter：`state` / `unsolicited`；方法 `connect / disconnect / send / getState`）。
- `desktop/diag-export.js`：诊断包导出的纯逻辑（对象校验 / 512KB 上限 / 美化降级 / 文件名与去重 / 独占写入 `wx`），被 `main.js` 与 `test/diag-export.test.mjs`、`test/ipc-export-diag.test.mjs` 共用。

## 文件清单

| 文件 | 说明 |
|---|---|
| `desktop/main.js` | 主进程：窗口、日志、崩溃恢复、安全守卫、IPC、自检（`--smoke-test` / `--detail-test`） |
| `desktop/preload.js` | 渲染进程预加载桥（`dt.win` / `dt.device` / `dt.app`） |
| `desktop/viewer-preload.js` | 查看器 webview 预加载桥 |
| `desktop/device-link.js` | 主进程侧 TCP / 模拟网关链路（分帧、重连、定时器与未决 Promise 归属实例） |
| `desktop/diag-export.js` | 诊断包导出纯逻辑：`serializeDiag`（对象校验 / 512KB / 美化降级）、`formatDiagStamp`、`diagFileName`、`writeDiagFile`（`wx` 独占 + 后缀去重） |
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
| `app:export-diag` | invoke | 诊断包导出（`dt.app.exportDiag(payload)`）。入参 `payload` 必须是对象（非 null / 非数组），`JSON.stringify` 后 UTF-8 ≤ 512KB；文件名与目录**由主进程生成**：`<userData>/logs/diag-YYYYMMDD-HHMMSS.json`（同秒重复加 `-1`/`-2` 后缀，`wx` 独占不覆盖）。返回 `{ok:true, path}`（绝对路径）或 `{ok:false, error}`；任何失败都不抛出 |
| `app:recovered` | main→renderer | 自动恢复完成后（下一次 `did-finish-load`）发送 `{attempts, ts}`，`attempts`=10 分钟窗口内累计异常退出次数（1..3） |
| `win:*` | invoke / 事件 | `minimize / maximize / close / isMaximized / win:maximized`（原有不变） |

调用方校验（`isTrustedSender`）：`device:connect` / `device:send` / `app:info` / `app:report-error` / `app:export-diag` 要求 `senderFrame.url`（或 `sender.getURL()`）解析后位于项目目录内，否则 `device:*` 与 `app:export-diag` 返回 `{ok:false,error:'非法调用'}`、`app:info` 返回 `null`、`app:report-error` 直接丢弃。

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
- **构建信息**：打包模式读 `path.join(path.dirname(process.execPath), 'VERSION.txt')`；开发模式 `app.getVersion()` + `git rev-parse --short HEAD`（execFileSync，2s 超时，失败 `'dev'`）+ package.json mtime 作为 buildTime + 现场 `sourceHash`。`sourceHash` 覆盖 `SOURCE_FILES` 固定 **32 个第一方运行时源文件**（含 `js/state/map-nav.js`、`js/state/data-snapshot.js`、`js/state/camera-motion.js`、`js/state/map-engine.js`、`js/tiles/scheduler.js`、`viewer/state/station-machine.js`、`viewer/state/viewer-diag.js`、`viewer/vendor/{meshopt_decoder,GLTFLoader}.js`）（`index.html`、`css/app.css`、`css/viewer.css`、`js/{app,comm,shell,link}.js`、`管道程序化建模工具.html`、`viewer.html`、`viewer/parts/geo-{basic,path,vessel,ladder}.js`、`viewer/pf-app.js`、`viewer/{sky,ui-v1,ui-v2,ui-v3,shot-mode,audit-mode}.js`、`desktop/{main,device-link,preload,diag-export}.js`；不含第三方 vendor `three.min.js`/`pako.js`/`utif.js`/`fbx-loader.js`），顺序与 `tools/gen_content_manifest.mjs` 的 `SOURCE_FILES` 逐项一致（`test/manifest.test.mjs` 漂移守卫 + 覆盖面口径断言）；读不到的文件按空内容参与，不抛异常。

### 3. 安全基线（E-02）

- **webview 白名单**（`app.on('web-contents-created')` → `will-attach-webview`，开发/打包模式都生效）：`src` 解析（相对地址按 `index.html` 所在目录、允许 query/hash）后必须等于 `APP_ROOT/viewer.html`；`webPreferences.preload` 归一化后必须是 `desktop/viewer-preload.js`；否则 `event.preventDefault()`。通过后强制 `nodeIntegration=false`、`nodeIntegrationInSubFrames=false`、`contextIsolation=true`、`webSecurity=true`、`allowRunningInsecureContent=false`、`experimentalFeatures=false`。
- **导航白名单**：所有 webContents 的 `will-navigate` 只放行解析后位于 `APP_ROOT/` 下的 `file://` URL（程序化 `loadURL/loadFile/reload` 不触发该事件）；`setWindowOpenHandler` 保持只把 `https?://` 交给系统浏览器，其余拒绝。
- **权限**：`session.defaultSession.setPermissionRequestHandler` / `setPermissionCheckHandler` 只放行 `fullscreen` 且来源须为本项目目录（页面 F 键全屏），其余一律拒绝并记日志。
- **打包版调试入口屏蔽**：保持原有 F12 / Ctrl+Shift+I / 刷新 / 右键屏蔽（仅 `app.isPackaged`）。

### 4. 诊断包导出（S-02 链路面板，`app:export-diag`）

- **调用方**：沿用 `isTrustedSender`，非本项目 `file://` 页面返回 `{ok:false,error:'非法调用'}`。
- **入参校验**：只收对象（`null` / 数组 / 字符串等一律 `{ok:false,error:'非法参数：诊断数据需为对象'}`）；`JSON.stringify` 失败（循环引用、BigInt 等）返回「无法序列化」；紧凑 JSON 的 UTF-8 字节数 > 512KB 返回「超过 512 KB 上限」，均不落盘。
- **写盘格式**：默认 `JSON.stringify(payload, null, 2)`；美化后超 512KB 则退回紧凑 JSON（写盘体积恒 ≤ 512KB）。
- **文件名与目录全部主进程生成**：`path.join(logDir(), 'diag-YYYYMMDD-HHMMSS.json')`（本机时区时间），同秒重复写入时 `-1`/`-2`… 递增后缀（最多 100），用 `flag:'wx'` 独占创建，绝不覆盖既有诊断包；渲染侧传入的 `filename`/`path` 字段只当普通数据处理，不参与路径拼接。
- **失败路径**：目录不可用 / 写入失败 / 同名过多均返回 `{ok:false,error}`，最外层 `try/catch` 兜底，不向 IPC 抛异常。
- **日志边界**：主日志只写 `[diag] exported file=<basename> bytes=<n>`，**不写 payload 内容**（可能含链路/设备信息）。
- **smoke 实证（真机 IPC 往返）**：`--smoke-test` 在渲染端调 `dt.app.exportDiag({smoke:true, marker:'SMOKE_DIAG', ts:'fixed'})`，主进程侧校验 `{ok:true, path}`、`path.dirname` 等于 `logDir()`（hermetic 临时 userData）、basename 合 `diag-YYYYMMDD-HHMMSS(-n)?.json`、文件存在、回读 JSON `smoke===true && marker==='SMOKE_DIAG'`；校验后 `fs.rmSync` 删除临时诊断包（smoke 不留垃圾），摘要写入 `checks.diag = {ok, path(basename), verified, error}` 并参与 `out.ok`，失败同时入 `out.errors`（`diag: …`）使 smoke 变红。渲染端原始返回含绝对路径，已从 `checks` 中删除（只留 basename）——`out.checks` 是 `res` 的**浅拷贝**，且先取出 `res.diag` 再 `delete out.checks.diag`，避免连带删掉 `res.diag`（曾因此误报「exportDiag 未返回 path」）。

### 5. 已知风险与收紧条件

| 项 | 现状 | 收紧条件 |
|---|---|---|
| `gt-res://` 的 `Access-Control-Allow-Origin: *` | 保留 `*`（查看器 webview 从 `file://` 跨源 `fetch` 需要）。**已接受风险**：未在真机实测 webview `fetch` 前不冒进收紧，避免破坏查看器加载 | 用 `--detail-test` 实测 `checks.fetchTest`；若 webview 请求带 `Origin: null`，改为仅当 `req.headers.get('origin') === 'null'` 时回 `Access-Control-Allow-Origin: null`，其余 403 |
| `viewer-preload.js` 的 `window.postMessage(data, '*')` | 保留（`file://` 页 origin 为 `null`，无法指定精确 targetOrigin）。**已接受风险**，归前端 / 查看器侧评审 | 改 MessageChannel 或通过 `ipcRenderer` 直投，需 MOD-VIEWER 配合 |
| 崩溃页无本地化/主题切换 | 静态单页（深色），与主界面风格一致 | 无 |
| 未签名安装包 | 见 `docs/modules/build.module.md` 已知限制 | 取得代码签名证书后加签名钩子 |

## 依赖

- `electron` `^45.8.1`：`app / BrowserWindow / ipcMain / Menu / shell / protocol / session`
- Node 内置：`path / fs / crypto / child_process / net / events / url / os`（仅 selftest 用 `os`）
- 模块依赖：`./device-link`、`./diag-export`；被 MOD-RENDERER 通过 `window.dt`（preload 契约）消费

## 影响面

- 改 `desktop/preload.js` 的暴露面 → 影响 `js/comm.js`（`dt.device`）、`js/app.js` / `js/shell.js`（`dt.win` / `dt.app`）。
- 改 `device:event` / `device:*` 契约 → 影响 `js/comm.js`、`js/link.js`。
- 改 `app:export-diag` 契约（通道名 / `{ok, path|error}` 形状 / 512KB 上限）→ 影响 `js/link.js` 的诊断包导出（S-02）；`path` 落在 `userData/logs/diag-*.json`。
- 改 `will-attach-webview` / `will-navigate` / 权限策略 → 影响查看器 webview 加载（`js/app.js` `bootViewer`）与 F 键全屏。
- 改 `desktop/main.js` 自检分支 → 影响 `tools/verify_all.mjs`（`npm run verify` 的 smoke / detail）。

## 验收点

1. `node tools/check_static.mjs` PASS（含 `desktop/*.js` 语法）。
2. `node --test` 全绿（`test/device-link.test.mjs` 覆盖建连超时 / 连接中取消 / 旧 socket 守卫 / line 分帧 / 拼包 / 64KB 上限 / raw / unsolicited / 自动重连退避 / 手动断开不重连 / sim；`test/diag-export.test.mjs` 覆盖对象校验 / 512KB 上限 / 不可序列化 / 美化降级 / 时间戳与去重后缀 / 独占写不覆盖；`test/ipc-export-diag.test.mjs` 用 electron stub 直接调用真实 `app:export-diag` 处理函数，覆盖通道名一致 / 调用方校验 / 参数校验 / 上限 / 落盘文件名与路径 / 主日志不含 payload）。
3. `--smoke-test`：`ok:true`（链路 connected、ACK PING、6 站、查看器就绪、**诊断包 IPC 往返 `checks.diag.ok === true`**，且 smoke 运行后 `logs/` 内不残留 `diag-*.json`）。
4. `--detail-test`：`ok:true`（webview 隔离、进站/切站无长任务、`fetchTest` 证明 `gt-res` fetch 可用）。
5. 启动后 `userData/logs/main-YYYY-MM-DD.log` 存在且含启动信息 / ready-to-show / before-quit 行。
6. 手动验证：杀渲染进程 ≤3 次自动 reload 并收到 `app:recovered`；第 4 次起显示 `desktop/crash.html`，点「重试」恢复。
7. 安全：注入非白名单 `<webview>` / `location.href='https://…'` 被拦截并写日志；`device:connect` 传非法参数返回中文错误。
8. 诊断包（S-02）：`dt.app.exportDiag(payload)` 返回 `{ok:true, path}` 且 `<userData>/logs/diag-YYYYMMDD-HHMMSS.json` 存在可解析；传非对象 / 超 512KB 返回 `{ok:false,error}` 且不产生文件；传入 `{path:'C:/Windows/x.json'}` 也只按数据保存（文件名仍由主进程生成）。

## 变更记录

| 日期 | 变更 | 说明 |
|---|---|---|
| 2026-12-23 | **修 smoke 误红**：`runSmokeTest()` 里 `out.checks = res` 与 `res` 同引用，`delete out.checks.diag` 连带删掉了 `res.diag`，导致诊断包往返实际成功（主日志有 `[diag] exported …`）却报「exportDiag 未返回 path」。改为先 `const diagRes = res.diag || {}`，再 `out.checks = Object.assign({}, res)` 后 `delete out.checks.diag`（浅拷贝 + 提前取值，双保险）；未改其它语义；`node --test` 64/64 | backend |
| 2026-12-23 | smoke 自检新增**诊断包真机 IPC 往返**：`runSmokeTest()` 渲染端调 `dt.app.exportDiag({smoke:true, marker:'SMOKE_DIAG', ts:'fixed'})`，主进程校验 `{ok:true,path}`、`path.dirname` 等于 `logDir()`、basename 合 `diag-YYYYMMDD-HHMMSS(-n)?.json`、文件存在、回读 `smoke===true && marker==='SMOKE_DIAG'`，校验后删除临时文件；渲染端原始返回（含绝对路径）从 `checks` 删除，改写摘要 `checks.diag = {ok, path(basename), verified, error}` 并参与 `out.ok`，失败入 `out.errors`（`diag: …`）；`test/ipc-export-diag.test.mjs` 6 → 7 项（新增 smoke 载荷同口径断言）；`node --test` 64/64 | backend |
| 2026-12-23 | V-05 收尾：`SOURCE_FILES`（`main.js`）扩为**全部第一方运行时源文件 23 项**（入口 html → 样式 → 展示端 js → 编辑器 html → `viewer/parts/geo-{basic,path,vessel,ladder}.js` → viewer 主程序/增强脚本 → desktop；排除 vendor），与 `tools/gen_content_manifest.mjs` 保持逐项一致并由 `test/manifest.test.mjs` 漂移守卫 + 覆盖面口径断言校验；开发模式 `app:info.sourceHash` 随之变化（打包版 `VERSION.txt` 需重新 `npm run dist`） | backend |
| 2026-12-23 | 新增 `app:export-diag`（`dt.app.exportDiag`）：主进程生成 `userData/logs/diag-YYYYMMDD-HHMMSS.json`（`wx` 独占 + 同秒后缀递增），入参只收对象且 ≤512KB，失败返回 `{ok:false,error}`；纯逻辑抽到 `desktop/diag-export.js`；新增 `test/diag-export.test.mjs`（8 项）、`test/ipc-export-diag.test.mjs`（6 项，含 preload 通道名一致性）；`node --check` + `npm run check` PASS、本次新增 14 项单测通过。**未跑 Electron 运行时**（`--smoke-test` / `--detail-test` / `npm run verify` 由主理人统一执行），`app:export-diag` 的真机 IPC 往返待在 verify 中确认 | backend |
| 2026-12-23 | 建立本模块文档；C-01 主进程侧（device-link 重写：定时器/未决 Promise 入实例、socket 身份守卫、line 按 `\n` 分帧 + 64KB 上限、raw 首块应答、unsolicited 统一载荷、TCP 指数退避自动重连、默认配置补齐）；E-01 主进程侧（生产日志按天+5MB 轮转、启动信息、崩溃恢复 3 次阈值 + crash.html、did-fail-load 重试、app:report-error、app:info、preload 增 info/reportError/onRecovered、unsolicited 转发）；E-02（will-attach-webview 白名单、导航白名单、权限只放行 fullscreen、device IPC 参数与调用方校验；`gt-res` ACAO 保留 `*` 记为已接受风险） | backend |
