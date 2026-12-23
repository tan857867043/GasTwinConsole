// 蜗轮球阀多视角出图：match（对齐参考图视角，近正交）/ top / side / axial / front34
// 用法: node tools/render_plug_views.mjs [前缀] [dn]
import fs from 'fs';
import { connect, nav, evalJS, URL } from './cdp.mjs';
const pre = process.argv[2] || 'E:/PY/管道建模工具/.screenshots/pv';
const dn = Number(process.argv[3] || 0.30);
await connect();
await nav(URL, 4500);
// 世界坐标：管轴 X，阀杆/蜗轮箱朝 +Y，侧向 Z
const views = [
  { name: 'match', persp: true, dir: [-0.555, 0.50, 0.665], dist: 8.1, fov: 10, look: [0, 0.10, 0], up: [0, 1, 0], W: 1000, H: 1000 },
  { name: 'top',   ortho: true, pos: [0, 4, 0], look: [0, 0, 0], up: [0, 0, -1], size: 0.75, W: 1000, H: 640 },
  { name: 'side',  ortho: true, pos: [0, 0, 4], look: [0, 0.05, 0], up: [0, 1, 0], size: 0.62, W: 1000, H: 700 },
  { name: 'axial', ortho: true, pos: [4, 0, 0], look: [0, 0.05, 0], up: [0, 1, 0], size: 0.62, W: 800, H: 760 },
  // front：从手轮所在一侧（-Z）正对箱体侧视，对齐模型库“正视截图”（手轮在左、大圆头在右）
  { name: 'front', ortho: true, pos: [0, 0.75, -4], look: [0, 0.16, 0], up: [0, 1, 0], size: 0.72, W: 1200, H: 910 },
  // wheel：从手轮所在一侧（-Z）斜上方看，对齐模型库 3/4 截图（箱体圆头在左、颈在右上、手轮在近侧）
  { name: 'wheel', persp: true, dir: [0.62, 0.60, -0.75], dist: 7.2, fov: 10, look: [0, 0.10, 0], up: [0, 1, 0], W: 1000, H: 934 },
];
for (const v of views) {
  const expr = `(()=>{
    const T=PF.T, W=${v.W}, H=${v.H};
    const rc=new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
    rc.setPixelRatio(1); rc.setSize(W,H,false);
    if(rc.outputColorSpace!==undefined) rc.outputColorSpace=T.SRGBColorSpace;
    const sc=new T.Scene(); sc.background=new T.Color(0xf4f4f4);
    sc.add(new T.HemisphereLight(0xffffff,0x8899aa,1.35));
    const d1=new T.DirectionalLight(0xffffff,2.0); d1.position.set(3,7,8); sc.add(d1);
    const d2=new T.DirectionalLight(0xc8d8ee,0.75); d2.position.set(-5,2,-4); sc.add(d2);
    const vm=PF.valveMesh({kind:'plug', color:'yellow'}, ${dn}, new T.Vector3(0,0,0), new T.Vector3(1,0,0));
    PF.applyWorldUV(vm);
    sc.add(vm);
    const pipeMat=new T.MeshStandardMaterial({color:0xe8b32a, roughness:0.55, metalness:0.10});
    const pipe=new T.Mesh(new T.CylinderGeometry(${dn}/2,${dn}/2,4.0,48), pipeMat);
    pipe.rotation.z=Math.PI/2; sc.add(pipe);
    const V=${JSON.stringify(v)};
    let cam;
    if (V.persp) {
      cam = new T.PerspectiveCamera(V.fov, W/H, 0.01, 200);
      const d=new T.Vector3(...V.dir).normalize().multiplyScalar(V.dist);
      cam.position.set(V.look[0]+d.x, V.look[1]+d.y, V.look[2]+d.z);
      cam.up.set(...V.up);
      cam.lookAt(V.look[0],V.look[1],V.look[2]);
    } else {
      cam = new T.OrthographicCamera(-V.size*W/H, V.size*W/H, V.size, -V.size, 0.01, 50);
      cam.position.set(...V.pos);
      cam.up.set(...V.up);
      cam.lookAt(V.look[0],V.look[1],V.look[2]);
    }
    rc.render(sc,cam);
    const url=rc.domElement.toDataURL('image/png');
    const gl=rc.getContext(); const ext=gl&&gl.getExtension('WEBGL_lose_context'); if(ext) ext.loseContext(); rc.dispose();
    return url;
  })()`;
  const url = await evalJS(expr);
  if (typeof url === 'string' && url.startsWith('data:image')) {
    const out = pre + '_' + v.name + '.png';
    fs.writeFileSync(out, Buffer.from(url.split(',')[1], 'base64'));
    console.log(out);
  } else console.log('FAIL', v.name, String(url).slice(0, 300));
}
process.exit(0);
