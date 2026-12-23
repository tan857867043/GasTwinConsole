import fs from 'fs';
const PORT = +(process.env.CDP_PORT || 9370), SRV = process.env.SRV_PORT || 8936;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?cb=' + Date.now();
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } };
const s = (m, q = {}, ms = 60000) => new Promise((res, rej) => {
  const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms);
  p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q }));
});
const ev = async e => {
  const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  if (m.result?.exceptionDetails) return { ERR: m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text };
  return m.result?.result?.value;
};
await s('Page.enable'); await s('Runtime.enable');
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 6000));

console.log('HOOK ' + JSON.stringify(await ev(`({fbx: typeof __pfFbx, restore: typeof (window.__pfFbx||{}).restore, apply: typeof (window.__pfFbx||{}).apply})`)));

const r = await ev(`(async function(){
  var id = __pfFbx.addTest();
  var md = __pfFbx.models().find(function(m){ return m.id === id; });
  var it = __pfFbx.list(md)[0];
  __pfFbx.upgrade(md, it);            // Phong -> Standard 后才能调 PBR 参数
  it = __pfFbx.list(md)[0];
  md.matTune = {};
  md.matTune[it.key] = { r: 0.2, mt: 0.9, c: '#22ff88' };
  __pfFbx.apply(md);
  var applied = { r: +it.m.roughness.toFixed(2), c: '#' + it.m.color.getHexString() };
  var snap = __pfFbx.snapshot(md);

  md.matTune = null;
  __pfFbx.apply(md);
  it.m.roughness = 0.72; it.m.color.set(0x9aa6b0);
  var cleared = { r: +it.m.roughness.toFixed(2), c: '#' + it.m.color.getHexString() };

  await __pfFbx.restore([snap]);
  var back = { r: +it.m.roughness.toFixed(2), c: '#' + it.m.color.getHexString() };

  return { applied: applied, cleared: cleared, restored: back, snapHasMats: !!snap.mats };
})()`);
console.log('UNDO ' + JSON.stringify(r));
ws.close(); process.exit(0);
