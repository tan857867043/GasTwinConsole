import fs from 'fs';
import { connect, nav, evalJS, URL } from './cdp.mjs';
const out = process.argv[2] || 'E:/PY/管道建模工具/.screenshots/plug20.png';
await connect();
await nav(URL, 4500);
const expr = `(()=>{
  const T=PF.T, W=980, H=800;
  const rc=new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
  rc.setPixelRatio(1); rc.setSize(W,H,false);
  if(rc.outputColorSpace!==undefined) rc.outputColorSpace=T.SRGBColorSpace;
  const sc=new T.Scene(); sc.background=new T.Color(0xffffff);
  sc.add(new T.HemisphereLight(0xffffff,0x8899aa,1.5));
  const d1=new T.DirectionalLight(0xffffff,2.1); d1.position.set(-3,7,8); sc.add(d1);
  const d2=new T.DirectionalLight(0xc8d8ee,0.7); d2.position.set(5,2,-4); sc.add(d2);
  // 现场那台每圈约 22 颗螺母，这里按 22 颗出图对比
  const vm=PF.valveMesh({kind:'plug', color:'yellow', boltN:22}, 0.30, new T.Vector3(0,0,0), new T.Vector3(1,0,0));
  PF.applyWorldUV(vm);
  sc.add(vm);
  const pipeMat=new T.MeshStandardMaterial({color:0xefab1c, roughness:0.55, metalness:0.12});
  const pipe=new T.Mesh(new T.CylinderGeometry(0.15,0.15,5.4,40), pipeMat);
  pipe.rotation.z=Math.PI/2; sc.add(pipe);
  const box=new T.Box3().setFromObject(vm); const c=box.getCenter(new T.Vector3());
  const cam=new T.PerspectiveCamera(24, W/H, 0.01, 200);
  cam.position.set(c.x-0.85, c.y+0.52, c.z+1.75);
  cam.lookAt(c.x, c.y+0.02, c.z);
  rc.render(sc,cam);
  const url=rc.domElement.toDataURL('image/png');
  const gl=rc.getContext(); const ext=gl&&gl.getExtension('WEBGL_lose_context'); if(ext) ext.loseContext(); rc.dispose();
  return url;
})()`;
const url = await evalJS(expr);
if (typeof url === 'string' && url.startsWith('data:image')) {
  const buf = Buffer.from(url.split(',')[1],'base64'); fs.writeFileSync(out, buf); console.log(out, buf.length);
} else console.log('FAIL', String(url).slice(0,400));
process.exit(0);
