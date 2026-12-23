// 复现「从站点返回总览后底图无影像」：多次 进站→返回，采样 __mapDbg / __dtPerf 并截图
// 用法：node tools/dev/probe_back_tiles.mjs [width] [height] [rounds]
import fs from 'fs';
import path from 'path';
import { ROOT, launchEdge, sleep, artifactsDir } from '../lib/harness.mjs';

const W = +(process.argv[2] || 1600), H = +(process.argv[3] || 900), ROUNDS = +(process.argv[4] || 3);
const OUT = artifactsDir('probe-back-tiles');
const pageUrl = rel => 'file:///' + path.join(ROOT, rel).replace(/\\/g, '/');
const DBG = "JSON.stringify({m: window.__mapDbg ? window.__mapDbg('pj') : null, p: window.__dtPerf ? window.__dtPerf() : null, v: window.__dtApp ? window.__dtApp.view() : null, ov: window.__dtApp ? window.__dtApp.overview() : null, loop: window.__dtApp ? window.__dtApp.loopRunning() : null})";

const s = await launchEdge({ width: W, height: H, dsf: 1, extraArgs: ['--allow-file-access-from-files'] });
const out = { W, H, rounds: [] };
try {
  await s.navigate(pageUrl('index.html'));
  const booted = await s.wait("!!(document.getElementById('bootScreen') === null && window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && window.__dtApp.viewerReady && window.__dtApp.viewerReady())", 45000);
  console.log('booted', booted);
  await sleep(2200);
  fs.writeFileSync(path.join(OUT, 'overview-before.jpg'), await s.shot('jpeg', 82));
  console.log('overview-before', await s.ev(DBG));

  for (let i = 1; i <= ROUNDS; i++) {
    const mode = i % 2 ? 'closeDetail' : 'esc';
    await s.ev("window.__dtApp.gotoStation('pj')");
    await s.wait("window.__dtApp.isDetailOpen() && window.__dtApp.currentStation() === 'pj'", 12000);
    await sleep(mode === 'closeDetail' ? 2600 : 900);
    if (mode === 'esc') {
      await s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    } else {
      await s.ev('window.__dtApp.closeDetail()');
    }
    const waits = [300, 600, 1200, 2500, 5000];
    let prev = 0;
    for (const w of waits) {
      await sleep(w - prev); prev = w;
      let dbg = null;
      try { dbg = JSON.parse(await s.ev(DBG)); } catch (e) { dbg = String(await s.ev(DBG)); }
      console.log(`r${i} ${mode} @${w}ms`, JSON.stringify(dbg));
      if (w === 2500 || w === 5000) fs.writeFileSync(path.join(OUT, `r${i}-${mode}-${w}.jpg`), await s.shot('jpeg', 82));
    }
    out.rounds.push({ i, mode, detail: await s.ev('window.__dtApp.isDetailOpen()') });
  }
  out.errors = s.errors.slice(0, 10);
} catch (e) {
  console.error('probe error', e);
} finally {
  try { await s.close(); } catch (e) {}
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(out, null, 2));
  console.log('out →', OUT);
}
process.exit(0);
