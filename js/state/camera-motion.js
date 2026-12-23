/* ============================================================
   js/state/camera-motion.js — 宿主地图投影与镜头运动纯函数（零依赖纯 JS）
   导出挂在 window.DT_STATE.CameraMotion；加载顺序见 index.html 启动控制器（js/app.js 之前）。
   ============================================================ */
(function (root) {
  'use strict';

  var TILE = 256;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lon2x(lon, z) { return (lon + 180) / 360 * TILE * Math.pow(2, z); }
  function lat2y(lat, z) {
    var s = Math.sin(lat * Math.PI / 180);
    return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * Math.pow(2, z);
  }
  function x2lon(x, z) { return x / (TILE * Math.pow(2, z)) * 360 - 180; }
  function y2lat(y, z) {
    var n = Math.PI - 2 * Math.PI * y / (TILE * Math.pow(2, z));
    return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }
  function project(lon, lat, z) { return { x: lon2x(lon, z), y: lat2y(lat, z) }; }

  function boundsOf(stations, padRatio) {
    if (!stations || !stations.length) return null;
    var minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (var i = 0; i < stations.length; i++) {
      var s = stations[i];
      if (s.lon < minLon) minLon = s.lon;
      if (s.lon > maxLon) maxLon = s.lon;
      if (s.lat < minLat) minLat = s.lat;
      if (s.lat > maxLat) maxLat = s.lat;
    }
    var pad = padRatio == null ? 0.02 : padRatio;
    var padLon = (maxLon - minLon) * pad;
    var padLat = (maxLat - minLat) * pad;
    return {
      loLon: minLon - padLon, hiLon: maxLon + padLon,
      loLat: minLat - padLat, hiLat: maxLat + padLat
    };
  }

  function clampGeo(lon, lat, bounds) {
    if (!bounds) return { lon: lon, lat: lat };
    return {
      lon: clamp(lon, bounds.loLon, bounds.hiLon),
      lat: clamp(lat, bounds.loLat, bounds.hiLat)
    };
  }

  function panGeo(lon, lat, zoom, dx, dy, bounds) {
    var c = project(lon, lat, zoom);
    c.x -= dx; c.y -= dy;
    return clampGeo(x2lon(c.x, zoom), y2lat(c.y, zoom), bounds);
  }

  // 将地理锚点固定在画布 (mx, my)：缩放时保持光标/捏合中心下的地理点不动
  function anchorGeo(geo, zoom, mx, my, W, H, bounds) {
    var p = project(geo.lon, geo.lat, zoom);
    return clampGeo(
      x2lon(p.x - (mx - W / 2), zoom),
      y2lat(p.y - (my - H / 2), zoom),
      bounds
    );
  }

  root.DT_STATE = root.DT_STATE || {};
  root.DT_STATE.CameraMotion = {
    VERSION: 1,
    TILE: TILE,
    clamp: clamp,
    lon2x: lon2x,
    lat2y: lat2y,
    x2lon: x2lon,
    y2lat: y2lat,
    project: project,
    boundsOf: boundsOf,
    clampGeo: clampGeo,
    panGeo: panGeo,
    anchorGeo: anchorGeo
  };
})(typeof window !== 'undefined' ? window : globalThis);
