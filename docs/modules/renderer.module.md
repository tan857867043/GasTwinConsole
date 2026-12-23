# MOD-RENDERER 展示端渲染与交互 — 模块文档

> 项目唯一项目级文档：《项目总纲》`项目总纲.md`（模块索引 / IPC 契约 / 变更记录）。本文件只记 MOD-RENDERER 的细节与契约。

## 职责

展示端（大屏首页）的渲染与交互：启动加载控制器、地图与站场详情编排、外壳（菜单/快捷键/顶栏）、通讯链路抽象与链路面板、关于/使用说明对话框与渲染进程可观测性。**不负责**：`desktop/*` 主进程与 preload 实现、三维查看器内核（`viewer/pf-app.js`，属 MOD-VIEWER）、数据口径（`station-data.js` 为唯一数据源）、构建与验收脚本（`tools/*`，属 MOD-BUILD）。

## 入口

- `index.html`：唯一展示端入口；`<head>` 首行内联启动控制器（`window.__dtBoot` 装配顺序固定：`station-data.js → js/vendor/pako.js → basemap-data.js → admin-data.js → js/comm.js → js/link.js → js/app.js → js/shell.js`）。
- `js/app.js`：地图/详情/快捷键/关于面板装配，暴露只读调试钩子 `window.__dtApp` 与 `window.__dtBoot`。
- `js/comm.js`：通讯抽象 `window.DTComm`（`getState/getConfig/setConfig/connect/disconnect/send/on/off`）。
- `js/link.js`：链路面板 `window.DTLink`（`openDrawer/closeDrawer/isDrawerOpen/toast/refresh`）。
- `js/shell.js`：外壳面板渲染（顶栏/侧栏/占位面板）。

## 文件清单

| 文件 | 说明 |
|---|---|
| `index.html` | 展示端页面：CSP、内联启动 CSS/JS、顶栏、侧栏、地图工作区、链路抽屉、关于对话框（`#aboutModal`）、toast 容器 |
| `js/app.js` | 地图渲染与交互编排、站场详情、快捷键、桌面窗口控制、可观测性（错误上报/恢复提示）、关于面板 |
| `js/shell.js` | 外壳面板与占位内容 |
| `js/link.js` | 通讯链路面板（依赖 `window.DTComm`；toast 实现唯一来源） |
| `js/comm.js` | 通讯层状态机（bridge / sim / ws 三通道） |
| `css/app.css` | 展示端全部样式（含 `.modal-kv` 关于面板样式） |
| `css/ui/title-bar.png` | 顶栏装饰贴图（`index.html` 引用） |

外部依赖（不属本模块，仅引用）：`station-data.js`、`basemap-data.js`、`admin-data.js`、`js/vendor/pako.js`（离线副本）、`tiles/**` 本地瓦片、`管道程序化建模工具.html`（浏览器端 iframe / 桌面端 webview 承载，`?viewer=1`）。

## 依赖

- 桌面端 preload 契约（`desktop/preload.js`，只读调用，不在本模块修改）：
  - `window.dt.isDesktop` / `window.dt.platform`
  - `window.dt.win.*`（minimize / maximize / close / isMaximized / onMaximizeChange）
  - `window.dt.device.*`（connect / disconnect / send / getState / onEvent）
  - `window.dt.app.version()`、`window.dt.app.info()`、`window.dt.app.reportError(payload)`、`window.dt.app.onRecovered(cb)`
  - `device:event` 载荷：`{type:'state', status, mode, target, detail}`；`{type:'unsolicited', protocol, text, hex}`
- 浏览器环境无 `window.dt` 时全部走降级路径（模拟网关 / 浏览器预览文案），不得报错。
- 不引入任何第三方前端库、运行时 CDN、远程字体。

## 影响面

- 改 `index.html`（尤其内联 `<script>` 正文）：影响 CSP hash（见下节「CSP」），必须重算；影响 MOD-BUILD 的 `tools/check_static.mjs`、`tools/verify_display.mjs`（无头 Edge 走 `__dtApp` 公共钩子与稳定 DOM）、`smoke`/`detail` 自检与 `dist/` 产物（`index.html`、`js/**`、`css/**` 直接进包）。
- 改 `js/comm.js`：影响 `js/link.js`（唯一直接消费者）与桌面端 `desktop/device-link.js` 的 IPC 契约（`device:connect/disconnect/send/getState` + `device:event`）；`window.DTComm` 对外 API 名与返回结构保持不变。
- 改 `js/app.js`：影响关于面板（`#abStations/#abLinks/#abLink/#abNote` 保持不变）、查看器宿主（iframe/webview 切换与 `pf-viewer-*` 消息）、地图验收钩子 `window.__dtApp`。
- 改 `css/app.css`：`index.html` 单页生效，同时被 `tools/*` 截图/量测脚本观察；改字号/行高前必须跑 UI 验收（大屏 1920×1080 与 4K 125%）。

## 验收点

```bash
node tools/check_static.mjs          # 静态门禁（12 JS 语法 + 必需路径）
npm run verify                        # 由主理人统一跑：static + ui + smoke + detail（Electron 单实例锁，不可并行）
```

- UI 验收（`tools/verify_display.mjs`，无头 Edge + CDP，浏览器环境无 `window.dt`）必须保持 40 项全绿，且 `Runtime.exceptionThrown` / `console.error` 为 0。
- 桌面端专项（由主理人跑）：错误上报写入 `userData/logs/main-YYYY-MM-DD.log`、渲染进程被杀后有提示并自动 reload（`onRecovered` 触发 toast）、关于面板 6 个新字段有值。
- 本模块改动后核对项：
  1. `index.html` 内联脚本 hash 与 `<meta http-equiv="Content-Security-Policy">` 中的 `sha256-...` 一致（见下节命令）。
  2. `window.DTComm` 状态机：连接中取消后状态保持 `disconnected`、`connect()` 返回的 Promise 必结算；ws `onerror` 置 error 后 `onclose` 不覆写为 `disconnected`；旧 socket 的 `onclose` 不影响新连接；`{type:'unsolicited'}` → `on('data')`。
  3. 关于面板：桌面端 `dt.app.info()` 成功 → 6 字段填充；失败 → 全部显示「读取失败」；浏览器环境 → 运行环境显示「浏览器预览」、其余「—」；长路径不撑破弹窗（`.modal-content` 横向溢出为 0）。

## CSP（E-02 · ADR-RENDERER-001）

`index.html` `<head>` 顶部：

```
default-src 'self'; script-src 'self' 'sha256-IdkYdbsyX0NUk+LcxXDixtMhnSvHNeq7L/SRmVbDtMs='; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: gt-res:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' gt-res: ws: wss: http: https:; worker-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'
```

- 内联脚本：全页仅 1 段内联 `<script>`（启动控制器），按内容 sha256（base64）白名单放行，**不使用 `script-src 'unsafe-inline'`**；页内无内联事件属性（`onclick=` 等 0 处）。动态注入的 8 个运行脚本经 `'self'` 放行。
- 内联样式：`style-src 'self' 'unsafe-inline'` —— 启动界面关键 `<style>`（`#bootScreen` 首屏绘制）与 8 处 `style=""` 属性依赖它；未改成 hash/nonce 是因为启动样式必须在外部 CSS 就绪前生效，且 `style` 属性无法用 hash 覆盖。
- 允许项说明：`gt-res:` 供查看器资源协议；`connect-src` 保留 `ws: wss: http: https:`（WebSocket 网关与开发调试）；`frame-src 'self'` 覆盖浏览器端 iframe 查看器（file:// 下 'self' 匹配，已实测）；`webview` 不受 `frame-src` 限制。`object-src 'none'` / `base-uri 'none'` / `form-action 'none'` 收敛注入面。
- **改内联脚本正文（含首尾换行或空格）必须重算 hash**，否则整页启动脚本被 CSP 拦截：

```bash
node -e "const fs=require('fs'),c=require('crypto');const m=fs.readFileSync('index.html','utf8').match(/<script>([\s\S]*?)<\/script>/);console.log(c.createHash('sha256').update(m[1],'utf8').digest('base64'))"
```

- 实测（2026-12-23，本机 Edge 无头 Chromium，`file://` 加载，项目外临时脚本）：CSP 生效下内联脚本（hash 命中）、动态注入脚本、外链脚本、外链样式、内联 `<style>`、`style` 属性、本地图片、`data:` 图片、file:// iframe 与 `postMessage` 全部可用，`securitypolicyviolation` 0 条；整页 `index.html` 启动完成（`bootDone=true`、查看器无错误态、主循环运行），无 CSP 相关控制台错误。
- 未验证项（交主理人 Electron 实跑）：Electron 45 / Chromium（高于本机 Edge）对 `'self'` 匹配 `file://` 的一致性；`gt-res://` 资源在查看器 webview 内的放行；`webview` 挂载是否受任何指令限制（预期不受，若被拦加 `child-src 'self'` 并记录）。

## 通讯层状态机（C-01 渲染侧 · ADR-RENDERER-002）

- 默认配置（`DEFAULT_CFG`，localStorage 键 `dt.comm.cfg.v2` 兼容读取，旧配置缺键自动补默认值）：`mode/host/port/protocol/wsUrl/timeoutMs` + 新增 `connectTimeoutMs:5000`、`autoReconnect:true`、`reconnectDelayMs:1000`、`maxReconnectDelayMs:10000`。
- **连接代次 `connSeq`**：每次 `connect()` / `disconnect()` 递增；bridge 的 IPC resolve/reject、ws 超时定时器与 socket 回调只有代次一致才允许改 `state`。
- **Promise 不悬挂**：`connect()` 统一返回自有 Promise（句柄 `pending{seq,settled,resolve}`）；`disconnect()` 以 `{ok:false, error:'连接已取消'}` 兜底结算，迟到结果只被忽略。
- **ws 错误态锁定**：闭包局部 `settled/failed/opened`；`onerror` 置 error 后 `onclose` 只收尾/排重连，不改写状态；已连接后 `onerror` 也锁 error；`onclose` 先比较 `ws === sock`，旧 socket 关闭不参与新连接。
- **自动重连**：仅渲染侧自持的 ws 通道（`reconnectDelayMs` 起，每轮 ×2，封顶 `maxReconnectDelayMs`，下限 200 ms；`autoReconnect:false` 关闭；`onopen` 重置次数）。桌面 TCP / 模拟网关的重连由主进程 `desktop/device-link.js` 负责，本层只透传 `device:event` 状态，**不重复发起**（已与后端确认）。
- **事件**：`state`（链路状态）、`config`（配置变更）、`data`（`{type:'unsolicited', protocol, text, hex}` 转发为 `{protocol,text,hex,ts}`）。
- 心跳：设备协议帧格式未提供，按总纲第六节知识缺口暂不实现。
- 自检（2026-12-23，Node vm + 假 WebSocket / 假 bridge，项目外临时脚本）：41/41 通过 —— 取消后迟到 resolve 不改状态、取消返回 Promise 已结算、ws onerror 后 onclose 不覆写、旧 socket onclose 不影响新连接、握手超时结算并进 error、指数退避重连与 `autoReconnect=false` 关闭、bridge 抛错/失败路径、unsolicited→data、旧配置兼容补默认键、默认配置新键齐全。

## 渲染进程可观测性与关于面板（E-01 渲染侧 · ADR-RENDERER-003）

- 错误上报（`js/app.js` 的 `initObservability`）：`window.dt.app` 不存在时整体跳过（浏览器零副作用）；监听 `window` 的 `error` 与 `unhandledrejection`，仅当 `dt.app.reportError` 存在时上报 `{level:'error', message, stack, source, line, col, ts}`；截断 `message ≤ 500`、`stack ≤ 2000`、`source ≤ 200`；节流：同内容（message+source+line+col）2 s 内只报一次、每会话最多 20 条；资源加载错误（`ev.target !== window && !ev.message`）不计入脚本异常；全程 try/catch，上报自身失败不影响业务。
- 崩溃恢复提示：订阅 `dt.app.onRecovered(cb)`，入参 `{attempts, ts}`；`attempts>0` 时 toast「检测到界面异常退出，已自动恢复（第 N 次）」，取不到次数时「检测到界面异常退出，已自动恢复」；复用 `window.DTLink.toast`（唯一 toast 实现），不新造一套。
- 关于面板（`#aboutModal`）：打开时（`openAbout` 先加 `.open` 再 `fillAbout`，`fillAbout` 仅在面板打开时调 `dt.app.info()`），保留原有 `abStations / abLinks / abLink / abNote` 不动；新增字段：

| 元素 ID | 标签 | 取值来源（`dt.app.info()` 扁平结构） | 浏览器预览 |
|---|---|---|---|
| `abVersion` | 应用版本 | `version`（显示 `v` 前缀） | `—` |
| `abBuild` | 构建时间 | `buildTime`（`title` 附 `commit` / `sourceHash` 前 12 位） | `—` |
| `abRuntime` | 运行环境 | `electron` / `chrome` / `node` 拼成 `Electron X · Chromium Y · Node Z` | `浏览器预览` |
| `abDataDir` | 数据目录 | `dataDir` | `—` |
| `abLogDir` | 日志目录 | `logDir` | `—` |
| `abContent` | 资源包状态 | `content`：`manifestOk===false`→清单缺失；`missing` 非空→`缺少 CK-01/NB-02/PJ-03/ZX-04（缺包站点回落演示场景）`；否则 `N 站齐全` | `—` |

- `info()` 抛错或 Promise reject → 6 字段统一显示「读取失败」；用递增请求序号 `aboutInfoSeq` 丢弃过期响应（快速关闭/重开不串值），`closeAbout()` 自增使在途响应失效。
- 样式：`.modal-kv b { word-break: break-all; }`、`.modal-kv .kv-wide { grid-column: span 2; }`（数据目录/日志目录/资源包状态跨 2 列）、`.modal-kv b.kv-path { font-size: 11.5px; line-height: 1.5; }`；实测 1600×900 下弹窗 590×612，`.modal-content` 横向溢出 0。
- 自检（2026-12-23，无头 Edge + CDP，注入假 `window.dt.app`）：截断 500/2000 生效；同内容立即重发去重（1 条），2.2 s 后可再报（2 条）；`unhandledrejection` 上报；40 条洪泛封顶 20 条；`onRecovered({attempts:2})` → toast「检测到界面异常退出，已自动恢复（第 2 次）」（仅 1 条 toast）；`info()` 成功场景 6 字段及标题正确、缺包文案正确、缺包清空后显示「6 站齐全」；`info()` reject → 6 字段均为「读取失败」。

## R-04 可读性（字号下限 · 2026-12-23 本轮落地）

**规则（写死在 `css/app.css` 顶部注释，改字号前先读）：业务正文 / 标签 / 按钮 / 列表 / 表头 / 图表轴 / 图例 / 时间戳 一律 ≥12px；关键读数 `.ov-ring-in b` 27px、`.bd-num b` 16px、`.bl-val` 16px、`.k-val` 22px、`.prop-head b` 16px ≥16px；圆点 / 条纹 / 图标等纯装饰不设字号。改字号必须同步核对固定高度容器（`.st-item` / `.tree-group-head` / `.dock-head` / `.bl-row` / `.grid-table td` / `.info-row` 等）的行高与容器高度。**

口径说明：`docs/优化计划_2026-12-23.md` R-04 行原写「正文≥12、读数≥16、标签≥14」，本轮按主理人任务书落「正文/标签/按钮/列表/表头/轴/图例/时间戳 ≥12、关键读数 ≥16」；**标签未整体抬到 14px**，因 34px 窗头、28px 菜单项、30px 站场行、31px 表格行内嵌 14px 标签会直接改变 1600×900 / 1920×1080 面板可容纳条数，属布局结构调整，留作后续可选项。上一轮「跳过本项」的结论已被本轮取代（当时未做目视验收；本轮改为无头 Edge + CDP 量测+截图后落地）。

### 改动清单（`css/app.css`；`<12px` 声明 70 处 → 0 处）

| 区段 | 选择器 before → after |
|---|---|
| 菜单 | `.menu-label` 10→12；`.menu-item kbd` 10→12；`#menubar` 宽 `620px`→`min(700px, calc(100vw - 24px))`（基线实测「视角复位（全览）」+`Home` 已 `scrollWidth 96 > clientWidth 86` 截断，加宽后 0 项截断） |
| 面板头 / 筛选 / 搜索 | `.dock-sub` 10→12；`#sideFilter button` 11→12；`#sideFilter button em` 10→12；`.dock-search input` 11→12 |
| 站场列表 | `.tree-group-head` 10.5→12（+`line-height:1.2`，高度保持 20px）；`.chev` 9→12（宽 10→12）；`.cnt` 10→12；`.st-idx` 10.5→12；`.st-main b` +`line-height:1.2`；`.st-main em` 9.5→12（`line-height 1.25→1.2`）；`.st-meta` `line-height 1.25→1.2`；`.st-meta span` 10→12；`.st-meta em` 9.5→12（`.st-item` 行高保持 30px） |
| 管段压力条 | `.bar-unit` 10→12；`.bl-name` 11→12（+`line-height:1.2`）；`.bl-val` 13→**16**（+`line-height:1.2`）；`.bl-row` 列 `86px/40px`→`112px/44px`、行高 15→24px（最长站间名「渡口河—南坝联络线」不再省略） |
| 近 7 日输量 | `.wk-legend` 10→12；`.wk-yaxis` 10→12；`.wk-xaxis span` 10→12（+`line-height:1.2`）；`.week-chart` 高 108→118px；`.wk-plot` 行 `18px`→`20px`；`.wk-xaxis` padding `4px…`→`3px…` |
| 管网运行 | `.run-badge em` 9.5→12（≤1320 兜底 9→12，徽章 48→54px）；`.ov-ring-in span` 11→12 |
| 输量对比 | `.cmp-legend` 10.5→12；`#cmpSvg .c-axis` 9.5→12 |
| 巡检表 | `.grid-table` / `th` 11.5→12；`td.mono` 11→12（列宽 52/64/46 未动，实测表头不换行/不截断） |
| 兼容层（`.insp-legacy`，界面隐藏） | `.ov-sub` 10.5→12；`.pgrid .pr` 11→12（高 24→26）；`.pgrid .pr b` 10.5→12；`.prop-head span` 10.5→12；`.feed-row .fr-main p` 11.5→12、`em` 10.5→12、`time` 10→12；`.sec-title .lg` 10.5→12 |
| 状态栏（大屏隐藏） | `#statusbar` 10.5→12；`.sb-item.mono` 10→12 |
| 详情 / 流程 / 三维舞台 | `.fl-sub` 10→12；`.fl-unit` 9.5→12；`.flow-note` 10.5→12；`.eq-row span` 10.5→12；`.stage-tag` 9→12；`.stage-coord` 10.5→12；加载层 `.sk-hud-title span` 9.5→12、`.sk-hud-r` 11→12、`.sk-hud-r em` 9→12、`.sk-steps` 10.5→12 |
| 详情运行监视 | `.k-label` 10.5→12；`.k-delta` 9.5→12；`.k-val em` 10→12；`.trend-axis` 9.5→12；`.alarm-row p` 11.5→12、`time` 10→12；`.info-row` 11→12；`.info-row b` 10.5→12 |
| 通讯链路对话框 | `.dialog-title em` 9→12；`.dc-sec-head span` 11→12；`.seg button` 11.5→12；`.field label` 10.5→12；`.link-state` 11→12；`.log-row` 11→12、`time` 10→12；`.log-empty` 11→12；`.btn.sm` 11.5→12 |
| 关于面板 | `.modal-kv span` 10.5→12；`.modal-kv b.kv-path` 11.5→12；`.modal-sec li/p` 11.5→12；`.modal-sec code` 10.5→12；`.modal-note` 11→12 |
| 提示条 | `.toast` 11.5→12 |
| 未改（本就达标） | `body` 12.5、`.dock-title` 15、`.sec-title` 12、`.prop-head b` 16、`.bd-num b` 16、`.ov-ring-in b` 27、`.k-val` 22、`font:` 简写 14/20/12 |

### 布局补偿与验收量测（无头 Edge + CDP；1600×900 / 1920×1080，附加 1280×720）

- **字号审计**：遍历全页叶文本（含 SVG `<text>`、隐藏的 `.insp-legacy`、菜单、对话框、详情页）取 `getComputedStyle().fontSize`：**<12px 命中 0 处**（改动前 140 处）。
- **裁切审计**：叶文本 `Range.getClientRects()` 对比最近裁剪祖先（`overflow:hidden|clip` 记裁切；`auto|scroll` 记横向溢出）：1600×900 与 1920×1080 的 概览 / 面板内容（临时解除「布局确认模式」`visibility:hidden` 目检，探针内联 style，不改仓库）/ 菜单 / 关于面板 / 链路对话框 / 详情页 **裁切 0、横向溢出 0**。
- **关键容器（before → after，1600×900）**：`#stationList` 169/223 → **169/223**（本就 `overflow-y:auto` 滚动）；1920×1080 `#stationList` 223/223 → **223/223**（6 站仍一屏可见，未引入滚动）；`.bar-list` 112→157（面板内容 34+23.4+157=214.4 < 258.1 不裁切）；`.week-chart` 108→118（34+118=152 < 258.1）；`.tbl-wrap` 200→204.3；`.menu-item` 28px 不变、`#menubar` 620×264 → 700×269.8；关于面板 `.modal-box` 612.1→630.3（< `max-height:84vh`=756）、`.modal-content` 无纵向滚动；链路对话框 392.6→399.1（< 86vh=774）；详情两侧 `.dock-body` 为 `overflow-y:auto` 滚动区（左 571 / 右 670 内容不变性增长，仍可滚动）；`.skel-hud` 1600 宽下 815.6/828（标题 347.4 + 右侧 179 无重叠）。
- **1280×720（附加，非验收矩阵）**：`@media (max-width:1320px)` 内加 `.bar-list{gap:4px;padding:4px 12px 6px}`、`.bl-row{height:22px}` 后左侧第二面板 193.4 < 202 不溢出；该尺寸下 `.run-viz`（固定 226px）与 5 行巡检表超出 202px 面板属**既有结构问题**（基线即如此），本轮未动。
- 截图（`os.tmpdir()/r04_baseline|r04_after/`，已逐张目检）：`1600x900_01_overview`、`_02_side`、`_03_inspector`、`_04_menubar`、`_05_about`、`_06_link`、`_07_detail`、`_11_side_revealed`、`_12_inspector_revealed`、`_13_dtleft_revealed`、`_14_dtright_revealed` 及 1920×1080 / 1280×720 同名组。

### 未做 / 边界

- `css/viewer.css` 12 处 `backdrop-filter` 本轮未动：本轮范围只到 `css/app.css`；查看器样式属 MOD-VIEWER（viewer 正在做 V-02/V-03），改它需同步渲染预算与查看器截图基线，另开工单。
- `index.html` 内联启动样式 `<style>` 仍有 3 处 <12px（`.boot-loading` 11px、`.boot-err`/`.boot-retry` 11.5px）：`index.html` 本轮不可改，且该处 CSS 与 CSP 内联口径耦合，留待单独工单。
- `station-data.js` 预警态样例属数据口径（后端），本轮未动。
- 本岗未运行 `npm run verify` / `smoke` / `detail` / `verify_display`（Electron 单实例锁，由主理人统一跑）；`node tools/check_static.mjs` PASS（12 JS + 6 路径）。

## 决策记录（ADR 摘要）

- **ADR-RENDERER-001（CSP 基线）**：上下文 —— E-02 要求 index.html 启用 CSP 且不破坏 `file://` 与查看器。备选 —— ①`script-src 'unsafe-inline'`；②hash 白名单内联脚本 + `'self'` 外链；③拆外置启动脚本改 nonce。取舍 —— 选 ②（不拆文件、不改启动顺序、无运行期 nonce 需求，最小改动）；代价：改内联脚本必须重算 hash（已在 `index.html` 注释与本文件写明）。退出成本 —— 低：回退一行为删除 meta；若需拆启动脚本，改 ③ 并删 hash。
- **ADR-RENDERER-002（连接代次令牌）**：上下文 —— 连接中取消后迟到回调改写状态、Promise 悬挂；WS error 被 onclose 覆盖。备选 —— ①仅靠全局 `state` 判断；②连接代次 `connSeq` + 闭包局部 `settled/failed/opened` + 自有 Promise 句柄。取舍 —— 选 ②（不依赖全局状态时序，可单测）；代价：每个异步回调多一次代次比较。退出成本 —— 低：接口未变，可整体回退 `js/comm.js` 单文件。
- **ADR-RENDERER-003（错误上报节流）**：上下文 —— 渲染端异常需落主进程日志，但不能被同一异常的重复抛出错峰或死循环拖垮 IPC。备选 —— ①不节流全量上报；②2 s 去重 + 20 条/会话上限 + 字段截断；③采样。取舍 —— 选 ②（保留首发现场、风暴自动收敛，条数与长度有上界）。(3) 采样会丢首错上下文不取。退出成本 —— 低：策略常量集中在 `initObservability` 顶部。

## 变更记录

| 日期 | 变更 | 负责人 |
|---|---|---|
| 2026-12-23 | 建立本模块文档。`js/comm.js` 状态机健壮性（连接代次、Promise 兜底结算、ws 错误锁定、旧 socket 隔离、ws 指数退避重连、`unsolicited→data`、默认配置补齐）；`js/app.js` 渲染进程错误上报/恢复提示/关于面板运行时字段；`index.html` CSP 与关于面板新增 6 字段；`css/app.css` 关于面板换行与跨列；`comm.js` 纯逻辑自检 41/41、无头 Edge 实测 CSP/启动/关于面板通过（Electron 实跑待主理人验收） | frontend |
| 2026-12-23 | R-04 可读性：`css/app.css` 70 处 <12px 字号归零（正文/标签/按钮/列表/表头/图表轴/图例/时间戳 ≥12px；关键读数 `.bl-val` 13→16、`.ov-ring-in b` 27、`.bd-num b` 16、`.prop-head b` 16、`.k-val` 22），顶部写明字号下限规则；布局补偿（`.st-item` 30px 与 `.tree-group-head` 20px 保持不变、`.bl-row` 15→24 + 列 86/40→112/44、`.week-chart` 108→118、`#menubar` 620→`min(700px, 100vw-24px)`、`.pgrid .pr` 24→26、≤1320 窄屏条带压缩）；无头 Edge+CDP 量测 1600×900 / 1920×1080（附加 1280×720）：<12px 命中 0、裁切 0、横向溢出 0、`#stationList` 滚动行为不变；`css/viewer.css`（12 处 backdrop-filter）与 `index.html` 内联启动样式 3 处 <12px 未动（范围外） | renderer |
