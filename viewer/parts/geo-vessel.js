/* ============================================================
   geo-vessel.js — Pipe Forge viewer 纯几何工厂（geoVessel）

   来源：V-05 第一批从 viewer/pf-app.js 原样搬出的自包含纯函数（只改文件位置，函数体一字未动）。
   约定：
     - 只依赖入参、全局 THREE、纯常量（PI/D2R/V3）与同批搬出的纯函数；
     - 不得访问 pf-app.js 的 IIFE 内部状态（ST / MAT / LMAT / VIEWER / DET / seg / lodN / uid / 缓存等）；
     - 导出挂在 window.PF_PARTS.<key>，pf-app.js 在 IIFE 顶部按同名解构绑定，调用点保持原样；
     - 加载顺序见 管道程序化建模工具.html：本批全部在 pf-app.js 之前、sky.js 之后同步加载。

   本文件内容：罐体/设备几何定位（立式·卧式曲面投影与接管规格、设备朝向）、铭牌与圆角板几何
   ============================================================ */
(function () {
  'use strict';
  const T = THREE;
  const PI = Math.PI, D2R = PI / 180;
  const V3 = (x, y, z) => new T.Vector3(x, y, z);
  window.PF_PARTS = window.PF_PARTS || {};

  /* ---- vesselVGeom / vesselVSurfacePoint / vesselVOutsideFactor（原 pf-app.js:3303-3346） ---- */
  /* 立式筒体几何参数（接管定位共用） */
  function vesselVGeom(d) {
    const r = (d.dn || 0.7) / 2, h = d.h || 2.2;
    const baseH = d.baseH == null ? Math.max(0.62, h * 0.20) : Math.max(0.15, Math.min(2.0, +d.baseH));
    const skirtH = baseH, cy = skirtH + h / 2, headH = r * 0.52;
    return { r: r, h: h, skirtH: skirtH, cy: cy, headH: headH,
      bodyBot: cy - h / 2, bodyTop: cy + h / 2,
      topY: cy + h / 2 + headH, bottomY: cy - h / 2 - headH };
  }
  // 管端落在罐体表面：沿“封头中心/筒体轴线 → 管端”的方向，投到罐体表面
  function vesselVSurfacePoint(d, G, q) {
    const dx = q.x - d.x, dz = q.z - d.z;
    const rho = Math.hypot(dx, dz);
    if (q.y >= G.bodyTop) {
      const dy = q.y - G.bodyTop;
      const f = rho * rho / (G.r * G.r) + dy * dy / (G.headH * G.headH);
      if (f < 1e-8) return V3(d.x, G.topY, d.z);
      const t = 1 / Math.sqrt(f);
      return V3(d.x + dx * t, G.bodyTop + dy * t, d.z + dz * t);
    }
    if (q.y <= G.bodyBot) {
      const dy = q.y - G.bodyBot;
      const f = rho * rho / (G.r * G.r) + dy * dy / (G.headH * G.headH);
      if (f < 1e-8) return V3(d.x, G.bottomY, d.z);
      const t = 1 / Math.sqrt(f);
      return V3(d.x + dx * t, G.bodyBot + dy * t, d.z + dz * t);
    }
    if (rho < 1e-6) return V3(d.x, Math.max(G.bodyBot, Math.min(G.bodyTop, q.y)), d.z + G.r);
    const ux = dx / rho, uz = dz / rho;
    return V3(d.x + ux * G.r, Math.max(G.bodyBot, Math.min(G.bodyTop, q.y)), d.z + uz * G.r);
  }
  // 管端是否在罐体表面或外侧（避免把已经插进罐体内部的管端再生成外凸接管）
  function vesselVOutsideFactor(d, G, q) {
    const dx = q.x - d.x, dz = q.z - d.z, rho = Math.hypot(dx, dz);
    if (q.y >= G.bodyTop) {
      const dy = (q.y - G.bodyTop) / G.headH;
      return Math.sqrt(rho * rho / (G.r * G.r) + dy * dy);
    }
    if (q.y <= G.bodyBot) {
      const dy = (q.y - G.bodyBot) / G.headH;
      return Math.sqrt(rho * rho / (G.r * G.r) + dy * dy);
    }
    return rho / G.r;
  }

  /* ---- devYaw / devLocalP / devWorldP / devWorldD（原 pf-app.js:3352-3372） ---- */
  function devYaw(d) { return (+d.rot || 0) * D2R; }
  function devLocalP(d, p) {                            // 世界 → 设备未旋转坐标系（绕中心反向转）
    const a = devYaw(d);
    if (!a) return p;
    const ca = Math.cos(a), sa = Math.sin(a);
    const dx = p.x - d.x, dz = p.z - d.z;
    return V3(d.x + dx * ca - dz * sa, p.y, d.z + dx * sa + dz * ca);
  }
  function devWorldP(d, p) {                            // 设备未旋转坐标系 → 世界
    const a = devYaw(d);
    if (!a) return p;
    const ca = Math.cos(a), sa = Math.sin(a);
    const dx = p.x - d.x, dz = p.z - d.z;
    return V3(d.x + dx * ca + dz * sa, p.y, d.z - dx * sa + dz * ca);
  }
  function devWorldD(d, v) {                            // 方向向量随设备转（不平移）
    const a = devYaw(d);
    if (!a) return v;
    const ca = Math.cos(a), sa = Math.sin(a);
    return V3(v.x * ca + v.z * sa, v.y, -v.x * sa + v.z * ca);
  }

  /* ---- manualNozzleSpecV（原 pf-app.js:3401-3420） ---- */
  // 手动接管（立式）：顶部 / 侧向（方位角 + 高度百分比）/ 底部，位置和口径独立可控
  function manualNozzleSpecV(d, nz) {
    if (!d || d.kind !== 'vesselV') return null;
    const G = vesselVGeom(d);
    const mode = nz.mode || 'side';
    let root, dir;
    if (mode === 'top') {
      root = V3(d.x, G.topY - 0.005, d.z); dir = V3(0, 1, 0);
    } else if (mode === 'bottom') {
      root = V3(d.x, G.bottomY + 0.005, d.z); dir = V3(0, -1, 0);
    } else {
      const ang = (+nz.ang || 0) * PI / 180;
      const hy = Math.max(0.08, Math.min(0.92, nz.hy == null ? 0.5 : +nz.hy));
      const yy = G.bodyBot + hy * (G.bodyTop - G.bodyBot);
      root = V3(d.x + Math.cos(ang) * G.r * 0.97, yy, d.z + Math.sin(ang) * G.r * 0.97);
      dir = V3(Math.cos(ang), 0, Math.sin(ang));
    }
    return { p: root, dir: dir, r: Math.max(0.02, Math.min(0.45, (+nz.dn || 0.1) / 2)),
      len: Math.max(0.06, Math.min(0.8, +nz.len || 0.28)), pad: mode === 'side' };
  }

  /* ---- vesselHGeom / vesselHSurfacePoint / vesselHOutsideFactor（原 pf-app.js:3422-3467） ---- */
  /* ===== 卧式筒体几何参数（沿 X 轴横躺，接管定位共用）=====
     筒身：x ∈ [d.x - len/2, d.x + len/2]，轴线在 (y=cy, z=d.z)，半径 r；
     两端椭球封头：封头根在 x=±len/2，沿轴向深度 headH，径向仍为 r。 */
  function vesselHGeom(d) {
    const r = (d.dn || 0.7) / 2, len = d.len || 2.6;
    const cy = Math.max(0.95, r + 0.66), headH = r * 0.5;
    return { r: r, len: len, cy: cy, headH: headH,
      xL: d.x - len / 2, xR: d.x + len / 2,
      tipL: d.x - len / 2 - headH, tipR: d.x + len / 2 + headH };
  }
  // 管端落在卧罐表面：按“筒身轴向段 / 两端封头”分别投影到椭球或圆柱面
  function vesselHSurfacePoint(d, G, q) {
    const dy = q.y - G.cy, dz = q.z - d.z;
    const rho = Math.hypot(dy, dz);                 // 到筒体轴线的径向距离（yz 平面）
    if (q.x >= G.xR) {                              // 右封头
      const dx = q.x - G.xR;
      const f = dx * dx / (G.headH * G.headH) + rho * rho / (G.r * G.r);
      if (f < 1e-8) return V3(G.tipR, G.cy, d.z);
      const t = 1 / Math.sqrt(f);
      return V3(G.xR + dx * t, G.cy + dy * t, d.z + dz * t);
    }
    if (q.x <= G.xL) {                              // 左封头
      const dx = q.x - G.xL;
      const f = dx * dx / (G.headH * G.headH) + rho * rho / (G.r * G.r);
      if (f < 1e-8) return V3(G.tipL, G.cy, d.z);
      const t = 1 / Math.sqrt(f);
      return V3(G.xL + dx * t, G.cy + dy * t, d.z + dz * t);
    }
    // 筒身圆柱段：径向投到 r，轴向保持管端 x
    if (rho < 1e-6) return V3(q.x, G.cy, d.z + G.r);
    const uy = dy / rho, uz = dz / rho;
    return V3(q.x, G.cy + uy * G.r, d.z + uz * G.r);
  }
  // 管端是否在卧罐表面或外侧（避免把已插进罐内的管端反向生成外凸接管）
  function vesselHOutsideFactor(d, G, q) {
    const dy = q.y - G.cy, dz = q.z - d.z, rho = Math.hypot(dy, dz);
    if (q.x >= G.xR) {
      const dx = (q.x - G.xR) / G.headH;
      return Math.sqrt(dx * dx + rho * rho / (G.r * G.r));
    }
    if (q.x <= G.xL) {
      const dx = (q.x - G.xL) / G.headH;
      return Math.sqrt(dx * dx + rho * rho / (G.r * G.r));
    }
    return rho / G.r;
  }

  /* ---- manualNozzleSpecH（原 pf-app.js:3493-3516） ---- */
  // 手动接管（卧式）：顶部 / 侧向（绕 X 轴方位角 + 沿筒身长度百分比）/ 端部
  // hy 此处表示沿筒身长度方向的位置百分比（0=左封头根，1=右封头根），与立式“高度%”语义不同但面板通用
  function manualNozzleSpecH(d, nz) {
    if (!d || d.kind !== 'vesselH') return null;
    const G = vesselHGeom(d);
    const mode = nz.mode || 'side';
    const hy = Math.max(0.02, Math.min(0.98, nz.hy == null ? 0.5 : +nz.hy));
    const ax = G.xL + hy * G.len;
    let root, dir;
    if (mode === 'top') {
      root = V3(ax, G.cy + G.r - 0.005, d.z); dir = V3(0, 1, 0);
    } else if (mode === 'bottom') {
      root = V3(ax, G.cy - G.r + 0.005, d.z); dir = V3(0, -1, 0);
    } else if (mode === 'end') {
      root = V3(G.tipR - 0.005, G.cy, d.z); dir = V3(1, 0, 0);
    } else {
      // 侧向：绕 X 轴方位角，0°=+Z（朝前），90°=+Y（朝上）
      const ang = (+nz.ang || 0) * PI / 180;
      root = V3(ax, G.cy + Math.sin(ang) * G.r * 0.97, d.z + Math.cos(ang) * G.r * 0.97);
      dir = V3(0, Math.sin(ang), Math.cos(ang));
    }
    return { p: root, dir: dir, r: Math.max(0.02, Math.min(0.45, (+nz.dn || 0.1) / 2)),
      len: Math.max(0.06, Math.min(0.8, +nz.len || 0.28)), pad: mode === 'side' };
  }

  /* ---- vesselLabel / vesselHLabel（原 pf-app.js:3517-3569） ---- */
  // 罐体铭牌：参考图是沿筒身竖排的黑色大字，用透明贴片贴在筒体外表面
  function vesselLabel(g, d, G, r, cy) {
    const txt = d.tag || 'F-1D844 × 22PN7.48MPa';
    const c = document.createElement('canvas');
    c.width = 256; c.height = 1024;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.save();
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate(PI / 2);
    ctx.font = '700 66px "Microsoft YaHei", Arial, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#1B2024';
    ctx.fillText(txt, 0, 0);
    ctx.restore();
    const tex = new T.CanvasTexture(c);
    if (T.sRGBEncoding) tex.encoding = T.sRGBEncoding;
    tex.needsUpdate = true;
    const mat = new T.MeshStandardMaterial({ map: tex, transparent: true, depthWrite: false,
      roughness: 0.78, metalness: 0, side: T.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2 });
    mat.toneMapped = true;
    const label = new T.Mesh(new T.PlaneGeometry(0.34, G.h * 0.76), mat);
    const a = d.tagAngle == null ? 1.55 : +d.tagAngle;
    label.position.set(d.x + Math.cos(a) * (r + 0.008), cy, d.z + Math.sin(a) * (r + 0.008));
    label.rotation.y = PI / 2 - a;   // 平面法线朝外，贴在筒壁上
    label.userData.ownMaterial = true;
    g.add(label);
  }
  // 卧罐铭牌：横排黑字贴在筒身正前方侧面，用透明贴片（与立式共用 tag 字段）
  function vesselHLabel(g, d, G) {
    const txt = d.tag || '';
    if (!txt) return;
    const c = document.createElement('canvas');
    c.width = 1024; c.height = 128;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.font = '700 74px "Microsoft YaHei", Arial, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#1B2024';
    ctx.fillText(txt, c.width / 2, c.height / 2);
    const tex = new T.CanvasTexture(c);
    if (T.sRGBEncoding) tex.encoding = T.sRGBEncoding;
    tex.needsUpdate = true;
    const mat = new T.MeshStandardMaterial({ map: tex, transparent: true, depthWrite: false,
      roughness: 0.78, metalness: 0, side: T.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2 });
    mat.toneMapped = true;
    const label = new T.Mesh(new T.PlaneGeometry(Math.min(G.len * 0.62, 1.9), 0.24), mat);
    label.position.set(d.x, G.cy - G.r * 0.34, d.z + G.r + 0.01);
    label.userData.ownMaterial = true;
    g.add(label);
  }

  /* ---- mkCapRedPlate / mkCapPlateTex（原 pf-app.js:4242-4284） ---- */
  // 红色铭牌贴图（锁环式：红底白字，照片里为铆钉小铝牌刷红漆）
  function mkCapRedPlate(title, sub) {
    const c = document.createElement('canvas'); c.width = 320; c.height = 200;
    const x2 = c.getContext('2d');
    x2.fillStyle = '#C41E18'; x2.fillRect(0, 0, 320, 200);
    x2.strokeStyle = '#C9433A'; x2.lineWidth = 8; x2.strokeRect(5, 5, 310, 190);
    // 右侧禁止标志（白圈 + 斜杠）
    x2.strokeStyle = '#F3EDE6'; x2.lineWidth = 11;
    x2.beginPath(); x2.arc(262, 58, 30, 0, Math.PI * 2); x2.stroke();
    x2.beginPath(); x2.moveTo(240, 36); x2.lineTo(284, 80); x2.stroke();
    x2.fillStyle = '#F3EDE6'; x2.textAlign = 'center'; x2.textBaseline = 'middle';
    x2.font = '700 42px "Microsoft YaHei",Arial';
    x2.fillText(title.slice(0, 3), 118, 66);
    x2.fillText(title.slice(3), 118, 118);
    x2.font = '400 26px "Microsoft YaHei",Arial';
    x2.fillText(sub, 150, 168);
    const t = new T.CanvasTexture(c);
    if (T.sRGBEncoding) t.encoding = T.sRGBEncoding;
    t.anisotropy = 4; t.needsUpdate = true;
    return t;
  }
  // 快开盲板铭牌贴图（两种型式共用）
  function mkCapPlateTex(title, sub) {
    const c = document.createElement('canvas'); c.width = 320; c.height = 220;
    const x2 = c.getContext('2d');
    x2.fillStyle = '#B9BDBC'; x2.fillRect(0, 0, 320, 220);
    x2.strokeStyle = '#7E8483'; x2.lineWidth = 6; x2.strokeRect(4, 4, 312, 212);
    x2.fillStyle = '#20262A'; x2.textAlign = 'center'; x2.textBaseline = 'middle';
    x2.font = '700 34px "Microsoft YaHei",Arial';
    x2.fillText(title, 160, 42);
    x2.font = '400 19px "Microsoft YaHei",Arial';
    x2.fillText(sub, 160, 82);
    x2.fillStyle = '#3B4247'; x2.fillRect(40, 102, 240, 2);
    x2.font = '400 17px "Microsoft YaHei",Arial';
    x2.fillText('PN2.5MPa    设计温度 80℃', 160, 128);
    x2.fillText('介质 天然气    2019-0612', 160, 158);
    x2.font = '400 15px "Microsoft YaHei",Arial';
    x2.fillText('沧州 · 石化设备', 160, 188);
    const t = new T.CanvasTexture(c);
    if (T.sRGBEncoding) t.encoding = T.sRGBEncoding;
    t.anisotropy = 4; t.needsUpdate = true;
    return t;
  }

  /* ---- roundedPlateGeo（原 pf-app.js:4329-4348） ---- */
  function roundedPlateGeo(w, d, thick, r) {
    const hw = w / 2, hd = d / 2;
    const sh = new T.Shape();
    sh.moveTo(-hw + r, -hd);
    sh.lineTo(hw - r, -hd);
    sh.quadraticCurveTo(hw, -hd, hw, -hd + r);
    sh.lineTo(hw, hd - r);
    sh.quadraticCurveTo(hw, hd, hw - r, hd);
    sh.lineTo(-hw + r, hd);
    sh.quadraticCurveTo(-hw, hd, -hw, hd - r);
    sh.lineTo(-hw, -hd + r);
    sh.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
    sh.closePath();
    const geo = new T.ExtrudeGeometry(sh, {
      depth: thick, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.003,
      bevelSegments: 2, curveSegments: 12
    });
    geo.rotateX(-PI / 2);
    return geo;
  }

  /* ---- 导出（pf-app.js 顶部同名绑定） ---- */
  window.PF_PARTS.geoVessel = {
    vesselVGeom: vesselVGeom,
    vesselVSurfacePoint: vesselVSurfacePoint,
    vesselVOutsideFactor: vesselVOutsideFactor,
    devYaw: devYaw,
    devLocalP: devLocalP,
    devWorldP: devWorldP,
    devWorldD: devWorldD,
    manualNozzleSpecV: manualNozzleSpecV,
    vesselHGeom: vesselHGeom,
    vesselHSurfacePoint: vesselHSurfacePoint,
    vesselHOutsideFactor: vesselHOutsideFactor,
    manualNozzleSpecH: manualNozzleSpecH,
    vesselLabel: vesselLabel,
    vesselHLabel: vesselHLabel,
    mkCapRedPlate: mkCapRedPlate,
    mkCapPlateTex: mkCapPlateTex,
    roundedPlateGeo: roundedPlateGeo
  };
})();
