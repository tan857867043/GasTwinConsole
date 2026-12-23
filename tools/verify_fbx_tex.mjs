// 验证：FBX 外置贴图匹配与重新指定是否生效
const port = 9344;
const url = process.argv[2];

async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find(t => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id); pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id; pending.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result.value;
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(3200);

  const out = await evaluate(`(async () => {
    const file = async (path, name, type) => new File([await fetch(path).then(r => r.arrayBuffer())], name, { type });
    const fbx = await file('/.test_assets/quad.fbx', 'quad.fbx', 'application/octet-stream');
    const oldTex = await file('/.test_assets/old/tex.png', 'tex.png', 'image/png');
    PF.addTexFiles([oldTex]);
    await PF.importModelFile(fbx);
    const md = PF.ST.models[PF.ST.models.length - 1];
    const getMap = () => {
      let found = null;
      md.group.traverse(o => {
        if (found || !o.isMesh || !o.material) return;
        const mat = Array.isArray(o.material) ? o.material[0] : o.material;
        if (mat && mat.map) found = mat.map;
      });
      return found;
    };
    const pixel = async () => {
      const t = getMap();
      if (!t) return null;
      for (let i = 0; i < 60 && (!t.image || !t.image.width); i++) await new Promise(r => setTimeout(r, 50));
      if (!t.image || !t.image.width) return null;
      const im = t.image;
      if (im.decode) { try { await im.decode(); } catch (e) {} }
      const c = document.createElement('canvas'); c.width = c.height = 1;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(im, 0, 0, 1, 1);
      return Array.from(g.getImageData(0, 0, 1, 1).data);
    };
    const before = await pixel();
    const mapProbe = [];
    md.group.traverse(o => { if (o.isMesh) mapProbe.push({ type: o.material && o.material.type, map: !!(o.material && o.material.map), isMesh: !!o.isMesh }); });
    const info = { meshes: md.meshes, texCount: md.texCount, misses: md.misses ? Array.from(md.misses) : [], mapProbe, before, srcBefore: getMap() && getMap().image && String(getMap().image.src).slice(0, 48) };

    const newTex = await file('/.test_assets/new/tex.png', 'tex.png', 'image/png');
    PF.addTexFiles([newTex]);
    await PF.reloadModelTex(md);
    info.after = await pixel();
    info.srcAfter = getMap() && getMap().image && String(getMap().image.src).slice(0, 48);
    info.texLib = PF.ST.texLib.map(x => x.name + '|' + x.file.size);
    return info;
  })()`);
  console.log(JSON.stringify(out, null, 2));
  ws.close();
}
main().catch(e => { console.error(e); process.exit(1); });
