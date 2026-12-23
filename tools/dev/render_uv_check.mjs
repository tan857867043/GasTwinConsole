// UV 检验渲染：把涂装/金属材质换成棋盘格，格子在世界里应为正方形（1.25m / 8 = 15.6cm）
import fs from 'fs';
import { connect, nav, evalJS, URL } from './cdp.mjs';
const out = process.argv[2] || 'E:/PY/管道建模工具/.screenshots/uv_check.png';
const mode = process.argv[3] || 'valve';
await connect();
await nav(URL, 4500);

const ZOOM = Number(process.env.UV_ZOOM || 1);
const SKIP_UV = process.env.SKIP_UV === '1';   // =1 时保留内置几何的原生 uv，用于出「修复前」对照
const expr = `(()=>{
  const T = PF.T, W = 980, H = 780, TILE = PF.UV_TILE || 1.25;
  const rc = new T.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true});
  rc.setPixelRatio(1); rc.setSize(W,H,false);
  if (rc.outputColorSpace !== undefined) rc.outputColorSpace = T.SRGBColorSpace;
  const sc = new T.Scene(); sc.background = new T.Color(0xf2f4f6);
  sc.add(new T.HemisphereLight(0xffffff, 0x8899aa, 1.5));
  const d1 = new T.DirectionalLight(0xffffff, 1.9); d1.position.set(5,8,7); sc.add(d1);
  const d2 = new T.DirectionalLight(0xbdd0e6, 0.6); d2.position.set(-5,2,-4); sc.add(d2);

  // 棋盘：8×8 格，一张贴图 = TILE 米 → 每格 TILE/8
  const N = 8, S = 512, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    g.fillStyle = (x + y) % 2 ? '#3a4a5c' : '#dfe6ee';
    g.fillRect(x * S / N, y * S / N, S / N, S / N);
  }
  // 细网格线，便于读出密度
  g.strokeStyle = 'rgba(255,90,60,.85)'; g.lineWidth = 2;
  for (let i = 0; i <= N; i++) {
    g.beginPath(); g.moveTo(i*S/N,0); g.lineTo(i*S/N,S); g.stroke();
    g.beginPath(); g.moveTo(0,i*S/N); g.lineTo(S,i*S/N); g.stroke();
  }
  const tex = new T.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = T.MirroredRepeatWrapping;
  tex.repeat.set(1,1);
  tex.anisotropy = 8;
  if (T.sRGBEncoding) tex.encoding = T.sRGBEncoding;
  tex.needsUpdate = true;
  const checker = new T.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.05 });
  // 关键：applyWorldUV 只处理 UV_TEX 白名单里的贴图，棋盘纹理必须登记进去，否则 UV 根本不会重算
  if (PF.UV_TEX) PF.UV_TEX.add(tex);

  let root;
  if ('${mode}' === 'valve') {
    root = PF.valveMesh({kind:'plug', color:'yellow'}, 0.30, new T.Vector3(0,0,0), new T.Vector3(1,0,0));
    const pipe = new T.Mesh(new T.CylinderGeometry(0.15,0.15,5.4,40), checker);
    pipe.rotation.z = Math.PI/2; sc.add(pipe);
  } else {
    // 整场景：清空重建成演示站场，只挑一部分构件看
    Object.keys(PF.ST).forEach(k => { if (Array.isArray(PF.ST[k])) PF.ST[k].length = 0; });
    PF.demoScene(); PF.rebuild(undefined, true);
    root = PF.world.clone(true);
  }
  root.traverse(o => { if (o.isMesh && !Array.isArray(o.material)) o.material = checker; });
  if (${!SKIP_UV}) PF.applyWorldUV(root);
  sc.add(root);

  const box = new T.Box3().setFromObject(root);
  const c = box.getCenter(new T.Vector3());
  const sz = box.getSize(new T.Vector3());
  const cam = new T.PerspectiveCamera(26, W/H, 0.01, 400);
  const rad = Math.max(sz.x, sz.y, sz.z) * ('${mode}' === 'valve' ? 1.15 : 0.62) * ${ZOOM};
  cam.position.set(c.x - rad*0.45, c.y + rad*0.55, c.z + rad*0.95);
  cam.lookAt(c.x, c.y, c.z);
  rc.render(sc, cam);
  const url = rc.domElement.toDataURL('image/png');
  const gl = rc.getContext(); const ext = gl && gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); rc.dispose();
  return url;
})()`;

const url = await evalJS(expr);
if (typeof url === 'string' && url.startsWith('data:image')) {
  const buf = Buffer.from(url.split(',')[1], 'base64');
  fs.writeFileSync(out, buf);
  console.log(out, buf.length);
} else console.log('FAIL', String(url).slice(0, 600));
process.exit(0);
