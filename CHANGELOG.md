# 更新日志

## 2026-12-23 展示端交付加固（2.0.0）

### 验收与交付链
- `verify_state` / `verify_perf` / `verify_resource` / `verify_all` / `test/harness` 去除恒真判定与共享 userData 污染；`verify_perf --skip-run` 拒绝陈旧探针结果。
- `verify_release` 重写：校验 `Content` 文件集合、哈希、`sourceHash`、`commit`、交付 `app.asar` 与当前源码一致；缺站须显式 `--allow-demo`。
- `build_release` 门禁加入单元测试与 `verify_all`；打包后校验 `verify_release --strict` 并运行交付 `GasTwinConsole.exe --smoke-test` 解析 `SMOKE_RESULT`。
- `make_release` 对 `Content/` 采用镜像同步，清除未登记文件；交付说明补全演示回退与占位面板语义。

### 稳定性与安全
- 主进程：窗口位置/尺寸持久化、崩溃计数持久化、`crash.html` 展示真实日志目录、日志保留 14 天、诊断包附带主日志尾部与进程信息、IPC 调用方校验、外链拦截、`sandbox: true`、子进程异常与未捕获异常日志。
- 页面 CSP：移除 `http:`/`https:`（保留已记录的 `ws:`/`wss:`）；查看器页面新增 CSP 与内联脚本哈希白名单。
- 查看器：GLB 站跳过 `.res` 解码、GLB 材质归属释放与中止清理、阴影贴图按需重绘、材质程序缓存键归一、全局错误环形缓冲、`pfDispose` 完善、`viewer` 模式跳过编辑器初始化。
- 地图宿主：交互取消惯性/缩放动画、底图绘制 `try/finally`、帧绘制异常隔离、切站定时器可取消与过期校验、瓦片预热分片、12px 最小画布字号。

### 交付说明
- `body.layout-confirm` 显式控制占位面板；详情页新增「演示模型」标记；新增 README、更新日志与第三方声明。

## 2026-12-24 体验/合规/交付链收口

- 宿主：启动首屏不再等待三维引擎预载（空闲后台预热）；侧栏/检查器显隐与分隔条拖拽后总览按新安全区重新取景；移除启动链未使用的 `pako`。
- 宿主可用性：桌面窗口最小化/最大化/关闭按钮、菜单 F10 键盘导航与焦点管理、模态/抽屉快捷键拦截与焦点归还、触屏双指捏合、右键菜单禁用、canvas aria-label。
- 查看器：`?viewer=1` 跳过 pako/utif/fbx-loader/ui-v2/ui-v3/shot/audit 编辑脚本加载；`__pfSetBloom` 用户偏好不再被 light/real 主题切换覆盖。
- 合规/元数据：新增 `tools/gen_licenses.mjs` 生成 `THIRD_PARTY_NOTICES.txt` 并随包置于 `Engine/licenses/`；launcher 补图标与 VERSIONINFO（2.0.0）；`package.json` 去重并新增 `licenses` 脚本。
- 文档：同步模块文档中的启动脚本链、CSP、SOURCE_FILES/测试/工具计数与交付目录路径说明。
