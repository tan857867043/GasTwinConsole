// 读取当前渲染：把端盖盖面平面上的世界点投影到屏幕，给出 (cx, cy, pxPerR)
// 用法: CDP_PORT=9365 node tools/proj_face.mjs
import { connect, evalJS } from './cdp.mjs';

await connect();
const js = `(()=>{
  const cam = PF.camera, V = PF.T.Vector3;
  // 锁环式端盖: vesselH dn=0.72 → r=0.36, 右端面 xEnd=1.20, kFace=0.212
  const r = 0.36, xEnd = 1.20, kFace = 0.212, cy = 0.36, z = 0;
  const x = xEnd + r * kFace;
  const pr = p => { const v = new V(p[0], p[1], p[2]).project(cam);
    const c = PF.renderer.domElement;
    return [(v.x * 0.5 + 0.5) * c.clientWidth, (1 - (v.y * 0.5 + 0.5)) * c.clientHeight]; };
  const c0 = pr([x, cy, z]);
  const cR = pr([x, cy, z - r]);   // 屏幕右 1r
  const cU = pr([x, cy + r, z]);   // 屏幕上 1r
  return { cx: c0[0], cy: c0[1], pxPerR_z: Math.hypot(cR[0]-c0[0], cR[1]-c0[1]),
           pxPerR_y: Math.hypot(cU[0]-c0[0], cU[1]-c0[1]), w: PF.renderer.domElement.clientWidth, h: PF.renderer.domElement.clientHeight };
})()`;
console.log(JSON.stringify(await evalJS(js)));
process.exit(0);
