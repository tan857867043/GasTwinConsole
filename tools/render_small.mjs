import fs from 'fs';
import { connect, nav, evalJS, sleep, URL } from './cdp.mjs';

const jobs = [
  ['plug', 'yellow', 0.25, 'd_plug_DN250'],
  ['auto', 'yellow', 0.08, 'd_auto_DN80'],
  ['globe', 'red', 0.08, 'd_globe_DN80'],
];

await connect();
await nav(URL, 6000);
for (const [kind, color, dn, name] of jobs) {
  const expr = `(()=>{
    const T=PF.T, W=760, H=600;
    const rc=new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
    rc.setPixelRatio(1); rc.setSize(W,H,false);
    const sc=new T.Scene(); sc.background=new T.Color(0xf1f3f5);
    sc.add(new T.HemisphereLight(0xffffff,0x60707c,1.5));
    const d1=new T.DirectionalLight(0xffffff,2.4); d1.position.set(4,6,5); sc.add(d1);
    const d2=new T.DirectionalLight(0xc0d8f0,1.0); d2.position.set(-5,2,-4); sc.add(d2);
    const vm=PF.valveMesh({kind:'${kind}', color:'${color}'}, ${dn}, new T.Vector3(0,0,0), new T.Vector3(1,0,0));
    sc.add(vm);
    const box=new T.Box3().setFromObject(vm);
    const sp=box.getBoundingSphere(new T.Sphere());
    const cam=new T.PerspectiveCamera(28, W/H, 0.005, 200);
    cam.position.set(sp.center.x - sp.radius*1.5, sp.center.y + sp.radius*1.0, sp.center.z + sp.radius*1.9);
    cam.lookAt(sp.center);
    rc.render(sc,cam);
    const url=rc.domElement.toDataURL('image/png');
    const gl=rc.getContext(); const ext=gl&&gl.getExtension('WEBGL_lose_context'); if(ext) ext.loseContext(); rc.dispose();
    return url;
  })()`;
  const url = await evalJS(expr);
  if (typeof url === 'string' && url.startsWith('data:image')) {
    fs.writeFileSync(`E:/PY/管道建模工具/.screenshots/${name}.png`, Buffer.from(url.split(',')[1], 'base64'));
    console.log(name, 'ok');
  } else console.log(name, 'FAIL');
  await sleep(200);
}
process.exit(0);
