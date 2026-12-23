/* ============================================================
   geo-basic.js — Pipe Forge viewer 纯几何工厂（geoBasic）

   来源：V-05 第一批从 viewer/pf-app.js 原样搬出的自包含纯函数（只改文件位置，函数体一字未动）。
   约定：
     - 只依赖入参、全局 THREE、纯常量（PI/D2R/V3）与同批搬出的纯函数；
     - 不得访问 pf-app.js 的 IIFE 内部状态（ST / MAT / LMAT / VIEWER / DET / seg / lodN / uid / 缓存等）；
     - 导出挂在 window.PF_PARTS.<key>，pf-app.js 在 IIFE 顶部按同名解构绑定，调用点保持原样；
     - 加载顺序见 管道程序化建模工具.html：本批全部在 pf-app.js 之前、sky.js 之后同步加载。

   本文件内容：基础几何辅助（管道/方块/点归一/变换矩阵/文字贴片/网格裁剪与刷漆/入地中心线）
   ============================================================ */
(function () {
  'use strict';
  const T = THREE;
  const PI = Math.PI, D2R = PI / 180;
  const V3 = (x, y, z) => new T.Vector3(x, y, z);
  window.PF_PARTS = window.PF_PARTS || {};

  /* ---- 几何辅助：tube / boxAt / p3（原 pf-app.js:1269-1293） ---- */
  /* ---------------- 几何辅助 ---------------- */
  function tube(a, b, r, m, seg) {
    const d = b.clone().sub(a), len = d.length();
    if (len < 1e-4) return null;
    const g = new T.CylinderGeometry(r, r, len, seg || 14, 1, false);
    const mesh = new T.Mesh(g, m);
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(V3(0, 1, 0), d.normalize());
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
  function boxAt(cx, cy, cz, sx, sy, sz, m, ry) {
    const mesh = new T.Mesh(new T.BoxGeometry(sx, sy, sz), m);
    mesh.position.set(cx, cy, cz);
    if (ry) mesh.rotation.y = ry;
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
  // 统一把 [x,z] 或 [x,y,z] 转成三维
  function p3(q, defY) {
    if (!q) return V3(0, defY || 0, 0);
    if (q.isVector3) return q.clone();   // 入地端头等内部调用直接传 Vector3
    if (q.length >= 3) return V3(+q[0], +q[1], +q[2]);
    return V3(+q[0], defY || 0, +q[1]);
  }

  /* ---- trs / textSprite / frameFor（原 pf-app.js:1351-1396） ---- */
  const trs = (x, y, z) => new T.Matrix4().makeTranslation(x, y, z);
  // 画布文字贴片（测量/标注用），尺寸随文字长度自适应
  function textSprite(text, opt) {
    const o = opt || {};
    const fs = 44, pad = 20;
    const c = document.createElement('canvas');
    let g = c.getContext('2d');
    g.font = `600 ${fs}px "Microsoft YaHei", sans-serif`;
    const tw = Math.ceil(g.measureText(text).width);
    c.width = tw + pad * 2; c.height = fs + pad * 2;
    g = c.getContext('2d');
    g.font = `600 ${fs}px "Microsoft YaHei", sans-serif`;
    const r = 14;
    g.beginPath();
    g.moveTo(r, 0); g.lineTo(c.width - r, 0); g.quadraticCurveTo(c.width, 0, c.width, r);
    g.lineTo(c.width, c.height - r); g.quadraticCurveTo(c.width, c.height, c.width - r, c.height);
    g.lineTo(r, c.height); g.quadraticCurveTo(0, c.height, 0, c.height - r);
    g.lineTo(0, r); g.quadraticCurveTo(0, 0, r, 0);
    g.closePath();
    g.fillStyle = o.bg || 'rgba(12,18,23,.86)';
    g.fill();
    g.strokeStyle = o.border || 'rgba(242,185,15,.55)';
    g.lineWidth = 2; g.stroke();
    g.fillStyle = o.color || '#EAF2FA';
    g.textBaseline = 'middle'; g.textAlign = 'center';
    g.fillText(text, c.width / 2, c.height / 2 + 2);
    const tex = new T.CanvasTexture(c);
    if (T.sRGBEncoding) tex.encoding = T.sRGBEncoding;
    const sp = new T.Sprite(new T.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
    sp.userData.ownMaterial = true;
    const hh = o.worldH || 0.4;
    sp.scale.set(hh * c.width / c.height, hh, 1);
    sp.renderOrder = 11;
    return sp;
  }
  // 以管道轴为局部 Y，取一个垂直于轴的方向作为“上”（阀门操作机构朝向）
  function frameFor(tan) {
    const axis = tan.clone().normalize();
    let up = V3(0, 1, 0);
    if (Math.abs(axis.dot(up)) > 0.9) up = V3(1, 0, 0);
    up.addScaledVector(axis, -up.dot(axis));
    if (up.lengthSq() < 1e-8) up = V3(0, 0, 1);
    up.normalize();
    const side = new T.Vector3().crossVectors(axis, up).normalize();
    return { axis: axis, up: up, side: side };
  }

  /* ---- densifyPath（原 pf-app.js:1409-1422） ---- */
  function densifyPath(pts, step) {
    if (!pts || pts.length < 2 || !(step > 0)) return pts;
    const out = [pts[0].clone ? pts[0].clone() : pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      const n = Math.max(1, Math.ceil(d / step));
      for (let k = 1; k <= n; k++) {
        const f = k / n;
        out.push(V3(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, a.z + (b.z - a.z) * f));
      }
    }
    return out;
  }

  /* ---- clipMeshSDF / clipBelowGround / paintMeshSDF（原 pf-app.js:1509-1641） ---- */
  // 沿「地面」裁剪管身几何：把交点附近地面以下的三角形裁掉（逐三角形 Sutherland-Hodgman）。
  // 斜着插入地面的管段由此得到干净的斜切口 —— 不能用来「把顶点压到地面」，
  // 那样会把整段斜插管压扁摊在地上，看着像管子末端被踩折了。
  // 按有符号距离场裁剪网格：保留 sdf(x,y,z) ≥ 0 的部分（Sutherland-Hodgman，保留材质分组）
  function clipMeshSDF(mesh, sdf) {
    const geo = mesh.geometry;
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
    const idx = geo.index ? geo.index.array : null;
    const triN = Math.floor((idx ? idx.length : pos.count) / 3);
    const groups = geo.groups && geo.groups.length ? geo.groups : [{ start: 0, count: triN * 3, materialIndex: 0 }];
    const matAt = (k) => { for (const g of groups) if (k >= g.start && k < g.start + g.count) return g.materialIndex; return 0; };
    const getV = (i) => {
      const j = idx ? idx[i] : i;
      return {
        x: pos.getX(j), y: pos.getY(j), z: pos.getZ(j),
        nx: nor.getX(j), ny: nor.getY(j), nz: nor.getZ(j),
        u: uv ? uv.getX(j) : 0, v: uv ? uv.getY(j) : 0
      };
    };
    const buckets = new Map();
    const put = (mi, v) => {
      let b = buckets.get(mi); if (!b) { b = { p: [], n: [], u: [] }; buckets.set(mi, b); }
      for (const q of v) { b.p.push(q.x, q.y, q.z); b.n.push(q.nx, q.ny, q.nz); b.u.push(q.u, q.v); }
    };
    let cut = false;
    for (let t = 0; t < triN; t++) {
      const mi = matAt(t * 3);
      const tri = [getV(t * 3), getV(t * 3 + 1), getV(t * 3 + 2)];
      const sd = tri.map(q => sdf(q.x, q.y, q.z));
      if (sd[0] >= 0 && sd[1] >= 0 && sd[2] >= 0) { put(mi, tri); continue; }
      cut = true;
      if (sd[0] < 0 && sd[1] < 0 && sd[2] < 0) continue;
      const out = [];
      for (let i = 0; i < 3; i++) {
        const a = tri[i], b = tri[(i + 1) % 3], sa = sd[i], sb = sd[(i + 1) % 3];
        if (sa >= 0) out.push(a);
        if ((sa >= 0) !== (sb >= 0)) {
          const f = sa / (sa - sb);
          out.push({
            x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f,
            nx: a.nx + (b.nx - a.nx) * f, ny: a.ny + (b.ny - a.ny) * f, nz: a.nz + (b.nz - a.nz) * f,
            u: a.u + (b.u - a.u) * f, v: a.v + (b.v - a.v) * f
          });
        }
      }
      for (let i = 1; i < out.length - 1; i++) put(mi, [out[0], out[i], out[i + 1]]);
    }
    if (!cut) return;
    const keys = [...buckets.keys()].sort((a, b) => a - b);
    let total = 0;
    for (const k of keys) total += buckets.get(k).p.length / 3;
    const P = new Float32Array(total * 3), N = new Float32Array(total * 3), U = new Float32Array(total * 2);
    const ng = new T.BufferGeometry();
    let off = 0, goff = 0;
    for (const k of keys) {
      const b = buckets.get(k), cnt = b.p.length / 3;
      P.set(b.p, off * 3); N.set(b.n, off * 3); U.set(b.u, off * 2);
      off += cnt;
      if (cnt) { ng.addGroup(goff, cnt, k); goff += cnt; }
    }
    ng.setAttribute('position', new T.BufferAttribute(P, 3));
    ng.setAttribute('normal', new T.BufferAttribute(N, 3));
    ng.setAttribute('uv', new T.BufferAttribute(U, 2));
    ng.userData.__keepUV = true;
    ng.computeBoundingBox();
    ng.computeBoundingSphere();
    mesh.geometry.dispose();
    mesh.geometry = ng;
  }
  // 按「地面」裁剪：保留 y ≥ floorAt(x,y,z) 的部分
  function clipBelowGround(mesh, floorAt) {
    clipMeshSDF(mesh, (x, y, z) => y - floorAt(x, y, z));
  }

  // 按有符号距离场给网格「刷漆」：sdf ≥ 0 的三角片归材质 1（黑护套），其余归材质 0。
  // mesh.material 须为 [底色, 黑漆]；跨界面的三角片按插值切开，切口精确。
  // 黑护套因此就是管壁本身，不再生成外套壳：不存在壳体与管壁错位、留缝或 z-fighting。
  function paintMeshSDF(mesh, sdf) {
    const geo = mesh.geometry;
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
    const idx = geo.index ? geo.index.array : null;
    const triN = Math.floor((idx ? idx.length : pos.count) / 3);
    const getV = (i) => {
      const j = idx ? idx[i] : i;
      return {
        x: pos.getX(j), y: pos.getY(j), z: pos.getZ(j),
        nx: nor.getX(j), ny: nor.getY(j), nz: nor.getZ(j),
        u: uv ? uv.getX(j) : 0, v: uv ? uv.getY(j) : 0
      };
    };
    const buckets = [{ p: [], n: [], u: [] }, { p: [], n: [], u: [] }];
    const put = (mi, v) => {
      const b = buckets[mi];
      for (const q of v) { b.p.push(q.x, q.y, q.z); b.n.push(q.nx, q.ny, q.nz); b.u.push(q.u, q.v); }
    };
    const lerpV = (a, b, f) => ({
      x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f,
      nx: a.nx + (b.nx - a.nx) * f, ny: a.ny + (b.ny - a.ny) * f, nz: a.nz + (b.nz - a.nz) * f,
      u: a.u + (b.u - a.u) * f, v: a.v + (b.v - a.v) * f
    });
    for (let t = 0; t < triN; t++) {
      const tri = [getV(t * 3), getV(t * 3 + 1), getV(t * 3 + 2)];
      const sd = tri.map(q => sdf(q.x, q.y, q.z));
      if (sd[0] >= 0 && sd[1] >= 0 && sd[2] >= 0) { put(1, tri); continue; }
      if (sd[0] < 0 && sd[1] < 0 && sd[2] < 0) { put(0, tri); continue; }
      const hi = [], lo = [];
      for (let i = 0; i < 3; i++) {
        const a = tri[i], b = tri[(i + 1) % 3], sa = sd[i], sb = sd[(i + 1) % 3];
        (sa >= 0 ? hi : lo).push(a);
        if ((sa >= 0) !== (sb >= 0)) { const c = lerpV(a, b, sa / (sa - sb)); hi.push(c); lo.push(c); }
      }
      for (let i = 1; i < hi.length - 1; i++) put(1, [hi[0], hi[i], hi[i + 1]]);
      for (let i = 1; i < lo.length - 1; i++) put(0, [lo[0], lo[i], lo[i + 1]]);
    }
    const total = buckets[0].p.length / 3 + buckets[1].p.length / 3;
    const P = new Float32Array(total * 3), N = new Float32Array(total * 3), U = new Float32Array(total * 2);
    const ng = new T.BufferGeometry();
    let off = 0, goff = 0;
    for (let k = 0; k < 2; k++) {
      const b = buckets[k], cnt = b.p.length / 3;
      P.set(b.p, off * 3); N.set(b.n, off * 3); U.set(b.u, off * 2);
      if (cnt) { ng.addGroup(goff, cnt, k); goff += cnt; }
      off += cnt;
    }
    ng.setAttribute('position', new T.BufferAttribute(P, 3));
    ng.setAttribute('normal', new T.BufferAttribute(N, 3));
    ng.setAttribute('uv', new T.BufferAttribute(U, 2));
    ng.userData.__keepUV = true;
    ng.computeBoundingBox();
    ng.computeBoundingSphere();
    mesh.geometry.dispose();
    mesh.geometry = ng;
  }

  /* ---- 入地常量 GROUND_CLEAR / GROUND_DIVE_DEG / GROUND_SLANT_DEG（原 pf-app.js:1664-1667） ---- */
  const GROUND_CLEAR = 0.30;             // 管底离地间隙 ≤ 该值即自动入地（m）
  const GROUND_DIVE_DEG = 34;            // 水平管下弯入地的倾角下限（与水平面夹角，越小越平缓）
  const GROUND_SLANT_DEG = 30;           // 管端自身下倾 ≥ 该角度才顺原方向直插（斜插管）；缓坡 12°~30° 仍走弯头下扎：
                                         // 太低角直插时管轴切地面是极扁的椭圆，看着像管被削尖变形

  /* ---- groundDivePts（原 pf-app.js:1708-1767） ---- */
  // 从管端沿自身走向生成入地中心线：圆弧下弯 + 直段穿到地面以下
  function groundDivePts(p0, out0, r, gy) {
    const up = V3(0, 1, 0);
    const d0 = out0.clone().normalize();
    const depth = Math.max(0.30, r * 1.5);                 // 地下延伸深度（短一截就够：底图不写深度，埋深了会露出长黑杆）
    const hl = Math.hypot(d0.x, d0.z);
    if (hl < 1e-4) return [p0.clone(), V3(p0.x, gy - depth, p0.z)];   // 竖直管端直接向下
    const h = V3(d0.x / hl, 0, d0.z / hl);                 // 管端水平走向
    const alpha = Math.atan2(-d0.y, hl);                   // 当前下倾角（上仰为负）
    const clear = Math.max(0, p0.y - gy);                  // 管轴离地面高度
    // 「斜着入地」：管端自己已经明显向下倾斜（≥ GROUND_SLANT_DEG），
    // 就顺着原来的倾斜方向直接插进地里 —— 现场斜插管就是这个样子。
    // 以前这里一律用弯头把管道拧成 90° 竖直下扎，等于把斜坡管硬掰直，不合理。
    if (alpha >= GROUND_SLANT_DEG * D2R) {
      // 稍微多探一点（lip）保证中心线确实穿过地面：护套染色和地面截平都靠交点定位
      const lip = Math.min(r * 0.5, 0.08);
      const L = Math.max(0.04, (p0.y - gy + lip) / Math.max(0.1, -d0.y));
      const M = Math.max(1, Math.ceil(L / 0.25));
      const pts = [p0.clone()];
      for (let i = 1; i <= M; i++) pts.push(p0.clone().addScaledVector(d0, L * i / M));
      return pts;
    }
    /* 入地角 / 弯曲半径的取值顺序（这是正常入地好不好看的关键）：
       目标形态 —— 弯头基本在地面以上做完，落到地面时管轴已接近竖直，直接插进土里。
       ① 先要 90°（直角下弯），弯头半径 Rb 由可用净高反算：Rb = clear / (cosα - cos90°)；
       ② Rb 不能小到不像弯头（下限 minR），到底还塞不下就把角度放缓到刚好贴地；
       ③ 角度绝不低于 34°（GROUND_DIVE_DEG）—— 旧实现用 acos 反解、clear≈0 时角度被拉到 0，
          直段变成贴着地面横跑六七米的管子，看着就是「没入地」。 */
    const Rb0 = Math.max(0.55, r * 3.0);                    // 常规弯曲半径（越大过渡越缓）
    const minR = Math.max(0.34, r * 1.5);                   // 弯曲半径下限（小于它就不像弯头了）
    const T_MAX = 90 * D2R, T_MIN = GROUND_DIVE_DEG * D2R;
    let theta = T_MAX, Rb = Rb0;
    const drop = (th, rad) => rad * (Math.cos(alpha) - Math.cos(th));   // 弯头垂直落差
    if (drop(theta, Rb) > clear * 0.92) {                   // ① 缩半径，先尽量保住直角
      Rb = Math.max(minR, clear * 0.92 / Math.max(0.2, Math.cos(alpha) - Math.cos(theta)));
    }
    if (drop(theta, Rb) > clear * 0.92) {                   // ② 半径到底了：角度放缓到刚好贴地
      const c = Math.cos(alpha) - clear * 0.92 / Rb;
      theta = Math.acos(Math.max(-0.999, Math.min(1, c)));
    }
    theta = Math.min(T_MAX, Math.max(alpha, theta, T_MIN));  // ③ 不低于 34°，也不回头小于管端自身倾角
    const pts = [p0.clone()];
    if (theta > alpha + 1e-3) {
      // 圆弧中心在管端下方，保证起点切线就是管端走向
      const u = h.clone().multiplyScalar(-Math.sin(alpha)).addScaledVector(up, -Math.cos(alpha));
      const cen = p0.clone().addScaledVector(u, Rb);
      const N = Math.max(5, Math.ceil((theta - alpha) / (5 * D2R)));   // 每 5° 一点，弯头不显棱
      for (let i = 1; i <= N; i++) {
        const f = alpha + (theta - alpha) * i / N;
        pts.push(cen.clone().addScaledVector(h, Rb * Math.sin(f)).addScaledVector(up, Rb * Math.cos(f)));
      }
    }
    // 直段：沿入地角插入地下；角度有下限，长度就不会被 0.12 的分母拉到十几米
    const dt = h.clone().multiplyScalar(Math.cos(theta)).addScaledVector(up, -Math.sin(theta));
    const cur = pts[pts.length - 1];
    const L = Math.min(14, Math.max(0.25, (cur.y - gy + depth) / Math.max(0.2, -dt.y)));
    const M = Math.max(2, Math.ceil(L / 0.2));
    for (let i = 1; i <= M; i++) pts.push(cur.clone().addScaledVector(dt, L * i / M));
    return pts;
  }

  /* ---- 导出（pf-app.js 顶部同名绑定） ---- */
  window.PF_PARTS.geoBasic = {
    tube: tube,
    boxAt: boxAt,
    p3: p3,
    trs: trs,
    textSprite: textSprite,
    frameFor: frameFor,
    densifyPath: densifyPath,
    clipMeshSDF: clipMeshSDF,
    clipBelowGround: clipBelowGround,
    paintMeshSDF: paintMeshSDF,
    groundDivePts: groundDivePts,
    GROUND_CLEAR: GROUND_CLEAR,
    GROUND_DIVE_DEG: GROUND_DIVE_DEG,
    GROUND_SLANT_DEG: GROUND_SLANT_DEG
  };
})();
