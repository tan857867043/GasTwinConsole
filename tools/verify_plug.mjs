import fs from 'fs';
import { connect, nav, evalJS, URL } from './cdp.mjs';
await connect();
await nav(URL, 4500);
// 在页面里构造各阀门，检查法兰螺栓默认 12：通过对比 boltN=12 显式传入与不传的几何顶点数一致
const expr = `(()=>{
  const T=PF.T;
  const mk=(v)=>{
    const g=PF.valveMesh(v, 0.30, new T.Vector3(0,0,0), new T.Vector3(1,0,0));
    let verts=0; g.traverse(o=>{ if(o.isMesh && o.geometry && o.geometry.attributes && o.geometry.attributes.position) verts+=o.geometry.attributes.position.count; });
    return verts;
  };
  const kinds=['plug','auto','wheel','globe','ball','butterfly','check','slurry'];
  const res={};
  for(const k of kinds){
    const base=mk({kind:k});
    const b12=mk({kind:k, boltN:12});
    const b8=mk({kind:k, boltN:8});
    res[k]={default:base, n12:b12, n8:b8, defaultEquals12:(base===b12), defaultDiffers8:(base!==b8)};
  }
  return JSON.stringify(res);
})()`;
const r = await evalJS(expr);
console.log(r);
fs.writeFileSync('E:/PY/管道建模工具/.screenshots/bolt_verify.json', typeof r==='string'?r:JSON.stringify(r));
process.exit(0);
