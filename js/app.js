(function () {
  'use strict';

  /* ======================= 数据 ======================= */
  var STATIONS = GAS_DATA.stations;
  var LINKS = GAS_DATA.links;
  var DETAILS = {};
  STATIONS.forEach(function (s) { DETAILS[s.id] = s; });

  /* ---------------- 宿主导航状态机（P0.1，js/state/map-nav.js） ----------------
     「地图总览 ↔ 站场详情」的 phase 与 epoch 由纯状态机唯一拥有：epoch 即 detailSeq，
     过期定时器/回执凭 epoch 失效；副作用（俯冲/打开详情/返回/清场）仍由入口函数按迁移结果执行。 */
  // 底图瓦片调度核心（P0.2 / T-1，js/tiles/scheduler.js）：选层 / 可见集 / 父级垫底 / 预取 / 淘汰 / 并发队列
  // 默认启用；?tileScheduler=0 回退到内联旧实现一版以便定位视觉回归。
  var TILE_NS = (typeof window !== 'undefined' && window.DT_TILES) || null;
  var TileSched = (TILE_NS && TILE_NS.TileScheduler) || null;
  var tileSchedOn = !!(TileSched && !/[?&]tileScheduler=0/.test(location.search));
  var NAV_NS = (typeof window !== 'undefined' && window.DT_STATE) || null;
  var MapNav = NAV_NS ? NAV_NS.MapNav : null;
  var navMachine = MapNav ? MapNav.create() : null;
  var DataSnap = NAV_NS ? NAV_NS.DataSnapshot : null;
  var dataRevision = 0;
  function navState() { return navMachine ? navMachine.getState() : null; }
  function navSend(ev) {
    if (!navMachine) return null;
    var res = navMachine.dispatch(ev);
    if (res && res.state && res.state.epoch !== detailSeq) detailSeq = res.state.epoch;
    return res;
  }
  var MONO_FONT = '12px "JetBrains Mono", "Cascadia Mono", Consolas, monospace';
  var LABEL_FONT = '600 15px "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif';
  var ST_COLOR = { normal: '#37c08a', alarm: '#e5615c' };
  function hexA(hex, a) {
    var n = parseInt(hex.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  // 占位符：客户尚未确定要展示的指标内容，运行数值统一以占位符呈现（站场名称/编号/类型等为项目真实数据）
  var PH = '—';
  var EQUIP = [
    ['过滤分离器', '2 台'], ['计量橇', '1 套'], ['调压阀组', '2 组'], ['清管球筒', '1 座']
  ];

  /* ======================= 工具 ======================= */
  function $(s, el) { return (el || document).querySelector(s); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeInOut(t) { return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function hashStr(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function rng(seed) {
    var s = seed >>> 0;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }

  /* ======================= 地图数学 ======================= */
  var TILE = 256;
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

  var canvas = $('#mapCanvas');
  var ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';   // 底图/矢量缩放采样质量（行业标准做法，减轻二次采样发虚）
  // POI 标注层：独立于透视变换的 2D 画布，站点标记与名牌始终正对屏幕
  var ocv = $('#overlayCanvas');
  var octx = ocv.getContext('2d');
  var ODPR = 1;
  var mapView = $('#mapView');
  var canvasOX = 0, canvasOY = 0;   // 画布视口在工作区中的左上角（client 坐标），桌面布局下地图不再贴 (0,0)
  var W = 0, H = 0, DPR = 1;
  var view = { lon: 108.0, lat: 30.86, zoom: 7.6 };
  // 离线包只保留 z12 / z15 两个层级，缩放下限在 init 里按总览范围收紧
  var ZMIN = 9.2, ZMAX = 15;
  var detailOpen = false, currentStation = null;
  var hoverId = null, activeId = null;
  var stationScreen = new Map();   // id -> {x,y,tx,ty}
  // 只读调试钩子：供自动化验收采样俯冲轨迹，不影响页面行为
  window.__mapDbg = function (id) {
    var p = stationScreen.get(id);
    return { sx: p ? (p.lx != null ? p.lx : p.x) : null, sy: p ? (p.ly != null ? p.ly : p.y) : null, cx: W / 2, cy: H / 2,
             lon: view.lon, lat: view.lat, zoom: view.zoom, diving: mapView.classList.contains('diving'),
             hillOk: hillOk, hillTiles: hillTiles.size, hillOn: hillOn,
             tileOk: tileOk, tileFail: tileFail, tiles: tiles.size,
             baseZoom: baseZoom, baseLon: baseLon, baseLat: baseLat, baseDirty: baseDirty,
             baseSize: baseCv ? baseCv.width + 'x' + baseCv.height : null };
  };
  var anim = null;
  var animTarget = null;   // animateTo 的目标镜头（绘制层据此判断是否正在拉远，途中不请求新瓦片）
  var introTimer = 0;   // 开场总览动画定时器：用户提前操作时取消，避免和缩放/拖拽打架
  var bootHold = false; // 启动预加载期间挂起渲染循环，加载界面淡出后再画首帧
  var drag = { on: false, x: 0, y: 0, moved: 0 };

  /* ---------- 性能采样：FPS / 绘制耗时 / 瓦片缓存 / 内存 ---------- */
  var perf = { fps: 0, ms: 0, last: 0, hudOn: false, hudAt: 0 };
  function perfSnapshot() {
    var mem = null;
    try { if (window.performance && performance.memory) mem = +(performance.memory.usedJSHeapSize / 1048576).toFixed(1); } catch (e) {}
    var byZoom = {};
    tiles.forEach(function (t, k) { var z = k.split('/')[0]; byZoom[z] = (byZoom[z] || 0) + 1; });
    return {
      fps: +perf.fps.toFixed(1), ms: +perf.ms.toFixed(2), tiles: tiles.size, hillTiles: hillTiles.size, tileByZoom: byZoom,
      zoom: +view.zoom.toFixed(2), w: W, h: H, dpr: DPR, memMB: mem,
      tilted: tilted, detail: detailOpen, station: currentStation ? currentStation.id : null
    };
  }
  window.__dtPerf = perfSnapshot;
  function renderPerfHud(now) {
    if (!perf.hudOn || now - perf.hudAt < 450) return;
    perf.hudAt = now;
    var el = $('#perfHud');
    if (!el) return;
    var d = perfSnapshot();
    el.innerHTML =
      '<div class="ph-row"><span>FPS</span><b class="' + (d.fps >= 50 ? 'good' : d.fps >= 30 ? 'mid' : 'bad') + '">' + d.fps.toFixed(0) + '</b></div>' +
      '<div class="ph-row"><span>绘制耗时</span><b>' + d.ms.toFixed(1) + ' ms</b></div>' +
      '<div class="ph-row"><span>瓦片缓存</span><b>' + d.tiles + '</b></div>' +
      '<div class="ph-row"><span>高程瓦片</span><b>' + d.hillTiles + '</b></div>' +
      '<div class="ph-row"><span>画布</span><b>' + d.w + '×' + d.h + '@' + d.dpr + 'x</b></div>' +
      '<div class="ph-row"><span>缩放级别</span><b>' + d.zoom.toFixed(2) + '</b></div>' +
      (d.memMB != null ? '<div class="ph-row"><span>JS 堆内存</span><b>' + d.memMB + ' MB</b></div>' : '');
  }
  function togglePerfHud(force) {
    perf.hudOn = typeof force === 'boolean' ? force : !perf.hudOn;
    var el = $('#perfHud');
    if (el) el.classList.toggle('on', perf.hudOn);
    perf.hudAt = 0;
    return perf.hudOn;
  }

  /* ---------- 2.5D 倾斜沙盘：屏幕坐标 ↔ 画布平面坐标 ----------
     画布被 CSS perspective + rotateX 倾斜，鼠标事件给的 clientX/Y 是屏幕坐标，
     必须逆变换回画布平面坐标，命中/拖拽/缩放才和视觉一致。 */
  var tilted = false;
  var TILT_P = 1250, TILT_DEG = 32, TILT_SCALE = 1.42, TILT_OY = 0.44;
  var _ts = Math.sin(TILT_DEG * Math.PI / 180), _tc = Math.cos(TILT_DEG * Math.PI / 180);
  // 倾斜沙盘经 CSS perspective + rotateX + scale 合成：视口下缘离透视原点最远、放大率最大。
  // 画布分辨率与瓦片层级都按这个最大放大率补偿（等效 WebGL 地图按设备像素渲染的思路），
  // 否则 canvas 位图被合成器拉伸，底图与 canvas 内文字都会发虚。
  function tiltMaxScale() {
    if (!tilted) return 1;
    var dy = H * (1 - TILT_OY);
    var z = TILT_SCALE * dy * _ts;
    return TILT_SCALE * (TILT_P / Math.max(1, TILT_P - z));
  }
  // 屏幕(client) -> 画布平面坐标。CSS: perspective(P) + rotateX(θ) + scale(k)，
  // transform-origin 与 perspective-origin 同为 (W/2, H*0.44)。解析逆变换严格解：
  //   dy = A*P / (k*(A*sinθ + P*cosθ)),  A = sy-py
  //   f  = P/(P - k*dy*sinθ),            dx = (sx-px)/(k*f)
  function clientToCanvas(clientX, clientY) {
    var lx = clientX - canvasOX, ly = clientY - canvasOY;
    if (!tilted) return { x: lx, y: ly };
    var px = W / 2, py = H * TILT_OY;
    var A = ly - py;
    var dy = A * TILT_P / (TILT_SCALE * (A * _ts + TILT_P * _tc));
    var Z = TILT_SCALE * dy * _ts;
    var f = TILT_P / (TILT_P - Z);
    var dx = (lx - px) / (TILT_SCALE * f);
    return { x: px + dx, y: py + dy };
  }
  // 画布平面坐标 -> 屏幕(client)，用于诊断校验逆变换正确性
  function canvasToClient(x, y) {
    if (!tilted) return { x: canvasOX + x, y: canvasOY + y };
    var px = W / 2, py = H * TILT_OY;
    var dx = x - px, dy = y - py;
    var X = px + TILT_SCALE * dx, Y = py + TILT_SCALE * dy * _tc;
    var Z = TILT_SCALE * dy * _ts;
    var f = TILT_P / (TILT_P - Z);
    return { x: canvasOX + px + (X - px) * f, y: canvasOY + py + (Y - py) * f };
  }
  // 画布逻辑坐标 -> mapView 内屏幕坐标（含 2.5D 倾斜 CSS 透视）
  function logicalToView(x, y) {
    var c = canvasToClient(x, y);
    return { x: c.x - canvasOX, y: c.y - canvasOY };
  }
  // 供自动化验收：给定站点 id，返回其在屏幕上的可点击坐标
  window.__tiltSiteScreen = function (id) {
    var p = stationScreen.get(id);
    if (!p) return null;
    var lx = p.lx != null ? p.lx : p.x, ly = p.ly != null ? p.ly : p.y;
    var sc = canvasToClient(lx, ly);
    return { canvas: { x: lx, y: ly }, screen: sc };
  };
  window.__tiltDbg = function () {
    var pts = [[100, 100], [W / 2, H / 2], [W - 100, H - 80], [200, H - 100], [W - 150, 120]];
    return {
      tilted: tilted, P: TILT_P, deg: TILT_DEG, scale: TILT_SCALE,
      roundtrip: pts.map(function (pt) {
        var sc = canvasToClient(pt[0], pt[1]);
        var back = clientToCanvas(sc.x, sc.y);
        return { in: pt.map(Math.round), err: +Math.hypot(back.x - pt[0], back.y - pt[1]).toFixed(2) };
      })
    };
  };

  function project(lon, lat, z) { return { x: lon2x(lon, z), y: lat2y(lat, z) }; }
  // 中心投影每帧只算一次：toScreen 每帧会被站点/管网/底图调用上百次
  var _pc = { lon: NaN, lat: NaN, zoom: NaN, W: 0, H: 0, x: 0, y: 0 };
  function centerProj() {
    if (_pc.lon !== view.lon || _pc.lat !== view.lat || _pc.zoom !== view.zoom || _pc.W !== W || _pc.H !== H) {
      _pc.x = lon2x(view.lon, view.zoom); _pc.y = lat2y(view.lat, view.zoom);
      _pc.lon = view.lon; _pc.lat = view.lat; _pc.zoom = view.zoom; _pc.W = W; _pc.H = H;
    }
    return _pc;
  }
  function toScreen(lon, lat) {
    var c = centerProj();
    return { x: lon2x(lon, view.zoom) - c.x + W / 2, y: lat2y(lat, view.zoom) - c.y + H / 2 };
  }
  function screenToGeo(x, y) {
    var c = project(view.lon, view.lat, view.zoom);
    var wx = c.x + (x - W / 2);
    var wy = c.y + (y - H / 2);
    return { lon: x2lon(wx, view.zoom), lat: y2lat(wy, view.zoom) };
  }
  // 总览取景：按当前画面尺寸自适应镜头（左右让开停靠面板、上方让开提示条、下方让开工具条），
  // 并把 2.5D 倾斜沙盘的 CSS 透视变换算进去，确保所有站点的标记与上方标签牌都落在可见安全区内。
  function overviewView() {
    if (!STATIONS.length) return { lon: view.lon, lat: view.lat, zoom: view.zoom };
    var lons = STATIONS.map(function (s) { return s.lon; });
    var lats = STATIONS.map(function (s) { return s.lat; });
    var minLon = Math.min.apply(null, lons), maxLon = Math.max.apply(null, lons);
    var minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats);
    // 安全区（mapView 内屏幕坐标）
    var cs = getComputedStyle(document.documentElement);
    var sideW = parseFloat(cs.getPropertyValue('--side-w')) || 292;
    var inspW = parseFloat(cs.getPropertyValue('--insp-w')) || 326;
    // 面板收起后不再预留其宽度，总览站点可居中铺满可用画面
    var sideOpen = !(document.getElementById('side') || { classList: { contains: function () { return false; } } }).classList.contains('collapsed');
    var inspOpen = !(document.getElementById('inspector') || { classList: { contains: function () { return false; } } }).classList.contains('collapsed');
    var padL = sideOpen ? (W > 900 ? Math.max(340, sideW + 48) : 60) : 72;
    var padR = inspOpen ? (W > 900 ? Math.max(340, inspW + 48) : 60) : 72;
    var safeL = padL, safeR = Math.max(padL + 160, W - padR);
    // 工作区铺满全屏、标题栏悬浮其上：顶部安全线要再让出标题栏高度
    var headH = parseFloat(cs.getPropertyValue('--head-h')) || 80;
    var safeT = 132 + headH, safeB = Math.max(safeT + 120, H - 100);
    // 名牌占位（屏幕像素，标注层不参与透视）：
    // 单站 = 标记正上方名牌（半宽 70、上方 64、下方 26）；
    // 多站簇 = 徽标左右各一枚名牌（GAP 28 + 最大名牌宽约 132）
    var HALF_W_MULTI = 28 + 132;

    // 画布逻辑坐标 -> mapView 内屏幕坐标（含倾斜 CSS 透视）
    function toView(lx, ly) {
      var c = canvasToClient(lx, ly);
      return { x: c.x - canvasOX, y: c.y - canvasOY };
    }
    // 1 逻辑像素在屏幕上的水平/垂直尺寸（倾斜透视下随 y 变化）
    function localScale(lx, ly) {
      var p0 = toView(lx, ly), px = toView(lx + 1, ly), py = toView(lx, ly + 1);
      var kx = px.x - p0.x, ky = py.y - p0.y;
      return { x: (isFinite(kx) && kx > 0.01) ? kx : 1, y: (isFinite(ky) && ky > 0.01) ? ky : 1 };
    }

    // 平面近似初值
    var lonSpan = Math.max(0.25, maxLon - minLon);
    var zx = Math.log2((safeR - safeL) / (TILE * lonSpan / 360));
    var dy0 = lat2y(minLat, 0) - lat2y(maxLat, 0);
    var zy = Math.log2((safeB - safeT) / dy0);
    var zoom = clamp(Math.min(zx, zy), 7.2, 12);
    var midLon = (minLon + maxLon) / 2;
    var midY = (lat2y(minLat, 0) + lat2y(maxLat, 0)) / 2;
    var lon = midLon, lat = y2lat(midY, 0);

    // 数值迭代：按倾斜后的真实屏幕位置校正缩放与中心（站点只有个位数，成本可忽略）
    for (var iter = 0; iter < 8; iter++) {
      // 按当前 zoom 投影并按屏幕距离聚类（与 drawStations 的 80px 簇阈值一致），占位按簇计算
      var pts = STATIONS.map(function (s) {
        var lx = lon2x(s.lon, zoom) - lon2x(lon, zoom) + W / 2;
        var ly = lat2y(s.lat, zoom) - lat2y(lat, zoom) + H / 2;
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
      lon = x2lon(lon2x(lon, zoom) + dxLogic, zoom);
      lat = y2lat(lat2y(lat, zoom) + dyLogic, zoom);
      zoom = clamp(zoom + Math.log2(kScale), 7.2, 12);
      if (Math.abs(kScale - 1) < 0.004 && Math.abs(bcx - scx) < 1 && Math.abs(bcy - scy) < 1) break;
    }
    return { lon: lon, lat: lat, zoom: zoom };
  }
  // 最近一次应用的总览镜头：窗口尺寸变化时据此判断用户是否仍在总览态
  var overviewApplied = { lon: 0, lat: 0, zoom: 0 };
  function isAtOverview() {
    return !detailOpen &&
      Math.abs(view.lon - overviewApplied.lon) < 0.02 &&
      Math.abs(view.lat - overviewApplied.lat) < 0.02 &&
      Math.abs(view.zoom - overviewApplied.zoom) < 0.3;
  }
  // 按当前画面重新取景（总览态专用）：animated=false 用于窗口尺寸变化时立即贴合
  function refitOverview(animated, dur) {
    var ov = overviewView();
    ZMIN = Math.max(7.2, Math.min(8.2, ov.zoom - 0.8));
    var z = Math.max(ZMIN, ov.zoom);
    overviewApplied = { lon: ov.lon, lat: ov.lat, zoom: z };
    if (animated) {
      animateTo(ov.lon, ov.lat, z, dur || 420);
    } else {
      if (anim) { cancelAnimationFrame(anim); anim = null; }
      view.lon = ov.lon; view.lat = ov.lat; view.zoom = z;
      baseDirty = true; lastFrameDraw = 0;
    }
  }
  // 视口尺寸变化（窗口缩放 / 停靠面板显隐 / 分隔条拖拽）：重算画布与坐标原点；
  // 若用户仍在总览态，按新画面重新取景，保证站点不被裁切或压到面板下。
  function onViewportResize() {
    var r = mapView.getBoundingClientRect();
    if (Math.abs(r.width - W) <= 0.5 && Math.abs(r.height - H) <= 0.5 &&
      Math.abs(r.left - canvasOX) <= 0.5 && Math.abs(r.top - canvasOY) <= 0.5) return;
    var wasOverview = isAtOverview();
    resize();
    postViewerInsets();
    if (wasOverview) {
      cancelIntro();
      refitOverview(false);
    }
  }

  var chromeRefitRaf = 0;
  // 面板显隐 / 分隔条拖拽只改变安全区，不改变 mapView 尺寸；总览态下按新安全区重新取景
  function onChromeLayoutChange() {
    if (chromeRefitRaf) return;
    chromeRefitRaf = requestAnimationFrame(function () {
      chromeRefitRaf = 0;
      if (!detailOpen && isAtOverview()) {
        cancelIntro();
        refitOverview(false);
      }
    });
  }

  /* ======================= 底图瓦片 ======================= */
  var tiles = new Map();
  var tileOk = 0, tileFail = 0, remoteFail = 0;
  // 预热/预取瓦片统一走调度队列（并发 6），可视区绘制请求保持即时；避免进站瞬间突发上百后台请求，同时不拖慢当前画面补图
  var tileQueue = (tileSchedOn ? TileSched.createRequestQueue({ concurrency: 6 }) : null);
  var tileReqSeq = 0;
  // 瓦片只有两层：z12（总览 + 俯冲）、z15（站点特写）
  // 俯冲期间锁定 z12，全程不切层，避免层间切换的闪烁
  var diveZi = 0;
  var diveTarget = null;   // 俯冲目标站场：期间只允许请求其周边 z15 瓦片，避免沿途中间位置产生大量无效瓦片
  // 瓦片缓存：LRU 淘汰，且不淘汰当前画面正在用的瓦片
  var TILE_CACHE_MAX = 1400;
  var FAIL_CACHE_MAX = 320;   // 离线缺图（404）的失败条目单独限额，不挤占正常瓦片配额
  var failCached = 0;
  var visKeys = new Set();
  var TILE_BASE = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/';
  var LOCAL_TILE_BASE = 'tiles/';
  // 离线优先：断网或 ?offline=1 时不请求远程瓦片；file:// 直接打开时优先读本地瓦片包
  // 交付版默认纯离线：只读取本地瓦片包；显式 ?online=1 才允许补拉远程影像
  var netAllowed = /[?&]online=1/.test(location.search) && location.protocol !== 'file:';
  var localFirst = true;
  var netDead = !netAllowed;
  setTimeout(checkOffline, 0);
  function evictTiles() {
    if (tileSchedOn) {
      // P0.2：淘汰决策交给纯调度核心 planEvict（失败条目独立限额 + 在线过期允许重试 + LRU 淘汰非 pinned）
      var entries = [];
      tiles.forEach(function (t, k) { entries.push({ key: k, fail: !!(t && t.fail), failT: (t && t.failT) || 0 }); });
      var plan = TileSched.planEvict({ entries: entries, max: TILE_CACHE_MAX, failMax: FAIL_CACHE_MAX,
        visKeys: visKeys, netDead: netDead, now: performance.now(), failRetryMs: 15000 });
      for (var pi = 0; pi < plan.remove.length; pi++) {
        var rk = plan.remove[pi];
        var rt = tiles.get(rk);
        if (rt && rt.fail) failCached--;
        tiles.delete(rk);
      }
      return;
    }
    // 1) 失败条目（离线缺图，永不重试）超限时先清，避免它们占满配额把正常瓦片挤出去
    if (failCached > FAIL_CACHE_MAX) {
      var itf = tiles.keys();
      for (var rf = itf.next(); !rf.done && failCached > FAIL_CACHE_MAX; rf = itf.next()) {
        var ft = tiles.get(rf.value);
        if (ft && ft.fail) { tiles.delete(rf.value); failCached--; }
      }
    }
    // 2) 正常瓦片（就绪/在途）按 LRU 淘汰画面外的
    while (tiles.size - failCached > TILE_CACHE_MAX) {
      var victim = null;
      var it = tiles.keys();
      for (var r = it.next(); !r.done; r = it.next()) {
        var t = tiles.get(r.value);
        if (t && !t.fail && !visKeys.has(r.value)) { victim = r.value; break; }
      }
      if (!victim) return; // 画面上的瓦片已达上限，暂不强删
      // 不再置空在途图片的回调：否则被淘汰的瓦片永远停在 ok=false，
      // 外扩画布下请求量大，会导致整批瓦片加载后仍无法绘制。
      tiles.delete(victim);
    }
  }

  function getTile(z, x, y, silentWarm) {
    var key = z + '/' + x + '/' + y;
    var t = tiles.get(key);
    if (t) {
      if (t.fail) {
        // 离线时保持失败缓存（避免反复读缺失文件）；在线时允许 15s 后重试
        if (!netDead && performance.now() - t.failT > 15000) tiles.delete(key);
        else return t;
      } else {
        // 命中即刷新 LRU 顺序
        tiles.delete(key); tiles.set(key, t);
        return t;
      }
    }
    var local = LOCAL_TILE_BASE + z + '/' + y + '/' + x + '.jpg';
    var remote = TILE_BASE + z + '/' + y + '/' + x;
    var srcs = [];
    if (localFirst) srcs.push(local);
    if (!netDead) srcs.push(remote);
    if (!localFirst) srcs.push(local);
    if (!srcs.length) return null;

    t = { ok: false, fail: false, img: new Image() };
    var warmReq = !!silentWarm;
    try { t.img.decoding = 'async'; } catch (e) {}
    var si = 0, isRemote = false;
    // 队列任务：同一批请求受全局并发约束；load/error 终态释放队列槽位
    function startLoad(release, isAborted) {
      if (isAborted()) {
        if (!t.fail) { t.fail = true; t.failT = performance.now(); if (!warmReq) tileFail++; failCached++; checkOffline(); }
        release(); return;
      }
      var done = false;
      function finish() { if (done) return; done = true; release(); }
      function next() {
        if (isAborted() || si >= srcs.length) {
          if (!t.fail) { t.fail = true; t.failT = performance.now(); if (!warmReq) tileFail++; failCached++; checkOffline(); }
          finish(); return;
        }
        var src = srcs[si++];
        isRemote = src.indexOf('http') === 0;
        t.img.src = src;
      }
      // 先异步解码再标记就绪：drawImage 直接画未解码的图片会在主线程同步解码，
      // 一屏几十块瓦片首次上屏能卡出数秒长任务；decode() 在后台线程完成后再上屏。
      t.img.onload = function () {
        var mark = function () {
          if (t.ok) { finish(); return; }
          t.ok = true; t.t0 = performance.now(); tileOk++; checkOffline();
          finish();
        };
        if (t.img.decode) t.img.decode().then(mark, mark);
        else mark();
      };
      t.img.onerror = function () {
        if (isRemote) remoteFail++;
        next();
      };
      next();
    }
    if (tileQueue && warmReq) tileQueue.enqueue(key + '#' + (++tileReqSeq), startLoad);
    else startLoad(function () {}, function () { return false; });
    tiles.set(key, t);
    if (tiles.size > TILE_CACHE_MAX) evictTiles();
    return t;
  }

  /* ======================= 离线高程（山体阴影） ======================= */
  // 阴影瓦片由 tools/make_hillshade.py 预生成到 tiles/hill/{z}/{y}/{x}.png
  // 下垫数据：AWS Terrain Tiles（Terrarium 编码，SRTM 30m 公开高程）
  // 页面只做 drawImage 叠加，不读像素，file:// 直接打开也能用
  var HILL_BASE = 'tiles/hill/';
  var hillOn = true, hillAlpha = 0.6;
  var hillTiles = new Map(), hillVis = new Set(), hillOk = 0, HILL_CACHE_MAX = 400;
  // 站点尺度地形平缓，阴影再压暗影像就影响读图，这里按层级弱化
  function hillEffAlpha() { return view.zoom >= 13.2 ? hillAlpha * 0.5 : hillAlpha; }
  // 分层：远景 z9 → 中景 z10/z11 → 站点特写 z13，保证每屏 3~20 块瓦片
  // 站点层的判定要让整个视口都落在 z13 覆盖范围内，否则会出现粗细拼接的接缝
  function hillZoom() {
    if (diveZi) return 11;                 // 俯冲锁层，避免中途换层闪烁
    if (view.zoom >= 14.2) {
      for (var i = 0; i < STATIONS.length; i++) {
        if (Math.abs(STATIONS[i].lon - view.lon) < 0.06 &&
            Math.abs(STATIONS[i].lat - view.lat) < 0.05) return 13;
      }
    }
    if (view.zoom >= 11.6) return 11;
    if (view.zoom >= 10.2) return 10;
    return 9;
  }
  function getHill(z, x, y) {
    var key = z + '/' + x + '/' + y;
    var t = hillTiles.get(key);
    if (t) { hillTiles.delete(key); hillTiles.set(key, t); return t; }
    t = { ok: false, fail: false, img: new Image() };
    try { t.img.decoding = 'async'; } catch (e) {}
    t.img.onload = function () {
      var mark = function () { if (t.ok) return; t.ok = true; hillOk++; };
      if (t.img.decode) t.img.decode().then(mark, mark); else mark();
    };
    t.img.onerror = function () { t.fail = true; };
    t.img.src = HILL_BASE + z + '/' + y + '/' + x + '.png';
    hillTiles.set(key, t);
    return t;
  }
  // 绘制结束后再淘汰，避免把本帧正在加载的瓦片踢掉（否则会反复重新请求）
  function trimHill() {
    while (hillTiles.size > HILL_CACHE_MAX) {
      var it = hillTiles.keys(), r = it.next(), drop = null;
      while (!r.done) {
        if (!hillVis.has(r.value)) { drop = r.value; break; }
        r = it.next();
      }
      if (!drop) break;
      hillTiles.delete(drop);
    }
  }
  // 阴影画在卫星影像之上、矢量/本地底图之下
  function drawHill() {
    if (!hillOn) return;
    var hz = hillZoom();
    var s = Math.pow(2, view.zoom - hz);
    var c = project(view.lon, view.lat, hz);
    var left = c.x - (W / 2) / s, top = c.y - (H / 2) / s;
    var right = left + W / s, bottom = top + H / s;
    var x0 = Math.floor(left / TILE), x1 = Math.floor(right / TILE);
    var y0 = Math.floor(top / TILE), y1 = Math.floor(bottom / TILE);
    var n = Math.pow(2, hz);
    var vk = new Set();
    ctx.globalAlpha = hillEffAlpha();
    // 俯冲期间同样限制请求范围：只请求目标站点周边已预热的高程瓦片，其余用已缓存上级阴影垫底
    var diveHill = null, diveHillSkipAll = false;
    if (diveTarget) {
      if (view.zoom < 10.4) diveHillSkipAll = true;
      else {
        var hc = project(diveTarget.lon, diveTarget.lat, hz);
        diveHill = { x: hc.x / TILE, y: hc.y / TILE };
      }
    }
    for (var x = x0; x <= x1; x++) {
      for (var y = y0; y <= y1; y++) {
        if (y < 0 || y >= n) continue;
        var xx = ((x % n) + n) % n;
        var dx = (x * TILE - left) * s, dy = (y * TILE - top) * s, dw = TILE * s + 0.6;
        var hskip = diveHillSkipAll || (diveHill && (Math.abs(x - diveHill.x) > 4 || Math.abs(y - diveHill.y) > 3));
        var t = hskip ? null : getHill(hz, xx, y);
        if (t && t.ok) {
          vk.add(hz + '/' + xx + '/' + y);
          ctx.drawImage(t.img, dx, dy, dw, dw);
          continue;
        }
        // 该层缺失（站点之外的高倍视野）：用已缓存的上级阴影放大补位
        for (var k = 1; k <= 3; k++) {
          var az = hz - k;
          if (az < 8) break;
          var f = 1 << k, an = 1 << az;
          var ax = Math.floor(x / f), ay = Math.floor(y / f);
          if (ay < 0 || ay >= an) continue;
          var awx = ((ax % an) + an) % an;
          var ak = az + '/' + awx + '/' + ay;
          // 同上：补位只复用已缓存父级，不在这里发起新请求
          if (!hillTiles.has(ak)) continue;
          var at = hillTiles.get(ak);
          if (!at || !at.ok) continue;
          var sw = TILE / f;
          ctx.drawImage(at.img, (x - ax * f) * sw, (y - ay * f) * sw, sw, sw, dx, dy, dw, dw);
          vk.add(az + '/' + awx + '/' + ay);
          break;
        }
      }
    }
    hillVis = vk;
    trimHill();
    ctx.globalAlpha = 1;
  }
  function checkOffline() {
    // 远程瓦片连续失败说明网络不可用（部分环境 navigator.onLine 不可靠），直接转为离线
    if (!netDead && remoteFail > 8) netDead = true;
  }

  /* ======================= 绘制 ======================= */
  function resize() {
    var r = mapView.getBoundingClientRect();
    canvasOX = r.left; canvasOY = r.top;
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    // 行业标准做法：canvas backing store = CSS 尺寸 × devicePixelRatio × CSS 变换最大放大率，
    // style 尺寸保持 CSS 像素不变；再设像素总量上限，避免 2x/4K 屏倾斜态画布与离屏底图缓存过大。
    DPR = Math.min(3, (window.devicePixelRatio || 1) * tiltMaxScale());
    var maxPx = 6e6;
    if (W * H * DPR * DPR > maxPx) DPR = Math.sqrt(maxPx / (W * H));
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    // POI 标注层不参与 CSS 透视放大，只需按设备像素比设置分辨率
    ODPR = Math.min(2.5, Math.max(1.5, window.devicePixelRatio || 1));   // 1x 屏也按 1.5x 超采样，文字/描边更锐利
    ocv.width = Math.max(1, Math.round(W * ODPR));
    ocv.height = Math.max(1, Math.round(H * ODPR));
    ocv.style.width = W + 'px';
    ocv.style.height = H + 'px';
    // 尺寸或 DPR 变化后旧缓存失效，必须整块重绘
    baseDirty = true; baseCv = null;
    lastFrameDraw = 0;
  }

  function drawBase() {
    var g = ctx.createRadialGradient(W * 0.62, H * 0.4, 40, W * 0.62, H * 0.4, Math.max(W, H) * 0.9);
    g.addColorStop(0, '#0a1d2d');
    g.addColorStop(0.55, '#050f1a');
    g.addColorStop(1, '#02060b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // 经纬网
    var step = view.zoom >= 12 ? 0.02 : view.zoom >= 10.5 ? 0.05 : view.zoom >= 9.4 ? 0.1 : view.zoom >= 8.2 ? 0.25 : 0.5;
    var tl = screenToGeo(0, 0), br = screenToGeo(W, H);
    var lon0 = Math.floor(tl.lon / step) * step;
    var lat0 = Math.floor(br.lat / step) * step;
    ctx.lineWidth = 1;
    ctx.font = MONO_FONT;
    for (var lon = lon0; lon <= tl.lon + (br.lon - tl.lon) + step; lon += step) {
      var sx = toScreen(lon, view.lat).x;
      ctx.strokeStyle = 'rgba(110,155,180,.055)';
      ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, H); ctx.stroke();
      if (sx > 40 && sx < W - 20) {
        ctx.fillStyle = 'rgba(140,175,195,.22)';
        ctx.fillText(lon.toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0) + '°E', sx + 5, H - 8);
      }
    }
    for (var lat = lat0; lat <= tl.lat + step; lat += step) {
      var sy = toScreen(view.lon, lat).y;
      ctx.strokeStyle = 'rgba(110,155,180,.055)';
      ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(W, sy); ctx.stroke();
      if (sy > 76 && sy < H - 26) {
        ctx.fillStyle = 'rgba(140,175,195,.2)';
        ctx.fillText(lat.toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0) + '°N', 8, sy - 5);
      }
    }
  }

  /* ======================= 内置矢量底图（离线可用） ======================= */
  var geoCv = document.createElement('canvas');
  var geoKey = '';
  // 站场涉及的行政区：万州区、梁平区、忠县、达州市（渡口河/南坝位于宣汉一带）
  var ADMIN_KEYS = { '万州区': 1, '梁平区': 1, '忠县': 1, '达州市': 1 };
  function drawGeoBase() {
    if (typeof BASEMAP_GEO === 'undefined') return;
    var k = view.lon.toFixed(5) + '|' + view.lat.toFixed(5) + '|' + view.zoom.toFixed(4) + '|' + W + 'x' + H + '|' + (tileOk === 0);
    if (k !== geoKey) { geoKey = k; renderGeo(); }
    ctx.drawImage(geoCv, 0, 0, W, H);
  }
  function renderGeo() {
    var cw = Math.max(1, Math.round(W * DPR)), ch = Math.max(1, Math.round(H * DPR));
    if (geoCv.width !== cw || geoCv.height !== ch) { geoCv.width = cw; geoCv.height = ch; }
    var g = geoCv.getContext('2d');
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    g.clearRect(0, 0, W, H);
    var tl = screenToGeo(0, 0), br = screenToGeo(W, H);
    var minLon = tl.lon - 0.8, maxLon = br.lon + 0.8, maxLat = tl.lat + 0.8, minLat = br.lat - 0.8;
    var keep = [];
    BASEMAP_GEO.c.forEach(function (f) {
      var hit = false;
      outer: for (var i = 0; i < f.r.length; i++) {
        var ring = f.r[i];
        for (var j = 0; j < ring.length; j++) {
          var p = ring[j];
          if (p[0] > minLon && p[0] < maxLon && p[1] > minLat && p[1] < maxLat) { hit = true; break outer; }
        }
      }
      if (hit) keep.push(f);
    });
    var online = tileOk > 0;
    // 陆地区域底色仅在无卫星影像时填充，避免遮住影像
    if (!online) {
      g.fillStyle = '#081a29';
      g.fillRect(0, 0, W, H);
    }
    // 站场所在区县高精度边界（admin-data.js）
    var adminSrc = (typeof ADMIN_GEO !== 'undefined') ? ADMIN_GEO : null;
    if (adminSrc) {
      adminSrc.forEach(function (f) {
        f.p.forEach(function (poly) {
          g.beginPath();
          poly.forEach(function (ring) {
            for (var i = 0; i < ring.length; i++) {
              var p = toScreen(ring[i][0], ring[i][1]);
              if (i) g.lineTo(p.x, p.y); else g.moveTo(p.x, p.y);
            }
            g.closePath();
          });
          g.fillStyle = online ? 'rgba(79,209,232,.05)' : 'rgba(79,209,232,.06)';
          g.fill('evenodd');
          g.lineWidth = 1.2;
          g.strokeStyle = online ? 'rgba(120,225,245,.6)' : 'rgba(79,209,232,.45)';
          g.stroke();
        });
      });
    } else {
      // 兜底：内置粗略边界
      keep.forEach(function (f) {
        if (!ADMIN_KEYS[f.n]) return;
        f.r.forEach(function (ring) {
          var p0 = toScreen(ring[0][0], ring[0][1]);
          g.beginPath();
          g.moveTo(p0.x, p0.y);
          for (var i = 1; i < ring.length; i++) {
            var p = toScreen(ring[i][0], ring[i][1]);
            g.lineTo(p.x, p.y);
          }
          g.closePath();
          g.fillStyle = online ? 'rgba(79,209,232,.05)' : 'rgba(79,209,232,.06)';
          g.fill();
          g.lineWidth = 1.2;
          g.strokeStyle = online ? 'rgba(120,225,245,.55)' : 'rgba(79,209,232,.4)';
          g.stroke();
        });
      });
    }
    // 长江（已按需求移除，不再绘制）
  }

  // 中文地名统一画在瓦片之上，卫星影像与离线矢量底图都清晰可读
  function drawGeoLabels() {
    var on = tileOk > 0;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (on) { ctx.shadowColor = 'rgba(2,8,14,.9)'; ctx.shadowBlur = 4; }
    if (typeof ADMIN_GEO !== 'undefined') {
      ADMIN_GEO.forEach(function (f) {
        var p = toScreen(f.c[0], f.c[1]);
        if (p.x < 48 || p.x > W - 48 || p.y < 84 || p.y > H - 34) return;
        ctx.font = '12px "Microsoft YaHei","PingFang SC",sans-serif';
        ctx.fillStyle = on ? 'rgba(214,234,245,.9)' : 'rgba(190,214,228,.72)';
        ctx.fillText(f.n, p.x, p.y);
      });
      ctx.restore();
      return;
    }
    if (typeof BASEMAP_GEO === 'undefined') { ctx.restore(); return; }
    BASEMAP_GEO.c.forEach(function (f) {
      if (!ADMIN_KEYS[f.n]) return;
      var p = toScreen(f.c[0], f.c[1]);
      if (p.x < 48 || p.x > W - 48 || p.y < 84 || p.y > H - 34) return;
      ctx.font = (f.lv === 1 ? '12px ' : '12px ') + '"Microsoft YaHei","PingFang SC",sans-serif';
      ctx.fillStyle = on
        ? (f.lv === 1 ? 'rgba(214,234,245,.9)' : 'rgba(192,218,234,.82)')
        : (f.lv === 1 ? 'rgba(190,214,228,.72)' : 'rgba(168,198,216,.66)');
      ctx.fillText(f.n, p.x, p.y);
    });
    ctx.restore();
  }

  // 影像层级随缩放切换：离线包已生成 z9~z12（tools/make_lowzoom_tiles.py），
  // 避免总览时把 z12 缩到 30px 显示、一屏要画三千块瓦片。
  function tileZoom() {
    if (tileSchedOn) {
      return TileSched.selectZoom({ zoom: view.zoom, tilted: tilted, tiltScale: tilted ? tiltMaxScale() : 1, diveZi: diveZi });
    }
    if (diveZi) return diveZi;
    // z15 只在真正的站点特写尺度使用；倾斜补偿仅用于 z10~z12 选层。
    // 否则从站场拉回总览的途中（倾斜补偿把等效缩放抬高）会在 z15 层一次性请求数百张过渡瓦片，
    // 把总览层的瓦片挤出缓存，返回后地图出现大片无影像的暗区。
    if (view.zoom >= 14.2) return 15;
    // 倾斜态画布被 CSS 放大 tiltMaxScale 倍：按等效视觉缩放选层，让瓦片像素≈设备像素（不拉糊）
    var z = view.zoom + (tilted ? Math.log2(tiltMaxScale()) : 0);
    return Math.max(9, Math.min(12, Math.round(z)));
  }
  function drawTiles(ziOverride) {
    // renderBase 会临时把 W/H 扩成离屏缓存尺寸；瓦片层级必须按真实视口计算，
    // 否则倾斜补偿系数随缓存高度变大，选层偏高并在返回总览时产生多余的过渡层请求。
    var zi = ziOverride || tileZoom();
    var s = Math.pow(2, view.zoom - zi);
    var c = project(view.lon, view.lat, zi);
    var left = c.x - (W / 2) / s, top = c.y - (H / 2) / s;
    var right = left + W / s, bottom = top + H / s;
    var x0 = Math.floor(left / TILE), x1 = Math.floor(right / TILE);
    var y0 = Math.floor(top / TILE), y1 = Math.floor(bottom / TILE);
    var n = Math.pow(2, zi);
    var now = performance.now();
    var vk = new Set();
    // 镜头拉远途中（如从站场返回总览）不发起新的瓦片请求：只用已缓存瓦片与上级垫底，
    // 否则每经过一个中间层级都会请求上百张过渡瓦片，几百毫秒就把总览层挤出缓存。
    var flyingOut = !!(anim && animTarget && animTarget.zoom < view.zoom - 0.4);
    // 俯冲中画面中心一直在移动：只请求目标站点周边已预热的瓦片，其余用已缓存的上级瓦片垫底，
    // 避免沿途每一帧都在为中间位置请求新瓦片（实测曾一次俯冲产生 1000+ 张无效 z12 瓦片）。
    var divePx = null, diveR = null, diveSkipAll = false;
    if (diveTarget) {
      if (zi === 15) {
        var dc = project(diveTarget.lon, diveTarget.lat, 15);
        divePx = { x: dc.x / TILE, y: dc.y / TILE }; diveR = { x: 8, y: 6 };
      } else if (zi === 12) {
        var dc12 = project(diveTarget.lon, diveTarget.lat, 12);
        divePx = { x: dc12.x / TILE, y: dc12.y / TILE }; diveR = { x: 5, y: 4 };
        // 低倍阶段（z < 11）z12 瓦片在屏幕上很小，直接用 z9 底图放大垫底，到近景再请求 z12
        if (view.zoom < 11) diveSkipAll = true;
      }
    }
    for (var x = x0; x <= x1; x++) {
      for (var y = y0; y <= y1; y++) {
        if (y < 0 || y >= n) continue;
        var xx = ((x % n) + n) % n;
        var dx = (x * TILE - left) * s, dy = (y * TILE - top) * s;
        var dw = TILE * s + 0.6;
        var skipReq = flyingOut || diveSkipAll || (divePx && (Math.abs(x - divePx.x) > diveR.x || Math.abs(y - divePx.y) > diveR.y));
        var t = skipReq ? null : getTile(zi, xx, y);
        var alpha = 0;
        if (t && t.ok) {
          vk.add(zi + '/' + xx + '/' + y);
          // 新瓦片 180ms 渐显；未渐显完时下面仍垫一层上级瓦片，不会露出底色
          alpha = .96 * (t.t0 ? Math.min(1, (now - t.t0) / 180) : 1);
        }
        if (alpha < .96) {
          if (tileSchedOn) {
            // P0.2 best-available 父级垫底：纯函数只查已就绪祖先（不创建新请求）
            var fb = TileSched.parentFallback({ zi: zi, x: x, y: y, maxUp: 4, hasCached: function (k) {
              var at0 = tiles.get(k); return !!(at0 && at0.ok);
            } });
            if (fb) {
              var at = tiles.get(fb.key);
              // 刷新 LRU 顺序，避免正在补位的上级瓦片被淘汰
              tiles.delete(fb.key); tiles.set(fb.key, at);
              vk.add(fb.key);
              var sw = TILE / fb.f;
              ctx.globalAlpha = .96;
              ctx.drawImage(at.img, fb.dx * sw, fb.dy * sw, sw, sw, dx, dy, dw, dw);
            }
          } else {
            // 当前层级未就绪/正在渐显：用已缓存的上级瓦片局部放大垫底
            for (var k = 1; k <= 4; k++) {
              var az = zi - k;
              if (az < 3) break;
              var f = 1 << k, an = 1 << az;
              var ax = Math.floor(x / f), ay = Math.floor(y / f);
              if (ay < 0 || ay >= an) continue;
              var awx = ((ax % an) + an) % an;
              var key = az + '/' + awx + '/' + ay;
              // 只复用已缓存的上级瓦片；在这里 get() 会为每个屏幕格子创建
              // 4 个父级 Image 请求，冷启动时瞬间发出上千个请求。
              if (!tiles.has(key)) continue;
              var atp = tiles.get(key);
              if (!atp || !atp.ok) continue;
              // 刷新 LRU 顺序，避免正在补位的上级瓦片被淘汰
              tiles.delete(key); tiles.set(key, atp);
              vk.add(key);
              var swp = TILE / f;
              ctx.globalAlpha = .96;
              ctx.drawImage(atp.img, (x - ax * f) * swp, (y - ay * f) * swp, swp, swp, dx, dy, dw, dw);
              break;
            }
          }
        }
        if (alpha > 0) {
          ctx.globalAlpha = alpha;
          ctx.drawImage(t.img, dx, dy, dw, dw);
        }
      }
    }
    visKeys = vk;
    ctx.globalAlpha = 1;
    // 卫星影像冷调（保持轻量，避免底图过暗）
    if (tileOk > 0) {
      ctx.fillStyle = 'rgba(2,9,17,.09)';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(10,38,58,.03)';
      ctx.fillRect(0, 0, W, H);
    }
  }

  /* 预取：提前加载下一层级中心区域的瓦片，跨层级时无需等绘制才发起请求 */
  var pq = [], pqTimer = 0, pqScanT = 0;
  function buildPrefetch() {
    pq.length = 0;
    // 俯冲/镜头动画/详情期间不预取：中间层级的预取同样会把总览层挤出缓存
    if (document.hidden || diveZi || diveTarget || anim || zoomAnim || detailOpen) return;
    // 预热当前实际绘制的层级，避免预热 z12 却在画 z9 的白做功
    var nz = tileZoom();
    if (nz === 15) {
      var near = false;
      for (var i = 0; i < STATIONS.length; i++) {
        if (Math.abs(STATIONS[i].lon - view.lon) < 0.22 && Math.abs(STATIONS[i].lat - view.lat) < 0.18) { near = true; break; }
      }
      if (!near) return; // z15 只覆盖站点周边，远离站点不再预取
    }
    var c = project(view.lon, view.lat, nz);
    var s = Math.pow(2, view.zoom - nz);
    var cx = c.x / TILE, cy = c.y / TILE;
    var hw = Math.min(6, Math.ceil((W / s) / TILE / 2));
    var hh = Math.min(5, Math.ceil((H / s) / TILE / 2));
    if (tileSchedOn) {
      // P0.2：预取候选由纯调度核心生成（未就绪/未失败、按距离升序、上限 40），只查存在性不建请求
      var cand = TileSched.prefetchCandidates({ zi: nz, cx: cx, cy: cy, hw: hw, hh: hh, tile: TILE, maxOut: 40,
        isReadyOrFailed: function (k) { var t0 = tiles.get(k); return !!(t0 && (t0.ok || t0.fail)); } });
      for (var ci = 0; ci < cand.length; ci++) pq.push(cand[ci]);
      return;
    }
    var n = 1 << nz, list = [];
    for (var dx = -hw; dx <= hw; dx++) {
      for (var dy = -hh; dy <= hh; dy++) {
        var x = Math.floor(cx + dx), y = Math.floor(cy + dy);
        if (y < 0 || y >= n) continue;
        var xx = ((x % n) + n) % n;
        var key = nz + '/' + xx + '/' + y;
        // 只查存在性：用 get() 会为候选瓦片创建 Image 并立刻发请求，
        // 每 350ms 上百个请求会把本地瓦片服务堵死。真正加载交给 pumpPrefetch。
        var t = tiles.has(key) ? tiles.get(key) : null;
        if (t && (t.ok || t.fail)) continue; // 已就绪或已确认缺失的不再预取
        list.push({ k: key, d: dx * dx + dy * dy });
      }
    }
    list.sort(function (a, b) { return a.d - b.d; });
    for (var i = 0; i < list.length && i < 40; i++) pq.push(list[i].k);
  }
  function pumpPrefetch() {
    if (pqTimer || !pq.length) return;
    pqTimer = setTimeout(function () {
      pqTimer = 0;
      if (document.hidden || detailOpen || anim || zoomAnim) return;
      // 每次少量请求，避免和当前层绘制抢带宽
      for (var i = 0; i < 4 && pq.length; i++) {
        var a = pq.shift().split('/');
        getTile(+a[0], +a[1], +a[2], true);
      }
      pumpPrefetch();
    }, 100);
  }
  function prefetchTick(now) {
    if (now - pqScanT < 350) return;
    pqScanT = now;
    if (!pq.length) buildPrefetch();
    pumpPrefetch();
  }

  function hexPath(c, cx, cy, r, rot) {
    c.beginPath();
    for (var i = 0; i < 6; i++) {
      var a = rot + i * Math.PI / 3;
      var x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      if (i) c.lineTo(x, y); else c.moveTo(x, y);
    }
    c.closePath();
  }

  // UMG 切角矩形：右上角斜切
  function cutRect(x, y, w, h, c) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w - c, y);
    ctx.lineTo(x + w, y + c);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x, y + h);
    ctx.closePath();
  }

  function roundRect(c, x, y, w, h, r) {
    r = Math.min(r, h / 2, w / 2);
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }


  // 管网连线：按数据中定义的管段顺序绘制，带流向动画
  // 复用数组与点对象，避免每帧为管段分配新对象
  var netPts = [];
  function drawNetwork(now) {
    while (netPts.length < LINKS.length) netPts.push({ a: { x: 0, y: 0 }, b: { x: 0, y: 0 } });
    for (var li = 0; li < LINKS.length; li++) {
      var l = LINKS[li], o = netPts[li], sa = GAS_DATA.byId[l.a], sb = GAS_DATA.byId[l.b];
      // 数据不完整（管段引用了不存在的站场）时跳过该段，不让非法拓扑拖垮整张图
      if (!sa || !sb) { o.a.x = NaN; o.b.x = NaN; continue; }
      var pa = toScreen(sa.lon, sa.lat), pb = toScreen(sb.lon, sb.lat);
      o.a.x = pa.x; o.a.y = pa.y; o.b.x = pb.x; o.b.y = pb.y;
    }
    ctx.save();
    ctx.lineCap = 'round';
    for (var i = 0; i < LINKS.length; i++) {
      var o = netPts[i];
      if (!isFinite(o.a.x) || !isFinite(o.b.x)) continue;
      var mx = (o.a.x + o.b.x) / 2, my = (o.a.y + o.b.y) / 2;
      var dx = o.b.x - o.a.x, dy = o.b.y - o.a.y;
      var bend = Math.min(46, Math.hypot(dx, dy) * 0.13);
      var len = Math.hypot(dx, dy) || 1;
      var cx = mx - dy / len * bend, cy = my + dx / len * bend;
      ctx.beginPath();
      ctx.moveTo(o.a.x, o.a.y);
      ctx.quadraticCurveTo(cx, cy, o.b.x, o.b.y);
      // 实景上的科技感管线：暖色宽晕 + 冰青内晕 + 米白干线 + 流动虚线（HUD 叠加层）
      ctx.strokeStyle = 'rgba(255,150,50,.08)';
      ctx.lineWidth = 12;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(63,200,240,.15)';
      ctx.lineWidth = 6.5;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,198,105,.42)';
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(180,240,255,.62)';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([7, 6]);
      ctx.lineDashOffset = -(now / 42) % 13;
      ctx.stroke();
      ctx.setLineDash([]);
      // 流向光点：克制的暖白点
      var t = (now / 4200 + i * 0.17) % 1;
      var u = 1 - t;
      var px = u * u * o.a.x + 2 * u * t * cx + t * t * o.b.x;
      var py = u * u * o.a.y + 2 * u * t * cy + t * t * o.b.y;
      ctx.fillStyle = 'rgba(255,190,90,.16)';
      ctx.beginPath(); ctx.arc(px, py, 5.6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,245,215,.98)';
      ctx.beginPath(); ctx.arc(px, py, 2.1, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  // 站点光晕预渲染：避免每帧为每座站新建径向渐变
  var haloCache = {};
  function getHalo(col, on) {
    var key = col + (on ? '1' : '0');
    var cv = haloCache[key];
    if (cv) return cv;
    var r = on ? 38 : 28;
    cv = document.createElement('canvas');
    cv.width = cv.height = r * 2;
    var g = cv.getContext('2d');
    var gr = g.createRadialGradient(r, r, 2, r, r, r);
    gr.addColorStop(0, hexA(col, on ? 0.42 : 0.2));
    gr.addColorStop(0.45, hexA(col, on ? 0.2 : 0.09));
    gr.addColorStop(1, hexA(col, 0));
    g.fillStyle = gr; g.fillRect(0, 0, r * 2, r * 2);
    haloCache[key] = cv;
    return cv;
  }
  var stationList = [];
  function drawStations(now) {
    // POI 标注层：独立画布，不参与 2.5D 透视变换；按倾斜映射后的屏幕坐标绘制，字号与图标大小恒定
    octx.setTransform(ODPR, 0, 0, ODPR, 0, 0);
    octx.clearRect(0, 0, W, H);
    var ctx = octx;
    while (stationList.length < STATIONS.length) stationList.push({ s: null, p: { x: 0, y: 0 } });
    var list = stationList;
    for (var si = 0; si < STATIONS.length; si++) {
      var ss = STATIONS[si], sp = toScreen(ss.lon, ss.lat), so = list[si];
      so.s = ss; so.p.x = sp.x; so.p.y = sp.y;
    }
    // 每站屏幕坐标（供标注绘制 / 点击命中 / 详情过渡原点）；lx/ly 保留画布逻辑坐标供调试钩子
    list.forEach(function (o) {
      var sv = logicalToView(o.p.x, o.p.y);
      o.vx = sv.x; o.vy = sv.y;
      stationScreen.set(o.s.id, { x: sv.x, y: sv.y, lx: o.p.x, ly: o.p.y, tx: o.p.x, ty: o.p.y, on: false });
    });
    // 标记锚定真实经纬度位置；标注不随透视缩放，按屏幕距离判断紧邻并聚成一簇（左右名牌）
    var CLUSTER_PX = 80;
    var clusters = [];
    list.forEach(function (o) {
      var c = null;
      for (var k = 0; k < clusters.length; k++) {
        if (Math.hypot(clusters[k].vx - o.vx, clusters[k].vy - o.vy) < CLUSTER_PX) { c = clusters[k]; break; }
      }
      if (!c) { c = { items: [], vx: 0, vy: 0 }; clusters.push(c); }
      c.items.push(o);
      c.vx = c.items.reduce(function (a, it) { return a + it.vx; }, 0) / c.items.length;
      c.vy = c.items.reduce(function (a, it) { return a + it.vy; }, 0) / c.items.length;
    });

    // 先画点位，再画名牌；标注层不参与透视，按屏幕像素绘制
    var DOT_R = function (multi) { return multi ? 16 : 11; };
    var ST_RANK = { normal: 0, alarm: 2 };
    function clusterColor(c) {
      var best = 'normal';
      c.items.forEach(function (o) { if ((ST_RANK[o.s.status] || 0) > (ST_RANK[best] || 0)) best = o.s.status; });
      return ST_COLOR[best] || '#3AD3A0';
    }
    clusters.forEach(function (c) {
      var multi = c.items.length > 1;
      var cx = c.vx, cy = c.vy;
      var on = false;
      c.items.forEach(function (o) { if (o.s.id === hoverId || o.s.id === activeId) { on = true; stationScreen.get(o.s.id).on = true; } });
      var col = clusterColor(c);
      var R = DOT_R(multi);

      // 脉冲扩散环（状态色，由内向外渐隐）
      var ph = (now / 2800 + (Math.abs(c.vx) % 90) / 360) % 1;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = hexA(col, 0.42 * (1 - ph));
      ctx.beginPath(); ctx.arc(cx, cy, R + 5 + ph * 20, 0, Math.PI * 2); ctx.stroke();

      // 外发光
      var halo = getHalo(col, on);
      ctx.drawImage(halo, cx - halo.width / 2, cy - halo.height / 2);

      // 贴地投影
      ctx.fillStyle = 'rgba(0,0,0,.35)';
      ctx.beginPath();
      ctx.ellipse(cx, cy + R + 4, R * 0.85, R * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();

      if (multi) {
        // 紧邻站场徽标：发光圆牌 + 状态色双环 + 数量
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
        var cg = ctx.createRadialGradient(cx, cy - R * 0.4, 2, cx, cy, R);
        cg.addColorStop(0, on ? '#1B4A78' : '#12395F');
        cg.addColorStop(1, on ? '#0B2542' : '#071A30');
        ctx.fillStyle = cg; ctx.fill();
        ctx.strokeStyle = on ? '#FFFFFF' : hexA(col, 0.95);
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, cy, R - 4.6, 0, Math.PI * 2);
        ctx.strokeStyle = hexA(col, on ? 0.85 : 0.5);
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 16px "Segoe UI", "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(c.items.length), cx, cy + .5);
      } else {
        // 单站：深色外环 + 白色描边 + 状态色实心圆 + 中心高光
        ctx.beginPath(); ctx.arc(cx, cy, R + 3.6, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(4,14,28,.55)'; ctx.fill();
        ctx.beginPath(); ctx.arc(cx, cy, R + 2.2, 0, Math.PI * 2);
        ctx.fillStyle = on ? '#FFFFFF' : 'rgba(255,255,255,.97)';
        ctx.fill();
        var mg = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, 0.5, cx, cy, R);
        mg.addColorStop(0, '#FFFFFF');
        mg.addColorStop(0.35, col);
        mg.addColorStop(1, hexA(col, 0.78));
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
        ctx.fillStyle = mg; ctx.fill();
        ctx.beginPath(); ctx.arc(cx - R * 0.26, cy - R * 0.32, R * 0.28, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.fill();
        if (on) {
          ctx.beginPath(); ctx.arc(cx, cy, R + 6.4, 0, Math.PI * 2);
          ctx.strokeStyle = hexA(col, 0.9); ctx.lineWidth = 1.6; ctx.stroke();
        }
      }
    });

    var placedLabels = [];
    // 科技切角名牌：深蓝渐变底 + 青色描边 + 左上/右下 L 形角标亮线 + 左侧发光状态点 + 15px 站名
    var PLATE_H = 34, TEXT_X = 24, PAD_R = 14;
    function drawTail(px, py, pw, ph, tail, fill, stroke, lw) {
      var tri = function () {
        ctx.beginPath();
        if (tail === 'down') {
          ctx.moveTo(px + pw / 2 - 5, py + ph - 1);
          ctx.lineTo(px + pw / 2, py + ph + 7);
          ctx.lineTo(px + pw / 2 + 5, py + ph - 1);
        } else if (tail === 'right') {
          ctx.moveTo(px + pw - 1, py + ph / 2 - 5);
          ctx.lineTo(px + pw + 7, py + ph / 2);
          ctx.lineTo(px + pw - 1, py + ph / 2 + 5);
        } else {
          ctx.moveTo(px + 1, py + ph / 2 - 5);
          ctx.lineTo(px - 7, py + ph / 2);
          ctx.lineTo(px + 1, py + ph / 2 + 5);
        }
      };
      tri(); ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
      tri(); ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke();
    }
    function chamferPath(px, py, pw, ph, c) {
      ctx.beginPath();
      ctx.moveTo(px + c, py);
      ctx.lineTo(px + pw, py);
      ctx.lineTo(px + pw, py + ph - c);
      ctx.lineTo(px + pw - c, py + ph);
      ctx.lineTo(px, py + ph);
      ctx.lineTo(px, py + c);
      ctx.closePath();
    }
    function drawPlate(px, py, pw, name, rowOn, col, o, tail) {
      var ph = PLATE_H;
      var c4 = 9;
      var stroke4 = rowOn ? '#7FE4FF' : 'rgba(110,196,255,.5)';
      var lw4 = rowOn ? 1.6 : 1.1;
      ctx.save();
      ctx.shadowColor = rowOn ? 'rgba(80,210,255,.5)' : 'rgba(0,0,0,.55)';
      ctx.shadowBlur = rowOn ? 15 : 9;
      ctx.shadowOffsetY = rowOn ? 0 : 3;
      chamferPath(px, py, pw, ph, c4);
      var bg4 = ctx.createLinearGradient(0, py, 0, py + ph);
      if (rowOn) { bg4.addColorStop(0, 'rgba(18,54,92,.98)'); bg4.addColorStop(1, 'rgba(7,22,40,.96)'); }
      else { bg4.addColorStop(0, 'rgba(11,34,60,.95)'); bg4.addColorStop(1, 'rgba(5,16,30,.93)'); }
      ctx.fillStyle = bg4; ctx.fill();
      ctx.restore();
      chamferPath(px + .5, py + .5, pw - 1, ph - 1, c4 - .5);
      ctx.strokeStyle = stroke4; ctx.lineWidth = lw4; ctx.stroke();
      // 角标亮线（左上 / 右下）
      ctx.strokeStyle = rowOn ? '#C8F4FF' : '#7FE4FF';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(px + c4 + 11, py + 1.5);
      ctx.lineTo(px + c4, py + 1.5);
      ctx.lineTo(px + 1.5, py + c4);
      ctx.lineTo(px + 1.5, py + c4 + 11);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px + pw - c4 - 11, py + ph - 1.5);
      ctx.lineTo(px + pw - c4, py + ph - 1.5);
      ctx.lineTo(px + pw - 1.5, py + ph - c4);
      ctx.lineTo(px + pw - 1.5, py + ph - c4 - 11);
      ctx.stroke();
      if (tail) drawTail(px, py, pw, ph, tail, rowOn ? 'rgba(7,22,40,.96)' : 'rgba(5,16,30,.93)', stroke4, lw4);
      // 左侧发光状态点
      var dx4 = px + 13, dy4 = py + ph / 2;
      ctx.save(); ctx.shadowColor = col; ctx.shadowBlur = rowOn ? 10 : 5;
      ctx.beginPath(); ctx.arc(dx4, dy4, 4.2, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
      ctx.restore();
      ctx.beginPath(); ctx.arc(dx4, dy4, 4.2, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1; ctx.stroke();
      // 站名（不加阴影，保持锐利）
      ctx.font = LABEL_FONT; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillStyle = rowOn ? '#FFFFFF' : '#EAF5FF';
      ctx.fillText(name, px + TEXT_X, py + ph / 2 + .5);
      if (o) stationScreen.get(o.s.id).label = { x: px, y: py, w: pw, h: ph };
    }

    clusters.forEach(function (c) {
      var multi = c.items.length > 1;
      var cx = c.vx, cy = c.vy;
      ctx.font = LABEL_FONT;
      var maxTw = 0;
      c.items.forEach(function (o) { maxTw = Math.max(maxTw, ctx.measureText(o.s.name).width); });
      var colW = Math.round(TEXT_X + maxTw + PAD_R);
      var R = DOT_R(multi);

      if (multi) {
        // 紧邻站场：左右各一枚名牌，与徽标水平对齐，点击区域互不重叠
        var GAP = R + 12;
        c.items.forEach(function (o, ci) {
          var right = (ci % 2 === 1);
          var slot = Math.floor(ci / 2);
          var px = right ? cx + GAP : cx - GAP - colW;
          var py = cy - PLATE_H / 2 + (right ? slot : -slot) * (PLATE_H + 6);
          px = clamp(px, 8, Math.max(8, W - colW - 8));
          py = clamp(py, 8, Math.max(8, H - PLATE_H - 10));
          placedLabels.push({ x: px, y: py, w: colW, h: PLATE_H });
          var rowOn = o.s.id === hoverId || o.s.id === activeId;
          drawPlate(px, py, colW, o.s.name, rowOn, ST_COLOR[o.s.status] || '#3AD3A0', o, right ? 'left' : 'right');
        });
      } else {
        // 单站：名牌位于标记正上方，小三角指向标记
        var pw = colW, phh = PLATE_H;
        var px = cx - pw / 2, py = cy - R - 13 - phh;
        for (var ti2 = 0; ti2 < 5; ti2++) {
          var hit2 = false;
          for (var lj = 0; lj < placedLabels.length; lj++) {
            var L2 = placedLabels[lj];
            if (px < L2.x + L2.w + 4 && px + pw + 4 > L2.x && py < L2.y + L2.h + 6 && py + phh + 6 > L2.y) { hit2 = true; break; }
          }
          if (!hit2) break;
          py -= phh + 14;
        }
        px = clamp(px, 8, Math.max(8, W - pw - 8));
        py = clamp(py, 8, Math.max(8, H - PLATE_H - 10));
        placedLabels.push({ x: px, y: py, w: pw, h: phh });
        var o1 = c.items[0];
        drawPlate(px, py, pw, o1.s.name, (o1.s.id === hoverId || o1.s.id === activeId), ST_COLOR[o1.s.status] || '#3AD3A0', o1, 'down');
      }
    });
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /* 静态图层缓存：画布四边各外扩 BASE_PAD 像素。
   * 平移和小幅缩放时只从这张大画布裁一块贴出来（每帧 1 次 drawImage），
   * 只有偏移越界、缩放超阈值或图层内容变化时才整块重绘。 */
  var BASE_PAD = 240;
  var baseCv = null, baseCtx = null, baseDirty = true;
  var baseLon = 0, baseLat = 0, baseZoom = 0, baseLayerKey = '';
  var lastInteract = 0, wheelSettle = 0;

  function layerKey() {
    return tileOk + '|' + tileFail + '|' + (hillOn ? hillOk : -1);
  }
  function isBusy(now) {
    return drag.on || !!anim || now - lastInteract < 220;
  }
  function renderBase() {
    if (!baseCv) {
      baseCv = document.createElement('canvas');
      baseCtx = baseCv.getContext('2d');
      baseCtx.imageSmoothingQuality = 'high';
    }
    var cw = W + 2 * BASE_PAD, ch = H + 2 * BASE_PAD;
    var pw = Math.max(1, Math.round(cw * DPR)), ph = Math.max(1, Math.round(ch * DPR));
    if (baseCv.width !== pw || baseCv.height !== ph) { baseCv.width = pw; baseCv.height = ph; }
    baseLon = view.lon; baseLat = view.lat; baseZoom = view.zoom;
    var mainCtx = ctx, oldW = W, oldH = H;
    var baseZi = tileZoom();
    ctx = baseCtx; W = cw; H = ch;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    try {
      drawBase();
      drawTiles(baseZi);
      drawHill();
      drawGeoBase();
      drawGeoLabels();
      // 参考大屏：深海军蓝沙盘底图 —— 保留卫星影像真实纹理，去饱和 + 深蓝着色 + 压暗，
      // 让亮青 / 橙色发光管网与标记成为画面主角。
      ctx.save();
      ctx.globalCompositeOperation = 'saturation';
      ctx.fillStyle = 'hsl(212, 22%, 50%)';
      ctx.fillRect(0, 0, cw, ch);
      ctx.globalCompositeOperation = 'color';
      ctx.globalAlpha = 0.52;
      ctx.fillStyle = '#1d4a80';
      ctx.fillRect(0, 0, cw, ch);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = '#03102a';
      ctx.fillRect(0, 0, cw, ch);
      ctx.restore();
    } finally {
      ctx = mainCtx; W = oldW; H = oldH;
    }
    baseLayerKey = layerKey();
    baseDirty = false;
  }

  function draw(now) {
    var k = Math.pow(2, view.zoom - baseZoom);
    var bp = project(baseLon, baseLat, baseZoom), vp = project(view.lon, view.lat, baseZoom);
    var tx = k * (bp.x - vp.x) + W / 2 - k * (W / 2 + BASE_PAD);
    var ty = k * (bp.y - vp.y) + H / 2 - k * (H / 2 + BASE_PAD);
    var sx = -tx * DPR / k, sy = -ty * DPR / k;
    var sw = W * DPR / k, sh = H * DPR / k;
    var layerChanged = layerKey() !== baseLayerKey;
    var usable = !baseDirty && Math.abs(view.zoom - baseZoom) < 0.55 &&
      sx >= 0 && sy >= 0 && sx + sw <= baseCv.width && sy + sh <= baseCv.height &&
      !(layerChanged && !isBusy(now));
    if (!usable) {
      renderBase();
      k = 1;
      sx = BASE_PAD * DPR; sy = BASE_PAD * DPR;
      sw = W * DPR; sh = H * DPR;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(baseCv, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    drawNetwork(now);
    drawStations(now);
    updateScale();
  }

  var lastScaleTxt = '', lastZoomTxt = '';
  function updateScale() {
    var mPerPx = 156543.03392 * Math.cos(view.lat * Math.PI / 180) / Math.pow(2, view.zoom);
    var m = mPerPx * 64;
    var txt = m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' km' : Math.round(m) + ' m';
    if (txt !== lastScaleTxt) { lastScaleTxt = txt; $('#scaleTxt').textContent = txt; }
    var ztxt = 'Z ' + view.zoom.toFixed(1);
    if (ztxt !== lastZoomTxt) { lastZoomTxt = ztxt; var ze = $('#zoomTxt'); if (ze) ze.textContent = ztxt; }
  }

  /* ======================= 交互 ======================= */
  function hitStation(x, y) {
    // 先命中标签牌矩形：多站簇左右分栏时，每栏精确对应一个站场，避免被相邻标记抢走点击
    var best = null;
    STATIONS.forEach(function (s) {
      var p = stationScreen.get(s.id);
      if (!p || !p.label) return;
      var L = p.label;
      if (x >= L.x && x <= L.x + L.w && y >= L.y && y <= L.y + L.h) best = s;
    });
    if (best) return best;
    var bd = 26;
    STATIONS.forEach(function (s) {
      var p = stationScreen.get(s.id);
      if (!p) return;
      var d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) { bd = d; best = s; }
    });
    return best;
  }

  function setHover(s) {
    if (!s) {
      if (hoverId) { hoverId = null; canvas.classList.remove('hovering'); }
      return;
    }
    var changed = hoverId !== s.id;
    hoverId = s.id;
    canvas.classList.add('hovering');
    if (changed) {
      lastFrameDraw = 0;   // 悬浮状态变化立即重绘一帧
      try { document.dispatchEvent(new CustomEvent('dt:hover', { detail: { id: s.id } })); } catch (err) {}
    }
  }

  // 悬浮命中检测按帧合并，避免高频 pointermove 反复计算
  var hoverPending = false, hovX = 0, hovY = 0, lastCoordTxt = '';
  // 平滑缩放（锚点跟随光标）与拖拽惯性
  var zoomAnim = null;   // { target, geo, mx, my }
  var inertia = null;    // { vx, vy, t }  画布像素/毫秒

  // 平移范围限制：地图中心只能停在站场包围盒内（外扩 2% 余量），
  // 拖到任一方向边界即停住，不会把地图拖进没有数据的空白区域
  function panBounds() {
    var lons = STATIONS.map(function (s) { return s.lon; });
    var lats = STATIONS.map(function (s) { return s.lat; });
    var minLon = Math.min.apply(null, lons), maxLon = Math.max.apply(null, lons);
    var minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats);
    var padLon = (maxLon - minLon) * 0.02;
    var padLat = (maxLat - minLat) * 0.02;
    return {
      loLon: minLon - padLon, hiLon: maxLon + padLon,
      loLat: minLat - padLat, hiLat: maxLat + padLat
    };
  }
  function clampView() {
    if (!STATIONS.length) return;
    var b = panBounds();
    view.lon = clamp(view.lon, b.loLon, b.hiLon);
    view.lat = clamp(view.lat, b.loLat, b.hiLat);
  }

  function panByCanvas(dx, dy) {
    var z = view.zoom;
    var c = project(view.lon, view.lat, z);
    c.x -= dx; c.y -= dy;
    view.lon = x2lon(c.x, z);
    view.lat = y2lat(c.y, z);
    clampView();
  }

  function cancelIntro() {
    if (introTimer) { clearTimeout(introTimer); introTimer = 0; }
  }
  // 用户主动交互时立即终止平滑缩放/惯性滑行（俯冲中的进站镜头不打断）
  function cancelMotion() {
    zoomAnim = null; inertia = null;
    if (anim && !detailOpen && !mapView.classList.contains('diving')) {
      cancelAnimationFrame(anim); anim = null; animTarget = null;
    }
  }
  var touchPts = new Map(), pinch = null;
  canvas.addEventListener('pointerdown', function (e) {
    if (detailOpen) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cancelIntro();
    lastInteract = performance.now();
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      if (touchPts.size === 2) {
        var pts = Array.from(touchPts.values());
        var mc = clientToCanvas((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
        pinch = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
          zoom: view.zoom,
          geo: screenToGeo(mc.x, mc.y)
        };
        cancelMotion();
        drag.on = false;
        canvas.classList.remove('dragging');
        return;
      }
    }
    drag.on = true; drag.x = e.clientX; drag.y = e.clientY; drag.moved = 0;
    drag.vx = 0; drag.vy = 0; drag.t = 0;
    cancelMotion();
    canvas.classList.add('dragging');
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
  });
  canvas.addEventListener('pointermove', function (e) {
    if (detailOpen) return;
    if (touchPts.has(e.pointerId)) touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && touchPts.size >= 2) {
      var p2 = Array.from(touchPts.values());
      var dist = Math.hypot(p2[1].x - p2[0].x, p2[1].y - p2[0].y);
      if (pinch.dist > 0 && dist > 0) {
        var mid = clientToCanvas((p2[0].x + p2[1].x) / 2, (p2[0].y + p2[1].y) / 2);
        var nz = clamp(pinch.zoom + Math.log2(dist / pinch.dist), ZMIN, ZMAX);
        view.zoom = nz;
        var pg = project(pinch.geo.lon, pinch.geo.lat, nz);
        view.lon = x2lon(pg.x - (mid.x - W / 2), nz);
        view.lat = y2lat(pg.y - (mid.y - H / 2), nz);
        clampView();
        lastInteract = performance.now();
        baseDirty = true;
        hoverPending = false;
      }
      e.preventDefault();
      return;
    }
    var pc = clientToCanvas(e.clientX, e.clientY);
    var mx = pc.x, my = pc.y;
    var geo = screenToGeo(mx, my);
    var ct = 'E ' + geo.lon.toFixed(4) + '°  N ' + geo.lat.toFixed(4) + '°';
    if (ct !== lastCoordTxt) { lastCoordTxt = ct; $('#coordTxt').textContent = ct; }
    if (drag.on) {
      // 用两次逆变换之差得到画布平面位移，保证拖拽跟手
      var prev = clientToCanvas(drag.x, drag.y);
      var dx = mx - prev.x, dy = my - prev.y;
      drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
      drag.x = e.clientX; drag.y = e.clientY;
      // 速度采样（指数平滑），松手后用于惯性滑行
      var now = performance.now();
      var dt = now - (drag.t || now);
      if (dt > 0 && dt < 90) {
        drag.vx = drag.vx * 0.55 + (dx / dt) * 0.45;
        drag.vy = drag.vy * 0.55 + (dy / dt) * 0.45;
      }
      drag.t = now;
      panByCanvas(dx, dy);
      lastInteract = now;
      hoverPending = false;
      setHover(null);
      return;
    }
    hovX = e.clientX - canvasOX; hovY = e.clientY - canvasOY;
    if (!hoverPending) {
      hoverPending = true;
      requestAnimationFrame(function () {
        hoverPending = false;
        setHover(hitStation(hovX, hovY));
      });
    }
  });
  function endDrag(e) {
    if (e.pointerType === 'touch' || e.pointerType === 'pen' || touchPts.has(e.pointerId)) {
      touchPts.delete(e.pointerId);
      if (touchPts.size < 2) pinch = null;
      try { canvas.releasePointerCapture(e.pointerId); } catch (err) { }
    }
    if (!drag.on) return;
    var wasMoved = drag.moved > 6;
    var vx = drag.vx || 0, vy = drag.vy || 0;
    drag.on = false;
    lastInteract = performance.now();
    // 交互结束时重绘一次，让拖动期间延迟加载的瓦片立即显示
    baseDirty = true;
    canvas.classList.remove('dragging');
    try { canvas.releasePointerCapture(e.pointerId); } catch (err) { }
    if (wasMoved && e.type === 'pointerup' && Math.hypot(vx, vy) > 0.08) {
      inertia = { vx: vx, vy: vy, t: performance.now() };
    } else if (!wasMoved && e.type === 'pointerup') {
      var s = hitStation(e.clientX - canvasOX, e.clientY - canvasOY);
      if (s) enterStation(s);
    }
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', function () {
    if (!drag.on) setHover(null);
  });
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // 平滑滚轮缩放：累加目标级别，逐帧逼近，并保持光标下的地理点不动
  canvas.addEventListener('wheel', function (e) {
    if (detailOpen) return;
    e.preventDefault();
    cancelIntro();
    if (anim) { cancelAnimationFrame(anim); anim = null; }
    var pc = clientToCanvas(e.clientX, e.clientY);
    var mx = pc.x, my = pc.y;
    var geo = screenToGeo(mx, my);
    var dy = e.deltaY * (e.deltaMode === 1 ? 0.045 : 0.0021);
    var base = zoomAnim ? zoomAnim.target : view.zoom;
    var target = clamp(base - dy, ZMIN, ZMAX);
    zoomAnim = { target: target, geo: geo, mx: mx, my: my };
    if (anim) { cancelAnimationFrame(anim); anim = null; }
    inertia = null;
    lastInteract = performance.now();
    clearTimeout(wheelSettle);
    wheelSettle = setTimeout(function () { baseDirty = true; }, 220);
  }, { passive: false });

  // 双击空白处：以光标为锚点放大一级
  canvas.addEventListener('dblclick', function (e) {
    if (detailOpen) return;
    var pc = clientToCanvas(e.clientX, e.clientY);
    if (hitStation(e.clientX - canvasOX, e.clientY - canvasOY)) return;
    var geo = screenToGeo(pc.x, pc.y);
    var nz = clamp(view.zoom + 1.15, ZMIN, ZMAX);
    var p = project(geo.lon, geo.lat, nz);
    cancelMotion();
    animateTo(x2lon(p.x - (pc.x - W / 2), nz), y2lat(p.y - (pc.y - H / 2), nz), nz, 560);
  });

  // 每帧推进平滑缩放与惯性滑行
  function stepMotion(now) {
    var moved = false;
    if (zoomAnim) {
      var diff = zoomAnim.target - view.zoom;
      if (Math.abs(diff) < 0.004) {
        view.zoom = zoomAnim.target;
        var pg = project(zoomAnim.geo.lon, zoomAnim.geo.lat, view.zoom);
        view.lon = x2lon(pg.x - (zoomAnim.mx - W / 2), view.zoom);
        view.lat = y2lat(pg.y - (zoomAnim.my - H / 2), view.zoom);
        clampView();
        zoomAnim = null;
        baseDirty = true;
      } else {
        var nz = view.zoom + diff * 0.26;
        var p = project(zoomAnim.geo.lon, zoomAnim.geo.lat, nz);
        view.zoom = nz;
        view.lon = x2lon(p.x - (zoomAnim.mx - W / 2), nz);
        view.lat = y2lat(p.y - (zoomAnim.my - H / 2), nz);
        clampView();
      }
      moved = true;
      lastInteract = now;
    }
    if (inertia) {
      var dt = Math.min(40, now - inertia.t);
      inertia.t = now;
      var k = Math.pow(0.93, dt / 16);
      panByCanvas(inertia.vx * dt, inertia.vy * dt);
      inertia.vx *= k; inertia.vy *= k;
      if (Math.hypot(inertia.vx, inertia.vy) < 0.02) { inertia = null; baseDirty = true; }
      moved = true;
      lastInteract = now;
    }
    return moved;
  }

  function animateTo(lon, lat, zoom, dur, done, ease, easeZoom) {
    zoomAnim = null; inertia = null;   // 显式镜头动画接管：终止滚轮缩放与惯性滑动，避免互相覆盖
    var from = { lon: view.lon, lat: view.lat, zoom: view.zoom };
    var t0 = performance.now();
    var fn = ease || easeInOut;
    if (anim) cancelAnimationFrame(anim);
    animTarget = { zoom: zoom };
    anim = requestAnimationFrame(function step(now) {
      var t = clamp((now - t0) / dur, 0, 1);
      var e = fn(t);
      view.lon = lerp(from.lon, lon, e);
      view.lat = lerp(from.lat, lat, e);
      view.zoom = lerp(from.zoom, zoom, easeZoom ? easeZoom(t) : e);
      clampView();
      if (t < 1) anim = requestAnimationFrame(step);
      else { anim = null; animTarget = null; lastFrameDraw = 0; if (done) done(); }
    });
  }

  function zoomStep(d) {
    cancelIntro();
    animateTo(view.lon, view.lat, clamp(view.zoom + d, ZMIN, ZMAX), 420);
  }
  function fitOverview() {
    cancelIntro();
    refitOverview(true, 700);
  }
  function toggleHill() {
    hillOn = !hillOn;
    baseDirty = true;      // 修复：原代码对未声明变量 baseKey 赋值，严格模式下抛错导致高程开关失效
    lastFrameDraw = 0;
  }
  function toggleTilt() {
    var wasOverview = isAtOverview();
    tilted = !tilted;
    mapView.classList.toggle('tilted', tilted);
    hoverId = null; setHover(null);
    // 倾斜/平面切换后放大系数变了：重算画布绘制分辨率并整块重绘底图
    resize();
    // 总览态按新的画面几何重新取景，确保站点仍全部落在可见区
    if (wasOverview) { refitOverview(true); return; }
    // 倾斜视图提高中心仰角、轻微拉远，让沙盘全貌更完整
    if (tilted && view.zoom < ZMIN + 0.6) {
      animateTo(view.lon, view.lat, ZMIN + 0.7, 600);
    }
  }

  function warpAt(x, y) {
    var w = $('#warp');
    if (!w) return;
    clearTimeout(warpTimer);
    w.style.left = x + 'px';
    w.style.top = y + 'px';
    w.classList.remove('on');
    void w.offsetWidth;
    w.classList.add('on');
    warpTimer = setTimeout(function () { warpTimer = 0; w.classList.remove('on'); }, 900);
  }

  var DIVE_MS = 1200;          // 地图从总览俯冲到站点特写的时长
  var MODEL_DELAY = 820;       // 俯冲完成约七成后展开详情层（面板 340ms 缩放收尾与俯冲末段重叠）
  var enterTimer = null;

  // 俯冲：让目标站点的“屏幕位置”从当前位置平滑插值到屏幕正中，
  // 再由这个屏幕位置反算 view 中心;这样图标全程都在向中心靠拢,不会先甩远再突然归位。
  function diveToStation(s, dur) {
    var target = toScreen(s.lon, s.lat);
    var sx = target.x, sy = target.y;
    var z0 = view.zoom, z1 = 16.4;
    var t0 = performance.now();
    diveTarget = s;
    animTarget = null;
    if (anim) cancelAnimationFrame(anim);
    anim = requestAnimationFrame(function step(now) {
      var t = clamp((now - t0) / dur, 0, 1);
      var e = easeInOut(t);                       // 图标位置：平滑 S 曲线移向中心
      var ez = easeInOut(t);                      // 缩放与位移同步收尾，俯冲一直持续到切入模型
      var z = lerp(z0, z1, ez);
      // 贴近站点时解除 z12 锁层，改用已预热的 z15 瓦片，末段才是清晰影像而不是糊成一片
      if (diveZi && z >= 14.2) diveZi = 0;
      // 图标当前应在的屏幕点（从起点插到中心）
      var ix = lerp(sx, W / 2, e), iy = lerp(sy, H / 2, e);
      // 反算 view 中心：使站点恰好落在 (ix, iy)
      var ps = project(s.lon, s.lat, z);
      view.zoom = z;
      view.lon = x2lon(ps.x + (W / 2 - ix), z);
      view.lat = y2lat(ps.y + (H / 2 - iy), z);
      if (t < 1) anim = requestAnimationFrame(step);
      else { anim = null; diveTarget = null; view.lon = s.lon; view.lat = s.lat; }
    });
  }

  function enterStation(s) {
    if (detailOpen) return;
    // 导航状态迁移：overview/returning/diving → diving（epoch 递增，旧 enterTimer 失效）
    var navSel = navSend({ type: 'SELECT', id: s.id });
    if (!navSel) detailSeq++;
    var seq = detailSeq;
    activeId = s.id;
    var p = stationScreen.get(s.id);
    var sx = p ? p.x : W / 2, sy = p ? p.y : H / 2;
    detailView.style.setProperty('--ox', sx + 'px');
    detailView.style.setProperty('--oy', sy + 'px');
    // 先让底图持续拉近到站点，再显示站点模型；模型已预载，出现时无需等待
    warpAt(canvasOX + sx, canvasOY + sy);
    mapView.classList.add('diving');
    // 俯冲期间让详情层以极低不透明度压在总览之上：既不影响地图观看，也避免查看器被遮挡后 rAF 被节流
    if (!detailOpen) document.body.classList.add('entering');
    diveZi = 12;
    zoomAnim = null; inertia = null;
    warmStationTiles(s);
    diveToStation(s, DIVE_MS);
    // 桌面端三维在独立 webview 进程：点击进站即并行恢复渲染并开始构建目标站场景，
    // 与地图俯冲同时进行；详情面板打开时场景已基本就绪（不再等面板出现后才开始建模型）。
    // 俯冲指令由 openDetail（场景已就绪时）或 switched 回执（场景刚建好时）统一发送。
    if (isWebview) {
      // 带上目标站 id：查看器收到后若目标不是当前显示的站，会立刻藏掉上一站模型，避免详情页打开瞬间闪出旧站
      viewerPost({ type: 'pf-viewer-resume', id: s.id });
      switchViewerStation(s);
    }
    if (enterTimer) clearTimeout(enterTimer);
    // 详情面板等地图俯冲基本完成（MODEL_DELAY）再展开：缓存命中时也不提前盖住俯冲动画，
    // 查看器在后台并行预热，面板展开时三维模型已就绪。
    var enterDelay = MODEL_DELAY;
    enterTimer = setTimeout(function () {
      enterTimer = null;
      // 代次不符（期间已被返回/切站接管）或已打开详情：丢弃这次迟到回调
      if (seq !== detailSeq || detailOpen) return;
      openDetail(s);
    }, enterDelay);
  }

  /* ======================= 站场导航树 ======================= */
  var filterState = 'all';   // all | normal
  var TREE_GROUPS = [
    { key: 'db', name: '川东北', ids: ['dk', 'nb'] },
    { key: 'yd', name: '渝东', ids: ['pj', 'zx', 'wz', 'wzp'] }
  ];
  var collapsedGroups = {};

  function renderList() {
    var q = ($('#stationSearch').value || '').trim().toLowerCase();
    var shown = 0;
    var filtering = !!q || filterState !== 'all';
    var html = TREE_GROUPS.map(function (g) {
      var items = '', total = 0, visible = 0;
      g.ids.forEach(function (id) {
        var s = STATIONS.find(function (x) { return x.id === id; });
        if (!s) return;
        total++;
        var hit = (!q || (s.name + s.short + s.code + s.type).toLowerCase().indexOf(q) >= 0) &&
          (filterState === 'all' || s.status === filterState);
        if (hit) { shown++; visible++; }
        var sel = currentStation && currentStation.id === s.id && detailOpen;
        var idx = STATIONS.indexOf(s);
        items += '<button class="st-item st-' + s.status + (hit ? '' : ' filtered-out') + (sel ? ' sel' : '') + '" data-id="' + s.id + '">' +
          '<span class="st-idx">' + String(idx + 1).padStart(2, '0') + '</span>' +
          '<span class="st-main"><b><i></i>' + esc(s.name) + '</b><em>' + esc(s.type) + ' · ' + esc(s.code) + '</em></span>' +
          '<span class="st-meta"><span>' + PH + '</span><em>' + PH + ' MPa</em></span>' +
          '</button>';
      });
      return '<div class="tree-group' + (collapsedGroups[g.key] ? ' collapsed' : '') + '" data-group="' + g.key + '">' +
        '<button class="tree-group-head" data-group="' + g.key + '"><i class="chev">▾</i><span>' + esc(g.name) + '</span>' +
        '<span class="cnt">' + (filtering ? visible + '/' : '') + total + '</span></button>' +
        '<div class="tree-items">' + items + '</div></div>';
    }).join('');
    var box = $('#stationList');
    box.innerHTML = html + (shown ? '' : '<div class="list-empty">未找到匹配站场</div>');
  }
  function renderFilterCounts() {
    var box = $('#sideFilter');
    if (!box) return;
    Array.prototype.forEach.call(box.children, function (b) {
      var em = b.querySelector('em');
      if (em) em.textContent = PH;
      b.classList.toggle('on', b.dataset.filter === filterState);
    });
  }
  function setFilter(f) {
    filterState = f;
    renderFilterCounts();
    renderList();
  }

  var listBox = $('#stationList');
  listBox.addEventListener('click', function (e) {
    var gh = e.target.closest('.tree-group-head');
    if (gh) {
      var grp = gh.parentNode;
      var closed = grp.classList.toggle('collapsed');
      collapsedGroups[gh.dataset.group] = closed;
      return;
    }
    var b = e.target.closest('.st-item');
    if (!b) return;
    var s = STATIONS.find(function (x) { return x.id === b.dataset.id; });
    if (s) enterStation(s);
  });
  listBox.addEventListener('mouseover', function (e) {
    var b = e.target.closest('.st-item');
    if (!b) return;
    var s = STATIONS.find(function (x) { return x.id === b.dataset.id; });
    if (s) { hoverId = s.id; lastFrameDraw = 0; }
  });
  listBox.addEventListener('mouseleave', function () {
    if (!drag.on) hoverId = null;
  });
  $('#stationSearch').addEventListener('input', renderList);
  $('#sideFilter').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-filter]');
    if (b) setFilter(b.dataset.filter);
  });

  /* ======================= 详情页 ======================= */
  var detailView = $('#detailView');
  var stageSkel = $('#stageSkel');
  var modelFrame = $('#modelFrame');
  var stageErr = $('#stageErr');
  var frameLoadedFor = null;
  var viewerReady = false;
  var viewerError = null;    // 查看器显式失败态：{ code, message, at, recoverable }
  var detailSeq = 0;         // 详情页代次令牌：快速进站/返回/切站时丢弃过期回调
  var detailTimers = [];     // 详情生命周期内可取消的定时器
  var warpTimer = 0;
  var pendingStation = null;
  var lastSceneId = null;   // 最近一次已请求构建的站场（防重复请求）
  var sceneReadyId = null;  // 查看器已确认建好的站场（收到 pf-viewer-switched 才更新）
  var viewerCached = {};    // 查看器已后台预构建缓存好的站场（pf-station-cached）
  var skelTimer = 0;
  var sceneTimer = 0;      // 进入详情时延后切三维场景的定时器（等俯冲动画结束再重建）
  var viewerWaiters = [];  // 启动预加载等待三维引擎就绪
  function notifyViewerReady() {
    while (viewerWaiters.length) { var fn = viewerWaiters.shift(); try { fn(); } catch (err) {} }
  }
  /* ---- 查看器显式失败态（R-01）：任何加载失败/超时都不再静默等待，给出错误码、原因与恢复入口 ---- */
  var VIEWER_ERR_TITLE = {
    VIEWER_TIMEOUT: '三维引擎启动超时',
    VIEWER_LOAD_FAIL: '三维视图加载失败',
    VIEWER_BUILD_TIMEOUT: '站场模型构建超时',
    WEBGL_INIT_FAIL: '三维渲染初始化失败',
    WEBGL_CONTEXT_LOST: '三维渲染上下文丢失',
    VIEWER_ERROR: '三维查看器异常'
  };
  function renderViewerError() {
    if (!stageErr) return;
    var on = !!viewerError;
    stageErr.hidden = !on;
    if (!on) return;
    $('#stageErrTitle').textContent = VIEWER_ERR_TITLE[viewerError.code] || '三维模型加载失败';
    $('#stageErrMsg').textContent = viewerError.message || '未知错误';
    $('#stageErrCode').textContent = '错误码 ' + viewerError.code;
  }
  function setViewerError(code, message, recoverable) {
    viewerError = { code: code || 'VIEWER_ERROR', message: message || '三维查看器发生错误', at: Date.now(), recoverable: !!recoverable };
    renderViewerError();
    navSend({ type: 'FAIL', code: viewerError.code, message: viewerError.message });
    try { console.warn('[viewer-error] ' + viewerError.code + ': ' + viewerError.message); } catch (err) {}
  }
  function clearViewerError() {
    if (!viewerError) return;
    viewerError = null;
    renderViewerError();
    navSend({ type: 'CLEAR_ERROR' });
  }
  // 重试：重置查看器宿主与状态，重新加载三维页；若详情页仍打开则自动切回当前站
  function retryViewer() {
    clearViewerError();
    viewerReady = false;
    lastSceneId = null;
    sceneReadyId = null;
    viewerCached = {};
    viewerWaiters = [];
    clearTimeout(skelTimer);
    hideStageSkel();
    try { modelFrame.setAttribute('src', 'about:blank'); } catch (err) {}
    laterDetail(function () {
      bootViewer();
      if (detailOpen && currentStation) {
        pendingStation = currentStation.id;
        showStageSkel(currentStation, true);
      }
    }, 60);
  }
  // 详情生命周期内可取消定时器：openDetail/closeDetail 统一清理，代次不符的回调直接丢弃
  function laterDetail(fn, ms) {
    var seq = detailSeq;
    var id = setTimeout(function () {
      var i = detailTimers.indexOf(id);
      if (i >= 0) detailTimers.splice(i, 1);
      if (seq !== detailSeq) return;
      fn();
    }, ms);
    detailTimers.push(id);
    return id;
  }
  function cancelDetailTimers() {
    while (detailTimers.length) clearTimeout(detailTimers.pop());
  }
  if (stageErr) {
    var errRetry = $('#stageErrRetry'), errBack = $('#stageErrBack');
    if (errRetry) errRetry.addEventListener('click', retryViewer);
    if (errBack) errBack.addEventListener('click', closeDetail);
  }
  // 版本参数强制浏览器重新加载 viewer，避免缓存旧主题（改 viewer 时递增此值）
  var EDITOR = encodeURI('管道程序化建模工具.html') + '?v=20261222b';

  /* ---- 三维加载层：整场全息生成的 HUD 框架 ----
   * 站场模型本身的「全息生成」在三维查看器里完成：切站重建完成后，真实站场几何
   * 以全息着色器整体绘制并自下而上扫描生成，随后与真实材质交叉淡入（见 viewer 的
   * pfHoloStart / pfHoloTick）。加载层只保留 HUD 文字、进度与角标，中心保持透明，
   * 不遮挡三维场景里的整场全息动画。 */
  var SKEL = { timer: 0 };
  function updateSkelLabels(st) {
    if (!st) return;
    var nm = $('#skelName'), cd = $('#skelCode');
    if (nm) nm.textContent = st.name;
    if (cd) cd.textContent = (st.code || '') + ' / ' + (st.type || '') + (st.model ? ' · ' + st.model.lanes + ' 路工艺' : '');
  }
  var SKEL = { timer: 0, cap: 55, v: 0, t0: 0 };
  var SKEL_CAP_SWITCHED = 55;   // 场景构建完成（pf-viewer-switched）
  var SKEL_CAP_HOLO = 88;       // 全息实体化进行中（收尾由 pf-holo-done 置 100）
  // 收不到查看器回执时的兜底收起时长：冷启动/大站构建慢，但也不能让加载层一直挂着
  var SKEL_WATCHDOG_BUILD_MS = 25000;
  var SKEL_WATCHDOG_HOLO_MS = 20000;
  function skelPaint(v) {
    SKEL.v = v;
    var pctEl = $('#skelPct'), barEl = $('#skelBar'), steps = $('#skelSteps') ? $('#skelSteps').children : [];
    if (pctEl) pctEl.textContent = v + '%';
    if (barEl) barEl.style.width = v + '%';
    var si = Math.min(3, Math.floor(v / 25));
    for (var i = 0; i < steps.length; i++) steps[i].classList.toggle('on', i <= si);
  }
  // 进度只做「阶段内缓动」：阶段内逼近 cap，绝不越过；cap 只能由真实回执抬高，
  // 因此不会出现进度跑到 96% 却还在建模的假象，也不会在两个阶段之间来回跳。
  function startSkelProgress() {
    clearInterval(SKEL.timer);
    SKEL.cap = SKEL_CAP_SWITCHED;
    SKEL.t0 = performance.now();
    skelPaint(0);
    SKEL.timer = setInterval(function () {
      var v = Math.min(SKEL.cap, Math.round(SKEL.cap * (1 - Math.exp(-(performance.now() - SKEL.t0) / 1300))));
      if (v > SKEL.v) skelPaint(v);
    }, 70);
  }
  function skelReach(cap, atLeast) {
    SKEL.cap = Math.max(SKEL.cap, cap);
    if (atLeast > SKEL.v) { SKEL.t0 = performance.now(); skelPaint(atLeast); }
  }
  function finishSkelProgress() {
    clearInterval(SKEL.timer); SKEL.timer = 0;
    skelPaint(100);
  }
  function showStageSkel(st, restart) {
    if (st) updateSkelLabels(st);
    clearTimeout(hideStageSkel._t);
    var hidden = stageSkel.classList.contains('hide');
    if (hidden || restart || !stageSkel.classList.contains('run')) {
      stageSkel.classList.remove('hide');
      stageSkel.classList.remove('run');
      void stageSkel.offsetWidth;   // 强制重排，让 CSS 动画从头播放
      stageSkel.classList.add('run');
      startSkelProgress();
    }
  }
  function hideStageSkel() {
    stageSkel.classList.add('hide');
    clearInterval(SKEL.timer); SKEL.timer = 0;
    clearTimeout(hideStageSkel._t);
    hideStageSkel._t = setTimeout(function () { stageSkel.classList.remove('run'); }, 320);
  }
  // I-5：非阻塞「画质补齐中」提示（实体首帧已可见、后台预热/全息收尾中），不拦截输入
  var qualityHintEl = $('#qualityHint');
  function showQualityHint() { if (qualityHintEl) qualityHintEl.hidden = false; }
  function hideQualityHint() { if (qualityHintEl) qualityHintEl.hidden = true; }

  /* ---- 三维视图宿主 ----
   * 桌面端：把 <iframe> 换成 <webview>（独立 renderer 进程），切站重建不卡地图。
   * 浏览器端：保留 <iframe>，行为与旧版一致，保证自动化回归可跑。
   * 二者对上层统一暴露 viewerSetSrc / viewerPost / viewerWin / viewerOnLoad。 */
  var isWebview = !!(window.dt && window.dt.isDesktop);
  var reflowViewer = function () {};   // 块外引用；桌面端在下方赋值
  if (isWebview) {
    var wv = document.createElement('webview');
    wv.id = 'modelFrame';
    wv.className = 'model-webview';
    wv.setAttribute('title', '站场三维模型');
    wv.setAttribute('preload', './desktop/viewer-preload.js');
    wv.setAttribute('webpreferences', 'contextIsolation=yes');
    // webview 内部是 display:flex 自定义元素；不要覆盖 display，只给尺寸
    wv.setAttribute('style', 'width:100%;height:100%;border:0;background:transparent;');
    modelFrame.parentNode.replaceChild(wv, modelFrame);
    modelFrame = wv;
    // Electron 的 guest 视口偶尔会停在旧尺寸（详情面板 scale 动画 / 隐藏后首次显示时）。
    // 用 display:none -> flex 的一次重排强制 Chromium 重新同步，不销毁 webContents、不 reload。
    // 用高度 ±1px 触发一次重排让 guest 视口重新同步；不能用 display:none 切换：
    // webview 被 display:none 时 guest 会被判定隐藏并暂停 rAF，恢复同帧完成时偶发收不到可见性变化，
    // 全息转场/切站回执（都在 rAF 里）会永久停住。
    reflowViewer = function () {
      var h0 = modelFrame.style.height;
      modelFrame.style.height = 'calc(100% - 1px)';
      void modelFrame.offsetWidth;
      modelFrame.style.height = h0;
    };
    // webview 回传走 preload 桥的 ipc-message，不进 window.message
    wv.addEventListener('ipc-message', function (e) {
      if (e.channel === 'pf-viewer-event') onViewerEvent(e.args[0]);
    });
    wv.addEventListener('did-finish-load', function () { onViewerLoad(); });
    wv.addEventListener('did-fail-load', function (e) {
      // 仅关心主框架加载失败（子资源 -3 ABORTED 等忽略）
      if (e && e.isMainFrame === false) return;
      if (e && e.errorCode === -3) return;
      setViewerError('VIEWER_LOAD_FAIL', '三维视图页面加载失败（' + (e && e.errorDescription ? e.errorDescription : '网络或文件不可读') + '）');
    });
    wv.addEventListener('render-process-gone', function (e) {
      var det = (e && e.details) || e || {};
      var reason = det.reason || 'unknown';
      if (reason === 'clean-exit') return;
      setViewerError('VIEWER_CRASH', '三维查看器进程异常退出（' + reason + '），请返回总览后重试', true);
    });
    // console-message 仅供调试（默认静默）
    wv.addEventListener('console-message', function () {});
  } else {
    modelFrame.addEventListener('load', function () { onViewerLoad(); });
    modelFrame.addEventListener('error', function () {
      setViewerError('VIEWER_LOAD_FAIL', '三维视图页面加载失败（请检查 viewer 资源是否存在）');
    });
  }
  function viewerSetSrc(url) { modelFrame.setAttribute('src', url); }
  function viewerPost(msg) {
    try {
      if (isWebview) {
        if (!modelFrame.send) return false;
        modelFrame.send('pf-viewer-command', msg);
        return true;
      }
      if (!modelFrame.contentWindow) return false;
      // 同源直传；file:// 下 origin 为 "null"，只能退回通配
      modelFrame.contentWindow.postMessage(msg, location.protocol === 'file:' ? '*' : location.origin);
      return true;
    } catch (err) { return false; }
  }
  function viewerReadyToPost() {
    return modelFrame.getAttribute('src') && (isWebview || !!modelFrame.contentWindow);
  }
  // 详情页的左右浮层压在三维画布上：把右侧/底部被占用的尺寸告诉查看器，
  // 让右下角的视角工具条让开浮层（否则 1600×900 下会被运行监视面板整块盖住）
  function postViewerInsets() {
    if (!viewerReady) return;
    var right = 0, bottom = 0;
    if (detailOpen) {
      var panel = $('.dt-right');
      if (panel && panel.getBoundingClientRect().width > 0) {
        right = Math.max(0, Math.round(window.innerWidth - panel.getBoundingClientRect().left + 10));
        bottom = 48;   // 让开三维区右下角的「返回」按钮
      }
    }
    viewerPost({ type: 'pf-viewer-inset', right: right, bottom: bottom });
  }

  // 三维视图只加载一次，后续通过消息切换站场，避免每次进入都重新解析 3D 引擎。
  // 预载时不指定站场（不建任何场景）：等用户真正进站时按目标站一次性构建，
  // 避免先建首站再切站的白做，也避免预载阶段的重复 rebuild 与重复俯冲。
  function bootViewer() {
    if (modelFrame.getAttribute('src')) return;
    lastSceneId = null;
    sceneReadyId = null;
    viewerCached = {};
    viewerSetSrc(EDITOR + '&viewer=1');
  }
  function switchViewerStation(st) {
    if (!st) return;
    if (!modelFrame.getAttribute('src')) {
      // 尚未预载：首次进入才加载三维页（不带站场参数，等引擎就绪后按目标站构建）
      pendingStation = st.id;
      lastSceneId = null;
      showStageSkel(st);
      viewerSetSrc(EDITOR + '&viewer=1');
      return;
    }
    if (!viewerReady || !viewerReadyToPost()) {
      // 引擎还在加载：记下目标站，就绪回执到达后统一发起切换
      pendingStation = st.id;
      lastSceneId = null;
      showStageSkel(st);
      return;
    }
    if (lastSceneId === st.id) return;   // 同一站已请求过（正在构建或已就绪），不重复发消息
    lastSceneId = st.id;
    // 命中查看器后台预构建缓存：不显示加载层，直接切场景 + 播放缩短版全息转场 + 相机俯冲；
    // 未命中才显示加载层 HUD 并用 10s 兜底（查看器会回传 pf-holo-done 收起）。
    var cachedHit = !!viewerCached[st.id];
    clearTimeout(skelTimer);
    if (cachedHit) {
      finishSkelProgress();
      hideStageSkel();
    } else {
      // 先显示加载层并让它完成一次绘制，再发消息触发场景重建。
      // 桌面端重建在独立进程，地图帧率不受影响；浏览器端仍会占用主线程，由加载层遮盖。
      showStageSkel(st);
      skelTimer = setTimeout(function () {
        hideStageSkel();
        // 构建回执始终没来：不再静默收起加载层，转成显式失败态，用户可以重试或返回
        if (sceneReadyId !== st.id && lastSceneId === st.id) {
          setViewerError('VIEWER_BUILD_TIMEOUT', '站场「' + st.name + '」三维模型在 ' + Math.round(SKEL_WATCHDOG_BUILD_MS / 1000) + ' 秒内未完成构建');
        }
      }, SKEL_WATCHDOG_BUILD_MS);
    }
    var id = st.id;
    // 未命中缓存时才等加载层画出一帧再发构建消息；命中缓存没有加载层，立即发以压低热切延迟。
    // rAF 在窗口被遮挡/最小化时可能不触发，未命中路径加定时器兜底，消息只发一次。
    var sentSwitch = false;
    var fireSwitch = function () {
      if (sentSwitch) return;
      if (lastSceneId !== id) { sentSwitch = true; return; }   // 期间已切站/取消：丢弃过期发送
      sentSwitch = true;
      if (!viewerPost({ type: 'pf-switch-station', id: id })) {
        // 发送失败（查看器窗口尚未就绪）：撤销去重标记，等就绪回执到达后重发
        lastSceneId = null;
        pendingStation = id;
      }
    };
    if (cachedHit) fireSwitch();
    else {
      requestAnimationFrame(function () { if (lastSceneId !== id) return; setTimeout(function () { if (lastSceneId === id) fireSwitch(); }, 0); });
      laterDetail(function () { fireSwitch(); }, 90);
    }
    pendingStation = null;
  }
  function onViewerEvent(d) {
    if (!d) return;
    // 查看器主动上报失败（WebGL 初始化失败 / 上下文丢失等）：转为显式失败态
    if (d.type === 'pf-viewer-error') {
      setViewerError(d.code || 'VIEWER_ERROR', d.message || '三维查看器发生错误', d.recoverable);
      if (!d.recoverable) { finishSkelProgress(); hideStageSkel(); }
      return;
    }
    if (d.type === 'pf-viewer-restored') { clearViewerError(); return; }
    // 查看器后台预热完成某站场：记录缓存，之后切到该站无需加载层；失败/淘汰回执同步清除缓存标记
    if (d.type === 'pf-station-cached') {
      if (d.id) {
        if (d.ok === false) delete viewerCached[d.id];
        else viewerCached[d.id] = true;
      }
      return;
    }
    // 整场全息生成（两段式）：查看器重建完场景后先在三维里自下而上生成全息线框，再自下而上
    // 生成实体；实体化完成时回传 pf-holo-done，此时才收起加载层 HUD。
    if (d.type === 'pf-holo-done') {
      if (d.id && lastSceneId && d.id !== lastSceneId) return;   // 过期回执
      finishSkelProgress();
      clearTimeout(skelTimer);
      hideStageSkel();
      hideQualityHint();
      if (d.id) navSend({ type: 'HOLO_DONE', id: d.id });
      return;
    }
    if (d.type === 'pf-key') {
      // 查看器把焦点内的导航/全屏按键转发过来，沿用主界面同一套快捷键语义
      var k = d.key;
      if (k === 'Escape') closeDetail();
      else if (k === 'ArrowLeft') stepStation(-1);
      else if (k === 'ArrowRight') stepStation(1);
      else if (k === 'f' || k === 'F') toggleFullscreen();
      return;
    }
    if (d.type === 'pf-viewer-switched') {
      var demoBadge = $('#stageDemoBadge');
      if (demoBadge) demoBadge.hidden = d.source !== 'demo';
      sceneReadyId = d.id;
      if (lastSceneId !== d.id) return;   // 过期回执（期间已切到别的站）
      if (d.cached) viewerCached[d.id] = true;   // 命中缓存即同步标记，避免后台预热被打断时漏发 pf-station-cached
      clearViewerError();
      navSend({ type: 'SCENE_READY', id: d.id });
      document.body.dataset.scene = d.id;
      clearTimeout(skelTimer);
      // 相机推进由查看器统一控制（初始概览 → 全息实体化完成 → 平滑推进到站点配置视角），
      // 上层不再在 switched / openDetail 时重复发送 pf-viewer-dive，避免二次推进或相机冲突。
      // 未命中：加载层 HUD 保持到 pf-holo-done（实体化完成）再淡出。
      if (d.cached) {
        finishSkelProgress();
        hideStageSkel();
      } else {
        // 场景已构建、全息正在实体化：进度按真实阶段推进；只有完全收不到回执时才兜底收起
        skelReach(SKEL_CAP_HOLO, 60);
        showQualityHint();
        skelTimer = setTimeout(function () { hideStageSkel(); hideQualityHint(); }, SKEL_WATCHDOG_HOLO_MS);
      }
      return;
    }
    if (d.type !== 'pf-viewer-ready' || viewerReady) return;
    viewerReady = true;
    if (viewerError && viewerError.code === 'VIEWER_TIMEOUT') clearViewerError();
    notifyViewerReady();
    // 桌面端深色界面：三维视图统一切到暗色主题，并隐藏与停靠面板重复的查看器 HUD（保留视角工具条）
    viewerPost({ type: 'pf-viewer-theme', mode: 'deepday' });
    viewerPost({ type: 'pf-viewer-hud', on: false });
    postViewerInsets();
    // 预载完成后先暂停渲染，等用户真正进入详情再恢复
    if (!detailOpen) viewerPost({ type: 'pf-viewer-pause' });
    if (pendingStation) {
      var s = STATIONS.find(function (x) { return x.id === pendingStation; });
      pendingStation = null;
      if (s) switchViewerStation(s);
    } else if (!detailOpen) {
      hideStageSkel();
    }
  }
  function onViewerLoad() {
    if (!modelFrame.getAttribute('src') || modelFrame.getAttribute('src') === 'about:blank') return;
    // 页面脚本加载完成：只做传输层准备（主题 / HUD / 视口重算）。
    // 就绪状态与骨架屏统一由查看器的 pf-viewer-ready / pf-viewer-switched 回执驱动，
    // 避免页面 load 早于场景构建完成就提前隐藏加载层。
    if (isWebview) {
      setTimeout(function () { viewerPost({ type: 'pf-viewer-resize' }); }, 150);
    }
    viewerPost({ type: 'pf-viewer-theme', mode: 'deepday' });
    viewerPost({ type: 'pf-viewer-hud', on: false });
  }
  if (!isWebview) {
    window.addEventListener('message', function (e) {
      // 只接受内嵌查看器窗口发来的事件，避免同页其它脚本伪造 pf-* 指令
      if (e.source !== modelFrame.contentWindow) return;
      onViewerEvent(e.data);
    });
  }

  function flowSvg() {
    var nodes = ['进站总阀', '过滤分离器', '计量橇', '调压支路', '出站总阀'];
    var y0 = 34, gap = 68;
    var svg = '<svg class="flow-svg" viewBox="0 0 252 340">';
    var bottom = y0 + gap * (nodes.length - 1);
    svg += '<line class="fl-line" x1="24" y1="' + y0 + '" x2="24" y2="' + bottom + '"/>';
    svg += '<line class="fl-flow" x1="24" y1="' + y0 + '" x2="24" y2="' + bottom + '"/>';
    nodes.forEach(function (name, i) {
      var y = y0 + gap * i;
      svg += '<circle class="fl-ring" cx="24" cy="' + y + '" r="8"/>';
      svg += '<circle cx="24" cy="' + y + '" r="3" fill="#37c08a"/>';
      svg += '<text class="fl-name" x="43" y="' + (y - 1) + '">' + esc(name) + '</text>';
      svg += '<text class="fl-sub" x="43" y="' + (y + 13) + '">' + PH + '</text>';
      svg += '<text class="fl-val" x="238" y="' + (y + 3) + '" text-anchor="end">' + PH + '</text>';
    });
    svg += '</svg>';
    return svg;
  }

  /* 压力趋势：占位模式只画网格与两条虚线占位线 */
  function renderTrend() {
    var w = 286, h = 86;
    var grid = '';
    for (var g = 1; g <= 3; g++) {
      var gy = (h / 4 * g).toFixed(1);
      grid += '<line class="t-grid" x1="0" y1="' + gy + '" x2="' + w + '" y2="' + gy + '"/>';
    }
    var y1 = (h * 0.4).toFixed(1), y2 = (h * 0.66).toFixed(1);
    $('#trendSvg').innerHTML = grid +
      '<line class="t-line ph" x1="6" y1="' + y1 + '" x2="280" y2="' + y1 + '" stroke="#5ab9e6"/>' +
      '<line class="t-line ph" x1="6" y1="' + y2 + '" x2="280" y2="' + y2 + '" stroke="#8798a8"/>';
  }


  /* 详情打开期间仅刷新时钟；运行参数为占位符（客户尚未确定展示字段） */
  var liveTimer = null;
  function kpiHtml() {
    var kpis = [
      { k: '进站压力', u: 'MPa' },
      { k: '出站压力', u: 'MPa' },
      { k: '瞬时流量', u: '万Nm³/d' },
      { k: '介质温度', u: '°C' }
    ];
    return kpis.map(function (x) {
      return '<div class="kpi"><div class="k-label"><span>' + x.k + '</span><span class="k-delta">' + PH + '</span></div>' +
        '<div class="k-val">' + PH + '<em>' + x.u + '</em></div></div>';
    }).join('');
  }
  function startLive(st) {
    stopLive();
    $('#dtTime').textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    liveTimer = setInterval(function () {
      if (!detailOpen || currentStation !== st) { stopLive(); return; }
      $('#dtTime').textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    }, 2200);
  }
  function stopLive() { if (liveTimer) { clearInterval(liveTimer); liveTimer = null; } }

  function renderDetail(st) {
    document.title = st.name + ' · 川渝输气管网数字孪生监控台';

    $('#dtName').textContent = st.name;
    $('#stageCoord').textContent = 'E ' + st.lon.toFixed(4) + '° / N ' + st.lat.toFixed(4) + '°';
    $('#dtTime').textContent = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

    $('#flowWrap').innerHTML = flowSvg();
    $('#eqList').innerHTML = (st.equipment || EQUIP).map(function (e) {
      return '<div class="eq-row"><i></i>' + esc(e.name || e[0]) + '<span>' + PH + '</span></div>';
    }).join('');

    $('#kpiWrap').innerHTML = kpiHtml();

    renderTrend();
    startLive(st);

    var nAlarms = (st.events || []).length || 3;
    var rows = '';
    for (var ai = 0; ai < nAlarms; ai++) rows += '<div class="alarm-row"><i style="background:var(--ok)"></i><p>' + PH + '</p></div>';
    $('#alarmList').innerHTML = rows;

    $('#infoRows').innerHTML = [
      ['站场类型', st.type],
      ['投运年份', PH],
      ['设计压力', PH],
      ['设计输量', PH],
      ['值班定员', PH],
      ['站场坐标', st.lon.toFixed(4) + ', ' + st.lat.toFixed(4)]
    ].map(function (r) {
      return '<div class="info-row"><span>' + r[0] + '</span><b>' + esc(r[1]) + '</b></div>';
    }).join('');
  }

  // 详情页打开期间画面停更，先缓存站点周边 z15 瓦片，关闭详情时立刻是高清影像
  function warmStationTiles(s) {
    var jobs = [];
    // z15 特写（15×11）+ z12 过渡层（11×9），与俯冲期间的请求限制范围一致
    [[15, 7, 5], [12, 5, 4]].forEach(function (cfg) {
      var z = cfg[0], rx = cfg[1], ry = cfg[2];
      var c = project(s.lon, s.lat, z), n = 1 << z;
      var cx = Math.floor(c.x / TILE), cy = Math.floor(c.y / TILE);
      for (var dx = -rx; dx <= rx; dx++) {
        for (var dy = -ry; dy <= ry; dy++) {
          var x = cx + dx, y = cy + dy;
          if (x < 0 || x >= n || y < 0 || y >= n) continue;
          jobs.push({ hill: false, z: z, x: x, y: y });
        }
      }
    });
    // 高程阴影：z11（过渡层）与 z13（站点层）各预热站点周边，俯冲时无需临时请求
    [[11, 4, 3], [13, 2, 2]].forEach(function (cfg) {
      var z = cfg[0], rx = cfg[1], ry = cfg[2];
      var c = project(s.lon, s.lat, z), n = 1 << z;
      var cx = Math.floor(c.x / TILE), cy = Math.floor(c.y / TILE);
      for (var dx = -rx; dx <= rx; dx++) {
        for (var dy = -ry; dy <= ry; dy++) {
          var x = cx + dx, y = cy + dy;
          if (x < 0 || x >= n || y < 0 || y >= n) continue;
          jobs.push({ hill: true, z: z, x: x, y: y });
        }
      }
    });
    // 分片发送（每批 8 个，让出一帧）：避免进站瞬间一次性创建 200+ 并发请求
    var i = 0;
    function step() {
      for (var n = 0; n < 8 && i < jobs.length; n++, i++) {
        var it = jobs[i];
        // 预热请求的缺图失败不计入 tileFail：预热批次在返回动画期间才返回的异步错误不应表现为「返回途中瓦片失败增长」
        if (it.hill) getHill(it.z, it.x, it.y); else getTile(it.z, it.x, it.y, true);
      }
      if (i < jobs.length) laterDetail(step, 12);
    }
    step();
  }

  function openDetail(st) {
    var wasOpen = detailOpen;
    // 导航状态迁移：俯冲到达（diving → detail-loading/ready）或详情内直选上下站（detail-* → detail-*）；
    // 场景是否已就绪决定直接进入 detail-ready（命中缓存/已构建）还是 detail-loading（等待 skeleton/HUD 回执）
    if (navMachine) {
      var navN = navState();
      var sceneReady = !!(viewerReady && ((sceneReadyId === st.id && lastSceneId === st.id) || viewerCached[st.id]));
      if (navN && navN.phase === 'diving' && navN.stationId === st.id) {
        navSend({ type: 'OPEN', id: st.id, ready: sceneReady });
      } else {
        navSend({ type: 'SELECT', id: st.id, direct: true, ready: sceneReady, cached: !!viewerCached[st.id] });
      }
    } else detailSeq++;
    cancelDetailTimers();
    if (enterTimer) { clearTimeout(enterTimer); enterTimer = null; }
    currentStation = st;
    detailOpen = true;
    stopLoop();   // 地图被详情页覆盖：停主渲染循环节能，返回总览时 restartLoop
    activeId = st.id;
    renderList();
    viewerPost({ type: 'pf-viewer-resume', id: st.id });
    renderDetail(st);
    warmStationTiles(st);
    // 目标站场景是否已就绪：已就绪则直接重放俯冲；未就绪则显示加载层并按需发起构建，
    // 构建完成（pf-viewer-switched）后由 onViewerEvent 统一触发一次俯冲。
    if (sceneTimer) { clearTimeout(sceneTimer); sceneTimer = 0; }
    if (viewerReady && sceneReadyId === st.id && lastSceneId === st.id) {
      // 目标站场景已在查看器中：无需重建；相机由查看器按自身生命周期控制，
      // 加载层 HUD 若仍在显示（整场全息生成进行中）由 pf-holo-done 统一收起
    } else if (viewerReady && viewerCached[st.id]) {
      // 命中预构建缓存：不显示加载层，直接切换场景并播放缩短版全息转场，switched 回执后触发俯冲
      clearTimeout(skelTimer);
      finishSkelProgress();
      hideStageSkel();
      switchViewerStation(st);
    } else {
      showStageSkel(st, true);   // 详情面板打开时从头播放生成动画
      // 桌面端场景重建在独立 webview 进程，不会卡主线程，进站即可开始构建（enterStation 已提前发起）；
      // 浏览器端仍在主线程，延后到地图俯冲基本结束再切，避免动画掉帧。
      var swDelay = (wasOpen || isWebview) ? 0 : Math.max(0, DIVE_MS - MODEL_DELAY + 80);
      if (swDelay <= 0) switchViewerStation(st, { autoDive: false });
      else sceneTimer = setTimeout(function () { sceneTimer = 0; switchViewerStation(st, { autoDive: false }); }, swDelay);
      // 建场景时相机停在远景，俯冲由 switched 回执触发，避免与查看器内部俯冲重复
    }
    var p = stationScreen.get(st.id);
    if (p) {
      detailView.style.setProperty('--ox', p.x + 'px');
      detailView.style.setProperty('--oy', p.y + 'px');
    }
    detailView.classList.add('open');
    detailView.setAttribute('aria-hidden', 'false');
    document.body.classList.remove('entering');
    document.body.classList.add('detail-open');
    // 面板位置/宽度就绪后把安全区告诉查看器（scale 过渡结束后再补一次，避免取到缩放中的尺寸）
    postViewerInsets();
    laterDetail(postViewerInsets, 420);
    try { document.dispatchEvent(new CustomEvent('dt:select', { detail: { id: st.id } })); } catch (err) {}
    // 详情 scale 动画结束后做一次重排，强制 guest 视口跟上最终容器尺寸，
    // 再通知查看器按新视口重算画布（否则三维只占顶部一条、下方留黑）。
    if (isWebview) laterDetail(function () {
      reflowViewer();
      viewerPost({ type: 'pf-viewer-resize' });
      laterDetail(function () { viewerPost({ type: 'pf-viewer-resize' }); }, 300);
    }, 700);
  }

  function closeDetail() {
    // 两种可取消状态：详情已打开；或刚点击进站、尚在俯冲/等待打开详情（尚未 openDetail）
    var entering = !detailOpen && (!!enterTimer || mapView.classList.contains('diving'));
    if (!detailOpen && !entering) {
      if (enterTimer) { clearTimeout(enterTimer); enterTimer = null; }
      if (sceneTimer) { clearTimeout(sceneTimer); sceneTimer = 0; }
      return;
    }
    // 导航状态迁移：diving（取消俯冲）/ detail-*（关闭详情）→ returning；epoch 递增使过期回调失效
    var navClose = navSend({ type: 'CLOSE' });
    if (!navClose) detailSeq++;
    cancelDetailTimers();
    document.body.classList.remove('entering');
    if (enterTimer) { clearTimeout(enterTimer); enterTimer = null; }
    if (sceneTimer) { clearTimeout(sceneTimer); sceneTimer = 0; }
    if (warpTimer) { clearTimeout(warpTimer); warpTimer = 0; var wEl = $('#warp'); if (wEl) wEl.classList.remove('on'); }
    clearTimeout(skelTimer); skelTimer = 0;
    hideStageSkel();
    hideQualityHint();
    if (!detailOpen) {
      // 俯冲中途取消（按 Esc / 切站）：终止俯冲动画与过渡态，平滑回到总览，不留悬挂标记
      if (anim) { cancelAnimationFrame(anim); anim = null; }
      diveTarget = null; diveZi = 0;
      activeId = null;
      viewerPost({ type: 'pf-viewer-pause' });
      startLoop();
      mapView.classList.remove('diving');
      var ovc = overviewView();
      ZMIN = Math.max(7.2, Math.min(8.2, ovc.zoom - 0.8));
      var zc = Math.max(ZMIN, ovc.zoom);
      overviewApplied = { lon: ovc.lon, lat: ovc.lat, zoom: zc };
      animateTo(ovc.lon, ovc.lat, zc, 700);
      renderList();
      // 返回动画结束：导航状态机 returning → overview（若期间又进站，epoch 已变，此回调自动作废）
      laterDetail(function () { navSend({ type: 'RETURN_DONE' }); }, 760);
      return;
    }
    stopLive();
    detailOpen = false;
    startLoop();   // 恢复地图主循环（详情态曾被暂停）
    // 若俯冲动画尚未结束（详情刚打开就返回），先终止俯冲并清空目标，
    // 否则俯冲的 rAF 会在返回总览动画期间继续改写 view
    if (anim) { cancelAnimationFrame(anim); anim = null; }
    diveTarget = null;
    diveZi = 0; // 立即恢复正常层级，详情淡出时露出的是站点尺度的高清瓦片
    var p = currentStation ? stationScreen.get(currentStation.id) : null;
    detailView.style.setProperty('--ox', (p ? p.x : W / 2) + 'px');
    detailView.style.setProperty('--oy', (p ? p.y : H / 2) + 'px');
    detailView.classList.remove('open');
    detailView.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('detail-open');
    // 详情关闭后暂停三维渲染，避免后台白耗 GPU
    viewerPost({ type: 'pf-viewer-pause' });
    postViewerInsets();
    document.title = '川渝输气管网 · 数字孪生监控台';
    var plateTitle = $('#dtName');
    if (plateTitle) plateTitle.textContent = '川渝输气管网数字孪生监控平台';
    hoverId = null;
    activeId = currentStation ? currentStation.id : null;
    renderList();
    var ov = overviewView();
    ZMIN = Math.max(7.2, Math.min(8.2, ov.zoom - 0.8));
    var zOv = Math.max(ZMIN, ov.zoom);
    overviewApplied = { lon: ov.lon, lat: ov.lat, zoom: zOv };
    // 详情页淡出后露出仍在站点尺度的地图，再连续拉回总览
    laterDetail(function () {
      mapView.classList.remove('diving');
      animateTo(ov.lon, ov.lat, zOv, 900);
    }, 260);
    laterDetail(function () { activeId = null; lastFrameDraw = 0; }, 1200);
    // 详情淡出 + 拉回总览完成后：导航状态机 returning → overview
    laterDetail(function () { navSend({ type: 'RETURN_DONE' }); }, 1220);
  }

  // 详情页内切换上/下一站（循环）
  function stepStation(delta) {
    if (!currentStation) return;
    var i = STATIONS.indexOf(currentStation);
    if (i < 0) return;
    var n = STATIONS.length;
    var next = STATIONS[(i + delta + n) % n];
    if (!next) return;
    openDetail(next);
  }

  $('#stageBackBtn').addEventListener('click', closeDetail);
  function toggleFullscreen() {
    // 对整个应用根节点全屏（F 键 / 主菜单「全屏」）
    if (!document.fullscreenElement) {
      var root = document.documentElement;
      if (root.requestFullscreen) root.requestFullscreen().catch(function () { });
    } else if (document.exitFullscreen) {
      document.exitFullscreen();
    }
  }
  document.addEventListener('fullscreenchange', function () {
    postViewerInsets();
  });

  /* ======================= 交付版交互 ======================= */
  var aboutModal = $('#aboutModal');
  var aboutReturnFocus = null;
  function setAboutText(id, text) { var el = $('#' + id); if (el) el.textContent = text == null || text === '' ? '—' : String(text); }
  // 关于面板的桌面端运行时信息（dt.app.info()，扁平结构，见项目总纲第四节 IPC 契约）
  var aboutInfoSeq = 0;
  function fmtAboutRuntime(info) {
    var parts = [];
    if (info.electron) parts.push('Electron ' + info.electron);
    if (info.chrome) parts.push('Chromium ' + info.chrome);
    if (info.node) parts.push('Node ' + info.node);
    return parts.length ? parts.join(' · ') : '—';
  }
  function fmtAboutContent(c) {
    if (!c || typeof c !== 'object') return '—';
    var stations = Array.isArray(c.stations) ? c.stations : [];
    var missing = Array.isArray(c.missing) ? c.missing : [];
    if (c.manifestOk === false) return '资源清单缺失或损坏（缺包站点回落演示场景）';
    if (missing.length) return '缺少 ' + missing.join('/') + '（缺包站点回落演示场景）';
    if (stations.length) return stations.length + ' 站齐全';
    return '—';
  }
  function loadAboutInfo() {
    var dtApp = window.dt && window.dt.app;
    var seq = ++aboutInfoSeq;
    if (!dtApp || typeof dtApp.info !== 'function') {
      // 浏览器预览 / 无 info 桥：明确标注环境，其余显示占位
      setAboutText('abVersion', '—');
      setAboutText('abBuild', '—');
      setAboutText('abRuntime', (window.dt && window.dt.isDesktop) ? '—' : '浏览器预览');
      setAboutText('abDataDir', '—');
      setAboutText('abLogDir', '—');
      setAboutText('abContent', '—');
      return;
    }
    var call;
    try { call = dtApp.info(); } catch (e) { call = Promise.reject(e); }
    Promise.resolve(call).then(function (info) {
      if (seq !== aboutInfoSeq) return;
      info = info && typeof info === 'object' ? info : {};
      setAboutText('abVersion', info.version ? 'v' + info.version : '—');
      setAboutText('abBuild', info.buildTime || '—');
      setAboutText('abRuntime', fmtAboutRuntime(info));
      setAboutText('abDataDir', info.dataDir || '—');
      setAboutText('abLogDir', info.logDir || '—');
      setAboutText('abContent', fmtAboutContent(info.content));
      var buildEl = $('#abBuild');
      if (buildEl) {
        var extra = [];
        if (info.commit) extra.push('commit ' + info.commit);
        if (info.sourceHash) extra.push('sha256 ' + String(info.sourceHash).slice(0, 12));
        buildEl.title = extra.join(' · ');
      }
    }, function () {
      if (seq !== aboutInfoSeq) return;
      ['abVersion', 'abBuild', 'abRuntime', 'abDataDir', 'abLogDir', 'abContent'].forEach(function (id) { setAboutText(id, '读取失败'); });
    });
  }
  function fillAbout() {
    var meta = GAS_DATA.meta || {};
    $('#abStations').textContent = STATIONS.length + ' 座';
    $('#abLinks').textContent = LINKS.length + ' 段';
    var note = '版本 ' + (meta.version || '—') + '，更新于 ' + (meta.updated || '—') + '。';
    if (meta.dataMode === 'DEMO') note += '当前为' + (meta.dataLabel || '演示数据') + '：' + (meta.source || '非实时生产数据') + '。';
    $('#abNote').textContent = note;
    $('#dataVersion').textContent = meta.version ? 'v' + meta.version : '—';
    var dl = document.querySelector('[data-demo-label]');
    if (dl) {
      dl.hidden = meta.dataMode !== 'DEMO';
      dl.title = meta.dataMode === 'DEMO' ? (meta.source || '当前为演示数据，非实时生产数据') : '';
    }
    if (aboutModal.classList.contains('open')) loadAboutInfo();
  }
  // 外部实时数据快照入口（P2）：校验/归一化由 js/state/data-snapshot.js 纯函数完成，
  // 这里只负责提交到 GAS_DATA/STATIONS 并刷新依赖数据的界面。
  function applySnapshot(snap) {
    if (!DataSnap) {
      var miss = ['数据快照模块未加载'];
      try { window.dispatchEvent(new CustomEvent('dt:snapshot-rejected', { detail: { errors: miss.slice() } })); } catch (e) {}
      return { ok: false, errors: miss };
    }
    var ids = STATIONS.map(function (s) { return s.id; });
    var res = DataSnap.normalize(GAS_DATA.meta || {}, snap, ids);
    if (!res.ok) {
      try { window.dispatchEvent(new CustomEvent('dt:snapshot-rejected', { detail: { errors: res.errors.slice() } })); } catch (e) {}
      return { ok: false, errors: res.errors };
    }
    GAS_DATA.meta = res.meta;
    var applied = [];
    res.stations.forEach(function (it) {
      var st = STATIONS.find(function (x) { return x.id === it.id; });
      if (!st) return;
      Object.keys(it.patch).forEach(function (k) { st[k] = it.patch[k]; });
      applied.push(it.id);
    });
    dataRevision++;
    fillAbout();
    renderFilterCounts();
    renderList();
    if (detailOpen && currentStation) renderDetail(currentStation);
    try {
      window.dispatchEvent(new CustomEvent('dt:snapshot', {
        detail: { revision: dataRevision, dataMode: res.meta.dataMode, ids: applied, meta: res.meta }
      }));
    } catch (e) {}
    return { ok: true, errors: [], revision: dataRevision, dataMode: res.meta.dataMode, applied: applied };
  }
  function focusableIn(el) {
    if (!el) return [];
    return Array.prototype.slice.call(el.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter(function (x) {
      return !x.disabled && x.offsetParent !== null;
    });
  }
  function openAbout() {
    aboutReturnFocus = document.activeElement;
    aboutModal.classList.add('open');
    aboutModal.setAttribute('aria-hidden', 'false');
    fillAbout();
    var f = focusableIn(aboutModal);
    if (f.length) f[0].focus();
  }
  function closeAbout() {
    aboutModal.classList.remove('open');
    aboutModal.setAttribute('aria-hidden', 'true');
    aboutInfoSeq += 1;
    if (aboutReturnFocus && aboutReturnFocus.focus) { try { aboutReturnFocus.focus(); } catch (e) {} }
    aboutReturnFocus = null;
  }
  $('#aboutBtn').addEventListener('click', openAbout);
  $('#aboutClose').addEventListener('click', closeAbout);
  aboutModal.addEventListener('click', function (e) {
    if (e.target === aboutModal) closeAbout();
  });
  aboutModal.addEventListener('keydown', function (e) {
    if (e.key !== 'Tab') return;
    var f = focusableIn(aboutModal);
    if (!f.length) return;
    var idx = f.indexOf(document.activeElement);
    if (e.shiftKey && (idx <= 0)) { f[f.length - 1].focus(); e.preventDefault(); }
    else if (!e.shiftKey && idx === f.length - 1) { f[0].focus(); e.preventDefault(); }
  });
  /* ======================= 侧栏收起 / 展开 ======================= */
  var sideEl = $('#side');
  function toggleSide(force) {
    var collapsed = typeof force === 'boolean' ? force : !sideEl.classList.contains('collapsed');
    sideEl.classList.toggle('collapsed', collapsed);
    var btn = $('#sideToggle');
    if (btn) { btn.classList.toggle('on', !collapsed); btn.title = collapsed ? '展开站场导航' : '收起站场导航'; }
    onChromeLayoutChange();
  }
  $('#sideToggle').addEventListener('click', function () { toggleSide(); });

  function gotoStation(s) {
    if (detailOpen) { openDetail(s); return; }
    // 列表被筛选隐藏时先恢复显示，避免用户找不到当前站
    if (s.status !== filterState && filterState !== 'all') { filterState = 'all'; renderFilterCounts(); renderList(); }
    enterStation(s);
  }

  /* ======================= 全局快捷键 ======================= */
  function isTyping(e) {
    var t = e.target;
    if (!t) return false;
    var tag = (t.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable;
  }
  document.addEventListener('keydown', function (e) {
    var k = e.key;
    if (aboutModal.classList.contains('open')) {
      if (k === 'Escape') { closeAbout(); e.preventDefault(); }
      return;
    }
    // 模态框 / 抽屉 / 菜单打开时拦截地图快捷键，避免操作穿透到底图
    if (document.querySelector('.modal.open, .dialog.open, #menubar.open')) return;
    if (isTyping(e)) {
      if (k === 'Escape' && e.target && e.target.id === 'stationSearch') e.target.blur();
      return;
    }
    if (k === 'Escape') {
      if (detailOpen) { closeDetail(); e.preventDefault(); }
      return;
    }
    if (k === '/' ) {
      if (!detailOpen) { toggleSide(false); $('#stationSearch').focus(); e.preventDefault(); }
      return;
    }
    if (detailOpen) {
      if (k === 'ArrowLeft') { stepStation(-1); e.preventDefault(); return; }
      if (k === 'ArrowRight') { stepStation(1); e.preventDefault(); return; }
      if (k === 'f' || k === 'F') { toggleFullscreen(); e.preventDefault(); return; }
      return;
    }
    if (k === 'ArrowLeft') { cancelMotion(); panByCanvas(110, 0); lastInteract = performance.now(); e.preventDefault(); return; }
    if (k === 'ArrowRight') { cancelMotion(); panByCanvas(-110, 0); lastInteract = performance.now(); e.preventDefault(); return; }
    if (k === 'ArrowUp') { cancelMotion(); panByCanvas(0, 80); lastInteract = performance.now(); e.preventDefault(); return; }
    if (k === 'ArrowDown') { cancelMotion(); panByCanvas(0, -80); lastInteract = performance.now(); e.preventDefault(); return; }
    if (k === 'Home') { fitOverview(); e.preventDefault(); return; }
    if (k === '+' || k === '=') { zoomStep(0.9); e.preventDefault(); return; }
    if (k === '-' || k === '_') { zoomStep(-0.9); e.preventDefault(); return; }
    if (k === 'm' || k === 'M') { toggleTilt(); e.preventDefault(); return; }
    if (k === 'p' || k === 'P') { togglePerfHud(); e.preventDefault(); return; }
  });

  /* ======================= 桌面端窗口控制（Electron 预加载桥） ======================= */
  (function initDesktop() {
    var dt = window.dt;
    if (!dt || !dt.isDesktop) return;
    document.body.classList.add('desktop');
    // 桌面端无系统标题栏：把窗口控制从隐藏容器移到标题栏右侧使其可见可聚焦
    var ctrl = document.querySelector('.win-ctrl');
    var hdRight = document.querySelector('.hd-right');
    if (ctrl && hdRight) hdRight.appendChild(ctrl);
    if (dt.win) {
      var bind = function (id, fn) { var el = $(id); if (el && fn) el.addEventListener('click', fn); };
      bind('#winMin', dt.win.minimize);
      bind('#winMax', dt.win.maximize);
      bind('#winClose', dt.win.close);
      if (dt.win.onMaximizeChange) {
        dt.win.onMaximizeChange(function (max) {
          var b = $('#winMax');
          if (b) {
            b.title = max ? '还原' : '最大化';
            b.setAttribute('aria-label', max ? '还原' : '最大化');
          }
        });
      }
    }
  })();

  /* ======================= 可观测性：渲染进程错误上报 + 崩溃恢复提示 ======================= */
  // 只在桌面桥存在时启用（浏览器预览直接跳过，零副作用）。
  // 上报要节流（同内容 2s 去重、每会话上限 20 条）并整段 try/catch：采集链路自身绝不影响业务。
  (function initObservability() {
    var dtApp = window.dt && window.dt.app;
    if (!dtApp) return;
    var DEDUPE_MS = 2000, MAX_REPORTS = 20, MAX_MSG = 500, MAX_STACK = 2000;
    var count = 0, lastKey = '', lastAt = 0;
    function clip(s, max) {
      s = s == null ? '' : String(s);
      return s.length > max ? s.slice(0, max) : s;
    }
    function report(p) {
      try {
        if (typeof dtApp.reportError !== 'function' || count >= MAX_REPORTS) return;
        var message = clip(p.message || '未知错误', MAX_MSG);
        var source = clip(p.source || '', 200);
        var line = p.line || 0, col = p.col || 0;
        var key = message + '|' + source + '|' + line + '|' + col;
        var now = Date.now();
        if (key === lastKey && now - lastAt < DEDUPE_MS) return;
        lastKey = key; lastAt = now; count += 1;
        var ret = dtApp.reportError({
          level: 'error',
          message: message,
          stack: clip(p.stack || '', MAX_STACK),
          source: source, line: line, col: col, ts: now
        });
        if (ret && typeof ret.catch === 'function') ret.catch(function () {});
      } catch (e) { /* 上报失败不得影响业务 */ }
    }
    window.addEventListener('error', function (ev) {
      try {
        // 资源加载失败（img/script 等）目标不是 window 且无 message，不按脚本异常上报
        if (ev && ev.target && ev.target !== window && !ev.message) return;
        report({
          message: ev && ev.message ? ev.message : '脚本错误',
          stack: ev && ev.error && ev.error.stack ? ev.error.stack : '',
          source: ev && ev.filename ? ev.filename : '',
          line: ev && ev.lineno ? ev.lineno : 0,
          col: ev && ev.colno ? ev.colno : 0
        });
      } catch (e) {}
    });
    window.addEventListener('unhandledrejection', function (ev) {
      try {
        var r = ev ? ev.reason : null;
        report({
          message: r && r.message ? r.message : ('未处理的 Promise 拒绝：' + (r == null ? 'unknown' : String(r))),
          stack: r && r.stack ? r.stack : '',
          source: 'unhandledrejection'
        });
      } catch (e) {}
    });
    // 主进程在渲染进程异常退出并自动 reload 后回调：{ attempts, ts }
    if (typeof dtApp.onRecovered === 'function') {
      try {
        dtApp.onRecovered(function (info) {
          try {
            var n = info && typeof info === 'object' ? Number(info.attempts) : Number(info);
            var msg = n > 0 ? '检测到界面异常退出，已自动恢复（第 ' + n + ' 次）' : '检测到界面异常退出，已自动恢复';
            if (window.DTLink && typeof window.DTLink.toast === 'function') window.DTLink.toast(msg, 'warn');
          } catch (e) {}
        });
      } catch (e) {}
    }
  })();

  /* ======================= 启动 ======================= */
  function tickClock() {
    var d = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    var el = $('#clockEl');
    if (el) {
      var week = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][d.getDay()];
      el.innerHTML = '<span>' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '</span>' +
        '<b>' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + ' <em>' + week + '</em></b>';
    }
  }
  tickClock();
  setInterval(tickClock, 1000);

  var lastFrameDraw = 0;
  var rafId = 0, looping = false;
  function canRunLoop() { return !document.hidden && !detailOpen && !bootHold; }
  // 启动地图主循环（幂等）；暂停后重新启动会清零帧率采样基线，避免把暂停时长算成掉帧
  function startLoop() {
    if (looping) return;
    looping = true;
    perf.last = 0;
    rafId = requestAnimationFrame(frame);
  }
  // 停止主循环：详情页覆盖、窗口隐藏、启动预热期间彻底停 rAF（而不是空转后 return）
  function stopLoop() {
    if (!looping) return;
    looping = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    perf.last = 0;
  }
  function frame(now) {
    if (!looping) return;
    rafId = requestAnimationFrame(frame);
    if (perf.last) {
      var pdt = now - perf.last;
      if (pdt > 0 && pdt < 500) perf.fps = perf.fps ? perf.fps * 0.9 + (1000 / pdt) * 0.1 : 1000 / pdt;
    }
    perf.last = now;
    if (!canRunLoop()) { stopLoop(); return; }
    // 交互期间满帧；静止态保留 30fps 上限以节省电量（仍有流向动画）
    var moving = stepMotion(now);
    if (!drag.on && !anim && !hoverId && !moving && now - lastFrameDraw < 33) return;
    lastFrameDraw = now;
    var t0 = performance.now();
    try {
      draw(now);
    } catch (err) {
      if (!frame.errAt || t0 - frame.errAt > 1000) {
        frame.errAt = t0;
        try { console.warn('[map] draw 异常', err); } catch (eL) {}
      }
    }
    var cost = performance.now() - t0;
    perf.ms = perf.ms ? perf.ms * 0.9 + cost * 0.1 : cost;
    prefetchTick(now);
    renderPerfHud(now);
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopLoop();
    else if (canRunLoop()) startLoop();
  });

  /* ======================= 启动预加载 ======================= */
  // 开场总览动画：从略微拉远的位置平滑推近到全览，加载界面淡出后调用
  function startIntro() {
    if (introTimer) clearTimeout(introTimer);
    introTimer = setTimeout(function () {
      introTimer = 0;
      var o2 = overviewView();
      ZMIN = Math.max(7.2, Math.min(8.2, o2.zoom - 0.8));
      var z = Math.max(ZMIN, o2.zoom);
      overviewApplied = { lon: o2.lon, lat: o2.lat, zoom: z };
      animateTo(o2.lon, o2.lat, z, 1200);
    }, 260);
    // 地图提示条 12 秒后弱化，避免长期占据画面
  }

  // 首屏所需瓦片清单：按当前（开场起点）视野 + 底图缓存外扩范围计算，
  // 与 drawTiles / drawHill 的取块规则一致，保证首帧画出来就是完整的。
  function bootTileList() {
    var out = [];
    function addLayer(z, getter) {
      var s = Math.pow(2, view.zoom - z);
      var c = project(view.lon, view.lat, z);
      // 与 renderBase 的离屏缓存同尺寸（画布 + 四边 BASE_PAD），不多取整圈冗余瓦片
      var vw = W + 2 * BASE_PAD, vh = H + 2 * BASE_PAD;
      var left = c.x - (vw / 2) / s, top = c.y - (vh / 2) / s;
      var right = left + vw / s, bottom = top + vh / s;
      var x0 = Math.floor(left / TILE), x1 = Math.floor(right / TILE);
      var y0 = Math.floor(top / TILE), y1 = Math.floor(bottom / TILE);
      var n = 1 << z;
      for (var x = x0; x <= x1; x++) {
        for (var y = y0; y <= y1; y++) {
          if (y < 0 || y >= n) continue;
          var xx = ((x % n) + n) % n;
          var t = getter(z, xx, y);
          if (t) out.push(t);
        }
      }
    }
    addLayer(tileZoom(), getTile);
    if (hillOn) addLayer(hillZoom(), getHill);
    return out;
  }

  // 预热首屏影像与高程瓦片：等全部解码完成再结束，进度按真实完成数上报
  function preloadBoot(onProgress) {
    return new Promise(function (resolve) {
      var list = bootTileList();
      var total = list.length || 1;
      var t0 = performance.now();
      var settled = false;
      function finish() {
        if (settled) return; settled = true;
        clearInterval(timer);
        // 预热瓦片首帧直接满不透明度显示，避免进入地图时再逐块渐显
        for (var i = 0; i < list.length; i++) { if (list[i].ok) list[i].t0 = 0; }
        resolve({ total: list.length });
      }
      if (!list.length) return finish();
      var timer = setInterval(function () {
        var done = 0;
        for (var i = 0; i < list.length; i++) { var t = list[i]; if (t.ok || t.fail) done++; }
        if (onProgress) onProgress(done / total, done, list.length);
        if (done >= list.length || performance.now() - t0 > 9000) finish();
      }, 40);
    });
  }

  // 预加载三维引擎（加载完成后查看器自行暂停渲染），返回是否就绪。
  // 超时不阻塞首屏继续展示，但记录显式失败态，详情页会显示原因与重试入口。
  function bootViewerAsync(timeoutMs) {
    return new Promise(function (resolve) {
      bootViewer();
      if (viewerReady) return resolve(true);
      var done = false;
      var ms = timeoutMs || 9000;
      function finish(ok) { if (done) return; done = true; resolve(!!ok); }
      viewerWaiters.push(function () { finish(true); });
      setTimeout(function () {
        if (viewerReady) { finish(true); return; }
        setViewerError('VIEWER_TIMEOUT', '三维引擎在 ' + Math.round(ms / 1000) + ' 秒内未就绪；首屏已正常展示，进入站场后可点击「重试」');
        finish(false);
      }, ms);
    });
  }

  // 首屏渲染：把整块底图先渲染进离屏缓存（此时加载界面还盖在上面），
  // 再画一帧主画布，加载界面淡出时地图已经是完整画面。
  function finishBoot() {
    return new Promise(function (resolve) {
      baseDirty = true;
      renderBase();
      bootHold = false;
      startLoop();
      requestAnimationFrame(function () {
        var t0 = performance.now();
        draw(t0);
        lastFrameDraw = t0;
        perf.last = t0; perf.fps = 0; perf.ms = 0;
        resolve(+(performance.now() - t0).toFixed(1));
      });
    });
  }

  function init() {
    // 默认开启 2.5D 倾斜沙盘；用户可点地图控件切回平面。
    // 必须在 resize 之前确定：倾斜态要按放大系数提高画布绘制分辨率
    tilted = true;
    mapView.classList.add('tilted');
    resize();
    // 桌面布局下停靠面板显隐 / 分隔条拖拽会改变地图视口尺寸，需跟随重算画布与坐标原点
    if (window.ResizeObserver) {
      new ResizeObserver(onViewportResize).observe(mapView);
    }
    renderList();
    renderFilterCounts();
    fillAbout();
    var ov = overviewView();
    // 缩放下限跟着总览走，避免缩到远景区时出现无影像
    ZMIN = Math.max(7.2, Math.min(8.2, ov.zoom - 0.8));
    // 首帧从略远位置起步，由 startIntro 推近到自适应总览（ov 已含画面尺寸与倾斜变换补偿）
    overviewApplied = { lon: ov.lon, lat: ov.lat, zoom: Math.max(ZMIN, ov.zoom) };
    view.lon = ov.lon; view.lat = ov.lat; view.zoom = Math.max(ZMIN, ov.zoom - 0.35);
    var defer = !!window.__DT_BOOT_DEFER;
    if (defer) bootHold = true;   // 由加载界面控制器接管：预热完成后再放行渲染与开场动画
    startLoop();
    if (!defer) {
      startIntro();
      // 空闲时预载三维引擎（加载完自动暂停渲染），首次进入详情无需等待
      var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 1800); };
      idle(function () { setTimeout(bootViewer, 300); }, { timeout: 3000 });
    }
    // 调试钩子（只读，供自动化验收）
    window.__dtApp = {
      gotoStation: function (id) { var s = STATIONS.find(function (x) { return x.id === id; }); if (s) gotoStation(s); },
      stepStation: stepStation,
      closeDetail: closeDetail,
      toggleFullscreen: toggleFullscreen,
      setFilter: setFilter,
      toggleSide: toggleSide,
      onChromeLayoutChange: onChromeLayoutChange,
      isDetailOpen: function () { return detailOpen; },
      navState: navState,
      navLog: function () { return navMachine ? navMachine.getLog() : []; },
      currentStation: function () { return currentStation ? currentStation.id : null; },
      perf: perfSnapshot,
      togglePerfHud: togglePerfHud,
      toggleTilt: toggleTilt,
      toggleHill: toggleHill,
      zoomStep: zoomStep,
      fitOverview: fitOverview,
      view: function () { return { lon: view.lon, lat: view.lat, zoom: view.zoom, zoomAnim: !!zoomAnim, inertia: !!inertia, animating: !!anim, hidden: document.hidden }; },
      panBounds: panBounds,
      hitAt: function (cx, cy) {
        var vx = cx - canvasOX, vy = cy - canvasOY;
        var s = hitStation(vx, vy);
        return { id: s ? s.id : null, x: vx, y: vy, detailOpen: detailOpen, diving: mapView.classList.contains('diving') };
      },
      labelCenter: function (id) {
        var p = stationScreen.get(id);
        if (!p || !p.label) return null;
        var L = p.label;
        return { x: canvasOX + L.x + L.w / 2, y: canvasOY + L.y + L.h / 2, rect: { x: L.x, y: L.y, w: L.w, h: L.h } };
      },
      overview: function () {
        var ov = overviewView();
        return { tilted: tilted, applied: { lon: overviewApplied.lon, lat: overviewApplied.lat, zoom: overviewApplied.zoom },
          fit: { lon: ov.lon, lat: ov.lat, zoom: ov.zoom } };
      },
      viewerReady: function () { return viewerReady; },
      viewerError: function () { return viewerError ? { code: viewerError.code, message: viewerError.message, recoverable: viewerError.recoverable, at: viewerError.at } : null; },
      retryViewer: retryViewer,
      loopRunning: function () { return looping; },
      bootDone: function () { return !bootHold; },
      applySnapshot: applySnapshot,
      dataMode: function () { return (GAS_DATA.meta && GAS_DATA.meta.dataMode) || 'DEMO'; },
      dataRevision: function () { return dataRevision; }
    };
  }

  // 加载界面控制器（index.html 内联脚本）调用的启动钩子
  window.__dtBoot = {
    init: init,
    preload: preloadBoot,
    viewer: bootViewerAsync,
    finish: finishBoot,
    intro: startIntro
  };

  window.addEventListener('resize', onViewportResize);

  // 没有加载控制器时（例如被其他页面直接嵌入）立即自启动
  if (!window.__DT_BOOT_DEFER) init();
})();
