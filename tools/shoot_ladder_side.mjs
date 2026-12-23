// 侧视核对折返梯是否单调上升、平台衔接是否对位
import { connect, nav, evalJS, shot, URL } from './cdp.mjs';
await connect();
await nav(URL, 3300);
const expr = `(function () {
  const d = { id: 't', kind: 'ladder', x: 0, z: 0, form: 'switchback', h: 3.0, steps: 10,
    w: 0.95, len: 4.4, tone: 'yellow', rot: 0, rail: true, guard: true };
  PF.ST.pipes = []; PF.ST.valves = []; PF.ST.flanges = []; PF.ST.models = [];
  PF.ST.devices = [d]; PF.ST.sel = null; PF.rebuild();
  PF.cam.target.set(1.0, 1.5, 2.1); PF.cam.theta = -1.5708; PF.cam.phi = 1.35; PF.cam.radius = 8.4;
  PF.applyCam();
  return 'ok';
})()`;
console.log(await evalJS(expr));
await shot('.screenshots/len_sw_side.png', 1300, 880, 1);
process.exit(0);
