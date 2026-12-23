// 验收：设备三轴手柄（与管道/模型同一套 gizmo）
// 选中出三轴+三平面、X/Z/Y 单轴拖动、中心方块地面拖动、撤销、存档往返、管道手柄无回归
const port = 9344;
const url = process.argv[2] || 'http://127.0.0.1:8907/%E7%AE%A1%E9%81%93%E7%A8%8B%E5%BA%8F%E5%8C%96%E5%BB%BA%E6%A8%A1%E5%B7%A5%E5%85%B7.html';

async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map(); const errs = [];
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') errs.push(msg.params.exceptionDetails.text + ' ' + (msg.params.exceptionDetails.exception?.description || ''));
    if (msg.id && pending.has(msg.id)) { const { res } = pending.get(msg.id); pending.delete(msg.id); res(msg.result); }
  };
  const send = (method, params = {}) => new Promise(res => { const n = ++id; pending.set(n, { res }); ws.send(JSON.stringify({ id: n, method, params })); });
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __err: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '') };
    return r.result.value;
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const drag = async (x0, y0, x1, y1, opt = {}) => {
    const { button = 'left', buttons = 1, modifiers = 0 } = opt;
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button, buttons, clickCount: 1, modifiers });
    for (let i = 1; i <= 12; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + (x1 - x0) * i / 12, y: y0 + (y1 - y0) * i / 12, button, buttons, modifiers });
      await sleep(16);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button, buttons: 0, clickCount: 1, modifiers });
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: url + (url.includes('?') ? '&' : '?') + 'nc=' + Date.now() }); await sleep(3200);

  const out = {};

  // 清空场景，放一台立式设备，选中，设一个稳定视角
  await evaluate(`(()=>{
    PF.ST.pipes=[]; PF.ST.valves=[]; PF.ST.flanges=[]; PF.ST.devices=[]; PF.ST.models=[]; PF.ST.sel=null;
    PF.ST.devices.push({id:'dev1', kind:'vesselV', x:0, z:0, y:0, dn:0.8, h:2.8, len:2.8});
    PF.setSel({type:'device', id:'dev1'});
    PF.cam.target.set(0,1.0,0); PF.cam.phi=1.05; PF.cam.theta=0.7; PF.cam.radius=14; PF.applyCam();
    return true;
  })()`);
  await sleep(300);

  // 1. 手柄构成：中心方块 + 三轴箭头 + 三块双轴平面方块（与管道/模型一致）
  out.handles = await evaluate(`(()=>{
    const g=PF.handlesG;
    let center=0, axes=[], planes=[];
    const visit = o => {
      if (o.userData.devHandle) { center++; return; }
      const gz=o.userData.gizmo; if(!gz) return;
      if(gz.plane) planes.push(gz.plane);
      else if(gz.axis) axes.push(gz.axis);
    };
    g.traverse(visit);
    return { center, axes: axes.sort().join(''), planes: planes.sort().join(','), children:g.children.length };
  })()`);
  out.handles.pass = out.handles.center >= 1 && out.handles.axes === 'xyz' && out.handles.planes === 'xy,yz,zx';

  // 手柄几何：拿 X 轴组的世界起点与「组缩放后的箭头长度」
  const gizInfo = await evaluate(`(()=>{
    let ax=null, ay=null, az=null;
    PF.handlesG.traverse(o=>{
      const gz=o.userData.gizmo; if(!gz||gz.plane||gz.center) return;
      if(gz.axis==='x') ax=o; else if(gz.axis==='y') ay=o; else if(gz.axis==='z') az=o;
    });
    const shaftLen = g => { const s=g.children[0]; return s.position.length()*2; };
    return {
      x: { org:[ax.position.x,ax.position.y,ax.position.z], k: ax.scale.x, len: shaftLen(ax) },
      y: { org:[ay.position.x,ay.position.y,ay.position.z], k: ay.scale.x, len: shaftLen(ay) },
      z: { org:[az.position.x,az.position.y,az.position.z], k: az.scale.x, len: shaftLen(az) }
    };
  })()`);
  out.giz = gizInfo;
  // 同一原点、三轴长度同数量级（尺寸改由屏幕像素控制，这里只验几何合理）
  out.giz.sameOrg = ['x','y','z'].every(a => Math.abs(gizInfo[a].org[0]-gizInfo.x.org[0])<1e-6 && Math.abs(gizInfo[a].org[1]-gizInfo.x.org[1])<1e-6);
  out.giz.pass = out.giz.sameOrg && gizInfo.x.len >= 1.0 && gizInfo.z.len >= 1.0;

  // 屏幕像素尺寸：半径 6 / 14 / 40 下箭头长度都必须落在 62~108px（不再随相机拉近而膨胀）
  out.pxSize = await evaluate(`(()=>{
    const ax=[...PF.handlesG.children].find(o=>o.userData.gizmo&&o.userData.gizmo.axis==='x');
    const toPx=v=>{PF.camera.updateMatrixWorld();const p=v.clone().project(PF.camera);const r=PF.renderer.domElement.getBoundingClientRect();return {x:(p.x*.5+.5)*r.width,y:(-p.y*.5+.5)*r.height};};
    const list=[];
    [6,14,40].forEach(R=>{
      PF.cam.radius=R; PF.applyCam();
      const org=ax.position.clone();
      const worldLen=ax.children[0].position.length()*2*ax.scale.x;
      const a=toPx(org), b=toPx(org.clone().add(new PF.T.Vector3(1,0,0).multiplyScalar(worldLen)));
      list.push({R, px:+Math.hypot(b.x-a.x,b.y-a.y).toFixed(1), k:+ax.scale.x.toFixed(3)});
    });
    PF.cam.radius=14; PF.applyCam();
    return { list };
  })()`);
  out.pxSize.pass = out.pxSize.list.every(v => v.px >= 62 && v.px <= 108);

  const proj = (x,y,z) => evaluate(`(()=>{
    PF.camera.updateMatrixWorld();
    const v=new PF.T.Vector3(${x},${y},${z}).project(PF.camera);
    const r=PF.renderer.domElement.getBoundingClientRect();
    return {x:r.left+(v.x+1)*0.5*r.width, y:r.top+(-v.y+1)*0.5*r.height};
  })()`);
  const devInfo = () => evaluate(`(()=>{const d=PF.ST.devices[0];
    const grp=PF.world.children.find(c=>c.userData.sel&&c.userData.sel.id==='dev1');
    const b=grp?new PF.T.Box3().setFromObject(grp):null;
    const mn=b&&!b.isEmpty()?+b.min.y.toFixed(3):null;
    return {x:+d.x.toFixed(3),y:+(+d.y||0).toFixed(3),z:+d.z.toFixed(3),grpY:grp?+grp.position.y.toFixed(3):null,minY:mn};
  })()`);

  const org = gizInfo.x.org, k = gizInfo.x.k, L = gizInfo.x.len;

  // 2. 拖 X 箭头（从轴中段拖到更远处）：只改 x
  const beforeX = await devInfo();
  await drag((await proj(org[0] + 0.45*L*k, org[1], org[2])).x, (await proj(org[0] + 0.45*L*k, org[1], org[2])).y,
             (await proj(org[0] + 1.15*L*k, org[1], org[2])).x, (await proj(org[0] + 1.15*L*k, org[1], org[2])).y);
  await sleep(250);
  const afterX = await devInfo();
  out.axisX = { before: beforeX, after: afterX };
  out.axisX.pass = Math.abs(afterX.x - beforeX.x) > 0.5 && Math.abs(afterX.z - beforeX.z) < 0.05 && Math.abs(afterX.y - beforeX.y) < 0.02;

  // 3. 撤销
  await evaluate(`PF.doUndo()`); await sleep(200);
  const afterUndo = await devInfo();
  out.undo = { after: afterUndo, target: beforeX };
  out.undo.pass = Math.abs(afterUndo.x - beforeX.x) < 0.03 && Math.abs(afterUndo.z - beforeX.z) < 0.03;

  // 4. 拖 Y 箭头：整机抬高，落点（包围盒 min.y）跟着走
  await evaluate(`PF.setSel({type:'device',id:'dev1'})`); await sleep(150);
  const beforeY = await devInfo();
  const pY0 = await proj(org[0], org[1] + 0.35*L*k, org[2]);
  const pY1 = await proj(org[0], org[1] + 0.95*L*k, org[2]);
  await drag(pY0.x, pY0.y, pY1.x, pY1.y);
  await sleep(300);
  const afterY = await devInfo();
  out.axisY = { before: beforeY, after: afterY };
  out.axisY.pass = afterY.y - beforeY.y > 0.25
    && Math.abs(afterY.x - beforeY.x) < 0.03 && Math.abs(afterY.z - beforeY.z) < 0.03
    && afterY.minY != null && beforeY.minY != null && (afterY.minY - beforeY.minY) > 0.2;

  // 5. 存档往返：d.y 不能丢，几何仍在抬高后的位置
  out.persist = await evaluate(`(()=>{
    const before=+PF.ST.devices[0].y;
    const json=PF.serialize();
    PF.applyState(JSON.parse(json));
    const d=PF.ST.devices[0];
    const grp=PF.world.children.find(c=>c.userData.sel&&c.userData.sel.id===d.id);
    const b=grp?new PF.T.Box3().setFromObject(grp):null;
    return { before, after:+d.y, grpY:grp?+grp.position.y.toFixed(3):null, minY:b&&!b.isEmpty()?+b.min.y.toFixed(3):null };
  })()`);
  out.persist.pass = Math.abs(out.persist.after - out.persist.before) < 0.01 && out.persist.after > 0.2;

  // 6. 中心方块：地面自由拖动（分两次，分别验 X 向与 Z 向；y 保持不变）
  await evaluate(`PF.setSel({type:'device',id:'dev1'})`); await sleep(200);
  const cA = await devInfo();
  const ca0 = await proj(cA.x, cA.y + 0.3, cA.z);
  const ca1 = await proj(cA.x + 4, cA.y + 0.3, cA.z);
  await drag(ca0.x, ca0.y, ca1.x, ca1.y);
  await sleep(250);
  const cB = await devInfo();
  const cb0 = await proj(cB.x, cB.y + 0.3, cB.z);
  const cb1 = await proj(cB.x, cB.y + 0.3, cB.z + 4);
  await drag(cb0.x, cb0.y, cb1.x, cb1.y);
  await sleep(250);
  const cC = await devInfo();
  out.center = { a: cA, b: cB, c: cC };
  out.center.pass = Math.abs(cB.x - cA.x) > 0.3 && Math.abs(cC.z - cB.z) > 0.3
    && Math.abs(cC.y - cA.y) < 0.03;

  // 7. 管道手柄无回归
  await evaluate(`(()=>{
    PF.ST.pipes.push({id:'p1', pts:[[-5,0.2,-5],[5,0.2,5]], dn:0.3, y:0.2, bend:1.5, fl:0, sup:0, color:'yellow', capS:'flat', capE:'flat'});
    PF.setSel({type:'pipe',id:'p1'});
    return true;
  })()`);
  await sleep(250);
  out.pipeRegression = await evaluate(`(()=>{
    let pipeAxis=0, devAxis=0;
    PF.handlesG.traverse(o=>{ const gz=o.userData.gizmo; if(!gz) return; if(gz.dev) devAxis++; else if(gz.axis) pipeAxis++; });
    return { pipeAxis, devAxis };
  })()`);
  out.pipeRegression.pass = out.pipeRegression.pipeAxis > 0 && out.pipeRegression.devAxis === 0;

  // 8. Shift + 拖 X 箭头：复制一个同参数设备并移动副本，原件不动；撤销可移除副本
  await evaluate(`(()=>{
    PF.ST.pipes=[]; PF.ST.valves=[]; PF.ST.flanges=[]; PF.ST.models=[];
    PF.ST.devices=[{id:'dev1', kind:'vesselV', x:0, z:0, y:0, dn:0.8, h:2.8, len:2.8}];
    PF.ST.sel=null; PF.rebuild();
    PF.setSel({type:'device', id:'dev1'});
    PF.cam.target.set(0,1.0,0); PF.cam.phi=1.05; PF.cam.theta=0.7; PF.cam.radius=14; PF.applyCam();
    return true;
  })()`);
  await sleep(300);
  const dupGiz = await evaluate(`(()=>{
    let ax=null; PF.handlesG.traverse(o=>{const gz=o.userData.gizmo; if(gz&&gz.axis==='x'&&!gz.plane) ax=o;});
    const shaftLen = g => g.children[0].position.length()*2;
    return { org:[ax.position.x,ax.position.y,ax.position.z], k: ax.scale.x, len: shaftLen(ax) };
  })()`);
  const d0 = await evaluate(`(()=>{const d=PF.ST.devices[0]; return {x:+d.x.toFixed(3),z:+d.z.toFixed(3),y:+(+d.y||0).toFixed(3)};})()`);
  const sp0 = await proj(dupGiz.org[0] + 0.45*dupGiz.len*dupGiz.k, dupGiz.org[1], dupGiz.org[2]);
  const sp1 = await proj(dupGiz.org[0] + 1.15*dupGiz.len*dupGiz.k, dupGiz.org[1], dupGiz.org[2]);
  await drag(sp0.x, sp0.y, sp1.x, sp1.y, { modifiers: 8 });
  await sleep(350);
  const dRes = await evaluate(`(()=>{
    const orig=PF.ST.devices.find(d=>d.id==='dev1');
    const copy=PF.ST.devices.find(d=>d.id!=='dev1');
    return { n:PF.ST.devices.length, sel:PF.ST.sel&&PF.ST.sel.id,
      orig: orig&&{x:+orig.x.toFixed(3),z:+orig.z.toFixed(3),h:orig.h,dn:orig.dn},
      copy: copy&&{id:copy.id,x:+copy.x.toFixed(3),z:+copy.z.toFixed(3),h:copy.h,dn:copy.dn,kind:copy.kind} };
  })()`);
  out.shiftDup = { before: d0, after: dRes };
  out.shiftDup.pass = dRes.n === 2 && dRes.orig && Math.abs(dRes.orig.x - d0.x) < 0.02 && Math.abs(dRes.orig.z - d0.z) < 0.02
    && dRes.copy && dRes.copy.id !== 'dev1' && dRes.copy.kind === 'vesselV' && dRes.copy.h === 2.8 && dRes.copy.dn === 0.8
    && Math.abs(dRes.copy.x - dRes.orig.x) > 0.5 && Math.abs(dRes.copy.z - dRes.orig.z) < 0.05
    && dRes.sel === dRes.copy.id;
  await evaluate(`PF.doUndo()`); await sleep(250);
  const dUndo = await evaluate(`(()=>{const orig=PF.ST.devices.find(d=>d.id==='dev1'); return {n:PF.ST.devices.length, origX:orig?+orig.x.toFixed(3):null};})()`);
  out.shiftDup.undo = dUndo;
  out.shiftDup.pass = out.shiftDup.pass && dUndo.n === 1 && Math.abs(dUndo.origX - d0.x) < 0.02;

  out.errs = errs;
  out.pass = out.handles.pass && out.giz.pass && out.pxSize.pass && out.axisX.pass && out.undo.pass
    && out.axisY.pass && out.persist.pass && out.center.pass && out.pipeRegression.pass && out.shiftDup.pass && errs.length === 0;
  console.log(JSON.stringify(out, null, 2));
  ws.close();
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
