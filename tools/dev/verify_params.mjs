import fs from 'fs';
import { connect, nav, evalJS, URL } from './cdp.mjs';
const outDir = 'E:/PY/管道建模工具/.screenshots';
await connect();
await nav(URL, 4500);

// 6 种参数组合
const cases = [
  { n: 'default',   v: { kind:'slurry', color:'red' } },
  { n: 'bluewheel', v: { kind:'slurry', color:'red', wheelColor:'blue' } },
  { n: 'pitch45',   v: { kind:'slurry', color:'red', opPitch:45 } },
  { n: 'spokes8',   v: { kind:'slurry', color:'red', spokes:8 } },
  { n: 'flange',    v: { kind:'slurry', color:'red', flOD:1.4, boltN:16 } },
  { n: 'combo',     v: { kind:'slurry', color:'yellow', wheelColor:'dark', opRot:60, opPitch:-30, spokes:6, flOD:1.25, boltN:12 } }
];

for (const c of cases) {
  const vj = JSON.stringify(c.v);
  const expr = `(()=>{
    const T=PF.T, W=560, H=560;
    const rc=new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
    rc.setPixelRatio(1); rc.setSize(W,H,false);
    if(rc.outputColorSpace!==undefined) rc.outputColorSpace=T.SRGBColorSpace;
    const sc=new T.Scene(); sc.background=new T.Color(0xffffff);
    sc.add(new T.HemisphereLight(0xffffff,0x8899aa,1.55));
    const d1=new T.DirectionalLight(0xffffff,2.0); d1.position.set(4,7,7); sc.add(d1);
    const d2=new T.DirectionalLight(0xc8d8ee,0.7); d2.position.set(-4,1,-3); sc.add(d2);
    const vm=PF.valveMesh(${vj}, 0.30, new T.Vector3(0,0,0), new T.Vector3(0,1,0));
    sc.add(vm);
    const box=new T.Box3().setFromObject(vm);
    const c=box.getCenter(new T.Vector3());
    const cam=new T.PerspectiveCamera(20, W/H, 0.01, 200);
    const rad=4.2, theta=-0.78, phi=1.25;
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
    fs.writeFileSync(`${outDir}/param_${c.n}.png`, buf);
    console.log(c.n, buf.length);
  } else console.log('FAIL', c.n, String(url).slice(0, 200));
}
process.exit(0);
