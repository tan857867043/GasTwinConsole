# 模块文档 · MOD-BUILD（构建发布与验收）

> Owner：backend · 最后更新：2026-12-23

## 职责

交付链与验收基础设施：Content 资源清单（`manifest.json`）、交付目录组装与校验（VERSION / 哈希 / 交付说明）、静态门禁、一键验收编排、单元测试与清理脚本。**不负责**运行时代码逻辑（MOD-DESKTOP / MOD-RENDERER / MOD-VIEWER）。

## 入口

- `npm run manifest` → `node tools/gen_content_manifest.mjs [--dir <Content 目录>]`
- `npm run verify:release` → `node tools/verify_release.mjs [--dir <交付目录>] [--strict]`
- `npm run release` → `electron-builder --win dir && node tools/make_release.mjs [--allow-demo]`
- `npm run check` → `node tools/check_static.mjs`；`npm run test:unit` → `node --test`；`npm run verify` → `node tools/verify_all.mjs`；`npm run clean` → `node tools/clean.mjs`
- `npm run verify:ui` → `node tools/verify_display.mjs`；`npm run verify:shots` → `node tools/verify_shots.mjs [--update-baseline] [--no-diff]`

## 文件清单

| 文件 | 说明 |
|---|---|
| `package.json` | scripts（`start/check/smoke/detail/verify/test:unit/manifest/verify:release/clean/pack/dist/release`）与 electron-builder `build.files` 白名单（`desktop/**/*` 含 `crash.html`） |
| `tools/gen_content_manifest.mjs` | Content 清单生成器（node:vm 读 `station-data.js`）；导出 `buildManifest / writeManifest / loadStations / computeSourceHash / SOURCE_FILES` 供发布/校验复用 |
| `tools/make_release.mjs` | 交付目录组装：源 Content 清单预检（缺站默认失败，`--allow-demo` 放行）→ robocopy Engine/Content → wer 改名 / licenses 收纳 → 交付 Content `manifest.json` → `Engine/VERSION.txt` → `交付说明.txt` → Engine 隐藏 |
| `tools/verify_release.mjs` | 交付目录独立校验：Engine、VERSION 字段、manifest schema / 文件 size+sha256 / complete 一致性、≥1 站齐全、app.asar 与源码一致性（可选） |
| `tools/check_static.mjs` | L0 静态门禁（既有，未改逻辑） |
| `tools/verify_all.mjs` | 一键验收编排：`static → ui → shots → smoke → detail`，写 `artifacts/verify/<date>/result.json`；支持 `--skip-ui / --skip-shots / --skip-detail`（已改用 `tools/lib/harness.mjs`） |
| `tools/verify_display.mjs` | L3 交互验收（40 项，走 `__dtApp` 公共 API 与稳定 DOM；已改用 harness 的 `launchEdge()`） |
| `tools/verify_shots.mjs` | L5 视觉基线：无头 Edge 1600×900 抓取 6 关键视图（启动/总览/详情/切站/编辑器工作区/模型库）→ `artifacts/shots/<date>/`；与 `docs/shots/` 基准图做像素差异提示（非硬门禁，顶栏 72px 不参与）；`--update-baseline` 更新基准与 `manifest.json` |
| `tools/lib/harness.mjs` | 验收公共库：`launchEdge()`（无头 Edge+CDP 会话、临时 profile 自动清理、异常/console.error 收集）、`runStep()`、`cleanEnv() / electronBinary() / artifactsDir() / writeJson()` |
| `tools/probe_viewer_resources.mjs` | 查看器资源/画质/暂停探针（V-02/V-03 固化回归；未入门禁，T-04 后继） |
| `tools/README.md` | `tools/` 分层索引：根目录=交付门禁与发布链；`tools/dev/`=开发探针（119）；`tools/assets/`=素材/瓦片/图标/补丁脚本（21）；新增脚本流向速查 |
| `tools/clean.mjs` | 清理可重建产物（既有） |
| `docs/shots/` | 视觉基线：6 张 JPEG 基准图 + `manifest.json` + `复核清单.md`（抓取状态、复核要点、差异口径、更新流程） |
| `test/device-link.test.mjs` | `DeviceLink` 单测（建连超时 / 取消 / socket 身份 / line 分帧 / 拼包 / 64KB / raw / unsolicited / 重连退避 / 手动断开 / sim） |
| `test/manifest.test.mjs` | 清单生成器单测（loadStations / buildManifest / writeManifest / computeSourceHash） |
| `Content/manifest.json` | 当前源码 Content 清单（生成产物，当前齐全 1 站 WZ-05，缺 5 站） |

## 契约与口径

### `Content/manifest.json`（schemaVersion = 1）

```json
{
  "schemaVersion": 1,
  "generatedAt": "ISO 时间",
  "stations": [
    { "code": "CK-01", "complete": false, "pkg": null, "res": null },
    { "code": "WZ-05", "complete": true,
      "pkg": { "name": "WZ-05.pkg", "size": 195634, "sha256": "<64 hex>" },
      "res": { "name": "WZ-05.res", "size": 70263537, "sha256": "<64 hex>" } }
  ],
  "missing": ["CK-01", "…"]
}
```

- 站场代号来自 `station-data.js` 的 `GAS_DATA.stations[].code`（`CK-01`/`NB-02`/`PJ-03`/`ZX-04`/`WZ-05`/`WP-06`）。
- `complete` 要求 `<code>.pkg` 与 `<code>.res` 同时存在；缺失侧为 `null`。
- 缺站资源包属于真实数据状态（A-01 决策项），清单如实记录；`verify_release` 对缺站只告警。

### `Engine/VERSION.txt` 与 `sourceHash`

- 字段：`version=`（package.json）、`buildTime=`（ISO）、`commit=`（`git rev-parse --short HEAD`，失败 `unknown`）、`sourceHash=`、`electron=`（`node_modules/electron/package.json` 版本，缺失回退 devDependencies）。
- `sourceHash` 口径（`computeSourceHash`）：按固定顺序 `index.html → js/app.js → js/comm.js → viewer/pf-app.js → desktop/main.js → desktop/device-link.js`，对每个文件依次 update `相对路径 + '\0'`、文件内容、`'\0'` 后取 sha256（64 位小写 hex）。`desktop/main.js` 开发模式的 `app:info.sourceHash` 用同一算法。

### 交付目录结构

```
dist/川渝输气管网数字孪生监控台/
├─ GasTwinConsole.exe    启动器
├─ 交付说明.txt           版本 / 安装 / 离线 / 日志 / Content 覆盖 / DEMO 标识 / 已知限制 / 验收命令
├─ Content/              <代码>.pkg/.res + manifest.json
└─ Engine/               运行库（隐藏）+ VERSION.txt + licenses/
```

### 发布前预检（`make_release.mjs`）

- 在**任何交付目录写操作之前**校验源 `Content/` 清单：缺站 → `console.error` 列出缺失代号并 `exit 1`；加 `--allow-demo` 才放行并以醒目 `!!!` 提示继续。
- 交付目录 `Content/manifest.json` 按交付目录**实际文件**重新生成（客户/编辑器发布进交付目录的包计入）。

### 校验口径（`verify_release.mjs`）

- 硬失败：交付目录 / Engine 缺失、`VERSION.txt` 缺失或缺字段、`manifest.json` 缺失 / 解析失败 / `schemaVersion !== 1`、清单文件缺失 / size 或 sha256 不一致 / 文件名异常、complete 标志不一致、齐全站数为 0。
- 告警（`--strict` 时升为失败）：缺站资源包、`@electron/asar` 或 `dist/win-unpacked/resources/app.asar` 缺失、app.asar 内 `index.html` / `js/app.js` / `desktop/main.js` sha256 与源码不一致（提示重新 `npm run dist`）。
- 退出码：0 通过（可带告警）；1 硬失败或 `--strict` 下有告警。

## 依赖

- 零新增依赖：Node 内置 `fs / path / vm / crypto / child_process / url / module / child_process` + `node:test`。
- 可选：`@electron/asar`（已随 electron-builder 安装，`node_modules/@electron/asar@3.4.1`，`extractFile(archive, filename) → Buffer`）；缺失时 asar 校验降级为告警。
- 运行环境：Windows + 系统自带 `robocopy` / `attrib` / `cmd`；`tools/launcher/GasTwinConsole.exe`。

## 影响面

- 改 `package.json` scripts / `build.files` → 影响 `npm run verify` 与打包内容（`desktop/crash.html` 必须留在 `desktop/**/*` 白名单内）。
- 改 `SOURCE_FILES` 或 `computeSourceHash` → 必须同步 `desktop/main.js` 内的同名口径，否则 `VERSION.txt.sourceHash` 与 `app:info.sourceHash` 不一致。
- 改 `Content/manifest.json` schema → 同步 `desktop/main.js` `readContentInfo()` 与 `tools/verify_release.mjs`。
- 改 `test/` → 只影响 `npm run test:unit`（生产构建不打包 `test/`）。

## 验收点

1. `node tools/check_static.mjs` PASS。
2. `node --test` 全绿（当前 18 项：device-link 13 + manifest 5）。**注意**：本机 Node v22.23.4 下 `node --test test/`（目录参数）会报 `Cannot find module ...\test`，故 `test:unit` 使用 `node --test`（自动发现 `test/**/*.test.mjs`）。
3. `node tools/gen_content_manifest.mjs` 写出 `Content/manifest.json`：站场 6、齐全 1（WZ-05）、缺包 5（CK-01, NB-02, PJ-03, ZX-04, WP-06）。
4. `node tools/make_release.mjs`（无 `--allow-demo`）：源 Content 缺站 → exit 1，交付目录 mtime / 文件清单不变（已实测）。
5. `node tools/verify_release.mjs --dir <交付目录>`：正常交付 PASS（缺站仅告警）；`--strict` 下缺站 / asar 陈旧 → exit 1。
6. `npm run verify`：static + ui（40 项）+ shots（6 视图）+ smoke + detail 全绿（由主理人执行，避免 Electron 单实例锁冲突）。2026-12-23 第四轮实测：static 1.1 s / ui 18.0 s / shots 25.2 s / smoke 2.9 s / detail 12.3 s，总 60 s；shots 差异提示 0、`pageErrors` 0。
7. `npm run verify:shots`：6 视图全部捕获且状态断言通过 → exit 0；像素差异仅写入 `warnings`（`meanPct > 0.35%` 或 `changedPct > 1.5%` 时提示人工复核）。实测二次运行与基准：`01-boot` 0% / `02-overview` 0.13–0.15% / 其余 ≤0.01%。

## 工具分层（2026-12-23 T-03）

- `tools/` 根目录仅保留交付门禁与发布链稳定脚本（9 个 `.mjs` + `lib/harness.mjs` + `launcher/` + `README.md`）；`package.json` 的 npm script 只引用根目录路径。
- 历史开发探针（`probe_* / check_* / verify_* / shoot_* / render_* / diag_jank / perf_display / cdp.mjs` 等 119 个）移入 `tools/dev/`；素材/瓦片/图标/补丁脚本（21 个，含 `fetch-tiles.js`、`make_*.py`、`patch_*.py`）移入 `tools/assets/`。搬迁为 `git mv`（历史保留）；仅 `tools/dev/verify_webview.js` 与 `tools/assets/fetch-tiles.js` 的根路径由 `..` 修正为 `../..`，其余均使用本机绝对路径或同目录 `./cdp.mjs`，不受影响。
- 全量脚本语法检查：根目录/`lib/`/`dev/`/`assets/*.js` 共 130+ 文件 `node --check` 通过（0 语法错误）。

## 已知限制

- 当前源码 `Content/` 仅 `WZ-05` 齐全（`Content/*.res` 走 git-lfs）；缺 5 站包，`make_release` 默认拦截（A-01 决策项，不擅自补包）。
- 交付目录代码签名未做（B-04），已在 `交付说明.txt` 记为已知限制。
- `dist/win-unpacked` 可能落后于源码：`verify_release` 的 asar 比对会告警，交付前必须重新 `npm run dist`。

## 变更记录

| 日期 | 变更 | 说明 |
|---|---|---|
| 2026-12-23 | 建立本模块文档；新增 `tools/gen_content_manifest.mjs`、`tools/verify_release.mjs`、`test/device-link.test.mjs`、`test/manifest.test.mjs`、`Content/manifest.json`；`tools/make_release.mjs` 增源 Content 清单预检（`--allow-demo`）、交付目录 manifest、`Engine/VERSION.txt`、`交付说明.txt`（保留 robocopy / wer 改名 / licenses / 隐藏 / 启动器行为）；`package.json` 增 `test:unit` / `manifest` / `verify:release`（`test:unit` 用 `node --test` 以适配本机 Node 行为） | backend |
| 2026-12-23 | 第四轮 T-03：新增 `tools/lib/harness.mjs`，`verify_all.mjs` / `verify_display.mjs` 改用公共 harness（输出结构与 40 项断言不变）；`tools/` 分层：根目录 9 个稳定脚本 + `dev/`（119）+ `assets/`（21）+ `launcher/` + `README.md`；`package.json` 增 `verify:ui` / `verify:shots` | backend |
| 2026-12-23 | 第四轮 T-05：新增 `tools/verify_shots.mjs` + `docs/shots/`（6 张基准图、`manifest.json`、`复核清单.md`）；纳入 `verify_all` 为 `shots` 步骤（差异仅提示，退出码由捕获与状态断言决定） | backend |
