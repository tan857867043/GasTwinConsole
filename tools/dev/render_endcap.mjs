// 快开盲板端盖渲染：私有时序（9364 调试口 + 8917 HTTP），只截 3D 画布区域
import fs from 'fs';
import { connect, nav, evalJS, send, shotClip, sleep } from './cdp.mjs';

const out = process.argv[2] || 'E:/PY/管道建模工具/.screenshots/cap_view.png';
const type = process.argv[3] || 'clamp';
const endCap = process.argv[4] || 'both';
const theta = process.argv[5] || String(Math.PI / 2);
const phi = process.argv[6] || String(Math.PI / 2);
const radius = process.argv[7] || '3.1';
const tz = process.argv[8] || '0';
const tx = process.argv[9] || '0';
const ty = process.argv[10] || '0.62';

const URL2 = 'http://127.0.0.1:8917/' + encodeURIComponent('管道程序化建模工具.html');
await connect();
await nav(URL2, 5200);

const setup = `(()=>{
  PF.applyState({ pipes: [], valves: [], flanges: [], devices: [{
    kind:'vesselH', dn:0.72, len:2.4, x:0, y:0, z:0,
    endCap:'${endCap}', capType:'${type}', tag:'V-101'
  }] });
  PF.rebuild();
  const d = PF.world && PF.world.children;
  PF.cam.target.set(${tx}, ${ty}, ${tz});
  PF.cam.theta = ${theta}; PF.cam.phi = ${phi}; PF.cam.radius = ${radius};
  PF.applyCam();
  return { ok: true, n: (PF.world? PF.world.children.length : -1) };
})()`;
console.log('setup', JSON.stringify(await evalJS(setup)));
await sleep(900);

const rect = await evalJS(`(()=>{const c=PF.renderer.domElement.getBoundingClientRect();
  return {x:Math.round(c.x),y:Math.round(c.y),w:Math.round(c.width),h:Math.round(c.height)};})()`);
console.log('canvas', JSON.stringify(rect));
const size = await shotClip(out, rect.x, rect.y, rect.w, rect.h, 1);
console.log(out, size);
process.exit(0);
