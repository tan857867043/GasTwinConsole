// 只针对蜗轮球阀的逐构件 UV 体检：密度(dens) 应为 1，各向异性(aniso) 应接近 1
import { connect, nav, evalJS, URL } from './cdp.mjs';
await connect();
await nav(URL, 4500);

const expr = `(()=>{
  const T = PF.T, TILE = PF.UV_TILE || 1.25;
  const vm = PF.valveMesh({kind:'plug', color:'yellow'}, 0.30, new T.Vector3(0,0,0), new T.Vector3(1,0,0));
  vm.updateMatrixWorld(true);
  PF.applyWorldUV(vm);
  vm.updateMatrixWorld(true);
  const rows = [];
  const V = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
  vm.traverse(o => {
    if (!o.isMesh || !o.geometry || Array.isArray(o.material) || !o.material.map) return;
    const g = o.geometry, pos = g.attributes.position, uvA = g.attributes.uv;
    if (!uvA) { rows.push({n: tag(o), bad:'no-uv'}); return; }
    const idx = g.index ? g.index.array : null;
    const tri = idx ? idx.length/3 : pos.count/3;
    const rs = [], as = [];
    for (let t = 0; t < tri; t++) {
      const i0 = idx ? idx[t*3] : t*3, i1 = idx ? idx[t*3+1] : t*3+1, i2 = idx ? idx[t*3+2] : t*3+2;
      const ids = [i0,i1,i2];
      for (let k = 0; k < 3; k++) V[k].set(pos.array[ids[k]*3], pos.array[ids[k]*3+1], pos.array[ids[k]*3+2]).applyMatrix4(o.matrixWorld);
      const ar = V[0].clone().sub(V[1]).cross(V[1].clone().sub(V[2])).length() * 0.5;
      if (ar < 1e-7) continue;
      const E = [[0,1],[1,2],[2,0]];
      const r = [];
      for (const [p,q] of E) {
        const dw = V[p].distanceTo(V[q]);
        const du = Math.hypot(uvA.array[ids[p]*2]-uvA.array[ids[q]*2], uvA.array[ids[p]*2+1]-uvA.array[ids[q]*2+1]) * TILE;
        if (dw > 1e-6 && du > 1e-6) r.push(dw/du);
      }
      if (!r.length) continue;
      rs.push(Math.max(...r));
      if (r.length >= 2) as.push(Math.max(...r)/Math.min(...r));
    }
    if (!rs.length) return;
    const med = a => a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)];
    rows.push({
      n: tag(o), mat: o.material.name||'', tri: tri,
      dens: +med(rs).toFixed(3),
      dens95: +rs.slice().sort((x,y)=>x-y)[Math.min(rs.length-1,Math.floor(rs.length*0.95))].toFixed(3),
      aniso: +(med(as)||0).toFixed(3),
      aniso95: +(as.slice().sort((x,y)=>x-y)[Math.min(as.length-1,Math.floor(as.length*0.95))]||0).toFixed(3)
    });
  });
  function tag(o){ let s = o.geometry.type; let p = o.parent; while (p && p !== vm) { if (p.name) s += '|'+p.name; p = p.parent; } return s; }
  rows.sort((a,b) => (b.aniso + Math.abs(Math.log(b.dens))) - (a.aniso + Math.abs(Math.log(a.dens))));
  return { meshes: rows.length, rows };
})()`;

const r = await evalJS(expr);
if (r && r.rows) {
  console.log('meshes', r.meshes);
  r.rows.forEach(x => console.log(
    (x.n || '').padEnd(46), 'mat=' + (x.mat || '-').padEnd(7),
    'tri=' + String(x.tri).padStart(5),
    'dens=' + String(x.dens).padStart(6), 'd95=' + String(x.dens95).padStart(6),
    'ani=' + String(x.aniso).padStart(6), 'a95=' + String(x.aniso95).padStart(6)));
} else console.log(JSON.stringify(r).slice(0, 900));
process.exit(0);
