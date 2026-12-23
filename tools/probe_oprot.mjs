import fs from 'fs';
import { connect, nav, evalJS, URL } from './cdp.mjs';
await connect();
await nav(URL, 4500);
for (const deg of [-90, 0, 90]) {
  const expr = `(()=>{
    const T=PF.T, W=500, H=500;
    const rc=new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
    rc.setPixelRatio(1); rc.setSize(W,H,false);
    if(rc.outputColorSpace!==undefined) rc.outputColorSpace=T.SRGBColorSpace;
    const sc=new T.Scene(); sc.background=new T.Color(0xffffff);
    sc.add(new T.HemisphereLight(0xffffff,0x8899aa,1.6));
    const d1=new T.DirectionalLight(0xffffff,2.0); d1.position.set(4,7,7); sc.add(d1);
    const d2=new T.DirectionalLight(0xc8d8ee,0.6); d2.position.set(-4,1,-3); sc.add(d2);
    const vm=PF.valveMesh({kind:'slurry', color:'red', opRot:${deg}}, 0.30, new T.Vector3(0,0,0), new T.Vector3(0,1,0));
    sc.add(vm);
    const box=new T.Box3().setFromObject(vm); const c=box.getCenter(new T.Vector3());
    const cam=new T.PerspectiveCamera(24, W/H, 0.01, 200);
    const rad=4.8, theta=0.9, phi=1.05;
    cam.position.set(c.x+rad*Math.sin(phi)*Math.sin(theta), c.y+rad*Math.cos(phi), c.z+rad*Math.sin(phi)*Math.cos(theta));
    cam.lookAt(c.x, c.y, c.z);
    rc.render(sc,cam);
    const url=rc.domElement.toDataURL('image/png');
    const gl=rc.getContext(); const ext=gl&&gl.getExtension('WEBGL_lose_context'); if(ext) ext.loseContext(); rc.dispose();
    return url;
  })()`;
  const url = await evalJS(expr);
  if (typeof url === 'string' && url.startsWith('data:image')) {
    fs.writeFileSync(`E:/PY/管道建模工具/.screenshots/oprot_${deg}.png`, Buffer.from(url.split(',')[1],'base64'));
    console.log(deg, 'ok');
  }
}
process.exit(0);
