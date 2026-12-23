/* 一条命令构建并打包并组装发行版（根目录 release.bat 的编排脚本）
   流程：预检（Content 清单/缺站询问）→ 门禁（check_static + node --test）→
          electron-builder --win dir → make_release 组装交付目录 → verify_release 校验。
   参数（release.bat 透传）：
     --allow-demo        缺站资源包时按演示占位交付（不传且缺站时：交互终端会询问，非交互直接失败）
     --skip-gate         跳过 L0/L1 门禁（check_static + 单测），只做构建/组装/校验
     --skip-verify       跳过最后的 verify_release
     --out=<dir>         最终交付目录（默认 dist/川渝输气管网数字孪生监控台；供自测/多目标使用）
     --no-fallback       禁用「旧 dist/win-unpacked 被锁时改用临时输出目录」的回退
     --allow-dirty       允许在工作区有未提交改动时打包（默认拒绝：保证「交付的＝提交的」）
     --help              显示用法
   回退机制：dist/win-unpacked 被外部进程（如 360 文件过滤驱动）锁住无法清理/覆盖时，
     自动改由 electron-builder 输出到 dist/_build-<时间戳>/，用临时副本 make_release 从该目录组装，
     再 robocopy /MIR 镜像到最终交付目录并清理临时目录；已存在的 dist/win-unpacked 保持不动。
   日志：artifacts/release/build-<YYYYMMDD-HHMMSS>.log（同步写盘，控制台同样输出）。
   退出码：0 成功；1 失败。 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { buildManifest } from './gen_content_manifest.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const UNPACKED = path.join(DIST, 'win-unpacked');
const OUT_DEFAULT = path.join(DIST, '川渝输气管网数字孪生监控台');
const OUT_NAME = '川渝输气管网数字孪生监控台';
const LAUNCHER = path.join(ROOT, 'tools', 'launcher', 'GasTwinConsole.exe');
const EB_CLI = path.join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js');
const MAKE_RELEASE = path.join(ROOT, 'tools', 'make_release.mjs');
const NODE = process.execPath;

/* ---------------- 参数 ---------------- */
const argv = process.argv.slice(2);
const opt = { allowDemo: false, skipGate: false, skipVerify: false, noFallback: false, allowDirty: false, outDir: OUT_DEFAULT, help: false };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--allow-demo') opt.allowDemo = true;
  else if (a === '--skip-gate') opt.skipGate = true;
  else if (a === '--skip-verify') opt.skipVerify = true;
  else if (a === '--no-fallback') opt.noFallback = true;
  else if (a === '--allow-dirty') opt.allowDirty = true;
  else if (a === '--help' || a === '-h') opt.help = true;
  else if (a === '--out') opt.outDir = path.resolve(argv[++i] || '');
  else if (a.startsWith('--out=')) opt.outDir = path.resolve(a.slice(6));
  else { console.error('[release] 未知参数：' + a); process.exit(1); }
}
if (opt.help) {
  console.log([
    '用法：release.bat [--allow-demo] [--skip-gate] [--skip-verify] [--no-fallback] [--allow-dirty] [--out=<交付目录>]',
    '  --allow-demo    缺站资源包时按演示占位交付',
    '  --allow-dirty   允许脏工作区打包（默认拒绝：交付内容须等于已提交源码）',
    '  --skip-gate     跳过 check_static + 单测',
    '  --skip-verify   跳过 verify_release',
    '  --out=<dir>     指定最终交付目录（默认 dist/川渝输气管网数字孪生监控台）',
    '  --no-fallback   禁用 win-unpacked 被锁时的临时输出目录回退'
  ].join('\n'));
  process.exit(0);
}

/* ---------------- 日志 ---------------- */
const TS = (() => {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
})();
const LOG_DIR = path.join(ROOT, 'artifacts', 'release');
fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG_FILE = path.join(LOG_DIR, `build-${TS}.log`);
const T0 = Date.now();
function stamp() {
  const s = ((Date.now() - T0) / 1000).toFixed(1).padStart(6, ' ');
  return `[+${s}s]`;
}
function log(msg) {
  const line = `${stamp()} ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n', 'utf8'); } catch (e) { /* 日志失败不阻断 */ }
}
function logRaw(text) {
  try { fs.appendFileSync(LOG_FILE, text, 'utf8'); } catch (e) { /* ignore */ }
}
function fail(msg) {
  log('✗ ' + msg);
  log('日志：' + LOG_FILE);
  process.exit(1);
}
// 工作区脏文件（剔除构建产物/临时目录）；非 git 仓库返回 null（不阻断）
function gitDirtyFiles() {
  try {
    const r = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
    if (r.status !== 0 || r.error) return null;
    return String(r.stdout || '').split(/\r?\n/).filter(Boolean)
      .map(line => line.slice(3).replace(/^"|"$/g, '').replace(/\\/g, '/'))
      .filter(f => !/^(artifacts|dist|node_modules|\.workbuddy)\//.test(f));
  } catch (e) { return null; }
}

/* ---------------- 子进程执行（实时输出并落日志） ---------------- */
function cleanEnv(extra) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;      // 宿主/调试器注入会顶掉 Electron 入口
  env.NODE_OPTIONS = '';                 // 避免外部 NODE_OPTIONS 干扰 electron-builder
  return Object.assign(env, extra || {});
}
function run(cmd, args, label, extraEnv) {
  log(`$ ${label || (path.basename(cmd) + ' ' + args.join(' '))}`);
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: cleanEnv(extraEnv), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let tail = '';
    const onData = (buf) => {
      const s = buf.toString('utf8');
      tail = (tail + s).slice(-6000);
      process.stdout.write(s);
      logRaw(s);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { log(`[spawn] ${e.message}`); resolve({ code: -1, tail }); });
    child.on('close', (code) => resolve({ code: code == null ? -1 : code, tail }));
  });
}
function runSync(cmd, args, label) {
  log(`$ ${label || (cmd + ' ' + args.join(' '))}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, env: cleanEnv(), encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (r.stdout) { process.stdout.write(r.stdout); logRaw(r.stdout); }
  if (r.stderr) { process.stderr.write(r.stderr); logRaw(r.stderr); }
  return { code: r.status == null ? -1 : r.status, out: (r.stdout || '') + (r.stderr || '') };
}

/* ---------------- 小工具 ---------------- */
function dirSizeMB(dir) {
  let total = 0;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) { try { total += fs.statSync(p).size; } catch (e) { /* ignore */ } }
    }
  };
  walk(dir);
  return (total / 1048576).toFixed(0);
}
function rmTree(dir, label) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    if (fs.existsSync(dir)) throw new Error('目录仍存在');
    log(`已清理 ${label || dir}`);
    return true;
  } catch (e) {
    log(`清理失败（${label || dir}）：${e.code || ''} ${e.message.split('\n')[0]}`);
    return false;
  }
}
function readVersion(dir) {
  try {
    const txt = fs.readFileSync(path.join(dir, 'Engine', 'VERSION.txt'), 'utf8');
    const kv = {};
    for (const line of txt.split(/\r?\n/)) { const i = line.indexOf('='); if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
    return kv;
  } catch (e) { return null; }
}
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

/* 交付目录 Engine/resources/app.asar 与当前源码一致性自检（回退模式下 verify_release 看的是旧 dist/win-unpacked，需单独核对交付物） */
function verifyDeliveryAsar(outDir) {
  let asar = null;
  try { asar = require('@electron/asar'); } catch (e) { asar = null; }
  if (!asar || typeof asar.extractFile !== 'function') { log('（跳过交付 asar 自检：未找到 @electron/asar）'); return null; }
  const archive = path.join(outDir, 'Engine', 'resources', 'app.asar');
  if (!fs.existsSync(archive)) { log('✗ 交付目录缺少 Engine/resources/app.asar'); return false; }
  const targets = ['index.html', 'css/app.css', 'js/app.js', 'js/comm.js', 'js/shell.js', 'js/link.js',
    'viewer/pf-app.js', 'viewer/parts/geo-basic.js', 'viewer/parts/geo-path.js', 'viewer/parts/geo-vessel.js',
    'viewer/parts/geo-ladder.js', 'desktop/main.js', 'desktop/preload.js', 'desktop/diag-export.js'];
  let bad = 0;
  for (const rel of targets) {
    try {
      // asar 内路径在 Windows 上以反斜杠列出，提取时两种分隔符都尝试
      let packed = null;
      try { packed = asar.extractFile(archive, rel); } catch (e) { packed = asar.extractFile(archive, rel.split('/').join(path.sep)); }
      const src = fs.readFileSync(path.join(ROOT, rel));
      if (!packed || sha256(packed) !== sha256(src)) { bad++; log(`  ✗ asar 与源码不一致：${rel}`); }
    } catch (e) { bad++; log(`  ✗ asar 读取失败：${rel}（${e.message}）`); }
  }
  log(`交付目录 app.asar 自检：${targets.length} 个第一方文件，不一致 ${bad} 个`);
  return bad === 0;
}

/* ---------------- 询问（交互终端） ---------------- */
function askYesNo(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (ans) => { rl.close(); resolve(/^\s*(y|yes|是)\s*$/i.test(ans || '')); });
  });
}

/* ================= 主流程 ================= */
async function main() {
  log('============================================================');
  log('构建发行版（build_release.mjs）');
  log(`仓库：${ROOT}`);
  log(`时间：${new Date().toLocaleString('zh-CN')}`);
  log(`参数：${argv.join(' ') || '(默认)'}`);
  log(`日志：${LOG_FILE}`);
  log('============================================================');

  /* ---- 1. 预检 ---- */
  log('[1/5] 预检');
  // 工作区洁净门禁（P0.3 / G-3）：打包按工作区执行，默认只允许「已提交源码」，避免测的/交的不是同一份
  if (opt.allowDirty) {
    log('已跳过工作区洁净检查（--allow-dirty）');
  } else {
    const dirty = gitDirtyFiles();
    if (dirty === null) {
      log('未检测到 git 仓库：跳过工作区洁净检查');
    } else if (dirty.length) {
      log('工作区存在未提交改动（' + dirty.length + ' 项）：' + dirty.slice(0, 8).join('，') + (dirty.length > 8 ? ' …' : ''));
      fail('工作区不洁净：先提交改动再打包，或加 --allow-dirty 显式覆盖（交付内容将不等于已提交源码）');
    } else {
      log('工作区洁净：打包内容＝已提交源码');
    }
  }
  if (!fs.existsSync(EB_CLI)) fail('未找到 electron-builder（node_modules/electron-builder/out/cli/cli.js），请先执行 npm install');
  if (!fs.existsSync(LAUNCHER)) fail('未找到启动器成品：' + path.relative(ROOT, LAUNCHER));
  if (!fs.existsSync(MAKE_RELEASE)) fail('未找到发布脚本：tools/make_release.mjs');

  const contentDir = path.join(ROOT, 'Content');
  fs.mkdirSync(contentDir, { recursive: true });
  const contentManifest = buildManifest(contentDir);
  const complete = contentManifest.stations.filter(s => s.complete).map(s => s.code);
  const missing = contentManifest.missing;
  log(`Content/：齐全 ${complete.length} 站${complete.length ? '（' + complete.join(', ') + '）' : ''}；缺包 ${missing.length} 站${missing.length ? '（' + missing.join(', ') + '）' : ''}`);
  if (missing.length && !opt.allowDemo) {
    if (process.stdin.isTTY) {
      const yes = await askYesNo(`源 Content/ 缺站资源包：${missing.join(', ')}。\n是否按演示占位（DEMO）继续交付？[y/N] `);
      if (!yes) fail('已取消（缺站资源包；补齐 Content/<站代号>.pkg 与 .res 后重试，或加 --allow-demo）');
      opt.allowDemo = true;
      log('用户确认：按演示占位继续（等价 --allow-demo）');
    } else {
      fail(`源 Content/ 缺站资源包：${missing.join(', ')}。补齐资源包，或加 --allow-demo 显式按演示交付`);
    }
  } else if (missing.length && opt.allowDemo) {
    log('缺站但已指定 --allow-demo：按演示占位交付');
  }

  /* ---- 2. 门禁 ---- */
  log('[2/5] 门禁（静态检查 + 单测 + 一键验收）');
  if (opt.skipGate) {
    log('已跳过（--skip-gate）');
  } else {
    const r1 = await run(NODE, [path.join(ROOT, 'tools', 'check_static.mjs')], 'node tools/check_static.mjs');
    if (r1.code !== 0) fail('静态检查（check_static）未通过，终止构建');
    const r2 = await run(NODE, ['--test'], 'node --test');
    if (r2.code !== 0) fail('单元测试未通过（node --test），终止构建');
    const r3 = await run(NODE, [path.join(ROOT, 'tools', 'verify_all.mjs'), '--skip-static', '--skip-unit', '--skip-release'],
      'node tools/verify_all.mjs --skip-static --skip-unit --skip-release');
    if (r3.code !== 0) fail('一键验收 verify_all 未通过（界面/截图/冒烟/详情/组合态/性能/资源），终止构建');
  }

  /* ---- 3. 构建 electron-builder ---- */
  log('[3/5] electron-builder 构建（--win dir）');
  fs.mkdirSync(DIST, { recursive: true });

  let fallback = false;
  let buildRoot = DIST;              // 构建输出根（含 win-unpacked）
  let fallbackDir = null;
  let unpacked = UNPACKED;

  // 先尝试清理旧 dist/win-unpacked，保证本次构建是全新产物
  if (fs.existsSync(UNPACKED)) {
    log('清理旧 dist/win-unpacked ...');
    const ok = rmTree(UNPACKED, '旧 dist/win-unpacked');
    if (!ok) {
      if (opt.noFallback) fail('旧 dist/win-unpacked 被占用无法清理，且已指定 --no-fallback');
      fallback = true;
      log('⚠ 旧 dist/win-unpacked 被占用（通常是杀毒/索引进程锁定 resources/app.asar）→ 改用临时输出目录构建');
    }
  }

  async function ebBuild(toDir, isFallback) {
    const args = [EB_CLI, '--win', 'dir'];
    if (isFallback) args.push('--config.directories.output=' + toDir);
    const r = await run(NODE, args, `electron-builder --win dir${isFallback ? '（输出 ' + path.relative(ROOT, toDir) + '）' : ''}`);
    return r.code === 0;
  }

  let built = false;
  if (!fallback) {
    built = await ebBuild(undefined, false);
    if (!built) {
      if (opt.noFallback) fail('electron-builder 构建失败');
      log('⚠ 常规构建失败（可能 dist/win-unpacked 被占用），尝试回退到临时输出目录 ...');
      fallback = true;
    }
  }
  if (fallback) {
    fallbackDir = path.join(DIST, `_build-${TS}`);
    fs.mkdirSync(fallbackDir, { recursive: true });
    buildRoot = fallbackDir;
    unpacked = path.join(fallbackDir, 'win-unpacked');
    built = await ebBuild(fallbackDir, true);
    if (!built) fail('electron-builder 回退构建失败');
  }
  const asarPath = path.join(unpacked, 'resources', 'app.asar');
  if (!fs.existsSync(asarPath)) fail('构建产物缺少 resources/app.asar：' + asarPath);
  const staleMin = (Date.now() - fs.statSync(asarPath).mtimeMs) / 60000;
  if (staleMin > 30) fail(`构建产物 app.asar 时间异常陈旧（${staleMin.toFixed(0)} 分钟前），疑似未真正重建`);
  log(`构建完成：${path.relative(ROOT, unpacked)}（app.asar ${(fs.statSync(asarPath).size / 1024).toFixed(0)} KB，${fallback ? '回退模式' : '常规模式'}）`);

  /* ---- 4. 组装交付目录 ---- */
  log('[4/5] 组装交付目录（make_release）');
  const demoFlag = opt.allowDemo ? ['--allow-demo'] : [];

  if (!fallback) {
    const r = await run(NODE, [MAKE_RELEASE, ...demoFlag], 'node tools/make_release.mjs' + (opt.allowDemo ? ' --allow-demo' : ''));
    if (r.code !== 0) fail('make_release 组装失败');
    // 若 --out 指向自定义目录：把默认交付目录镜像过去
    if (path.resolve(opt.outDir) !== path.resolve(OUT_DEFAULT)) {
      fs.mkdirSync(opt.outDir, { recursive: true });
      const defEngine = path.join(OUT_DEFAULT, 'Engine');
      if (fs.existsSync(defEngine)) runSync('attrib', ['-h', defEngine]);
      const rj = runSync('robocopy', [OUT_DEFAULT, opt.outDir, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1']);
      if (fs.existsSync(defEngine)) runSync('attrib', ['+h', defEngine]);
      if (rj.code >= 8) fail('robocopy 镜像到 --out 目录失败（exit ' + rj.code + '）');
      const outEngine = path.join(opt.outDir, 'Engine');
      if (fs.existsSync(outEngine)) runSync('attrib', ['+h', outEngine]);
      log('已镜像交付目录到：' + opt.outDir);
    }
  } else {
    // 回退：临时副本 make_release 输出到 fallbackDir，再 robocopy /MIR 到最终交付目录
    const tmpScript = path.join(ROOT, 'tools', `.release-tmp-${TS}.mjs`);
    const src = fs.readFileSync(MAKE_RELEASE, 'utf8');
    const needle = "const dist = path.join(root, 'dist');";
    if (!src.includes(needle)) fail('make_release.mjs 结构已变化（找不到 "const dist = path.join(root, \'dist\');"），无法走回退路径');
    const relBuild = path.relative(ROOT, fallbackDir).split(path.sep).join('/');
    fs.writeFileSync(tmpScript, src.replace(needle, `const dist = path.resolve(root, ${JSON.stringify(relBuild)});   // build_release 回退临时副本`), 'utf8');
    let r;
    try {
      r = await run(NODE, [tmpScript, ...demoFlag], 'make_release（回退临时副本）' + (opt.allowDemo ? ' --allow-demo' : ''));
    } finally {
      try { fs.rmSync(tmpScript, { force: true }); } catch (e) { /* ignore */ }
    }
    if (r.code !== 0) fail('make_release 组装失败（回退路径）');
    const srcOut = path.join(fallbackDir, OUT_NAME);
    if (!fs.existsSync(srcOut)) fail('回退组装产物缺失：' + srcOut);
    fs.mkdirSync(opt.outDir, { recursive: true });
    const dstEngine = path.join(opt.outDir, 'Engine');
    if (fs.existsSync(dstEngine)) runSync('attrib', ['-h', dstEngine]);
    const rj = runSync('robocopy', [srcOut, opt.outDir, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1']);
    if (rj.code >= 8) fail('robocopy 镜像到交付目录失败（exit ' + rj.code + '）');
    if (fs.existsSync(dstEngine)) runSync('attrib', ['+h', dstEngine]);
    log('回退模式：交付目录已由新构建镜像到 ' + opt.outDir);
    log('回退模式：旧 dist/win-unpacked 保持原样（被锁，未更新；交付请使用上面的交付目录）');
  }

  /* ---- 5. 校验 ---- */
  log('[5/5] 校验交付目录');
  if (opt.skipVerify) {
    log('已跳过 verify_release 与交付程序冒烟（--skip-verify）');
  } else {
    const rvArgs = [path.join(ROOT, 'tools', 'verify_release.mjs'), '--dir', opt.outDir, '--strict'];
    if (opt.allowDemo) rvArgs.push('--allow-demo');
    const rv = await run(NODE, rvArgs, 'node tools/verify_release.mjs --dir ' + opt.outDir + ' --strict' + (opt.allowDemo ? ' --allow-demo' : ''));
    if (rv.code !== 0) fail('verify_release 校验失败');
    if (fallback) {
      log('回退模式附加校验（交付目录自身的 app.asar 与源码）：');
      const okAsar = verifyDeliveryAsar(opt.outDir);
      if (okAsar === false) fail('交付目录 app.asar 与源码不一致');
    }
    // 交付目录可执行文件冒烟（经外层启动器拉起 Engine 引擎，--smoke-test 自动使用临时 userData）
    log('交付目录可执行文件冒烟（GasTwinConsole.exe --smoke-test）...');
    const exe = path.join(opt.outDir, 'GasTwinConsole.exe');
    if (!fs.existsSync(exe)) fail('交付目录缺少 GasTwinConsole.exe');
    const smokeOut = path.join(ROOT, 'artifacts', 'release', 'delivered-smoke.png');
    fs.mkdirSync(path.dirname(smokeOut), { recursive: true });
    const rs = spawnSync(exe, ['--smoke-test'], {
      cwd: opt.outDir, env: cleanEnv({ SMOKE_OUT: smokeOut }), encoding: 'utf8', timeout: 150000, windowsHide: true, maxBuffer: 8 * 1024 * 1024
    });
    const smokeText = String((rs.stdout || '') + (rs.stderr || ''));
    logRaw(smokeText);
    let smokeOk = false;
    const sm = smokeText.match(/SMOKE_RESULT (\{.*\})/);
    if (sm) { try { const parsed = JSON.parse(sm[1]); smokeOk = parsed && parsed.ok === true; } catch (e) {} }
    if (!smokeOk) fail('交付目录 GasTwinConsole.exe --smoke-test 未通过（status=' + rs.status + '）：' + smokeText.replace(/\s+/g, ' ').slice(-400));
    else log('交付目录可执行文件冒烟通过');
  }

  /* ---- 清理回退临时构建目录 ---- */
  if (fallback && fallbackDir) {
    log('清理临时构建目录：' + path.relative(ROOT, fallbackDir));
    if (!rmTree(fallbackDir, '临时构建目录')) log('提示：临时目录未清掉（可能被安全软件锁定），不影响交付，可稍后手工删除。');
  }

  /* ---- 汇总 ---- */
  const ver = readVersion(opt.outDir) || {};
  log('============================================================');
  log('✓ 发行版构建完成');
  log(`  交付目录：${opt.outDir}`);
  if (fs.existsSync(opt.outDir)) log(`  体积：${dirSizeMB(opt.outDir)} MB`);
  log(`  版本 ${ver.version || '?'} · 构建 ${ver.buildTime || '?'} · commit ${ver.commit || '?'} · electron ${ver.electron || '?'}`);
  if (ver.sourceHash) log(`  源码哈希：${ver.sourceHash}`);
  log(`  模式：${fallback ? '回退（临时输出目录，旧 dist/win-unpacked 未更新）' : '常规'}${opt.allowDemo ? ' · 演示交付（少量站场缺包）' : ''}`);
  log(`  耗时：${((Date.now() - T0) / 1000).toFixed(1)} s · 日志：${LOG_FILE}`);
  log('============================================================');
}

main().catch((e) => {
  log('[异常] ' + (e && e.stack ? e.stack : String(e)));
  log('日志：' + LOG_FILE);
  process.exit(1);
});
