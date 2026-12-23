// 验收公共 harness（T-03）：Electron 入口解析、无头 Edge/CDP 会话、检查项收集与 JSON 报告
// 供 tools/ 根目录的门禁脚本复用：verify_all / verify_display / verify_shots
// 约定：不引入第三方依赖（Node 内置 + 系统 Edge），临时 profile 写系统临时目录并在 close() 清理
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

// 仓库根目录（tools/lib → 上一级 tools → 上一级 根）
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const NODE = process.execPath;
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const today = () => new Date().toISOString().slice(0, 10);

export const EDGE_PATHS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
];
export function findEdge() {
  return EDGE_PATHS.find(p => fs.existsSync(p)) || '';
}

// 验收产物目录：artifacts/<kind>/<YYYY-MM-DD>/（artifacts/ 已 gitignore）
export function artifactsDir(kind, date = today()) {
  const dir = path.join(ROOT, 'artifacts', kind, date);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// 宿主（WorkBuddy 等）可能注入 ELECTRON_RUN_AS_NODE=1，导致 electron 以纯 Node 运行
export function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

export function electronBinary() {
  try {
    const require = createRequire(import.meta.url);
    const p = require('electron');
    return typeof p === 'string' ? p : '';
  } catch (e) { return ''; }
}

export function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}

export function makeChecks() {
  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok: !!ok, ...(detail !== undefined ? { detail } : {}) });
    return !!ok;
  };
  return { results, check };
}

// 启动一个无头 Edge 并连接 page 目标的 CDP 会话
// 返回：{ port, send, ev, wait, navigate, shot, errors, exceptions, onEvent, close }
//  - ev(expr)：awaitPromise + returnByValue；页面抛错返回 { __err: '...' }，超时返回 { __err: 'evaluate timeout...' }
//  - wait(expr, ms)：轮询表达式为真（忽略 __err）直到超时
//  - shot(format, quality)：Page.captureScreenshot → Buffer（默认 jpeg/82 体积小）
export async function launchEdge({
  width = 1600, height = 900, dsf = 1, url = 'about:blank', extraArgs = []
} = {}) {
  const edge = findEdge();
  if (!edge) throw new Error('未找到 Edge（C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe）');
  const port = 9500 + Math.floor(Math.random() * 400);
  const profile = path.join(os.tmpdir(), 'gt_cdp_' + process.pid + '_' + port);
  const proc = spawn(edge, [
    '--headless=new', '--no-first-run', '--disable-extensions', '--mute-audio',
    ...extraArgs,
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile,
    '--window-size=' + width + ',' + height,
    'about:blank'
  ], { stdio: 'ignore' });
  proc.on('error', () => {});

  let tabs = null;
  for (let i = 0; i < 60; i++) {
    try { tabs = await (await fetch('http://127.0.0.1:' + port + '/json')).json(); break; } catch (e) { await sleep(300); }
  }
  if (!tabs) { try { proc.kill(); } catch (e) {} throw new Error('Edge CDP 端口未就绪'); }
  const page = tabs.find(t => t.type === 'page');
  if (!page) { try { proc.kill(); } catch (e) {} throw new Error('未找到 page 目标'); }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('CDP WebSocket 连接失败'));
  });

  let msgId = 0;
  const pending = new Map();
  const errors = [];        // 运行时异常 + console.error（字符串，格式沿用 verify_display）
  const exceptions = [];    // 结构化异常明细
  const listeners = [];

  ws.onmessage = e => {
    let m;
    try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      clearTimeout(p.timer);
      p.resolve(m);
      return;
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails || {};
      const desc = (d.exception && (d.exception.description || d.exception.value)) || '';
      errors.push('EXC ' + (d.text || '') + ' ' + desc + ' @L' + (d.lineNumber + 1));
      exceptions.push({ text: d.text || '', desc: String(desc).slice(0, 400), url: d.url || '', line: (d.lineNumber || 0) + 1 });
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push('CONSOLE ' + (m.params.args || []).map(a => a.value || a.description || '').join(' '));
    }
    for (const fn of listeners) { try { fn(m); } catch (err) {} }
  };

  const send = (method, params = {}, timeoutMs = 60000) => new Promise(resolve => {
    const n = ++msgId;
    const timer = setTimeout(() => {
      if (pending.has(n)) { pending.delete(n); resolve({ __timeout: true, method }); }
    }, timeoutMs);
    pending.set(n, { resolve, timer });
    try {
      ws.send(JSON.stringify({ id: n, method, params }));
    } catch (e) {
      clearTimeout(timer);
      pending.delete(n);
      resolve({ __err: String((e && e.message) || e) });
    }
  });

  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.__timeout) return { __err: 'evaluate timeout: ' + String(expr).slice(0, 60) };
    if (r.__err) return { __err: r.__err };
    const d = r.result && r.result.exceptionDetails;
    if (d) {
      return { __err: (d.text || '') + ' ' + ((d.exception && (d.exception.description || d.exception.value)) || '') };
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  const wait = async (expr, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const v = await ev(expr);
      if (v && !(typeof v === 'object' && v.__err)) return true;
      await sleep(150);
    }
    return false;
  };

  const navigate = async (target, waitMs = 0) => {
    await send('Page.navigate', { url: target });
    if (waitMs) await sleep(waitMs);
  };

  // format: 'jpeg' | 'png'；jpeg 可传 quality（0-100）
  const shot = async (format = 'jpeg', quality = 82) => {
    const params = { format, captureBeyondViewport: false };
    if (format === 'jpeg') params.quality = quality;
    const r = await send('Page.captureScreenshot', params);
    if (!r || !r.result || !r.result.data) throw new Error('captureScreenshot 失败');
    return Buffer.from(r.result.data, 'base64');
  };

  const close = async () => {
    try { ws.close(); } catch (e) {}
    try { proc.kill(); } catch (e) {}
    await sleep(250);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dsf, mobile: false });
  if (url) await navigate(url);

  return { port, send, ev, wait, navigate, shot, errors, exceptions, onEvent: fn => listeners.push(fn), close };
}

// 以子进程跑一步验收并解析 SMOKE_RESULT / DETAIL_RESULT（verify_all 用）
export function runStep(label, cmd, args, opts = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: opts.timeout || 180000,
    env: opts.env || cleanEnv()
  });
  const ms = Date.now() - t0;
  const out = (r.stdout || '') + (r.stderr || '');
  let parsed = null;
  const m = out.match(/(SMOKE_RESULT|DETAIL_RESULT) (\{.*\})/);
  if (m) { try { parsed = JSON.parse(m[2]); } catch (e) {} }
  const ok = r.status === 0 && (!parsed || parsed.ok === true) && (!opts.requireResult || (!!parsed && parsed.ok === true));
  return { label, ok, ms, status: r.status, parsed, out };
}
