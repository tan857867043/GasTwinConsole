# 第三方组件声明

本项目运行时/打包包含以下第三方组件，其版权归各自作者所有：

| 组件 | 文件 | 许可 |
| --- | --- | --- |
| Electron | 运行时（`node_modules/electron`） | MIT |
| Three.js r149 | `viewer/three.min.js` | MIT |
| three.js GLTFLoader（r149 适配） | `viewer/vendor/GLTFLoader.js` | MIT |
| meshoptimizer meshopt_decoder | `viewer/vendor/meshopt_decoder.js` | MIT |
| Chromium / Node.js（随 Electron 分发） | 运行时 | BSD-style / MIT |

项目自身代码许可：UNLICENSED（内部交付，见 `package.json`）。分发前请结合目标交付合同确认第三方许可声明文本是否需要随安装包附完整副本。
