// 数值探针：折返梯各平台的实际高度与平面位置
import { connect, nav, evalJS, URL } from './cdp.mjs';
await connect();
await nav(URL, 3300);
const expr = `(function () {
  const d = { id: 't', kind: 'ladder', x: 0, z: 0, form: 'switchback', h: 3.0, steps: 10,
    w: 0.95, len: 4.4, tone: 'yellow', rot: 0, rail: true, guard: true };
  PF.ST.pipes = []; PF.ST.valves = []; PF.ST.flanges = []; PF.ST.models = [];
  PF.ST.devices = [d]; PF.ST.sel = null; PF.rebuild();
  const g = PF.world.children.find(o => o.userData && o.userData.sel);
  const rows = [];
  g.traverse(o => {
    if (!o.isMesh) return;
    const pos = o.geometry.attributes.position;
    let ymin = 1e9, ymax = -1e9, zmin = 1e9, zmax = -1e9, xmin = 1e9, xmax = -1e9;
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      ymin = Math.min(ymin, v.y); ymax = Math.max(ymax, v.y);
      zmin = Math.min(zmin, v.z); zmax = Math.max(zmax, v.z);
      xmin = Math.min(xmin, v.x); xmax = Math.max(xmax, v.x);
    }
    rows.push({ name: o.material && o.material.name, y: [+ymin.toFixed(2), +ymax.toFixed(2)],
      z: [+zmin.toFixed(2), +zmax.toFixed(2)], x: [+xmin.toFixed(2), +xmax.toFixed(2)] });
  });
  // 只看「平台面高度」附近 0.9~3.05 的薄片
  return JSON.stringify({ H: PF.ST.devices[0].h, parts: rows });
})()`;
console.log(String(await evalJS(expr)).slice(0, 4000));
process.exit(0);
