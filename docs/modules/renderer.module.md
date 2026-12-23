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

## R-04 可读性（本轮处理结论）

**结论：本轮跳过 `css/app.css` 既有字号修改，只做关于面板新增内容的换行与路径字号（`.kv-path` 11.5px），原因与候选清单如下，待 UI 验收（smoke/ui + 1920×1080 与 4K 125% 截图）后另行小步修改。**

- 跳过依据：R-04 要求「以 smoke/ui 验证不失衡为准」；本轮 Electron/UI 验收由主理人统一执行，本岗不得运行 `npm run verify/smoke/detail/verify_display`，无法目视确认大屏排版，按任务书「无法目视确认就跳过并在文档记录，不要盲改影响大屏排版的标签字号」执行。
- 已量测的现状（`css/app.css` 中 `< 12px` 的业务文本/读数，装饰角标不在列）：侧栏站名副行 `.st-main em` 9.5px、站场号 `.st-idx` 10.5px、状态表 `.st-meta span` 10px / `em` 9.5px、分组头 `.tree-group-head` 10.5px、图表轴 `.wk-yaxis`/`.wk-xaxis span` 10px、`#cmpSvg .c-axis` 9.5px、图例 `.wk-legend`/`.cmp-legend` 10/10.5px、条带 `.bar-unit` 10px / `.bl-name` 11px、表格 `.grid-table` 11.5px、事件流 `.feed-row time` 10px / `em` 10.5px、占位面板 `.ov-sub`/`.prop-head span` 10.5px / `.pgrid .pr` 11px、关于面板 `.modal-kv span` 10.5px / `.modal-sec li` 11.5px / `.modal-note` 11px、菜单 `.menu-label` 10px / `.menu-item kbd` 10px。
- 风险约束：`.st-item` 行高固定 30px（`12px` 主行 + `9.5px` 副行），直接抬到正文 ≥12px 会撑高列表行并挤压 1080p 侧栏可见条数；`.ov-ring-in b` 27px 等大屏读数按需单独评估（不属 <12px 范围）。
- 建议下一小步（需 UI 验收）：先改非固定行高容器（`.modal-sec li` 11.5→12、`.modal-kv span` 10.5→11.5 或 12、`.grid-table` 11.5→12、`.feed-row .fr-main p` 11.5→12），其余处于固定高度容器内的字号与 `station-data.js` 预警样例题另开工单。

## 决策记录（ADR 摘要）

- **ADR-RENDERER-001（CSP 基线）**：上下文 —— E-02 要求 index.html 启用 CSP 且不破坏 `file://` 与查看器。备选 —— ①`script-src 'unsafe-inline'`；②hash 白名单内联脚本 + `'self'` 外链；③拆外置启动脚本改 nonce。取舍 —— 选 ②（不拆文件、不改启动顺序、无运行期 nonce 需求，最小改动）；代价：改内联脚本必须重算 hash（已在 `index.html` 注释与本文件写明）。退出成本 —— 低：回退一行为删除 meta；若需拆启动脚本，改 ③ 并删 hash。
- **ADR-RENDERER-002（连接代次令牌）**：上下文 —— 连接中取消后迟到回调改写状态、Promise 悬挂；WS error 被 onclose 覆盖。备选 —— ①仅靠全局 `state` 判断；②连接代次 `connSeq` + 闭包局部 `settled/failed/opened` + 自有 Promise 句柄。取舍 —— 选 ②（不依赖全局状态时序，可单测）；代价：每个异步回调多一次代次比较。退出成本 —— 低：接口未变，可整体回退 `js/comm.js` 单文件。
- **ADR-RENDERER-003（错误上报节流）**：上下文 —— 渲染端异常需落主进程日志，但不能被同一异常的重复抛出错峰或死循环拖垮 IPC。备选 —— ①不节流全量上报；②2 s 去重 + 20 条/会话上限 + 字段截断；③采样。取舍 —— 选 ②（保留首发现场、风暴自动收敛，条数与长度有上界）。(3) 采样会丢首错上下文不取。退出成本 —— 低：策略常量集中在 `initObservability` 顶部。

## 变更记录

| 日期 | 变更 | 负责人 |
|---|---|---|
| 2026-12-23 | 建立本模块文档。`js/comm.js` 状态机健壮性（连接代次、Promise 兜底结算、ws 错误锁定、旧 socket 隔离、ws 指数退避重连、`unsolicited→data`、默认配置补齐）；`js/app.js` 渲染进程错误上报/恢复提示/关于面板运行时字段；`index.html` CSP 与关于面板新增 6 字段；`css/app.css` 关于面板换行与跨列；`comm.js` 纯逻辑自检 41/41、无头 Edge 实测 CSP/启动/关于面板通过（Electron 实跑待主理人验收） | frontend |
