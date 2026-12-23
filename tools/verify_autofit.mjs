import fs from 'fs';
import { connect, nav, evalJS, URL } from './cdp.mjs';
await connect();
await nav(URL, 4500);
// 场景：不同 DN / 不同 kBody，统一相机视角，量测包围盒
const cases = [
  { n: 'dn50',  dn: 0.05, bodyK: 1 },
  { n: 'dn150', dn: 0.15, bodyK: 1 },
  { n: 'dn500', dn: 0.50, bodyK: 1 },
  { n: 'k050',  dn: 0.15, bodyK: 0.5 },
  { n: 'k200',  dn: 0.15, bodyK: 2.0 },
];
for (const c of cases) {
  const expr = `(()=>{
    const T=PF.T, W=500, H=500;
    const rc=new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
    rc.setPixelRatio(1); rc.setSize(W,H,false);
    if(rc.outputColorSpace!==undefined) rc.outputColorSpace=T.SRGBColorSpace;
    const sc=new T.Scene(); sc.background=new T.Color(0xffffff);
    sc.add(new T.HemisphereLight(0xffffff,0x8899aa,1.6));
    const d1=new T.DirectionalLight(0xffffff,2.0); d1.position.set(4,7,7); sc.add(d1);
    const vm=PF.valveMesh({kind:'slurry', color:'red', bodyK:${c.bodyK}}, ${c.dn}, new T.Vector3(0,0,0), new T.Vector3(0,1,0));
    sc.add(vm);
    const box=new T.Box3().setFromObject(vm);
    const sz=box.getSize(new T.Vector3()); const ct=box.getCenter(new T.Vector3());
    // 阀体横向宽度(含机构) / 管径 的比例；用固定视角距离按物体尺寸归一
    const cam=new T.PerspectiveCamera(24, W/H, 0.01, 200);
    const rad=${c.dn}*16+0.9, theta=0.9, phi=1.05;
    cam.position.set(ct.x+rad*Math.sin(phi)*Math.sin(theta), ct.y+rad*Math.cos(phi), ct.z+rad*Math.sin(phi)*Math.cos(theta));
    cam.lookAt(ct.x,ct.y,ct.z);
    rc.render(sc,cam);
    const url=rc.domElement.toDataURL('image/png');
    const gl=rc.getContext(); const ext=gl&&gl.getExtension('WEBGL_lose_context'); if(ext) ext.loseContext(); rc.dispose();
    return {url:url, w:sz.x, h:sz.y, d:sz.z};
  })()`;
  const r = await evalJS(expr);
  if (r && r.url) {
    fs.writeFileSync(`E:/PY/管道建模工具/.screenshots/fit_${c.n}.png`, Buffer.from(r.url.split(',')[1],'base64'));
    console.log(c.n, 'dn='+c.dn, 'bodyK='+c.bodyK, 'bbox(w,h,d)=', r.w.toFixed(3), r.h.toFixed(3), r.d.toFixed(3), ' w/dn=', (r.w/c.dn).toFixed(2));
  } else console.log('FAIL', c.n, JSON.stringify(r).slice(0,200));
}
process.exit(0);
