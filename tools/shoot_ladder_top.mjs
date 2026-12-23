// 顶视 + 45° 核对折返梯平面关系
import { connect, nav, evalJS, shot, URL } from './cdp.mjs';
await connect();
await nav(URL, 3300);
const expr = (phi, theta, rad, name) => `(function () {
  const d = { id: 't', kind: 'ladder', x: 0, z: 0, form: 'switchback', h: 3.0, steps: 10,
    w: 0.95, len: 4.4, tone: 'yellow', rot: 0, rail: true, guard: true };
  PF.ST.pipes = []; PF.ST.valves = []; PF.ST.flanges = []; PF.ST.models = [];
  PF.ST.devices = [d]; PF.ST.sel = null; PF.rebuild();
  PF.cam.target.set(0.55, 1.2, 2.2); PF.cam.theta = ${theta}; PF.cam.phi = ${phi}; PF.cam.radius = ${rad};
  PF.applyCam();
  return '${name}';
})()`;
console.log(await evalJS(expr(0.08, 0, 9, 'len_sw_top')));
await shot('.screenshots/len_sw_top.png', 1100, 900, 1);
process.exit(0);
