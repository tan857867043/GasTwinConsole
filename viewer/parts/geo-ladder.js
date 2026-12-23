/* ============================================================
   geo-ladder.js — Pipe Forge viewer 纯几何工厂（geoLadder）

   来源：V-05 第一批从 viewer/pf-app.js 原样搬出的自包含纯函数（只改文件位置，函数体一字未动）。
   约定：
     - 只依赖入参、全局 THREE、纯常量（PI/D2R/V3）与同批搬出的纯函数；
     - 不得访问 pf-app.js 的 IIFE 内部状态（ST / MAT / LMAT / VIEWER / DET / seg / lodN / uid / 缓存等）；
     - 导出挂在 window.PF_PARTS.<key>，pf-app.js 在 IIFE 顶部按同名解构绑定，调用点保持原样；
     - 加载顺序见 管道程序化建模工具.html：本批全部在 pf-app.js 之前、sky.js 之后同步加载。

   本文件内容：梯子几何装配（parts 袋：踏步梯/斜爬梯/直爬梯/折返梯 + 三向尺寸派生）
   ============================================================ */
(function () {
  'use strict';
  const T = THREE;
  const PI = Math.PI, D2R = PI / 180;
  const V3 = (x, y, z) => new T.Vector3(x, y, z);
  window.PF_PARTS = window.PF_PARTS || {};
  /* 依赖前置 parts：geoBasic（trs） */
  const { trs } = window.PF_PARTS.geoBasic;

  /* ---- ladderParts … ladderWarn（原 pf-app.js:4507-4817） ---- */
  function ladderParts() { return { frame: [], tread: [], rail: [], trim: [], post: [], deck: [], nosing: [] }; }
  function ladderBox(parts, key, x, y, z, sx, sy, sz, ry) {
    const m = trs(x, y, z);
    if (ry) m.multiply(new T.Matrix4().makeRotationY(ry));
    parts[key].push({ geo: new T.BoxGeometry(sx, sy, sz), matrix: m });
  }
  function ladderBeam(parts, key, a, b, w, dep) {
    const dir = b.clone().sub(a), L = dir.length();
    if (L < 1e-4) return;
    const q = new T.Quaternion().setFromUnitVectors(V3(0, 1, 0), dir.clone().normalize());
    const m = new T.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, V3(1, 1, 1));
    parts[key].push({ geo: new T.BoxGeometry(w, L, dep), matrix: m });
  }
  function ladderRound(parts, key, a, b, r, radial) {
    const dir = b.clone().sub(a), L = dir.length();
    if (L < 1e-4) return;
    const q = new T.Quaternion().setFromUnitVectors(V3(0, 1, 0), dir.clone().normalize());
    const m = new T.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, V3(1, 1, 1));
    parts[key].push({ geo: new T.CylinderGeometry(r, r, L, radial || 8), matrix: m });
  }
  // 一段直跑：踏板 + 立板 + 两侧梯梁 + 支柱 + 可选斜扶手
  function ladderFlight(parts, o) {
    const count = Math.max(1, Math.round(o.count));
    const rise = o.rise, tread = o.tread, w = o.w, dir = o.dir || 1;
    const x0 = o.x0 || 0, z0 = o.z0 || 0, baseY = o.baseY || 0;
    const zAt = k => z0 + dir * k * tread;
    for (let i = 1; i <= count; i++) {
      const yTop = baseY + i * rise, zc = zAt(i - 0.5);
      ladderBox(parts, 'tread', x0, yTop - 0.018, zc, w, 0.036, tread * 0.92);
      ladderBox(parts, 'frame', x0, baseY + (i - 0.5) * rise, zAt(i - 1) + dir * 0.011,
        w, Math.max(0.02, rise - 0.012), 0.018);
      // 踏板前缘防滑条（近黑橡胶条，参考图里的黑边）
      ladderBox(parts, 'nosing', x0, yTop + 0.006, zAt(i - 1) + dir * tread * 0.15,
        w * 0.9, 0.013, 0.032);
    }
    [-1, 1].forEach(s => {
      const xx = x0 + s * (w / 2 + 0.012);
      ladderBeam(parts, 'frame', V3(xx, baseY + 0.06, zAt(0) - dir * 0.07),
        V3(xx, baseY + count * rise - 0.02, zAt(count) + dir * 0.07), 0.045, 0.075);
    });
    const postKs = [0, Math.floor(count / 2), count].filter((v, i, a) => a.indexOf(v) === i);
    postKs.forEach(k => {
      const yTop = baseY + k * rise;
      if (yTop < 0.2) return;
      [-1, 1].forEach(s => ladderBeam(parts, 'post',
        V3(x0 + s * w / 2, 0.02, zAt(k)), V3(x0 + s * w / 2, yTop - 0.02, zAt(k)), 0.045, 0.045));
    });
    if (o.rail) {
      [-1, 1].forEach(s => {
        const xx = x0 + s * (w / 2 + 0.055);
        const yA = Math.max(0.86, baseY + 0.9), zA = zAt(0) - dir * 0.12;
        const yB = baseY + count * rise + 0.92, zB = zAt(count) + dir * 0.08;
        ladderRound(parts, 'rail', V3(xx, yA, zA), V3(xx, yB, zB), 0.018, 8);
        // 中横杆（参考图扶手为上下双横杆）
        ladderRound(parts, 'rail', V3(xx, yA - 0.46, zA), V3(xx, yB - 0.46, zB), 0.016, 8);
        const every = Math.max(1, Math.round(count / 4));
        for (let k = 0; k <= count; k += every) {
          const yb = baseY + k * rise, zb = zAt(k);
          const t = (zb - zA) / (zB - zA);
          const railY = yA + (yB - yA) * t;
          if (railY > yb + 0.12) ladderRound(parts, 'rail', V3(xx, yb + 0.04, zb), V3(xx, railY, zb), 0.013, 6);
        }
      });
    }
  }
  // 平台：踏板面 + 边框 + 支腿 + 可选三面护栏（靠梯口一侧留空）
  // opt.beam：裙边下加灰色承重钢梁与柱脚底板（直爬梯平台用）；opt.noGuard：不画默认护栏（直爬梯自绘圆管护栏）
  function ladderDeck(parts, x, z, w, depth, y, guard, grate, frontGap, opt) {
    opt = opt || {};
    const skirt = opt.skirt || 0.17;
    // 平台面板：钢梯用镀锌格栅/花纹板，木梯用木板
    ladderBox(parts, 'deck', x, y - 0.022, z, w, 0.042, depth);
    if (grate) {
      // 格栅：面层铺一排镀锌扁钢，俯视能看到缝
      const ns = Math.max(3, Math.round(depth / 0.062));
      for (let i = 0; i < ns; i++) {
        const zz = z - depth / 2 + (i + 0.5) * (depth / ns);
        ladderBox(parts, 'post', x, y + 0.004, zz, w - 0.03, 0.014, (depth / ns) * 0.55);
      }
    }
    // 平台边框 + 黄色裙边（参考图里平台下沿的一圈黄边）
    [-1, 1].forEach(s => {
      ladderBox(parts, 'frame', x, y - skirt / 2, z + s * depth / 2, w + 0.03, skirt, 0.035);
      ladderBox(parts, 'frame', x + s * w / 2, y - skirt / 2, z, 0.035, skirt, depth + 0.03);
    });
    const lip = opt.flush ? 0.012 : 0.03, lipH = opt.flush ? 0.03 : 0.06;
    [-1, 1].forEach(s => {
      ladderBox(parts, 'frame', x, y + lip, z + s * depth / 2, w, lipH, 0.035);
      ladderBox(parts, 'frame', x + s * w / 2, y + lip, z, 0.035, lipH, depth);
    });
    // 裙边下的灰色承重梁（参考图黄裙边下露出的灰钢梁）
    if (opt.beam) {
      [-1, 1].forEach(s => ladderBox(parts, 'post', x, y - skirt - 0.04, z + s * (depth / 2 - 0.045), w - 0.02, 0.08, 0.06));
      [-1, 1].forEach(s => ladderBox(parts, 'post', x + s * (w / 2 - 0.045), y - skirt - 0.04, z, 0.06, 0.08, depth - 0.02));
    }
    const leg = opt.leg || 0.05;
    [-1, 1].forEach(sx => [-1, 1].forEach(sz => {
      const px = x + sx * (w / 2 - leg / 2 - 0.015), pz = z + sz * (depth / 2 - leg / 2 - 0.015);
      ladderBeam(parts, 'post', V3(px, 0.02, pz), V3(px, y - 0.02, pz), leg, leg);
      if (opt.beam) ladderBox(parts, 'post', px, 0.012, pz, leg + 0.08, 0.024, leg + 0.08);
    }));
    if (!guard || opt.noGuard) return;
    // 三面护栏（后侧 + 左右两侧，靠梯口一侧留空）：顶杆 + 中杆 + 踢脚板 + 转角立柱
    const gh = 1.0, gm = 0.52, rr = 0.02;
    const zBack = z + depth / 2, zFront = z - depth / 2;
    const guardRun = (ax, az, bx, bz) => {
      ladderRound(parts, 'rail', V3(ax, y + gh, az), V3(bx, y + gh, bz), rr, 8);
      ladderRound(parts, 'rail', V3(ax, y + gm, az), V3(bx, y + gm, bz), rr * 0.9, 8);
    };
    guardRun(x - w / 2, zBack, x + w / 2, zBack);
    ladderBox(parts, 'frame', x, y + 0.075, zBack, w, 0.13, 0.014);
    [-1, 1].forEach(sx => {
      const xx = x + sx * w / 2;
      guardRun(xx, zFront, xx, zBack);
      ladderBox(parts, 'frame', xx, y + 0.075, z, 0.014, 0.13, depth);
    });
    // 前侧：梯口两侧各补一段护栏（直爬梯平台比梯子宽，梯口两边围起来与参考图一致）
    const fg = +frontGap || 0;
    if (fg > 0.05 && w > fg + 0.08) {
      [-1, 1].forEach(sx => {
        const xa = x + sx * w / 2, xb = x + sx * fg / 2;
        guardRun(xa, zFront, xb, zFront);
        const len = Math.abs(xa - xb);
        if (len > 0.05) ladderBox(parts, 'frame', (xa + xb) / 2, y + 0.075, zFront, len, 0.13, 0.014);
      });
    }
    // 立柱：四角（梯口一侧两根立柱与梯顶扶手相接）
    [-1, 1].forEach(sx => [-1, 1].forEach(sz => {
      const px = x + sx * w / 2, pz = z + sz * depth / 2;
      ladderRound(parts, 'rail', V3(px, y + 0.02, pz), V3(px, y + gh, pz), rr, 8);
      parts.rail.push({ geo: new T.SphereGeometry(rr * 1.25, 8, 6), matrix: trs(px, y + gh, pz) });
    }));
  }
  // 圆踏棍斜梯：双斜梁 + 等距踏棍，可选与斜梁平行的扶手（run 为水平投影长度）
  function ladderRungs(parts, H, W, n, run, rail) {
    run = Math.max(0.3, +run || 1.2);
    [-1, 1].forEach(s => {
      const x = s * W / 2;
      ladderBeam(parts, 'frame', V3(x, 0.08, -0.12), V3(x, H + 0.08, run + 0.12), 0.062, 0.062);
      ladderBox(parts, 'post', x, 0.03, -0.06, 0.15, 0.06, 0.22);
      if (rail) {
        const xr = x + s * 0.07;
        ladderRound(parts, 'rail', V3(xr, 0.92, -0.18), V3(xr, H + 1.0, run + 0.18), 0.021, 8);
      }
    });
    for (let i = 1; i <= n; i++) {
      const y = 0.16 + (H - 0.16) * i / (n + 1);
      const u = (y - 0.08) / H;
      const z = -0.12 + (run + 0.12) * u;
      ladderRound(parts, 'tread', V3(-W / 2, y, z), V3(W / 2, y, z), 0.019, 8);
      if (rail && i % 3 === 0) {
        const zh = -0.18 + (run + 0.36) * u, yh = 0.92 + (H + 0.08) * u;
        [-1, 1].forEach(s => {
          const x = s * W / 2, xr = x + s * 0.07;
          ladderRound(parts, 'rail', V3(x, y + 0.02, z), V3(xr, yh, zh), 0.012, 6);
        });
      }
    }
  }
  // 直爬梯（陡梯+平台，参考图1 / 图2 / 高清图）：
  // 灰色斜梯梁（槽钢感）+ 灰花纹钢踏板（黄漆踢面）+ 两侧黄漆圆管双横杆扶手（顺梯斜上，顶端并入平台护栏）
  // + 顶部平台（灰花纹板面 + 黄裙边 + 灰钢承重梁 + 加粗方管支腿 + 圆管双横杆护栏）。局部坐标：X=梯宽，Z=上梯方向。
  // hide = { stair: 隐藏前梯（斜梁/踏步/扶手全隐藏）, side: 隐藏平台两侧护栏, tail: 隐藏平台尾端护栏, tailStair: 尾端也生成一组对向陡梯 }
  function ladderVertical(parts, D, rail, guard, grate, hide) {
    hide = hide || {};
    const H = D.H, n = D.n, W = D.W, rise = D.rise, deckD = D.deckD, tread = D.tread;
    const zF = D.run - tread, zB = zF + deckD, zDeckC = zF + deckD / 2;   // 平台前沿 zF / 后沿 zB
    const PW = W + 0.5;                                     // 平台两侧各外挑 0.25m
    const gh = 1.0, gm = 0.52, rr = 0.021, rc = 0.07, yT = H + gh, yM = H + gm;
    const sx = W / 2 + 0.015, hxS = W / 2 + 0.075;          // 梯梁中心 / 梯口立柱（扶手）中心
    const slope = rise / Math.max(0.03, tread);             // 梯段坡度（tan）
    // 一组陡梯（斜梁 + 踏板/踢面 + 两侧扶手）；mz 把梯段局部 z 映射到世界 z（尾端梯步用镜像映射）
    const buildStair = mz => {
      // 1) 两根灰色斜梯梁 + 柱脚底板
      [-1, 1].forEach(s => {
        const x = s * sx;
        ladderBeam(parts, 'post', V3(x, 0.03, mz(-0.04)), V3(x, H - 0.02, mz(zF - 0.02)), 0.05, 0.13);
        ladderBox(parts, 'post', x, 0.016, mz(0), 0.14, 0.032, 0.22);
      });
      // 2) 踏板：灰花纹钢踏板 + 黄漆封闭踢面（最上一级即平台面）
      for (let i = 1; i < n; i++) {
        const y = i * rise, z0 = (i - 1) * tread;
        ladderBox(parts, 'tread', 0, y - 0.018, mz(z0 + tread / 2 + 0.008), W, 0.036, tread + 0.016);
        ladderBox(parts, 'frame', 0, y - rise / 2 - 0.004, mz(z0 + 0.012), W, Math.max(0.05, rise - 0.02), 0.024);
      }
      // 3) 两侧扶手：黄漆圆管，顺梯斜上（距踏步前缘线 1m），顶端在平台边达到护栏高度；底端 + 中间立杆
      if (rail) {
        const zA = -0.05, yLine = z => rise + 1.0 + z * slope;
        [-1, 1].forEach(s => {
          const x = s * hxS;
          ladderRound(parts, 'rail', V3(x, yLine(zA), mz(zA)), V3(x, yT, mz(zF)), rr, 8);
          ladderRound(parts, 'rail', V3(x, yLine(zA) - 0.48, mz(zA)), V3(x, yT - 0.48, mz(zF)), rr * 0.9, 8);
          ladderRound(parts, 'rail', V3(x, 0.02, mz(zA)), V3(x, yLine(zA), mz(zA)), rr, 8);
          const zm = zA + (zF - zA) * 0.52, ym = yLine(zm);
          ladderRound(parts, 'rail', V3(x, ym - 0.95, mz(zm)), V3(x, ym, mz(zm)), rr * 0.9, 8);
        });
      }
    };
    if (!hide.stair) buildStair(z => z);
    if (hide.tailStair) buildStair(z => zB + zF - z);       // 尾端梯步：镜像到平台后沿，对向落地
    // 4) 平台护栏：圆管双横杆（顶栏 1.0m / 中栏 0.52m）+ 四角立柱（上端圆弯转入顶栏）+ 梯口两侧立柱
    //    hide.side 隐藏左右两侧横杆；hide.tail 隐藏尾端横杆与尾端两立柱的圆弯
    if (guard) {
      const hx = PW / 2, tail = !hide.tail, side = !hide.side, ts = !!hide.tailStair;
      const corner = (x, z, dir, doBend) => {
        ladderRound(parts, 'rail', V3(x, H, z), V3(x, doBend ? yT - rc : yT, z), rr, 8);
        if (!doBend) return;
        const g = new T.TorusGeometry(rc, rr, 6, 8, Math.PI / 2);
        if (dir > 0) g.rotateZ(Math.PI / 2);
        parts.rail.push({ geo: g, matrix: trs(x + dir * rc, yT - rc, z) });
      };
      corner(-hx, zF, 1, true); corner(hx, zF, -1, true);
      corner(-hx, zB, 1, tail); corner(hx, zB, -1, tail);
      [-1, 1].forEach(s => ladderRound(parts, 'rail', V3(s * hxS, H, zF), V3(s * hxS, yT, zF), rr, 8));
      if (ts) [-1, 1].forEach(s => ladderRound(parts, 'rail', V3(s * hxS, H, zB), V3(s * hxS, yT, zB), rr, 8));
      // 前侧梯口两边（顶栏 + 中栏）
      ladderRound(parts, 'rail', V3(-(hx - rc), yT, zF), V3(-hxS, yT, zF), rr, 8);
      ladderRound(parts, 'rail', V3(hxS, yT, zF), V3(hx - rc, yT, zF), rr, 8);
      ladderRound(parts, 'rail', V3(-hx, yM, zF), V3(-hxS, yM, zF), rr * 0.9, 8);
      ladderRound(parts, 'rail', V3(hxS, yM, zF), V3(hx, yM, zF), rr * 0.9, 8);
      // 左右两侧（顶栏 + 中栏）
      if (side) {
        ladderRound(parts, 'rail', V3(-hx, yT, zF), V3(-hx, yT, zB), rr, 8);
        ladderRound(parts, 'rail', V3(hx, yT, zF), V3(hx, yT, zB), rr, 8);
        ladderRound(parts, 'rail', V3(-hx, yM, zF), V3(-hx, yM, zB), rr * 0.9, 8);
        ladderRound(parts, 'rail', V3(hx, yM, zF), V3(hx, yM, zB), rr * 0.9, 8);
      }
      // 尾端（顶栏 + 中栏）：尾端有梯步时同样留出梯口
      if (tail) {
        if (ts) {
          ladderRound(parts, 'rail', V3(-(hx - rc), yT, zB), V3(-hxS, yT, zB), rr, 8);
          ladderRound(parts, 'rail', V3(hxS, yT, zB), V3(hx - rc, yT, zB), rr, 8);
          ladderRound(parts, 'rail', V3(-hx, yM, zB), V3(-hxS, yM, zB), rr * 0.9, 8);
          ladderRound(parts, 'rail', V3(hxS, yM, zB), V3(hx, yM, zB), rr * 0.9, 8);
        } else {
          ladderRound(parts, 'rail', V3(-hx, yT, zB), V3(hx, yT, zB), rr, 8);
          ladderRound(parts, 'rail', V3(-hx, yM, zB), V3(hx, yM, zB), rr * 0.9, 8);
        }
      }
    }
    // 5) 顶部平台：灰花纹板面 + 黄色裙边（遮住最后一级踢面）+ 灰钢承重梁 + 加粗方管支腿
    const skirt = Math.max(0.2, Math.min(0.34, rise + 0.02));
    ladderDeck(parts, 0, zDeckC, PW, deckD, H, false, false, 0, { beam: true, flush: true, skirt: skirt, leg: 0.08 });
  }
  /* ---- 梯子三向尺寸：高度 h / 梯宽 w / 水平长度 len 相互独立 ----
     len 是「占地进深」：梯脚最前缘 → 平台（或斜梯顶）最后缘，含平台深度。
     d.len 缺省（<=0.15）时按老规则由踢面反推踏步，仅用于兼容旧存档。 */
  const ladderClamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function ladderDims(d) {
    const form = d.form === 'rung' || d.form === 'switchback' || d.form === 'vertical' ? d.form : 'platform';
    const H = ladderClamp(+d.h || 1.6, 0.3, 12);
    const n = Math.max(2, Math.min(40, Math.round(+d.steps || 5)));
    const W = ladderClamp(+d.w || 0.85, 0.4, 2.4);
    const hasLen = Number.isFinite(+d.len) && +d.len > 0.15;
    const lenIn = hasLen ? ladderClamp(+d.len, 0.15, 30) : 0;
    // 旧规则（仅在长度缺省时兜底）：踏步进深随踢面走
    const autoTread = ladderClamp((H / n) * 1.25, 0.18, 0.42);

    if (form === 'vertical') {
      // 直爬梯（陡梯+平台）：梯段按倾角（默认 66°）算水平投影；len = 梯段投影 + 平台进深
      const ang = ladderClamp(+d.angle || 66, 45, 80);
      const run = H / Math.tan(ang * D2R);
      const tread = run / n;
      const zF = run - tread;                       // 平台前沿（最上一级踢面处）
      const deckD = hasLen ? ladderClamp(lenIn - zF, 0.5, 2.4) : 0.8;
      return { form: form, H: H, n: n, W: W, run: run, deckD: deckD,
        tread: tread, angle: ang, rise: H / n, len: zF + deckD, spanX: W + 0.5 };
    }
    if (form === 'rung') {
      // 斜爬梯：长度≈水平投影，倾角与长度双向换算
      const aMin = H / Math.tan(80 * D2R), aMax = H / Math.tan(35 * D2R);
      let run = hasLen ? lenIn - 0.24 : H / Math.tan(ladderClamp(+d.angle || 62, 35, 80) * D2R);
      run = ladderClamp(run, Math.max(0.3, aMin), Math.max(0.3, aMax));
      const angle = Math.atan2(H, Math.max(0.05, run)) / D2R;
      return { form: form, H: H, n: n, W: W, run: run, tread: 0, deckD: 0,
        len: run + 0.24, angle: angle, rise: H / (n + 1) };
    }
    if (form === 'switchback') {
      const n1 = Math.ceil(n / 2), n2 = n - n1;
      const deckD = hasLen ? ladderClamp(lenIn * 0.16, 0.55, 1.2) : Math.max(0.55, autoTread * 2);
      const run = hasLen ? Math.max(0.3, lenIn - 1.5 * deckD) : n1 * autoTread;
      return { form: form, H: H, n: n, n1: n1, n2: n2, W: W, run: run, deckD: deckD,
        tread: run / n1, angle: 0, rise: H / n, len: run + 1.5 * deckD,
        spanX: 2 * W + 0.18 };
    }
    const deckD = hasLen ? ladderClamp(lenIn * 0.26, 0.55, 1.4) : Math.max(0.55, autoTread * 2);
    const run = hasLen ? Math.max(0.3, lenIn - deckD) : n * autoTread;
    return { form: form, H: H, n: n, W: W, run: run, deckD: deckD,
      tread: run / n, angle: 0, rise: H / n, len: run + deckD };
  }
  // 踏步进深 / 踢面高是否落在常用区间（踏面 220~300mm、踢面 ≤200mm）
  function ladderWarn(D) {
    if (D.form === 'rung') {
      if (D.angle > 75) return '偏陡（>75°），接近直爬梯';
      if (D.angle < 45) return '偏缓（<45°），占地面大';
      return '';
    }
    if (D.form === 'vertical') {
      const ri = D.rise * 1000, tr = D.tread * 1000, bad = [];
      if (ri > 320) bad.push('踢面 ' + Math.round(ri) + 'mm 偏高');
      if (tr < 90) bad.push('踏面 ' + Math.round(tr) + 'mm 偏窄');
      if (D.angle < 50) bad.push('倾角 ' + Math.round(D.angle) + '° 偏缓');
      return bad.join(' · ');
    }
    const tr = D.tread * 1000, ri = D.rise * 1000, bad = [];
    if (tr < 200) bad.push('踏面 ' + Math.round(tr) + 'mm 偏窄');
    if (tr > 320) bad.push('踏面 ' + Math.round(tr) + 'mm 偏宽');
    if (ri > 210) bad.push('踢面 ' + Math.round(ri) + 'mm 偏高');
    if (ri < 100) bad.push('踢面 ' + Math.round(ri) + 'mm 偏矮');
    return bad.join(' · ');
  }

  /* ---- 导出（pf-app.js 顶部同名绑定） ---- */
  window.PF_PARTS.geoLadder = {
    ladderClamp: ladderClamp,
    ladderDims: ladderDims,
    ladderWarn: ladderWarn,
    ladderParts: ladderParts,
    ladderBox: ladderBox,
    ladderBeam: ladderBeam,
    ladderRound: ladderRound,
    ladderFlight: ladderFlight,
    ladderDeck: ladderDeck,
    ladderRungs: ladderRungs,
    ladderVertical: ladderVertical
  };
})();
