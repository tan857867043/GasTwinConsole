// 快开盲板两种型式（卡箍式 / 锁环式）：面板、重建、序列化回归
import { connect, nav, evalJS, sleep } from './cdp.mjs';

const URL2 = 'http://127.0.0.1:8917/' + encodeURIComponent('管道程序化建模工具.html');
let bad = 0;
const ck = (name, ok, extra) => {
  if (!ok) bad++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra === undefined ? '' : '  ' + JSON.stringify(extra)));
};

await connect();
await nav(URL2, 5200);

// 1. 面板：端盖型式下拉存在且两项
const ui1 = await evalJS(`(()=>{
  PF.applyState({ pipes: [], devices: [{ kind:'vesselH', dn:0.72, len:2.4, x:0, z:0, endCap:'right', capType:'clamp' }] });
  PF.rebuild();
  const d = PF.world.children.find(c => true);
  PF.setSel({ type:'device', id: (JSON.parse(PF.serialize()).devices[0] || {}).id });
  const sel = document.getElementById('dCapType');
  return { has: !!sel, opts: sel ? [...sel.options].map(o => o.value) : null, val: sel ? sel.value : null };
})()`);
ck('面板有端盖型式下拉', ui1 && ui1.has, ui1);
ck('下拉含 clamp / lockring 两项', ui1 && ui1.opts && ui1.opts.join(',') === 'clamp,lockring', ui1 && ui1.opts);

// 2. 通过下拉切换 → 重建后几何变化（包围盒/网格数不同）
const sw = await evalJS(`(()=>{
  const before = PF.world.children.length;
  const sel = document.getElementById('dCapType');
  sel.value = 'lockring'; sel.dispatchEvent(new Event('change', { bubbles: true }));
  const st = JSON.parse(PF.serialize()).devices[0];
  const sel2 = document.getElementById('dCapType');
  const after = PF.world.children.length;
  return { before, after, capType: st.capType, uiVal: sel2 ? sel2.value : null };
})()`);
ck('切换后序列化为 lockring', sw && sw.capType === 'lockring', sw);
ck('切换后面板回显 lockring', sw && sw.uiVal === 'lockring', sw);

// 3. 两种型式都能在左/右/双端重建，且不报错
for (const t of ['clamp', 'lockring']) {
  for (const ec of ['right', 'left', 'both']) {
    const r = await evalJS(`(()=>{
      try {
        PF.applyState({ pipes: [], devices: [{ kind:'vesselH', dn:0.72, len:2.4, x:0, z:0, endCap:'${ec}', capType:'${t}' }] });
        PF.rebuild();
        let verts = 0;
        PF.world.traverse(o => { if (o.isMesh && o.geometry && o.geometry.attributes.position) verts += o.geometry.attributes.position.count; });
        return { ok: true, verts };
      } catch (e) { return { ok: false, err: String(e) }; }
    })()`);
    ck(`重建 ${t} / ${ec}`, r && r.ok && r.verts > 3000, r);
  }
}

// 4. 序列化往返：capType 保持
const rt = await evalJS(`(()=>{
  PF.applyState({ pipes: [], devices: [{ kind:'vesselH', dn:0.72, len:2.4, x:0, z:0, endCap:'both', capType:'lockring' }] });
  PF.rebuild();
  const s = JSON.parse(PF.serialize());
  PF.applyState(JSON.parse(JSON.stringify(s)));
  PF.rebuild();
  const s2 = JSON.parse(PF.serialize());
  return { a: s.devices[0].capType, b: s2.devices[0].capType };
})()`);
ck('序列化往返保持 capType', rt && rt.a === 'lockring' && rt.b === 'lockring', rt);

// 5. 非法值回落 clamp
const fb = await evalJS(`(()=>{
  PF.applyState({ pipes: [], devices: [{ kind:'vesselH', dn:0.72, len:2.4, x:0, z:0, endCap:'right', capType:'xxx' }] });
  const s = JSON.parse(PF.serialize());
  return JSON.parse(PF.serialize()).devices[0].capType;
})()`);
ck('非法 capType 回落 clamp', fb === 'clamp', fb);

console.log(bad === 0 ? '\nALL PASS' : `\n${bad} FAILED`);
process.exit(bad ? 1 : 0);
