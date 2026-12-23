# 模块文档 · MOD-BUILD（构建发布与验收）

> Owner：backend · 最后更新：2026-12-23

## 职责

交付链与验收基础设施：Content 资源清单（`manifest.json`）、交付目录组装与校验（VERSION / 哈希 / 交付说明）、静态门禁、一键验收编排、单元测试与清理脚本。**不负责**运行时代码逻辑（MOD-DESKTOP / MOD-RENDERER / MOD-VIEWER）。

## 入口

- `npm run manifest` → `node tools/gen_content_manifest.mjs [--dir <Content 目录>]`
- `npm run verify:release` → `node tools/verify_release.mjs [--dir <交付目录>] [--strict]`
- `npm run release` → `node tools/build_release.mjs [--allow-demo]`（门禁 + 构建 + verify_release + 冒烟）
- `npm run licenses` → `node tools/gen_licenses.mjs` 生成根目录 `THIRD_PARTY_NOTICES.txt`
- `npm run build:release` → `node tools/build_release.mjs [--allow-demo] [--skip-gate] [--skip-verify] [--no-fallback] [--out=<dir>]`；仓库根 **`release.bat`** 为同效批处理入口（双击或 `release.bat --allow-demo`）
- `npm run check` → `node tools/check_static.mjs`；`npm run test:unit` → `node --test`；`npm run verify` → `node tools/verify_all.mjs`（static → unit → ui → shots → smoke → detail → state → perf(strict) → resource → release）；`npm run licenses` → `node tools/gen_licenses.mjs`；`npm run clean` → `node tools/clean.mjs`
- `npm run verify:ui` → `node tools/verify_display.mjs`；`npm run verify:shots` → `node tools/verify_shots.mjs [--update-baseline] [--no-diff]`

## 文件清单

| 文件 | 说明 |
|---|---|
| `package.json` | scripts（`start/check/smoke/detail/verify/test:unit/manifest/verify:release/clean/pack/dist/release/build:release`）与 electron-builder `build.files` 白名单（`desktop/**/*` 含 `crash.html`） |
| `tools/gen_content_manifest.mjs` | Content 清单生成器（node:vm 读 `station-data.js`）；导出 `buildManifest / writeManifest / loadStations / computeSourceHash / SOURCE_FILES` 供发布/校验复用 |
| `tools/make_release.mjs` | 交付目录组装：源 Content 清单预检（缺站默认失败，`--allow-demo` 放行）→ robocopy Engine/Content → wer 改名 / licenses 收纳（含 `THIRD_PARTY_NOTICES.txt`）→ 交付 Content `manifest.json` → `Engine/VERSION.txt` → `交付说明.txt` → Engine 隐藏 |
| `tools/verify_release.mjs` | 交付目录独立校验：Engine、VERSION 字段、manifest schema / 文件 size+sha256 / complete 一致性、≥1 站齐全、app.asar 与源码一致性（可选） |
| `tools/build_release.mjs` | 一键构建发行版编排：预检（Content 齐全/缺站 → 交互询问或 `--allow-demo`）→ 门禁（`check_static` + `node --test`，`--skip-gate` 跳过）→ `electron-builder --win dir` → `make_release` → `verify_release --dir <交付目录>`；旧 `dist/win-unpacked` 被占用（EBUSY）时自动回退：输出到 `dist/_build-<时间戳>/` 构建 → 临时副本 `make_release` 从该目录组装 → `robocopy /MIR` 镜像到交付目录 → 清理临时目录 → 交付目录 `Engine/resources/app.asar` 14 个第一方文件 sha256 自检；`--out` 指定交付目录（默认 `dist/川渝输气管网数字孪生监控台`）、`--no-fallback` 禁用回退、`--skip-verify` 跳过校验；日志 `artifacts/release/build-<时间戳>.log`（控制台同步输出） |
| `release.bat`（仓库根） | Windows 批处理入口（**纯 ASCII** + `chcp 65001`，避免 cmd 解析 UTF-8 中文批处理错位）：清 `ELECTRON_RUN_AS_NODE`/`NODE_OPTIONS` → 找 node → 调 `tools/build_release.mjs %*` 透传参数 → 结束 `pause`（`RELEASE_NOPAUSE=1` 可免 pause，供自动化）；退出码与 node 脚本一致 |
| `tools/check_static.mjs` | L0 静态门禁：`JS_FILES` 语法检查（`node --check`，含 `viewer/parts/*`）+ `REQUIRED` 必需路径 + `package.json` 关键字段 + **查看器脚本顺序断言**（`checkViewerScriptOrder()`：去 HTML 注释后按 `<script src="viewer/…">` 出现顺序核对 4 个 parts 各引用一次、都在 `viewer/pf-app.js` 之前、`geo-basic` 先于 `geo-path`/`geo-ladder`、`viewer/three.min.js` 先于全部 parts 且各一次；`?v=` 查询串不参与比较；不做「parts 必须连续」这类过强约束） |
| `tools/verify_all.mjs` | 一键验收编排：`static → unit → ui → shots → smoke → detail → state → perf(strict) → resource → release`，写 `artifacts/verify/<date>/result.json`；各步支持 `--skip-*` |
| `tools/verify_display.mjs` | L3 交互验收（40 项，走 `__dtApp` 公共 API 与稳定 DOM；已改用 harness 的 `launchEdge()`） |
| `tools/verify_shots.mjs` | L5 视觉基线：无头 Edge 1600×900 抓取 6 关键视图（启动/总览/详情/切站/编辑器工作区/模型库）→ `artifacts/shots/<date>/`；与 `docs/shots/` 基准图做像素差异提示（非硬门禁，顶栏 72px 不参与）；`--update-baseline` 更新基准与 `manifest.json` |
| `tools/lib/harness.mjs` | 验收公共库：`launchEdge()`（无头 Edge+CDP 会话、临时 profile 自动清理、异常/console.error 收集）、`runStep()`、`cleanEnv() / electronBinary() / artifactsDir() / writeJson()` |
| `tools/probe_viewer_resources.mjs` | 查看器资源/画质/暂停探针（V-02/V-03 固化回归；未入门禁，T-04 后继） |
| `tools/gen_licenses.mjs` | 扫描 node_modules 与随包 vendor 文件头，生成 `THIRD_PARTY_NOTICES.txt`（随交付包置于 `Engine/licenses/`） |
| `tools/README.md` | `tools/` 分层索引：根目录=交付门禁与发布链（15 个 `.mjs` + `lib/harness.mjs` + `launcher/`）；`tools/dev/`=开发探针（124）；`tools/assets/`=素材/瓦片/图标/补丁脚本（23） |
| `tools/clean.mjs` | 清理可重建产物（既有） |
| `docs/shots/` | 视觉基线：6 张 JPEG 基准图 + `manifest.json` + `复核清单.md`（抓取状态、复核要点、差异口径、更新流程） |
| `test/device-link.test.mjs` | `DeviceLink` 单测（建连超时 / 取消 / socket 身份 / line 分帧 / 拼包 / 64KB / raw / unsolicited / 重连退避 / 手动断开 / sim） |
| `test/manifest.test.mjs` | 清单生成器单测（loadStations / buildManifest / writeManifest / computeSourceHash 固定 23 文件 + 缺文件确定性 + `SOURCE_FILES` 口径断言（23 项 / 分组顺序 / 排除 vendor / 每目录至少一项 / 相对路径正斜杠）+ 与 `desktop/main.js` 的漂移守卫） |
| `test/verify-negative.test.mjs` | `verify_release` 负向用例（清单外多余文件 / 文件 sha256 不符 / sourceHash 过期必须失败）与 `harness.runStep` `requireResult` 负向用例（无结果行、ok:false 均判失败） |
| `test/check-static-order.test.mjs` | `check_static` 查看器脚本顺序断言的**负向验证**：把真实 `tools/check_static.mjs` 复制到临时根 + 最小夹具，覆盖顺序正确放行（含 `?v=` 查询串）、`geo-ladder` 先于 `geo-basic`、parts 排到 `pf-app.js` 之后、缺引用、只写在 HTML 注释里、重复引用、缺 `pf-app.js`、缺 `three.min.js`、`three.min.js` 排在 parts 之后共 8 种情形 |
| `Content/manifest.json` | 当前源码 Content 清单（生成产物，`schemaVersion: 2`，当前齐全 3 站 PJ-03 / ZX-04 / WZ-05，缺 3 站 CK-01 / NB-02 / WP-06；含 `glb` 与 `assets` GLB 资产索引） |

## 契约与口径

### `Content/manifest.json`（schemaVersion = 2；无 GLB 时为 1）

```json
{
  "schemaVersion": 2,
  "generatedAt": "ISO 时间",
  "stations": [
    { "code": "CK-01", "complete": false, "pkg": null, "res": null },
    { "code": "PJ-03", "complete": true,
      "pkg": { "name": "PJ-03.pkg", "size": 187359, "sha256": "<64 hex>" },
      "res": { "name": "PJ-03.res", "size": 22903858, "sha256": "<64 hex>" },
      "glb": { "name": "PJ-03.glb", "size": 6282920, "sha256": "<64 hex>" } }
  ],
  "missing": ["CK-01", "NB-02", "WP-06"],
  "assets": {
    "generatedAt": "ISO 时间",
    "pipeline": "editor-GLB → dedup/instance/join/prune → WebP(<=2K) → meshopt",
    "PJ-03": { "name": "PJ-03.glb", "bytes": 6282920, "sha256": "<64 hex>",
      "triangles": 129740, "drawCalls": 29, "textures": 14, "maxTex": 2048,
      "extensionsUsed": ["EXT_meshopt_compression", "EXT_texture_webp", "KHR_mesh_quantization"],
      "extensionsRequired": ["…同 extensionsUsed…"], "alerts": [],
      "sourceBytes": 39627736, "sourceSha256": "<64 hex>" }
  }
}
```

- 站场代号来自 `station-data.js` 的 `GAS_DATA.stations[].code`（`CK-01`/`NB-02`/`PJ-03`/`ZX-04`/`WZ-05`/`WP-06`）。
- `complete` 要求 `<code>.pkg` 与 `<code>.res` 同时存在；缺失侧为 `null`。
- `glb` 字段由 `gen_content_manifest.mjs` 扫描 `<code>.glb` 写入；`assets` 段由 `tools/assets/convert_stations.mjs` 写入（GLB 体积/哈希/预算/扩展），`gen_content_manifest.mjs` 生成清单时通过 `prevAssets` 原样保留，不因重生成清单丢失。
- 缺站资源包属于真实数据状态（A-01 决策项），清单如实记录；`verify_release` 对缺站只告警。

### `Engine/VERSION.txt` 与 `sourceHash`

- 字段：`version=`（package.json）、`buildTime=`（ISO）、`commit=`（`git rev-parse --short HEAD`，失败 `unknown`）、`sourceHash=`、`electron=`（`node_modules/electron/package.json` 版本，缺失回退 devDependencies）。
- `sourceHash` 口径（`computeSourceHash`）：覆盖面＝**全部第一方运行时源文件（23 项）**，按固定顺序
  `index.html → css/app.css → css/viewer.css → js/app.js → js/comm.js → js/shell.js → js/link.js → js/state/map-nav.js → js/state/data-snapshot.js → js/state/camera-motion.js → js/state/map-engine.js → js/state/detail-view.js → js/state/viewer-host.js → 管道程序化建模工具.html → viewer.html → viewer/parts/geo-basic.js → viewer/parts/geo-path.js → viewer/parts/geo-vessel.js → viewer/parts/geo-ladder.js → viewer/pf-app.js → viewer/sky.js → viewer/ui-v1.js → viewer/ui-v2.js → viewer/ui-v3.js → viewer/shot-mode.js → viewer/audit-mode.js → desktop/main.js → desktop/device-link.js → desktop/preload.js → desktop/diag-export.js`
  （分组口径：入口 html → 样式 → 展示端 js → 编辑器 html → viewer parts → viewer 主程序/增强脚本 → desktop；**排除第三方 vendor** `viewer/three.min.js` / `pako.js` / `utif.js` / `fbx-loader.js`，也不含 `viewer/parts` 之外的新生成物；排序只服务确定性哈希，不要求等于 HTML 加载顺序，后者由 `check_static` 断言）。对每个文件依次 update `相对路径 + '\0'`、文件内容、`'\0'` 后取 sha256（64 位小写 hex）；读不到的文件按空内容参与（不抛异常）。`desktop/main.js` 开发模式的 `app:info.sourceHash` 用同一算法，两处 `SOURCE_FILES` 必须逐项一致（`test/manifest.test.mjs` 有漂移守卫，直接解析 `desktop/main.js` 的字面量与导出清单比对，并断言 23 项、分组顺序、vendor 不入选、每个目录至少一项）。
- 口径变化影响：`sourceHash` 只在开发模式现算 / 打包时写入 `Engine/VERSION.txt`；改了 `SOURCE_FILES` 后旧的 `VERSION.txt`（含 `dist/win-unpacked` 里的）与新源码不再相等，`verify_release` 的 asar 比对会提示，交付前照常重新 `npm run dist` + `make_release`。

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

- 硬失败：交付目录 / Engine 缺失、`VERSION.txt` 缺失或缺字段、`manifest.json` 缺失 / 解析失败 / `schemaVersion` 不是 1 或 2、清单文件（`pkg`/`res`/`glb`）缺失 / size 或 sha256 不一致 / 文件名异常、complete 标志不一致、齐全站数为 0；`schemaVersion=2` 时还失败于：站有 GLB 但 `manifest.assets` 缺索引、GLB 文件缺失或哈希/体积与 `assets` 不一致、GLB 超预算（>15MB / drawCalls >120 / maxTex >2048）、`<code>.pkg` 的 `assets.schemaVersion !== 2` 或 `assets.sha256` 与 GLB 不一致。
- 告警（`--strict` 时升为失败）：缺站资源包、`@electron/asar` 或 `dist/win-unpacked/resources/app.asar` 缺失、app.asar 内 `index.html` / `js/app.js` / `desktop/main.js` sha256 与源码不一致（提示重新 `npm run dist`）。
- 退出码：0 通过（可带告警）；1 硬失败或 `--strict` 下有告警。

## 依赖

- 零新增依赖：Node 内置 `fs / path / vm / crypto / child_process / url / module / child_process` + `node:test`。
- 可选：`@electron/asar`（已随 electron-builder 安装，`node_modules/@electron/asar@3.4.1`，`extractFile(archive, filename) → Buffer`）；缺失时 asar 校验降级为告警。
- 运行环境：Windows + 系统自带 `robocopy` / `attrib` / `cmd`；`tools/launcher/GasTwinConsole.exe`。

## 影响面

- 改 `package.json` scripts / `build.files` → 影响 `npm run verify` 与打包内容（`desktop/crash.html` 必须留在 `desktop/**/*` 白名单内）。
- 改 `SOURCE_FILES` 或 `computeSourceHash` → 必须同步 `desktop/main.js` 内的同名口径，否则 `VERSION.txt.sourceHash` 与 `app:info.sourceHash` 不一致（`test/manifest.test.mjs` 的漂移守卫会直接判红）。
- 改 `Content/manifest.json` schema → 同步 `desktop/main.js` `readContentInfo()` 与 `tools/verify_release.mjs`。
- 改 `test/` → 只影响 `npm run test:unit`（生产构建不打包 `test/`）。

## 验收点

1. `node tools/check_static.mjs` PASS。
2. `node --test` 全绿（2026-12-24 实测 **162 项 / 162 通过 / 0 失败**，含 `device-link`、`manifest`（固定 35 文件 + 覆盖面口径 + `SOURCE_FILES` 漂移守卫）、`diag-export`、`ipc-export-diag`、`verify-negative`（交付校验与 harness 负向用例）、`data-snapshot`（数据快照入口 6 项）、`camera-motion`（投影/平移/锚点缩放 7 项）、`map-engine`（总览取景 5 项）、`viewer-diag`（诊断环/只读门面 5 项）、`tile-scheduler`（含进站预热清单 16 项）、`detail-view`（详情模板 4 项）、`viewer-host`（宿主协议 5 项）、`viewer-bridge`（宿主桥接 4 项）、`check-static-order`、`shell`、`tile-scheduler`、`link`、`comm-config` 等）。**注意**：本机 Node v22.23.4 下 `node --test test/`（目录参数）会报 `Cannot find module ...\test`，故 `test:unit` 使用 `node --test`（自动发现 `test/**/*.test.mjs`）。
3. `node tools/gen_content_manifest.mjs` 写出 `Content/manifest.json`：站场 6、齐全 3（PJ-03、ZX-04、WZ-05）、缺包 3（CK-01, NB-02, WP-06）；存在 `<code>.glb` 时 `schemaVersion=2` 并保留 `assets` 段（GLB 哈希/预算）。
4. `node tools/make_release.mjs`（无 `--allow-demo`）：源 Content 缺站 → exit 1，交付目录 mtime / 文件清单不变（已实测）。
5. `node tools/verify_release.mjs --dir <交付目录>`：正常交付 PASS（缺站仅告警）；`--strict` 下缺站 / asar 陈旧 → exit 1。
6. `npm run verify`：static + ui（40 项）+ shots（6 视图）+ smoke + detail 全绿（由主理人执行，避免 Electron 单实例锁冲突）。2026-12-23 第四轮实测：static 1.1 s / ui 18.0 s / shots 25.2 s / smoke 2.9 s / detail 12.3 s，总 60 s；shots 差异提示 0、`pageErrors` 0。**smoke 现含诊断包真机 IPC 往返**：`SMOKE_RESULT.checks.diag = {ok, path(basename), verified, error}`，经 `dt.app.exportDiag({smoke:true, marker:'SMOKE_DIAG'})` 落盘 → 回读校验 → 删除临时文件，失败即入 `out.errors` 并使 `out.ok=false`（即 smoke 步骤会红）。
7. `npm run verify:shots`：6 视图全部捕获且状态断言通过 → exit 0；像素差异仅写入 `warnings`（`meanPct > 0.35%` 或 `changedPct > 1.5%` 时提示人工复核）。实测二次运行与基准：`01-boot` 0% / `02-overview` 0.13–0.15% / 其余 ≤0.01%。
8. `release.bat --allow-demo` / `npm run build:release -- --allow-demo`（2026-12-23 实测）：完整流程（含门禁）196.8 s、`--skip-gate` 131.8 s，均 exit 0；本机旧 `dist/win-unpacked` 被 360 锁住 → 自动回退模式生效（`dist/_build-<ts>` 构建 → 临时 make_release → robocopy /MIR → 清理 20–30 s），`--out dist\_selftest_release` 自测交付目录 `verify_release` PASS（缺站 + 旧 asar 告警 3 项）、交付目录 asar 自检 **14 文件 0 不一致**。`release.bat` 必须保持纯 ASCII（中文行会被 cmd 按字节错位解析出 `'击' is not recognized`），中文提示统一由 `build_release.mjs` 输出。

## 工具分层（2026-12-23 T-03）

- `tools/` 根目录仅保留交付门禁与发布链稳定脚本（9 个 `.mjs` + `lib/harness.mjs` + `launcher/` + `README.md`）；`package.json` 的 npm script 只引用根目录路径。
- 历史开发探针（`probe_* / check_* / verify_* / shoot_* / render_* / diag_jank / perf_display / cdp.mjs` 等 119 个）移入 `tools/dev/`；素材/瓦片/图标/补丁脚本（21 个，含 `fetch-tiles.js`、`make_*.py`、`patch_*.py`）移入 `tools/assets/`。搬迁为 `git mv`（历史保留）；仅 `tools/dev/verify_webview.js` 与 `tools/assets/fetch-tiles.js` 的根路径由 `..` 修正为 `../..`，其余均使用本机绝对路径或同目录 `./cdp.mjs`，不受影响。
- 全量脚本语法检查：根目录/`lib/`/`dev/`/`assets/*.js` 共 130+ 文件 `node --check` 通过（0 语法错误）。

## 已知限制

- 当前源码 `Content/` 齐全 3 站（PJ-03、ZX-04、WZ-05；`Content/*.res` 走 git-lfs）；缺 3 站包（CK-01、NB-02、WP-06），`make_release` 默认拦截（A-01 决策项，不擅自补包）。
- 交付目录代码签名未做（B-04），已在 `交付说明.txt` 记为已知限制。
- `dist/win-unpacked` 可能落后于源码：`verify_release` 的 asar 比对会告警，交付前必须重新 `npm run dist`（或直接 `release.bat`）。
- 安全软件（360 文件过滤驱动等）长时间锁住 `dist/win-unpacked/resources/app.asar` 时：`build_release.mjs` 自动回退，交付目录是新构建、旧 `dist/win-unpacked` 保持残缺不动；此时 `verify_release` 的 asar 比对仍读旧目录，会报 2 条陈旧告警（脚本追加「交付目录 app.asar 自检」核对真实交付物）。锁释放/重启后自动回到常规模式。

## 变更记录

| 日期 | 变更 | 说明 |
|---|---|---|
| 2026-12-23 | 建立本模块文档；新增 `tools/gen_content_manifest.mjs`、`tools/verify_release.mjs`、`test/device-link.test.mjs`、`test/manifest.test.mjs`、`Content/manifest.json`；`tools/make_release.mjs` 增源 Content 清单预检（`--allow-demo`）、交付目录 manifest、`Engine/VERSION.txt`、`交付说明.txt`（保留 robocopy / wer 改名 / licenses / 隐藏 / 启动器行为）；`package.json` 增 `test:unit` / `manifest` / `verify:release`（`test:unit` 用 `node --test` 以适配本机 Node 行为） | backend |
| 2026-12-23 | 第四轮 T-03：新增 `tools/lib/harness.mjs`，`verify_all.mjs` / `verify_display.mjs` 改用公共 harness（输出结构与 40 项断言不变）；`tools/` 分层：根目录 9 个稳定脚本 + `dev/`（119）+ `assets/`（21）+ `launcher/` + `README.md`；`package.json` 增 `verify:ui` / `verify:shots` | backend |
| 2026-12-23 | 第四轮 T-05：新增 `tools/verify_shots.mjs` + `docs/shots/`（6 张基准图、`manifest.json`、`复核清单.md`）；纳入 `verify_all` 为 `shots` 步骤（差异仅提示，退出码由捕获与状态断言决定） | backend |
| 2026-12-23 | 第五轮 smoke 补强：`desktop/main.js` 的 `runSmokeTest()` 增诊断包真机 IPC 往返断言（`dt.app.exportDiag({smoke:true, marker:'SMOKE_DIAG', ts:'fixed'})` → 校验 `path` 在 `logDir()`、basename 合 `diag-YYYYMMDD-HHMMSS(-n)?.json`、文件存在、回读 `smoke/marker` → 删除临时文件），摘要写 `SMOKE_RESULT.checks.diag = {ok, path(basename), verified, error}` 并参与 `out.ok`，失败入 `out.errors`；`test/ipc-export-diag.test.mjs` 6 → 7 项（同口径纯 Node 断言，防 smoke 判定条件漂移）；`node --test` 64 项全绿；**未跑** `npm run verify`（主理人执行） | backend |
| 2026-12-23 | 打包工具：新增 `tools/build_release.mjs` + 根目录 `release.bat`（`package.json` 增 `build:release`）——一条命令完成预检/门禁/electron-builder/make_release/verify_release；旧 `dist/win-unpacked` 被锁时自动回退 `dist/_build-<ts>` + 临时 make_release + robocopy /MIR + 交付 asar 自检；`--out` / `--skip-gate` / `--skip-verify` / `--allow-demo` / `--no-fallback`；日志 `artifacts/release/`；实测回退模式 exit 0（完整 196.8 s / `--skip-gate` 131.8 s） |
| 2026-12-23 | 第五轮 V-05 收尾：`SOURCE_FILES` 扩到**全部第一方运行时源文件 23 项（后续补入 state/vendor 等共 27 项）**（入口 html → 样式 `css/app.css`/`css/viewer.css` → 展示端 `js/app.js|comm|shell|link` → `管道程序化建模工具.html` → `viewer/parts/geo-{basic,path,vessel,ladder}.js` → `viewer/pf-app.js` → `viewer/sky|ui-v1|ui-v2|ui-v3|shot-mode|audit-mode.js` → `desktop/main|device-link|preload|diag-export.js`；**排除** vendor `three.min.js`/`pako.js`/`utif.js`/`fbx-loader.js`），`desktop/main.js` 同步；`test/manifest.test.mjs` 改为固定 23 文件 + 缺文件确定性 + **覆盖面口径断言**（23 项去重 / 分组顺序 / vendor 不入选 / 每目录至少一项 / 相对路径正斜杠）+ 两处 `SOURCE_FILES` **漂移守卫**；`tools/check_static.mjs` 新增 `checkViewerScriptOrder()`（剥 HTML 注释解析 `<script src="viewer/…">` 顺序：4 个 parts 各一次、都在 `pf-app.js` 之前、`geo-basic` 先于 `geo-path`/`geo-ladder`、**`viewer/three.min.js` 各一次且先于全部 parts**，不做 parts 连续约束）；新增 `test/check-static-order.test.mjs` **8 项负向验证**（证明门禁真会红，含 three 缺失/后置）；实测 `npm run check` PASS(16 JS files) / `node --test` 63 项全绿；**未跑** `npm run verify`（主理人执行）；`Content/manifest.json` 与未跟踪 `PJ-03/ZX-04` 包未动，`dist/win-unpacked` 的 `VERSION.txt.sourceHash` 属陈旧值需重新 `npm run dist` | backend |
| 2026-12-23 | 文档漂移修正（只改文档，不动代码）：`Content/manifest.json` 描述与示例更新为实际 `schemaVersion=2`（含 `glb` 与 `assets` 段、`prevAssets` 保留口径）；齐全站数由 1 站 WZ-05 更正为 3 站（PJ-03 / ZX-04 / WZ-05）、缺 3 站（CK-01 / NB-02 / WP-06）；`verify_release` 硬失败补 `schemaVersion` 允许 1 或 2 与 GLB `assets` 哈希/体积/预算（>15MB、drawCalls >120、maxTex >2048）及 `.pkg.assets` 一致性校验口径；验收点 3 与已知限制同步 | backend |
