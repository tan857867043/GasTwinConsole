// 选中梯子时的属性卡：长度控件 + 踏面/踢面提示
import { connect, nav, evalJS, shot, URL } from './cdp.mjs';
await connect();
await nav(URL, 3400);
const expr = `(function () {
  PF.ST.pipes = []; PF.ST.valves = []; PF.ST.flanges = []; PF.ST.models = [];
  PF.ST.devices = [{ id: 't1', kind: 'ladder', x: 0, z: 0, form: 'platform', h: 2.2, steps: 7,
    w: 0.95, len: 2.6, tone: 'yellow', rot: 0, rail: true, guard: true }];
  PF.rebuild();
  PF.setSel({ type: 'device', id: 't1' });
  PF.cam.target.set(0.45, 1.1, 1.4); PF.cam.theta = -0.78; PF.cam.phi = 1.03; PF.cam.radius = 7.0;
  PF.applyCam();
  return JSON.stringify({ len: document.getElementById('dLadLen') && document.getElementById('dLadLen').value,
    hint: (document.getElementById('ladderHint') || {}).textContent,
    leftDefault: (document.getElementById('dLadderLen') || {}).value });
})()`;
console.log(String(await evalJS(expr)));
await shot('.screenshots/ladder_len_ui.png', 1440, 900, 1);
process.exit(0);
