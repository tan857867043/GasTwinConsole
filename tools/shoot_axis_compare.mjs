// 对比：管道节点 gizmo / 设备 gizmo / 模型 gizmo 的实际观感
import { connect, nav, evalJS, shot, URL } from './cdp.mjs';

await connect();
await nav(URL, 3400);

const setup = `(function () {
  PF.ST.pipes = [{ id: 'p1', dn: 0.4, y: 1.2, pts: [[-2.4, 1.2, 0], [0.6, 1.2, 0], [0.6, 1.2, 2.2]] }];
  PF.ST.valves = []; PF.ST.flanges = []; PF.ST.models = [];
  PF.ST.devices = [{ id: 'v1', kind: 'vesselV', x: 4.2, z: 0.4, dn: 0.7, h: 2.4 }];
  PF.ST.sel = null;
  PF.rebuild();
  PF.cam.target.set(1.4, 1.1, 0.8); PF.cam.theta = -0.72; PF.cam.phi = 1.06; PF.cam.radius = 9.5;
  PF.applyCam();
  return 'ok';
})()`;
console.log(await evalJS(setup));

// 管道折点 gizmo
console.log(await evalJS(`(function(){ PF.setSel({ type: 'pipe', id: 'p1' }); return 'pipe-selected'; })()`));
await shot('.screenshots/axis_cmp_pipe.png', 1300, 880, 1);

// 设备 gizmo
console.log(await evalJS(`(function(){ PF.setSel({ type: 'device', id: 'v1' }); return 'dev-selected'; })()`));
await shot('.screenshots/axis_cmp_dev.png', 1300, 880, 1);

process.exit(0);
