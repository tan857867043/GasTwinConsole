import fs from 'fs';
import { connect, nav, evalJS, sleep, URL } from './cdp.mjs';

const pairs = [
  ['plug', 'yellow', 'k1_plug'],
  ['auto', 'yellow', 'k2_auto'],
  ['globe', 'red', 'k3_globe'],
  ['wheel', 'red', 'k4_wheel'],
  ['ball', 'red', 'k5_ball'],
  ['check', 'steel', 'k6_check'],
];

await connect();
await nav(URL, 6000);
console.log('PF', await evalJS('typeof PF.valveMesh'));

for (const [kind, color, name] of pairs) {
  const expr = `(()=>{
    const T=PF.T, W=900, H=640;
    const rc=new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
    rc.setPixelRatio(1); rc.setSize(W,H,false);
    const sc=new T.Scene(); sc.background=new T.Color(0xf1f3f5);
    sc.add(new T.HemisphereLight(0xffffff,0x60707c,1.5));
    const d1=new T.DirectionalLight(0xffffff,2.4); d1.position.set(4,6,5); sc.add(d1);
    const d2=new T.DirectionalLight(0xc0d8f0,1.0); d2.position.set(-5,2,-4); sc.add(d2);
    const vm=PF.valveMesh({kind:'${kind}', color:'${color}'}, 0.86, new T.Vector3(0,0,0), new T.Vector3(1,0,0));
    sc.add(vm);
    const box=new T.Box3().setFromObject(vm);
    const sp=box.getBoundingSphere(new T.Sphere());
    const cam=new T.PerspectiveCamera(28, W/H, 0.01, 200);
    cam.position.set(sp.center.x - sp.radius*1.55, sp.center.y + sp.radius*1.05, sp.center.z + sp.radius*1.95);
    cam.lookAt(sp.center);
    rc.render(sc,cam);
    const url=rc.domElement.toDataURL('image/png');
    const gl=rc.getContext(); const ext=gl&&gl.getExtension('WEBGL_lose_context'); if(ext) ext.loseContext(); rc.dispose();
    return url;
  })()`;
  const url = await evalJS(expr);
  if (typeof url === 'string' && url.startsWith('data:image')) {
    const buf = Buffer.from(url.split(',')[1], 'base64');
    fs.writeFileSync(`E:/PY/管道建模工具/.screenshots/${name}.png`, buf);
    console.log(name, buf.length);
  } else {
    console.log(name, 'FAIL', String(url).slice(0, 200));
  }
  await sleep(300);
}
process.exit(0);
