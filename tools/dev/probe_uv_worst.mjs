// 定位最差网格：给出包围盒尺寸、是否合并件、UV 来源线索
import { connect, nav, evalJS, URL } from './cdp.mjs';
await connect();
await nav(URL, 4500);
const expr = `(()=>{
  const T = PF.T, TILE = PF.UV_TILE || 1.25;
  const vm = PF.valveMesh({kind:'plug', color:'yellow'}, 0.30, new T.Vector3(0,0,0), new T.Vector3(1,0,0));
  PF.applyWorldUV(vm); vm.updateMatrixWorld(true);
  const out = [];
  const V = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
  vm.traverse(o => {
    if (!o.isMesh || !o.geometry || Array.isArray(o.material) || !o.material.map) return;
    const g = o.geometry, pos = g.attributes.position, uvA = g.attributes.uv;
    if (!uvA) return;
    const idx = g.index ? g.index.array : null;
    const tri = idx ? idx.length/3 : pos.count/3;
    const rs = [], as = [];
    for (let t = 0; t < tri; t++) {
      const ids = [idx?idx[t*3]:t*3, idx?idx[t*3+1]:t*3+1, idx?idx[t*3+2]:t*3+2];
      for (let k = 0; k < 3; k++) V[k].set(pos.array[ids[k]*3], pos.array[ids[k]*3+1], pos.array[ids[k]*3+2]).applyMatrix4(o.matrixWorld);
      const ar = V[0].clone().sub(V[1]).cross(V[1].clone().sub(V[2])).length()*0.5; if (ar < 1e-7) continue;
      const r = [];
      for (const [p,q] of [[0,1],[1,2],[2,0]]) {
        const dw = V[p].distanceTo(V[q]);
        const du = Math.hypot(uvA.array[ids[p]*2]-uvA.array[ids[q]*2], uvA.array[ids[p]*2+1]-uvA.array[ids[q]*2+1])*TILE;
        if (dw>1e-6 && du>1e-6) r.push(dw/du);
      }
      if (!r.length) continue;
      rs.push(Math.max(...r)); if (r.length>=2) as.push(Math.max(...r)/Math.min(...r));
    }
    if (!rs.length) return;
    const med=a=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)];
    const b = new T.Box3().setFromObject(o); const sz = b.getSize(new T.Vector3());
    out.push({ tri, dens:+med(rs).toFixed(3), ani:+med(as).toFixed(3),
      keep: !!(g.userData && g.userData.__keepUV), hasCache: !!(g.userData && g.userData.__uvGeo),
      uvRange: (()=>{ let u0=1e9,u1=-1e9,v0=1e9,v1=-1e9; for(let i=0;i<uvA.count;i++){const x=uvA.getX(i),y=uvA.getY(i); u0=Math.min(u0,x);u1=Math.max(u1,x);v0=Math.min(v0,y);v1=Math.max(v1,y);} return [u0,u1,v0,v1].map(x=>+x.toFixed(2)).join(' '); })(),
      size: [sz.x,sz.y,sz.z].map(x=>+x.toFixed(3)).join('x'),
      inst: o.geometry.attributes.position.count });
  });
  out.sort((a,b)=> (b.ani + Math.abs(Math.log(b.dens))) - (a.ani + Math.abs(Math.log(a.dens))));
  return out.slice(0, 8);
})()`;
const r = await evalJS(expr);
if (Array.isArray(r)) r.forEach(x => console.log('tri=' + String(x.tri).padStart(5), 'dens=' + x.dens, 'ani=' + x.ani, 'keep=' + x.keep, 'cache=' + x.hasCache, 'v=' + x.inst, 'size=' + x.size, 'uv=' + x.uvRange));
else console.log(JSON.stringify(r).slice(0, 600));
process.exit(0);
