// 拍「常规入地」效果：不同管底净高下，管端入地弯头的形态。
// 走 canvas.toDataURL 取图，绕开本机 headless 截图管线拿不到帧的问题。
import fs from 'node:fs';

const PORT = +(process.env.PORT || 9362);
const URL_PAGE = 'http://127.0.0.1:8907/%E7%AE%A1%E9%81%93%E7%A8%8B%E5%BA%8F%E5%8C%96%E5%BB%BA%E6%A8%A1%E5%B7%A5%E5%85%B7.html';
const OUT = 'E:/PY/管道建模工具/.screenshots';

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const page = targets.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const { res } = pending.get(m.id); pending.delete(m.id); res(m.result ?? m.error); }
};
const send = (method, params = {}) => new Promise(res => { const n = ++id; pending.set(n, { res }); ws.send(JSON.stringify({ id: n, method, params })); });
const ev = async (expr, ms = 60000) => {
  const r = await Promise.race([
    send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }),
    new Promise(r => setTimeout(() => r('__TIMEOUT__'), ms))
  ]);
  if (r === '__TIMEOUT__') return { __timeout: true };
  if (r && r.exceptionDetails) return { __err: (r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 300) };
  return r && r.result ? r.result.value : r;
};

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });

console.log('navigate…');
send('Page.navigate', { url: URL_PAGE + '?nc=' + Date.now() });

const t0 = Date.now();
let ready = false;
for (let i = 0; i < 60; i++) {
  await new Promise(r => setTimeout(r, 3000));
  const v = await ev('typeof PF + "|" + (typeof PF === "object" ? (PF.ST ? "st" : "noST") : "")', 8000);
  const sec = ((Date.now() - t0) / 1000).toFixed(0);
  if (v && typeof v === 'string' && v.startsWith('object|st')) { ready = true; console.log(sec + 's ready'); break; }
  if (i % 5 === 0) console.log(sec + 's…', JSON.stringify(v).slice(0, 80));
}
if (!ready) { console.log('页面未就绪'); process.exit(1); }

// 取图走 WebGLRenderTarget + readRenderTargetPixels：headless 下默认帧缓冲的
// preserveDrawingBuffer=false，直接 toDataURL 会拿到白板。
const helper = await ev(`(()=>{
  window.__shot = (W, H) => {
    const T = PF.T, r = PF.renderer, sc = PF.world.parent, cm = PF.camera;
    const rt = new T.WebGLRenderTarget(W, H);
    if (T.SRGBColorSpace) rt.texture.colorSpace = T.SRGBColorSpace;
    const prevRT = r.getRenderTarget(), prevAspect = cm.aspect;
    cm.aspect = W / H; cm.updateProjectionMatrix(); cm.updateMatrixWorld();
    r.setRenderTarget(rt);
    r.render(sc, cm);
    const buf = new Uint8Array(W * H * 4);
    r.readRenderTargetPixels(rt, 0, 0, W, H, buf);
    r.setRenderTarget(prevRT);
    cm.aspect = prevAspect; cm.updateProjectionMatrix();
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      const src = (H - 1 - y) * W * 4, dst = y * W * 4;
      img.data.set(buf.subarray(src, src + W * 4), dst);
    }
    ctx.putImageData(img, 0, 0);
    rt.dispose();
    return cv.toDataURL('image/png');
  };
  return 'ok';
})()`, 30000);
console.log('helper', JSON.stringify(helper));

// 相机：把镜头摆到管端斜前上方，看入地弯头
const CAM = { theta: 0.85, phi: 1.12, radius: 4.2, tx: 0, ty: 0.3, tz: 0 };

const cases = [
  { name: 'clear_050', y: 0.50, dn: 0.4 },
  { name: 'clear_035', y: 0.35, dn: 0.4 },
  { name: 'clear_025', y: 0.25, dn: 0.4 },
  { name: 'clear_010', y: 0.10, dn: 0.4 },
  { name: 'clear_000', y: 0.00, dn: 0.4 }
];

for (const c of cases) {
  const setup = `(()=>{
    PF.ST.devices=[]; PF.ST.models=[]; PF.ST.valves=[]; PF.ST.flanges=[]; PF.ST.sel=null;
    PF.ST.groundY=0; PF.ST.groundAuto=true;
    PF.ST.pipes=[{id:'p1',dn:${c.dn},y:${c.y},color:'yellow',pts:[[-3,${c.y},0],[0,${c.y},0]]}];
    PF.rebuild();
    const cam=PF.cam; cam.theta=${CAM.theta}; cam.phi=${CAM.phi}; cam.radius=${CAM.radius};
    cam.target.set(${CAM.tx}, ${CAM.ty}, ${CAM.tz});
    PF.applyCam();
    const sc = PF.world.parent;
    PF.renderer.render(sc, PF.camera);
    const P = PF.ST.pipes[0];
    const grp = PF.world.children.find(o=>o.userData.sel && o.userData.sel.type==='pipe');
    const b = grp ? new PF.T.Box3().setFromObject(grp) : null;
    return JSON.stringify({ dive:P._dive, minY: b&&!b.isEmpty()? +b.min.y.toFixed(3):null,
      maxX: b&&!b.isEmpty()? +b.max.x.toFixed(3):null });
  })()`;
  const info = await ev(setup, 90000);
  if (info && info.__err) { console.log(c.name, 'ERR', info.__err); continue; }
  const url = await ev(`__shot(1100, 700)`, 90000);
  if (typeof url !== 'string' || !url.startsWith('data:image')) { console.log(c.name, 'shot fail', JSON.stringify(url).slice(0, 120)); continue; }
  const buf = Buffer.from(url.split(',')[1], 'base64');
  fs.writeFileSync(`${OUT}/diveN_${c.name}.png`, buf);
  console.log(c.name.padEnd(10), 'bytes=' + String(buf.length).padEnd(8), info);
}
ws.close();
process.exit(0);
