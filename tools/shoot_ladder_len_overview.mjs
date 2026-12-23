// 总览：同高不同长度 / 同长不同形式
import { connect, nav, evalJS, shot, URL } from './cdp.mjs';
await connect();
await nav(URL, 3400);
const expr = `(function () {
  PF.ST.pipes = []; PF.ST.valves = []; PF.ST.flanges = []; PF.ST.models = [];
  PF.ST.devices = [
    { id: 'a', kind: 'ladder', x: 0,  z: 0, form: 'platform',   h: 2.2, steps: 7,  w: 0.95, len: 2.4, tone: 'yellow', rot: 0, rail: true, guard: true },
    { id: 'b', kind: 'ladder', x: 3.6,z: 0, form: 'platform',   h: 2.2, steps: 7,  w: 0.95, len: 3.8, tone: 'yellow', rot: 0, rail: true, guard: true },
    { id: 'c', kind: 'ladder', x: 8.4,z: 0, form: 'rung',       h: 2.6, steps: 9,  w: 0.80, len: 1.5, tone: 'steel',  rot: 0, rail: true, guard: false },
    { id: 'd', kind: 'ladder', x: 11.4,z:0, form: 'rung',       h: 2.6, steps: 9,  w: 0.80, len: 2.9, tone: 'steel',  rot: 0, rail: true, guard: false },
    { id: 'e', kind: 'ladder', x: 15.2,z:0, form: 'switchback', h: 3.0, steps: 10, w: 0.80, len: 3.6, tone: 'wood',   rot: 0, rail: true, guard: true }
  ];
  PF.ST.sel = null; PF.rebuild();
  PF.cam.target.set(8.0, 1.2, 1.6); PF.cam.theta = -0.62; PF.cam.phi = 1.06; PF.cam.radius = 26;
  PF.applyCam();
  return 'ok';
})()`;
console.log(String(await evalJS(expr)));
await shot('.screenshots/ladder_len_overview.png', 1600, 900, 1);
process.exit(0);
