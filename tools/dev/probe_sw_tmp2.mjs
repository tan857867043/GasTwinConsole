// 按 (梯跑, z 分桶) 统计踏面上表面高度，核对折返梯是否单调上升
import { connect, nav, evalJS, URL } from './cdp.mjs';
await connect();
await nav(URL, 3300);
const expr = `(function () {
  const d = { id: 't', kind: 'ladder', x: 0, z: 0, form: 'switchback', h: 3.0, steps: 10,
    w: 0.95, len: 4.4, tone: 'yellow', rot: 0, rail: true, guard: true };
  PF.ST.pipes = []; PF.ST.valves = []; PF.ST.flanges = []; PF.ST.models = [];
  PF.ST.devices = [d]; PF.ST.sel = null; PF.rebuild();
  const g = PF.world.children.find(o => o.userData && o.userData.sel);
  const buckets = {};
  const v = new THREE.Vector3();
  g.traverse(o => {
    if (!o.isMesh) return;
    const mn = o.material && o.material.name;
    if (mn !== 'ladderPlate' && mn !== 'ladderWood') return;   // 只看踏面
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      const lane = v.x < 0.55 ? 'A' : 'B';
      const zb = Math.round(v.z * 4) / 4;          // 0.25m 分桶
      const key = lane + '|' + zb.toFixed(2);
      const b = buckets[key] || (buckets[key] = { lane: lane, z: zb, y: -1 });
      if (v.y > b.y) b.y = v.y;
    }
  });
  const list = Object.values(buckets).filter(b => b.y > 0.05)
    .sort((a, b) => a.lane === b.lane ? a.z - b.z : (a.lane < b.lane ? -1 : 1))
    .map(b => b.lane + ' z' + b.z.toFixed(2) + ' y' + b.y.toFixed(2));
  return JSON.stringify(list);
})()`;
const r = await evalJS(expr);
console.log(typeof r === 'string' ? r : JSON.stringify(r));
process.exit(0);
