import fs from 'fs';
import { connect, nav, evalJS, URL } from './cdp.mjs';
const out = process.argv[2] || 'E:/PY/管道建模工具/.screenshots/plug_view.png';
const kind = process.argv[3] || 'plug';
const cx = process.argv[4] || '-1.55', cy = process.argv[5] || '0.42', cz = process.argv[6] || '1.35';
await connect();
await nav(URL, 4500);
const expr = `(()=>{
  const T=PF.T, W=1000, H=780;
  const rc=new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
  rc.setPixelRatio(1); rc.setSize(W,H,false);
  if(rc.outputColorSpace!==undefined) rc.outputColorSpace=T.SRGBColorSpace;
  const sc=new T.Scene(); sc.background=new T.Color(0xffffff);
  sc.add(new T.HemisphereLight(0xffffff,0x9aa6b6,1.5));
  const d1=new T.DirectionalLight(0xffffff,2.2); d1.position.set(3,6,6); sc.add(d1);
  const d2=new T.DirectionalLight(0xc8d8ee,0.7); d2.position.set(-5,2,-2); sc.add(d2);
  const vm=PF.valveMesh({kind:'${kind}', color:'${kind}'==='plug'?'yellow':''}, 0.30, new T.Vector3(0,0,0), new T.Vector3(1,0,0));
  PF.applyWorldUV(vm);   // 贴图按真实尺寸铺（与页面内 rebuild 一致）
  sc.add(vm);
  const pipeMat=new T.MeshStandardMaterial({color:0xefab1c, roughness:0.55, metalness:0.12});
  const pipe=new T.Mesh(new T.CylinderGeometry(0.15,0.15,7.0,40), pipeMat);
  pipe.rotation.z=Math.PI/2; pipe.castShadow=pipe.receiveShadow=true; sc.add(pipe);
  const cam=new T.PerspectiveCamera(27, W/H, 0.01, 200);
  cam.position.set(${cx},${cy},${cz});
  cam.lookAt(-0.02,0.10,0);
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
