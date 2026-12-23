/* 组装客户交付文件夹：
     dist/川渝输气管网数字孪生监控台/
       ├─ GasTwinConsole.exe   （原生启动器：定制图标/版本信息，约 250KB）
       ├─ 交付说明.txt          （版本 / 安装 / 离线 / 日志 / Content 覆盖 / DEMO 标识 / 已知限制 / 验收命令）
       ├─ Content/             （站点资源包 CK-01.pkg / .res ... + manifest.json）
       └─ Engine/              （运行库，隐藏目录；Electron 文件收在此目录 + VERSION.txt）
   模型更新时只需把新的 Content 文件夹覆盖到客户机，不必重新打包 exe。
   目录同步用系统自带 robocopy（/MIR 自动清理旧文件，避免 Node 批量删除/复制大目录受限）。
   发布前置校验：源 Content/ 缺站资源包默认失败（此时不动交付目录）；确需演示交付时加 --allow-demo 显式放行。
   ！交付前须先重新 `npm run dist`，避免 win-unpacked 落后于源码（见《项目总纲》已知坑）。 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildManifest, writeManifest, computeSourceHash } from './gen_content_manifest.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const unpacked = path.join(dist, 'win-unpacked');
const launcher = path.join(root, 'tools', 'launcher', 'GasTwinConsole.exe');
const dataSrc = path.join(root, 'Content');
const outDir = path.join(dist, '川渝输气管网数字孪生监控台');
const outRuntime = path.join(outDir, 'Engine');
const outData = path.join(outDir, 'Content');
const legacyRuntime = path.join(outDir, 'runtime');
const legacyData = path.join(outDir, 'data');
const allowDemo = process.argv.includes('--allow-demo');

if (!fs.existsSync(unpacked)) {
  console.error('[release] 未找到 ' + unpacked + '，请先执行 electron-builder --win dir');
  process.exit(1);
}
if (!fs.existsSync(launcher)) {
  console.error('[release] 未找到启动器 ' + launcher + '，请先编译 tools/launcher/launcher.c');
  process.exit(1);
}

// 源 Content 清单校验：缺站包默认失败（在任何交付目录写操作之前）；--allow-demo 显式放行
const srcManifest = buildManifest(dataSrc);
if (srcManifest.missing.length) {
  if (!allowDemo) {
    console.error('[release] 源 Content/ 缺站资源包：' + srcManifest.missing.join(', '));
    console.error('[release] 请补齐 Content/<站代号>.pkg 与 .res 后再发布；确需演示交付请加 --allow-demo 显式放行');
    process.exit(1);
  }
  console.warn('!!! [release] --allow-demo：源 Content/ 缺站资源包 ' + srcManifest.missing.join(', ') + '，按演示占位交付 !!!');
}

function robocopy(src, dst, mirror) {
  const args = [src, dst, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1'];
  if (mirror) args.push('/MIR');
  const r = spawnSync('robocopy', args, { stdio: 'inherit', windowsHide: true });
  // robocopy：0=无变化 1=已复制 2=有额外文件 3=1+2，>=8 才算失败
  if (r.status == null || r.status >= 8) throw new Error('robocopy 失败，退出码 ' + r.status);
}

// 旧版目录名 runtime / data 清理（迁移到 Engine / Content）
if (fs.existsSync(legacyRuntime)) {
  spawnSync('cmd', ['/c', 'rmdir', '/s', '/q', legacyRuntime], { windowsHide: true });
}
if (fs.existsSync(legacyData)) {
  spawnSync('cmd', ['/c', 'rmdir', '/s', '/q', legacyData], { windowsHide: true });
}

fs.mkdirSync(outData, { recursive: true });
fs.mkdirSync(outRuntime, { recursive: true });
// 同步前去掉隐藏属性，保证 robocopy 能正常写入
spawnSync('attrib', ['-h', outRuntime], { windowsHide: true });

// 运行库整目录同步进 Engine/（/MIR：清掉旧版本残留文件）
robocopy(unpacked, outRuntime, true);

// electron_wer.dll 按官方建议改名为与 exe 同名，去掉最显眼的 electron 字样
const werOld = path.join(outRuntime, 'electron_wer.dll');
const werNew = path.join(outRuntime, 'GasTwinConsole_wer.dll');
if (fs.existsSync(werOld)) {
  if (fs.existsSync(werNew)) fs.unlinkSync(werNew);
  fs.renameSync(werOld, werNew);
}

// 开源许可声明收进 Engine/licenses/，不散落在运行库根目录
const licDir = path.join(outRuntime, 'licenses');
for (const f of ['LICENSE.electron.txt', 'LICENSES.chromium.html']) {
  const src = path.join(outRuntime, f);
  if (fs.existsSync(src)) {
    fs.mkdirSync(licDir, { recursive: true });
    fs.renameSync(src, path.join(licDir, f));
  }
}
// 第三方组件声明：随包附带生成结果（根 THIRD_PARTY_NOTICES.txt ← tools/gen_licenses.mjs）
const noticesSrc = path.join(root, 'THIRD_PARTY_NOTICES.txt');
if (!fs.existsSync(noticesSrc)) {
  console.error('[make-release] 缺少 THIRD_PARTY_NOTICES.txt，请先运行 node tools/gen_licenses.mjs');
  process.exit(1);
}
fs.mkdirSync(licDir, { recursive: true });
fs.copyFileSync(noticesSrc, path.join(licDir, 'THIRD_PARTY_NOTICES.txt'));

// 外层启动器
fs.copyFileSync(launcher, path.join(outDir, 'GasTwinConsole.exe'));

// 数据目录：以源 Content/ 为准做镜像同步（/MIR 清掉清单之外的旧文件/未登记模型），
// 再按交付目录实际文件重建 manifest.json，保证交付 Content 与 manifest 一一对应。
fs.mkdirSync(dataSrc, { recursive: true });
robocopy(dataSrc, outData, true);

// 交付目录 Content 清单：按交付目录实际文件生成（客户/编辑器发布进交付目录的包也计入）
const outManifest = buildManifest(outData);
writeManifest(outData, outManifest);

/* ---- 版本戳 Engine/VERSION.txt（app:info 打包模式读取） ---- */
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
function gitCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root, encoding: 'utf8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
    }).trim() || 'unknown';
  } catch (e) { return 'unknown'; }
}
function electronVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version || 'unknown';
  } catch (e) {
    return String((pkg.devDependencies && pkg.devDependencies.electron) || 'unknown');
  }
}
const versionInfo = {
  version: pkg.version || '0.0.0',
  buildTime: new Date().toISOString(),
  commit: gitCommit(),
  sourceHash: computeSourceHash(root),
  electron: electronVersion()
};
const versionText = ['version', 'buildTime', 'commit', 'sourceHash', 'electron']
  .map(k => k + '=' + versionInfo[k]).join('\n') + '\n';
fs.writeFileSync(path.join(outRuntime, 'VERSION.txt'), versionText, 'utf8');

/* ---- 交付说明.txt ---- */
const completeCodes = outManifest.stations.filter(s => s.complete).map(s => s.code);
const missingText = outManifest.missing.length ? outManifest.missing.join('、') : '无';
const guideLines = [
  '川渝输气管网 · 数字孪生监控台 — 交付说明',
  '==========================================',
  '',
  '一、版本',
  '  版本号：' + versionInfo.version,
  '  构建时间：' + versionInfo.buildTime,
  '  Git 提交：' + versionInfo.commit,
  '  Electron：' + versionInfo.electron,
  '  源码哈希（sha256）：' + versionInfo.sourceHash,
  '  机器可读版本见 Engine/VERSION.txt。',
  '',
  '二、安装与运行',
  '  1. 将整个交付文件夹复制到客户机任意目录（保持 GasTwinConsole.exe、Engine、Content 相对位置不变）。',
  '  2. 双击 GasTwinConsole.exe 启动；Engine 是运行库目录（已设为隐藏，请勿删除或单独移动）。',
  '  3. 运行期完全离线，不依赖网络，不会从远程加载任何脚本、字体或资源。',
  '',
  '三、日志位置',
  '  主进程日志写入：%APPDATA%/GasTwinConsole/logs/main-YYYY-MM-DD.log（按天分文件，单文件超 5MB 轮转为 .log.1）。',
  '  页面错误经渲染进程上报后以 [renderer] 行写入同一日志；崩溃/白屏时页面会自动重载（10 分钟内最多 3 次，超过则显示崩溃提示页）。',
  '',
  '四、更新站点资源（Content 目录覆盖替换）',
  '  模型/资源包更新时，只需把新的 Content 文件夹整体覆盖本目录下的 Content/，无需重新打包 exe。',
  '  请保持 Content/manifest.json 与同名 <站代号>.pkg / <站代号>.res 一并替换；启动后可在「关于」面板核对清单状态。',
  '',
  '五、演示数据标识（DEMO）',
  '  当前站场工艺参数、运行趋势与事件均为演示样例，非实时生产数据；页面标题栏固定展示「演示数据」标识。',
  '  接入 SCADA / 生产数据库时替换数据来源即可。',
  '',
  '六、已知限制',
  '  资源包齐全站场：' + (completeCodes.length ? completeCodes.join('、') : '无'),
  '  缺资源包站场：' + missingText,
  '  模型内容口径：缺资源包站场进入详情时三维视图回落为程序化演示模型；ZX-04 资源包模型仅含设备与管线，不含站房/场地模型。',
  '  上述内容属演示回退口径，不代表真实站场模型；补齐资源包覆盖 Content/ 后即可恢复。',
  '  面板口径：主屏与详情两侧面板当前为占位（仅保留标题），待客户确认内容需求后接入（index.html body.layout-confirm 单开关控制）。',
  '  当前安装包未做代码签名，干净机器首次运行可能提示「未知发布者」，按系统提示允许运行即可。',
  '',
  '七、验收命令（在源码目录执行）',
  '  npm run check          # L0 静态门禁（语法 + 必需文件 + package.json 白名单 + CSP 内联哈希）',
  '  npm run test:unit      # L1 单元测试（node --test）',
  '  npm run verify         # 静态 + 单测 + 界面/截图 + 冒烟 + 详情 + 组合态 + 性能(strict) + 资源 + 交付校验',
  '  node tools/verify_release.mjs --dir "dist/川渝输气管网数字孪生监控台" --strict --allow-demo  # 独立校验交付目录（补齐资源包后去掉 --allow-demo）',
  '',
  '八、资源清单（Content/manifest.json）',
  '  schemaVersion = ' + outManifest.schemaVersion + '，生成时间 ' + outManifest.generatedAt,
  '  齐全 ' + completeCodes.length + ' 站，缺包 ' + outManifest.missing.length + ' 站。',
  ''
];
fs.writeFileSync(path.join(outDir, '交付说明.txt'), guideLines.join('\r\n'), 'utf8');

// 运行库目录设为隐藏：客户在资源管理器里默认看不到
spawnSync('attrib', ['+h', outRuntime], { windowsHide: true });

const count = fs.readdirSync(outData).filter(n => /\.(pkg|res)$/i.test(n)).length;
console.log('[release] 交付目录：' + outDir);
console.log('[release]   版本 ' + versionInfo.version + ' · 构建 ' + versionInfo.buildTime + ' · commit ' + versionInfo.commit);
console.log('[release]   GasTwinConsole.exe（启动器）  ' + (fs.statSync(path.join(outDir, 'GasTwinConsole.exe')).size / 1024).toFixed(0) + ' KB');
console.log('[release]   Engine/ 运行库（隐藏目录，Electron 已收纳）+ VERSION.txt');
console.log('[release]   Content/ 资源包 ' + count + ' 个（齐全 ' + completeCodes.length + ' 站' +
  (outManifest.missing.length ? '，缺包 ' + outManifest.missing.join(', ') : '') + '）+ manifest.json');
console.log('[release]   交付说明.txt 已生成');
