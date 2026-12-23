// 入地视觉检查：端点标高 0 / 0.1 / 0.3 三种，俯视 + 侧视
import { connect, nav, evalJS, shot, URL } from './cdp.mjs';

await connect();
await nav(URL, 3400);

const build = (H, pts) => `(function () {
  PF.ST.devices = []; PF.ST.models = []; PF.ST.valves = []; PF.ST.flanges = [];
  PF.ST.groundY = 0; PF.ST.groundAuto = true;
  PF.ST.pipes = [{ id:'p1', dn:0.4, y:${H}, pts:${pts} }];
  PF.ST.sel = { type:'pipe', id:'p1' };
  PF.rebuild();
  PF.cam.target.set(2,0.6,-0.6); PF.cam.theta = -0.85; PF.cam.phi = 1.02; PF.cam.radius = 9;
  PF.applyCam();
  return JSON.stringify(PF.ST.pipes[0]._dive);
})()`;

// 端点贴地：H=0，管端到 (4,0,0) 再折向 (4,0,-2)
await evalJS(build(0, '[[0,0,0],[4,0,0],[4,0,-2]]'));
await shot('.screenshots/dive_h0.png', 1300, 880, 1);

await evalJS(build(0.1, '[[0,0.1,0],[4,0.1,0],[4,0.1,-2]]'));
await shot('.screenshots/dive_h01.png', 1300, 880, 1);

await evalJS(build(0.35, '[[0,0.35,0],[4,0.35,0],[4,0.35,-2]]'));
await shot('.screenshots/dive_h035.png', 1300, 880, 1);

process.exit(0);
