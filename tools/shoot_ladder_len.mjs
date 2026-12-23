// 梯子长宽高独立控制：截图 + 尺寸量测
import { connect, nav, evalJS, shot, URL } from './cdp.mjs';

await connect();
await nav(URL, 3300);

const cases = [
  ['platform', 2.8, 2.2, 7, 'len_plat_28'],
  ['platform', 4.2, 2.2, 7, 'len_plat_42'],
  ['rung', 1.6, 2.6, 8, 'len_rung_16'],
  ['rung', 2.6, 2.6, 8, 'len_rung_26'],
  ['switchback', 3.2, 3.0, 10, 'len_sw_32'],
  ['switchback', 4.4, 3.0, 10, 'len_sw_44']
];

for (const [form, len, h, steps, name] of cases) {
  const expr = `(function () {
    const d = { id: 't', kind: 'ladder', x: 0, z: 0, form: '${form}', h: ${h}, steps: ${steps},
      w: 0.95, len: ${len}, tone: 'yellow', rot: 0, rail: true, guard: true };
    PF.ST.pipes = []; PF.ST.valves = []; PF.ST.flanges = []; PF.ST.models = [];
    PF.ST.devices = [d]; PF.ST.sel = null; PF.rebuild();
    PF.cam.target.set(0.45, 1.1, 1.5); PF.cam.theta = -0.78; PF.cam.phi = 1.03; PF.cam.radius = 7.4;
    PF.applyCam();
    const g = PF.world.children.find(o => o.userData && o.userData.sel);
    if (!g) return 'no group';
    const s = new THREE.Box3().setFromObject(g).getSize(new THREE.Vector3());
    return JSON.stringify({ box: [+s.x.toFixed(2), +s.y.toFixed(2), +s.z.toFixed(2)], len: d.len });
  })()`;
  const r = await evalJS(expr);
  console.log(name, typeof r === 'string' ? r : JSON.stringify(r));
  const sz = await shot('.screenshots/' + name + '.png', 1300, 880, 1);
  console.log('  bytes', sz);
}
process.exit(0);
