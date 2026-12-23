import fs from 'fs';
const PORT = 9370, SRV = 8936;
const url = `http://127.0.0.1:${SRV}/` + encodeURIComponent('管道程序化建模工具.html') + '?cb=' + Date.now();
const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const ws = new WebSocket((tabs.find(t => t.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const p = new Map(); const errs = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
const s = (m, q = {}, ms = 180000) => new Promise((res, rej) => { const n = ++id; const t = setTimeout(() => rej(new Error('timeout ' + m)), ms); p.set(n, x => { clearTimeout(t); res(x); }); ws.send(JSON.stringify({ id: n, method: m, params: q })); });
const ev = async e => { const m = await s('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); return m.result?.exceptionDetails ? { ERR: m.result.exceptionDetails.exception?.description } : m.result?.result?.value; };
await s('Page.enable'); await s('Runtime.enable');
await s('Page.navigate', { url });
await new Promise(r => setTimeout(r, 7000));

console.log(JSON.stringify(await ev(`(function(){
  var out={};
  out.toneMapping = PF.renderer.toneMapping;
  out.exposure = PF.renderer.toneMappingExposure;
  out.outputEncoding = PF.renderer.outputEncoding;
  out.antialias = PF.renderer.getContext().getContextAttributes().antialias;
  out.ACES = THREE.ACESFilmicToneMapping;
  out.NoTM = THREE.NoToneMapping;
  out.sRGB = THREE.sRGBEncoding;
  var sc = PF.modelsG.parent;
  out.sceneType = sc && sc.type;
  var bg = sc ? sc.background : null;
  out.bgType = bg ? (bg.isColor ? 'Color' : (bg.isTexture ? 'Texture' : bg.type)) : 'null';
  if (bg && bg.isColor) out.bgHex = bg.getHexString();
  out.bgChildren = [];
  if (sc) sc.traverse(function(o){
    if (o.isMesh && o.material && (o.material.toneMapped === false)) out.bgChildren.push(o.name||o.type);
  });
  out.toneMappedFalse = out.bgChildren.length;
  return out;
})()`, null, 2), null, 2));
console.log('ERRS ' + JSON.stringify(errs.slice(0, 3)));
ws.close(); process.exit(0);
