import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
const url = `http://127.0.0.1:${SRV}/index.html`;
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
const s = (m, q = {}, ms = 60000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description; };
await s('Page.enable'); await s('Runtime.enable');
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 6500));
console.log('STATE ' + JSON.stringify(await ev(`(function(){
  var v=document.getElementById('mapView');
  return {tilted:v.classList.contains('tilted'),
          tiltBtnOn:document.getElementById('tiltBtn').classList.contains('on'),
          transform:getComputedStyle(document.getElementById('mapCanvas')).transform};
})()`)));
// 逆变换往返精度：多个画布点 -> 屏幕 -> 画布，误差应 < 1px
console.log('ROUNDTRIP ' + JSON.stringify(await ev(`(function(){
  var pts=[[100,100],[378,244],[650,400],[200,420],[700,120],[378,480]];
  return pts.map(function(pt){
    var sc=canvasToClient(pt[0],pt[1]);
    var back=clientToCanvas(sc.x,sc.y);
    return {in:pt, out:[+back.x.toFixed(1),+back.y.toFixed(1)],
            err:+Math.hypot(back.x-pt[0],back.y-pt[1]).toFixed(2)};
  });
})()`)));
console.log('ERRS ' + JSON.stringify(errs.slice(0,5)));
const shot=await s('Page.captureScreenshot',{format:'png',captureBeyondViewport:false},150000);
fs.writeFileSync('E:/PY/管道建模工具/.shot_2p5d.png',Buffer.from(shot.result.data,'base64'));
console.log('SHOT ok');
ws.close(); process.exit(0);
