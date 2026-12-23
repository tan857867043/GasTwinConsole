/* ============================================================
   geo-path.js — Pipe Forge viewer 纯几何工厂（geoPath）

   来源：V-05 第一批从 viewer/pf-app.js 原样搬出的自包含纯函数（只改文件位置，函数体一字未动）。
   约定：
     - 只依赖入参、全局 THREE、纯常量（PI/D2R/V3）与同批搬出的纯函数；
     - 不得访问 pf-app.js 的 IIFE 内部状态（ST / MAT / LMAT / VIEWER / DET / seg / lodN / uid / 缓存等）；
     - 导出挂在 window.PF_PARTS.<key>，pf-app.js 在 IIFE 顶部按同名解构绑定，调用点保持原样；
     - 加载顺序见 管道程序化建模工具.html：本批全部在 pf-app.js 之前、sky.js 之后同步加载。

   本文件内容：折线→圆弧路径、路径采样与最近点、阀体半径/母线
   ============================================================ */
(function () {
  'use strict';
  const T = THREE;
  const PI = Math.PI, D2R = PI / 180;
  const V3 = (x, y, z) => new T.Vector3(x, y, z);
  window.PF_PARTS = window.PF_PARTS || {};
  /* 依赖前置 parts：geoBasic（p3） */
  const { p3 } = window.PF_PARTS.geoBasic;

  /* ---- buildPath / samplePath / nearestOnPath（原 pf-app.js:2152-2242） ---- */
  /* ---------------- 折线 → 三维圆弧路径 ---------------- */
  function buildPath(raw, dn, bendK, defY) {
    if (!raw || raw.length < 2) return null;
    const src = [];
    raw.forEach(q => {
      const v = p3(q, defY);
      if (!src.length || src[src.length - 1].distanceToSquared(v) > 1e-8) src.push(v);
    });
    if (src.length < 2) return null;
    const R = Math.max(0.25, dn * (bendK || 1.6));
    const out = [], joints = [];
    let L = 0;
    const push = v => {
      const l = out[out.length - 1];
      if (l && l.distanceToSquared(v) < 1e-8) return;
      if (l) L += l.distanceTo(v);
      out.push(v.clone());
    };
    push(src[0]);
    const qArc = new T.Quaternion();
    for (let i = 1; i < src.length - 1; i++) {
      const a = src[i - 1], b = src[i], c = src[i + 1];
      const l1 = a.distanceTo(b), l2 = b.distanceTo(c);
      if (l1 < 0.05 || l2 < 0.05) { push(b); continue; }
      const u1 = new T.Vector3().subVectors(a, b).divideScalar(l1);
      const u2 = new T.Vector3().subVectors(c, b).divideScalar(l2);
      const dot = Math.max(-1, Math.min(1, u1.dot(u2)));
      if (dot > 0.9995) { push(b); continue; }
      const rr = Math.min(R, l1 * 0.46, l2 * 0.46);
      const theta = Math.acos(dot);
      const rad = Math.max(0.05, rr * Math.tan(theta / 2));
      const t1 = b.clone().addScaledVector(u1, rr);
      const t2 = b.clone().addScaledVector(u2, rr);
      const n1 = u2.clone().addScaledVector(u1, -dot);
      if (n1.lengthSq() < 1e-8) { push(b); continue; }
      n1.normalize();
      const cen = t1.clone().addScaledVector(n1, rad);
      const v1 = t1.clone().sub(cen), v2 = t2.clone().sub(cen);
      const ang = Math.acos(Math.max(-1, Math.min(1, v1.clone().normalize().dot(v2.clone().normalize()))));
      const axis = new T.Vector3().crossVectors(v1, v2);
      if (axis.lengthSq() < 1e-10) { push(b); continue; }
      axis.normalize();
      push(t1); joints.push(L);
      const N = Math.max(6, Math.round(ang / D2R / 5));
      for (let k = 1; k <= N; k++) {
        qArc.setFromAxisAngle(axis, ang * k / N);
        push(cen.clone().add(v1.clone().applyQuaternion(qArc)));
      }
      joints.push(L);
    }
    push(src[src.length - 1]);
    const cum = [0];
    let acc = 0;
    for (let i = 1; i < out.length; i++) {
      acc += out[i].distanceTo(out[i - 1]);
      cum.push(acc);
    }
    return { pts: out, cum: cum, total: acc, joints: joints };
  }
  function samplePath(pl, s) {
    s = Math.max(0, Math.min(pl.total - 1e-6, s));
    let i = 1;
    while (i < pl.cum.length - 1 && pl.cum[i] < s) i++;
    const a = pl.pts[i - 1], b = pl.pts[i];
    const t = (s - pl.cum[i - 1]) / Math.max(1e-6, pl.cum[i] - pl.cum[i - 1]);
    return {
      p: new T.Vector3().lerpVectors(a, b, t),
      tan: new T.Vector3().subVectors(b, a).normalize()
    };
  }

  // 点到管中心线的最近点（含管身中段），用于管中接支管/三通
  function nearestOnPath(pl, p, maxD) {
    let best = null, bd = maxD;
    const pts = pl.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const ab = new T.Vector3().subVectors(b, a);
      const L2 = ab.lengthSq();
      if (L2 < 1e-10) continue;
      let t = new T.Vector3().subVectors(p, a).dot(ab) / L2;
      t = Math.max(0, Math.min(1, t));
      const q = a.clone().addScaledVector(ab, t);
      const d = q.distanceTo(p);
      if (d < bd) {
        bd = d;
        best = { q: q, tan: ab.normalize(), s: (pl.cum[i] || 0) + Math.sqrt(L2) * t, d: d };
      }
    }
    return best;
  }

  /* ---- valveBodyRadius（原 pf-app.js:2284-2292） ---- */
  // 阀体外圆半径：支墩按此托住阀体下缘，而不是托在管底
  function valveBodyRadius(dn, kind) {
    const r = dn / 2;
    // 蜗轮球阀：照片按管外径归一后，筒身半径约 1.65r、法兰半径约 1.72r。
    // 旧值 1.42r 会让阀体明显细于法兰，整机看起来短而小气。
    if (kind === 'plug') return r * 1.64;
    const k = kind === 'slurry' ? 0.62 : kind === 'globe' ? 0.46 : kind === 'butterfly' ? 0.30 : 0.34;
    return r + Math.max(0.048, r * k);
  }

  /* ---- plugBodyRadius（原 pf-app.js:2414-2434） ---- */
  // 蜗轮球阀阀体母线（半径随轴向位置 y 的分布），阀体建模、焊缝/圆牌定位、审计脚本共用。
  // 参考图（黄体蓝箱）：中腔是一段等径直筒，通径几乎和法兰盘一样粗；只在贴盘的一小段
  // 先留一圈短直颈（给阀侧螺母让位），再用圆弧肩收到盘面。旧版中段鼓包、两端收到 0.81r，
  // 侧面看像束腰的橄榄，和参考图"直筒+圆肩"不符。
  function plugBodyRadius(r, rB, L) {
    const h = L / 2;
    const rEnd = r * 1.18;          // 盘面处收口半径（必须小于螺母圈内缘 1.245r）
    const rMid = r * 1.22;          // 短直颈顶端
    const neck = r * 0.32;          // 贴盘直颈长度（≈ 阀侧螺母外露高度 0.36r，刚好错开）
    const sh = r * 0.34;            // 圆肩轴向长度
    return function (y) {
      const t = h - Math.abs(y);    // 离端面的距离
      if (t <= 0) return rEnd;
      if (t < neck) return rEnd + (rMid - rEnd) * (t / neck);
      if (t < neck + sh) {
        const u = (t - neck) / sh, s = u * u * (3 - 2 * u);
        return rMid + (rB - rMid) * s;
      }
      return rB;
    };
  }

  /* ---- 导出（pf-app.js 顶部同名绑定） ---- */
  window.PF_PARTS.geoPath = {
    buildPath: buildPath,
    samplePath: samplePath,
    nearestOnPath: nearestOnPath,
    valveBodyRadius: valveBodyRadius,
    plugBodyRadius: plugBodyRadius
  };
})();
