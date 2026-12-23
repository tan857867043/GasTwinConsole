import { connect, nav, evalJS, URL } from './cdp.mjs';
await connect();
await nav(URL, 5000);
const ready = await evalJS(`(()=>{
  Object.keys(PF.ST).forEach(k => { if (Array.isArray(PF.ST[k])) PF.ST[k].length = 0; });
  PF.demoScene();
  PF.rebuild();
  return {kids:PF.world.children.length, pipes:PF.ST.pipes.length, valves:PF.ST.valves.length, dev:(PF.ST.devices||[]).length};
})()`);
console.log('scene', JSON.stringify(ready));
await new Promise(r=>setTimeout(r,1500));

const expr = `(()=>{
  const T = PF.T, world = PF.world;
  world.updateMatrixWorld(true);
  const TILE = PF.UV_TILE || 1.25;
  const rows = [];
  const A = new T.Vector3(), B = new T.Vector3(), C = new T.Vector3();
  world.traverse(o => {
    if (!o.isMesh || !o.geometry || Array.isArray(o.material) || !o.material.map) return;
    const g = o.geometry, pos = g.attributes.position, uvA = g.attributes.uv;
    if (!uvA) { rows.push({ n: name(o), bad: 'no-uv' }); return; }
    const e = o.matrixWorld.elements;
    const idx = g.index ? g.index.array : null;
    const tri = Math.floor(pos.count / 3);
    const rs = [], as = [];
    const step = Math.max(1, Math.floor(tri / 260));
    for (let t = 0; t < tri; t += step) {
      const i0 = idx ? idx[t * 3] : t * 3, i1 = idx ? idx[t * 3 + 1] : t * 3 + 1, i2 = idx ? idx[t * 3 + 2] : t * 3 + 2;
      const P = (i, v) => v.set(pos.array[i * 3], pos.array[i * 3 + 1], pos.array[i * 3 + 2]).applyMatrix4(o.matrixWorld);
      A.copy(P(i0, A)); B.copy(P(i1, B)); C.copy(P(i2, C));
      const W = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
      const V = [i0, i1, i2];
      for (let k = 0; k < 3; k++) W[k].set(pos.array[V[k] * 3], pos.array[V[k] * 3 + 1], pos.array[V[k] * 3 + 2]).applyMatrix4(o.matrixWorld);
      // 退化三角形（面积≈0）法线不准、也不可见，跳过
      const ar = W[0].clone().sub(W[1]).cross(W[1].clone().sub(W[2])).length() * 0.5;
      if (ar < 1e-7) continue;
      const E = [[0, 1], [1, 2], [2, 0]];
      const r = [], a2 = [];
      for (const [p, q] of E) {
        const dw = W[p].distanceTo(W[q]);
        const du = Math.hypot(uvA.array[V[p] * 2] - uvA.array[V[q] * 2], uvA.array[V[p] * 2 + 1] - uvA.array[V[q] * 2 + 1]) * TILE;
        if (du > 1e-6 && dw > 1e-6) { r.push(dw / du); a2.push(dw / du); }
      }
      if (!r.length) continue;
      rs.push(Math.max(...r));           // 相对理想密度偏大＝被拉伸
      if (r.length >= 2) as.push(Math.max(...r) / Math.min(...r));
    }
    if (!rs.length) return;
    const med = arr => arr.sort((x, y) => x - y)[Math.floor(arr.length / 2)];
    const p95 = arr => arr.sort((x, y) => x - y)[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))];
    rows.push({
      n: name(o),
      mat: o.material.name || '',
      tri: tri,
      dens: +med(rs).toFixed(3),        // 1.000 = 完美：世界边长 == uv 边长×TILE
      dens95: +p95(rs).toFixed(3),
      aniso: +(med(as) || 0).toFixed(3) // 1.000 = 各向同性（无单方向拉伸）
    });
  });
  function name(o) {
    let s = o.geometry.type;
    let p = o.parent;
    while (p && p !== world) { if (p.name) s += '|' + p.name; p = p.parent; }
    return s;
  }
  const qtl = (arr, q) => { const v = arr.slice().sort((x, y) => x - y); return +v[Math.min(v.length - 1, Math.floor(v.length * q))].toFixed(3); };
  const densAll = rows.filter(r => !r.bad).map(r => r.dens);
  const aniAll = rows.filter(r => !r.bad).map(r => r.aniso);
  const worst = rows.filter(r => !r.bad).sort((a, b) => Math.max(Math.abs(Math.log(b.dens)), b.aniso) - Math.max(Math.abs(Math.log(a.dens)), a.aniso)).slice(0, 14);
  const all = rows.filter(r => !r.bad);
  return {
    meshes: all.length,
    texturless: rows.filter(r => r.bad).length,
    dens: { p50: qtl(densAll, .5), p90: qtl(densAll, .9), p99: qtl(densAll, .99) },
    aniso: { p50: qtl(aniAll, .5), p90: qtl(aniAll, .9), p99: qtl(aniAll, .99) },
    worst
  };
})()`;

const r = await evalJS(expr);
console.log(JSON.stringify(r, null, 1));
process.exit(0);
