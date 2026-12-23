// 近景检查入地护套与管壁的贴合（俯视 / 侧视 / 逆管轴）
import fs from 'node:fs';

const PORT = +(process.env.PORT || 9362);
const URL_PAGE = 'http://127.0.0.1:8907/%E7%AE%A1%E9%81%93%E7%A8%8B%E5%BA%8F%E5%8C%96%E5%BB%BA%E6%A8%A1%E5%B7%A5%E5%85%B7.html';
const OUT = 'E:/PY/管道建模工具/.screenshots';
const TAG = process.env.TAG || '';
const WANT = process.env.WANT || '';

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
send('Page.navigate', { url: URL_PAGE + '?nc=' + Date.now() });

let ready = false;
for (let i = 0; i < 60; i++) {
  await new Promise(r => setTimeout(r, 2000));
  const v = await ev('typeof PF + "|" + (typeof PF === "object" ? (PF.ST ? "st" : "noST") : "")', 8000);
  if (v && typeof v === 'string' && v.startsWith('object|st')) { ready = true; break; }
}
if (!ready) { console.log('页面未就绪'); process.exit(1); }

await ev(`(()=>{
  window.__shot = (W, H) => {
    const T = PF.T, r = PF.renderer, sc = PF.world.parent, cm = PF.camera;
    const rt = new T.WebGLRenderTarget(W, H);
    if (T.SRGBColorSpace) rt.texture.colorSpace = T.SRGBColorSpace;
    const prevRT = r.getRenderTarget(), prevAspect = cm.aspect;
    cm.aspect = W / H; cm.updateProjectionMatrix(); cm.updateMatrixWorld();
    r.setRenderTarget(rt); r.render(sc, cm);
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

// 斜插管（DN400，管端下倾 ~48°），交点在 (1.567, 0, 0) 附近
const SLANT = { dn: 0.4, pts: [[-1.8, 1.4, 0], [0.3, 1.4, 0], [1.25, 0.35, 0]] };
const FLAT = { dn: 0.4, pts: [[-3, 0.5, 0], [0, 0.5, 0]] };
const SLANT15 = { dn: 0.4, pts: [[-2.6, 1.0, 0], [0, 0.42, 0], [1.5, 0, 0]] };
const SLANT20 = { dn: 0.4, pts: [[-2.5, 1.2, 0], [0, 0.7, 0], [1.9, 0, 0]] };
const CASES = [
  { name: 's15_top', p: SLANT15, cam: { theta: 0.9, phi: 0.25, radius: 2.2, tx: 1.5, ty: 0.05, tz: 0 } },
  { name: 's15_close', p: SLANT15, cam: { theta: 1.05, phi: 1.30, radius: 2.6, tx: 1.2, ty: 0.25, tz: 0 } },
  { name: 's20_top', p: SLANT20, cam: { theta: 0.9, phi: 0.25, radius: 2.2, tx: 1.9, ty: 0.05, tz: 0 } },
  { name: 'slant_puretop', p: SLANT, cam: { theta: 0.6, phi: 0.12, radius: 1.9, tx: 1.57, ty: 0.05, tz: 0 } },
  { name: 'slant_side', p: SLANT, cam: { theta: 1.57, phi: 1.42, radius: 1.15, tx: 1.57, ty: 0.16, tz: 0 } },
  { name: 'slant_side2', p: SLANT, cam: { theta: 1.57, phi: 1.25, radius: 1.35, tx: 1.57, ty: 0.14, tz: 0 } },
  { name: 'slant_back', p: SLANT, cam: { theta: -1.57, phi: 1.30, radius: 1.35, tx: 1.57, ty: 0.14, tz: 0 } },
  { name: 'slant_top', p: SLANT, cam: { theta: 0.9, phi: 0.45, radius: 1.5, tx: 1.57, ty: 0.05, tz: 0 } },
  { name: 'slant_close', p: SLANT, cam: { theta: 1.05, phi: 1.30, radius: 2.3, tx: 1.05, ty: 0.28, tz: 0 } },
  { name: 'flat_side', p: FLAT, cam: { theta: 1.57, phi: 1.42, radius: 1.4, tx: 0.75, ty: 0.16, tz: 0 } },
  { name: 'flat_top', p: FLAT, cam: { theta: 0.9, phi: 0.5, radius: 1.8, tx: 0.75, ty: 0.05, tz: 0 } },
  { name: 's48_dn100', p: { dn: 0.1, pts: [[-1.5, 0.6, 0], [0.3, 0.6, 0], [0.95, 0.3, 0]] },
    cam: { theta: 1.05, phi: 1.30, radius: 1.5, tx: 1.1, ty: 0.12, tz: 0 } },
  { name: 'flat_dn100', p: { dn: 0.1, pts: [[-2, 0.5, 0], [0, 0.5, 0]] },
    cam: { theta: 1.05, phi: 1.30, radius: 1.5, tx: 0.5, ty: 0.12, tz: 0 } }
];

const wantList = WANT ? WANT.split(',') : null;
for (const c of CASES) {
  if (wantList && !wantList.includes(c.name)) continue;
  const setup = `(()=>{
    PF.ST.devices=[]; PF.ST.models=[]; PF.ST.valves=[]; PF.ST.flanges=[]; PF.ST.sel=null;
    PF.ST.groundY=0; PF.ST.groundAuto=true;
    PF.ST.pipes=[{id:'p1',dn:${c.p.dn},y:${c.p.pts[0][1]},color:'yellow',pts:${JSON.stringify(c.p.pts)}}];
    PF.rebuild();
    const cam=PF.cam; cam.theta=${c.cam.theta}; cam.phi=${c.cam.phi}; cam.radius=${c.cam.radius};
    cam.target.set(${c.cam.tx}, ${c.cam.ty}, ${c.cam.tz});
    PF.applyCam();
    const P = PF.ST.pipes[0];
    return JSON.stringify({ dive:P._dive });
  })()`;
  const info = await ev(setup, 90000);
  if (info && info.__err) { console.log(c.name, 'ERR', info.__err); continue; }
  const url = await ev(`__shot(1100, 760)`, 90000);
  if (typeof url !== 'string' || !url.startsWith('data:image')) { console.log(c.name, 'shot fail', JSON.stringify(url).slice(0, 120)); continue; }
  const buf = Buffer.from(url.split(',')[1], 'base64');
  fs.writeFileSync(`${OUT}/${TAG}${c.name}.png`, buf);
  console.log(c.name.padEnd(16), 'bytes=' + String(buf.length).padEnd(8), info);
}
ws.close();
process.exit(0);
