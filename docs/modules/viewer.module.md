# MOD-VIEWER 三维查看器/编辑器 — 模块文档

> 项目唯一项目级文档：《项目总纲》`项目总纲.md`（模块索引 / IPC 契约 / 变更记录）。本文件只记 MOD-VIEWER 的细节与契约。

## 职责

`viewer.html`（展示端只读入口，静态 `body.viewer`，仅加载查看器必需脚本与旧 `.res` 回退所需的 pako/utif/fbx-loader）+ `管道程序化建模工具.html` + `viewer/pf-app.js`：管道/设备/阀门的程序化三维建模与编辑（Canvas 交互不在此页，编辑器为 Three.js 场景）以及展示端只读查看器（`?viewer=1`）。宿主 iframe/webview 现统一加载 `viewer.html`；编辑器入口保留完整 DOM 与 ui-v2/v3/shot/audit 脚本并通过 `?viewer=1` 兼容旧链接。

- 负责：Three.js 场景与渲染管线（白昼天空/日光阴影/PBR/IBL/后处理链）、程序化站场构建与全息生成转场、站场缓存与后台预热、自适应画质与降级矩阵、资源归属与释放、编辑态项目/模型库/发布、只读查看器（`VIEWER=true`）的切站/暂停/主题/相机控制。
- **不负责**：宿主展示端（`index.html`/`js/*`/`css/*`，属 MOD-RENDERER）、桌面主进程与 preload（`desktop/*`，属 MOD-DESKTOP）、构建与验收脚本（`tools/*` 主体，属 MOD-BUILD）、`station-data.js` 数据口径、几何算法/格式解析（后端边界）。

## 入口与脚本加载顺序

`viewer.html`（`<body class="viewer">` 固定只读模式；`pf-app.js` 以 `document.body.classList.contains('viewer')` 得出 `VIEWER`，加载 station-data / three / pako / utif / fbx-loader / sky / 4 个 parts / meshopt_decoder / GLTFLoader / station-machine / pf-app / ui-v1，不加载编辑器 DOM 与 ui-v2/ui-v3/shot/audit；保留最小隐藏占位节点满足只读路径通用函数）。pako/utif/fbx-loader 必须保留：旧 `.res` 回退路径与 `export_station_glb.mjs` 强制旧路径导出都依赖 FBX 解析，跳过会导致外置模型/贴图静默丢失。编辑器入口 `管道程序化建模工具.html` 仍按以下顺序加载全局脚本（无构建层）：

1. `viewer/three.min.js`（r149 全局 `THREE`）
2. `viewer/pako.js`、`viewer/utif.js`、`viewer/fbx-loader.js`（编辑器与查看器均加载，供旧 `.res`/FBX 回退与源 GLB 导出）
3. `viewer/sky.js`（Preetham 天空）
5. `viewer/parts/geo-basic.js` → `geo-path.js` → `geo-vessel.js` → `geo-ladder.js`（V-05 第一批：`pf-app.js` 的纯几何工厂，挂 `window.PF_PARTS.<key>`；**必须在此处、`pf-app.js` 之前同步加载**，顺序有依赖：`geo-basic` 先于 `geo-path`/`geo-ladder`）
6. `viewer/pf-app.js`（主程序，单一 IIFE；编辑器与查看器共用；IIFE 顶部把 parts 导出解构成同名局部标识符）
7. `viewer/ui-v1.js`（查看器增强）；`ui-v2.js`、`ui-v3.js`、`shot-mode.js`、`audit-mode.js` 仅编辑器模式加载，`?viewer=1` 跳过以缩短启动

运行时对外全局对象是 `window.PF`（编辑器 + 查看器共用），诊断钩子为 `window.__pf*`（见下节）；**`PF_PARTS` 为 parts→pf-app 的私有装配命名空间，非对外 API，第三方/宿主不得依赖；对外契约仍只有 `window.PF`**（`window.PF_PARTS` 仅用于 `viewer/parts/*.js` 向 `pf-app.js` 单向传函数引用）。展示端以 `<iframe id="modelFrame">`（浏览器）或 `<webview id="modelFrame">`（Electron，`viewer-preload.js`）加载 `viewer.html?...&viewer=1`。

## 拆分文件：`viewer/parts/*.js`（V-05 第一批 · 纯搬迁）

`pf-app.js` 仍是单一 IIFE（隐式状态多，只能逐批搬）。第一批只搬**自包含纯函数**——仅依赖入参、全局 `THREE`、纯常量（`PI`/`D2R`/`V3`）与同批搬出的纯函数；**不搬**任何依赖闭包状态的函数（`ST`/`MAT`/`LMAT`/`VIEWER`/`DET`/`seg`/`lodN`/`boltCount`/`uid`/`nid`/模块级缓存/`renderer` 等）。

| 文件 | 命名空间 | 行数 | 导出（`window.PF_PARTS.<key>`） |
|---|---|---|---|
| `viewer/parts/geo-basic.js` | `geoBasic` | 331 | `tube` `boxAt` `p3` `trs` `textSprite` `frameFor` `densifyPath` `clipMeshSDF` `clipBelowGround` `paintMeshSDF` `groundDivePts` `GROUND_CLEAR` `GROUND_DIVE_DEG` `GROUND_SLANT_DEG` |
| `viewer/parts/geo-path.js` | `geoPath` | 157 | `buildPath` `samplePath` `nearestOnPath` `valveBodyRadius` `plugBodyRadius`（依赖 `geoBasic.p3`） |
| `viewer/parts/geo-vessel.js` | `geoVessel` | 327 | `vesselVGeom` `vesselVSurfacePoint` `vesselVOutsideFactor` `devYaw` `devLocalP` `devWorldP` `devWorldD` `manualNozzleSpecV` `vesselHGeom` `vesselHSurfacePoint` `vesselHOutsideFactor` `manualNozzleSpecH` `vesselLabel` `vesselHLabel` `mkCapRedPlate` `mkCapPlateTex` `roundedPlateGeo` |
| `viewer/parts/geo-ladder.js` | `geoLadder` | 349 | `ladderClamp` `ladderDims` `ladderWarn` `ladderParts` `ladderBox` `ladderBeam` `ladderRound` `ladderFlight` `ladderDeck` `ladderRungs` `ladderVertical`（依赖 `geoBasic.trs`） |

约定（新增或继续拆时遵循）：

- 每个 parts 文件是独立 IIFE，只用 `THREE` 与自己的局部常量；不改 `window` 上除 `PF_PARTS` 以外的任何东西。
- `pf-app.js` 顶部（`const V3 = …` 之后）是唯一的绑定处：`const { … } = PF_PARTS.<key>;`，**调用点一律保持原样**；给 parts 加导出必须同步改绑定块 + HTML 的 `<script>` 顺序 + `tools/check_static.mjs` 的 `JS_FILES` + 本表。
- **仍在 `pf-app.js` 里、不得轻易搬**（依赖闭包状态或共享材质缓存）：`seg`/`lodN`/`DET`/`boltCount`、`MAT.*`/`LMAT` 相关（`weldRing` `flangeHalfGeo` `flangeAssembly` `flangeMesh` `supportMesh` `teeMesh` `reducerMesh` `sweepVarR` `tubeFromPath` `flatCapMesh` `roundCapMesh` `handwheelGroup` `valveEndFlange` `plugBarrel` `plugJoint` `valveBarrel` `nozzle` `deviceMesh` `ladderMats`/`ladderMesh`）、`ST` 相关（`groundAt` `groundCrossings` `autoNozzlesForVessel/H` `pipeEndNear`）。
- 共享源码指纹口径 `desktop/main.js:SOURCE_FILES` / `computeSourceHash` 目前含 `viewer/pf-app.js` 而不含 `viewer/parts/*.js`（属 MOD-DESKTOP/MOD-BUILD，由主理人决定是否纳入）。

## 与宿主消息契约（`pf-*`）

宿主 → 查看器（`postMessage`；桌面端经 `viewer-preload.js` 把 `pf-viewer-command` 派发为 guest `window` message）：

| 消息 | 载荷 | 行为 |
|---|---|---|
| `pf-viewer-resume` | `{id?}` | 结束暂停并**恢复主循环 rAF**；带 `id` 时表示进站意向（目标不是当前/排队站则先隐藏上一站并停全息/点云） |
| `pf-viewer-pause` | 无 | 暂停渲染 + 取消相机动画 + **停主循环 rAF**（`pfHolo.on` 时按设计不暂停）；触发后台预热排队 |
| `pf-viewer-theme` | `{mode: 'light'\|'dark'\|'real'\|'deepday'}` | 主题切换（宿主白昼用 `deepday`），并确保持主循环在跑 |
| `pf-viewer-hud` | `{on}` | 收/展查看器自带 HUD |
| `pf-viewer-inset` | `{right, bottom}` | 右侧面板/底部按钮安全区（CSS 变量） |
| `pf-viewer-resize` | 无 | 重新量测视口并 `resize()`（内部走 `applyQuality`） |
| `pf-switch-station` | `{id}` | 切站（缓存命中则 `showCached`，否则构建 → 分片预热 → 全息生成 → 入缓存） |

查看器 → 宿主（浏览器走 `parent.postMessage`；桌面端走 `window.__viewerBridge.post`）：

| 消息 | 载荷 | 语义 |
|---|---|---|
| `pf-viewer-ready` | 无 | 引擎初始化完成，可接收切站/主题指令 |
| `pf-viewer-error` | `{code, message, fatal?, recoverable?}` | 致命失败（`WEBGL_INIT_FAIL` 等）或上下文丢失（`WEBGL_CONTEXT_LOST`，可恢复） |
| `pf-viewer-restored` | 无 | WebGL 上下文恢复 |
| `pf-viewer-switched` | `{id, cached?}` | 目标站场景已切换（宿主据此推进相机/收加载层） |
| `pf-holo-done` | `{id}` | 两段式全息生成/实体化结束 |
| `pf-station-cached` | `{id, ok?, failed?, evicted?, why?}` | 站场进入缓存 / 预热失败 / 被淘汰 |
| `pf-key` | `{key}` | 查看器内按键转发给宿主 |

## 资源归属与释放规则（V-02 · ADR-VIEWER-001）

站场组（`world`/`modelsG` 及其缓存副本）里混着两类资源，释放按归属区分：

- **共享资源（绝不 dispose）**：共享材质 `MAT.*`、`LMAT`、`markMatCache`/`markTexCache`、地面与手柄常驻贴图、`AXIS_TAG` 共享 Sprite 材质、天空/网格/背景等场景常驻对象。
- **自建资源（`userData.ownMaterial === true`）**：文字贴片 Sprite、设备/盲板铭牌、标牌、手柄线框与透明命中盒等；其材质贴图（`map/alphaMap/normalMap/...`，不含 `envMap`）随材质一起自建。

统一入口 `disposeOwnedTree(root)`（`pf-app.js`，重建段）：

1. 遍历 `Mesh / Line / Points / Sprite`；几何一律 `geometry.dispose()`（**跳过 Sprite 几何**：three r149 中 `Sprite` 共用模块级单例 `_geometry`，释放会波及全场景 Sprite）；
2. 仅 `userData.ownMaterial` 的材质参与释放；材质可为数组；按对象 `Set` 去重（同一自建材质可能挂多个网格，如 `rp1/rp2` 共用盲板标牌材质）；
3. 每个自建材质按 `PF_TEX_SLOTS` 释放实际存在的贴图槽（去重；`WHITE_TEX`/`BLACK_TEX`/`pfWhite1`/`pfRoughTex`/`groundTex`/`markTexCache` 等共享常量跳过；**不动 `envMap`**）；
4. 最后 `material.dispose()`。

调用点与语义：

| 位置 | 规则 |
|---|---|
| `clearGroup(g)` | 清空并释放子对象（统一走 `disposeOwnedTree`；修复原先漏 `Points`/数组材质/其余贴图槽） |
| `removeWorldSel(type, id)` | 增量重建移除构件，同样走 `disposeOwnedTree`（原先只释放几何） |
| `disposeStationCache(c)` | `fbxDisposeGroup`（`snap.models` 的 FBX 贴图/材质/几何）→ `c.w`/`c.m` 走 `disposeOwnedTree` → `scene.remove` → `root.clear()` → `c.w = c.m = null`；共享材质保留（避免黑模） |
| `discardBuildGroups(g)` | 切站中断（`discardGroups`）、后台预热作废、构建期间被新切站打断等"丢弃新建组"路径统一走它：释放 + `scene.remove` |
| `PF.dispose()` / `pagehide` | 幂等（二次调用返回 `false`）：停主循环/相机动画 → 释放后期/AO/SSR/环境反射/预热 RT → `renderer.dispose()`；编辑器刷新与截图导出（`exportPNG` 同步 `render → toDataURL`）不经过这里 |

## 画质降级矩阵（V-03 · ADR-VIEWER-002）

档位 `qLevel`（2 高 / 1 中 / 0 低）由自适应 `adaptQuality` 驱动（仅 `VIEWER`；帧间隔均值 >21ms 降档、<18ms 升档，进站/全息/点云等待期间不采样）。`applyQuality()` 管像素比 / AO / 阴影贴图尺寸；`postRender()` 管 SSR / Bloom / FXAA 的 **pass 门控**（不改写用户/主题的 `post.bloomOn`、`ssr.enabled`，升档自动恢复原路径）。

| 档位 | dpr（上限） | AO | SSR | Bloom | FXAA | 阴影贴图 |
|---|---|---|---|---|---|---|
| 高 2 | `min(2, devicePixelRatio)` | 按 `ao.want` | 开（`qLevel>1`） | 开 | 开 | 4096² |
| 中 1 | `min(1.25, devicePixelRatio)` | 开 | 关 | 开 | 开 | 2048² |
| 低 0 | `min(0.8, devicePixelRatio)` | 关（`ao.perfOk=false`） | 关 | 关（跳过 5 个全屏 pass，`tBloom` 接 1×1 黑贴图） | 关（跳过 `rtFX`，`matFinal` 直出屏幕） | 1024² |

- **阴影分档**：`setShadowQuality(size)` 改 `sun.shadow.mapSize` 前必须 `shadow.map.dispose(); shadow.map = null`（three 在 `shadow.map` 非空时直接复用旧贴图）。预热期临时缩到 256² 的恢复逻辑改为按当前 `qShadowSize` 恢复（预热期间档位被切换也正确）。任何档位都不关 `renderer.shadowMap.enabled`（关掉后已编译材质不会重编译，阴影回不来）。
- **已接受折中**：`post.rtScene` / `ao.rtScene` 的 MSAA 4x 在创建时固定（`postInit`/`aoInit`），运行期降档不重建 RT，避免切换抖动与 RT 资源反复重分配；降档收益来自像素比与 pass 裁剪。
- **停 rAF**：主循环改为 `loopSchedule/loopStop`（`loopPausedNow` 判定 `document.hidden` 或 `VIEWER && viewerPaused && !pfHolo.on`）。暂停时 `cancelAnimationFrame` 不空转、清 `qLast/qFrames/qTime`；恢复时机：`pf-viewer-resume`、`visibilitychange` 变可见、`__pfNextPaint`、`__pfTheme`、`__pfSetQuality`/`applyQuality`、`switchStation`、`pfShowStationPreview`、`pfHoloStart`。
- **环境反射节流**：`loop` 内观察中心移动触发重拍的最短间隔从 800ms 提到 **2000ms**（`cam.target` 移动 > 7m 才标记脏）；`envMarkDirty()` / `envCaptureNow(true)`（主题/站点变化）保持即时。

## GLB 资产契约（导出 / 加载）

**导出（`PF.buildStationGLB`，`viewer/pf-app.js` 内 `buildStationGLB` / `getMat`）**

- **色彩空间**：glTF 规范 `baseColorFactor` 为线性值；场景材质 `m.color` 已是渲染器直接使用的线性值（`libMat` 已 `convertSRGBToLinear`，程序化 / FBX 材质同处线性空间），导出端**不再做第二次 sRGB→线性转换**，直接写 `[col.r, col.g, col.b, alpha]`；`emissiveFactor` 同样直接写材质已有的线性 `emissive`。
- **Alpha 契约**：`transparent || opacity < 1` → `alphaMode: 'BLEND'`；否则 `alphaTest > 0` → `alphaMode: 'MASK'` + `alphaCutoff = alphaTest`（夹到 0..1）；否则省略（规范默认 `OPAQUE`）。叶片等镂空贴片（`libLeafTex` 用 `clearRect` 留透明，透明区 RGB 为黑）必须走 `MASK`，漏掉会把透明区渲成黑块。`getMat` 的去重 key 含 `alphaMode` 与 `MASK` 的 `alphaTest`。
- **几何属性**：`POSITION` / `NORMAL` / `TEXCOORD_0`；不写 `COLOR_0`（不导出 `vertexColors`）与 `TANGENT`。
- **不在 GLB 契约内（导出器不写，展示端按运行时配置/材质微调补齐）**：灯光、阴影、环境贴图/IBL、渲染器色调映射与曝光（glTF 2.0 核心无灯光，本管线不使用 `KHR_lights_punctual`）；材质侧的 `envMapIntensity`、`__pfGrade` 明暗/饱和度、`emissiveIntensity`、`clearcoat` / `specularIntensity`、法线/凹凸强度、`flatShading` / `wireframe`、`vertexColors`、`occlusionMap` 等（只导出 `baseColorFactor` / `metallicFactor` / `roughnessFactor` / `baseColorTexture` / `normalTexture` / `alphaMode` / `alphaCutoff` / `emissiveFactor` / `emissiveTexture` / `doubleSided`）。
- 体积 / 面数 / draw call / 贴图预算与 `.pkg.assets` 索引由离线管线与发布门禁校验（`tools/assets/convert_stations.mjs`、`tools/verify_release.mjs`，属 MOD-BUILD）。

**加载（`loadStationGLB`，`.pkg.assets.schemaVersion >= 2` 路径）**

- mesh：`castShadow = !anyTransparent`（任一材质 `transparent` 或 `opacity < 1` 的 mesh 只 `receiveShadow` 不投射，避免透明面投出黑块）；`receiveShadow = true`；`matrixAutoUpdate = false`；`map.anisotropy = min(8, maxAnisotropy)`。GLTFLoader 产出的 Mesh 默认 `castShadow/receiveShadow` 均为 `false`（three `Object3D` 默认值），不显式开启则只开 `shadowMap` 也不会有任何投影。
- 材质：所有 `MeshStandardMaterial` 走 `pfAttachGrade(m)`（含 `pfAttachAO` 间接光 AO 与明暗/饱和度 shader 注入），与程序化 / FBX 路径同一套观感。
- **材质微调同步**：读取 `.pkg` 的 `model.models[].mats`（key 为 `材质名#序号`），按去掉尾部 `#\d+` 的 base 名匹配 GLB 材质名，逐字段复用 `pfApplyTuneFields(m, tune)`（与 `fbxApplyMatTune` 同一字段语义：颜色/粗糙度/金属度/自发光/透明度/alphaTest/clearcoat/环境强度/平铺旋转/朝向/明暗饱和度等）；被 offline `gltf-transform` dedup/join 合并掉的 key 只计数不报错，统计写 `window.__pfProfGlb.matTune = {hit, miss, missKeys}`。
- 回填并应用 `rec.ui`（`window.__pfSiteUi[sid]` + `applyViewerUI`，不含相机），与旧 `.res` 路径一致。

**`window.__pfForceLegacyRes`（资产导出专用开关）**

- `viewerLoadSaved` 中 `rec.assets.schemaVersion >= 2` 的分流条件加了 `!window.__pfForceLegacyRes`：置真时跳过 `loadStationGLB` 改走旧 `.res`/`.pkg` 路径，保证 `tools/assets/export_station_glb.mjs` 的源 GLB 从原始场景构建，而不是把成品 GLB（WebP / meshopt 量化 / 材质去重 / 默认值省略后）二次导出。**未设置时展示端行为不变**（默认仍优先 GLB）。
- 导出脚本每站 `gotoStation` 前设置该标志，并在就绪快照断言 `forced === true`、导出报告 `source` 非 `published`/`local`（尤其 `published-glb`）时直接失败；`viewerLoadSaved` 不会清除该标志。

## 诊断钩子（`window.__pf*`）

| 钩子 | 说明 |
|---|---|
| `__pfQualityInfo()` | 可 JSON 序列化：`{level, auto, dpr, ao, ssr, bloom, fxaa, shadow, post, running, paused, holo}`；`ssr/bloom/fxaa` 是"当前档位下实际是否生效"（后处理链关闭时为 `false`），`shadow` 为 `sun.shadow.mapSize.x` |
| `__pfSetQuality(lvl)` | `0/1/2` 手动锁定档位（`auto=false`，自适应不再改档并立即应用）；`'auto'` 恢复自适应；返回 `__pfQualityInfo()` |
| `__pfNextPaint(cb)` | 让出一帧再回调（先 `loopSchedule()` 确保有帧可画，rAF 后宏任务；20ms 超时兜底） |
| `__pfSetPost` / `__pfPostDbg` / `__pfSetBloom` / `__pfSetSSR` / `__pfSSRDebug` / `__pfSetSSRStrength` | 既有后处理与 SSR 开关/诊断（保持兼容，语义不变） |
| `__pfSetAO` / `__pfAOTune` / `__pfAODbg` / `__pfAODebug` / `__pfSetAOStrength` | 既有 AO 开关/调参/诊断 |
| `__pfEnvRefresh` | 立即重拍环境反射 |
| `__pfTheme(mode)` | 主题切换（`light/dark/real/deepday`） |
| `PF.setCacheBudget(n, bytes)` / `PF.cacheStats()` | 站场缓存预算（默认 6 站 / 768MB）与统计 |
| `PF.dispose()` | 受保护释放入口（见上） |

## 影响面

- 改 `viewer/pf-app.js`：影响编辑器与展示端查看器（同文件）；查看器影响宿主 `js/app.js` 的 `pf-viewer-*` 消息处理、加载层/HUD 收起、相机推进。
- 改 `viewer/parts/*.js`：等价于改 `pf-app.js` 同名函数（调用点未变），影响面同上；parts 在 `pf-app.js` 之前同步加载，**缺文件或顺序错会让 `pf-app.js` 顶部解构拿到 `undefined` 并在首次调用时报错**（`check_static` 已把这 4 个文件纳入语法门禁，HTML 里的 `<script>` 顺序是唯一加载契约）。
- `tools/check_static.mjs` 对 `viewer/pf-app.js` 与 `viewer/parts/geo-*.js` 做语法门禁；`npm run smoke/detail` 与 `dist/` 打包（`viewer/**/*` 进包）会加载本模块。
- 资源归属规则一旦放松（例如把共享 `MAT.*` 或 `markMatCache` 当作自建释放）会出现黑模/丢贴图：新增自建材质/贴图时必须显式打 `userData.ownMaterial = true`，新增共享贴图应加入 `pfIsSharedTex` 判定或走模块级缓存。
- 主循环启停影响所有依赖"每帧回调"的路径（点云、全息、相机阻尼、环境反射、后处理）：新增此类路径时须在启动前调 `loopSchedule()`。

## 验收方法

```bash
node tools/check_static.mjs               # 静态门禁（16 JS 语法 + 必需路径）
node tools/probe_viewer_resources.mjs     # V-02/V-03 验收探针（无头 Edge + CDP，约 60~70s；退出码 0 = ok:true）
node --test                               # 单测（本项目 T-02）
# 桌面补测（主理人统一跑，Electron 单实例锁）：
#   npm run verify；以及 Content/*.pkg / *.res 交付路径的 20 次切站资源计数复测
```

`tools/probe_viewer_resources.mjs` 口径：

1. 无头 Edge 打开 `file:///<repo>/index.html`，等 `__dtApp.bootDone() && viewerReady()`，确认查看器 `body.viewer`；
2. 等 `window.__pfPreloadDone`（6 站后台预构建/淘汰稳定），期间锁定 `__pfSetQuality(2)` 避免自适应降档干扰资源计数；
3. 阶段 1：`gotoStation` dk→pj→zx→dk 取 baseline；阶段 2：默认缓存预算连切 20 次（dk→pj→zx…）；阶段 3：`PF.setCacheBudget(1)` 强制淘汰后连切 20 次，并恢复预算 6；阶段 4：0/1/2 档逐档采样 + `'auto'`，再暂停（等全息播完后发 `pf-viewer-pause`，检查 `running=false` 且 `renderer.info.render.frame` 停增）→ 恢复（`pf-viewer-resume`）；
4. 输出单个 JSON（`ok`、`reasons`、各阶段原始数字、`errors`、`elapsedMs`），`ok=false` 退出码 1。

## 本次验收原始数字摘要（2026-12-23，本机无头 Edge / SwiftShader，1600×900，dsf=1）

| 项 | 改前（基线 1ccc680） | 改后 |
|---|---|---|
| 阶段 2（默认预算 20 次切站）geos / texs | 936 / 55，同站漂移 0 / 0 | 936 / 45，同站漂移 0 / 0 |
| 阶段 3（预算=1 强制淘汰 20 次切站）同站首末漂移 | geos 0；**texs +24（pj/zx）、+20（dk）** —— 每次重建固定泄漏 4 张自建 CanvasTexture | geos 0；**texs 0**（pj 221/42、zx 179/41、dk 313/44 三站 20 次切站逐次一致） |
| 阶段 3 序列（示例） | pj 56→60→64…→80（单调增） | pj 42 / zx 41 / dk 44 循环不变 |
| 画质矩阵（0/1/2） | 钩子缺失（`__pfSetQuality` 不存在） | 0：dpr 0.8、ao/ssr/bloom/fxaa false、shadow 1024、canvas 1280×720；1：dpr 1、ao true、ssr false、bloom/fxaa true、shadow 2048、canvas 1600×900；2：dpr 1、ssr true、shadow 4096、canvas 1600×900（dsf=1 下 1/2 档 dpr 上限都命中 1） |
| `__pfSetQuality('auto')` | — | `auto:true` |
| 暂停（`pf-viewer-pause`） | `running` 无钩子；340ms 内 `renderer.info.render.frame` **+315**（rAF 未停） | `running:false`、`paused:true`、暂停 340ms 内 frame **+0** |
| 恢复（`pf-viewer-resume`） | — | `running:true`、`paused:false`、400ms 内 frame +375 |
| 错误 | exceptions 0 / console.error 0 | exceptions 0 / console.error 0（warnings 4 条为 three 着色器编译提示，改前同样存在） |
| 探针耗时 | 58.5s | 61.3s |
| 编辑器模式回归（无头直开 `管道程序化建模工具.html`，`PF.demo()` + 3×`PF.rebuild()`） | — | geos 498 / texs 37 三次重建不变；`PF.dispose()` true→false；console error 0 |

> 说明：headless 下无 `gt-res://` 协议，站点走演示程序化构建（与浏览器预览一致）；**`Content/*.pkg / *.res` 交付路径的 20 次切站由主理人在 Electron 中补测**。headless 由软件光栅承担，绝对 FPS 不作门槛，只记录；`renderer.info.render.frame` 为 `renderer.render()` 调用计数（非物理帧率）。

## 已知折中与边界

- MSAA 4x 固定（运行期不改，避免重建 RT 抖动）；降档靠 dpr + pass 裁剪。
- 阴影分档通过重建 `shadow.map` 实现：切档瞬间有一帧阴影贴图重建开销（实测无 console 错误，阴影正常）。
- 自适应升档阈值 `<18ms` 在 60Hz 垂直同步下很难触发（保留原设计，避免"一降到底/反复横跳"）。
- 资源释放只覆盖"几何 + `ownMaterial` 材质/贴图"；共享材质/贴图由模块级生命周期持有（进程退出/`PF.dispose` 时随上下文释放）。
- 后台预热在暂停态重新启动（宿主返回总览后继续预热），暂停期间若有预热批渲染，`renderer.info.render.frame` 会因预热批的同步 `renderer.render` 增长 —— 这是既有预热设计，不是主循环恢复。

## 变更记录

| 日期 | 提交 | 变更 |
|---|---|---|
| 2026-12-23 | （V-02/V-03，第三轮已提交 f485b79） | 统一资源归属释放 `disposeOwnedTree`（`clearGroup`/`removeWorldSel`/`disposeStationCache`/`discardBuildGroups`/`PF.dispose` + `pagehide`）；画质降级矩阵（dpr/AO/SSR/Bloom/FXAA/阴影分档 + `postRender` 门控 + `setShadowQuality`）；主循环 `loopSchedule/loopStop`（暂停/隐藏停 rAF）；环境反射重拍节流 800ms→2000ms；诊断钩子 `__pfQualityInfo`/`__pfSetQuality`；新增验收探针 `tools/probe_viewer_resources.mjs`；新增本模块文档 |
| 2026-12-23 | 修复外部模型站加载不稳定 | 站场缓存字节预算 360MB→768MB：实测三站外部模型（ZX-04 / WZ-05 / PJ-03）合计已占 ~358MB（若计入演示站共 ~718MB），旧预算下常驻站互相淘汰，进站反复重解 20~70MB 资源包；`__pfNextPaint` 兜底 80ms→20ms（WebView 未显示/后台节流时 rAF 不回调，分片预热每片空等 80ms，ZX-04 共 44 片被拖到 ~4s） |
| 2026-12-24 | GLB 导出修正与 Content 重导 | `buildStationGLB` 按源材质 `m.side === THREE.DoubleSide` 导出 `doubleSided`（缺失 side 维持 true），只读 PF 门面暴露 `buildStationGLB` 修复 `export_station_glb` 导出；两入口恢复加载 pako/utif/fbx-loader，修复查看器裁剪脚本后旧 `.res` FBX 模型静默丢失（重导曾跌至 PJ 5 材质/0 贴图、WZ 5374 三角面）；修正后源 GLB PJ 29 材质/14 贴图、ZX 42 材质/5 贴图（相同绿化树共享叶面贴图，去重 1 材质/1 贴图）、WZ 77 材质/16 贴图；Content 重导 PJ-03 5.99MB/29 draw、ZX-04 11.66MB/40 draw、WZ-05 8.32MB/77 draw，`pkg.assets` 与 `manifest.json` 同步，旧 GLB 备份于 `artifacts/glb_backup_20261224/` |
| 2026-12-24 | P2 桥接拆分 | 新增 `viewer/state/viewer-bridge.js`（`DT_VIEWER.ViewerBridge`：主题白名单/宿主来源校验/pf-* 指令解析/insets 净化/回传通道选择），`pf-app.js` 改为委托并保留回退；两个入口在 `pf-app.js` 前加载；`SOURCE_FILES` 34→35、静态门禁 28 JS 文件、单测 162 项（含 viewer-bridge 4 项） |
| 2026-12-24 | 瓦片预热上移 | `js/tiles/scheduler.js` 新增纯函数 `stationWarmJobs`（站点周边地面 z15/z12 + 高程 z11/z13 预热清单，越界裁剪，支持自定义配置/tile），`js/app.js` 的 `warmStationTiles` 改为委托；`tile-scheduler` 单测 16 项、全套 149 项 PASS |
| 2026-12-24 | P2 调试面拆分 | 新增 `viewer/state/viewer-diag.js`（`DT_VIEWER.ViewerDiag`：错误环形缓冲/全局采集、只读 PF 门面、`__pfDiag` 诊断聚合），`viewer/pf-app.js` 改为委托该模块，`viewer.html` 与 `管道程序化建模工具.html` 在 `pf-app.js` 前加载；`SOURCE_FILES` 31→32、静态门禁 25 JS 文件、单测 147 项（含 viewer-diag 5 项） |
| 2026-12-23 | V-05 第一批 | `pf-app.js` 纯搬迁第一批：新增 `viewer/parts/geo-basic.js`/`geo-path.js`/`geo-vessel.js`/`geo-ladder.js`（导出 47 个自包含纯几何工厂，挂 `window.PF_PARTS.<key>`），`pf-app.js` 顶部加同名解构绑定、删除原 18 个代码块（985 行），`pf-app.js` 17,397 → 16,445 行；**`管道程序化建模工具.html`**：在 `sky.js` 与 `pf-app.js` 之间插入 4 个 `<script>`（顺序 `geo-basic → geo-path → geo-vessel → geo-ladder`）；**`tools/check_static.mjs`（MOD-BUILD 侧同步）**：`JS_FILES` 增加这 4 个文件名（12 → 16 项，仅加文件名、未改其它逻辑）；验收：`node --check` ×5、`node tools/check_static.mjs` PASS(16 JS)、`node --test` 32/32、`tools/probe_viewer_resources.mjs` `ok:true` 且 geos/texs 与上表基线逐项一致（936/45、pj 221/42、zx 179/41、dk 313/44，漂移 0）、35 项旧/新函数 A/B 指纹一致；另将 A/B 脚本沉淀为开发探针 `tools/dev/ab_parts_equiv.mjs` 并在 `tools/README.md` 的 `tools/dev/` 登记（119 → 120，非门禁，需 `--old/--rev` 指向搬迁前旧源） |
| 2026-12-23 | 修复缓存切站残留点云粒子 | 命中缓存分支（showCached）此前从不调用 pfFadePreview/pfClearPreview：点击时目标站正在后台预构建（switchStation 先显示点云预览、构建完成走缓存分支）或上一次残留预览时，短版全息结束后点云仍停在 opacity=1 叠在实心场景上（表现为站场表面一层白色闪点粒子）。修复：showCached 在 pfHoloStart(true,…) 前调 pfFadePreview(true)（淡出速率 0.95→2.8/s，短版全息 ~1.6s 内淡完）；pfDisposePreview 复位 fadeRate 并清空 __pfPreviewShownFor；loopPausedNow 在点云淡出未结束时继续调度主循环（暂停态也能真正销毁）；新增回归探针 tools/dev/probe_holo_preview.mjs |
| 2026-12-23 | 修复后续站点加载期初始相机串站 | `switchStation` 切到不同站时按站重置 `pfPreview.userMoved`/`pfView.userMoved`/`autoAdvance`，并在目标站预览包围盒就绪时立刻 `setCam(vp.overview)` + `pfSetOverviewState`。修复前：上一站用户手动调过镜头后，点击后台预构建中的下一站（`previewActiveForId=true`）跳过了 `doSwitch` 里的状态重置，点云预览与真实场景都沿用上一站机位且 `autoAdvance=false`，不再推进到本站配置视角；首站因无上一站状态而正常。新增回归探针 `tools/dev/probe_camera_seq.mjs`（`--leak=1` 自动复现并断言 PASS） |
| 2026-12-23 | 重构 P0.1~P2(E-2/E-3)：切站状态机 `viewer/state/station-machine.js` + 宿主导航 `js/state/map-nav.js`（事件日志环形缓冲纳入诊断包）；全息分档（热 ≤0.8s / 冷 ≤1.6s）与任意输入跳过 `pfHoloSkip`；点云 400ms 阈值、热切限时预热 520ms；空闲按需降频渲染（600ms 保活/交互唤醒）；GLB 新格式运行时分流 `loadStationGLB`（r149 GLTFLoader + meshopt + WebP vendor 到 `viewer/vendor/`），`buildStationGLB`/`pubHealthCheck` 供编辑器与离线提取；`PF.cacheStats` 增 `renderer.info.memory`；`siteCam` 归一化与偏离回退；`Content/*.glb` 压缩后 PJ-03 5.99MB/29 draw、ZX-04 11.66MB/40 draw、WZ-05 8.32MB/77 draw；实测冷首帧 1.31~2.74s、热切 0.30~0.67s、资源曲线稳定；详见 `docs/重构计划_2026-12-23.md` §12 |
| 2026-12-23 | 03b1228（F1）+ 资产重导 | GLB 材质/加载契约修复与文档化：`buildStationGLB.getMat` 去掉对已线性 `m.color` 的二次 `convertSRGBToLinear`（树冠/种植土 `baseColorFactor` 回到单次线性量级，如 `苏铁叶片 [0.023153, 0.084376, 0.029557]`）、`alphaTest>0 && !transparent` 导出 `alphaMode:'MASK'`+`alphaCutoff`（叶片 0.42，透明区不再渲成黑块）；`loadStationGLB` 补 `castShadow=!anyTransparent` / `receiveShadow=true`、`pfAttachGrade`（AO/明暗/饱和度）、按去 `#\d+` base 名回放 `.pkg` 材质微调（`__pfProfGlb.matTune`）、回填 `rec.ui`；`viewerLoadSaved` 增 `window.__pfForceLegacyRes` 导出专用开关；提取 `pfApplyTuneFields` 供 FBX 与 GLB 两条路径共用。配套资产链重导（`artifacts/glb_src` → `Content/*.glb`）：PJ-03 5.99MB/29 draw、ZX-04 11.69MB/41 draw（叶片 5 个 MASK + GLB 新增 1 张重复叶面贴图，来自第二组 `模型·绿化树` 贴图字节不同未去重）、WZ-05 8.32MB/77 draw，均 ≤15MB / ≤120 draw / ≤2K 贴图；`Content/*.pkg` 的 assets 段与 `manifest.json`（schemaVersion=2）一致（本行由 backend 补齐文档） |
