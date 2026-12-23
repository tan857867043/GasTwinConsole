// 通用 CDP 小工具：连接 9344 端口的 Edge，执行表达式、截图
import fs from 'fs';
const PORT = Number(process.env.CDP_PORT || 9344);
let ws, id = 0;
const pending = new Map();
const events = [];                    // 收集 Console / 异常等事件，便于排查页面报错

async function connect() {
  const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
  const page = tabs.find(t => t.type === 'page' && !t.url.startsWith('devtools'));
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const cb = pending.get(m.id); pending.delete(m.id); cb(m); return; }
    if (m.method) {
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails || {};
        events.push('EXC ' + (d.text || '') + ' ' + ((d.exception && (d.exception.description || d.exception.value)) || '') + ' @L' + (d.lineNumber + 1) + ':' + d.columnNumber);
      } else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) {
        events.push('CONSOLE ' + m.params.type + ' ' + (m.params.args || []).map(a => a.value || a.description || a.type).join(' '));
      } else if (m.method === 'Log.entryAdded') {
        const en = m.params.entry || {};
        if (en.level === 'error') events.push('LOG ' + (en.text || '') + ' @' + (en.url || '').slice(-30) + ':' + (en.lineNumber || 0));
      }
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable').catch(() => {});
}
function send(method, params = {}) {
  return new Promise(res => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
}
// 带超时的调用：页面主线程忙（重建场景 / 软件渲染首帧）时不会把脚本永久挂住
function sendT(method, params = {}, ms = 25000) {
  return new Promise(res => {
    const n = ++id;
    const timer = setTimeout(() => { if (pending.has(n)) { pending.delete(n); res({ __timeout: true }); } }, ms);
    pending.set(n, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
}
async function nav(url, wait = 4500) {
  // 加时间戳绕过浏览器缓存，保证每次都加载最新页面
  const u = url + (url.includes('?') ? '&' : '?') + 'nc=' + Date.now();
  await send('Page.navigate', { url: u });
  await sleep(wait);
  // 页面首帧/场景重建可能很慢（软件渲染下尤其），轮询到 PF 就绪再返回，避免后续 evaluate 撞上空窗
  for (let i = 0; i < 24; i++) {
    const r = await sendT('Runtime.evaluate', { expression: "typeof PF === 'object'", returnByValue: true }, 4000);
    if (r && r.result && r.result.result && r.result.result.value === true) return;
    if (r && r.__timeout) { await sleep(500); continue; }   // 主线程忙 → 继续等
    // 页面里根本没有 PF（别的页面）就别白等
    if (r && r.result && r.result.result && r.result.result.value === false &&
        await (async () => {
          const t = await sendT('Runtime.evaluate', { expression: "!!document.querySelector('canvas, #tools, #app')", returnByValue: true }, 4000);
          return !!(t && t.result && t.result.result && t.result.result.value);
        })()) return;
    await sleep(700);
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function evalJS(expr, awaitPromise = true) {
  const r = await sendT('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise }, 60000);
  if (r && r.__timeout) return { error: 'evaluate timeout（页面主线程忙）' };
  if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || '') };
  if (r.result && r.result.result && r.result.result.value !== undefined) return r.result.result.value;
  return r.result && r.result.result;
}
async function shot(out, w = 1600, h = 900, scale = 1) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: scale, mobile: false });
  await sleep(400);
  const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
  return fs.statSync(out).size;
}
async function shotClip(out, x, y, w, h, scale = 1) {
  await send('Page.bringToFront').catch(() => {});
  await sleep(600);
  const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip: { x, y, width: w, height: h, scale } });
  fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
  return fs.statSync(out).size;
}
export { connect, nav, evalJS, shot, shotClip, sleep, send, sendT, events };
export const drainEvents = () => events.splice(0, events.length);
const APP_PORT = process.env.APP_PORT || 8917;   // 8907 的 http.server 常被回收，8917 是常驻的那个
export const URL = 'http://127.0.0.1:' + APP_PORT + '/' + encodeURIComponent('管道程序化建模工具.html');
export const APP_URL = URL;
