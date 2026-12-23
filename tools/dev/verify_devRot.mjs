// 设备朝向（d.rot）验证：面板字段 / 外层旋转组 / 接管位置 / 序列化往返 / 立式不受影响
import { connect, evalJS } from './cdp.mjs';

await connect();

let pass = 0, fail = 0;
function chk(name, ok, info) {
  if (ok) { pass++; console.log('PASS', name, info ? JSON.stringify(info) : ''); }
  else { fail++; console.log('FAIL', name, info ? JSON.stringify(info) : ''); }
}

const dev = (rot) => `{ kind:'vesselH', dn:0.72, len:2.4, x:0, z:0, endCap:'right', capType:'lockring', tag:'V-101', rot:${rot} }`;

// 1) 面板字段存在
let r = await evalJS(`(()=>{
  PF.applyState({ pipes: [], devices: [${dev(30)}] });
  PF.rebuild();
  PF.setSel({ type:'device', id: PF.ST.devices[0].id });
  PF.showProps();
  const el = document.getElementById('dRot');
  return { has: !!el, val: el ? +el.value : null };
})()`);
chk('面板有「朝向」字段且回显 30', r && r.has && r.val === 30, r);

// 2) 外层旋转组确实转到 30°
r = await evalJS(`(()=>{
  const want = 30 * Math.PI / 180;
  const rots = [];
  PF.world.traverse(o => { if (o.isGroup && Math.abs(o.rotation.y) > 1e-6) rots.push(+o.rotation.y.toFixed(4)); });
  return { found: rots.some(v => Math.abs(v - want) < 1e-3), want: +want.toFixed(4), rots };
})()`);
chk('rot=30 时存在 30° 旋转组', r && r.found, r);

// 3) 同一根管道：rot=0 时管端在筒体轴线上（不该生接管）；rot=90 时正好落在侧面（该生一道）
r = await evalJS(`(()=>{
  const cy = Math.max(0.95, 0.36 + 0.66);
  const pipes = [{ id:'P1', pts: [[0.50, 0], [2.2, 0]], dn: 0.20, y: cy, bend: 1.5, fl: 0, sup: 0, color:'yellow' }];
  const run = rot => {
    PF.applyState({ pipes, devices: [${dev(0)}].map(o => Object.assign({}, o, { rot })) });
    PF.rebuild();
    const nz = (PF.DEV_NOZ || []).filter(n => n.source === 'auto');
    return { n: nz.length, p: nz.map(n => [ +n.p.x.toFixed(3), +n.p.y.toFixed(3), +n.p.z.toFixed(3) ]) };
  };
  const a = run(0), b = run(90);
  return { rot0: a, rot90: b };
})()`);
chk('rot=0 管端在轴线内不生成接管', r && r.rot0.n === 0, r && r.rot0);
chk('rot=90 同一管端落到侧面并生成接管', r && r.rot90.n >= 1 && Math.abs(r.rot90.p[0][0] - 0.50) < 0.08 && Math.abs(r.rot90.p[0][2]) < 0.08, r && r.rot90);

// 4) 序列化往返
r = await evalJS(`(()=>{
  const s = JSON.parse(PF.serialize());
  const v = s.devices[0].rot;
  PF.applyState(s);
  PF.rebuild();
  const d = PF.ST.devices[0];
  return { ser: v, back: +d.rot };
})()`);
chk('序列化往返保留 rot=90', r && r.ser === 90 && r.back === 90, r);

// 5) 立式设备同样能转，且不影响几何
r = await evalJS(`(()=>{
  PF.applyState({ pipes: [], devices: [{ kind:'vesselV', dn:0.8, h:2.6, x:0, z:0, rot:0 }] });
  PF.rebuild();
  let v0 = 0; PF.world.traverse(o => { if (o.isMesh && o.geometry) v0 += o.geometry.attributes.position.count; });
  PF.applyState({ pipes: [], devices: [{ kind:'vesselV', dn:0.8, h:2.6, x:0, z:0, rot:60 }] });
  PF.rebuild();
  let v1 = 0, rot = false;
  PF.world.traverse(o => { if (o.isMesh && o.geometry) v1 += o.geometry.attributes.position.count;
                           if (o.isGroup && Math.abs(o.rotation.y - Math.PI/3) < 1e-6) rot = true; });
  return { v0, v1, rot };
})()`);
chk('立式 rot=60 生效且几何量不变', r && r.rot && r.v0 === r.v1 && r.v0 > 1000, r);

// 6) rot=0 时不加外层组（避免多余节点）
r = await evalJS(`(()=>{
  PF.applyState({ pipes: [], devices: [${dev(0)}] });
  PF.rebuild();
  let anyRot = false;
  PF.world.traverse(o => { if (o.isGroup && Math.abs(o.rotation.y) > 1e-6) anyRot = true; });
  return { anyRot };
})()`);
chk('rot=0 不加旋转组', r && r.anyRot === false, r);

console.log(`--- ${pass} pass / ${fail} fail ---`);
process.exit(fail ? 1 : 0);
