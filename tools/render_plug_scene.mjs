import fs from 'fs';
import { connect, nav, evalJS, URL } from './cdp.mjs';
const out = process.argv[2] || 'E:/PY/管道建模工具/.screenshots/plug_scene.png';
await connect();
await nav(URL, 4500);
const expr = `(()=>{
  const T=PF.T, W=700, H=700;
  const rc=new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
  rc.setPixelRatio(1); rc.setSize(W,H,false);
  if(rc.outputColorSpace!==undefined) rc.outputColorSpace=T.SRGBColorSpace;
  const sc=new T.Scene(); sc.background=new T.Color(0xffffff);
  sc.add(new T.HemisphereLight(0xffffff,0x8899aa,1.6));
  const d1=new T.DirectionalLight(0xffffff,2.0); d1.position.set(4,7,7); sc.add(d1);
  const d2=new T.DirectionalLight(0xc8d8ee,0.6); d2.position.set(-4,1,-3); sc.add(d2);
  // 立管姿态（工具默认：tan=+Y），与用户截图一致
  const vm=PF.valveMesh({kind:'plug', color:'yellow'}, 0.30, new T.Vector3(0,0,0), new T.Vector3(0,1,0));
  PF.applyWorldUV(vm);   // 贴图按真实尺寸铺（与页面内 rebuild 一致）
  sc.add(vm);
  const pipeMat=new T.MeshStandardMaterial({color:0x999999,roughness:0.6,metalness:0.1});
  const r=0.15,L=0.30*2.0,stub=0.6;
  [-1,1].forEach(k=>{
    const pp=new T.Mesh(new T.CylinderGeometry(r*0.995,r*0.995,stub,32),pipeMat);
    pp.position.y=k*(L/2+stub/2); sc.add(pp);
  });
  const box=new T.Box3().setFromObject(vm);
  const c=box.getCenter(new T.Vector3());
  const cam=new T.PerspectiveCamera(24, W/H, 0.01, 200);
  // 工具默认相机方位：偏 +X +Z 俯视
  const rad=5.0, theta=0.9, phi=1.15;
  cam.position.set(c.x+rad*Math.sin(phi)*Math.sin(theta), c.y+rad*Math.cos(phi), c.z+rad*Math.sin(phi)*Math.cos(theta));
  cam.lookAt(c.x, c.y, c.z);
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
} else console.log('FAIL', String(url).slice(0, 300));
process.exit(0);
