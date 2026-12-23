import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
const url = `http://127.0.0.1:${SRV}/index.html`;
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } };
const s = (m, q = {}, ms = 60000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description; };
await s('Page.enable'); await s('Runtime.enable');
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 5000));
console.log('BEFORE ' + JSON.stringify(await ev(`(function(){
  var d=window.__mapDbg('dk'); return {sx:d.sx,sy:d.sy,cx:d.cx,cy:d.cy};
})()`)));
// 注入倾斜
await ev(`(function(){var c=document.getElementById('mapCanvas'),v=document.getElementById('mapView');
v.style.perspective='1200px';v.style.perspectiveOrigin='50% 42%';
c.style.transformOrigin='50% 42%';c.style.transform='rotateX(28deg) scale(1.5)';})()`);
await new Promise(r => setTimeout(r, 600));
// 用 DOMMatrix 求站点变换后的屏幕坐标，派发 mousemove 看命中
console.log('MATRIX ' + JSON.stringify(await ev(`(function(){
  var c=document.getElementById('mapCanvas');
  var d=window.__mapDbg('dk');
  var cs=getComputedStyle(c);
  var m=new DOMMatrix(cs.transform);
  var rect=c.getBoundingClientRect();
  var ox=rect.left+rect.width/2, oy=rect.top+rect.height/2;
  // 站点在画布坐标 (d.sx,d.sy)，画布中心对应 transform-origin 50% 42%
  var w=c.clientWidth,h=c.clientHeight;
  var dx=d.sx-w/2, dy=d.sy-h*0.42;
  var px=ox+m.a*dx+m.c*dy, py=oy+m.b*dx+m.d*dy;
  return {transform:cs.transform,rect:{l:rect.left,t:rect.top,w:rect.width,h:rect.height},
          site:[d.sx,d.sy], projected:[Math.round(px),Math.round(py)], w:w,h:h};
})()`)));
ws.close(); process.exit(0);
