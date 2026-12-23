/* ============================================================
   js/state/map-engine.js — 宿主总览取景纯计算（零依赖纯 JS）
   依赖 js/state/camera-motion.js（同挂 window.DT_STATE）；加载顺序见 index.html 启动控制器（js/app.js 之前）。
   ============================================================ */
(function (root) {
  'use strict';

  var CAM = root.DT_STATE && root.DT_STATE.CameraMotion;
  if (!CAM) throw new Error('CameraMotion 未加载（js/state/map-engine.js 需在 js/state/camera-motion.js 之后加载）');

  var HALF_W_MULTI = 28 + 132;

  // opts: { safeL, safeR, safeT, safeB, W, H, toView(lx,ly), localScale(lx,ly), minZoom, maxZoom }
  function computeOverview(stations, opts) {
    if (!stations || !stations.length) return null;
    var minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (var i = 0; i < stations.length; i++) {
      var s = stations[i];
      if (s.lon < minLon) minLon = s.lon;
      if (s.lon > maxLon) maxLon = s.lon;
      if (s.lat < minLat) minLat = s.lat;
      if (s.lat > maxLat) maxLat = s.lat;
    }
    var W = opts.W, H = opts.H;
    var safeL = opts.safeL, safeR = opts.safeR, safeT = opts.safeT, safeB = opts.safeB;
    var toView = opts.toView;
    var localScale = opts.localScale;
    var minZoom = opts.minZoom == null ? 7.2 : opts.minZoom;
    var maxZoom = opts.maxZoom == null ? 12 : opts.maxZoom;

    // 平面近似初值
    var lonSpan = Math.max(0.25, maxLon - minLon);
    var zx = Math.log2((safeR - safeL) / (CAM.TILE * lonSpan / 360));
    var dy0 = CAM.lat2y(minLat, 0) - CAM.lat2y(maxLat, 0);
    var zy = Math.log2((safeB - safeT) / dy0);
    var zoom = CAM.clamp(Math.min(zx, zy), minZoom, maxZoom);
    var midLon = (minLon + maxLon) / 2;
    var midY = (CAM.lat2y(minLat, 0) + CAM.lat2y(maxLat, 0)) / 2;
    var lon = midLon, lat = CAM.y2lat(midY, 0);

    // 数值迭代：按倾斜后的真实屏幕位置校正缩放与中心（站点只有个位数，成本可忽略）
    for (var iter = 0; iter < 8; iter++) {
      // 按当前 zoom 投影并按屏幕距离聚类（与 drawStations 的 80px 簇阈值一致），占位按簇计算
      var pts = stations.map(function (st) {
        var lx = CAM.lon2x(st.lon, zoom) - CAM.lon2x(lon, zoom) + W / 2;
        var ly = CAM.lat2y(st.lat, zoom) - CAM.lat2y(lat, zoom) + H / 2;
        var sv = toView(lx, ly);
        return { lx: lx, ly: ly, vx: sv.x, vy: sv.y };
      });
      var cls = [];
      pts.forEach(function (pt) {
        var c = null;
        for (var k = 0; k < cls.length; k++) {
          if (Math.hypot(cls[k].vx - pt.vx, cls[k].vy - pt.vy) < 80) { c = cls[k]; break; }
        }
        if (!c) { c = { vx: 0, vy: 0, lx: 0, ly: 0, n: 0 }; cls.push(c); }
        c.vx = (c.vx * c.n + pt.vx) / (c.n + 1);
        c.vy = (c.vy * c.n + pt.vy) / (c.n + 1);
        c.lx = (c.lx * c.n + pt.lx) / (c.n + 1);
        c.ly = (c.ly * c.n + pt.ly) / (c.n + 1);
        c.n++;
      });
      var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, kxSum = 0, kySum = 0;
      cls.forEach(function (c) {
        var p = { x: c.vx, y: c.vy };
        var k = localScale(c.lx, c.ly);
        var bx0, bx1, by0, by1;
        // 标注层不参与透视：名牌尺寸为固定屏幕像素，占位直接在屏幕坐标上加减
        if (c.n > 1) {
          bx0 = p.x - HALF_W_MULTI; bx1 = p.x + HALF_W_MULTI;
          by0 = p.y - 60; by1 = p.y + 26;
        } else {
          bx0 = p.x - 70; bx1 = p.x + 70;
          by0 = p.y - 64; by1 = p.y + 26;
        }
        if (bx0 < x0) x0 = bx0;
        if (bx1 > x1) x1 = bx1;
        if (by0 < y0) y0 = by0;
        if (by1 > y1) y1 = by1;
        kxSum += k.x; kySum += k.y;
      });
      var kxAvg = kxSum / cls.length, kyAvg = kySum / cls.length;
      var kScale = Math.min((safeR - safeL) / Math.max(1, x1 - x0), (safeB - safeT) / Math.max(1, y1 - y0));
      var bcx = (x0 + x1) / 2, bcy = (y0 + y1) / 2;
      var scx = (safeL + safeR) / 2, scy = (safeT + safeB) / 2;
      // 平移视图中心，让站点包围盒居中到安全区；屏幕位移换算成画布逻辑位移
      var dxLogic = (bcx - scx) / kxAvg, dyLogic = (bcy - scy) / kyAvg;
      lon = CAM.x2lon(CAM.lon2x(lon, zoom) + dxLogic, zoom);
      lat = CAM.y2lat(CAM.lat2y(lat, zoom) + dyLogic, zoom);
      zoom = CAM.clamp(zoom + Math.log2(kScale), minZoom, maxZoom);
      if (Math.abs(kScale - 1) < 0.004 && Math.abs(bcx - scx) < 1 && Math.abs(bcy - scy) < 1) break;
    }
    return { lon: lon, lat: lat, zoom: zoom };
  }

  root.DT_STATE = root.DT_STATE || {};
  root.DT_STATE.MapEngine = {
    VERSION: 1,
    HALF_W_MULTI: HALF_W_MULTI,
    computeOverview: computeOverview
  };
})(typeof window !== 'undefined' ? window : globalThis);
