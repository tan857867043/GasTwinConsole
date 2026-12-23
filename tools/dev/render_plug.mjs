import fs from 'fs';
import { connect, nav, evalJS, sleep, URL } from './cdp.mjs';
const out = process.argv[2] || 'E:/PY/管道建模工具/.screenshots/plug_check.png';
const kind = process.argv[3] || 'plug';
await connect();
await nav(URL, 4500);
const expr = `(()=>{
  const T=PF.T, W=900, H=760;
  const rc=new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
  rc.setPixelRatio(1); rc.setSize(W,H,false);
  if(rc.outputColorSpace!==undefined) rc.outputColorSpace=T.SRGBColorSpace;
  const sc=new T.Scene(); sc.background=new T.Color(0xffffff);
  sc.add(new T.HemisphereLight(0xffffff,0x8899aa,1.6));
  const d1=new T.DirectionalLight(0xffffff,2.1); d1.position.set(4,7,7); sc.add(d1);
  const d2=new T.DirectionalLight(0xc8d8ee,0.75); d2.position.set(-4,1,-3); sc.add(d2);
  const vm=PF.valveMesh({kind:'${kind}', color:'${kind}'==='plug'?'yellow':''}, 0.30, new T.Vector3(0,0,0), new T.Vector3(1,0,0));
  PF.applyWorldUV(vm);   // 按真实尺寸重算 UV（与工具内 rebuild 一致）
  sc.add(vm);
  const box=new T.Box3().setFromObject(vm);
  const c=box.getCenter(new T.Vector3());
  // 按现场照加一段穿过阀门的管道，对比才有意义（阀体两端接的是管道法兰）
  const pipeMat=new T.MeshStandardMaterial({color:0xefab1c, roughness:0.55, metalness:0.12});
  const pipe=new T.Mesh(new T.CylinderGeometry(0.15,0.15,5.4,40), pipeMat);
  pipe.rotation.z=Math.PI/2; pipe.castShadow=pipe.receiveShadow=true; sc.add(pipe);
  const cam=new T.PerspectiveCamera(24, W/H, 0.01, 200);
  // 管轴沿 X，斜上方看：能看到筒身凸筋、两端法兰六角螺母、顶部蜗轮箱与侧装手轮
  const rad=1.95;
  cam.position.set(c.x-rad*0.42, c.y+rad*0.62, c.z+rad*0.95);
  cam.lookAt(c.x, c.y+0.02, c.z);
  rc.render(sc,cam);
  const url=rc.domElement.toDataURL('image/png');
  const gl=rc.getContext(); const ext=gl&&gl.getExtension('WEBGL_lose_context'); if(ext) ext.loseContext(); rc.dispose();
  return url;
})()`;
const url = await evalJS(expr);
if (typeof url === 'string' && url.startsWith('data:image')) {
  const buf = Buffer.from(url.split(',')[1], 'base64');
  fs.writeFileSync(out, buf);
  console.log(out, buf.length);
} else console.log('FAIL', String(url).slice(0, 500));
process.exit(0);
