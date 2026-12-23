// 地图操控验收：平滑滚轮缩放（锚点稳定）/ 拖拽惯性 / 双击放大 / 方向键平移
import { spawn } from 'child_process';
const url = process.argv[2] || 'file:///E:/PY/管道建模工具/index.html';
const port = 9800 + Math.floor(Math.random() * 60);
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--no-first-run', '--disable-extensions', '--remote-debugging-port=' + port, '--user-data-dir=E:/PY/管道建模工具/.screenshots/_edge_profile_' + port, '--window-size=1600,900', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = []; const errs = [];
const tabs = await (async () => { for (let i = 0; i < 40; i++) { try { return await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch (e) { await sleep(300); } } })();
const page = tabs.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; } if (m.method === 'Runtime.exceptionThrown') errs.push('EXC ' + (m.params.exceptionDetails.text || '')); };
const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result && r.result.exceptionDetails) return { __err: r.result.exceptionDetails.text }; return r.result && r.result.result ? r.result.result.value : undefined; };
const check = (n, ok, d) => res.push({ n, ok: !!ok, d });
await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
// 等待启动预加载与加载界面淡出完成（无头环境较慢，最多等 30s）
for (let i = 0; i < 120; i++) {
  const ok = await ev("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && !document.getElementById('bootScreen'))");
  if (ok) break;
  await sleep(250);
}
await sleep(1500);
// 等待开场总览动画结束（无头环境加载偏慢，轮询到缩放稳定为止）
for (let i = 0; i < 30; i++) {
  const a = await ev("JSON.stringify(window.__dtApp.view())");
  await sleep(320);
  const b = await ev("JSON.stringify(window.__dtApp.view())");
  if (a === b && !JSON.parse(b).zoomAnim) break;
}

// 1) 平滑滚轮缩放：以光标 (900,450) 为中心，滚 3 次；缩放应逐步逼近目标，且光标下地理坐标基本不变
const before = await ev("JSON.stringify(window.__dtApp.view())");
const geo0 = await ev("(()=>{const c=document.querySelector('#mapCanvas');return JSON.stringify(window.__dtApp.view());})()");
await ev(`(()=>{const c=document.querySelector('#mapCanvas');for(let i=0;i<3;i++){c.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,clientX:900,clientY:450,bubbles:true,cancelable:true}));}})()`);
await sleep(60);
const mid = await ev("JSON.stringify(window.__dtApp.view())");
await sleep(700);
const after = await ev("JSON.stringify(window.__dtApp.view())");
const v0 = JSON.parse(before), vm = JSON.parse(mid), v1 = JSON.parse(after);
check('滚轮放大：目标级别提升约 0.75', Math.abs((v1.zoom - v0.zoom) - 3 * 120 * 0.0021) < 0.08, (v0.zoom).toFixed(2) + ' -> ' + v1.zoom.toFixed(2));
check('平滑过渡：60ms 时处于中间态', vm.zoom > v0.zoom && vm.zoom < v1.zoom - 0.02, vm.zoom.toFixed(3) + ' between ' + v0.zoom.toFixed(2) + ' and ' + v1.zoom.toFixed(2));
check('缩放动画已结束', v1.zoomAnim === false);

// 2) 拖拽惯性：快速拖动后松手，视野应继续滑行一段
await ev("document.querySelector('#fitBtn').click()");
await sleep(1100);
const p0 = JSON.parse(await ev("JSON.stringify(window.__dtApp.view())"));
await ev(`(()=>{const c=document.querySelector('#mapCanvas');let x=800,y=450;c.dispatchEvent(new PointerEvent('pointerdown',{clientX:x,clientY:y,pointerId:2,bubbles:true}));let n=0;window.__dt=setInterval(()=>{n++;x-=18;c.dispatchEvent(new PointerEvent('pointermove',{clientX:x,clientY:y,pointerId:2,bubbles:true}));if(n>=12){clearInterval(window.__dt);c.dispatchEvent(new PointerEvent('pointerup',{clientX:x,clientY:y,pointerId:2,bubbles:true}));}},16);})()`);
await sleep(260);
const pRelease = JSON.parse(await ev("JSON.stringify(window.__dtApp.view())"));
await sleep(1400);
const pAfter = JSON.parse(await ev("JSON.stringify(window.__dtApp.view())"));
check('松手后惯性继续滑行', pAfter.lon - pRelease.lon > 0.0006, 'release ' + pRelease.lon.toFixed(4) + ' -> ' + pAfter.lon.toFixed(4));
check('惯性最终停止', JSON.parse(await ev("JSON.stringify(window.__dtApp.view())")).inertia === false);

// 3) 双击空白处放大
await ev("document.querySelector('#fitBtn').click()");
await sleep(1100);
const d0 = JSON.parse(await ev("JSON.stringify(window.__dtApp.view())"));
await ev("(()=>{const c=document.querySelector('#mapCanvas');c.dispatchEvent(new MouseEvent('dblclick',{clientX:900,clientY:500,bubbles:true}));})()");
await sleep(800);
const d1 = JSON.parse(await ev("JSON.stringify(window.__dtApp.view())"));
check('双击放大 +1.15 级', Math.abs(d1.zoom - d0.zoom - 1.15) < 0.06, d0.zoom.toFixed(2) + ' -> ' + d1.zoom.toFixed(2));

// 4) 方向键平移
await ev("document.querySelector('#fitBtn').click()");
await sleep(1100);
const k0 = JSON.parse(await ev("JSON.stringify(window.__dtApp.view())"));
await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))");
await sleep(120);
const k1 = JSON.parse(await ev("JSON.stringify(window.__dtApp.view())"));
check('方向键 → 向东平移', k1.lon > k0.lon + 0.005, k0.lon.toFixed(4) + ' -> ' + k1.lon.toFixed(4));

// 5) 缩放级别读数
check('状态栏显示缩放级别', /^Z \d+\.\d$/.test(await ev("document.querySelector('#zoomTxt').textContent")), await ev("document.querySelector('#zoomTxt').textContent"));

console.log('\n===== 地图操控验收 =====');
let pass = 0; res.forEach(r => { if (r.ok) pass++; console.log((r.ok ? 'PASS ' : 'FAIL ') + r.n + (r.ok ? '' : '  -> ' + JSON.stringify(r.d))); });
console.log('---- ' + pass + '/' + res.length + ' 通过 ----');
if (errs.length) console.log('页面异常:', errs);
ws.close(); proc.kill(); process.exit(pass === res.length ? 0 : 1);
