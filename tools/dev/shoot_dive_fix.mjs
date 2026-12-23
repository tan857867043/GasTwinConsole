// 入地修复后视觉截图（复用已加载页面，适配软件渲染的慢帧）
import fs from 'node:fs';
const port = +(process.env.PORT || 9360);
const t = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const pg = t.find(x => x.type === 'page' && /%E7%AE%A1%E9%81%93/.test(x.url)) || t.find(x => x.type === 'page');
const ws = new WebSocket(pg.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const p = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m.result ?? m.error); p.delete(m.id); } };
const send = (method, params = {}) => new Promise(res => { const n = ++id; p.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
const ev = async (expr, ms = 40000) => {
  const r = await Promise.race([send('Runtime.evaluate', { expression: expr, returnByValue: true }), new Promise(r => setTimeout(() => r('TIMEOUT'), ms))]);
  if (r === 'TIMEOUT') return 'TIMEOUT';
  if (r && r.exceptionDetails) return 'ERR ' + String(r.exceptionDetails.exception?.description || '').slice(0, 150);
  return r && r.result ? r.result.value : r;
};
await send('Page.enable'); await send('Runtime.enable');

const build = (H) => `(()=>{
  PF.ST.devices=[]; PF.ST.models=[]; PF.ST.valves=[]; PF.ST.flanges=[];
  PF.ST.groundY=0; PF.ST.groundAuto=true;
  PF.ST.pipes=[{id:'p1',dn:0.4,y:${H},pts:[[0,${H},0],[4,${H},0],[4,${H},-2]]}];
  PF.ST.sel={type:'pipe',id:'p1'}; PF.rebuild();
  PF.cam.target.set(2,0.6,-0.6); PF.cam.theta=-0.85; PF.cam.phi=1.02; PF.cam.radius=9;
  PF.applyCam();
  return PF.ST.pipes[0]._dive.join(',');
})()`;

const shot = async (file) => {
  const r = await Promise.race([send('Page.captureScreenshot', { format: 'png' }), new Promise(res => setTimeout(() => res('TIMEOUT'), 90000))]);
  if (!r || r === 'TIMEOUT' || !r.data) { console.log('shot fail', file); return false; }
  fs.writeFileSync('E:/PY/管道建模工具/.screenshots/' + file, Buffer.from(r.data, 'base64'));
  console.log('shot', file, Math.round(r.data.length / 1024) + 'KB');
  return true;
};

console.log('y=0 dive', await ev(build(0)));
await new Promise(r => setTimeout(r, 2500));
await shot('dive_fix_h0.png');

console.log('y=0.1 dive', await ev(build(0.1)));
await new Promise(r => setTimeout(r, 2500));
await shot('dive_fix_h01.png');
process.exit(0);
