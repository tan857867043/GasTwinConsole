/* 组装客户交付文件夹：
     dist/川渝输气管网数字孪生监控台/
       ├─ GasTwinConsole.exe   （原生启动器：定制图标/版本信息，约 250KB）
       ├─ Content/             （站点资源包 CK-01.pkg / .res ...）
       └─ Engine/              （运行库，隐藏目录；Electron 文件收在此目录）
   模型更新时只需把新的 Content 文件夹覆盖到客户机，不必重新打包 exe。
   目录同步用系统自带 robocopy（/MIR 自动清理旧文件，避免 Node 批量删除/复制大目录受限）。 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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

if (!fs.existsSync(unpacked)) {
  console.error('[release] 未找到 ' + unpacked + '，请先执行 electron-builder --win dir');
  process.exit(1);
}
if (!fs.existsSync(launcher)) {
  console.error('[release] 未找到启动器 ' + launcher + '，请先编译 tools/launcher/launcher.c');
  process.exit(1);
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

// 外层启动器
fs.copyFileSync(launcher, path.join(outDir, 'GasTwinConsole.exe'));

// 数据目录：只同步站点资源包。用 copy-only（不加 /MIR）：交付目录里的资源包常由编辑器直接发布到
// 客户交付目录（Content/），源目录为空时也绝不能清掉它们；源目录有新包时覆盖同名文件。
fs.mkdirSync(dataSrc, { recursive: true });
robocopy(dataSrc, outData, false);

// 运行库目录设为隐藏：客户在资源管理器里默认看不到
spawnSync('attrib', ['+h', outRuntime], { windowsHide: true });

const count = fs.readdirSync(outData).filter(n => /\.(pkg|res)$/i.test(n)).length;
console.log('[release] 交付目录：' + outDir);
console.log('[release]   GasTwinConsole.exe（启动器）  ' + (fs.statSync(path.join(outDir, 'GasTwinConsole.exe')).size / 1024).toFixed(0) + ' KB');
console.log('[release]   Engine/ 运行库（隐藏目录，Electron 已收纳）');
console.log('[release]   Content/ 资源包 ' + count + ' 个');
