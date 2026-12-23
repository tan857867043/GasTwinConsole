import fs from 'fs';
import { connect, nav, evalJS, URL, sleep } from './cdp.mjs';
const out = process.argv[2] || 'E:/PY/管道建模工具/泥浆阀_重建_1to1.glb';
await connect();
await nav(URL, 4500);
const expr = `(async()=>{
  const T = PF.T, world = PF.world;
  const oldCreate = URL.createObjectURL;
  let blob = null;
  URL.createObjectURL = function (b) { blob = b; return 'blob:captured'; };
  const saved = world.children.slice();
  saved.forEach(o => world.remove(o));
  try {
    const dn = 0.15, r = dn / 2;   // 参考图阀体铸字 DN150
    const vm = PF.valveMesh({ kind:'slurry', color:'red' }, dn, new T.Vector3(0,0,0), new T.Vector3(0,1,0));
    vm.rotation.y = -Math.PI / 2;
    world.add(vm);
    const pipeMat = new T.MeshStandardMaterial({ color:0xc41616, roughness:0.55, metalness:0.12 });
    const L = dn * 3.00, stub = 0.40;
    [-1,1].forEach(k => {
      const pipe = new T.Mesh(new T.CylinderGeometry(r*0.995, r*0.995, stub, 32), pipeMat);
      pipe.position.y = k * (L/2 + stub/2);
      pipe.castShadow = pipe.receiveShadow = true;
      pipe.name = k < 0 ? '泥浆阀_下接管' : '泥浆阀_上接管';
      world.add(pipe);
    });
    PF.exportGLB();
  } finally {
    URL.createObjectURL = oldCreate;
    world.children.slice().forEach(o => world.remove(o));
    saved.forEach(o => world.add(o));
  }
  if (!blob) return 'NO_GLB';
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i+8192));
  return btoa(s);
})()`;
const res = await evalJS(expr);
if (typeof res === 'string' && !res.startsWith('NO_GLB') && res.length > 100) {
  const buf = Buffer.from(res, 'base64');
  fs.writeFileSync(out, buf);
  console.log(out, buf.length, buf.subarray(0,4).toString('ascii'));
} else console.log('FAIL', String(res).slice(0, 500));
process.exit(0);
