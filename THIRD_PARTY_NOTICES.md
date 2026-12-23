# 第三方组件声明

完整、自动生成的组件清单见根目录 `THIRD_PARTY_NOTICES.txt`（由 `node tools/gen_licenses.mjs` 扫描 `node_modules` 与随包 vendor 文件头生成，并随交付包置于 `Engine/licenses/THIRD_PARTY_NOTICES.txt`）。

| 组件 | 文件 | 许可 |
| --- | --- | --- |
| Electron 45 | 运行时（`node_modules/electron`） | MIT |
| Chromium / Node.js（随 Electron 分发） | 运行时 | BSD-style / MIT |
| Three.js r149 | `viewer/three.min.js` | MIT |
| three.js r149 GLTFLoader + BufferGeometryUtils | `viewer/vendor/GLTFLoader.js` | MIT |
| meshoptimizer 1.3 meshopt_decoder | `viewer/vendor/meshopt_decoder.js` | MIT |
| pako 1.0.11 | `viewer/pako.js` | MIT |
| UTIF.js | `viewer/utif.js` | MIT |
| three.js r149 FBXLoader + TGALoader | `viewer/fbx-loader.js` | MIT |
| three.js Preetham Sky | `viewer/sky.js` | MIT |

项目自身代码许可：UNLICENSED（内部交付，见 `package.json`）。分发前请结合目标交付合同确认第三方许可声明文本是否需要随安装包附完整副本；Electron/Chromium 全文随交付包置于 `Engine/licenses/LICENSE.electron.txt` 与 `Engine/licenses/LICENSES.chromium.html`。
