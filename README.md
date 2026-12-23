# 川渝输气管网数字孪生监控台（展示端）

Electron 桌面壳 + 原生 HTML/CSS/JS 大屏地图 + Three.js r149 三维查看器（复用编辑器页面 `?viewer=1`）。

## 运行与验证

```bat
npm start                 :: 启动桌面端
npm run check             :: 静态门禁（脚本顺序 / CSP 内联哈希 / 禁止外链 http）
npm run test:unit         :: node --test 单元测试
npm run verify            :: 全量验收（ui / 截图 / smoke / detail / state / perf / resource / release）
npm run release -- --allow-demo   :: 门禁 + 构建 + verify_release --strict + 交付 exe 冒烟
```

## 目录

- `desktop/`：Electron 主进程、preload、崩溃页；`gt-res://` 资源协议、日志与诊断包导出、窗口/崩溃状态持久化。
- `index.html` / `css/` / `js/`：展示端宿主，大屏地图、站场详情、导航状态机、瓦片调度。
- `管道程序化建模工具.html` + `viewer/`：三维查看器（`viewer/pf-app.js` 主体，`viewer/parts/` 几何构建，`viewer/state/` 切站状态机）。
- `Content/`：发布资源包（`.pkg` JSON + `.glb`/`.res`），经 `tools/gen_content_manifest.mjs` 生成 `manifest.json`。
- `tools/`：校验、构建、打包脚本；`test/`：单元与契约测试；`docs/`：设计与交付文档。
- 现场运维见 `docs/运维手册.md`，本轮验收结论见 `docs/验收报告.md`。

## 演示回退说明

部分站场尚无完整资源包：缺失外部模型的站回退程序化演示场景，详情页左上角显示「演示模型」标记；
`ZX-04` 仅含设备与管网模型。仅保留占位的面板由 `body.layout-confirm` 控制（移除该 class 即恢复面板内容）。

## 安全边界

- 渲染进程 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`；IPC 校验调用方 URL。
- 页面 CSP 仅允许 `'self' gt-res: ws: wss:`（设备通讯保留 ws/wss，属已记录风险，不在本轮改造范围）。
- 外链新窗口全部拦截；崩溃/加载失败落盘状态并展示 `crash.html`（含实际日志目录）。
