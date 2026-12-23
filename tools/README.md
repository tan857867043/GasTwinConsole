# tools/ 索引（T-03 分层）

> 约定：根目录只放**交付门禁与发布链**的稳定脚本；开发探针/一次性验证脚本在 `tools/dev/`；素材、瓦片、图标、补丁等制品生成脚本在 `tools/assets/`。
> `package.json` 的 npm script 只引用根目录稳定路径；新增门禁脚本请复用 `tools/lib/harness.mjs`，产物写 `artifacts/`（已 gitignore）。

## 根目录（稳定入口，交付门禁 + 发布链）

| 文件 | 层 | npm 命令 | 说明 |
|---|---|---|---|
| `check_static.mjs` | L0 静态门禁 | `npm run check` | 关键 JS 语法检查（`node --check`，含 `viewer/parts/*`）+ 必需文件/目录 + `package.json` 关键字段 + 查看器脚本顺序断言（parts 各引用一次、都在 `pf-app.js` 之前、`geo-basic` 先于 `geo-path`/`geo-ladder`、`viewer/three.min.js` 先于全部 parts） |
| `verify_display.mjs` | L3 交互验收 | （`npm run verify` 内） | 无头 Edge + CDP 走 `window.__dtApp` 公共 API 与稳定 DOM，40 项交互/竞态/通讯/关于面板断言 |
| `verify_shots.mjs` | L5 视觉基线 | `npm run verify:shots`（`verify` 内） | 抓取 6 个关键视图到 `artifacts/shots/<date>/`，与 `docs/shots/` 基准图做差异提示（非硬门禁）；`--update-baseline` 更新基准；说明见 `docs/shots/复核清单.md` |
| `verify_all.mjs` | 一键验收编排 | `npm run verify` | 串行：`static → ui → shots → smoke → detail`，写 `artifacts/verify/<date>/result.json`；支持 `--skip-ui / --skip-shots / --skip-detail` |
| `probe_viewer_resources.mjs` | 指标探针（未入门禁） | — | 无头 Edge 量测查看器切站资源释放、画质降级矩阵、暂停停 rAF（V-02/V-03 回归用；绝对 FPS 与 `.pkg/.res` 路径待参照机标定，T-04 后继并入预算） |
| `gen_content_manifest.mjs` | 发布链 | `npm run manifest` | 扫描 `Content/` 生成 `manifest.json`（6 站齐全/缺包/哈希）；导出函数供发布/校验复用 |
| `make_release.mjs` | 发布链 | `npm run release` 第二步 | 组装交付目录：源 Content 清单预检（缺站默认失败，`--allow-demo` 放行）→ Engine/Content → `Engine/VERSION.txt` → `交付说明.txt` |
| `build_release.mjs` | 发布链（一键编排） | `npm run build:release`；根目录 `release.bat` | 一条命令构建发行版：预检（缺站询问/`--allow-demo`）→ 门禁（`--skip-gate`）→ `electron-builder --win dir` → `make_release` → `verify_release`；旧 `dist/win-unpacked` 被锁时自动回退 `dist/_build-<ts>` 构建 + robocopy /MIR + 交付 asar 自检；日志 `artifacts/release/` |
| `verify_release.mjs` | 发布链 | `npm run verify:release` | 独立校验交付目录：VERSION 字段、manifest 哈希、app.asar 与源码一致性（`--strict` 告警升级为失败） |
| `clean.mjs` | 清理 | `npm run clean` | 清理可重建产物（`artifacts/` 等） |
| `lib/harness.mjs` | 公共库 | — | 验收 harness：`ROOT/NODE/sleep/artifactsDir/cleanEnv/electronBinary/writeJson/makeChecks`；`launchEdge()`（无头 Edge+CDP 会话，自动清理 profile）；`runStep()`（子进程步骤 + `SMOKE_RESULT/DETAIL_RESULT` 解析） |
| `launcher/GasTwinConsole.exe`、`launcher/launcher.c` | 发布输入 | — | 交付目录启动器成品与源码（`make_release` 直接复制；不是脚本） |

### 门禁标准（与 `docs/优化计划_2026-12-23.md` §6 对应）

- L0 `npm run check` → L1 `npm run test:unit`（`node --test`，`test/*.test.mjs`）→ L2 `npm run smoke` / `npm run detail`（Electron 主进程 hermetic 自检）→ L3 `verify_display` → L5 `verify_shots` → 一键 `npm run verify`。
- 单脚本目标 < 90 s：`verify_display` ~60 s、`verify_shots` ~25 s、`smoke/detail` 各 ~10–25 s（本机实测区间）。
- 新增门禁脚本必须：零第三方依赖、临时数据用 `os.tmpdir()`/临时 userData、运行结束清理、失败给出中文原因、产物写 `artifacts/`。
- Electron 环境坑：宿主可能注入 `ELECTRON_RUN_AS_NODE=1`，统一用 harness 的 `cleanEnv()`；同一时间只运行一个 Electron 自检实例（单实例锁）。

## `tools/dev/`（开发探针与一次性验证，共 124 个）

历史迭代中针对具体问题写的 CDP 探针/截图/对比脚本（`probe_*`、`check_*`、`verify_*`、`shoot_*`、`render_*`、`diag_jank.mjs`、`perf_display.mjs`、`test_dive_math.mjs` 等）。

- `probe_station_load.mjs`（外部模型加载稳定性）：用真实 Electron（走 `gt-res://` Content 资源包）+ CDP 驱动 `__dtApp.gotoStation/closeDetail`，记录每站进站的 detail/scene/loaded/holo 耗时、模型来源（`saved`/`published`/`demo`）、缓存命中、`__pfLoadTiming`（`saved`/`fbx`/`warm`/`decodes`）与资源缺失标记；支持 `--stations=pj,zx,wz --rounds=1 --out=artifacts/...`。
- `probe_holo_preview.mjs`（点云预览/全息残留）：真实 Electron + CDP，逐站冷/热进站采样 `skelHidden`、`__pfHolo` 阶段、`pfPreviewState`（active/opacity/target）与暂停/运行态，并在骨架屏收起后各时间点截图；用于回归「命中缓存切站时点云预览必须随短版全息淡出」；`--stations=pj,zx,wz`。
- `probe_camera_seq.mjs`（切站相机时序）：真实 Electron + CDP 逐站采样 `PF.getViewState()`（overview/finalView/cam/userMoved/autoAdvance/holo 阶段）；`--leak=1` 复现「上一站用户旋转后点击后台预构建中的下一站」并断言加载期机位立刻属于目标站、不继承上一站 `userMoved`。

- `ab_parts_equiv.mjs`（V-05 第一批）：`viewer/parts/geo-*.js` 与搬迁前 `pf-app.js` 原实现的**旧/新等价性 A/B 探针**（Node + `viewer/three.min.js` 核心，不开浏览器；42 个函数/常量、35 项用例，比对返回值/几何/矩阵指纹）。需要搬迁前的旧源：`--old=<path>` > `E:/PY/_v05_backup/pf-app.js.bak` > `git show <--rev>:viewer/pf-app.js`（本批提交后必须用 `--old/--rev` 指向搬迁前版本）。**开发探针，非门禁**；只覆盖非 canvas 函数（`textSprite`/`vesselLabel`/`vesselHLabel`/`mkCapRedPlate`/`mkCapPlateTex` 需 DOM，不在其内）。
- **不是门禁**，不参与 `npm run verify`；路径/端口/页面结构可能已随迭代失效。
- 多数脚本直接写死本机绝对路径（`E:/PY/管道建模工具/...`）与固定 CDP 端口（`cdp.mjs` 默认 9344），需要先手工用该端口启动 Edge（`--remote-debugging-port=9344`）或本地静态服务器（部分脚本用 `SRV_PORT` 8936）。`cdp.mjs` 为本目录共用小工具（43 个探针以 `import './cdp.mjs'` 使用，故与探针同目录）。
- 若要复活某个探针作为常规回归，请改成复用 `tools/lib/harness.mjs` 的 `launchEdge()`，产物写 `artifacts/`，再移到根目录并在本表登记。
- 新探针默认放这里，不要再堆到根目录。

## `tools/assets/`（素材与制品生成脚本，共 21 个）

- 瓦片/地形/底图：`fetch-tiles.js`（Esri 瓦片下载，输出 `tiles/`）、`make_hillshade.py`、`make_lowzoom_tiles.py`、`make_overview_dem.py`、`make_station_terrain.py`。
- 图标/贴图/模型：`make_icon.ps1`、`make_pipe_icon.ps1`、`make_fbx_texture_probe.py`、`make_mudvalve_compare.py`、`measure_plug_hd.py`、`_plug_profile.npy`、`cap_*.py` / `cap_lockring_spec.md`（阀盖/锁环造型参考资料与探针）。
- 一次性补丁与打包：`patch_index_v1.py`、`patch_index_v2.py`、`patch_seamless_v1.py`、`patch_ui_v2.py`、`patch_ui_v3.py`、`patch_viewer_v1.py`、`repack_zip_fast.py`。
- 这些脚本多为历史手工执行（Python/PS/Node 混合，部分依赖本机路径或外部服务）；**重新生成制品前先确认输出目标与备份**，不要在发布流水线中自动执行。
- 素材生成的交付口径见 `docs/站点资源制作与交付方案.md`；缺站资源策略为待拍板决策 1。

## 新增脚本流向速查

| 需求 | 去处 | 是否改 `package.json` |
|---|---|---|
| 交付必过的检查/验收 | 根目录 + `tools/lib/harness.mjs`，并在本 README 登记 | 是（加 `npm run …`，必要时接入 `verify_all.mjs`） |
| 排查某问题的临时探针 | `tools/dev/` | 否 |
| 重新生成瓦片/图标/模型等素材 | `tools/assets/` | 否 |

## 重构新增工具（2026-12-23）

- `tools/assets/export_station_glb.mjs`：Electron CDP 从已加载站场场景调用 `PF.buildStationGLB` 分块导出源 GLB。
- `tools/assets/convert_stations.mjs`：gltf-transform 离线压缩（dedup/instance/join/prune → WebP ≤2K → meshopt）并写 `Content/*.glb`、更新 `manifest.json` 与 `.pkg.assets`。
- `tools/verify_state.mjs` / `tools/verify_perf.mjs` / `tools/verify_resource.mjs`：组合态、交互水准（gate/strict 两档）、连续切站资源闭环硬断言，均已并入 `verify_all.mjs`。
- `tools/assets/make_lowzoom_tiles.py --pad-only`：z9 外圈 5 圈补位（只复制不重采样）。
