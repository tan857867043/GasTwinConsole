// 设备坐标轴视觉验收：三轴 gizmo、抬高后整体跟随、梯子 gizmo、接管随标高
import { connect, nav, evalJS, shot, URL } from './cdp.mjs';

await connect();
await nav(URL, 3400);

// 1. 设备选中：与管道同一套三轴 + 三平面
await evalJS(`(function () {
  PF.ST.pipes = [{ id:'p1', dn:0.4, y:1.2, pts:[[-2.4,1.2,0],[0.6,1.2,0],[0.6,1.2,2.2]] }];
  PF.ST.valves = []; PF.ST.flanges = []; PF.ST.models = [];
  PF.ST.devices = [{ id:'v1', kind:'vesselV', x:4.2, z:0.4, y:0, dn:0.7, h:2.4 }];
  PF.ST.sel = null; PF.rebuild();
  PF.setSel({ type:'device', id:'v1' });
  PF.cam.target.set(1.6,1.1,0.9); PF.cam.theta=-0.72; PF.cam.phi=1.06; PF.cam.radius=9.5;
  PF.applyCam();
  return 'ok';
})()`);
await shot('.screenshots/axis2_dev.png', 1300, 880, 1);

// 2. 设备整机抬高到平台标高，接管跟着走
await evalJS(`(function () {
  PF.ST.pipes = [{ id:'p1', dn:0.3, y:4.5, pts:[[4.2,4.5,2.4],[4.2,4.5,0.4]] }];
  PF.ST.devices = [{ id:'v1', kind:'vesselV', x:4.2, z:0.4, y:1.6, dn:0.7, h:2.4 }];
  PF.ST.sel = null; PF.rebuild();
  PF.setSel({ type:'device', id:'v1' });
  PF.cam.target.set(4.2,2.2,0.9); PF.cam.theta=-0.7; PF.cam.phi=1.09; PF.cam.radius=9;
  PF.applyCam();
  return 'ok';
})()`);
await shot('.screenshots/axis2_dev_lift.png', 1300, 880, 1);

// 3. 梯子选中：同一套三轴（含 Y＝底脚标高）
await evalJS(`(function () {
  PF.ST.pipes = []; PF.ST.devices = [{ id:'t1', kind:'ladder', x:0, z:0, y:0, form:'platform',
    h:2.2, steps:7, w:0.95, len:2.6, tone:'yellow', rot:0, rail:true, guard:true }];
  PF.ST.sel = null; PF.rebuild();
  PF.setSel({ type:'device', id:'t1' });
  PF.cam.target.set(0.45,1.1,1.4); PF.cam.theta=-0.78; PF.cam.phi=1.03; PF.cam.radius=7.2;
  PF.applyCam();
  return 'ok';
})()`);
await shot('.screenshots/axis2_ladder.png', 1300, 880, 1);

process.exit(0);
