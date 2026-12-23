import { connect, nav, evalJS, shot, URL } from './cdp.mjs';

await connect();
await nav(URL, 4200);

const result = await evalJS(`(() => {
  const log = [];
  const ok = (name, pass, extra) => log.push((pass ? 'PASS ' : 'FAIL ') + name + (extra == null ? '' : ' | ' + extra));
  try {
    ok('ladderMesh exported', typeof PF.ladderMesh === 'function');

    // 四种形式 + 三种配色，横向摆开便于一眼比对
    const defs = [
      { form: 'platform', tone: 'yellow', h: 1.8, steps: 5, w: 0.85, len: 2.9, rail: true, guard: true, x: -5.0 },
      { form: 'platform', tone: 'wood', h: 1.5, steps: 4, w: 0.9, len: 2.4, rail: false, guard: false, x: -2.4 },
      { form: 'rung', tone: 'steel', h: 2.6, steps: 8, w: 0.8, len: 1.7, rail: true, x: 0.2 },
      { form: 'switchback', tone: 'yellow', h: 3.0, steps: 10, w: 0.8, len: 3.2, rail: true, guard: true, x: 3.0 },
      { form: 'platform', tone: 'yellow', h: 2.4, steps: 12, w: 0.75, len: 3.6, rail: true, guard: true, x: 6.2, rot: -25 },
      { form: 'vertical', tone: 'yellow', h: 2.2, steps: 8, w: 0.7, len: 1.5, angle: 66, rail: true, guard: true, x: -7.4 }
    ];
    PF.ST.pipes = []; PF.ST.valves = []; PF.ST.flanges = []; PF.ST.models = [];
    PF.ST.devices = defs.map((o, i) => ({
      id: 'ladder_test_' + i, kind: 'ladder', x: o.x, z: 0,
      form: o.form, tone: o.tone, h: o.h, steps: o.steps, w: o.w, len: o.len,
      rot: o.rot || 0, rail: !!o.rail, guard: !!o.guard, angle: o.angle != null ? o.angle : 62
    }));
    PF.rebuild();

    const sizeOf = id => {
      const g = PF.world.children.find(c => c.userData.sel && c.userData.sel.id === id);
      if (!g) return null;
      const s = new PF.T.Box3().setFromObject(g).getSize(new PF.T.Vector3());
      return { x: +s.x.toFixed(3), y: +s.y.toFixed(3), z: +s.z.toFixed(3) };
    };
    const boxes = PF.ST.devices.map(d => {
      const s = sizeOf(d.id);
      return s ? { id: d.id, form: d.form, h: s.y, w: s.x, d: s.z } : null;
    });
    ok('all ladder groups built', boxes.every(Boolean), JSON.stringify(boxes));
    ok('height follows h+guard/rail', boxes.every((b, i) => b.h > defs[i].h), JSON.stringify(boxes.map(b => b.h)));
    // 直爬梯（陡梯+平台）：总高 = 高度 + 平台护栏 1m；宽 = 梯宽 + 平台外挑 0.5m；进深 ≈ len（梯脚到平台后缘）
    const vb = boxes[5];
    ok('vertical ladder built', !!vb && vb.form === 'vertical'
      && Math.abs(vb.h - 3.22) < 0.08 && Math.abs(vb.w - 1.25) < 0.08 && Math.abs(vb.d - 1.63) < 0.12,
      JSON.stringify(vb));

    // 直爬梯属性卡：形式下拉含直爬梯、提示显示踏板/踢面、切换形式写回
    PF.setSel({ type: 'device', id: 'ladder_test_5' });
    PF.showProps();
    const vForm = document.getElementById('dForm');
    const vHint = (document.getElementById('ladderHint') || {}).textContent || '';
    const vTip = (document.getElementById('ladderTip') || {}).textContent || '';
    ok('vertical props panel', !!vForm && vForm.value === 'vertical' && /直爬梯/.test(vForm.options[vForm.selectedIndex].text)
      && /倾角|踏面|踢面/.test(vHint) && /直爬梯/.test(vTip), JSON.stringify({ form: vForm && vForm.value, hint: vHint.trim(), tip: vTip.slice(0, 40) }));
    // 直爬梯预设按钮：点击后默认形式切到 vertical 并进入设备放置模式
    const vBtn = document.getElementById('ladderPresetVertical');
    if (vBtn) vBtn.click();
    ok('vertical preset button', !!vBtn && PF.ST.defaults.ladderForm === 'vertical' && PF.ST.deviceKind === 'ladder',
      JSON.stringify({ hasBtn: !!vBtn, form: PF.ST.defaults.ladderForm, kind: PF.ST.deviceKind }));

    // 直爬梯三个开关：隐藏楼梯 / 隐藏两侧护栏 / 隐藏尾端护栏（面板存在 + 勾选写回 + 几何减少）
    PF.setSel({ type: 'device', id: 'ladder_test_5' });
    PF.showProps();
    const vDev = PF.ST.devices.find(d => d.id === 'ladder_test_5');
    const vIds = ['dHideStair', 'dHideSide', 'dHideTail'];
    const vMissing = vIds.filter(id => !document.getElementById(id));
    const vcount = id => { const g = PF.world.children.find(c => c.userData.sel && c.userData.sel.id === id); let n = 0; if (g) g.traverse(o => { if (o.geometry && o.geometry.attributes && o.geometry.attributes.position) n += o.geometry.attributes.position.count; }); return n; };
    const vc0 = vcount('ladder_test_5');
    const vc1 = {};
    for (const id of vIds) {
      const e = document.getElementById(id);
      if (!e) { vc1[id] = -1; continue; }
      e.checked = true; e.dispatchEvent(new Event('change', { bubbles: true }));
      vc1[id] = vcount('ladder_test_5');
      e.checked = false; e.dispatchEvent(new Event('change', { bubbles: true }));
    }
    ok('vertical hide toggles', vMissing.length === 0 && vc1.dHideStair < vc0 && vc1.dHideSide < vc0 && vc1.dHideTail < vc0
      && vDev.hideStair === false && vDev.hideSide === false && vDev.hideTail === false,
      JSON.stringify({ missing: vMissing, base: vc0, ...vc1, flags: [vDev.hideStair, vDev.hideSide, vDev.hideTail] }));

    // 尾端梯步：勾选后在平台尾端再生成一组对向陡梯（进深变大、总顶点数增加）
    PF.setSel({ type: 'device', id: 'ladder_test_5' });
    PF.showProps();
    const tsEl = document.getElementById('dTailStair');
    const vd0 = sizeOf('ladder_test_5');
    if (tsEl) { tsEl.checked = true; tsEl.dispatchEvent(new Event('change', { bubbles: true })); }
    const vd1 = sizeOf('ladder_test_5');
    const vc2 = vcount('ladder_test_5');
    ok('vertical tail stair', !!tsEl && vDev.tailStair === true && vd1.z > vd0.z + 0.4 && vc2 > vc0,
      JSON.stringify({ has: !!tsEl, before: vd0, after: vd1, baseVerts: vc0, withTail: vc2 }));
    if (tsEl) { tsEl.checked = false; tsEl.dispatchEvent(new Event('change', { bubbles: true })); }

    // 属性面板：控件存在 + 改高度/步数/形式会写回并重建
    PF.setSel({ type: 'device', id: 'ladder_test_0' });
    PF.showProps();
    const ids = ['dForm', 'dH', 'dSteps', 'dWidth', 'dLadLen', 'ladderHint', 'dRot', 'dTone', 'dRail', 'dGuard', 'dDel'];
    const missing = ids.filter(id => !document.getElementById(id));
    ok('property controls present', missing.length === 0, 'missing=' + JSON.stringify(missing));

    const setChange = (id, value) => {
      const e = document.getElementById(id);
      if (!e) return;
      e.value = value;
      e.dispatchEvent(new Event('change', { bubbles: true }));
    };

    /* ---- 长 / 宽 / 高 三项独立 ---- */
    const lone = PF.ST.devices[0];
    lone.x = 0; lone.z = 0; lone.form = 'platform'; lone.steps = 6; lone.w = 0.9;
    lone.len = 2.6; lone.h = 1.8;
    PF.rebuild();
    const s0 = sizeOf(lone.id);
    setChange('dLadLen', '3.8');
    const s1 = sizeOf(lone.id);
    ok('length drives depth only', Math.abs((s1.z - s0.z) - 1.2) < 0.08
      && Math.abs(s1.x - s0.x) < 0.03 && Math.abs(s1.y - s0.y) < 0.03,
      JSON.stringify({ before: s0, after: s1, len: lone.len }));

    const lenKeep = lone.len;
    setChange('dH', '2.6');
    const s2 = sizeOf(lone.id);
    ok('height does not drag length', Math.abs(lone.len - lenKeep) < 1e-6 && Math.abs(s2.z - s1.z) < 0.08,
      JSON.stringify({ len: lone.len, before: s1, after: s2 }));

    setChange('dWidth', '1.2');
    const s3 = sizeOf(lone.id);
    ok('width independent', lone.w === 1.2 && Math.abs(s3.z - s2.z) < 0.03 && Math.abs((s3.x - s2.x) - 0.3) < 0.08,
      JSON.stringify({ w: lone.w, before: s2, after: s3 }));

    const hint = (document.getElementById('ladderHint') || {}).textContent || '';
    ok('derived hint shows tread/rise', /踏面|倾角/.test(hint), hint.trim());

    // 斜爬梯：倾角与水平投影联动，改倾角要写回长度
    PF.showProps();
    setChange('dForm', 'rung');
    PF.showProps();
    const r0 = PF.ST.devices[0];
    const run0 = r0.len;
    setChange('dAngle', '70');
    const r1 = PF.ST.devices[0];
    const expect = 2.6 / Math.tan(70 * Math.PI / 180) + 0.24;
    ok('rung angle rewrites length', Math.abs(r1.len - expect) < 0.06 && r1.len < run0,
      JSON.stringify({ angle: r1.angle, len: +r1.len.toFixed(2), expect: +expect.toFixed(2) }));

    setChange('dSteps', '9');
    setChange('dTone', 'wood');
    const d0 = PF.ST.devices[0];
    ok('props write back', d0.h === 2.6 && d0.steps === 9 && d0.tone === 'wood' && d0.form === 'rung',
      JSON.stringify({ h: d0.h, steps: d0.steps, tone: d0.tone, form: d0.form }));

    // 存档往返（含长度）
    const json = PF.serialize();
    const pick = list => list.map(d => ({ id: d.id, form: d.form, h: d.h, steps: d.steps, w: d.w, len: d.len, tone: d.tone }));
    const before = pick(JSON.parse(json).devices);
    PF.applyState(JSON.parse(json));
    const after = pick(PF.ST.devices);
    ok('serialize roundtrip', JSON.stringify(before) === JSON.stringify(after), JSON.stringify(after));

    // 旧存档没有 len：载入时按老规则固化，之后改高度不再牵动进深
    PF.applyState({ v: 3, pipes: [], valves: [], flanges: [], models: [],
      devices: [{ id: 'old1', kind: 'ladder', x: 0, z: 0, form: 'platform', h: 1.6, steps: 5, w: 0.85, tone: 'yellow', rail: true, guard: true }] });
    PF.rebuild();
    const oldLen = PF.ST.devices[0].len;
    const oldBox = sizeOf('old1');
    PF.ST.devices[0].h = 2.8;
    PF.rebuild();
    const oldBox2 = sizeOf('old1');
    ok('legacy ladder gets fixed length', oldLen > 1.0 && Math.abs(oldBox2.z - oldBox.z) < 0.08,
      JSON.stringify({ len: +oldLen.toFixed(2), before: oldBox, after: oldBox2 }));

    // BOM 统计
    PF.ST.devices = defs.map((o, i) => ({
      id: 'ladder_test_' + i, kind: 'ladder', x: o.x, z: 0,
      form: o.form, tone: o.tone, h: o.h, steps: o.steps, w: o.w, len: o.len,
      rot: o.rot || 0, rail: !!o.rail, guard: !!o.guard, angle: 62
    }));
    PF.rebuild();
    const bom = PF.buildBOM();
    ok('BOM lists ladders with size', bom.indexOf('梯') >= 0 && bom.indexOf('× L') >= 0 && bom.indexOf('直爬梯') >= 0, bom.slice(0, 300));

    // 取景
    PF.ST.sel = null;
    PF.rebuild();
    PF.cam.target.set(0.4, 1.2, 1.2);
    PF.cam.theta = -0.72; PF.cam.phi = 1.08; PF.cam.radius = 13.5;
    PF.applyCam();
    return 'RESULT | ' + log.join(' | ');
  } catch (e) {
    return 'ERROR ' + e.message + ' | ' + log.join(' | ');
  }
})()`);

console.log(String(result));
const size = await shot('.screenshots/ladder_forms_check.png', 1600, 900, 1);
console.log('screenshot bytes=' + size);
process.exit(0);
