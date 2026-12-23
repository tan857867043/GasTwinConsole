// 手柄像素尺寸视觉验收：管道折点 / 设备 / 近远两种相机距离
import { connect, nav, evalJS, shot, URL } from './cdp.mjs';

await connect();
await nav(URL, 3400);

// 1. 管道选中：折点方块 + 三轴 + 三平面
await evalJS(`(function () {
  PF.ST.devices = []; PF.ST.models = []; PF.ST.valves = []; PF.ST.flanges = [];
  PF.ST.pipes = [{ id:'p1', dn:0.4, y:1.4, pts:[[-3.2,1.4,-1.6],[1.4,1.4,-1.6],[1.4,1.4,2.0]] }];
  PF.ST.sel = null; PF.rebuild();
  PF.setSel({ type:'pipe', id:'p1' });
  PF.cam.target.set(0,1.4,0); PF.cam.theta = -0.7; PF.cam.phi = 1.02; PF.cam.radius = 9;
  PF.applyCam();
  return 'ok';
})()`);
await shot('.screenshots/giz_pipe_near.png', 1300, 880, 1);

// 2. 同一根管拉远：手柄在屏幕上应保持同样大小
await evalJS(`(function () {
  PF.cam.radius = 34; PF.applyCam();
  return 'ok';
})()`);
await shot('.screenshots/giz_pipe_far.png', 1300, 880, 1);

// 3. 设备近景 / 远景
await evalJS(`(function () {
  PF.ST.pipes = []; PF.ST.devices = [{ id:'v1', kind:'vesselV', x:0, z:0, y:0, dn:0.7, h:2.4 }];
  PF.ST.sel = null; PF.rebuild();
  PF.setSel({ type:'device', id:'v1' });
  PF.cam.target.set(0,1.2,0); PF.cam.theta = -0.72; PF.cam.phi = 1.06; PF.cam.radius = 7;
  PF.applyCam();
  return 'ok';
})()`);
await shot('.screenshots/giz_dev_near.png', 1300, 880, 1);

await evalJS(`(function () {
  PF.cam.radius = 30; PF.applyCam();
  return 'ok';
})()`);
await shot('.screenshots/giz_dev_far.png', 1300, 880, 1);

process.exit(0);
