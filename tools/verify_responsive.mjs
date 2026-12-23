// 分辨率/DPI 适配矩阵检查：总览页在常见大屏/笔记本分辨率下无溢出、面板在视口内、标题装饰不越界
// 用法：node tools/verify_responsive.mjs [--shots]
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launchEdge, sleep, artifactsDir, writeJson } from './lib/harness.mjs';

const WANT_SHOTS = process.argv.includes('--shots');
const OUT = artifactsDir('responsive');
const URL = 'file:///' + path.join(ROOT, 'index.html').replace(/\\/g, '/');
const MATRIX = [
  { w: 1280, h: 720, dsf: 1 }, { w: 1366, h: 768, dsf: 1 }, { w: 1600, h: 900, dsf: 1 },
  { w: 1920, h: 1080, dsf: 1 }, { w: 1920, h: 1200, dsf: 1 }, { w: 2560, h: 1440, dsf: 1 },
  { w: 3440, h: 1440, dsf: 1 }, { w: 3840, h: 2160, dsf: 1 },
  { w: 1600, h: 900, dsf: 1.5 }, { w: 1280, h: 720, dsf: 2 }
];
const PROBE = `(function () {
  var q = function (s) { return document.querySelector(s); };
  var r = function (s) {
    var e = q(s); if (!e) return null;
    var b = e.getBoundingClientRect();
    return { l: +b.left.toFixed(1), t: +b.top.toFixed(1), r: +b.right.toFixed(1), b: +b.bottom.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1) };
  };
  var cv = q('#mapCanvas');
  return JSON.stringify({
    iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio,
    tb: r('#titlebar'), hd: r('.hd-official'), side: r('#side'), insp: r('#inspector'),
    gear: r('#menuBtn'), win: r('.win-ctrl'),
    canvas: cv ? { w: cv.width, h: cv.height } : null,
    docSW: document.documentElement.scrollWidth, docSH: document.documentElement.scrollHeight
  });
})()`;

const results = [];
let failed = 0;
for (const m of MATRIX) {
  const tag = `${m.w}x${m.h}@${m.dsf}`;
  let s = null;
  const problems = [];
  try {
    s = await launchEdge({ width: m.w, height: m.h, dsf: m.dsf, url: URL });
    const booted = await s.wait("!!(window.__dtApp && window.__dtApp.bootDone && window.__dtApp.bootDone() && !document.getElementById('bootScreen'))", 30000);
    if (!booted) problems.push('页面未完成启动');
    await sleep(600);
    let d = null;
    try {
      const raw = await s.ev(PROBE);
      d = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!d || d.__err) { problems.push('布局采样失败 ' + JSON.stringify(d)); d = null; }
    } catch (e) { problems.push('布局采样失败'); }
    if (d) {
      if (d.docSW > d.iw + 1 || d.docSH > d.ih + 1) problems.push(`文档溢出 ${d.docSW}x${d.docSH} > ${d.iw}x${d.ih}`);
      if (!d.tb || Math.abs(d.tb.t) > 1 || d.tb.w < d.iw - 1) problems.push('标题栏几何异常');
      if (d.hd && d.tb && (d.hd.t < -1 || d.hd.b > d.tb.h + 1)) problems.push(`标题装饰越界 bottom=${d.hd.b} head=${d.tb.h}`);
      for (const [name, box] of [['左侧面板', d.side], ['右侧面板', d.insp]]) {
        if (!box || box.w <= 0) continue;
        if (box.l < -1 || box.t < -1 || box.r > d.iw + 1 || box.b > d.ih + 1) problems.push(`${name}越出视口 ${JSON.stringify(box)}`);
      }
      if (d.side && d.insp && d.side.w > 0 && d.insp.w > 0 && d.side.r > d.insp.l + 1) problems.push(`左右面板重叠 side.r=${d.side.r} insp.l=${d.insp.l}`);
      if (d.gear && (d.gear.r > d.iw + 1 || d.gear.t < -1 || d.gear.b > (d.tb ? d.tb.h : 80) + 1)) problems.push('设置按钮越出标题栏');
      if (d.win && d.win.w > 0 && (d.win.r > d.iw + 1 || d.win.l < 0)) problems.push('窗口控制越出视口');
      if (d.canvas && d.canvas.w * d.canvas.h > 6.6e6) problems.push(`主画布像素超预算 ${d.canvas.w}x${d.canvas.h}`);
    }
    if (s.errors.length) problems.push('运行时错误：' + s.errors.slice(0, 2).join(' | '));
    if (WANT_SHOTS) {
      const buf = await s.shot('jpeg', 80);
      fs.writeFileSync(path.join(OUT, tag.replace(/[@.]/g, '_') + '.jpg'), buf);
    }
  } catch (e) {
    problems.push('检查异常：' + (e && e.message || e));
  } finally { if (s) { try { await s.close(); } catch (e) {} } }
  const ok = problems.length === 0;
  if (!ok) failed++;
  results.push({ tag, ok, problems });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${tag}${ok ? '' : ' — ' + problems.join('；')}`);
}
writeJson(path.join(OUT, 'result.json'), { at: new Date().toISOString(), ok: failed === 0, results });
console.log(`[verify:responsive] ${failed === 0 ? 'ALL PASS' : 'FAILED'} (${results.length - failed}/${results.length}) → ${path.relative(ROOT, path.join(OUT, 'result.json'))}`);
process.exit(failed === 0 ? 0 : 1);
