
/* ============================================================
   管道程序化建模工具  Pipe Forge — 主程序（编辑端 + 展示端 VIEWER）
   单文件 Three.js 编辑器：折线画管 → 自动弯头/法兰/支墩/阀门

   本文件由 管道程序化建模工具.html 的内联脚本拆出（HTML 里只留 <script src>）。
   加载顺序有依赖：three.min.js / pako.js / utif.js / fbx-loader.js / sky.js 必须先于本文件，
   ui-v1.js / ui-v2.js / ui-v3.js / shot-mode.js / audit-mode.js 在本文件之后执行。

   【跨脚本只读契约】下列 window 属性被 HTML 里的桥接脚本和自动化验收读取，改名会连带改坏：
     __pfCurrentStation / __pfPendingStation / __pfPreviewShownFor   切站与点云预览的协调状态
     __pfViewerReady                                                 引擎就绪标志
     PF.getViewState / PF.cacheStats / PF.cancelCamAnim …             宿主 iframe 与验收用的只读 API
   其余 window.__pf* 是调试/性能探针（tools/*.mjs 会采样），新增沿用 __pf 前缀即可。

   【语法基线】运行环境是 Chromium（浏览器 / Electron），ES6 可用；历史代码混用 var，
   新增代码用 const/let，不为了统一风格回头改老代码。
   ============================================================ */
(function () {
  'use strict';
  const T = THREE;
  const PI = Math.PI, D2R = PI / 180;
  const V3 = (x, y, z) => new T.Vector3(x, y, z);
  // 可视化只读模式：仅允许观察（旋转/缩放/平移），禁止选中、拖拽与编辑
  const VIEWER = document.body.classList.contains('viewer');
  // 手柄屏幕尺寸基准（像素）：箭头 84 / 中心方块 18 / 折点方块 26 / 轴头字母 13。
  // 只在最前面声明一次，避免「先调用后声明」的 TDZ 问题。
  const GIZ_AXIS_PX = 72, GIZ_CENTER_PX = 16, GIZ_NODE_PX = 22, GIZ_TAG_PX = 12;

  /* ---------------- 展示端时序常量 ----------------
     展示端所有超时/间隔集中在这里，调性能或适配慢机器只改这一处。 */
  const PF_TIMING = {
    VIEWER_READY_DELAY: 80,      // 引擎初始化完成到上报 ready 的间隔（让首帧画面先出来）
    ENV_WARM_DELAY: 350,         // ready 后预热环境贴图 / PMREM 着色器（否则首次进站同步编译卡约 0.6s）
    PRELOAD_FIRST_DELAY: 2200,   // 首次后台预构建延后到宿主开场动画之后，避免抢主线程把地图缩放拖卡
    PRELOAD_STEP_DELAY: 900,     // 两台站之间的预构建间隔
    PRELOAD_WAIT_MAX: 2500,      // 预热排队等待外部贴图解码的最长时间
    SWITCH_WAIT_MAX: 1800        // 切站时等待贴图/几何到位的最长时间
  };

  /* ---------------- 渲染 ---------------- */
  const app = document.getElementById('app');
  // 早期回执通道：渲染器初始化失败时 pfReply 还未定义，需要一条不依赖后续代码的上报路径
  function pfEarlyReply(d) {
    if (window.__viewerBridge && typeof window.__viewerBridge.post === 'function') {
      try { window.__viewerBridge.post(d); return; } catch (err) {}
    }
    try { window.parent.postMessage(d, location.protocol === 'file:' ? '*' : location.origin); } catch (err) {}
  }
  // 致命失败：向宿主回执 pf-viewer-error，并在视图内直接给出可读错误页（不再白屏/黑屏）
  function pfFatal(code, message) {
    window.__pfViewerFatal = { code: code, message: message, at: Date.now() };
    pfEarlyReply({ type: 'pf-viewer-error', code: code, message: message, fatal: true });
    try {
      if (!app) return;
      app.innerHTML = '';
      var box = document.createElement('div');
      box.setAttribute('role', 'alert');
      box.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:32px;background:radial-gradient(120% 100% at 50% 42%,#0a2244 0%,#05142c 55%,#030d1e 100%);color:#dbe9f6;font:15px/1.8 "Microsoft YaHei","PingFang SC",sans-serif;text-align:center;z-index:9999;';
      box.innerHTML = '<div><div style="font-size:18px;font-weight:600;margin-bottom:8px;">三维视图初始化失败</div>' +
        '<div style="color:#9db4c8;">' + String(message || '').replace(/[<>]/g, '') + '</div>' +
        '<div style="color:#6f88a3;font-size:13px;margin-top:10px;">错误码：' + String(code || '') + '。请检查显卡驱动或点击宿主「重试」。</div></div>';
      app.appendChild(box);
    } catch (e) {}
  }
  // 截图导出（exportPNG）会先 render 再 toDataURL，同一任务内可读，无需常开缓冲
  let renderer;
  try {
    renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: false });
  } catch (err) {
    pfFatal('WEBGL_INIT_FAIL', '当前环境无法创建 WebGL 渲染上下文（' + (err && err.message ? err.message : '未知原因') + '）');
    throw err;
  }
  // 上下文丢失/恢复：阻止默认行为让浏览器有机会恢复；丢失期间通知宿主显示可恢复错误态，恢复后回执复位
  var pfCtxLost = false;
  renderer.domElement.addEventListener('webglcontextlost', function (ev) {
    ev.preventDefault();
    pfCtxLost = true;
    pfEarlyReply({ type: 'pf-viewer-error', code: 'WEBGL_CONTEXT_LOST', message: '三维渲染上下文丢失，正在尝试恢复…', recoverable: true });
  }, false);
  renderer.domElement.addEventListener('webglcontextrestored', function () {
    pfCtxLost = false;
    try { resize(); } catch (e) {}
    try { applyQuality(); } catch (e) {}
    pfEarlyReply({ type: 'pf-viewer-restored' });
  }, false);
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(app.clientWidth, app.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  if (T.ACESFilmicToneMapping) {
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;   // === DAY-ENV-SYNC: 白昼曝光 ===
  }
  if ('outputEncoding' in renderer && T.sRGBEncoding) renderer.outputEncoding = T.sRGBEncoding;
  app.appendChild(renderer.domElement);

  const scene = new T.Scene();
  scene.background = new T.Color(0xd9e2e8);

  const camera = new T.PerspectiveCamera(48, app.clientWidth / app.clientHeight, 0.1, 500);
  const cam = { target: V3(1.5, 0.6, 2.0), theta: 0.78, phi: 0.95, radius: 26, minPhi: 0.12, maxPhi: 1.45, spd: 1 };
  if (/close=1/.test(location.search)) { cam.target = V3(-6, 1.3, 0); cam.theta = 1.15; cam.phi = 1.12; cam.radius = 5.3; }
  /* ---------------- 展示端站点相机配置 ----------------
     编辑端按站点设置初始角度/距离/目标点与缩放（半径、俯仰）限制，随项目 ui.siteCam 存档与发布；
     展示端 viewerLoadSaved 读入 ui 后由 applyStationView 应用。null = 未启用（沿用展示端默认镜头）。 */
  const SITE_CAM_DEFAULT = { theta: 0.66, phi: 1.05, minRadius: 2.2, maxRadius: 180, minPhi: 0.12, maxPhi: 1.45 };
  var stationCamCfg = null;
  function normSiteCam(sc) {
    if (!sc || typeof sc !== 'object') return null;
    var f = function (v, d, lo, hi) {
      v = +v; if (!isFinite(v)) v = d;
      if (lo != null && v < lo) v = lo;
      if (hi != null && v > hi) v = hi;
      return v;
    };
    var minPhi = f(sc.minPhi, SITE_CAM_DEFAULT.minPhi, 0.02, 1.55);
    var maxPhi = f(sc.maxPhi, SITE_CAM_DEFAULT.maxPhi, 0.05, 1.56);
    if (maxPhi < minPhi + 0.02) maxPhi = Math.min(1.56, minPhi + 0.02);
    var minR = f(sc.minRadius, SITE_CAM_DEFAULT.minRadius, 0.5, 500);
    var maxR = f(sc.maxRadius, SITE_CAM_DEFAULT.maxRadius, 0.5, 2000);
    if (maxR < minR) maxR = minR;
    var radius = f(sc.radius, Math.max(minR, Math.min(maxR, 42)), minR, maxR);
    var t = (sc.t && sc.t.length >= 3) ? [f(sc.t[0], 0, -1e5, 1e5), f(sc.t[1], 0, -1e5, 1e5), f(sc.t[2], 0, -1e5, 1e5)] : null;
    return {
      theta: f(sc.theta, SITE_CAM_DEFAULT.theta, -1e5, 1e5),
      phi: f(sc.phi, SITE_CAM_DEFAULT.phi, minPhi, maxPhi),
      radius: radius, minRadius: minR, maxRadius: maxR,
      minPhi: minPhi, maxPhi: maxPhi, t: t
    };
  }
  // 展示端按站场 id 取相机配置：优先本次读取到的 ui（发布包或本机存档），再退回 PF_STATIONS 记录
  function siteCamOf(id) {
    try {
      var m = window.__pfSiteUi;
      if (m && m[id] && m[id].siteCam) return normSiteCam(m[id].siteCam);
      var rec = window.PF_STATIONS && window.PF_STATIONS[id];
      if (rec && rec.ui && rec.ui.siteCam) return normSiteCam(rec.ui.siteCam);
    } catch (e) {}
    return null;
  }
  function applyCam() {
    const p = cam.phi, t = cam.theta, r = cam.radius;
    camera.position.set(
      cam.target.x + r * Math.sin(p) * Math.sin(t),
      cam.target.y + r * Math.cos(p),
      cam.target.z + r * Math.sin(p) * Math.cos(t)
    );
    camera.lookAt(cam.target);
    camera.updateMatrixWorld();  // 同步世界矩阵：滚轮内即时 applyCam 后射线拾取才用新姿态，避免缩放漂移/反向
    if (handlesG) scaleGizmos();
  }
  applyCam();

  // === DAY-ENV-SYNC === 灯光（白昼）：与 UE5 风格可视化设计 · 白昼参数一致
  // 太阳仰角 42°、方位 35°；天光偏冷蓝、地面反弹偏暖灰；补光为冷色天光
  const DAY = {
    skyAzim: 35, skyElev: 42, turbidity: 1.2, rayleigh: 4.0, mieC: 0.001, mieG: 0.78,
    skyGain: 0.080, skyTint: [0.56, 0.88, 1.42], envIbl: 0.50,
    sunColor: 0xfff4e2, sunPos: [30, 47, 43], sunInt: 1.55, sunCard: 1.3,
    hemiSky: 0xb4d0f5, hemiGround: 0x9a917f, hemiInt: 0.50,
    fillColor: 0xcfe2ff, fillPos: [40, 18, 46], fillInt: 0.20,
    groundBounce: 0x9a917f, exposure: 1.04
  };
  const hemi = new T.HemisphereLight(DAY.hemiSky, DAY.hemiGround, DAY.hemiInt);
  scene.add(hemi);
  const sun = new T.DirectionalLight(DAY.sunColor, DAY.sunInt);
  sun.position.set(DAY.sunPos[0], DAY.sunPos[1], DAY.sunPos[2]);
  sun.castShadow = true;
  // === SHADOW-NO-MOIRE === 阴影贴图抗自阴影摩尔纹（大面积地面在斜射光下的「波浪纹」）：
  // 1) 贴图默认 4096（展示端高档），单 texel 覆盖从 ~8.6cm 降到 ~4.3cm；V-03 起按画质档分档
  //    （高 4096 / 中 2048 / 低 1024，见 setShadowQuality 与 applyQuality）；
  // 2) normalBias 沿接收面法线偏移，专门消除平面自阴影；深度 bias 只做小幅兜底，避免整体浮影。
  sun.shadow.mapSize.set(4096, 4096);
  const sc = sun.shadow.camera;
  sc.left = -88; sc.right = 88; sc.top = 88; sc.bottom = -88; sc.near = 1; sc.far = 220;
  sun.shadow.bias = -0.00025;
  sun.shadow.normalBias = 0.05;
  sun.shadow.radius = 1.4;
  scene.add(sun);
  const fill = new T.DirectionalLight(DAY.fillColor, DAY.fillInt);
  fill.position.set(DAY.fillPos[0], DAY.fillPos[1], DAY.fillPos[2]);
  scene.add(fill);

  // === DAY-ENV-SYNC === 白昼天空（Preetham 大气散射）+ 实时环境反射（CubeCamera 捕捉同一套天空）
  function dayDirFrom(azimDeg, elevDeg) {
    const er = elevDeg * Math.PI / 180, ar = azimDeg * Math.PI / 180;
    return new T.Vector3(Math.cos(er) * Math.sin(ar), Math.sin(er), Math.cos(er) * Math.cos(ar)).normalize();
  }
  const DAY_DIR = dayDirFrom(DAY.skyAzim, DAY.skyElev);
  function applyDaySky(u) {
    u.sunPosition.value.copy(DAY_DIR).multiplyScalar(450000);
    u.turbidity.value = DAY.turbidity;
    u.rayleigh.value = DAY.rayleigh;
    u.mieCoefficient.value = DAY.mieC;
    u.mieDirectionalG.value = DAY.mieG;
    u.skyGain.value = DAY.skyGain;
    u.skyTint.value.setRGB(DAY.skyTint[0], DAY.skyTint[1], DAY.skyTint[2]);
  }
  const sky = new T.Sky();
  sky.scale.setScalar(4000);
  sky.frustumCulled = false;
  sky.renderOrder = -2;
  sky.material.toneMapped = false;   // 天空线性输出，由主渲染器的 sRGB 编码输出，避免二次映射
  sky.material.depthWrite = false;
  scene.add(sky);
  const skyU = sky.material.uniforms;
  skyU.up.value.set(0, 1, 0);
  applyDaySky(skyU);

  // === DEEP-DAY-3D-BG === 展示端「科技网格光场」三维背景（仅 deepday 主题显示）：
  // 1) 地面网格是真实 3D 平面（与世界地面平行，y = ST.groundY - 0.02），世界坐标重算线条，
  //    随镜头旋转/俯仰/缩放保持正确透视，不再依赖屏幕空间贴图；
  // 2) 天穹是跟随相机的球面着色器，世界空间垂直渐变 + 地平线辉光带（无朝日方向亮斑，四周亮度对称），
  //    地平线位置由镜头真实决定，与地面网格在远处自然衔接。
  var deepBgG = new T.Group();
  deepBgG.name = 'pfDeepBg';
  deepBgG.visible = false;
  scene.add(deepBgG);
  var deepDomeMat = new T.ShaderMaterial({
    side: T.BackSide, depthTest: false, depthWrite: false,
    uniforms: {
      uTop: { value: new T.Color(0x061527).convertSRGBToLinear() },
      uMid: { value: new T.Color(0x0c2c4a).convertSRGBToLinear() },
      uHor: { value: new T.Color(0x2f86b8).convertSRGBToLinear() },
      uBot: { value: new T.Color(0x04101e).convertSRGBToLinear() }
    },
    vertexShader: [
      'varying vec3 vDir;',
      'void main(){',
      '  vDir = position;',
      '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
      '  gl_Position = projectionMatrix * mv;',
      '  gl_Position.z = gl_Position.w;',   // 始终落在远平面（无限远）
      '}'
    ].join('\n'),
    fragmentShader: [
      'uniform vec3 uTop, uMid, uHor, uBot;',
      'varying vec3 vDir;',
      'void main(){',
      '  vec3 d = normalize(vDir);',
      '  float e = d.y;',
      '  vec3 col = mix(uMid, uTop, smoothstep(0.03, 0.42, e));',
      '  float hb = exp(-abs(e) * 11.0);',
      '  col = mix(col, uHor, hb * 0.88);',
      '  col = mix(col, uBot, smoothstep(0.0, 0.30, -e));',
      '  gl_FragColor = vec4(col, 1.0);',
      '}'
    ].join('\n')
  });
  var deepDome = new T.Mesh(new T.SphereGeometry(1, 32, 16), deepDomeMat);
  deepDome.scale.setScalar(100);
  deepDome.frustumCulled = false;
  deepDome.renderOrder = -3;
  deepDome.onBeforeRender = function (r1, s1, cam3) {
    // 天穹球心跟随当前渲染相机（含环境反射 CubeCamera），方向向量始终以相机为中心
    if (cam3) { deepDome.position.copy(cam3.position); deepDome.updateMatrixWorld(); }
  };
  deepBgG.add(deepDome);
  var deepGridMat = new T.ShaderMaterial({
    transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide,
    extensions: { derivatives: true },
    uniforms: {
      uColor: { value: new T.Color(0x3f9fe0).convertSRGBToLinear() },
      uColorHi: { value: new T.Color(0x8fdcff).convertSRGBToLinear() },
      uCell: { value: 4.0 }, uMajor: { value: 5.0 },
      uFadeStart: { value: 130.0 }, uFadeEnd: { value: 430.0 },
      uOpacity: { value: 1.0 },
      uCenter: { value: new T.Vector2(0, 0) }
    },
    vertexShader: [
      'varying vec3 vW;',
      'void main(){',
      '  vec4 wp = modelMatrix * vec4(position, 1.0);',
      '  vW = wp.xyz;',
      '  gl_Position = projectionMatrix * viewMatrix * wp;',
      '}'
    ].join('\n'),
    fragmentShader: [
      'uniform vec3 uColor, uColorHi;',
      'uniform float uCell, uMajor, uFadeStart, uFadeEnd, uOpacity;',
      'uniform vec2 uCenter;',
      'varying vec3 vW;',
      'float pfGridLine(vec2 p, float s, float w){',
      '  vec2 c = p / s;',
      '  vec2 g = abs(fract(c - 0.5) - 0.5) / max(fwidth(c), vec2(1e-5));',
      '  float l = min(g.x, g.y);',
      '  return 1.0 - min(l / w, 1.0);',
      '}',
      'void main(){',
      '  vec2 p = vW.xz;',
      '  float d = distance(p, uCenter);',
      '  float fade = 1.0 - smoothstep(uFadeStart, uFadeEnd, d);',
      '  fade *= fade;',
      '  float minor = pfGridLine(p, uCell, 1.0);',
      '  float major = pfGridLine(p, uCell * uMajor, 1.35);',
      '  float core = 1.0 - smoothstep(0.0, 150.0, d);',
      '  vec3 col = mix(uColor, uColorHi, major);',
      '  float a = (minor * 0.22 + major * 0.46) * fade * uOpacity;',
      '  float sheet = core * 0.055 * fade * uOpacity;',
      '  gl_FragColor = vec4(col * a + uColor * sheet, a + sheet);',
      '}'
    ].join('\n')
  });
  var deepGrid = new T.Mesh(new T.PlaneGeometry(1400, 1400, 1, 1), deepGridMat);
  deepGrid.rotation.x = -Math.PI / 2;
  deepGrid.position.y = -0.02;
  deepGrid.renderOrder = -1;
  deepGrid.frustumCulled = false;
  deepBgG.add(deepGrid);
  function pfDeepGridSync() {
    // 网格平面始终与站场模型地面平行并贴合其标高（随站点 groundY 变化）；高亮中心跟随观察目标
    deepGrid.position.y = (typeof ST !== 'undefined' ? (+ST.groundY || 0) : 0) - 0.02;
    var tx = (typeof cam !== 'undefined' && cam && cam.target) ? cam.target.x : 0;
    var tz = (typeof cam !== 'undefined' && cam && cam.target) ? cam.target.z : 0;
    deepGridMat.uniforms.uCenter.value.set(tx, tz);
  }

  // === REFLECT-ENV-V2 === HDR 环境反射：
  // - HalfFloat Cube 捕捉真实场景（天空 + 当前管道/模型/地面），不再只有天空+地面色块；
  // - PMREM 生成粗糙度预过滤链，光滑金属反射清晰、粗糙面高光自然扩散；
  // - 场景编辑/主题切换/观察中心移动后按需重拍（节流合并），编辑器和展示端共用同一套。
  var envRT = null, envCamera = null, envPMGen = null, envPM = null;
  var envDirty = true, envLastCapture = 0, envLastTry = 0, envCaptureCount = 0;
  var envLastPos = new T.Vector3(1e9, 0, 0);
  function envMarkDirty() { envDirty = true; }
  function envCaptureNow(force) {
    if (!envRT || !envCamera || !envPMGen) return false;
    var now = performance.now();
    if (!force && now - envLastTry < 90) return false;
    envLastTry = now;
    var hidden = [];
    function hide(o) { if (o && o.visible) { o.visible = false; hidden.push(o); } }
    hide(grid); hide(bgG); hide(handlesG); hide(checkG);
    // 外部 FBX/模型库构件不参与环境实拍：个别模型含退化几何/异常贴图，CubeCamera 一旦拍到 NaN 像素，
    // PMREM 卷积会把 NaN 扩散到整张环境贴图，导致所有 PBR 材质全黑；程序化站场本身已足够提供反射内容。
    if (typeof modelsG !== 'undefined') hide(modelsG);
    if (typeof snapG !== 'undefined') hide(snapG);
    if (typeof measureG !== 'undefined') hide(measureG);
    var extra = [];
    scene.traverse(function (o) {
      if (!o.visible) return;
      if (o.isSprite || o.isLine || o.isPoints) { o.visible = false; extra.push(o); }
    });
    // 深背景白昼模式：正常渲染时天空球隐藏，但环境反射仍需白昼天空，捕获时临时显示。
    var deepSkyRestore = false;
    if (window.__pfDeepBg && typeof sky !== 'undefined' && sky && !sky.visible) { sky.visible = true; deepSkyRestore = true; }
    // 环境相机贴近当前观察中心：近景金属能反射周围管道/建筑/天空
    envCamera.position.set(cam.target.x, Math.max(1.6, cam.target.y), cam.target.z);
    envCamera.updateMatrixWorld(true);
    // 捕捉期间去掉 2D 背景色（legacy 色彩管理下 0xd9e2e8 是线性 0.85，会把整个环境照得过亮）
    var envPrevBg = scene.background, envPrevFog = scene.fog;
    scene.background = null; scene.fog = null;
    // 关键：捕捉时先断开旧环境贴图，否则材质会把旧 IBL 也画进新环境，反复重拍会自激增亮
    var envPrevEnv = scene.environment;
    scene.environment = null;
    try { envCamera.update(renderer, scene); } catch (e) { console.warn('环境捕捉失败', e); }
    scene.environment = envPrevEnv;
    scene.background = envPrevBg; scene.fog = envPrevFog;
    for (var i = 0; i < extra.length; i++) extra[i].visible = true;
    for (var j = 0; j < hidden.length; j++) hidden[j].visible = true;
    if (deepSkyRestore && typeof sky !== 'undefined' && sky) sky.visible = false;
    try {
      var rt = envPMGen.fromCubemap(envRT.texture);
      if (rt) {
        if (envPM && envPM !== rt) envPM.dispose();
        envPM = rt;
        scene.environment = envPM.texture;
        envDirty = false;
        envLastCapture = performance.now();
        envLastPos.copy(envCamera.position);
        envCaptureCount++;
        return true;
      }
    } catch (e) { console.warn('PMREM 生成失败', e); }
    envDirty = false;
    return false;
  }
  try {
    var envHdr = false;
    if (renderer.capabilities.isWebGL2) {
      envHdr = !!(renderer.extensions.get('EXT_color_buffer_float') || renderer.extensions.get('EXT_color_buffer_half_float') || renderer.extensions.get('OES_texture_half_float'));
    } else {
      envHdr = !!renderer.extensions.get('OES_texture_half_float');
    }
    envRT = new T.WebGLCubeRenderTarget(256, {
      format: T.RGBAFormat, type: envHdr ? T.HalfFloatType : T.UnsignedByteType,
      generateMipmaps: false, minFilter: T.LinearFilter, magFilter: T.LinearFilter
    });
    envCamera = new T.CubeCamera(0.15, 9000, envRT);
    envPMGen = new T.PMREMGenerator(renderer);
    try { envPMGen.compileCubemapShader(); } catch (e) {}
    // 首次实拍放到渲染循环里做：此时 grid / bgG / handlesG 等后续 const 已完成初始化
  } catch (e) { console.warn('环境反射初始化失败', e); }

  /* ---------------- 材质 ---------------- */
  /* ---- 屏幕空间 AO 改为只遮蔽环境光/IBL 间接光，不再压暗太阳直射高光 ----
     共享 uniform 对象：所有 PBR 材质在 onBeforeCompile 里直接引用同一组对象，
     AO pass 更新一次即可对所有材质生效（不再在最终成片上统一相乘）。 */
  var pfAOUni = {
    tAO: { value: null },
    on: { value: 0 },
    res: { value: new T.Vector2(1024, 768) }
  };
  var pfWhite1 = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, T.RGBAFormat);
  pfWhite1.needsUpdate = true;
  pfAOUni.tAO.value = pfWhite1;
  function pfAttachAO(m) {
    if (!m || !m.isMeshStandardMaterial) return false;
    if (m.userData && m.userData.__pfAOAttached) return true;
    if (!m.userData) m.userData = {};
    m.userData.__pfAOAttached = true;
    var prev = m.onBeforeCompile;
    m.onBeforeCompile = function (shader, renderer2) {
      if (typeof prev === 'function') { try { prev.call(this, shader, renderer2); } catch (e) {} }
      shader.uniforms.tPFAO = pfAOUni.tAO;
      shader.uniforms.uPFAOOn = pfAOUni.on;
      shader.uniforms.uPFAORes = pfAOUni.res;
      shader.fragmentShader = 'uniform sampler2D tPFAO;\nuniform float uPFAOOn;\nuniform vec2 uPFAORes;\n' + shader.fragmentShader;
      // 法线兜底：顶点法线为零向量（FBX 退化面）时 normalize(0) 会得到 NaN，经 HDR 缓冲 + Bloom 会扩散成黑块；
      // 这里在光照计算前把非法法线归一化/兜底为合法单位向量
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\n  { float pfNL = length( normal ); normal = ( pfNL > 1e-6 && pfNL < 1e20 ) ? normal / pfNL : vec3( 0.0, 0.0, 1.0 ); geometryNormal = normal; }'
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_end>',
        '#include <lights_fragment_end>\n  { float pfAOv = texture2D(tPFAO, gl_FragCoord.xy / uPFAORes).r; pfAOv = mix(1.0, pow(clamp(pfAOv, 0.0, 1.0), 1.2), uPFAOOn); reflectedLight.indirectDiffuse *= pfAOv; reflectedLight.indirectSpecular *= pfAOv; }'
      );
    };
    // 每个材质的 shader.uniforms 都会被独立保存，这里必须让 onBeforeCompile 对每个材质执行一次
    m.customProgramCacheKey = function () { return 'pfpbr:' + m.uuid; };
    m.needsUpdate = true;
    return true;
  }

  /* ---- 通用 PBR 材质明暗 / 饱和度：给所有 MeshStandard/Physical 材质注入同一段颜色分级 ----
     明暗 = 线性亮度倍率；饱和度 = 围绕 Rec.709 亮度做线性插值（0 灰阶 / 1 原色 / 2 高饱和）。
     参数挂在 material.userData.__pfGrade，不需要重建贴图，拖动滑杆只更新 uniform。 */
  function pfAttachGrade(m) {
    if (!m || !m.isMeshStandardMaterial) return false;
    if (m.userData && m.userData.__pfGrade) return true;
    if (!m.userData) m.userData = {};
    const g = { brightness: { value: 1 }, saturation: { value: 1 } };
    m.userData.__pfGrade = g;
    const prev = m.onBeforeCompile;
    m.onBeforeCompile = function (shader, renderer2) {
      if (typeof prev === 'function') { try { prev.call(this, shader, renderer2); } catch (e) {} }
      shader.uniforms.uPFBright = g.brightness;
      shader.uniforms.uPFSat = g.saturation;
      shader.fragmentShader = 'uniform float uPFBright;\nuniform float uPFSat;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n  { float pfL = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)); diffuseColor.rgb = mix(vec3(pfL), diffuseColor.rgb, uPFSat) * uPFBright; }'
      );
    };
    pfAttachAO(m);
    m.needsUpdate = true;
    return true;
  }
  function pfSetGrade(m, bri, sat) {
    if (!m || !m.isMeshStandardMaterial) return;
    pfAttachGrade(m);
    const g = m.userData && m.userData.__pfGrade;
    if (!g) return;
    const b = (bri == null || !isFinite(+bri)) ? 1 : Math.max(0.05, Math.min(4, +bri));
    const s = (sat == null || !isFinite(+sat)) ? 1 : Math.max(0, Math.min(4, +sat));
    g.brightness.value = b;
    g.saturation.value = s;
  }
  const mat = (c, r, m, extra) => {
    const x = new T.MeshStandardMaterial({ color: c, roughness: r, metalness: m });
    x.toneMapped = false;
    if (extra) Object.assign(x, extra);
    pfAttachAO(x);
    return x;
  };

  /* ---- 程序化涂装/金属贴图：不依赖外部图片，打开即用 ---- */
  function texRand(seed) {
    let s = (seed || 1) >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  }
  const hexCss = n => '#' + ('000000' + n.toString(16)).slice(-6);
  function paintTexture(hex, opt) {
    opt = opt || {};
    const S = 512, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d'), rnd = texRand(opt.seed || 7);
    g.fillStyle = hexCss(hex);
    g.fillRect(0, 0, S, S);
    // 大块色差：阳光暴晒、喷涂厚薄不均
    for (let i = 0; i < 26; i++) {
      const x = rnd() * S, y = rnd() * S, rr = 28 + rnd() * 120;
      const gr = g.createRadialGradient(x, y, 0, x, y, rr);
      const dark = rnd() < 0.58;
      gr.addColorStop(0, dark ? 'rgba(28,22,14,.10)' : 'rgba(255,248,226,.10)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
    }
    // 细颗粒/橘皮（不再画长刷痕，避免像木纹）
    for (let i = 0; i < 3600; i++) {
      const x = rnd() * S, y = rnd() * S, s = 0.7 + rnd() * 2.2;
      g.fillStyle = rnd() < .5 ? 'rgba(255,250,235,.04)' : 'rgba(20,14,8,.038)';
      g.fillRect(x, y, s, s);
    }
    // 划痕
    for (let i = 0; i < 22; i++) {
      const x = rnd() * S, y = rnd() * S, l = 8 + rnd() * 40;
      g.strokeStyle = 'rgba(245,240,225,.065)';
      g.lineWidth = 0.7;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + l, y + (rnd() - .5) * 10); g.stroke();
    }
    if (opt.rust !== false) {
      // 零星锈点/泥点，集中在少量区域
      for (let i = 0; i < 44; i++) {
        const x = rnd() * S, y = rnd() * S, rr = 1 + rnd() * 7;
        const gr = g.createRadialGradient(x, y, 0, x, y, rr);
        gr.addColorStop(0, 'rgba(102,57,24,.13)');
        gr.addColorStop(.7, 'rgba(86,49,22,.07)');
        gr.addColorStop(1, 'rgba(86,49,22,0)');
        g.fillStyle = gr; g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
      }
    }
    const t = new T.CanvasTexture(c);
    t.wrapS = t.wrapT = T.MirroredRepeatWrapping;
    t.repeat.set(1, 1);   // 尺度交给几何 UV（一张 = UV_TILE 米），这里不再重复
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1);
    if (T.sRGBEncoding) t.encoding = T.sRGBEncoding;
    t.needsUpdate = true;
    return t;
  }
  function paintBump(opt) {
    opt = opt || {};
    const S = 256, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d'), rnd = texRand((opt.seed || 7) + 99);
    g.fillStyle = '#808080'; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 26; i++) {
      const x = rnd() * S, y = rnd() * S, rr = 12 + rnd() * 55;
      const gr = g.createRadialGradient(x, y, 0, x, y, rr);
      gr.addColorStop(0, rnd() < .5 ? 'rgba(255,255,255,.18)' : 'rgba(0,0,0,.18)');
      gr.addColorStop(1, 'rgba(128,128,128,0)');
      g.fillStyle = gr; g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
    }
    for (let i = 0; i < 2600; i++) {
      const x = rnd() * S, y = rnd() * S, s = .7 + rnd() * 2.2;
      g.fillStyle = rnd() < .5 ? 'rgba(255,255,255,.22)' : 'rgba(0,0,0,.18)';
      g.fillRect(x, y, s, s);
    }
    const t = new T.CanvasTexture(c);
    // 必须跟着 UV 重复：管道 UV 沿轴会跑很远，Clamp 会把边缘像素拉成一条条亮带
    t.wrapS = t.wrapT = T.MirroredRepeatWrapping;
    t.repeat.set(1, 1);
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1);
    t.needsUpdate = true;
    return t;
  }
  function metalTexture(hex, opt) {
    opt = opt || {};
    const S = 512, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d'), rnd = texRand(opt.seed || 11);
    const grain = opt.grain == null ? 1 : opt.grain;
    g.fillStyle = hexCss(hex); g.fillRect(0, 0, S, S);
    // 拉丝：沿管轴的细长丝纹
    for (let i = 0; i < 420; i++) {
      const x = rnd() * S, y = rnd() * S, len = 30 + rnd() * 300;
      g.strokeStyle = rnd() < .55 ? `rgba(255,255,255,${.12 * grain})` : `rgba(24,29,34,${.10 * grain})`;
      g.lineWidth = .5 + rnd() * 1.3;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rnd() - .5) * 2, y + len); g.stroke();
    }
    for (let i = 0; i < 3000; i++) {
      const x = rnd() * S, y = rnd() * S;
      g.fillStyle = rnd() < .5 ? `rgba(255,255,255,${.06 * grain})` : `rgba(0,0,0,${.05 * grain})`;
      g.fillRect(x, y, 1 + rnd() * 1.5, 1 + rnd() * 1.5);
    }
    const t = new T.CanvasTexture(c);
    t.wrapS = t.wrapT = T.MirroredRepeatWrapping;
    t.repeat.set(1, 1);
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1);
    if (T.sRGBEncoding) t.encoding = T.sRGBEncoding;
    t.needsUpdate = true;
    return t;
  }
  function paintMaterial(hex, opt) {
    opt = opt || {};
    const m = new T.MeshStandardMaterial({
      map: paintTexture(hex, opt),
      bumpMap: paintBump(opt),
      bumpScale: opt.bump === undefined ? 0.0014 : opt.bump,
      roughness: opt.rough === undefined ? 0.52 : opt.rough,
      metalness: opt.metal === undefined ? 0.08 : opt.metal,
      color: 0xffffff,
      envMapIntensity: 0.58
    });
    m.toneMapped = true;
    pfAttachAO(m);
    return m;
  }
  function metalMaterial(hex, opt) {
    opt = opt || {};
    const m = new T.MeshStandardMaterial({
      map: metalTexture(hex, opt),
      bumpMap: paintBump(opt),
      bumpScale: 0.0008,
      roughness: opt.rough === undefined ? 0.29 : opt.rough,
      metalness: 0.86,
      color: 0xffffff,
      envMapIntensity: 0.85
    });
    m.toneMapped = true;
    pfAttachAO(m);
    return m;
  }
  // 程序化粗糙度扰动：细微拉丝/磨损变化，避免金属整面镜面般均匀
  const pfRoughTex = (function () {
    var S = 128, c = document.createElement('canvas'); c.width = c.height = S;
    var g = c.getContext('2d'), rnd = texRand(7331);
    var img = g.createImageData(S, S);
    function vn(x, y) {
      var xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
      function h(a, b) { var n = Math.sin(a * 127.1 + b * 311.7 + 3.3) * 43758.5453; return n - Math.floor(n); }
      var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
      return (h(xi, yi) * (1 - u) + h(xi + 1, yi) * u) * (1 - v) + (h(xi, yi + 1) * (1 - u) + h(xi + 1, yi + 1) * u) * v;
    }
    for (var y = 0; y < S; y++) for (var x = 0; x < S; x++) {
      // 沿 X 拉长的丝纹 + 细颗粒，值域压缩在 190~255（0.75~1.0），只做轻微粗糙度变化
      var n = vn(x * 0.09, y * 0.32) * 0.55 + vn(x * 0.35, y * 0.35) * 0.25 + rnd() * 0.20;
      var v = Math.max(190, Math.min(255, Math.round(192 + n * 62)));
      var i = (y * S + x) * 4; img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    var t = new T.CanvasTexture(c);
    t.wrapS = t.wrapT = T.MirroredRepeatWrapping; t.repeat.set(1, 1);
    t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1);
    return t;
  })();
  function pfAttachRoughMap(m) {
    if (m && m.isMeshStandardMaterial && !m.roughnessMap) { m.roughnessMap = pfRoughTex; m.needsUpdate = true; }
  }
  const MAT = {
    yellow: paintMaterial(0xE0A000, { seed: 21, rough: 0.50, metal: 0.08, bump: 0.0026, rust: true }),
    yellow2: paintMaterial(0xCC8F04, { seed: 26, rough: 0.55, metal: 0.08, bump: 0.0018, rust: false }),
    white: paintMaterial(0xE6E4DC, { seed: 29, rough: 0.62, metal: 0.03, bump: 0.0016, rust: false }),
    red: paintMaterial(0xC9251C, { seed: 33, rough: 0.50, metal: 0.08, bump: 0.0022, rust: true }),
    silver: metalMaterial(0xC9CED2, { seed: 41, rough: 0.25 }),
    vessel: metalMaterial(0xC2C7CA, { seed: 73, rough: 0.30, grain: 0.28 }),
    steel: metalMaterial(0x8C9196, { seed: 46, rough: 0.34 }),
    weld: mat(0x272C30, 0.94, 0.03),   // 现场焊缝：暗灰、哑光，不与面漆抢色
    dark: mat(0x40464B, 0.55, 0.5),
    blue: paintMaterial(0x1B4FA8, { seed: 51, rough: 0.48, metal: 0.10, bump: 0.0012, rust: true }),
    gearBlue: paintMaterial(0x1E7AD6, { seed: 52, rough: 0.46, metal: 0.10, bump: 0.0010, rust: false }),
    flange: metalMaterial(0x9EA3A8, { seed: 56, rough: 0.30 }),
    conc: mat(0xAEB0AB, 0.95, 0.02),
    concDark: mat(0x0B0A09, 0.99, 0.01),   // 现场支墩的深色混凝土底座
    concPad: mat(0x3A3D39, 0.97, 0.02),    // 现场小支墩的浅灰混凝土垫块
    groundHole: mat(0x07090A, 1.0, 0.0),   // 管道入地口：套在管壁上的黑色护套
    basePlate: mat(0x3C4043, 0.55, 0.20),   // 支墩钢底板/托板，比管道法兰更深
    steelFlat: new T.MeshStandardMaterial({ color: 0x8C9196, roughness: 0.4, metalness: 0.8, flatShading: true }),
    pt: mat(0xE8EEF3, 0.32, 0.25),      // 折点手柄
    ptSel: mat(0xFFC53D, 0.3, 0.3),     // 当前选中折点
    axisX: new T.MeshBasicMaterial({ color: 0xE0362B }),   // 三轴手柄 X（红，不受光照影响）
    axisY: new T.MeshBasicMaterial({ color: 0x12B85C }),   // 三轴手柄 Y（绿）
    axisZ: new T.MeshBasicMaterial({ color: 0x2F6FE0 }),   // 三轴手柄 Z（蓝）
    // 双轴平面手柄（拖方块＝同时改两个方向）：颜色沿用该平面的法向轴
    planeXY: new T.MeshBasicMaterial({ color: 0x2F6FE0, transparent: true, opacity: 0.20, side: T.DoubleSide }),
    planeYZ: new T.MeshBasicMaterial({ color: 0xE0362B, transparent: true, opacity: 0.20, side: T.DoubleSide }),
    planeZX: new T.MeshBasicMaterial({ color: 0x12B85C, transparent: true, opacity: 0.20, side: T.DoubleSide }),
    // 精细构件用
    valve: mat(0x33566E, 0.46, 0.42),   // 铸铁阀体（深蓝灰）
    valve2: mat(0x2A475A, 0.5, 0.4),
    bolt: mat(0x6E757B, 0.34, 0.9),     // 螺栓/螺母
    gasket: mat(0x43362A, 0.92, 0.04),  // 缠绕垫片（深褐灰）
    glass: new T.MeshStandardMaterial({ color: 0xCBE4E8, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.55 }),
    plate: mat(0x5E8FB5, 0.42, 0.35),   // 铭牌
    // 手轮 / 附件（阀体上）
    handle: mat(0x3C4247, 0.45, 0.72),
    handle2: mat(0x3C4247, 0.45, 0.72),
    // 程序化梯子：参考图里的木色防滑踏板
    wood: mat(0x9A6B32, 0.86, 0.04),
    // 编辑手柄与预览（带自发光，浅色场景里也清楚）
    hPt: mat(0xEAF2FA, 0.28, 0.18),
    hPt0: mat(0x37D0FF, 0.3, 0.2),
    hArc: mat(0xFF8A1F, 0.36, 0.3),
    hUp: mat(0x2FBF71, 0.36, 0.3),
    preview: mat(0x2ED0FF, 0.32, 0.2)
  };
  // 所有 PBR 材质挂 AO 注入（包含直接 new 出来的 glass / steelFlat）
  Object.keys(MAT).forEach(k => { if (MAT[k] && MAT[k].isMeshStandardMaterial) pfAttachAO(MAT[k]); });
  // 涂装/金属补粗糙度扰动贴图
  ['yellow', 'yellow2', 'white', 'red', 'blue', 'gearBlue', 'silver', 'vessel', 'steel', 'flange', 'valve', 'valve2', 'bolt', 'plate', 'handle', 'handle2', 'dark', 'basePlate', 'steelFlat', 'wood'].forEach(k => pfAttachRoughMap(MAT[k]));
  MAT.glass.toneMapped = false;
  MAT.weld.toneMapped = true;
  MAT.gasket.toneMapped = true;     // 深色垫片不再被强光打成白线
  MAT.gasket.side = T.DoubleSide;   // 垫片是薄环，双面可见，避免中缝透出背景
  MAT.groundHole.side = T.DoubleSide; // 入地口暗面双面，保证俯视时盖住地面
  // 三轴箭头永远画在最前面：不会被管道/设备挡住，仍保持可点击
  [MAT.axisX, MAT.axisY, MAT.axisZ, MAT.planeXY, MAT.planeYZ, MAT.planeZX].forEach(m => {
    m.depthTest = false;
    m.depthWrite = false;
    m.toneMapped = false;
  });
  Object.keys(MAT).forEach(k => { if ('envMapIntensity' in MAT[k]) MAT[k].envMapIntensity = 0.6; });
  MAT.silver.envMapIntensity = 0.80; MAT.vessel.envMapIntensity = 0.88;
  MAT.steel.envMapIntensity = 0.76; MAT.flange.envMapIntensity = 0.76; MAT.bolt.envMapIntensity = 0.76;
  // 手柄自发光：保证在浅色地面和高光管身上也清楚可辨
  MAT.hArc.emissive.set(0x522400); MAT.hArc.emissiveIntensity = 1.35;
  MAT.hUp.emissive.set(0x0a3d1e);  MAT.hUp.emissiveIntensity = 1.35;
  MAT.hPt0.emissive.set(0x0d4353); MAT.hPt0.emissiveIntensity = 1.25;
  MAT.preview.emissive.set(0x0a3340); MAT.preview.emissiveIntensity = 0.8;
  // 给材质起名，GLB 导出时保留语义
  Object.keys(MAT).forEach(k => { if (MAT[k] && !MAT[k].name) MAT[k].name = k; });
  MAT.yellow.userData = { key: 'yellow' };
  MAT.red.userData = { key: 'red' };
  MAT.silver.userData = { key: 'silver' };

  /* ---------------- 世界尺度 UV（贴图不再拉伸） ----------------
     全局约定：一张 512² 贴图 = UV_TILE 米 × UV_TILE 米，所有涂装/金属材质 repeat=(1,1)。
     内置几何（Cylinder / Lathe / Box / Extrude…）的 UV 是「每面 0~1」的参数化，
     同一个材质铺到 DN50 的短法兰和 DN500 的长管上密度差十倍，看上去就是拉长。
     这里按真实尺寸重算：
       · 旋转体（Cylinder / Lathe / Cone / Sphere）→ 环向按弧长、纵向按高度；
       · 其它（Box / Extrude / Ring / Plane…）→ 三平面 box 投影，按面法线选投影轴。
     只处理涂装/金属贴图材质；导入模型、梯子等自带 UV 的一律不碰。 */
  const UV_TILE = 1.25;                                  // 一张贴图对应的实际边长（米）
  const UV_REVOLVE = /^(Cylinder|Lathe|Cone|Sphere|Capsule)/;
  const UV_TEX = new Set();                              // 需要世界化 UV 的贴图（材质克隆也共享同一 Texture 实例）
  [MAT.yellow, MAT.yellow2, MAT.white, MAT.red, MAT.blue, MAT.gearBlue, MAT.silver, MAT.vessel, MAT.steel, MAT.flange]
    .forEach(m => { if (m && m.map) UV_TEX.add(m.map); });

  // 返回带世界尺度 UV 的新几何；原几何缓存结果，供重复使用同一 geometry 的网格直接复用
  function worldUVGeo(src) {
    if (!src || !src.attributes || !src.attributes.position) return null;
    if (src.userData && src.userData.__uvGeo) return src.userData.__uvGeo;
    // 注意：Cylinder / Box / Lathe 天生带 groups（side/top/bottom 材质槽），单材质时无害，
    // 真正的多材质（管道入地段）在 applyWorldUV 里已按「材质是数组」跳过，这里不能再拦。
    if (src.index && src.index.count % 3) return null;
    // 跳过的判据用「标记」而不是「几何类型」：
    // 扫掠管（tubeFromPath）与 mergeStatic 的合并件自己已经把 UV 算成世界尺度，打了 __keepUV；
    // 而 mergePieces 的合并件、toNonIndexed() 过的六角螺栓虽然 type 也叫 BufferGeometry，
    // 却仍然需要重算——按类型一刀切会把它们误伤成 uv=0 的纯色块。
    if (src.userData && src.userData.__keepUV) return null;
    // 没有 uv 属性的几何（多半是丢了 uv 的合并件）也必须重算，否则三维里就是一块死色
    if (!src.attributes.uv) { /* 落到下面的投影分支，值会整个重建 */ }

    const g = src.index ? src.toNonIndexed() : src.clone();
    const pa = g.attributes.position.array, cnt = g.attributes.position.count;
    if (!src.boundingBox) src.computeBoundingBox();
    const bb = src.boundingBox;
    const br = [[bb.min.x, bb.max.x], [bb.min.y, bb.max.y], [bb.min.z, bb.max.z]];
    const bc = br.map(r => (r[0] + r[1]) / 2);
    const uv = new Float32Array(cnt * 2);
    const srcUV = g.attributes.uv;
    const finish = () => {
      g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
      g.userData.__uvGeo = g;
      if (src.userData) src.userData.__uvGeo = g;
      return g;
    };
    const revolve = UV_REVOLVE.test(src.type || '');

    // 球面 / 圆环：参数化本身等距，按真实周长缩放原生 UV 就够
    // （投影法在球极点会把 uv 压成一点、圆环细管在轮廓处会被压成一条线）
    if (revolve && src.type === 'SphereGeometry' && srcUV) {
      const R = Math.max(1e-6, (bb.max.x - bb.min.x) / 2);
      const phiLen = PI * Math.min(1, Math.max(0.05, (bb.max.y - bb.min.y) / (2 * R)));
      const su = (PI * 2 * R) / UV_TILE, sv = (phiLen * R) / UV_TILE;
      for (let i = 0; i < cnt; i++) { uv[i * 2] = srcUV.getX(i) * su; uv[i * 2 + 1] = srcUV.getY(i) * sv; }
      return finish();
    }
    if (src.type === 'TorusGeometry' && srcUV) {
      // 圆环可能被转过（焊缝环就是 rotation.x=PI/2 平放的），不能写死用 Z 轴当管径方向。
      // 三轴里最薄的那一轴必然是管的直径，另外两轴相等且等于 2(R+r)。
      const sp = [bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z];
      const rTube = Math.min(sp[0], sp[1], sp[2]) / 2;
      const rRing = Math.max(sp[0], sp[1], sp[2]) / 2 - rTube;
      if (rTube > 1e-5 && rRing > 1e-5) {
        const su = (PI * 2 * rRing) / UV_TILE, sv = (PI * 2 * rTube) / UV_TILE;
        for (let i = 0; i < cnt; i++) { uv[i * 2] = srcUV.getX(i) * su; uv[i * 2 + 1] = srcUV.getY(i) * sv; }
        return finish();
      }
    }

    // 旋转轴不能假定是 Y：很多构件是 CylinderGeometry 旋转 90° 做出来的（接管、短颈、手轮轴）。
    // 端盖三角形的法线严格平行旋转轴，直接票选；两端开口的筒（无端盖）才退回"跨度最大的轴"。
    let axis = 1;
    if (revolve) {
      const vote = [0, 0, 0];
      for (let i = 0; i < cnt; i += 3) {
        const b = i * 3;
        const ax = pa[b], ay = pa[b + 1], az = pa[b + 2];
        const bx = pa[b + 3], by = pa[b + 4], bz = pa[b + 5];
        const qx = pa[b + 6], qy = pa[b + 7], qz = pa[b + 8];
        let nx = (by - ay) * (qz - az) - (bz - az) * (qy - ay);
        let ny = (bz - az) * (qx - ax) - (bx - ax) * (qz - az);
        let nz = (bx - ax) * (qy - ay) - (by - ay) * (qx - ax);
        const ln = Math.hypot(nx, ny, nz);
        if (ln < 1e-12) continue;
        nx /= ln; ny /= ln; nz /= ln;
        const n = [nx, ny, nz];
        for (let k = 0; k < 3; k++) if (Math.abs(n[k]) > 0.995) vote[k]++;
      }
      let best = -1, bv = 0, tie = false;
      for (let k = 0; k < 3; k++) if (vote[k] > bv) { bv = vote[k]; best = k; }
      for (let k = 0; k < 3; k++) if (k !== best && vote[k] === bv && bv > 0) tie = true;
      // 只有「唯一最高票」才算数：旋转体在 0°/90°/180°/270° 那几条棱上的径向法线
      // 恰好精确平行于另外两个坐标轴，票数会打成平局（实测 [80,0,80]），
      // 那时取第一个就等于把旋转轴认成了径向，整个筒身的 uv 全废。
      if (best >= 0 && !tie) axis = best;
      else {
        // 无端盖或票选平局：改用「垂直于轴的那个截面最接近圆形」来定轴。
        // 鼓形阀体最长的是径向（0.426）而不是轴（0.33），用跨度最大判会认错。
        const span = br.map(r => r[1] - r[0]);
        let bestR = Infinity;
        for (let k = 0; k < 3; k++) {
          const a = span[(k + 1) % 3], b = span[(k + 2) % 3];
          const lo = Math.min(a, b), hi = Math.max(a, b);
          const ratio = hi / Math.max(lo, 1e-6);
          if (ratio < bestR) { bestR = ratio; axis = k; }
        }
      }
    }
    const ax0 = (axis + 1) % 3, ax1 = (axis + 2) % 3;

    for (let i = 0; i < cnt; i += 3) {
      const b = i * 3;
      const P = [
        [pa[b], pa[b + 1], pa[b + 2]],
        [pa[b + 3], pa[b + 4], pa[b + 5]],
        [pa[b + 6], pa[b + 7], pa[b + 8]]
      ];
      // 面法线（比顶点法线更能决定该投到哪个平面）
      let nx = (P[1][1] - P[0][1]) * (P[2][2] - P[0][2]) - (P[1][2] - P[0][2]) * (P[2][1] - P[0][1]);
      let ny = (P[1][2] - P[0][2]) * (P[2][0] - P[0][0]) - (P[1][0] - P[0][0]) * (P[2][2] - P[0][2]);
      let nz = (P[1][0] - P[0][0]) * (P[2][1] - P[0][1]) - (P[1][1] - P[0][1]) * (P[2][0] - P[0][0]);
      const ln = Math.hypot(nx, ny, nz) || 1;
      nx /= ln; ny /= ln; nz /= ln;
      const nn = [nx, ny, nz];
      if (revolve && Math.abs(nn[axis]) > 0.995) {
        // 端面 / 圆盘面（法线基本平行旋转轴）：圆柱投影会把整个面卷成极坐标、沿半径拉成辐射条纹
        for (let k = 0; k < 3; k++) {
          uv[(i + k) * 2] = P[k][ax0] / UV_TILE;
          uv[(i + k) * 2 + 1] = P[k][ax1] / UV_TILE;
        }
      } else if (revolve) {
        // 环向：角度 × 该点半径 = 弧长；纵向：沿轴坐标。锥面各点半径不同也各自正确
        const U = [0, 0, 0], V = [0, 0, 0];
        let rSum = 0;
        for (let k = 0; k < 3; k++) {
          const d0 = P[k][ax0] - bc[ax0], d1 = P[k][ax1] - bc[ax1];
          const rr = Math.hypot(d0, d1);
          rSum += rr;
          U[k] = (rr > 1e-5 ? Math.atan2(d0, d1) : 0) * rr / UV_TILE;
          V[k] = P[k][axis] / UV_TILE;
        }
        const period = (rSum / 3) * PI * 2 / UV_TILE;       // 一圈的弧长（纹理单位）
        const uMax = Math.max(U[0], U[1], U[2]);
        for (let k = 0; k < 3; k++) if (uMax - U[k] > period * 0.5) U[k] += period;   // 跨 ±π 接缝时补齐
        for (let k = 0; k < 3; k++) {
          uv[(i + k) * 2] = U[k];
          uv[(i + k) * 2 + 1] = V[k];
        }
      } else if (src.type === 'ExtrudeGeometry' && Math.abs(nz) < 0.5) {
        // 挤出体的侧壁：轮廓常是斜的/圆弧，用平面投影会把整圈压扁成一块块色斑。
        // 这里沿轮廓按弧长展开（极坐标），与挤出的 Z 共同构成正交的 uv。
        const U = [0, 0, 0];
        let rSum = 0;
        for (let k = 0; k < 3; k++) {
          const d0 = P[k][0] - bc[0], d1 = P[k][1] - bc[1];
          const rr = Math.hypot(d0, d1);
          rSum += rr;
          U[k] = (rr > 1e-5 ? Math.atan2(d1, d0) : 0) * rr / UV_TILE;
        }
        const period = (rSum / 3) * PI * 2 / UV_TILE;
        const uMax = Math.max(U[0], U[1], U[2]);
        for (let k = 0; k < 3; k++) if (uMax - U[k] > period * 0.5) U[k] += period;
        for (let k = 0; k < 3; k++) {
          uv[(i + k) * 2] = U[k];
          uv[(i + k) * 2 + 1] = P[k][2] / UV_TILE;
        }
      } else {
        // 三平面 box 投影：|n| 最大的轴当法向，另外两轴就是 uv
        let au, av;
        if (Math.abs(ny) >= Math.abs(nx) && Math.abs(ny) >= Math.abs(nz)) { au = 0; av = 2; }
        else if (Math.abs(nx) >= Math.abs(nz)) { au = 2; av = 1; }
        else { au = 0; av = 1; }
        for (let k = 0; k < 3; k++) {
          uv[(i + k) * 2] = P[k][au] / UV_TILE;
          uv[(i + k) * 2 + 1] = P[k][av] / UV_TILE;
        }
      }
    }
    return finish();
  }

  // 对整个场景子树统一处理（必须在 mergeStatic 之前调用，否则合并后类型丢了就无法区分）
  function applyWorldUV(root) {
    root.traverse(o => {
      if (!o.isMesh || !o.geometry || !o.material) return;
      if (Array.isArray(o.material)) return;                  // 多材质（管道入地段）跳过
      const mp = o.material.map;
      if (!mp || !UV_TEX.has(mp)) return;
      const ng = worldUVGeo(o.geometry);
      if (ng && ng !== o.geometry) o.geometry = ng;
    });
  }

  /* ---------------- 地面标线（程序化贴图，红白 / 黄白相间） ---------------- */
  // 现场标线：白色反光漆宽带打底，沿长度等距印有「居中的彩色短方块」（红块偏方、黄段偏细长），
  // 色块四周留白，白带上还有等距的细分格接缝线。一个「色块间距」为一个周期。
  // UV 正确性：canvas 严格按物理尺寸 seg×w 等比绘制（1px≈1/PPM 米），配合几何 U=弧长/seg、
  // V=0..1 的映射，使贴图在三维物理空间各向等比，任意带宽/周期下色块都不会被拉伸变形。
  const MARK_TONES = {
    red:    { name: '红白相间', color: '#E5321E', white: '#EFEFE9', blockL: 0.24, blockW: 0.64 },
    yellow: { name: '黄白相间', color: '#F5B71A', white: '#EFEFE9', blockL: 0.30, blockW: 0.52 }
  };
  const MARK_TEX_PPM = 512;        // 每米贴图像素数（物理等比基准）
  const MARK_LIFT = 0.018;         // 贴地抬升（m），配合 polygonOffset 防止与地面/底图闪烁
  const MARK_DEF = { tone: 'red', w: 0.1, seg: 0.2 };
  const markTexCache = {};
  function markStripeTex(tone, seg, w) {
    const k = MARK_TONES[tone] ? tone : 'red';
    const period = Math.max(0.08, +seg || MARK_DEF.seg);
    const widthM = Math.max(0.02, +w || MARK_DEF.w);
    const key = k + '|' + period + '|' + widthM;
    if (markTexCache[key]) return markTexCache[key];
    const info = MARK_TONES[k];
    // 按物理尺寸等比定 canvas 像素：W/H ≈ period/widthM，UV 映射后像素不拉伸
    const W = Math.max(8, Math.round(period * MARK_TEX_PPM));
    const H = Math.max(8, Math.round(widthM * MARK_TEX_PPM));
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    // 白色反光漆打底
    g.fillStyle = info.white; g.fillRect(0, 0, W, H);
    // 周期起点处的细分格接缝线（贯穿带宽，模拟贴带/漆段接缝）
    const seam = Math.max(1, Math.round(H * 0.035));
    g.fillStyle = 'rgba(84, 80, 74, .42)';
    g.fillRect(0, 0, seam, H);
    // 彩色短块：居中，四周留白，右缘轻微不规则（模拟喷漆/磨损边界）
    const bw = Math.max(2, Math.round(W * info.blockL));
    const bh = Math.max(2, Math.round(H * info.blockW));
    const x0 = Math.round((W - bw) / 2), y0 = Math.round((H - bh) / 2);
    g.fillStyle = info.color;
    g.beginPath();
    g.moveTo(x0, y0); g.lineTo(x0 + bw, y0);
    for (let y = y0; y <= y0 + bh; y += 6) g.lineTo(x0 + bw + Math.sin(y * 0.5 + 1.1) * 1.3, y);
    g.lineTo(x0, y0 + bh); g.closePath(); g.fill();
    // 漆面颗粒与磨损：细碎浅/深斑点，避免大面积纯色塑料感
    const dust = Math.max(120, Math.round(W * H / 90));
    for (let i = 0; i < dust; i++) {
      const x = Math.random() * W, y = Math.random() * H;
      const dark = Math.random() < 0.55;
      g.fillStyle = dark
        ? `rgba(40,38,34,${0.04 + Math.random() * 0.07})`
        : `rgba(255,255,250,${0.05 + Math.random() * 0.10})`;
      const s = 0.8 + Math.random() * 2.2;
      g.fillRect(x, y, s, s * (0.5 + Math.random()));
    }
    // 两侧长边轻微压暗（漆层边缘积灰/过渡）
    const eg = g.createLinearGradient(0, 0, 0, H);
    eg.addColorStop(0, 'rgba(60,58,52,0.22)');
    eg.addColorStop(0.08, 'rgba(60,58,52,0)');
    eg.addColorStop(0.92, 'rgba(60,58,52,0)');
    eg.addColorStop(1, 'rgba(60,58,52,0.22)');
    g.fillStyle = eg; g.fillRect(0, 0, W, H);
    const t = new T.CanvasTexture(c);
    if (T.sRGBEncoding) t.encoding = T.sRGBEncoding;
    t.wrapS = T.RepeatWrapping;
    t.wrapT = T.ClampToEdgeWrapping;
    t.anisotropy = 8;
    t.needsUpdate = true;
    markTexCache[key] = t;
    return t;
  }
  const markMatCache = {};
  function markMat(tone, seg, w) {
    const k = MARK_TONES[tone] ? tone : 'red';
    const period = Math.max(0.08, +seg || MARK_DEF.seg);
    const widthM = Math.max(0.02, +w || MARK_DEF.w);
    const key = k + '|' + period + '|' + widthM;
    if (markMatCache[key]) return markMatCache[key];
    const m = new T.MeshStandardMaterial({
      map: markStripeTex(k, period, widthM), roughness: 0.78, metalness: 0.0,
      side: T.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4
    });
    m.name = 'mark_' + k;
    markMatCache[key] = m;
    return m;
  }
  // 沿地面折线生成等宽带状网格（圆角细分 + 局部垂直法向；UV 的 U=累计弧长/周期，V=横跨带宽 0..1）
  // 关键：法向始终垂直于局部切线，顶点到中心线距离恒为 half，U 严格等于中心线累计弧长/周期。
  // 旧版用「角平分线斜接 + 折点共享单个 U」会在拐角把带宽撑大 1/cos(θ/2) 倍却仍映射 V=0..1，
  // 导致色块被拉伸、斜切、撕裂；圆角细分后切线/法向连续、处处等比，直行与拐弯 UV 都正确。
  function markRibbonGeo(pts, w, seg, lift) {
    if (!pts || pts.length < 2) return null;
    const half = Math.max(0.02, +w || MARK_DEF.w) / 2;
    const period = Math.max(0.05, +seg || MARK_DEF.seg);
    const yLift = lift == null ? MARK_LIFT : lift;
    // 1) 去重复点
    const P = [];
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i];
      if (P.length && Math.hypot(q[0] - P[P.length - 1][0], q[2] - P[P.length - 1][2]) < 1e-3) continue;
      P.push([q[0], q[1] || 0, q[2]]);
    }
    if (P.length < 2) return null;

    // 2) 拐角圆弧细分：把每个折点变成一段与原两边相切的二次贝塞尔圆弧（G1 连续）
    const C = [P[0]];
    for (let i = 1; i < P.length - 1; i++) {
      const a = P[i - 1], b = P[i], c = P[i + 1];
      const l1 = Math.hypot(b[0] - a[0], b[2] - a[2]);
      const l2 = Math.hypot(c[0] - b[0], c[2] - b[2]);
      const u1x = (b[0] - a[0]) / l1, u1z = (b[2] - a[2]) / l1;
      const u2x = (c[0] - b[0]) / l2, u2z = (c[2] - b[2]) / l2;
      const dot = Math.max(-1, Math.min(1, u1x * u2x + u1z * u2z));
      const turn = Math.acos(dot);
      if (turn < 0.02) { C.push(b); continue; } // 近似直行，无需圆角
      const halfT = Math.tan(Math.min(turn, Math.PI * 0.92) / 2);
      // 切点回退距离：≤ 相邻边长的 40%，且圆角半径约 2.2*half（> half 防止内侧自交）
      const back = Math.min(l1 * 0.4, l2 * 0.4, half * 2.2 / (halfT || 1));
      const pIn = [b[0] - u1x * back, b[1], b[2] - u1z * back];
      const pOut = [b[0] + u2x * back, b[1], b[2] + u2z * back];
      C.push(pIn);
      const steps = Math.max(3, Math.min(18, Math.ceil(back * turn / Math.max(0.015, half * 0.7))));
      for (let s = 1; s < steps; s++) {
        const t = s / steps, mt = 1 - t;
        C.push([
          mt * mt * pIn[0] + 2 * mt * t * b[0] + t * t * pOut[0],
          b[1],
          mt * mt * pIn[2] + 2 * mt * t * b[2] + t * t * pOut[2]
        ]);
      }
      C.push(pOut);
    }
    C.push(P[P.length - 1]);

    // 3) 按中心线累计弧长 + 局部垂直法向生成带状网格与等比 UV
    const n = C.length;
    const pos = new Float32Array(n * 2 * 3), nor = new Float32Array(n * 2 * 3), uv = new Float32Array(n * 2 * 2);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      if (i) acc += Math.hypot(C[i][0] - C[i - 1][0], C[i][2] - C[i - 1][2]);
      const c0 = C[Math.max(0, i - 1)], c1 = C[Math.min(n - 1, i + 1)];
      let tx = c1[0] - c0[0], tz = c1[2] - c0[2];
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl; tz /= tl;
      const nx = -tz, nz = tx; // 单位左法向（垂直局部切线）
      const q = C[i], y = q[1] + yLift, u = acc / period;
      const L = i * 6, R = i * 6 + 3;
      pos[L] = q[0] + nx * half; pos[L + 1] = y; pos[L + 2] = q[2] + nz * half;
      pos[R] = q[0] - nx * half; pos[R + 1] = y; pos[R + 2] = q[2] - nz * half;
      nor[L + 1] = 1; nor[R + 1] = 1;
      const ul = i * 4, ur = i * 4 + 2;
      uv[ul] = u; uv[ul + 1] = 0; uv[ur] = u; uv[ur + 1] = 1;
    }
    const idx = new Uint32Array((n - 1) * 6);
    let k = 0;
    for (let i = 0; i < n - 1; i++) {
      const L0 = i * 2, R0 = i * 2 + 1, L1 = (i + 1) * 2, R1 = (i + 1) * 2 + 1;
      idx[k++] = L0; idx[k++] = L1; idx[k++] = R0;
      idx[k++] = R0; idx[k++] = L1; idx[k++] = R1;
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new T.BufferAttribute(nor, 3));
    geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
    geo.setIndex(new T.BufferAttribute(idx, 1));
    geo.userData.__keepUV = true;
    geo.computeBoundingSphere();
    return geo;
  }
  function markMesh(mk) {
    const g = new T.Group();
    const geo = markRibbonGeo(mk.pts, mk.w, mk.seg);
    if (!geo) return g;
    const mesh = new T.Mesh(geo, markMat(mk.tone, mk.seg, mk.w));
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.renderOrder = 2;
    g.add(mesh);
    return g;
  }
  function markLength(mk) {
    let L = 0;
    const pts = (mk && mk.pts) || [];
    for (let i = 0; i < pts.length - 1; i++) L += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2]);
    return L;
  }
  function markDefaultsObj() {
    const d = ST.defaults;
    return { tone: MARK_TONES[d.markTone] ? d.markTone : 'red', w: Math.max(0.05, Math.min(1.5, +d.markW || MARK_DEF.w)), seg: Math.max(0.1, Math.min(5, +d.markSeg || MARK_DEF.seg)) };
  }

  /* ---------------- 地面 ---------------- */
  function concreteTex() {
    const S = 1024, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    g.fillStyle = '#9EA1A2'; g.fillRect(0, 0, S, S);
    // 混凝土细粒
    for (let i = 0; i < 5200; i++) {
      const v = 150 + Math.random() * 40;
      g.fillStyle = `rgba(${v},${v},${v - 2},${0.035 + Math.random() * 0.05})`;
      const s = 0.8 + Math.random() * 1.2;
      g.fillRect(Math.random() * S, Math.random() * S, s, s);
    }
    // 分格缝 4 m 一格（贴图覆盖 32 m）
    const M = 32, px = S / M;
    g.strokeStyle = 'rgba(96,100,100,0.34)'; g.lineWidth = 1.1;
    for (let i = 0; i <= M; i += 4) {
      g.beginPath(); g.moveTo(i * px, 0); g.lineTo(i * px, S); g.stroke();
      g.beginPath(); g.moveTo(0, i * px); g.lineTo(S, i * px); g.stroke();
    }
    // 白色标识线 8 m
    g.strokeStyle = 'rgba(246,246,244,0.62)'; g.lineWidth = 1.8;
    for (let i = 0; i <= M; i += 8) {
      g.beginPath(); g.moveTo(i * px, 0); g.lineTo(i * px, S); g.stroke();
      g.beginPath(); g.moveTo(0, i * px); g.lineTo(S, i * px); g.stroke();
    }
    const t = new T.CanvasTexture(c);
    if (T.sRGBEncoding) t.encoding = T.sRGBEncoding;
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.anisotropy = 16;
    return t;
  }
  const groundTex = concreteTex();
  // === NO-DEFAULT-GROUND === 取消默认的混凝土场地地面：场景只保留天空 + 参考网格，地面由外部导入的场景模型自带
  const ground = null;

  // 地平参考网格（1 m）
  const grid = new T.GridHelper(160, 160, 0x8fa0a8, 0x9aa8ae);
  grid.position.y = 0.012;
  grid.renderOrder = 1;   // 始终压在底图之上，避免被底图平面盖住
  grid.material.opacity = 0.24;
  grid.material.transparent = true;
  scene.add(grid);

  // 底图放在独立组里，便于整体缩放 / 旋转 / 平移
  const bgG = new T.Group();
  bgG.position.y = 0.007;
  scene.add(bgG);

  /* ---------------- 状态 ---------------- */
  const ST = {
    pipes: [],
    valves: [],
    flanges: [],
    marks: [],          // 地面标线（红白 / 黄白相间，程序化色块贴图，物理等比 UV）
    devices: [],
    models: [],        // 导入的 FBX 模型
    modelMeta: [],     // 待恢复的模型元数据
    texLib: [],        // 用户补充的贴图文件
    sel: null,          // {type,id}
    mode: 'select',
    drawPts: [],
    groundY: 0,         // 默认地面标高（空场景/未命中场景表面时用）
    groundAuto: true,   // 入地时是否按场景表面自动找地面
    groundSleeve: 0.16, // 入地口黑色护套露出地面的高度（m），可在「显示」里调
    defaults: {
      dn: 0.4, y: 1.2, bend: 2.2, fl: 0, sup: 3.0, color: 'yellow', cap: true, jf: false,
      ladderForm: 'platform', ladderH: 1.6, ladderSteps: 5, ladderW: 0.85, ladderLen: 2.8,
      ladderRot: 0, ladderTone: 'yellow', ladderRail: true, ladderGuard: true, ladderAngle: 62,
      ladderHideStair: false, ladderHideSide: false, ladderHideTail: false, ladderTailStair: false,
      markTone: 'red', markW: 0.1, markSeg: 0.2
    },
    valveKind: 'plug',
    valveColor: 'yellow',
    deviceKind: 'vesselV',
    snap: true,
    ang: 90,
    detail: 1,
    bg: null,
    bgW: 30,
    bgAspect: 0.62,
    bgRot: 0,
    bgX: 0,
    bgZ: 0,
    bgShow: true,
    gridShow: true,
    measurePts: []
  };
  let uid = 1;
  const nid = () => 'o' + (uid++);

  /* ---------------- 站点项目（多项目）数据层 ---------------- */
  const PROJ_IDX_KEY = 'pipeforge:projects';
  const projKey = pid => 'pipeforge:proj:' + pid;
  const PROJ = {
    _idx: null,
    idx() {
      if (this._idx) return this._idx;
      let o = null;
      try { o = JSON.parse(localStorage.getItem(PROJ_IDX_KEY) || 'null'); } catch (e) {}
      if (!o || !Array.isArray(o.list)) o = { v: 1, list: [], current: '' };
      this._idx = o;
      return o;
    },
    list() { return this.idx().list.slice(); },
    current() { return this.idx().current || ''; },
    meta(id) { const k = id || this.current(); return this.idx().list.find(p => p.id === k) || null; },
    save() { try { localStorage.setItem(PROJ_IDX_KEY, JSON.stringify(this.idx())); return true; } catch (e) { return false; } },
    setCurrent(id) { this.idx().current = id; this.save(); },
    // 把项目关联到可视化中的站点 id，viewer 据此读取本地存档
    bind(id, stationId) {
      const m = this.meta(id);
      if (!m) return false;
      m.station = stationId || '';
      this.save();
      return true;
    },
    // 模型缓存按项目加前缀，避免不同站点的同 id 模型互相覆盖
    scope(mid) { const c = this.current(); return c ? c + '|' + mid : mid; }
  };
  // 按站点 id 找到绑定项目；未显式绑定时按站名做一次兜底匹配
  function stationProject(sid) {
    if (!sid) return null;
    const list = PROJ.list();
    let hit = list.find(p => p.station === sid);
    if (hit) return hit;
    const s = window.GAS_DATA && window.GAS_DATA.get ? window.GAS_DATA.get(sid) : null;
    if (s) {
      hit = list.find(p => (s.name && p.name.indexOf(s.name) >= 0) || (s.short && p.name.indexOf(s.short) >= 0));
      if (hit) return hit;
    }
    return null;
  }
  const newProjId = () => 'p' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);

  const DEV_NOZ = [];   // 设备接管法兰位置，用于让管端单法兰直接对接
  const AUTO_NOZ = [];  // 本次重建自动生成的接管（调试/统计）

  // 展示端多站场常驻缓存：每座站场构建到独立的 world/modelsG 组，切站只切换引用与可见性，
  // 因此这里用 let（编辑器模式始终只有当前一个组，行为不变）
  let world = new T.Group();
  scene.add(world);
  // 导入的 FBX 模型单独成组：rebuild() 只重建程序化管道，不会误删外部模型
  let modelsG = new T.Group();
  modelsG.name = '外部模型';
  scene.add(modelsG);
  const overlay = new T.Group();
  scene.add(overlay);
  var handlesG = new T.Group();
  overlay.add(handlesG);
  const measureG = new T.Group();
  overlay.add(measureG);
  const checkG = new T.Group();
  overlay.add(checkG);
  // 选中构件包围盒高亮
  const selBox = new T.Box3Helper(new T.Box3(), 0x3d7bff);
  selBox.visible = false;
  selBox.material.depthTest = false;
  selBox.material.transparent = true;
  selBox.material.opacity = 0.85;
  selBox.renderOrder = 9;
  overlay.add(selBox);
  // 吸附点提示（绿色=端点，青色=管身）
  const snapMark = new T.Mesh(
    new T.OctahedronGeometry(0.13, 0),
    new T.MeshBasicMaterial({ color: 0x37d0ff, transparent: true, opacity: 0.95, depthTest: false })
  );
  snapMark.visible = false;
  snapMark.renderOrder = 12;
  overlay.add(snapMark);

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

  /* ---------------- 细节等级 / 通用小工具 ---------------- */
  const DET = () => ST.detail || 1;
  // 圆周分段数随细节等级变化
  // 展示端（viewer）多站场常驻缓存：整体减面（径向分段 ×0.5、螺栓圈数量 ×0.5、直线加密步长 ×2），
  // 站场概览距离下观感基本不变，单站三角形数降到约 1/3~1/4，6 座站场可同时常驻显存；编辑器保持原精度。
  const seg = n => Math.max(5, Math.round(n * (VIEWER ? 0.38 : 1) * (DET() < 1 ? 0.7 : DET() > 1 ? 1.3 : 1)));
  const lodN = n => VIEWER ? Math.max(3, Math.round(n * 0.3)) : n;
  // 法兰螺栓数：按公称尺寸取接近标准的数量
  function boltCount(r) {
    let n = r >= 0.24 ? 20 : r >= 0.15 ? 16 : r >= 0.08 ? 8 : 4;
    if (DET() < 1) n = Math.max(4, Math.round(n * 0.6 / 2) * 2);
    return n;
  }
  // 把多个几何（已带变换）合并成一个 BufferGeometry，减少 draw call
  function mergePieces(pieces) {
    const pos = [], nor = [], uvA = [];
    let anyUV = false;
    pieces.forEach(it => {
      // 关键顺序：先按「每个子件自己的形状」算世界尺度 UV，再合并。
      // 合并后只剩一个 BufferGeometry，旋转体/挤出体的身份就丢了，只能退化成平面投影，
      // 鼓形阀体、焊缝环这类曲面会被拉成一片花；在这里先算好，UV 就跟着顶点一起搬过去。
      const wg = (it.geo.userData && (it.geo.userData.__keepUV || it.geo.userData.__uvGeo))
        ? it.geo.userData.__uvGeo || it.geo
        : (worldUVGeo(it.geo) || it.geo);
      const src = wg;
      const nonIdx = src.index ? src.toNonIndexed() : null;
      const g = nonIdx || src;
      const tmp = (g !== src && g !== it.geo) ? g : null;
      if (it.matrix) g.applyMatrix4(it.matrix);
      const p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv;
      if (u) anyUV = true;
      for (let i = 0; i < p.count; i++) {
        pos.push(p.getX(i), p.getY(i), p.getZ(i));
        if (n) nor.push(n.getX(i), n.getY(i), n.getZ(i));
        if (u) uvA.push(u.getX(i), u.getY(i)); else uvA.push(0, 0);
      }
      if (tmp) tmp.dispose();
      if (g !== it.geo && g !== src && g !== tmp) g.dispose();
      if (src !== it.geo) it.geo.dispose();
    });
    const out = new T.BufferGeometry();
    out.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    if (nor.length) out.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
    else out.computeVertexNormals();
    // UV 一定要带出来：丢了 uv 的合并件在 three 里会退化成 uv=0 的纯色块，
    // 后面的 applyWorldUV 也只认「有 uv 的几何」，补上这里才谈得上世界尺度重算。
    if (anyUV) out.setAttribute('uv', new T.Float32BufferAttribute(uvA, 2));
    out.userData.__keepUV = true;                  // 子件已经世界化过，合并结果不用再算一遍
    return out;
  }
  function mergeMesh(pieces, material) {
    if (!pieces.length) return null;
    const mesh = new T.Mesh(mergePieces(pieces), material);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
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
  // 焊接焊缝环（管道与法兰/接管交界处）
  function weldRing(r, tube, matName) {
    const m = typeof matName === 'string' ? (MAT[matName] || MAT.steel) : (matName || MAT.steel);
    const t = new T.Mesh(new T.TorusGeometry(Math.max(0.012, r), Math.max(0.005, tube), 6, seg(22)), m);
    t.rotation.x = PI / 2;
    t.castShadow = t.receiveShadow = true;
    return t;
  }

  // 沿三维中心线扫掠出连续管身（平行传输标架），弯头处完全平滑无缝
  // 路径按最大间距加密。扫掠管的材质分段（入地护套的黑圈）是按路径点切的，
  // 原始折线两点之间若有 3 m 长直线而没加密，那 3 m 会连带整段变成黑色。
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

  function tubeFromPath(pts, r, m, radial, caps, paint) {
    const n = pts.length;
    if (n < 2) return null;
    const R = Math.max(10, radial || 20);
    // 贴图按真实尺寸铺（和全局 UV_TILE 一致）：环向取整数圈保证接缝闭合，纵向按累计弧长
    const circ = Math.PI * 2 * r;
    const uRep = Math.max(1, Math.round(circ / UV_TILE));
    let acc = 0;
    const tan = [];
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      const t = new T.Vector3().subVectors(b, a);
      if (t.lengthSq() < 1e-10) t.set(0, 0, 1); else t.normalize();
      tan.push(t);
    }
    const up = Math.abs(tan[0].y) > 0.9 ? V3(1, 0, 0) : V3(0, 1, 0);
    let nrm = new T.Vector3().crossVectors(tan[0], up);
    if (nrm.lengthSq() < 1e-8) nrm.set(1, 0, 0); else nrm.normalize();
    const pos = [], nor = [], uv = [], idx = [];
    const qt = new T.Quaternion();
    let tanPrev = tan[0];
    for (let i = 0; i < n; i++) {
      if (i > 0) acc += pts[i].distanceTo(pts[i - 1]);
      if (i > 0) {
        qt.setFromUnitVectors(tanPrev, tan[i]);
        nrm.applyQuaternion(qt).normalize();
      }
      const bin = new T.Vector3().crossVectors(tan[i], nrm).normalize();
      for (let j = 0; j <= R; j++) {
        const a = (j / R) * PI * 2, cs = Math.cos(a), sn = Math.sin(a);
        const nx = nrm.x * cs + bin.x * sn;
        const ny = nrm.y * cs + bin.y * sn;
        const nz = nrm.z * cs + bin.z * sn;
        pos.push(pts[i].x + nx * r, pts[i].y + ny * r, pts[i].z + nz * r);
        nor.push(nx, ny, nz);
        // 环向用整数圈，接缝在 MirroredRepeat 下完全闭合；纵向按累计弧长连续展开
        uv.push((j / R) * uRep, acc / UV_TILE);
      }
      tanPrev = tan[i];
    }
    for (let i = 0; i < n - 1; i++) {
      for (let j = 0; j < R; j++) {
        const a = i * (R + 1) + j, b = a + R + 1;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
    if (caps !== false) {
      const sc = pos.length / 3;
      pos.push(pts[0].x, pts[0].y, pts[0].z);
      nor.push(-tan[0].x, -tan[0].y, -tan[0].z);
      uv.push(0.5, 0.5);
      for (let j = 0; j < R; j++) idx.push(sc, j + 1, j);
      const ec = pos.length / 3;
      const last = pts[n - 1], lt = tan[n - 1];
      pos.push(last.x, last.y, last.z);
      nor.push(lt.x, lt.y, lt.z);
      uv.push(0.5, 0.5);
      const base = (n - 1) * (R + 1);
      for (let j = 0; j < R; j++) idx.push(ec, base + j, base + j + 1);
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    // 扫掠管身的 UV 已按真实尺寸算好（环向整数圈、纵向累计弧长），applyWorldUV 不得再重算
    geo.userData.__keepUV = true;
    // 入地段直接换材质：按环把索引分段，黑段用第二个材质，不生成任何额外模型
    if (paint) {
      let st = 0, cnt = 0, mt = paint(pts[0]) ? 1 : 0;
      for (let i = 0; i < n - 1; i++) {
        const q1 = paint(pts[i]) ? 1 : 0;
        if (q1 !== mt) {
          if (cnt) geo.addGroup(st, cnt, mt);
          st += cnt; cnt = 0; mt = q1;
        }
        cnt += R * 6;
      }
      if (cnt) geo.addGroup(st, cnt, mt);
    }
    const mesh = new T.Mesh(geo, paint ? [m, MAT.groundHole] : m);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }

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

  /* ---------------- 管道端头：平口 / 圆润封头（贴地时管身自动入地） ---------------- */
  function flatCapMesh(q, r, m, outward) {
    const geo = new T.CircleGeometry(r, seg(32));
    const mesh = new T.Mesh(geo, m);
    mesh.position.copy(q.p).addScaledVector(outward, 0.002);
    mesh.quaternion.setFromUnitVectors(V3(0, 0, 1), outward.clone().normalize());
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
  function roundCapMesh(q, r, m, outward) {
    const geo = new T.SphereGeometry(r, seg(28), seg(14), 0, PI * 2, 0, PI / 2);
    const mesh = new T.Mesh(geo, m);
    mesh.scale.set(1, 0.82, 1);   // 扁半球封头，接近照片里的圆润端头
    mesh.position.copy(q.p);
    mesh.quaternion.setFromUnitVectors(V3(0, 1, 0), outward.clone().normalize());
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
  /* ---------------- 入地：管端贴近地面时管道本身顺延下弯插入地面 ----------------
     不再往管口上拼「入地模型」：中心线自己延长，管身是一次连续扫掠，
     管轴与地面真实相交处套一圈黑色护套，斜着入地也是对的。 */
  const GROUND_CLEAR = 0.30;             // 管底离地间隙 ≤ 该值即自动入地（m）
  const GROUND_DIVE_DEG = 34;            // 水平管下弯入地的倾角下限（与水平面夹角，越小越平缓）
  const GROUND_SLANT_DEG = 30;           // 管端自身下倾 ≥ 该角度才顺原方向直插（斜插管）；缓坡 12°~30° 仍走弯头下扎：
                                         // 太低角直插时管轴切地面是极扁的椭圆，看着像管被削尖变形
  // 地面高度：默认从管端向场景表面打一条向下的射线，命中哪层地面就用哪层
  // （多层平台、坡地、局部抬高都成立），没命中（空场景/落在平台外）才退回手填的默认地面标高
  const groundRay = new T.Raycaster();
  groundRay.far = 80;
  let _gCache = new Map(), _gSig = null, _gObjs = [];
  function sceneSig() {
    let s = ST.models.length * 7919;
    for (const md of ST.models) {
      const g = md.group;
      if (!g) continue;
      s += g.position.x * 13 + g.position.y * 17 + g.position.z * 19 + g.scale.x * 23 + g.rotation.y * 29;
    }
    return Math.round(s * 1000);
  }
  function groundAt(x, z, fromY) {
    const fb = +ST.groundY || 0;
    if (ST.groundAuto === false || !ST.models.length) return fb;
    const sig = sceneSig();
    if (sig !== _gSig) {
      _gSig = sig; _gCache.clear();
      _gObjs = ST.models.filter(m => m.group && m.group.visible).map(m => m.group);
      // 关键：FBX 异步恢复/导入时只设了 group.position，matrixWorld 还是旧值，
      // 射线会打在旧位置导致探测不到地面、退回 groundY。探测前强制刷新矩阵。
      _gObjs.forEach(g => g.updateMatrixWorld(true));
    }
    const key = sig + ':' + x.toFixed(2) + ':' + z.toFixed(2) + ':' + fromY.toFixed(2);
    if (_gCache.has(key)) return _gCache.get(key);
    groundRay.set(V3(x, fromY + 0.15, z), V3(0, -1, 0));
    const hits = _gObjs.length ? groundRay.intersectObjects(_gObjs, true) : [];
    let best = null;
    for (const h of hits) {
      if (h.point.y > fromY + 0.05) continue;      // 只认管端以下的地面
      if (best === null || h.point.y > best) best = h.point.y;
    }
    const y = best === null ? fb : best;
    if (_gCache.size > 6000) _gCache.clear();
    _gCache.set(key, y);
    return y;
  }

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

  // 管轴穿越地面的位置（入地点）：只用来给管身染色，不再额外生成护套网格
  function groundCrossings(pts, gyHint) {
    const out = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if ((a.y > gyHint) === (b.y > gyHint)) continue;
      const tan = new T.Vector3().subVectors(b, a).normalize();
      if (Math.abs(tan.y) < 0.14) continue;   // 几乎贴着地面走，不算入地口
      const f0 = a.y === b.y ? 0 : (a.y - gyHint) / (a.y - b.y);
      const p0 = a.clone().lerp(b, f0);
      const gy = groundAt(p0.x, p0.z, Math.max(a.y, b.y));   // 该处真实地面
      const f = a.y === gy ? 0 : (a.y - gy) / (a.y - b.y);
      out.push(a.clone().lerp(b, f));
    }
    return out;
  }
  function pipeEndFinish(g, q0, q1, r, m, p, devEnd) {
    if (p.cap === false) return;
    const capS = p.capS || 'flat', capE = p.capE || 'flat';
    const dv = p._dive || [false, false];
    if (!p._conn[0] && !devEnd[0] && !dv[0]) {
      const out0 = q0.tan.clone().multiplyScalar(-1);
      if (capS === 'round') g.add(roundCapMesh(q0, r, m, out0));
      else g.add(flatCapMesh(q0, r, m, out0));
    }
    if (!p._conn[1] && !devEnd[1] && !dv[1]) {
      const out1 = q1.tan.clone();
      if (capE === 'round') g.add(roundCapMesh(q1, r, m, out1));
      else g.add(flatCapMesh(q1, r, m, out1));
    }
  }

  /* ---------------- 法兰：带锥颈、贴合面、垫片、螺栓螺母 ---------------- */
  function flangeHalfGeo(r, hubScale, odScale, tfScale) {
    // 法兰几何全部按管半径 r 等比计算，保证任意 DN 下比例一致。
    // 绝对下限只取极小值防止 r→0 时几何退化，绝不盖过比例项（原下限 0.032/0.034 会让 DN50 法兰胀到 4.8 倍管径）。
    const tf = Math.max(0.006, r * 0.30) * (tfScale || 1); // 法兰盘厚
    const rr = r + Math.max(0.002, r * 0.12);       // 法兰内孔/垫片外缘
    const rf = rr + Math.max(0.006, r * 0.30) * (odScale || 1); // 法兰外半径
    const rh = r + Math.max(0.003, r * 0.12);       // 锥颈根部半径
    const hs = hubScale === undefined ? 1 : hubScale;
    const Lh = tf + Math.max(0.008, r * 0.38) * hs; // 含锥颈的总长
    const gp = Math.max(0.002, r * 0.008);          // 垫片半厚：两法兰贴合后中心缝很窄
    const rfH = Math.max(0.003, r * 0.012);         // 凸台高度（外圈形成均匀窄缝，不是楔形开口）
    const pts = [
      new T.Vector2(r * 0.995, -Lh),                 // 焊端
      new T.Vector2(rh, -Lh + (Lh - tf) * 0.55),     // 锥颈
      new T.Vector2(rh, -tf),                        // 盘背面根部
      new T.Vector2(rf - 0.005, -tf),                // 盘背面平环
      new T.Vector2(rf, -tf + 0.005),                // 外缘倒角
      new T.Vector2(rf, -gp - rfH),                  // 法兰外圆端面
      new T.Vector2(rr, -gp - rfH),                  // 外圈平端面内缘
      new T.Vector2(rr, -gp),                        // 密封凸台肩部（垂直台阶）
      new T.Vector2(r * 0.995, -gp)                  // 密封凸台面
    ];
    return {
      geo: new T.LatheGeometry(pts, seg(32)),
      tf: tf, rr: rr, rf: rf, rh: rh, Lh: Lh, gp: gp, rfH: rfH
    };
  }
  // 单片 / 成对法兰组件（局部 Y 为管轴，密封面在 y=0）
  function flangeAssembly(r, paint, opt) {
    opt = opt || {};
    const g = new T.Group();
    const f = flangeHalfGeo(r, opt.hub, opt.od, opt.tf);
    const m = paint || MAT.flange;
    const mkHalf = flip => {
      const mesh = new T.Mesh(f.geo, m);
      if (flip) mesh.rotation.x = PI;
      mesh.castShadow = mesh.receiveShadow = true;
      return mesh;
    };
    g.add(mkHalf(false));
    if (!opt.single) {
      g.add(mkHalf(true));
      // 缠绕垫片：从密封凸台延伸到外圈缝隙内，边缘可见一圈深色垫片
      const gk = new T.Mesh(new T.LatheGeometry([
        new T.Vector2(r * 1.02, -f.gp),
        new T.Vector2(f.rf * 1.0, -f.gp),
        new T.Vector2(f.rf * 1.0, f.gp),
        new T.Vector2(r * 1.02, f.gp)
      ], seg(32)), MAT.gasket);
      gk.castShadow = true;
      g.add(gk);
      // 中缝遮光薄环：从侧面看只留一条深色垫片缝，不透出背景亮线
      const gapRing = new T.Mesh(new T.RingGeometry(r * 1.0, f.rf * 0.998, seg(48)), MAT.gasket);
      gapRing.rotation.x = -PI / 2;
      gapRing.position.y = 0;
      g.add(gapRing);
    }
    // 焊口：现场焊缝呈灰黑色，不用管道面漆覆盖；法兰/螺栓仍随管道颜色
    const weldM = 'weld';
    const w1 = weldRing(r * 0.998, Math.max(0.005, r * 0.03), weldM);
    w1.position.y = -f.Lh;
    g.add(w1);
    if (!opt.single) {
      const w2 = w1.clone();
      w2.position.y = f.Lh;
      g.add(w2);
    }
    // 双头螺柱 + 垫圈 + 六角螺母（贴合法兰背面）
    const nb = lodN(opt.boltN > 0 ? opt.boltN : boltCount(r));
    const boltC = (f.rr + f.rf) / 2;
    const bs = opt.bolt || 1;
    const studR = Math.max(0.002, r * 0.055 * bs);   // 比例化，极小下限仅防退化
    const headR = studR * 2.0, headH = studR * 1.5;
    const washT = Math.max(0.0012, r * 0.012);
    const backY = opt.single ? (opt.blind ? f.gp + r * 0.10 : f.gp) : f.tf; // 单侧时另一端在密封面（盲板时在外侧）
    const y0 = -(f.tf + washT + headH + r * 0.012);
    const y1 = opt.single ? (backY + washT + headH + r * 0.012) : -y0;
    const pieces = [];
    for (let i = 0; i < nb; i++) {
      const a = (i / nb) * PI * 2;
      const cx = Math.cos(a) * boltC, cz = Math.sin(a) * boltC;
      pieces.push({ geo: new T.CylinderGeometry(studR, studR, y1 - y0, 8), matrix: trs(cx, (y0 + y1) / 2, cz) });
      // 圆头螺柱（泥浆阀对夹法兰）：上下两端半球头，不是六角螺母
      if (opt.dome) {
        const domH = headR * 1.25;
        pieces.push({ geo: new T.SphereGeometry(headR, 12, 8, 0, PI * 2, 0, PI / 2), matrix: trs(cx, -(f.tf + domH * 0.55), cz) });
        pieces.push({ geo: new T.SphereGeometry(headR, 12, 8, 0, PI * 2, 0, PI / 2), matrix: trs(cx, backY + domH * 0.55, cz).multiply(new T.Matrix4().makeRotationX(PI)) });
      } else {
        // 后侧垫圈与螺母
        pieces.push({ geo: new T.CylinderGeometry(headR * 1.2, headR * 1.2, washT, seg(16)), matrix: trs(cx, -(f.tf + washT / 2), cz) });
        pieces.push({ geo: new T.CylinderGeometry(headR, headR, headH, 6), matrix: trs(cx, -(f.tf + washT + headH / 2), cz) });
        // 前侧（成对法兰：另一盘背面；单侧：密封面/盲板外侧）
        pieces.push({ geo: new T.CylinderGeometry(headR * 1.2, headR * 1.2, washT, seg(16)), matrix: trs(cx, backY + washT / 2, cz) });
        pieces.push({ geo: new T.CylinderGeometry(headR, headR, headH, 6), matrix: trs(cx, backY + washT + headH / 2, cz) });
      }
    }
    const bolts = mergeMesh(pieces, paint || MAT.bolt);
    if (bolts) g.add(bolts);
    // 盲板 / 人孔盖（位于密封面外侧）
    if (opt.blind) {
      const plate = new T.Mesh(new T.CylinderGeometry(f.rf * 0.93, f.rf * 0.93, Math.max(0.004, r * 0.09), seg(32)), MAT.flange);
      plate.position.y = f.gp + Math.max(0.003, r * 0.05);
      plate.castShadow = plate.receiveShadow = true;
      g.add(plate);
      const hubH = Math.max(0.008, r * 0.20);
      const hub = new T.Mesh(new T.CylinderGeometry(f.rf * 0.34, f.rf * 0.4, hubH, seg(24)), MAT.flange);
      hub.position.y = f.gp + hubH;
      g.add(hub);
    }
    return g;
  }
  // 管道上的成对法兰
  function flangeMesh(pos, tan, r, two, paint, flip) {
    const g = flangeAssembly(r, paint, two ? {} : { single: true });
    g.name = '法兰';
    g.position.copy(pos);
    g.quaternion.setFromUnitVectors(V3(0, 1, 0), tan.clone().normalize());
    if (flip) g.rotateX(PI);   // 起点单法兰：锥颈朝管内，密封面留在管口
    return g;
  }

  /* ---------------- 管道支墩：按现场两种做法分型 ----------------
     高支墩（主管）：深色低矮混凝土底座 + 浅灰钢底板 + 两块竖板腿 + 顶部钢托板 + 斜撑
     低支墩（低支管/小阀）：浅灰混凝土小垫块 + 两块锥形钢支脚，直接托住阀体
     现场照片里没有通高混凝土方墩，也没有弧形抱箍；原先的“方墩+弧形管托”已废弃。 */
  function supportMesh(pos, tan, r, opt) {
    const o = opt || {};
    const g = new T.Group();
    g.name = '支墩';
    const gyS = groundAt(pos.x, pos.z, pos.y);   // 支墩落在该处真实地面上
    g.position.set(pos.x, gyS, pos.z);
    g.rotation.y = Math.atan2(tan.x, tan.z);   // 局部 Z 沿管轴
    const shoeY = pos.y - gyS;
    const bottom = shoeY - r;                  // 管底/阀体底
    // 现场高主管用钢支架，低支管用小垫块+锥形支脚
    const low = o.kind === 'foot' || (o.kind !== 'stand' && (shoeY < 0.78 || bottom < 0.52));

    if (!low) {
      const baseH = 0.17;
      const pw = Math.max(0.42, Math.min(1.05, r * 2.9));   // 横向宽
      const pl = Math.max(0.78, Math.min(1.45, r * 4.1));   // 沿管长
      // 现场是深色、低矮的独立混凝土底座，不是浅色方墩
      g.add(boxAt(0, baseH / 2, 0, pw, baseH, pl, MAT.concDark));
      // 浅灰钢底板，四周留出深色混凝土边框
      g.add(boxAt(0, baseH + 0.011, 0, pw * 0.78, 0.022, pl * 0.74, MAT.basePlate));
      // 现场大阀支墩是两块竖板 + 一根通长顶梁
      const beamH = 0.055;
      const topY = bottom - beamH / 2 + 0.001;   // 顶梁略微压进管底/阀体底，避免出现悬空缝
      const legBase = baseH + 0.022;
      const legH = Math.max(0.12, topY - beamH / 2 - legBase);
      const lz = pl * 0.28;
      const plateW = Math.max(0.12, Math.min(0.20, r * 0.55));
      const plateT = 0.04;
      [-1, 1].forEach(k => {
        g.add(boxAt(0, legBase + legH / 2, k * lz, plateW, legH, plateT, MAT.steel));
      });
      // 顶部通长钢梁，直接托住阀体/管底；梁宽要盖住阀体底部，不能只顶一条线
      const beamW = Math.max(0.20, Math.min(0.46, r * 0.78));
      g.add(boxAt(0, topY, 0, beamW, beamH, pl * 0.64, MAT.basePlate));
      // 现场支架有一对细斜撑，落在顶梁两侧而不是悬空，两侧反向成 X 形
      if (legH > 0.28) {
        const braceX = beamW * 0.5 + 0.012;
        [-1, 1].forEach(k => {
          const br = tube(V3(k * braceX, legBase + 0.025, -k * lz * 0.92),
            V3(k * braceX, topY - beamH / 2, k * lz * 0.92), 0.011, MAT.steel, 8);
          if (br) g.add(br);
        });
      }
      return g;
    }

    // 低支墩：浅灰混凝土垫块 + 两块锥形钢支脚（现场小阀/低支管）
    const padH = 0.14;
    const pw = Math.max(0.46, r * 3.4);
    const pl = Math.max(0.58, r * 4.0);
    g.add(boxAt(0, padH / 2, 0, pw, padH, pl, MAT.concPad));
    g.add(boxAt(0, padH + 0.007, 0, pw * 0.90, 0.014, pl * 0.88, MAT.basePlate));
    const footBase = padH + 0.014;
    const footH = Math.max(0.055, bottom - 0.012 - footBase);
    const botR = Math.max(0.05, Math.min(0.09, r * 0.78));
    const topR = Math.max(0.032, botR * 0.42);
    const footZ = pl * 0.23;
    [-1, 1].forEach(k => {
      const foot = new T.Mesh(new T.CylinderGeometry(topR, botR, footH, 4), MAT.steelFlat);
      foot.rotation.y = PI / 4;
      foot.position.set(0, footBase + footH / 2, k * footZ);
      foot.castShadow = foot.receiveShadow = true;
      g.add(foot);
      const cap = boxAt(0, footBase + footH + 0.008, k * footZ,
        topR * 1.8, 0.016, topR * 1.8, MAT.steel);
      g.add(cap);
    });
    return g;
  }

  // 卧式设备鞍座：基础 + 底板 + 腹板 + 筋板 + 弧形托板
  function vesselSaddle(x, z, cy, r) {
    const g = new T.Group();
    const top = Math.max(0.12, cy - r * 0.9);
    g.add(boxAt(x, 0.045, z, 0.66, 0.09, 1.0, MAT.conc));
    g.add(boxAt(x, 0.102, z, 0.54, 0.024, 0.86, MAT.steel));
    const webH = Math.max(0.05, top - 0.12);
    g.add(boxAt(x, 0.114 + webH / 2, z, 0.06, webH, 0.66, MAT.steel));   // 腹板（横向）
    [-0.3, 0.3].forEach(dz => {
      g.add(boxAt(x, 0.114 + webH * 0.45, z + dz, 0.052, webH * 0.9, 0.08, MAT.steel));
    });
    // 弧形托板（沿设备轴向 X）：只包住筒体下部约 160°，不再整圈环绕（避免像抱箍/绑带）
    const shoe = new T.Mesh(new T.CylinderGeometry(r + 0.022, r + 0.022, 0.26, seg(28), 1, true, PI * 1.06, PI * 0.88), MAT.steel);
    shoe.rotation.z = PI / 2;
    shoe.position.set(x, cy - r * 0.02, z);
    shoe.castShadow = shoe.receiveShadow = true;
    g.add(shoe);
    // 锚栓
    const ap = [];
    [[-0.22, -0.36], [0.22, -0.36], [-0.22, 0.36], [0.22, 0.36]].forEach(([dx, dz]) => {
      ap.push({ geo: new T.CylinderGeometry(0.011, 0.011, 0.07, 6), matrix: trs(x + dx, 0.14, z + dz) });
      ap.push({ geo: new T.CylinderGeometry(0.02, 0.02, 0.018, 6), matrix: trs(x + dx, 0.178, z + dz) });
    });
    const an = mergeMesh(ap, MAT.bolt);
    if (an) g.add(an);
    return g;
  }

  // 三通：主管补强圈 + 支管短节 + 焊口
  function teeMesh(pos, mainTan, branchTan, rMain, rBranch, paint) {
    const g = new T.Group();
    g.position.copy(pos);
    const m = paint || MAT.yellow2;
    const bd = branchTan.clone().normalize();
    const len = Math.max(0.34, Math.max(rMain, rBranch) * 2.6);
    const padR = rMain + Math.max(0.014, rMain * 0.09);
    const pad = new T.Mesh(new T.CylinderGeometry(padR, padR, len, seg(28), 1, true), m);
    pad.quaternion.setFromUnitVectors(V3(0, 1, 0), mainTan.clone().normalize());
    pad.castShadow = pad.receiveShadow = true;
    g.add(pad);
    // 补强圈两端焊缝
    const qm = new T.Quaternion().setFromUnitVectors(V3(0, 0, 1), mainTan.clone().normalize());
    [-1, 1].forEach(s => {
      const w = new T.Mesh(new T.TorusGeometry(padR, 0.008, 6, seg(24)), MAT.steel);
      w.quaternion.copy(qm);
      w.position.copy(mainTan).normalize().multiplyScalar(s * len / 2);
      w.castShadow = true;
      g.add(w);
    });
    // 支管短节 + 焊口
    const bl = Math.max(0.12, rBranch * 2.2);
    const stub = tube(pos.clone().addScaledVector(bd, -0.01), pos.clone().addScaledVector(bd, bl), rBranch + 0.014, m, seg(24));
    if (stub) g.add(stub);
    const qb = new T.Quaternion().setFromUnitVectors(V3(0, 0, 1), bd);
    [[0.03, rBranch + 0.02], [bl * 0.9, rBranch + 0.02]].forEach(([d, rad]) => {
      const w = new T.Mesh(new T.TorusGeometry(rad, 0.007, 6, seg(22)), MAT.steel);
      w.quaternion.copy(qb);
      w.position.copy(bd).multiplyScalar(d).add(pos);
      g.add(w);
    });
    return g;
  }

  // 变半径扫掠壳（两端开口，无端盖）：沿中心线 pts 扫掠，逐点半径由 radii 给出。
  // 用来做异径接头 —— 壳体套在两根管端外面，开口才不会把管口堵成一块实心圆盘。
  function sweepVarR(pts, radii, m, radial) {
    const n = pts.length;
    if (n < 2) return null;
    const R = Math.max(10, radial || 28);
    const tan = [];
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      const t = new T.Vector3().subVectors(b, a);
      if (t.lengthSq() < 1e-12) t.set(0, 0, 1); else t.normalize();
      tan.push(t);
    }
    let nrm = new T.Vector3().crossVectors(tan[0], Math.abs(tan[0].y) > 0.9 ? V3(1, 0, 0) : V3(0, 1, 0));
    if (nrm.lengthSq() < 1e-8) nrm.set(1, 0, 0); else nrm.normalize();
    const qt = new T.Quaternion();
    const pos = [], nor = [], uv = [], idx = [];
    let acc = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) {
        acc += pts[i].distanceTo(pts[i - 1]);
        qt.setFromUnitVectors(tan[i - 1], tan[i]);
        nrm.applyQuaternion(qt).normalize();
      }
      const bin = new T.Vector3().crossVectors(tan[i], nrm).normalize();
      const rr = radii[i];
      const uRep = Math.max(1, Math.round(2 * PI * rr / UV_TILE));
      for (let j = 0; j <= R; j++) {
        const a = (j / R) * PI * 2, cs = Math.cos(a), sn = Math.sin(a);
        const nx = nrm.x * cs + bin.x * sn, ny = nrm.y * cs + bin.y * sn, nz = nrm.z * cs + bin.z * sn;
        pos.push(pts[i].x + nx * rr, pts[i].y + ny * rr, pts[i].z + nz * rr);
        nor.push(nx, ny, nz);
        uv.push((j / R) * uRep, acc / UV_TILE);
      }
    }
    for (let i = 0; i < n - 1; i++) {
      for (let j = 0; j < R; j++) {
        const a = i * (R + 1) + j, b = a + R + 1;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.userData.__keepUV = true;
    const mesh = new T.Mesh(geo, m || MAT.yellow);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
  // 异径接头（大小头 / 异径弯头）：
  //   pos = 两管端对接点；dBig / dSmall = 粗管 / 细管在对接处的「向外」单位向量（指向各自管内侧）；
  //   同轴对接 → 同心异径管（直边 + 锥壳 + 直边）；两管成角度 → 异径弯头（圆弧过渡，半径沿弧渐变）。
  //   壳体两端开口、比管半径大 3 mm 套在管端外；不画环焊缝，同色过渡；不会出现封死管口的圆盘。
  function reducerMesh(pos, dBig, rBig, dSmall, rSmall, m) {
    const g = new T.Group();
    const mat = m || MAT.yellow;
    dBig = dBig.clone().normalize();
    dSmall = dSmall.clone().normalize();
    const e = 0.003;                                          // 壳体套在管外，略大于管半径（不画焊缝环，靠小台阶贴合）
    const rb = rBig + e, rs = rSmall + e;
    const tA = dBig.clone().normalize();                      // 粗管侧行进方向（从粗管走向对接点）
    const tB = dSmall.clone().normalize().negate();           // 细管侧行进方向（从对接点进入细管）
    const psi = Math.acos(Math.max(-1, Math.min(1, tA.dot(tB))));   // 真实转角：同轴=0
    if (psi > 150 * D2R) return null;                         // 两管同向从同一点分叉，不是对接
    const R = seg(28);
    if (psi < 12 * D2R) {
      // 同轴：直边 + 锥壳 + 直边，跨在对接点两侧；不画环焊缝，纯黄同一色过渡
      const u = tB.clone();
      const neckB = Math.min(0.09, Math.max(0.03, rBig * 0.18));
      const neckS = Math.min(0.07, Math.max(0.025, rSmall * 0.24));
      const cone = Math.max(0.14, (rBig - rSmall) * 3.2);    // 半锥角 ≈ 17°
      const L = neckB + cone + neckS;
      const A = pos.clone().addScaledVector(u, -L / 2);        // 粗端
      const B = pos.clone().addScaledVector(u, L / 2);         // 细端
      const s1 = A.clone().addScaledVector(u, neckB);
      const s2 = A.clone().addScaledVector(u, neckB + cone);
      const sh = sweepVarR([A, s1, s2, B], [rb, rb, rs, rs], mat, R);
      if (sh) g.add(sh);
    } else {
      // 不共轴：两根管的管口挤在同一个点上（拐角），这个空间塞不下弯头。
      // 用一颗同粗管半径的球形过渡罩把拐角包住：球帽扣在粗管口上，细管从球面穿出，不封口。
      const Rball = rBig + e;
      const ball = new T.Mesh(new T.SphereGeometry(Rball, seg(30), seg(20)), mat);
      ball.position.copy(pos);
      ball.castShadow = ball.receiveShadow = true;
      g.add(ball);
    }
    return g;
  }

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

  /* ---------------- 阀门：按现场照片的铸造法兰阀体建模 ---------------- */
  // 现场手轮：扁钢轮缘 + 五根辐条 + 轮毂；默认轮面在 XY 平面（轮轴 Z）
  function handwheelGroup(R, rimMat, hubMat, opt) {
    opt = opt || {};
    const spokes = opt.spokes || 5;
    const tubeK = opt.tube || 0.075;
    const wg = new T.Group();
    // 现场手轮：扁钢卷制的厚轮缘，截面约 1:3 的窄扁带
    const tubeR = Math.max(0.006, R * tubeK);
    const rim = new T.Mesh(new T.TorusGeometry(R, tubeR, 10, seg(34)), rimMat);
    rim.scale.z = opt.rimScale === undefined ? 1.9 : opt.rimScale;
    rim.castShadow = true;
    wg.add(rim);
    // 单臂辐条（实物是从轮毂到轮缘的直杆，不是十字贯通的 10 臂）
    const spokeT = Math.max(0.006, R * (opt.spokeT || 0.052));
    // opt.overhang：辐条端头伸出轮缘的比例（现场蜗轮球阀手轮是四根圆杆，端头露在轮缘外）
    const ov = opt.overhang || 0;
    const spokeLen = R * (0.92 + ov * 2);
    for (let i = 0; i < spokes; i++) {
      const holder = new T.Group();
      // opt.phase：整组辐条绕轮面法线转个相位（现场蜗轮球阀手轮呈 "×"，不是 "+"）
      holder.rotation.z = (i / spokes) * PI * 2 + PI / 2 + (opt.phase || 0);
      // opt.round：细圆钢辐条（蜗轮球阀现场手轮就是圆杆）
      const sg = opt.round
        ? new T.CylinderGeometry(spokeT * 0.5, spokeT * 0.5, spokeLen, 8)
        : new T.BoxGeometry(spokeLen * 0.98, spokeT, spokeT * 0.80);
      const sp = new T.Mesh(sg, rimMat);
      if (opt.round) sp.rotation.z = PI / 2;
      sp.position.x = spokeLen * 0.5 - R * 0.04;
      sp.castShadow = true;
      holder.add(sp);
      wg.add(holder);
    }
    const hub = new T.Mesh(new T.CylinderGeometry(R * (opt.hub || 0.155), R * (opt.hub || 0.155), tubeR * (opt.hubLen || 3.2), seg(16)), hubMat);
    hub.rotation.x = PI / 2;
    hub.castShadow = true;
    wg.add(hub);
    return wg;
  }

  // 阀体外圆半径：支墩按此托住阀体下缘，而不是托在管底
  function valveBodyRadius(dn, kind) {
    const r = dn / 2;
    // 蜗轮球阀：照片按管外径归一后，筒身半径约 1.65r、法兰半径约 1.72r。
    // 旧值 1.42r 会让阀体明显细于法兰，整机看起来短而小气。
    if (kind === 'plug') return r * 1.64;
    const k = kind === 'slurry' ? 0.62 : kind === 'globe' ? 0.46 : kind === 'butterfly' ? 0.30 : 0.34;
    return r + Math.max(0.048, r * k);
  }

  // 沿局部 +Y 伸出的一圈圆头螺柱（分体法兰、阀盖法兰用，现场是圆头螺母）
  function domeStudRing(circR, n, studR, studLen, m, y0) {
    const pieces = [];
    const nn = lodN(n);
    for (let i = 0; i < nn; i++) {
      const a = (i / nn) * PI * 2 + PI / nn;
      const x = Math.cos(a) * circR, z = Math.sin(a) * circR;
      pieces.push({ geo: new T.CylinderGeometry(studR, studR, studLen, 6), matrix: trs(x, (y0 || 0) + studLen / 2, z) });
      pieces.push({ geo: new T.SphereGeometry(studR * 1.2, 8, 5, 0, PI * 2, 0, PI / 2), matrix: trs(x, (y0 || 0) + studLen - 0.002, z) });
    }
    return mergeMesh(pieces, m);
  }

  // 沿局部 +Y 伸出的一圈法兰螺母（垫圈 + 六角螺母），用于侧盲盖 / 阀杆压盖
  function nutRing(circR, n, nutR, nutH, m, y0) {
    const pieces = [];
    const nn = lodN(n);
    for (let i = 0; i < nn; i++) {
      const a = (i / nn) * PI * 2 + PI / nn;
      const x = Math.cos(a) * circR, z = Math.sin(a) * circR;
      const b = y0 || 0;
      // 垫圈
      pieces.push({ geo: new T.CylinderGeometry(nutR * 1.16, nutR * 1.16, nutH * 0.22, 14), matrix: trs(x, b + nutH * 0.11, z) });
      // 六角螺母（嵌在盘面上，只露螺母本体，不是高凸螺柱）
      // 六棱柱必须拆索引重算法线，否则侧面是径向平滑法线，渲染出来是根圆棒
      const hg = new T.CylinderGeometry(nutR * 0.93, nutR, nutH, 6).toNonIndexed();
      hg.computeVertexNormals();
      pieces.push({ geo: hg, matrix: trs(x, b + nutH * 0.22 + nutH / 2, z) });
    }
    return mergeMesh(pieces, m);
  }

  // 沿圆周径向伸出的一圈圆头螺柱（球阀阀座调整螺钉，现场阀体两端各一圈）
  function radialStudRing(circR, n, studR, studLen, m, y) {
    const pieces = [];
    const rz = new T.Matrix4().makeRotationZ(-PI / 2);
    const nn = lodN(n);
    for (let i = 0; i < nn; i++) {
      const a = (i / nn) * PI * 2 + PI / nn;
      const base = trs(Math.cos(a) * circR, y || 0, Math.sin(a) * circR)
        .multiply(new T.Matrix4().makeRotationY(-a)).multiply(rz);
      pieces.push({
        geo: new T.CylinderGeometry(studR, studR, studLen, 6),
        matrix: base.clone().multiply(trs(0, studLen / 2, 0))
      });
      pieces.push({
        geo: new T.SphereGeometry(studR * 1.2, 8, 5, 0, PI * 2, 0, PI / 2),
        matrix: base.clone().multiply(trs(0, studLen - 0.002, 0))
      });
    }
    return mergeMesh(pieces, m);
  }

  // 阀座压紧环外侧的一圈大六角螺母：实物是外露的螺栓头 + 圆头螺柱
  function radialNutRing(circR, n, nutR, nutLen, m, y) {
    const pieces = [];
    const rz = new T.Matrix4().makeRotationZ(-PI / 2);
    const nn = lodN(n);
    for (let i = 0; i < nn; i++) {
      const a = (i / nn) * PI * 2 + PI / nn;
      const base = trs(Math.cos(a) * circR, y || 0, Math.sin(a) * circR)
        .multiply(new T.Matrix4().makeRotationY(-a)).multiply(rz);
      // 六角螺栓头
      pieces.push({
        geo: new T.CylinderGeometry(nutR, nutR, nutLen * 0.52, 6),
        matrix: base.clone().multiply(trs(0, nutLen * 0.26, 0))
      });
      // 圆头螺柱
      pieces.push({
        geo: new T.CylinderGeometry(nutR * 0.58, nutR * 0.58, nutLen * 0.26, 8),
        matrix: base.clone().multiply(trs(0, nutLen * 0.52 + nutLen * 0.13, 0))
      });
      pieces.push({
        geo: new T.SphereGeometry(nutR * 0.70, 8, 5, 0, PI * 2, 0, PI / 2),
        matrix: base.clone().multiply(trs(0, nutLen * 0.78, 0))
      });
    }
    return mergeMesh(pieces, m);
  }

  // 阀门自带铸造端法兰：密封面在 y=0，带密封凸台和一圈螺栓孔，短颈向 -Y 收进阀体
  function valveEndFlange(r, m, odScale) {
    const gm = new T.Group();
    const tf = Math.max(0.046, r * 0.34);                        // 法兰盘厚
    const rf = r + Math.max(0.052, r * 0.90) * (odScale || 1);   // 法兰外半径
    const rr = r * 1.13;                                         // 密封凸台半径
    const neckR = r * 1.18;
    const Lf = tf + Math.max(0.026, r * 0.20);
    const rfH = Math.max(0.005, r * 0.045);                      // 凸台高
    const prof = [
      new T.Vector2(r * 0.99, -Lf),
      new T.Vector2(neckR, -Lf + (Lf - tf) * 0.62),
      new T.Vector2(neckR, -tf),
      new T.Vector2(rf - 0.006, -tf),
      new T.Vector2(rf, -tf + 0.006),
      new T.Vector2(rf, -rfH - 0.002),
      new T.Vector2(rr, -rfH - 0.002),
      new T.Vector2(rr, 0),
      new T.Vector2(r * 0.99, 0)
    ];
    const disc = new T.Mesh(new T.LatheGeometry(prof, seg(36)), m);
    disc.castShadow = disc.receiveShadow = true;
    gm.add(disc);
    // 法兰面上的螺栓孔：现场看是一圈暗孔
    const nb = Math.max(4, Math.round(boltCount(r) / 4) * 4);
    const bc = (rr + rf) * 0.5, hr = Math.max(0.008, r * 0.05);
    const yTop = -rfH + 0.001, yBot = -tf - 0.003;
    const holes = [];
    for (let i = 0; i < nb; i++) {
      const a = (i / nb) * PI * 2 + PI / nb;
      holes.push({
        geo: new T.CylinderGeometry(hr, hr, yTop - yBot, 8),
        matrix: trs(Math.cos(a) * bc, (yTop + yBot) / 2, Math.sin(a) * bc)
      });
    }
    const hm = mergeMesh(holes, MAT.groundHole);
    if (hm) gm.add(hm);
    return gm;
  }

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

  function plugBarrel(r, L, rB, m) {
    const rAt = plugBodyRadius(r, rB, L);
    const h = L / 2, N = 84, prof = [];
    for (let i = 0; i <= N; i++) {
      const y = -h + 2 * h * (i / N);
      prof.push(new T.Vector2(Math.max(0.01, rAt(y)), y));
    }
    const mesh = new T.Mesh(new T.LatheGeometry(prof, seg(48)), m);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }

  // 蜗轮球阀两端"对夹法兰"接头（按参考图重建）：阀侧盘 + 管侧盘贴合，中缝一道细暗缝；
  // 两盘外侧面各一圈大六角螺母 + 外露圆头螺柱；管侧盘带锥形焊颈 + 管道交界处的凸环。
  // 局部坐标：中缝面在 y=0；管侧 +y（锥颈伸向管道），阀侧 -y（贴阀体端面）。
  // 参考图量测（单位 r = 管半径）：盘外径≈1.70r、单盘厚≈0.48r、每圈 20 颗螺母、
  // 螺母对边≈0.32r（几乎相碰）、螺栓分布圆≈1.43r、外露螺柱≈0.10r。
  function plugJoint(r, rB, m, opt) {
    opt = opt || {};
    const rf = opt.rf || r * 1.70;          // 盘外半径
    const tf = opt.tf || r * 0.62;          // 单盘厚度（旧版 0.78r 太厚，整台像两截鼓）
    const Lp = opt.Lp || r * 0.42;          // 管侧锥颈长度
    const Lv = opt.Lv || r * 0.30;          // 阀侧短颈（埋进阀体圆肩里）
    const n = Math.max(4, Math.round(opt.boltN || 20));
    const rFace = r * 1.22;                 // 盘面内圈（螺母坐面内缘）
    const bc = r * 1.43;                    // 螺栓分布圆半径
    const nutR = r * 0.185;                 // 六角螺母外接圆半径（对边 0.32r，相邻几乎相碰）
    const nutH = r * 0.215;
    const studR = r * 0.095;
    const studL = r * 0.105;
    const ch = r * 0.028;                   // 盘缘倒角

    const g = new T.Group();
    // 阀侧盘（-y）：盘背是平环（螺母坐面），内圈短颈伸进阀体圆肩
    const pv = new T.LatheGeometry([
      new T.Vector2(rFace * 0.94, -tf - Lv),
      new T.Vector2(rFace, -tf),
      new T.Vector2(rf * 0.982, -tf),
      new T.Vector2(rf, -tf + ch),
      new T.Vector2(rf, -ch),
      new T.Vector2(rf * 0.988, 0),
      new T.Vector2(r * 1.02, 0)
    ], seg(48));
    const mv = new T.Mesh(pv, m);
    mv.castShadow = mv.receiveShadow = true;
    g.add(mv);
    // 管侧盘（+y）：盘面 → 锥形焊颈（1.22r 收到 1.045r，压在管道外壁上）
    const pp = new T.LatheGeometry([
      new T.Vector2(r * 1.02, 0),
      new T.Vector2(rf * 0.988, 0),
      new T.Vector2(rf, ch),
      new T.Vector2(rf, tf - ch),
      new T.Vector2(rf * 0.982, tf),
      new T.Vector2(rFace, tf),
      new T.Vector2(rFace * 0.94, tf + r * 0.07),
      new T.Vector2(r * 1.045, tf + Lp)
    ], seg(48));
    const mp = new T.Mesh(pp, m);
    mp.castShadow = mp.receiveShadow = true;
    g.add(mp);
    // 中缝垫片：两盘倒角合成一圈 V 形暗缝，垫片填在缝里露出一线深色
    const gk = new T.Mesh(new T.CylinderGeometry(rf * 0.991, rf * 0.991, ch * 1.1, seg(48)), MAT.gasket);
    gk.castShadow = true;
    g.add(gk);
    // 管侧焊颈根部的凸环（参考图管子上紧贴法兰的一圈凸起焊环）
    const collar = new T.Mesh(new T.TorusGeometry(r * 1.06, r * 0.055, 8, seg(40)), m);
    collar.rotation.x = PI / 2;
    collar.position.y = tf + Lp - r * 0.015;
    collar.castShadow = true;
    g.add(collar);

    // 双头螺柱 + 两端六角螺母 + 外露圆头螺柱。六棱柱必须 toNonIndexed + computeVertexNormals
    // 才有棱面（CylinderGeometry 侧面是径向平滑法线，六棱柱会渲染成圆棒）。
    const hexGeo = (rr, h) => {
      const g0 = new T.CylinderGeometry(rr * 0.90, rr, h, 6);
      const g1 = g0.toNonIndexed();
      g1.computeVertexNormals();
      g0.dispose();
      return g1;
    };
    const pieces = [];
    const flipX = new T.Matrix4().makeRotationX(PI);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * PI * 2;
      const cx = Math.cos(a) * bc, cz = Math.sin(a) * bc;
      const spin = new T.Matrix4().makeRotationY(a * 1.9 + 0.35);   // 螺母棱角朝向略错开，像手工拧的
      [-1, 1].forEach(k => {
        // k=-1 阀侧（朝 -y），k=+1 管侧（朝 +y）
        const y0 = k * tf;
        const rot = k < 0 ? flipX : new T.Matrix4();
        const place = (yy) => trs(cx, yy, cz).multiply(spin).multiply(rot);
        pieces.push({ geo: hexGeo(nutR, nutH), matrix: place(y0 + k * (nutH / 2)) });
        pieces.push({ geo: new T.CylinderGeometry(studR * 0.86, studR, studL, 12), matrix: place(y0 + k * (nutH + studL / 2)) });
        pieces.push({
          geo: new T.SphereGeometry(studR * 0.86, 12, 6, 0, PI * 2, 0, PI / 2),
          matrix: place(y0 + k * (nutH + studL)).multiply(new T.Matrix4().makeScale(1, 0.55, 1))
        });
      });
    }
    const bl = mergeMesh(pieces, m);
    if (bl) g.add(bl);
    return g;
  }

  function valveBarrel(r, L, rB, m) {
    const h = L / 2;
    const prof = [
      new T.Vector2(r * 0.99, -h),
      new T.Vector2(r * 1.02, -h * 0.97),
      new T.Vector2(r * 1.06, -h * 0.90),
      new T.Vector2(rB * 0.96, -h * 0.78),
      new T.Vector2(rB, -h * 0.62),
      new T.Vector2(rB, -h * 0.22),
      new T.Vector2(rB, h * 0.22),
      new T.Vector2(rB, h * 0.62),
      new T.Vector2(rB * 0.96, h * 0.78),
      new T.Vector2(r * 1.06, h * 0.90),
      new T.Vector2(r * 1.02, h * 0.97),
      new T.Vector2(r * 0.99, h)
    ];
    const mesh = new T.Mesh(new T.LatheGeometry(prof, seg(32)), m);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }

  // 两片式阀体的压紧箍：环箍 + 内台阶 + 一圈外露大六角螺母（现场球阀/截止阀通用）
  function valveCollar(g, rB, r, yC, bodyMat, jt) {
    const collarR = rB * 1.035;
    const ring = new T.Mesh(new T.CylinderGeometry(collarR, collarR, jt, seg(32)), bodyMat);
    ring.position.y = yC;
    ring.castShadow = ring.receiveShadow = true;
    g.add(ring);
    const step = new T.Mesh(new T.CylinderGeometry(collarR * 1.025, collarR * 1.025, jt * 0.46, seg(32)), bodyMat);
    step.position.y = yC;
    step.castShadow = true;
    g.add(step);
    const nS = Math.max(12, Math.min(28, Math.round(boltCount(r) / 2) * 2 + 6));
    const nutR = Math.max(0.008, Math.min(0.042, r * 0.105));
    const nutL = Math.max(0.016, Math.min(0.080, r * 0.24));
    const sr = radialNutRing(collarR * 1.03, nS, nutR, nutL, MAT.bolt, yC);
    if (sr) g.add(sr);
  }

  // 手轮/附件可选配色：把颜色 key 映射到材质；空值回退到传入的默认材质
  function wheelMatOf(key, fallback, kind) {
    if (!key) return fallback;
    switch (key) {
      case 'yellow': return MAT.yellow2;
      case 'red': return MAT.red;
      case 'blue': return kind === 'plug' ? MAT.gearBlue : MAT.blue;
      case 'steel': return MAT.steel;
      case 'white': return MAT.white;
      case 'dark': return MAT.handle;
      case 'silver': return MAT.silver;
      default: return fallback;
    }
  }

  function valveMesh(v, dn, pos, tan) {
    const g = new T.Group();
    const r = dn / 2, s = Math.max(0.85, dn / 0.4);
    const fr = frameFor(tan);
    g.position.copy(pos);
    // 局部坐标：Y=管轴，Z=阀杆/执行机构方向
    g.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(fr.side, fr.axis, fr.up));

    const kind = v.kind || 'auto';
    const isPlug = kind === 'plug';
    const isCheck = kind === 'check';
    const isBF = kind === 'butterfly';
    const isBall = kind === 'ball';
    const isAuto = kind === 'auto';
    const isSlurry = kind === 'slurry';
    // 现场阀体颜色：黄体主阀 / 红体放空旁通 / 银灰不锈钢 / 蓝灰铸铁
    const paintKey = v.color || ((isPlug || isAuto) ? 'yellow' : isSlurry ? 'red' : '');
    const bodyMat = paintKey === 'red' ? MAT.red
      : paintKey === 'yellow' ? MAT.yellow
        : paintKey === 'steel' ? MAT.steel
          : paintKey === 'blue' ? MAT.valve : MAT.valve;
    const trimMat = paintKey === 'yellow' ? MAT.yellow2
      : paintKey === 'red' ? MAT.red
        : paintKey === 'steel' ? MAT.steel : MAT.valve2;
    // 操作机构（齿轮箱 / 手轮 / 手柄）随阀体配色：黄体阀现场是蓝机构，其余跟阀体同色
    const opMat = paintKey === 'yellow' ? (isPlug ? MAT.gearBlue : MAT.blue) : bodyMat;
    // 手轮颜色可独立指定；留空则跟随机构配色（保持旧行为）
    const wheelMat = wheelMatOf(v.wheelColor, opMat, kind);

    // 可调参数：结构长度 / 阀体直径 / 颈部高度 / 手轮尺寸 / 机构朝向 + 扩展参数
    const kLen = +v.len > 0 ? +v.len : 1;
    const kBody = +v.bodyK > 0 ? +v.bodyK : 1;
    const kNeck = +v.neckK > 0 ? +v.neckK : 1;
    const kWheel = +v.wheelK > 0 ? +v.wheelK : 1;
    const opRot = (+v.opRot || 0) * PI / 180;
    const opPitch = (+v.opPitch || 0) * PI / 180;          // 机构俯仰：-90~90°，与 opRot 组合实现空间任意朝向
    const defaultSpokes = kind === 'plug' ? 4 : 5;
    const spokes = Math.max(3, Math.min(12, Math.round(+v.spokes || defaultSpokes))); // 手轮辐条数（蜗轮球阀现场是 4 根十字圆杆）
    const flOD = +v.flOD > 0 ? +v.flOD : 1;                // 法兰外径系数，默认 1（保持白模比例）
    const defaultBoltN = kind === 'plug' ? 20 : 12;        // 照片中每圈约 20 颗，旧默认 12 显得稀疏
    const boltN = v.boltN == null ? defaultBoltN : Math.max(0, Math.min(24, Math.round(+v.boltN))); // 0=按管径自动
    const nutN = boltN || (isPlug ? Math.max(12, Math.round(boltCount(r) * 1.25 / 2) * 2) : Math.max(10, Math.round(boltCount(r) / 2) * 2));
    const flOpt = isSlurry
      ? { od: 2.50 * flOD, hub: 0.70, tf: 1.50, bolt: 2.0, dome: true }
      : isPlug
        // 蜗轮球阀对夹法兰：盘径≈1.33 管半径、盘厚≈0.26r、长锥颈 hub；螺栓是六角螺母+垫圈（不是圆头螺柱）
        ? { od: 0.68, hub: 1.50, tf: 1.35, bolt: 2.20 }
        : { od: flOD };
    if (boltN) flOpt.boltN = boltN;

    const L = (isBF ? Math.max(0.06, dn * 0.34)
      : isCheck ? Math.max(0.16, dn * 0.95)
        : isSlurry ? Math.max(0.22, dn * 3.00)
          : isPlug ? Math.max(0.06, dn * 1.95)   // 蜗轮球阀：中腔≈1.95×管径（直筒 2.6r + 两端圆肩），两端再各接一对 0.62r 对夹盘（参考图比例）
            : Math.max(0.20, dn * 1.70)) * kLen;
    const rB = r + (valveBodyRadius(dn, kind) - r) * kBody;

    // 阀体中段 + 两端法兰：直接复用项目里的成对法兰组件（双头螺柱 + 垫圈 + 六角螺母，轴向）
    if (isSlurry) {
      // 泥浆阀：按官方白模 GIF 重建——正球阀体 + 上下短圆锥收颈接到法兰颈
      // 白模实测：球半径≈2.30r，球上下极点切平后经短圆锥台过渡到法兰颈 1.14r。
      // 阀体半径随"阀体直径"滑块(kBody)缩放；默认 kBody=1 时与白模 1:1 不变。
      const rNeck = r * 1.14;
      let R = r * 2.30 * kBody;
      const rCutMin = rNeck * 1.03;                 // 切点半径必须大于法兰颈，否则出现细腰
      let yCut = R * 0.80;                          // 默认切平位置（kBody=1 时原样）
      if (Math.sqrt(R * R - yCut * yCut) < rCutMin) {
        // 缩小阀体时反算切平位置：保持切点≥法兰颈，球体再小也平滑接到锥颈
        if (R < rCutMin * 1.04) R = rCutMin * 1.04;
        yCut = Math.sqrt(Math.max(0, R * R - rCutMin * rCutMin));
      }
      const rCut = Math.sqrt(Math.max(0, R * R - yCut * yCut));
      const bh = L / 2;
      const NS = 32, prof = [];
      prof.push(new T.Vector2(rNeck, -bh));
      prof.push(new T.Vector2(rCut, -yCut));
      for (let i = 1; i < NS; i++) {
        const y = -yCut + (2 * yCut) * (i / NS);
        prof.push(new T.Vector2(Math.sqrt(Math.max(0, R * R - y * y)), y));
      }
      prof.push(new T.Vector2(rCut, yCut));
      prof.push(new T.Vector2(rNeck, bh));
      const bm = new T.Mesh(new T.LatheGeometry(prof, seg(40)), bodyMat);
      bm.castShadow = bm.receiveShadow = true;
      g.add(bm);
    } else if (isPlug) {
      // 蜗轮球阀：规则圆筒 + 环向凸筋 + 两端台阶收颈（现场实物形态）
      const barrel = plugBarrel(r, L, rB, bodyMat);
      barrel.name = 'plug.barrel';
      g.add(barrel);
    } else {
      g.add(valveBarrel(r, L, rB, bodyMat));
    }
    // 对夹盘尺寸（盘厚/盘径）：后面装蜗轮箱时还要用它算「法兰外缘」，提到块外共用
    const jtf = r * 0.62 * (0.85 + flOD * 0.15), jLv = r * 0.30, jrf = r * 1.70 * flOD;
    if (isPlug) {
      // 蜗轮球阀：阀侧盘 + 管侧盘对夹，每端两面各一圈大六角螺母（参考图最显眼的特征）
      // 中缝面在 y = ±(L/2 + tf)，阀侧盘背面正好压在阀体端面（±L/2）上，不留缝
      [-1, 1].forEach(k => {
        const j = plugJoint(r, rB, bodyMat, { rf: jrf, tf: jtf, Lv: jLv, boltN: nutN });
        j.name = k < 0 ? 'plug.jointU' : 'plug.jointD';   // U=上游、D=下游（便于几何审计）
        j.position.y = k * (L / 2 + jtf);
        if (k < 0) j.rotation.x = PI;
        g.add(j);
      });
    } else {
      [-1, 1].forEach(k => {
        // 泥浆阀端法兰：直径≈1.87 管外径、盘厚加厚、螺母按现场比例放大（GIF/照片实测）
        const fl = flangeAssembly(r, bodyMat, flOpt);
        fl.position.y = k * L / 2;
        if (k < 0) fl.rotation.x = PI;
        g.add(fl);
      });
    }

    // —— 黄色蜗轮球阀（按模型库三视图 + 现场照片重建）：直筒阀体 + 对夹法兰 + 圆头短颈蜗轮箱 + 颈部侧面外伸上扬蜗杆轴 + 四辐大轮 ——
    if (isPlug) {
      const op = new T.Group();
      // opRot 绕阀杆轴(Z)偏航，opPitch 绕横向(X)俯仰，组合出任意朝向
      op.rotation.order = 'ZXY';
      op.rotation.z = opRot;
      op.rotation.x = opPitch;
      g.add(op);
      const upRot = new T.Matrix4().makeRotationX(PI / 2);   // 圆柱轴 +Y → 局部 +Z（朝上）

      // 阀体顶部阀盖颈：短圆柱 + 底部压环 + 顶部承座（参考图箱体下方露出的黄色粗颈，位于大圆头正下方）
      const yc = -r * 0.11;                         // 蜗轮箱大圆头圆心（沿管轴，略偏上游）
      const yNeck = yc;
      const bonR = r * 0.66;
      const neckH = r * 0.28 * kNeck;               // 箱底离阀体顶的高度
      const zBase = rB + neckH;                     // 箱底高度
      const bon = new T.Mesh(new T.CylinderGeometry(bonR * 0.94, bonR, neckH + r * 0.08, seg(28)), bodyMat);
      bon.name = 'plug.bon';
      bon.rotation.x = PI / 2;
      bon.position.set(0, yNeck, zBase - (neckH + r * 0.08) / 2);
      bon.castShadow = bon.receiveShadow = true;
      op.add(bon);
      // 底部压环（坐在阀体顶上，比颈粗一圈）
      const bfl = new T.Mesh(new T.CylinderGeometry(bonR * 1.22, bonR * 1.26, r * 0.10, seg(32)), bodyMat);
      bfl.name = 'plug.bonFlange';
      bfl.rotation.x = PI / 2;
      bfl.position.set(0, yNeck, rB - r * 0.015);
      bfl.castShadow = true;
      op.add(bfl);
      // 顶部承座（紧贴箱底，比颈略粗）
      const seat = new T.Mesh(new T.CylinderGeometry(bonR * 1.10, bonR * 1.10, r * 0.07, seg(32)), bodyMat);
      seat.name = 'plug.bonSeat';
      seat.rotation.x = PI / 2;
      seat.position.set(0, yNeck, zBase - r * 0.03);
      seat.castShadow = true;
      op.add(seat);

      // 蜗轮箱平面轮廓：下游大圆头（半径 1.13r，圆心 yc）+ 上游短颈（半宽 0.86r，端面 yNose）—— 模型库三视图量测
      const Rl = r * 1.08;                          // 大圆头半径（箱宽 2.16r）
      const yNose = -r * 1.88;                      // 上游端面（箱长 2.90r）
      const wU = r * 0.88;                          // 颈部半宽
      const rcU = r * 0.22;                         // 上游端圆角
      const wallH = r * 0.50;                       // 侧壁高（减薄至 0.50r：介于过薄的 0.40r 与偏厚的 0.62r 之间，正视比例贴近参考）
      const lidH = r * 0.11;                        // 顶盖厚
      const yInt = yc - Math.sqrt(Math.max(0, Rl * Rl - wU * wU));   // 直颈侧边与大圆交点
      const aInt = Math.atan2(yInt - yc, wU);       // 交点相对大圆的角度（约 -40°）
      const pts = [];
      const arcP = (cx, cy, a0, a1, n, rr) => {
        for (let i = 0; i <= n; i++) {
          const a = a0 + (a1 - a0) * (i / n);
          pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
        }
      };
      arcP(-wU + rcU, yNose + rcU, PI, PI * 1.5, 5, rcU);    // 上游 -X 角
      arcP(wU - rcU, yNose + rcU, PI * 1.5, PI * 2, 5, rcU); // 上游 +X 角
      pts.push([wU, yInt]);
      arcP(0, yc, aInt, PI - aInt, 26, Rl);         // 大圆头：从 +X 侧交点绕下游到 -X 侧交点
      pts.push([-wU, yInt]);
      const shapeOf = sc => {
        const s2 = new T.Shape();
        s2.moveTo(pts[0][0] * sc, pts[0][1] * sc);
        for (let i = 1; i < pts.length; i++) s2.lineTo(pts[i][0] * sc, pts[i][1] * sc);
        s2.closePath();
        return s2;
      };
      // 侧壁
      const wall = new T.Mesh(new T.ExtrudeGeometry(shapeOf(1), { depth: wallH, bevelEnabled: false }), opMat);
      wall.name = 'plug.wall';
      wall.position.z = zBase;
      wall.castShadow = wall.receiveShadow = true;
      op.add(wall);
      // 腰箍（上下合模的凸缝，参考图侧壁中间那一道）
      const beltH = r * 0.07;
      const belt = new T.Mesh(new T.ExtrudeGeometry(shapeOf(1.03), { depth: beltH, bevelEnabled: false }), opMat);
      belt.name = 'plug.belt';
      belt.position.z = zBase + wallH * 0.50 - beltH / 2;
      belt.castShadow = true;
      op.add(belt);
      // 顶盖（轮廓内缩一圈形成压边台阶）
      const lid = new T.Mesh(new T.ExtrudeGeometry(shapeOf(0.97), { depth: lidH, bevelEnabled: false }), opMat);
      lid.name = 'plug.lid';
      lid.position.z = zBase + wallH;
      lid.castShadow = lid.receiveShadow = true;
      op.add(lid);
      const zLid = zBase + wallH + lidH;

      // 顶盖上的圆形凸盖：与大圆头同心，直径≈1.44r
      const Rcv = r * 0.72;
      const covY = yc;
      const covH = r * 0.10;
      const cov = new T.Mesh(new T.CylinderGeometry(Rcv, Rcv * 1.03, covH, seg(36)), opMat);
      cov.name = 'plug.cov';
      cov.rotation.x = PI / 2;
      cov.position.set(0, covY, zLid + covH * 0.5 - r * 0.004);
      cov.castShadow = true;
      op.add(cov);
      const cov2 = new T.Mesh(new T.CylinderGeometry(Rcv * 0.62, Rcv * 0.66, r * 0.065, seg(32)), opMat);
      cov2.name = 'plug.covDisc';
      cov2.rotation.x = PI / 2;
      cov2.position.set(0, covY, zLid + covH + r * 0.026);
      cov2.castShadow = true;
      op.add(cov2);
      // 盖缘一圈小螺栓（8 颗，同色喷漆）
      {
        // 每颗螺栓单独建几何：mergePieces 会就地 applyMatrix4，且 clone 共享 userData（__uvGeo）会串台
        const mkHex = () => {
          const g0 = new T.CylinderGeometry(r * 0.058, r * 0.066, r * 0.064, 6).toNonIndexed();
          g0.computeVertexNormals();
          return g0;
        };
        const cb = [];
        for (let i = 0; i < 8; i++) {
          const a2 = PI * 0.10 + i * PI / 4;
          cb.push({
            geo: mkHex(),
            matrix: trs(Math.cos(a2) * Rcv * 0.88, covY + Math.sin(a2) * Rcv * 0.88, zLid + covH + r * 0.026).multiply(upRot)
          });
        }
        const cbm = mergeMesh(cb, opMat);
        if (cbm) { cbm.name = 'plug.covNuts'; op.add(cbm); }
      }

      // 顶盖一周小六角螺栓：沿轮廓按弧长均布（圆角段/直边段疏密一致）
      {
        const PB = 10;
        const cum = [0];
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
        }
        const total = cum[cum.length - 1];
        const at = (s2) => {
          for (let i = 0; i < pts.length; i++) {
            if (s2 <= cum[i + 1]) {
              const a = pts[i], b = pts[(i + 1) % pts.length];
              const t = (s2 - cum[i]) / Math.max(1e-9, cum[i + 1] - cum[i]);
              return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            }
          }
          return pts[0];
        };
        const bh = r * 0.070;
        const mkHex2 = () => {
          const g0 = new T.CylinderGeometry(r * 0.062, r * 0.072, bh, 6).toNonIndexed();
          g0.computeVertexNormals();
          return g0;
        };
        const pbList = [];
        for (let i = 0; i < PB; i++) {
          const q = at((i + 0.5) * total / PB);
          pbList.push({ geo: mkHex2(), matrix: trs(q[0] * 0.93, q[1] * 0.93, zLid + bh * 0.42).multiply(upRot) });
        }
        const pbm = mergeMesh(pbList, opMat);
        if (pbm) { pbm.name = 'plug.lidBolts'; op.add(pbm); }
      }

      // 铭牌：平贴顶盖、位于圆盘上游偏颈侧，斜放（参考图两块银色标牌：大牌 + 小长条）
      const plateL = r * 0.46, plateW = r * 0.22, plateT = Math.max(0.0015, r * 0.014);
      const plateMat = MAT.white;
      const plate = new T.Mesh(new T.BoxGeometry(plateW, plateL, plateT), plateMat);
      plate.name = 'plug.plate';
      plate.position.set(r * 0.10, covY - r * 0.95, zLid + plateT * 0.55);
      plate.rotation.z = 0.30;
      plate.castShadow = true;
      op.add(plate);
      const subPlate = new T.Mesh(new T.BoxGeometry(plateW * 0.36, plateL * 0.70, plateT * 0.8), plateMat);
      subPlate.name = 'plug.subPlate';
      subPlate.position.set(-r * 0.40, covY - r * 0.80, zLid + plateT * 0.5);
      subPlate.rotation.z = 0.30;
      subPlate.castShadow = true;
      op.add(subPlate);

      // 侧壁圆形轴承盖（参考图朝外一侧、颈与大圆头交接处的大圆盖，下缘略探出箱底）
      const sideX = (yy) => {                       // 该轴向位置的侧壁外表面 x
        if (yy <= yInt) return wU;
        const dy = yy - yc;
        return Math.sqrt(Math.max(0, Rl * Rl - dy * dy));
      };
      {
        const lugR = r * 0.27, lugY = yInt - r * 0.02, lugZ = zBase + wallH * 0.50;
        const wallX = sideX(lugY);
        const padW = r * 0.74, padH = r * 0.74, padT = r * 0.10;
        const pad = new T.Mesh(new T.BoxGeometry(padT, padW, padH), opMat);
        pad.name = 'plug.lugPad';
        pad.position.set(wallX + padT * 0.12, lugY, lugZ);
        pad.castShadow = true;
        op.add(pad);
        const lug = new T.Group();
        lug.name = 'plug.lug';
        const lb = new T.Mesh(new T.CylinderGeometry(lugR, lugR * 1.04, r * 0.10, seg(28)), opMat);
        lb.castShadow = true; lug.add(lb);
        const lc = new T.Mesh(new T.CylinderGeometry(lugR * 0.76, lugR * 0.82, r * 0.07, seg(24)), opMat);
        lc.position.y = r * 0.065; lc.castShadow = true; lug.add(lc);
        lug.rotation.z = -PI / 2;                   // +Y 圆柱轴转向 +X（朝外）
        lug.position.set(wallX + r * 0.115, lugY, lugZ);
        op.add(lug);
      }

      // 下游端两根外伸螺柱（参考图下游端面上并排的两根圆头螺柱）
      {
        const studs = [];
        [-0.78, 0.78].forEach(sx => {
          const xr = sx * r;
          const yy = yc + Math.sqrt(Math.max(0, Rl * Rl - xr * xr));
          const g1 = new T.CylinderGeometry(r * 0.058, r * 0.062, r * 0.24, 10).toNonIndexed();
          g1.computeVertexNormals();
          studs.push({ geo: g1, matrix: trs(xr, yy + r * 0.06, zBase + wallH * 0.66) });
          studs.push({ geo: new T.SphereGeometry(r * 0.072, 10, 6), matrix: trs(xr, yy + r * 0.19, zBase + wallH * 0.66) });
        });
        const sm = mergeMesh(studs, opMat);
        if (sm) { sm.name = 'plug.studs'; op.add(sm); }
      }

      // 手轮：装在箱体颈部 -X 侧（外侧）壁上，蜗杆轴垂直于管轴严格水平向外伸出；四根圆钢辐条呈「×」、端头伸出轮缘
      const Rw = Math.max(0.026, r * 1.35) * kWheel;       // 轮缘半径
      const tiltW = 0;                               // 手轮轴严格水平（按用户反馈取消 5° 上扬）
      const axisOut = V3(-Math.cos(tiltW), 0, Math.sin(tiltW));   // 箱体 → 手轮（-X 侧向外，水平）
      const axisDir = axisOut.clone().negate();            // 手轮 → 箱体（轮面法线）
      const yExit = yNose + r * 0.55;                      // 轴出口：距上游端面 0.55r
      const zShaft = zBase + wallH * 0.80;                 // 轴出口高度：侧壁上部（箱壁减薄后按比例下移，保持壁内居中偏上）
      const shaftExit = V3(-wU, yExit, zShaft);
      const Ls = r * 1.70;                                 // 侧壁到轮心的轴长
      const wc = shaftExit.clone().addScaledVector(axisOut, Ls);
      // 侧壁轴套凸台
      const sboH = r * 0.16;
      const sboss = new T.Mesh(new T.CylinderGeometry(r * 0.20, r * 0.26, sboH, seg(24)), opMat);
      sboss.name = 'plug.shaftBoss';
      sboss.quaternion.setFromUnitVectors(V3(0, 1, 0), axisOut);
      sboss.position.copy(shaftExit).addScaledVector(axisOut, sboH * 0.15);
      sboss.castShadow = true;
      op.add(sboss);
      // 蜗杆轴（从箱内一直伸到轮心）
      const shaft = tube(shaftExit.clone().addScaledVector(axisOut, -r * 0.10), wc.clone(), r * 0.092, opMat, seg(18));
      if (shaft) { shaft.name = 'plug.shaft'; op.add(shaft); }
      // 轴出侧壁处的压紧套环
      const sring = new T.Mesh(new T.CylinderGeometry(r * 0.155, r * 0.165, r * 0.07, seg(20)), opMat);
      sring.name = 'plug.shaftRing';
      sring.quaternion.setFromUnitVectors(V3(0, 1, 0), axisOut);
      sring.position.copy(shaftExit).addScaledVector(axisOut, sboH * 0.95 + r * 0.025);
      sring.castShadow = true;
      op.add(sring);
      // 手轮本体（轮面法线对准蜗杆轴，轴与轮面严格垂直）
      const wg = handwheelGroup(Rw, wheelMat, wheelMat, {
        spokes, tube: 0.050, hub: 0.13, hubLen: 2.9, spokeT: 0.092, rimScale: 1.20, round: true,
        overhang: 0.30, phase: 0.70
      });
      wg.name = 'plug.wheel';
      wg.quaternion.setFromUnitVectors(V3(0, 0, 1), axisDir);
      wg.position.copy(wc);
      op.add(wg);
      // 轮毂外端锥帽（参考图轮毂外端带一个锥形帽）
      const hcap = new T.Mesh(new T.ConeGeometry(Rw * 0.10, Rw * 0.12, seg(16)), wheelMat);
      hcap.name = 'plug.hubCap';
      hcap.quaternion.setFromUnitVectors(V3(0, 1, 0), axisOut);
      hcap.position.copy(wc).addScaledVector(axisOut, Rw * 0.155 + Rw * 0.058);
      hcap.castShadow = true;
      op.add(hcap);

      // 阀体环向焊缝（两端圆肩起点处各一道）+ 下游侧缝上的小圆牌
      const rBodyAt = plugBodyRadius(r, rB, L);
      const seamY = L * 0.30;
      [-1, 1].forEach(k => {
        const yy = k * seamY;
        const seam = new T.Mesh(new T.TorusGeometry(rBodyAt(yy) + r * 0.003, Math.max(0.0018, r * 0.013), 6, seg(56)), bodyMat);
        seam.name = k < 0 ? 'plug.seamU' : 'plug.seam';
        seam.rotation.x = PI / 2;
        seam.position.set(0, yy, 0);
        seam.castShadow = true;
        g.add(seam);
      });
      const tag = new T.Mesh(new T.CylinderGeometry(r * 0.125, r * 0.125, Math.max(0.0015, r * 0.030), seg(20)), trimMat);
      tag.name = 'plug.tag';
      const tagA = 0.26, tagY = seamY;
      const tagDir = V3(Math.cos(tagA), 0, Math.sin(tagA));
      const tagR = rBodyAt(tagY) + r * 0.006;
      tag.quaternion.setFromUnitVectors(V3(0, 1, 0), tagDir);
      tag.position.set(tagDir.x * tagR, tagY, tagDir.z * tagR);
      g.add(tag);
      return g;
    }

    // —— 泥浆阀：按现场照片比例重建 —— 鼓形阀体 + 厚圆盲盖 + 侧压盖/阀杆 + 五辐大轮
    if (isSlurry) {
      const op = new T.Group();
      // 泥浆阀机构沿局部 X 布置（手轮 +X、端盖 -X），必须绕管轴（局部 Y）旋转才不会翘起来。
      // PI 为左右装正的基准角；opRot(偏航) 绕管轴水平转，opPitch(俯仰) 绕局部 Z 抬起/压下，
      // 两轴组合可把机构摆到空间任意朝向。默认 opPitch=0 时与旧版几何完全一致。
      op.rotation.order = 'YZX';
      op.rotation.y = PI + opRot;
      op.rotation.z = opPitch;
      g.add(op);
      const q = r * kBody;   // 缩放基准半径：随"阀体直径"滑块等比缩放，kBody=1 时 q=r 保持白模 1:1
      const bodyR = q * 1.62;

      // 左（-X）侧端盖：白模是平圆盘 + 外圈一圈圆头螺柱（不是圆弧封头）
      // 量测：盖径≈0.67 球径≈3.08r，盘厚≈0.42r，外露圆头≈0.16r
      const covR = q * 1.54, covT = q * 0.42, covX = q * 2.52;
      const cboss = new T.Mesh(new T.CylinderGeometry(q * 1.30, q * 1.38, q * 0.42, seg(28)), bodyMat);
      cboss.rotation.z = PI / 2;
      cboss.position.x = -(bodyR + q * 0.18);
      cboss.castShadow = true;
      op.add(cboss);
      const cov = new T.Mesh(new T.CylinderGeometry(covR, covR, covT, seg(36)), bodyMat);
      cov.rotation.z = PI / 2;
      cov.position.x = -covX;
      cov.castShadow = true;
      op.add(cov);
      // 端面一圈圆头螺柱（白模端盖可数的一圈圆头）
      const cstuds = domeStudRing(covR * 0.84, nutN, q * 0.105, q * 0.16, bodyMat, 0);
      if (cstuds) {
        cstuds.rotation.z = PI / 2;
        cstuds.position.x = -(covX + covT / 2);
        op.add(cstuds);
      }

      // 右（+X）侧：球侧短锥台 + 压盖法兰(圆头螺柱) + 带槽阀杆座 + 细阀杆
      // 白模量测：压盖法兰径≈1.54r 与端盖对称；阀杆座是带一条轴向槽的圆柱
      const neckL = q * 0.40 * kNeck;
      const sboss = new T.Mesh(new T.CylinderGeometry(q * 1.30, q * 1.38, neckL, seg(28)), bodyMat);
      sboss.rotation.z = PI / 2;
      sboss.position.x = bodyR + neckL / 2;
      sboss.castShadow = true;
      op.add(sboss);
      const sflR = q * 1.54, sflT = q * 0.42;
      const xFl = bodyR + neckL;
      const sfl = new T.Mesh(new T.CylinderGeometry(sflR, sflR, sflT, seg(34)), bodyMat);
      sfl.rotation.z = PI / 2;
      sfl.position.x = xFl + sflT / 2;
      sfl.castShadow = true;
      op.add(sfl);
      const sstuds = domeStudRing(sflR * 0.84, nutN, q * 0.105, q * 0.16, bodyMat, 0);
      if (sstuds) {
        sstuds.rotation.z = -PI / 2;
        sstuds.position.x = xFl + sflT;
        op.add(sstuds);
      }
      // 带轴向槽的阀杆座（白模特征：粗圆柱上一条矩形键槽）
      const seatR = q * 0.58, seatL = q * 0.95;
      const seat = new T.Mesh(new T.CylinderGeometry(seatR, seatR, seatL, seg(24)), bodyMat);
      seat.rotation.z = PI / 2;
      seat.position.x = xFl + sflT + seatL / 2;
      seat.castShadow = true;
      op.add(seat);
      const slot = boxAt(xFl + sflT + seatL * 0.55, seatR * 0.55, 0, seatL * 0.55, q * 0.20, q * 0.30, trimMat);
      op.add(slot);

      // 手轮：照片为五辐条、圆钢轮缘、小轮毂，轮径≈2.45r，轮心离管轴≈4.55r
      const Rw = Math.max(0.006, q * 2.45) * kWheel;
      const wx = q * 5.20;
      const wg = handwheelGroup(Rw, wheelMat, trimMat, { spokes, tube: 0.055, hub: 0.19 });
      wg.rotation.y = PI / 2;
      wg.position.set(wx, 0, 0);
      op.add(wg);
      const shaft = tube(V3(xFl + sflT, 0, 0), V3(wx + q * 0.10, 0, 0), Math.max(0.003, q * 0.36), bodyMat, seg(12));
      if (shaft) op.add(shaft);
      // 轴端外露螺纹 + 六角螺母
      const tip = tube(V3(wx + q * 0.08, 0, 0), V3(wx + q * 0.38, 0, 0), Math.max(0.0025, q * 0.20), MAT.steel, seg(12));
      if (tip) op.add(tip);
      const axleNut = new T.Mesh(new T.CylinderGeometry(q * 0.30, q * 0.30, q * 0.20, 6), MAT.steel);
      axleNut.rotation.z = -PI / 2;
      axleNut.position.x = wx + q * 0.24;
      op.add(axleNut);
      // 铭牌（文字不做，只保留金属牌形态）
      op.add(boxAt(0, 0, bodyR - q * 0.02, q * 0.60, q * 0.42, Math.max(0.001, q * 0.02), MAT.steel));
      return g;
    }

    // —— 止回阀：顶部螺栓盖板 ——
    if (isCheck) {
      const coverR = r * 1.16;
      const covH = Math.max(0.05, r * 0.30);
      const bossH = Math.max(0.05, r * 0.55) * kNeck;
      // 凸起的阀盖座
      const boss = new T.Mesh(new T.CylinderGeometry(r * 0.86, r * 0.94, bossH, seg(24)), bodyMat);
      boss.rotation.x = PI / 2;
      boss.position.z = rB * 0.84 + bossH / 2;
      boss.castShadow = true;
      g.add(boss);
      const zCov = rB * 0.84 + bossH;
      const cov = new T.Mesh(new T.CylinderGeometry(coverR, coverR, covH, seg(28)), bodyMat);
      cov.rotation.x = PI / 2;
      cov.position.z = zCov + covH / 2;
      cov.castShadow = true;
      g.add(cov);
      const domeTop = new T.Mesh(new T.SphereGeometry(coverR * 0.60, seg(20), 10, 0, PI * 2, 0, PI / 2), bodyMat);
      domeTop.scale.z = 0.5;
      domeTop.position.z = zCov + covH;
      g.add(domeTop);
      const cs = domeStudRing(coverR * 0.82, 8, Math.max(0.009, r * 0.045), Math.max(0.018, r * 0.08), bodyMat, 0);
      if (cs) { cs.rotation.x = PI / 2; cs.position.z = zCov + covH; g.add(cs); }
      return g;
    }

    // —— 通用阀盖：安装垫 + 颈部 + 螺栓阀盖法兰 ——
    const rn = Math.max(0.020, r * 0.40);
    const zTop = rB * 0.88;
    const padH = Math.max(0.009, r * 0.09);
    const pad = new T.Mesh(new T.CylinderGeometry(rn * 1.30, rn * 1.42, padH, seg(22)), bodyMat);
    pad.rotation.x = PI / 2;
    pad.position.z = zTop + padH / 2;
    g.add(pad);
    const neckH = ((kind === 'wheel' || kind === 'globe') ? Math.max(0.055, r * 0.60) : Math.max(0.038, r * 0.36)) * kNeck;
    const neck = new T.Mesh(new T.CylinderGeometry(rn, rn * 1.05, neckH, seg(20)), bodyMat);
    neck.rotation.x = PI / 2;
    neck.position.z = zTop + padH + neckH / 2;
    g.add(neck);
    const zNeck = zTop + padH + neckH;
    const bfR = rn * 1.70, bfT = Math.max(0.026, r * 0.13);
    const bf = new T.Mesh(new T.CylinderGeometry(bfR, bfR, bfT, seg(24)), bodyMat);
    bf.rotation.x = PI / 2;
    bf.position.z = zNeck + bfT / 2;
    g.add(bf);
    const bst = domeStudRing(bfR * 0.78, 8, Math.max(0.007, r * 0.032), Math.max(0.010, r * 0.042), bodyMat, 0);
    if (bst) { bst.rotation.x = PI / 2; bst.position.z = zNeck + bfT; g.add(bst); }
    const bonTop = zNeck + bfT;
    const stemR = Math.max(0.013, r * 0.07);
    // 操作机构整体（可绕竖轴旋转，改变执行机构/手轮朝向）
    const op = new T.Group();
    // 执行机构：opRot 绕阀杆轴(Z)偏航，opPitch 绕水平 X 轴俯仰，组合出任意朝向
    op.rotation.order = 'ZXY';
    op.rotation.z = opRot;
    op.rotation.x = opPitch;
    g.add(op);

    // 电动执行机构（计量调压区钢阀）
    if (isAuto) {
      // 现场电动球阀：阀体两端同样是成对法兰螺栓连接（已在公共段生成），不再做径向螺母圈
      // 阀杆上先立一段方钢支架，再装蓝色长方体电动执行机构，
      // 执行机构正面挂白色铭牌，前方（上游侧）斜伸手轮做手动操作。
      const zStem = bonTop + Math.max(0.06, r * 0.16);
      const stem = tube(V3(0, 0, bonTop), V3(0, 0, zStem), stemR, MAT.steel, seg(12));
      if (stem) op.add(stem);
      // 短立柱：现场执行机构基本压在阀盖法兰上
      const bracketH = Math.max(0.05, r * 0.20) * kNeck;
      const bwPre = Math.max(0.16, rB * 1.65);
      const bp = boxAt(0, 0, zStem + bracketH / 2, bwPre * 0.34, bwPre * 0.34, bracketH, trimMat);
      op.add(bp);
      const bp2 = boxAt(0, 0, zStem + bracketH / 2, bwPre * 0.52, bwPre * 0.52, bracketH * 0.16, trimMat);
      op.add(bp2);
      const zAct = zStem + bracketH;
      // 执行机构底座法兰（比箱体略大一圈，现场是带螺栓的铸铁底座）
      const afR = bwPre * 0.64, afT = Math.max(0.014, bwPre * 0.045);
      const af = new T.Mesh(new T.CylinderGeometry(afR, afR, afT, seg(22)), trimMat);
      af.rotation.x = PI / 2;
      af.position.z = zAct + afT / 2;
      op.add(af);
      const astd = domeStudRing(afR * 0.82, 8, Math.max(0.007, bwPre * 0.014), Math.max(0.014, bwPre * 0.030), MAT.bolt, 0);
      if (astd) { astd.rotation.x = PI / 2; astd.position.z = zAct + afT; op.add(astd); }

      // 执行机构箱体：尺寸随阀体大小走（小口径阀的执行机构相对更大一点）
      const bw = bwPre, bl = bw * 1.35, bh = Math.max(0.12, rB * 1.08);
      const zBox = zAct + afT + bh / 2;
      op.add(boxAt(0, 0, zBox, bw, bl, bh, MAT.blue));
      const lid = new T.Mesh(new T.CylinderGeometry(bw * 0.40, bw * 0.40, 0.018, seg(24)), MAT.blue);
      lid.rotation.x = PI / 2;
      lid.position.z = zBox + bh / 2 + 0.009;
      op.add(lid);
      const lidRing = new T.Mesh(new T.CylinderGeometry(bw * 0.24, bw * 0.24, 0.014, seg(20)), MAT.blue);
      lidRing.rotation.x = PI / 2;
      lidRing.position.z = zBox + bh / 2 + 0.024;
      op.add(lidRing);
      // 侧面接线盒（小的灰盒）
      op.add(boxAt(bw * 0.54, 0, zBox - bh * 0.10, bw * 0.10, bw * 0.28, bh * 0.46, MAT.dark));
      // 白色铭牌（贴在执行机构正面）
      op.add(boxAt(0, -bl / 2 - 0.007, zBox + bh * 0.08, bw * 0.44, 0.012, bh * 0.28, MAT.plate));

      // 手动操作手轮：装在箱体正面（上游侧）伸出的轮轴上，轮面垂直于管轴
      const hwR = Math.max(0.095, Math.min(0.55, rB * 1.05)) * kWheel;
      const zHub = zBox - bh * 0.08;
      const yFace = -bl / 2;
      const yHub = yFace - Math.max(0.05, hwR * 0.30);
      // 轮轴座 + 轴 + 两根拉杆（现场是左右两根斜撑拉住轮轴）
      const boss = new T.Mesh(new T.CylinderGeometry(hwR * 0.24, hwR * 0.28, 0.035, seg(16)), MAT.blue);
      boss.rotation.x = PI / 2;
      boss.position.set(0, yFace - 0.016, zHub);
      op.add(boss);
      const hwArm = tube(V3(0, yFace, zHub), V3(0, yHub, zHub), Math.max(0.014, hwR * 0.085), MAT.steel, seg(10));
      if (hwArm) op.add(hwArm);
      [-1, 1].forEach(k => {
        const stay = tube(V3(k * bw * 0.40, yFace - 0.004, zBox + bh * 0.30), V3(0, yHub + 0.01, zHub), 0.010, MAT.steel, seg(8));
        if (stay) op.add(stay);
      });
      const hw = handwheelGroup(hwR, wheelMat, MAT.steel, { spokes });
      hw.rotation.x = PI / 2;
      hw.position.set(0, yHub - 0.008, zHub);
      op.add(hw);
      return g;
    }

    // 球阀/蝶阀：顶部板手
    if (isBall || isBF) {
      const levZ = bonTop + Math.max(0.02, r * 0.07);
      const armL = (isBF ? 0.30 : 0.36) * s * kWheel;
      const stem = tube(V3(0, 0, bonTop), V3(0, 0, levZ), stemR, MAT.steel, seg(12));
      if (stem) op.add(stem);
      const arm = new T.Mesh(new T.BoxGeometry(armL, 0.032 * s, 0.026 * s), MAT.handle);
      arm.position.set(armL * 0.30, 0, levZ);
      arm.castShadow = true;
      op.add(arm);
      const knob = new T.Mesh(new T.CylinderGeometry(0.026 * s, 0.026 * s, 0.06 * s, 10), MAT.handle);
      knob.rotation.z = PI / 2;
      knob.position.set(armL * 0.72, 0, levZ - 0.02 * s);
      op.add(knob);
      return g;
    }

    // —— 闸阀/截止阀：阀杆 + 侧装伞齿轮箱和红色大轮（现场放空/旁通阀样式）——
    // 现场红阀端部同样是成对法兰螺栓连接（公共段已生成），不再做径向螺母圈
    const stemTop = bonTop + Math.max(0.05, r * 0.18);
    const stem = tube(V3(0, 0, bonTop), V3(0, 0, stemTop), stemR, MAT.steel, seg(12));
    if (stem) op.add(stem);
    const gland = new T.Mesh(new T.CylinderGeometry(stemR * 2.4, stemR * 2.4, Math.max(0.03, r * 0.14), seg(16)), trimMat);
    gland.rotation.x = PI / 2;
    gland.position.z = bonTop + 0.02;
    op.add(gland);
    const capT = new T.Mesh(new T.CylinderGeometry(rn * 0.52, rn * 0.60, Math.max(0.028, r * 0.10), seg(16)), trimMat);
    capT.rotation.x = PI / 2;
    capT.position.z = stemTop + 0.014;
    op.add(capT);
    // 侧传动箱（伞齿轮箱）+ 侧装大轮（现场红阀：伞齿轮箱挂在阀盖侧面，大轮直接装在箱体端面）
    const zH = bonTop + Math.max(0.03, r * 0.11);
    const ghR = rn * 0.95, ghL = rn * 1.15;
    const gh = new T.Mesh(new T.CylinderGeometry(ghR, ghR * 1.06, ghL, seg(22)), trimMat);
    gh.rotation.z = PI / 2;
    gh.position.set(-rn * 0.35 - ghL / 2, 0, zH);
    gh.castShadow = true;
    op.add(gh);
    // 箱体端面的盖板
    const ghCap = new T.Mesh(new T.CylinderGeometry(ghR * 0.92, ghR * 0.92, 0.022, seg(18)), trimMat);
    ghCap.rotation.z = PI / 2;
    ghCap.position.set(-rn * 0.35 - ghL - 0.011, 0, zH);
    op.add(ghCap);
    const Rw = Math.max(0.075, Math.min(0.62, rB * 1.25)) * kWheel;
    const rfOutR = r + Math.max(0.052, r * 0.90) * 0.84;
    const xW = -(rfOutR + Rw * 0.06);
    const wg = handwheelGroup(Rw, wheelMat, trimMat, { spokes });
    wg.rotation.y = PI / 2;
    wg.position.set(xW, 0, zH);
    op.add(wg);
    const sh = tube(V3(-rn * 0.30, 0, zH), V3(xW, 0, zH), Math.max(0.014, r * 0.05), MAT.steel, seg(10));
    if (sh) op.add(sh);
    return g;
  }

  /* ---------------- 阀门缩略图（属性面板选型用） ---------------- */
  const _vThumb = {};
  const VTHUMB_COLOR = { plug: 'yellow', auto: 'yellow', wheel: 'red', globe: 'red', ball: 'red', butterfly: 'blue', check: 'steel', slurry: 'red' };
  function valveThumb(kind, color) {
    const key = kind + '|' + (color || '');
    if (_vThumb[key] !== undefined) return _vThumb[key];
    let url = '';
    try {
      const W = 240, H = 150;
      const rc = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      rc.setPixelRatio(1);
      rc.setSize(W, H, false);
      const sc = new T.Scene();
      const cam = new T.PerspectiveCamera(26, W / H, 0.01, 100);
      sc.add(new T.HemisphereLight(0xe6eef7, 0x2b3037, 1.35));
      const d1 = new T.DirectionalLight(0xffffff, 2.0); d1.position.set(2.4, 3.6, 2.4); sc.add(d1);
      const d2 = new T.DirectionalLight(0xa9c6e2, 0.85); d2.position.set(-2.6, 1.1, -2.2); sc.add(d2);
      const vm = valveMesh({ kind: kind, color: color || '' }, 0.4, V3(0, 0, 0), V3(1, 0, 0));
      sc.add(vm);
      const box = new T.Box3().setFromObject(vm);
      const sph = box.getBoundingSphere(new T.Sphere());
      const d = (sph.radius / Math.sin(26 * PI / 360)) * 0.78;
      cam.near = d * 0.05; cam.far = d * 6;
      cam.position.set(sph.center.x + d * 0.70, sph.center.y + d * 0.46, sph.center.z + d * 0.96);
      cam.lookAt(sph.center);
      rc.render(sc, cam);
      url = rc.domElement.toDataURL('image/png');
      const gl = rc.getContext();
      if (gl) { const ext = gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); }
      rc.dispose();
    } catch (e) { url = ''; }
    _vThumb[key] = url;
    return url;
  }

  /* ---------------- 设备 ---------------- */
  /* ---------------- 设备接管：补强圈 + 短节 + 法兰 ---------------- */
  // 找接管口附近的管端，用于把管端法兰和设备接管法兰做成同径对接
  function pipeEndNear(p, maxD) {
    let best = null, bd = maxD || 0.38;
    ST.pipes.forEach(pipe => {
      if (!pipe._pl) return;
      [0, pipe._pl.total].forEach((s, k) => {
        const q = samplePath(pipe._pl, s);
        const d = q.p.distanceTo(p);
        if (d < bd) { bd = d; best = { pipe: pipe, s: s, side: k, q: q, d: d }; }
      });
    });
    return best;
  }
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
  /* ===== 设备朝向（d.rot，单位度）=====
     设备几何按世界坐标烘焙（每个构件直接写绝对位置），所以旋转只在最外层绕设备中心
     (d.x,d.z) 绕 Y 轴做。管端判定必须把世界点换到"设备未旋转"的坐标系里，
     而接管登记（DEV_NOZ）又要换回世界坐标，否则管道对接会认错位置。 */
  let NOZ_DEV = null;                                   // 当前正在建 mesh 的设备（nozzle 登记时用）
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

  // 管道插到立罐罐体：按管端位置自动生成一道同径接管
  function autoNozzlesForVessel(d) {
    if (d.kind !== 'vesselV') return [];
    const G = vesselVGeom(d);
    const out = [];
    // 设备可整机抬高（d.y）：罐壁几何仍按地面基准算，比对前先把管端换到设备局部坐标
    const Y0 = +d.y || 0;
    (ST.pipes || []).forEach(p => {
      const pl = p._pl;
      if (!pl) return;
      [0, pl.total].forEach(s => {
        const q = samplePath(pl, s);
        if (!q) return;
        const ql = devLocalP(d, Y0 ? V3(q.p.x, q.p.y - Y0, q.p.z) : q.p.clone());
        const sp = vesselVSurfacePoint(d, G, ql);
        const dv = ql.clone().sub(sp);
        const dist = dv.length();
        if (dist > 0.72) return;                       // 离罐壁太远，不当作插入
        if (vesselVOutsideFactor(d, G, ql) < 0.94) return; // 管端已深入罐内，不反向做接管
        const dir = dist > 1e-5 ? dv.clone().normalize() : V3(0, 1, 0);
        out.push({ p: q.p.clone(), dir: dir, r: Math.max(0.025, p.dn / 2),
          len: Math.max(0.035, dist), pipe: p, root: sp.clone() });
      });
    });
    // 同一个位置只保留一道接管
    return out.filter((a, i) => out.findIndex(b => b.p.distanceTo(a.p) < 0.18) === i);
  }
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
  // 管道插到卧罐罐体：按管端位置自动生成一道同径接管（与立式同逻辑）
  function autoNozzlesForH(d) {
    if (d.kind !== 'vesselH') return [];
    const G = vesselHGeom(d);
    const out = [];
    const Y0 = +d.y || 0;
    (ST.pipes || []).forEach(p => {
      const pl = p._pl;
      if (!pl) return;
      [0, pl.total].forEach(s => {
        const q = samplePath(pl, s);
        if (!q) return;
        const ql = devLocalP(d, Y0 ? V3(q.p.x, q.p.y - Y0, q.p.z) : q.p.clone());
        const sp = vesselHSurfacePoint(d, G, ql);
        const dv = ql.clone().sub(sp);
        const dist = dv.length();
        if (dist > 0.72) return;                          // 离罐壁太远
        if (vesselHOutsideFactor(d, G, ql) < 0.94) return; // 管端已深入罐内
        const dir = dist > 1e-5 ? dv.clone().normalize() : V3(0, 1, 0);
        out.push({ p: q.p.clone(), dir: dir, r: Math.max(0.025, p.dn / 2),
          len: Math.max(0.035, dist), pipe: p, root: sp.clone() });
      });
    });
    return out.filter((a, i) => out.findIndex(b => b.p.distanceTo(a.p) < 0.18) === i);
  }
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
  // 快开盲板通用工具：轴向坐标 / 方位角映射 / 螺栓螺母 / 安全联锁板漆色
  function capKit(r, cy, z, xEnd, side) {
    const DEG = PI / 180;
    const X = k => xEnd + side * r * k;                       // 轴向坐标（以筒体端面为 0，向外为正，单位 r）
    const py = (deg, rr) => cy + Math.sin(deg * DEG) * rr;    // 屏幕方位角（0=右、90=上）→ 世界 Y
    const pz = (deg, rr) => z - Math.cos(deg * DEG) * rr;     // 同上 → 世界 Z
    const radRot = deg => (deg - 90) * DEG;                   // 让箱体/圆柱的 +Y 指向该方位径向外
    const cylX = (x, y, zz, rr, len, m) => {                  // 沿轴向的短柱（销轴/螺栓/凸台）
      const c = new T.Mesh(new T.CylinderGeometry(rr, rr, len, 12), m || MAT.bolt);
      c.rotation.z = PI / 2; c.position.set(x, y, zz); c.castShadow = true; return c;
    };
    const nutX = (x, y, zz, rr, len) => {                     // 六角螺母（轴向）
      const c = new T.Mesh(new T.CylinderGeometry(rr, rr, len, 6), MAT.bolt);
      c.rotation.z = PI / 2; c.position.set(x, y, zz); c.castShadow = true; return c;
    };
    const nutY = (x, y, zz, rr, len) => {                     // 六角螺母（切向，正反扣丝杠用）
      const c = new T.Mesh(new T.CylinderGeometry(rr, rr, len, 6), MAT.bolt);
      c.position.set(x, y, zz); c.castShadow = true; return c;
    };
    const greenMat = capKit._safe || (capKit._safe =
      new T.MeshStandardMaterial({ color: 0x1E6840, roughness: 0.66, metalness: 0.05 }));
    return { DEG, X, py, pz, radRot, cylX, nutX, nutY, greenMat };
  }
  // 快开盲板：类型分发（卡箍式 / 锁环式）
  function quickOpenEndCap(g, d, G, side) {
    if ((d.capType || 'clamp') === 'lockring') capLockRing(g, d, G, side);
    else capClamp(g, d, G, side);
  }
  // ── 卡箍式（两瓣卡箍型 KG，按现场件/产品图重建）
  //    卡箍是套在筒体端部的宽环带（内径咬住盖缘），缝在 0°/180°：
  //      0°   右侧：平行连杆竖板 + 上下两臂 + 铰接销（连接上下两瓣、保证同步张开）
  //      45°  右上：压紧把手（斜臂 + 六角螺母 + 销轴）
  //      90°  顶部：圆头带孔吊耳
  //      165° 左上：竖直丝杠 + 横板支座 + 操作手柄 + 红色锁块 + 安全链
  //      270° 底部：横向导向杆（两端耳板 + 销轴）
  //    盖面：右下圆凸台（一圈螺栓孔）+ 红警示牌 + 型号铭牌 + 操作说明铭牌
  function capClamp(g, d, G, side) {
    const r = G.r, cy = G.cy, z = d.z;
    const xEnd = side > 0 ? G.xR : G.xL;
    const { DEG, X, py, pz, radRot, cylX, nutX, nutY, greenMat } = capKit(r, cy, z, xEnd, side);
    const Rcov = r * 0.935;                           // 盲板盖半径
    const Rin = r * 0.945;                            // 卡箍内半径（咬住盖缘）
    const Rout = r * 1.125;                           // 卡箍外半径
    const cw = Math.max(0.055, r * 0.260);            // 卡箍轴向宽度
    const xc = X(0.070);                              // 卡箍轴向中心（套住筒体端部）
    const kEnd = 0.200;                               // 卡箍外端面
    const th = Math.max(0.020, r * 0.065);            // 盖板厚
    const kFace = 0.155;                              // 盖面轴向位置（明显缩于卡箍端面）

    // 1. 筒体端部焊缝（卡箍背面）与盖背密封面
    const weld = new T.Mesh(new T.TorusGeometry(r * 1.004, Math.max(0.008, r * 0.016), 6, seg(46)), MAT.weld);
    weld.rotation.y = PI / 2;
    weld.position.set(X(-r * 0.075), cy, z);
    g.add(weld);
    // 盖背凸台（密封座面）
    const collar = new T.Mesh(new T.CylinderGeometry(Rin * 0.996, Rin * 0.996, r * 0.100, seg(48)), MAT.vessel);
    collar.rotation.z = PI / 2;
    collar.position.set(X(0.045), cy, z);
    collar.castShadow = collar.receiveShadow = true;
    g.add(collar);
    // O 形密封圈（筒体端面沟槽内，微露一圈）
    const oring = new T.Mesh(new T.TorusGeometry(Rcov * 0.945, Math.max(0.005, r * 0.010), 6, seg(40)), MAT.gasket);
    oring.rotation.y = PI / 2;
    oring.position.set(X(0.008), cy, z);
    g.add(oring);

    // 2. 盲板盖：平盖板 + 盖面外缘圆角
    const body = new T.Mesh(new T.CylinderGeometry(Rcov, Rcov * 0.992, th, seg(48)), MAT.vessel);
    body.rotation.z = PI / 2;
    body.position.set(X(kFace - th / r / 2), cy, z);
    body.castShadow = true;
    g.add(body);
    const turnLine = new T.Mesh(new T.TorusGeometry(Rcov * 0.885, Math.max(0.0035, r * 0.0045), 5, seg(46)), MAT.steel);
    turnLine.rotation.y = PI / 2;
    turnLine.position.set(X(kFace + r * 0.002), cy, z);
    g.add(turnLine);
    const capRim = new T.Mesh(new T.TorusGeometry(Rcov * 0.988, Math.max(0.006, r * 0.010), 6, seg(48)), MAT.vessel);
    capRim.rotation.y = PI / 2;
    capRim.position.set(X(kFace - r * 0.004), cy, z);
    g.add(capRim);

    // 3. 两瓣卡箍：缝在 0°/180°（各留 1.2° 间隙）
    const halves = [[0.8, 179.2], [180.8, 359.2]];
    halves.forEach(arc => {
      const a0 = arc[0], a1 = arc[1];
      const tStart = (180 - a1) * DEG, tLen = (a1 - a0) * DEG;
      const outer = new T.Mesh(new T.CylinderGeometry(Rout, Rout, cw, seg(52), 1, true, tStart, tLen), MAT.flange);
      outer.rotation.z = PI / 2;
      outer.position.set(xc, cy, z);
      outer.castShadow = outer.receiveShadow = true;
      g.add(outer);
      const inner = new T.Mesh(new T.CylinderGeometry(Rin, Rin, cw, seg(52), 1, true, tStart, tLen), MAT.steel);
      inner.rotation.z = PI / 2;
      inner.position.set(xc, cy, z);
      g.add(inner);
      // 前后端面环
      [1, -1].forEach(kk => {
        const fc = new T.Mesh(new T.RingGeometry(Rin, Rout, seg(38), 1, tStart, tLen), MAT.flange);
        fc.rotation.y = PI / 2;
        fc.position.set(xc + side * kk * (cw / 2 - 0.001), cy, z);
        fc.castShadow = fc.receiveShadow = true;
        g.add(fc);
      });
      // 外端面内缘的深色缝（盖缘与卡箍的阴影线）
      const seam = new T.Mesh(new T.RingGeometry(Rin * 0.998, Rin * 1.040, seg(40), 1, tStart, tLen), MAT.steel);
      seam.rotation.y = PI / 2;
      seam.position.set(xc + side * (cw / 2 + 0.0015), cy, z);
      g.add(seam);
      // 两端法兰凸边（照片里环带两端各有一道外凸的台阶边）
      [1, -1].forEach(kk => {
        const edge = new T.Mesh(new T.CylinderGeometry(Rout + r * 0.017, Rout + r * 0.017, cw * 0.155, seg(52), 1, true, tStart, tLen), MAT.flange);
        edge.rotation.z = PI / 2;
        edge.position.set(xc + side * kk * (cw / 2 - cw * 0.078), cy, z);
        edge.castShadow = edge.receiveShadow = true;
        g.add(edge);
      });
    });

    // 4. 卡箍外端面一圈固定螺栓头（照片里环带上有一圈圆头）
    [18, 72, 126, 198, 240, 306].forEach(deg => {
      g.add(nutX(X(kEnd - r * 0.006), py(deg, r * 1.070), pz(deg, r * 1.070), r * 0.030, r * 0.026));
    });

    // 5. 右侧 0°：平行连杆竖板 + 上下两臂 + 铰接销（连接上下两瓣）
    const lidZ = z - (Rout + r * 0.032);              // 竖板径向（0° = -Z 侧）
    const lidX = X(0.268);
    const lidH = r * 1.300, lidW = r * 0.188;
    const lidPlate = new T.Mesh(new T.BoxGeometry(r * 0.074, lidH, lidW), MAT.flange);
    lidPlate.position.set(lidX, cy + r * 0.030, lidZ);
    lidPlate.castShadow = lidPlate.receiveShadow = true;
    g.add(lidPlate);
    // 板面两块浅色标签
    [0.300, -0.235].forEach((fy, i) => {
      const tag = new T.Mesh(new T.PlaneGeometry(r * 0.140, r * 0.215),
        new T.MeshStandardMaterial({ color: i ? 0xC4BDA9 : 0xD2CCBA, roughness: 0.88, metalness: 0.02 }));
      tag.position.set(lidX - side * (r * 0.037), cy + r * 0.030 + fy * r, lidZ);
      tag.rotation.y = -side * PI / 2;
      tag.userData.ownMaterial = true;
      g.add(tag);
    });
    // 上下两臂：从竖板端头斜伸到卡箍上的铰接销
    [[45, 1], [310, -1]].forEach(([deg, sgn]) => {
      const pvY = py(deg, Rout * 1.030), pvZ = pz(deg, Rout * 1.030);
      const aY = cy + r * 0.030 + sgn * (lidH / 2 - r * 0.065), aZ = lidZ;
      const dy = pvY - aY, dz = pvZ - aZ, L = Math.hypot(dy, dz);
      const arm = new T.Mesh(new T.BoxGeometry(r * 0.078, r * 0.152, L), MAT.flange);
      arm.position.set(lidX - side * r * 0.004, (aY + pvY) / 2, (aZ + pvZ) / 2);
      arm.rotation.x = -Math.atan2(dy, dz);
      arm.castShadow = true;
      g.add(arm);
      // 铰接座（卡箍外缘方块耳板）+ 轴向销轴 + 螺母
      const lug = new T.Mesh(new T.BoxGeometry(cw * 0.86, r * 0.205, r * 0.135), MAT.flange);
      lug.rotation.x = radRot(deg);
      lug.position.set(xc, py(deg, Rout * 1.020), pz(deg, Rout * 1.020));
      lug.castShadow = true;
      g.add(lug);
      g.add(cylX(xc, pvY, pvZ, Math.max(0.014, r * 0.031), cw * 1.45));
      g.add(nutX(xc + side * cw * 0.76, pvY, pvZ, Math.max(0.017, r * 0.040), Math.max(0.016, r * 0.036)));
    });

    // 6. 右上 45°：压紧把手（斜臂沿切向伸出 + 六角螺母 + 销轴）
    const hd = 45;
    const hdY = py(hd, Rout * 1.020), hdZ = pz(hd, Rout * 1.020);
    const hdArmL = r * 0.268;
    const hdEY = hdY + hdArmL * 0.707, hdEZ = hdZ + hdArmL * 0.707;
    const hdArm = new T.Mesh(new T.BoxGeometry(r * 0.092, r * 0.140, hdArmL), MAT.flange);
    hdArm.position.set(X(0.248), (hdY + hdEY) / 2, (hdZ + hdEZ) / 2);
    hdArm.rotation.x = -PI / 4;
    hdArm.castShadow = true;
    g.add(hdArm);
    // 把手端头的销轴与六角螺母
    g.add(cylX(X(0.248), hdEY, hdEZ, Math.max(0.016, r * 0.036), r * 0.120));
    g.add(nutX(X(0.248) + side * r * 0.070, hdEY, hdEZ, Math.max(0.026, r * 0.058), r * 0.048));
    g.add(nutX(X(0.248) - side * r * 0.058, hdEY, hdEZ, Math.max(0.020, r * 0.044), r * 0.036));
    // 铰接座
    const hdLug = new T.Mesh(new T.BoxGeometry(cw * 0.80, r * 0.190, r * 0.130), MAT.flange);
    hdLug.rotation.x = radRot(hd);
    hdLug.position.set(xc, py(hd, Rout * 1.015), pz(hd, Rout * 1.015));
    hdLug.castShadow = true;
    g.add(hdLug);

    // 7. 左上 165°：竖直丝杠 + 横板支座 + 操作手柄 + 红色锁块 + 安全链
    const sD = 165, sRad = Rout + r * 0.035;
    const sY = py(sD, sRad), sZ = pz(sD, sRad);
    const sRodTop = cy + r * 1.290, sRodBot = cy - r * 0.130;
    const sRod = new T.Mesh(new T.CylinderGeometry(Math.max(0.012, r * 0.026), Math.max(0.012, r * 0.026), sRodTop - sRodBot, 12), MAT.steel);
    sRod.position.set(X(0.268), (sRodTop + sRodBot) / 2, sZ);
    sRod.castShadow = true;
    g.add(sRod);
    // 杆顶加粗的平头
    const sHead = new T.Mesh(new T.CylinderGeometry(Math.max(0.015, r * 0.033), Math.max(0.015, r * 0.033), r * 0.095, 12), MAT.silver);
    sHead.position.set(X(0.268), sRodTop + r * 0.018, sZ);
    sHead.castShadow = true;
    g.add(sHead);
    // 横板支座（沿切向的长板，卡在卡箍外缘，丝杠从中穿过）
    const sEar = new T.Mesh(new T.BoxGeometry(r * 0.140, r * 0.115, r * 0.360), MAT.flange);
    sEar.position.set(X(0.268), sY, sZ);
    sEar.castShadow = sEar.receiveShadow = true;
    g.add(sEar);
    // 上下两颗六角螺母（夹住支座）
    g.add(nutY(X(0.268), sY + r * 0.080, sZ, Math.max(0.022, r * 0.050), Math.max(0.020, r * 0.044)));
    g.add(nutY(X(0.268), sY - r * 0.080, sZ, Math.max(0.022, r * 0.050), Math.max(0.020, r * 0.044)));
    // 底部操作手柄（横向短杆 + 球头）
    const hbY = sRodBot + r * 0.150;
    const hb = tube(V3(X(0.268), hbY, sZ), V3(X(0.268), hbY, sZ - r * 0.300), Math.max(0.011, r * 0.022), MAT.steel, seg(10));
    if (hb) { hb.castShadow = true; g.add(hb); }
    const hbBall = new T.Mesh(new T.SphereGeometry(Math.max(0.016, r * 0.034), 12, 10), MAT.silver);
    hbBall.position.set(X(0.268), hbY, sZ - r * 0.315);
    hbBall.castShadow = true;
    g.add(hbBall);
    // 红色锁块（支座下方，带短销插入卡箍槽）
    const rBlk = new T.Mesh(new T.BoxGeometry(r * 0.120, r * 0.140, r * 0.115), MAT.red);
    rBlk.position.set(X(0.268), sY - r * 0.215, sZ + r * 0.012);
    rBlk.castShadow = true;
    g.add(rBlk);
    const rPin = new T.Mesh(new T.CylinderGeometry(Math.max(0.010, r * 0.022), Math.max(0.010, r * 0.022), r * 0.155, 10), MAT.steel);
    rPin.rotation.x = PI / 2;
    rPin.position.set(X(0.268), sY - r * 0.215, sZ - r * 0.105);
    g.add(rPin);
    // 安全链：从红块垂到盖面挂点（14 节小环交替）
    const chN = 14;
    const chY0 = sY - r * 0.250, chZ0 = sZ + r * 0.020;
    const chY1 = cy - r * 0.085, chZ1 = z + r * 0.450;
    for (let i = 0; i < chN; i++) {
      const t = i / (chN - 1);
      const yy = chY0 + (chY1 - chY0) * t - Math.sin(PI * t) * r * 0.165;
      const zz = chZ0 + (chZ1 - chZ0) * t;
      const lk = new T.Mesh(new T.TorusGeometry(Math.max(0.011, r * 0.022), Math.max(0.004, r * 0.0072), 5, 10), MAT.steel);
      lk.position.set(X(0.256), yy, zz);
      if (i % 2) lk.rotation.y = PI / 2; else lk.rotation.x = PI / 2;
      g.add(lk);
    }
    const hook = new T.Mesh(new T.TorusGeometry(Math.max(0.012, r * 0.024), Math.max(0.005, r * 0.009), 5, 12), MAT.steel);
    hook.rotation.x = PI / 2;
    hook.position.set(X(kFace + 0.003), chY1, chZ1);
    g.add(hook);

    // 8. 顶部 90°：圆头带孔吊耳
    const lugBaseY = cy + Rout * 0.965;
    const lugTopY = cy + Rout + r * 0.120;
    const lugStem = new T.Mesh(new T.BoxGeometry(r * 0.058, lugTopY - lugBaseY, r * 0.215), MAT.flange);
    lugStem.position.set(X(0.238), (lugBaseY + lugTopY) / 2 - r * 0.050, z);
    lugStem.castShadow = true;
    g.add(lugStem);
    const lugHead = new T.Mesh(new T.CylinderGeometry(r * 0.1075, r * 0.1075, r * 0.058, seg(22)), MAT.flange);
    lugHead.rotation.z = PI / 2;
    lugHead.position.set(X(0.238), lugTopY, z);
    lugHead.castShadow = true;
    g.add(lugHead);
    // 吊耳孔
    const lugHole = new T.Mesh(new T.CylinderGeometry(r * 0.040, r * 0.040, r * 0.070, 14), MAT.dark);
    lugHole.rotation.z = PI / 2;
    lugHole.position.set(X(0.238), lugTopY, z);
    g.add(lugHole);
    // 吊耳根部过渡块
    const hangBase = new T.Mesh(new T.BoxGeometry(r * 0.175, r * 0.100, r * 0.230), MAT.flange);
    hangBase.position.set(X(0.240), lugBaseY + r * 0.030, z);
    hangBase.castShadow = true;
    g.add(hangBase);

    // 9. 底部 270°：横向导向杆（跨两瓣，两端耳板 + 销轴）
    const gdY = cy - Rout * 1.008, gdX = X(0.268);
    const gdZ0 = z - r * 0.545, gdZ1 = z + r * 0.545;
    const gRod = tube(V3(gdX, gdY, gdZ0), V3(gdX, gdY, gdZ1), Math.max(0.009, r * 0.019), MAT.steel, seg(12));
    if (gRod) { gRod.castShadow = true; g.add(gRod); }
    [[gdZ0, 232], [gdZ1, 308]].forEach(([zz, deg]) => {
      const el = new T.Mesh(new T.BoxGeometry(r * 0.125, r * 0.165, r * 0.082), MAT.flange);
      el.rotation.x = radRot(deg);
      el.position.set(X(0.268), py(deg, Rout * 1.010), pz(deg, Rout * 1.010));
      el.castShadow = true;
      g.add(el);
      g.add(cylX(gdX, py(deg, Rout * 1.028), pz(deg, Rout * 1.028), Math.max(0.010, r * 0.022), r * 0.105));
      g.add(nutX(gdX + side * r * 0.058, py(deg, Rout * 1.028), pz(deg, Rout * 1.028),
        Math.max(0.013, r * 0.028), r * 0.024));
    });
    // 导向杆左端向上的小弯钩
    const gHook = tube(V3(gdX, gdY, gdZ0), V3(gdX, gdY + r * 0.100, gdZ0 + r * 0.018),
      Math.max(0.008, r * 0.017), MAT.steel, seg(8));
    if (gHook) g.add(gHook);

    // 10. 盖面附件：右下圆凸台（一圈螺栓孔）+ 三处铭牌 + 工艺孔
    const bD = 315, bR = Rcov * 0.430;
    const bY = py(bD, bR), bZ = pz(bD, bR);
    const boss = new T.Mesh(new T.CylinderGeometry(r * 0.158, r * 0.170, r * 0.062, seg(32)), MAT.vessel);
    boss.rotation.z = PI / 2;
    boss.position.set(X(kFace + r * 0.027), bY, bZ);
    boss.castShadow = boss.receiveShadow = true;
    g.add(boss);
    const bossRing = new T.Mesh(new T.TorusGeometry(r * 0.158, Math.max(0.006, r * 0.010), 5, seg(30)), MAT.dark);
    bossRing.rotation.y = PI / 2;
    bossRing.position.set(X(kFace + r * 0.054), bY, bZ);
    g.add(bossRing);
    for (let i = 0; i < 8; i++) {
      const ad = i * 45 * DEG;
      const h = new T.Mesh(new T.CylinderGeometry(Math.max(0.008, r * 0.016), Math.max(0.008, r * 0.016), r * 0.014, 8), MAT.dark);
      h.rotation.z = PI / 2;
      h.position.set(X(kFace + r * 0.058), bY + Math.cos(ad) * r * 0.112, bZ + Math.sin(ad) * r * 0.112);
      g.add(h);
    }

    // 红警示牌
    const redMat = new T.MeshStandardMaterial({ map: mkCapRedPlate('操作时', '严禁正对端面板'), roughness: 0.55, metalness: 0.10 });
    redMat.toneMapped = true;
    const redPlate = new T.Mesh(new T.PlaneGeometry(r * 0.280, r * 0.176), redMat);
    redPlate.position.set(X(kFace + 0.003), py(126, Rcov * 0.500), pz(126, Rcov * 0.500));
    redPlate.rotation.y = side * PI / 2;
    redPlate.userData.ownMaterial = true;
    g.add(redPlate);

    // 红牌上方型号铭牌
    const tpMat = new T.MeshStandardMaterial({ map: mkCapPlateTex('快速开关盲板', '卡箍型  KG'), roughness: 0.58, metalness: 0.10 });
    tpMat.toneMapped = true;
    const topPlate = new T.Mesh(new T.PlaneGeometry(r * 0.300, r * 0.098), tpMat);
    topPlate.position.set(X(kFace + 0.003), py(128, Rcov * 0.735), pz(128, Rcov * 0.735));
    topPlate.rotation.y = side * PI / 2;
    topPlate.userData.ownMaterial = true;
    g.add(topPlate);

    // 左侧操作说明铭牌
    const ipMat = new T.MeshStandardMaterial({ map: mkCapPlateTex('操作说明', 'OPERATION'), roughness: 0.62, metalness: 0.06 });
    ipMat.toneMapped = true;
    const insPlate = new T.Mesh(new T.PlaneGeometry(r * 0.235, r * 0.340), ipMat);
    insPlate.position.set(X(kFace + 0.003), py(194, Rcov * 0.465), pz(194, Rcov * 0.465));
    insPlate.rotation.y = side * PI / 2;
    insPlate.userData.ownMaterial = true;
    g.add(insPlate);

    // 盖面工艺孔
    [[0, 0.600], [268, 0.630], [252, 0.320]].forEach(([deg, rr]) => {
      const hh = new T.Mesh(new T.CylinderGeometry(Math.max(0.010, r * 0.020), Math.max(0.010, r * 0.020), r * 0.013, 10), MAT.dark);
      hh.rotation.z = PI / 2;
      hh.position.set(X(kFace + 0.003), py(deg, Rcov * rr), pz(deg, Rcov * rr));
      g.add(hh);
    });
    // 盖面顶部两个螺栓头
    [[104, 0.790], [118, 0.790]].forEach(([deg, rr]) => {
      g.add(nutX(X(kFace + r * 0.010), py(deg, Rcov * rr), pz(deg, Rcov * rr),
        Math.max(0.013, r * 0.027), r * 0.019));
    });
  }
  // ── 锁环式（锁环型 YH，按产品图重建）
  //    盲板座（环形座，内孔即锁环外径）→ 三段锁环 → 盘形盲板盖
  //      预制半径：盖 0.945r / 锁环 0.958–1.012r / 座孔 1.012r / 座外径 1.062r
  //      → 正视呈「盘形盖—锁环带—窄座面」三层，整体收在筒体口径内
  //    顶部：不锈钢联锁箱（底板法兰 + 前面板四角螺钉 + 红铭牌）+ 红色锁臂（下端圆头销压在盖缘）
  //    右侧：转臂大板（内缘切角 + 两块螺盖板 + 上下夹臂）+ 立式铰链轴（上下耳座）+ 底部连杆
  //    盖面：盘形（外缘凸边 + 内侧平盘）、竖 U 拉手、红铭牌；左下：调整螺栓（大方头 + 小内六角）
  function capLockRing(g, d, G, side) {
    const r = G.r, cy = G.cy, z = d.z;
    const xEnd = side > 0 ? G.xR : G.xL;
    const { DEG, X, py, pz, radRot, cylX, nutX } = capKit(r, cy, z, xEnd, side);
    const FACE = side > 0 ? PI / 2 : -PI / 2;          // 环面/端面朝向（法向朝端头外侧）
    // 盖面用无纹理机加工不锈钢（带纹理的材质在端面会被拉成竖条纹）
    const capMat = capKit._capm || (capKit._capm = new T.MeshStandardMaterial(
      { color: 0x4A4F53, roughness: 0.90, metalness: 0.05 }));
    const Rseat = r * 1.048;                          // 盲板座外半径（略大于筒体）
    const Rcov = r * 0.945;                           // 盲板盖半径（收在筒体口径内）
    const Rlr = r * 1.004, Rli = r * 0.958;           // 锁环内外半径
    const lw = Math.max(0.044, r * 0.145);            // 锁环轴向宽度
    const th = Math.max(0.022, r * 0.070);            // 盖板厚
    const kFace = 0.142 + th / r;                     // 盖面（平盘）轴向位置
    const kRim = kFace + 0.022;                       // 盖面外缘凸边的顶面
    const uS = side > 0 ? -1 : 1;                     // Shape 的 u 轴 ↔ 世界 Z（正 = 屏幕左）
    const SZ = dz => uS * dz * r;

    // 1. 盲板座：环形座（内孔 = 锁环外径），正面一圈窄座面 + 焊接环
    const seatW = r * 0.130;
    const seatOut = new T.Mesh(new T.CylinderGeometry(Rseat, Rseat * 1.003, seatW, seg(80), 1, true), MAT.flange);
    seatOut.rotation.z = PI / 2;
    seatOut.position.set(X(0.065), cy, z);
    seatOut.castShadow = seatOut.receiveShadow = true;
    g.add(seatOut);
    [0.002, 0.128].forEach(kk => {
      const fc = new T.Mesh(new T.RingGeometry(Rlr, Rseat, seg(80)), MAT.flange);
      fc.rotation.y = FACE;
      fc.position.set(X(kk), cy, z);
      fc.castShadow = fc.receiveShadow = true;
      g.add(fc);
    });
    const weld = new T.Mesh(new T.TorusGeometry(Rseat * 0.995, Math.max(0.008, r * 0.017), 6, seg(48)), MAT.weld);
    weld.rotation.y = PI / 2;
    weld.position.set(X(0.006), cy, z);
    g.add(weld);

    // 2. 三段锁环：斜切口，外缘与座孔齐平，正视只露出盖缘外一圈环带
    const xl = X(0.072);
    [[100, 220], [220, 340], [340, 460]].forEach(arc => {
      const a0 = arc[0], a1 = arc[1];
      const tStart = (180 - a1) * DEG, tLen = (a1 - a0 - 6) * DEG;   // 圆柱壳 theta 自 +Z 起算
      const fStart = a0 * DEG, fLen = (a1 - a0 - 6) * DEG;           // 环面 theta 即方位角
      const outer = new T.Mesh(new T.CylinderGeometry(Rlr, Rlr, lw, seg(64), 1, true, tStart, tLen), MAT.steel);
      outer.rotation.z = PI / 2;
      outer.position.set(xl, cy, z);
      outer.castShadow = outer.receiveShadow = true;
      g.add(outer);
      const fc = new T.Mesh(new T.RingGeometry(Rli, Rlr, seg(44), 1, fStart, fLen), MAT.steel);
      fc.rotation.y = FACE;
      fc.position.set(xl + side * (lw / 2 - 0.001), cy, z);
      fc.castShadow = true;
      g.add(fc);
    });
    // 锁环外侧小凸耳 + 螺钉（照片里环带上可见两处固定耳）
    [[176, 0.995], [352, 0.995]].forEach(it => {
      const lug = new T.Mesh(new T.BoxGeometry(r * 0.062, r * 0.100, r * 0.105), MAT.flange);
      lug.rotation.x = radRot(it[0]);
      lug.position.set(X(0.072), py(it[0], r * it[1]), pz(it[0], r * it[1]));
      lug.castShadow = true;
      g.add(lug);
      g.add(nutX(X(0.072) + side * r * 0.055, py(it[0], r * it[1]), pz(it[0], r * it[1]),
        Math.max(0.011, r * 0.023), Math.max(0.010, r * 0.018)));
    });

    // 3. 盘形盲板盖：外缘凸台（嵌锁环内孔）+ 盖板 + 外缘凸边（内侧为平盘）
    const collar = new T.Mesh(new T.CylinderGeometry(Rcov, Rcov, r * 0.155, seg(72)), MAT.flange);
    collar.rotation.z = PI / 2;
    collar.position.set(X(0.082), cy, z);
    collar.castShadow = collar.receiveShadow = true;
    g.add(collar);
    const body = new T.Mesh(new T.CylinderGeometry(Rcov, Rcov * 0.998, th, seg(72)), capMat);
    body.rotation.z = PI / 2;
    body.position.set(X(0.142 + th / r / 2), cy, z);
    body.castShadow = true;
    g.add(body);
    // 外缘凸边：参考图里盖面是一整块平盘，只在最外缘有一圈很窄的倒角高光（不是宽台阶）
    // 量测：槽圆半径=1.000R，盖面从槽边(0.975R)往内全是平面，没有第二圈暗环
    const rf0 = Rcov * 0.930, rf1 = Rcov * 0.990, rh = r * 0.018;
    const rimOut = new T.Mesh(new T.CylinderGeometry(rf1, rf1, rh, seg(72), 1, true), capMat);
    rimOut.rotation.z = PI / 2;
    rimOut.position.set(X(kFace + 0.012), cy, z);
    rimOut.castShadow = rimOut.receiveShadow = true;
    g.add(rimOut);
    const rimTop = new T.Mesh(new T.RingGeometry(rf0, rf1, seg(72)), capMat);
    rimTop.rotation.y = FACE;
    rimTop.position.set(X(kRim), cy, z);
    rimTop.castShadow = true;
    g.add(rimTop);
    // 台阶斜台（内盘边缘一圈向内下方收的锥面，受光角度不同才看得见落差）
    const step = new T.Mesh(new T.CylinderGeometry(rf0, rf0 * 0.995, rh * 0.96, seg(72), 1, true), capMat);
    step.rotation.z = PI / 2;
    step.position.set(X(kFace + 0.0105), cy, z);
    g.add(step);
    const rimEdge = new T.Mesh(new T.TorusGeometry(rf1, Math.max(0.005, r * 0.008), 5, seg(72)), MAT.steel);
    rimEdge.rotation.y = PI / 2;
    rimEdge.position.set(X(kRim - 0.003), cy, z);
    g.add(rimEdge);
    // 台阶内壁（法向朝轴的暗壳，正视时形成一圈真实的暗带）
    const stepWall = new T.Mesh(new T.CylinderGeometry(rf0, rf0, rh, seg(72), 1, true), capMat);
    stepWall.rotation.z = PI / 2;
    stepWall.position.set(X(kFace + 0.011), cy, z);
    g.add(stepWall);
    // 台阶根部暗线（照片里盖面一圈很清楚的阴影圆）
    const stepLine = new T.Mesh(new T.TorusGeometry(rf0, Math.max(0.004, r * 0.007), 5, seg(72)), MAT.steel);
    stepLine.rotation.y = PI / 2;
    stepLine.position.set(X(kFace + 0.0105), cy, z);
    g.add(stepLine);
    // 盖缘与锁环之间、锁环与座孔之间的暗缝
    const gap1 = new T.Mesh(new T.TorusGeometry(Rcov * 1.004, Math.max(0.008, r * 0.014), 6, seg(72)), MAT.dark);
    gap1.rotation.y = PI / 2;
    gap1.position.set(X(kFace + 0.004), cy, z);
    g.add(gap1);

    // 4. 顶部联锁箱：不锈钢箱 + 底板法兰 + 前面板（四角螺钉）+ 红铭牌
    // 量测(r 单位, r=dn/2): 箱长 1.547 / 箱高 0.553 / 箱底 1.175 / 箱顶 1.728 / 横向偏 0.027
    const boxY0 = cy + r * 1.175, boxY1 = cy + r * 1.728;
    const boxCy = (boxY0 + boxY1) / 2, boxH = boxY1 - boxY0;
    const boxL = r * 1.547, boxZ = z + r * 0.027;
    const kBF = 0.640, kBB = -0.030;
    const bxc = (X(kBF) + X(kBB)) / 2;
    const bx = new T.Mesh(new T.BoxGeometry(Math.abs(X(kBF) - X(kBB)), boxH, boxL), MAT.flange);
    bx.position.set(bxc, boxCy, boxZ);
    bx.castShadow = bx.receiveShadow = true;
    g.add(bx);
    const bfoot = new T.Mesh(new T.BoxGeometry(r * 0.366, r * 0.042, boxL * 1.022), MAT.silver);
    bfoot.position.set(bxc, boxY0 - r * 0.021, boxZ);
    bfoot.castShadow = true;
    g.add(bfoot);
    // 箱体安装垫墩（坐在筒体顶部）
    // 鞍形托座：坐在筒体顶部弧面上，把箱体接到筒体（照片里箱体右端有一块立板焊在筒体上）
    const plinth = new T.Mesh(new T.BoxGeometry(r * 0.330, r * 0.340, boxL * 0.560), MAT.flange);
    plinth.position.set(X(-0.030), cy + r * 1.005, boxZ);
    plinth.castShadow = plinth.receiveShadow = true;
    g.add(plinth);
    // 箱体后立板（把箱体背面与筒体顶部连起来）
    const backPlate = new T.Mesh(new T.BoxGeometry(r * 0.032, r * 0.300, boxL * 0.640), MAT.flange);
    backPlate.position.set(X(0.010), cy + r * 1.030, boxZ);
    backPlate.castShadow = true;
    g.add(backPlate);

    const fpX = X(kBF) + side * r * 0.007;
    const fp = new T.Mesh(new T.BoxGeometry(r * 0.016, boxH * 0.850, boxL * 0.958), MAT.silver);
    fp.position.set(fpX, boxCy, boxZ);
    fp.castShadow = true;
    g.add(fp);
    const waist = new T.Mesh(new T.BoxGeometry(r * 0.020, r * 0.012, boxL * 0.962), MAT.dark);
    waist.position.set(fpX + side * r * 0.002, boxCy - boxH * 0.055, boxZ);
    g.add(waist);
    [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(cf => {
      g.add(nutX(fpX + side * r * 0.011, boxCy + cf[0] * boxH * 0.352, boxZ + cf[1] * boxL * 0.432,
        Math.max(0.010, r * 0.019), Math.max(0.008, r * 0.014)));
    });
    const rpTex = mkCapRedPlate('锁环式快开盲板', 'DN300  PN4.0MPa');
    const rpMat = new T.MeshStandardMaterial({ map: rpTex, roughness: 0.60, metalness: 0.06 });
    rpMat.toneMapped = true;
    const rp1 = new T.Mesh(new T.PlaneGeometry(r * 0.295, r * 0.233), rpMat);
    rp1.position.set(fpX + side * r * 0.017, boxCy + boxH * 0.03, boxZ);
    rp1.rotation.y = side * PI / 2;
    rp1.userData.ownMaterial = true;
    g.add(rp1);

    // 5. 红色锁臂：从箱体前面板垂下，下端圆头销压在盖缘上方
    // 量测: 宽 0.283 / 红臂上端 1.132 / 红臂下端 0.616 / 销心 0.702（盖槽顶 0.948，即压进盖顶 0.246）
    const armZ = boxZ;
    const armY0 = boxY0 - r * 0.043, armY1 = cy + r * 0.702;
    const armW = r * 0.283, armT = Math.max(0.018, r * 0.028);
    const armX = X(kBF + 0.024);
    const lockArm = new T.Mesh(new T.BoxGeometry(armT, armY0 - armY1, armW), MAT.red);
    lockArm.position.set(armX, (armY0 + armY1) / 2, armZ);
    lockArm.castShadow = true;
    g.add(lockArm);
    const neck = new T.Mesh(new T.BoxGeometry(armT * 2.6, r * 0.075, armW * 0.60), MAT.dark);
    neck.position.set(armX - side * armT * 0.72, armY0 + r * 0.030, armZ);
    neck.castShadow = true;
    g.add(neck);
    const armHead = new T.Mesh(new T.CylinderGeometry(r * 0.090, r * 0.090, armT * 1.05, 18), MAT.red);
    armHead.rotation.z = PI / 2;
    armHead.position.set(armX, armY1, armZ);
    armHead.castShadow = true;
    g.add(armHead);
    const armBolt = new T.Mesh(new T.CylinderGeometry(r * 0.092, r * 0.092, armT * 0.55, 20), MAT.steel);
    armBolt.rotation.z = PI / 2;
    armBolt.position.set(armX + side * armT * 0.66, armY1, armZ);
    armBolt.castShadow = true;
    g.add(armBolt);
    const armPin = new T.Mesh(new T.CylinderGeometry(r * 0.042, r * 0.042, armT * 0.34, 10), MAT.steel);
    armPin.rotation.z = PI / 2;
    armPin.position.set(armX + side * armT * 0.90, armY1, armZ);
    g.add(armPin);

    // 6. 右侧转臂大板：内缘切角厚板（Shape 挤出，法向沿轴向）
    const plT = Math.max(0.046, r * 0.072);
    const kAFP = kFace + 0.082, kAFB = kAFP - plT / r;
    const plXc = X((kAFP + kAFB) / 2);
    // 量测(r 单位): 左缘在圆心【右侧】0.157 / 右缘 1.557 / 上缘 +0.684 / 下缘 -0.569
    const dIn = -0.157, dOut = -1.557, pYT = 0.684, pYB = 0.569;
    const chZT = 0.030, chYT = 0.030;                 // 左上角小圆角
    const chZB = 0.030, chYB = 0.030;                 // 左下角小圆角
    const pts = [
      [dIn, -pYB + chYB], [dIn, pYT - chYT], [dIn - chZT, pYT],
      [dOut, pYT], [dOut, -pYB], [dIn - chZB, -pYB]
    ];
    const shp = new T.Shape();
    pts.forEach((p, i) => (i ? shp.lineTo(SZ(p[0]), p[1] * r) : shp.moveTo(SZ(p[0]), p[1] * r)));
    shp.closePath();
    const plate = new T.Mesh(new T.ExtrudeGeometry(shp, { depth: plT, bevelEnabled: false }), capMat);
    plate.rotation.y = side > 0 ? PI / 2 : -PI / 2;
    plate.position.set(X(kAFB), cy, z);
    plate.castShadow = plate.receiveShadow = true;
    g.add(plate);
    // 两块带螺钉的盖板：量测 中心 (y=+0.389, +0.021) / 距圆心 0.440 / 尺寸 0.455 × 0.285
    [[0.389, 0.285], [0.021, 0.285]].forEach(pn => {
      const cpk = new T.Mesh(new T.BoxGeometry(r * 0.008, r * (pn[1] + 0.018), r * 0.470), MAT.dark);
      cpk.position.set(X(kAFP) + side * r * 0.003, cy + r * pn[0], z - r * 0.440);
      g.add(cpk);
      const cp = new T.Mesh(new T.BoxGeometry(r * 0.014, r * pn[1], r * 0.455), MAT.silver);
      cp.position.set(X(kAFP) + side * r * 0.009, cy + r * pn[0], z - r * 0.440);
      cp.castShadow = true;
      g.add(cp);
      [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(cf => {
        g.add(nutX(X(kAFP) + side * r * 0.015, cy + r * pn[0] + cf[0] * r * pn[1] * 0.345,
          z - r * 0.440 + cf[1] * r * 0.178,
          Math.max(0.008, r * 0.018), Math.max(0.007, r * 0.013)));
      });
    });
    // 量测: 轴心 1.500 / 总长 1.597 (y -0.70..+0.90) / 轴半径 0.062
    const pinZ = z - r * 1.500;
    [0.610, -0.500].forEach(dy => {
      // 抱轴带：从板身沿 Z 方向包住立式轴（宽度与板同厚）
      const ca = new T.Mesh(new T.BoxGeometry(plT * 1.02, r * 0.135, r * 0.320), MAT.silver);
      ca.position.set(plXc, cy + r * dy, z - r * 1.395);
      ca.castShadow = true;
      g.add(ca);
      const lobe = new T.Mesh(new T.CylinderGeometry(r * 0.104, r * 0.104, plT * 1.02, 20), MAT.silver);
      lobe.rotation.z = PI / 2;
      lobe.position.set(plXc, cy + r * dy, pinZ);
      lobe.castShadow = true;
      g.add(lobe);
    });
    // 立式铰链轴 + 轴帽 + 轴头
    const pin = new T.Mesh(new T.CylinderGeometry(Math.max(0.022, r * 0.062), Math.max(0.022, r * 0.062), r * 1.597, 20), MAT.silver);
    pin.position.set(plXc, cy + r * 0.100, pinZ);
    pin.castShadow = true;
    g.add(pin);
    const capTop = new T.Mesh(new T.CylinderGeometry(Math.max(0.026, r * 0.076), Math.max(0.026, r * 0.076), r * 0.056, 18), MAT.silver);
    capTop.position.set(plXc, cy + r * 0.870, pinZ);
    capTop.castShadow = true;
    g.add(capTop);
    const capScr = new T.Mesh(new T.CylinderGeometry(Math.max(0.008, r * 0.020), Math.max(0.008, r * 0.020), r * 0.020, 6), MAT.dark);
    capScr.position.set(plXc, cy + r * 0.870, pinZ);
    g.add(capScr);
    const capBot = new T.Mesh(new T.CylinderGeometry(Math.max(0.026, r * 0.076), Math.max(0.026, r * 0.076), r * 0.052, 18), MAT.silver);
    capBot.position.set(plXc, cy - r * 0.670, pinZ);
    capBot.castShadow = true;
    g.add(capBot);
    // 轴耳座（焊在座外圆上的上下两块耳板 + 轴套）
    [0.660, -0.560].forEach(dy => {
      // 水平耳板：从筒体/座外壁一直伸到轴心，端部一个竖直轴套
      const ear = new T.Mesh(new T.BoxGeometry(r * 0.175, r * 0.092, r * 0.580), MAT.flange);
      ear.position.set(X(0.020), cy + r * dy, z - r * 1.230);
      ear.castShadow = ear.receiveShadow = true;
      g.add(ear);
      const eb = new T.Mesh(new T.CylinderGeometry(Math.max(0.028, r * 0.092), Math.max(0.028, r * 0.092), r * 0.160, 20), MAT.flange);
      eb.position.set(X(0.062), cy + r * dy, pinZ);
      eb.castShadow = true;
      g.add(eb);
    });
    // 底部连杆（照片：轴头下方小支架 + 横向螺杆 + 螺母）
    const lbY = cy - r * 0.610, lbZ = z - r * 1.420;
    const lb = new T.Mesh(new T.BoxGeometry(r * 0.120, r * 0.190, r * 0.330), MAT.flange);
    lb.position.set(X(0.112), lbY, lbZ);
    lb.castShadow = true;
    g.add(lb);
    // 与铰链轴下端的横杆
    const lkRod = new T.Mesh(new T.CylinderGeometry(Math.max(0.012, r * 0.026), Math.max(0.012, r * 0.026), r * 0.220, 12), MAT.steel);
    lkRod.rotation.x = PI / 2;
    lkRod.position.set(X(0.112), lbY, z - r * 1.500);
    lkRod.castShadow = true;
    g.add(lkRod);
    g.add(cylX(X(0.112), lbY - r * 0.055, lbZ, Math.max(0.012, r * 0.026), r * 0.150));
    g.add(nutX(X(0.112) + side * r * 0.082, lbY - r * 0.055, lbZ, Math.max(0.015, r * 0.034), Math.max(0.014, r * 0.030)));

    // 7. 盖面附件：竖 U 形拉手、红铭牌、左下调整螺栓、7-8 点小支架
    // 拉手量测: 距圆心 0.592(左) / 圆心偏 -0.041 / 半长 0.239 / 杆径约 0.084
    const hZ = z + r * 0.592, hYc = cy - r * 0.041, hHalf = r * 0.239;
    [hYc - hHalf, hYc + hHalf].forEach(yy => {
      const post = tube(V3(X(kFace + 0.006), yy, hZ), V3(X(kFace + 0.132), yy, hZ),
        Math.max(0.013, r * 0.042), MAT.silver, seg(12));
      if (post) { post.castShadow = true; g.add(post); }
      g.add(cylX(X(kFace + 0.004), yy, hZ, Math.max(0.016, r * 0.050), r * 0.022, MAT.silver));
    });
    const hBar = tube(V3(X(kFace + 0.132), hYc - hHalf, hZ), V3(X(kFace + 0.132), hYc + hHalf, hZ),
      Math.max(0.013, r * 0.042), MAT.silver, seg(12));
    if (hBar) { hBar.castShadow = true; g.add(hBar); }
    // 盖面铭牌量测: 0.295 × 0.221，中心 (左 0.309, 上 0.450)
    const rp2 = new T.Mesh(new T.PlaneGeometry(r * 0.295, r * 0.221), rpMat);
    rp2.position.set(X(kFace + 0.008), cy + r * 0.450, z + r * 0.309);
    rp2.rotation.y = side * PI / 2;
    rp2.userData.ownMaterial = true;
    g.add(rp2);
    // 左下调节螺栓（参考图约 206°、1.10r 处的大圆头螺塞）
    const aDeg = 208, aR = r * 1.10;
    const aLug = new T.Mesh(new T.BoxGeometry(r * 0.235, r * 0.290, r * 0.165), MAT.flange);
    aLug.rotation.x = radRot(aDeg);
    aLug.position.set(X(0.098), py(aDeg, aR), pz(aDeg, aR));
    aLug.castShadow = true;
    g.add(aLug);
    const aWasher = new T.Mesh(new T.CylinderGeometry(r * 0.150, r * 0.150, r * 0.018, 16), MAT.steel);
    aWasher.rotation.z = PI / 2;
    aWasher.position.set(X(0.130), py(aDeg, aR), pz(aDeg, aR));
    aWasher.castShadow = true;
    g.add(aWasher);
    const aBolt = new T.Mesh(new T.CylinderGeometry(r * 0.130, r * 0.130, r * 0.105, 12), MAT.silver);
    aBolt.rotation.z = PI / 2;
    aBolt.position.set(X(0.190), py(aDeg, aR), pz(aDeg, aR));
    aBolt.castShadow = aBolt.receiveShadow = true;
    g.add(aBolt);
    const aBoltCh = new T.Mesh(new T.CylinderGeometry(r * 0.104, r * 0.114, r * 0.012, 12), MAT.flange);
    aBoltCh.rotation.z = PI / 2;
    aBoltCh.position.set(X(0.244), py(aDeg, aR), pz(aDeg, aR));
    g.add(aBoltCh);
    const sDeg = 222, sR = r * 1.060;
    g.add(nutX(X(0.146), py(sDeg, sR), pz(sDeg, sR), Math.max(0.013, r * 0.028), Math.max(0.010, r * 0.020)));
  }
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
  // 设备整机可抬高（d.y）：罐体几何按地面烘焙、group 再上移 d.y。
  // nozzle() 收到的是设备局部坐标，登记 DEV_NOZ 时要补回这个基准，否则管端对接判定会错位。
  let NOZ_BASE_Y = 0;
  function nozzle(g, p, dir, rNoz, len, opt) {
    opt = opt || {};
    const d = dir.clone().normalize();
    const a = p.clone().addScaledVector(d, len);
    const mt = opt.mat || MAT.silver;
    // 设备接管口的管径：手动接管锁定用户设定；自动接管按管端同径；普通接管允许就近匹配
    const hit = opt.blind ? null : pipeEndNear(a, 0.38);
    const rN = opt.lockR ? Math.max(0.02, rNoz) : (hit ? Math.max(0.035, hit.pipe.dn / 2) : rNoz);
    if (!opt.blind) {
      // 设备带朝向时，接管口的世界位置/朝向要跟着转（几何由外层组旋转，这里同步登记）
      let pw = V3(a.x, a.y + NOZ_BASE_Y, a.z), dw = d.clone();
      if (NOZ_DEV && +NOZ_DEV.rot) { pw = devWorldP(NOZ_DEV, pw); dw = devWorldD(NOZ_DEV, dw); }
      DEV_NOZ.push({ p: pw, d: dw, r: rN, matched: !!hit,
        pipe: hit ? hit.pipe : null, source: opt.source || 'fixed', id: opt.id || null });
    }
    // 补强圈（贴在设备壁面）；顶部/底部接管按参考图不做大圆盘，只留根部焊缝
    if (opt.pad !== false) {
      const pad = new T.Mesh(new T.CylinderGeometry(rN * 1.48, rN * 1.48, Math.max(0.012, len * 0.13), seg(20)), mt);
      pad.quaternion.setFromUnitVectors(V3(0, 1, 0), d);
      pad.position.copy(p).addScaledVector(d, 0.002);
      pad.castShadow = pad.receiveShadow = true;
      g.add(pad);
    }
    // 接管短节
    const st = tube(p, a, rN, mt, seg(20));
    if (st) g.add(st);
    // 接管根部焊缝
    const w = new T.Mesh(new T.TorusGeometry(rN, 0.005, 6, seg(22)), MAT.weld);
    w.quaternion.setFromUnitVectors(V3(0, 0, 1), d);
    w.position.copy(p).addScaledVector(d, 0.022);
    g.add(w);
    // 设备侧法兰按设备本体做灰白金属色；管道侧法兰由管道单独做管道面漆色
    const flangeMat = opt.flangeMat || MAT.flange;
    const fl = flangeAssembly(rN, flangeMat, { single: true, blind: !!opt.blind });
    fl.position.copy(a);
    fl.quaternion.setFromUnitVectors(V3(0, 1, 0), d);
    g.add(fl);
    return a;
  }

  /* ---------------- 设备 ---------------- */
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
  /* ---------------- 程序化梯子 ---------------- */
  // 三种现场常见形式：平台踏步梯（两张参考图都是这一类）、圆踏棍斜梯、双跑折返梯。
  // 局部坐标：X=梯宽，Z=上梯方向，Y=高度；d.x/d.z 是梯脚中心，d.rot 控制偏航。
  const LADDER_FORMS = [
    { v: 'vertical', t: '直爬梯（竖梯，图1 / 图2）' },
    { v: 'platform', t: '平台踏步梯' },
    { v: 'rung', t: '斜爬梯（圆踏棍）' },
    { v: 'switchback', t: '折返梯（双跑平台）' }
  ];
  const LADDER_TONES = [
    { v: 'yellow', t: '黄漆框架 + 镀锌腿 + 格栅平台（图2）' },
    { v: 'wood', t: '炭黑框架 + 原木踏板（图1）' },
    { v: 'steel', t: '全镀锌钢梯' }
  ];
  /* ---- 梯子配色：按参考图分部件（框架 / 踏面 / 扶手 / 支撑腿 / 平台面 / 防滑条） ---- */
  const LMAT = {};
  function ladderCanvas(S) {
    const c = document.createElement('canvas'); c.width = c.height = S;
    return { c: c, g: c.getContext('2d') };
  }
  function ladderTex(c, repeatX, repeatY) {
    const t = new T.CanvasTexture(c);
    t.wrapS = t.wrapT = T.MirroredRepeatWrapping;
    t.repeat.set(repeatX || 1, repeatY || 1);
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1);
    if (T.sRGBEncoding) t.encoding = T.sRGBEncoding;
    t.needsUpdate = true;
    return t;
  }
  // 木踏板：长向木纹 + 结疤 + 板缝，图1 的原木色
  function ladderWoodMat() {
    if (LMAT.wood) return LMAT.wood;
    const S = 512, o = ladderCanvas(S), g = o.g, rnd = texRand(91);
    g.fillStyle = '#A87A4C'; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 120; i++) {
      const y0 = rnd() * S, amp = 1.5 + rnd() * 6, ph = rnd() * 6.283, k = 1 + rnd() * 0.35;
      g.strokeStyle = rnd() < 0.62
        ? 'rgba(96,56,26,' + (0.16 + rnd() * 0.34).toFixed(3) + ')'
        : 'rgba(236,208,170,' + (0.10 + rnd() * 0.22).toFixed(3) + ')';
      g.lineWidth = 1.4 + rnd() * 5;
      g.beginPath();
      for (let x = 0; x <= S; x += 10) {
        const y = y0 + Math.sin(x / S * 6.283 * k + ph) * amp;
        if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
    }
    for (let i = 0; i < 7; i++) {
      const x = rnd() * S, y = rnd() * S, rr = 2.5 + rnd() * 6;
      const gr = g.createRadialGradient(x, y, 0, x, y, rr * 2.4);
      gr.addColorStop(0, 'rgba(84,48,22,0.52)');
      gr.addColorStop(1, 'rgba(84,48,22,0)');
      g.fillStyle = gr; g.fillRect(x - rr * 2.4, y - rr * 2.4, rr * 4.8, rr * 4.8);
    }
    // 板缝：把踏板/平台面分成几块木板的拼接缝
    g.strokeStyle = 'rgba(52,32,16,0.62)'; g.lineWidth = 2.5;
    [0.25, 0.5, 0.75].forEach(v => { g.beginPath(); g.moveTo(0, S * v); g.lineTo(S, S * v); g.stroke(); });
    LMAT.wood = new T.MeshStandardMaterial({ map: ladderTex(o.c, 1, 1), roughness: 0.78, metalness: 0.02, envMapIntensity: 0.32 });
    LMAT.wood.name = 'ladderWood';
    return LMAT.wood;
  }
  // 花纹钢板（菱形防滑纹）
  function ladderCheckerMat(hex, rough, metal, seed) {
    const key = 'chk' + hex;
    if (LMAT[key]) return LMAT[key];
    const S = 256, o = ladderCanvas(S), g = o.g;
    g.fillStyle = hexCss(hex); g.fillRect(0, 0, S, S);
    const step = 21;
    for (let row = 0; row * step < S + step; row++) {
      for (let col = 0; col * step < S + step; col++) {
        const x = col * step + (row % 2 ? step / 2 : 0), y = row * step;
        g.save(); g.translate(x, y); g.rotate((row + col) % 2 ? 0.785 : -0.785);
        g.fillStyle = 'rgba(255,255,255,0.20)'; g.fillRect(-6.5, -2, 13, 4);
        g.fillStyle = 'rgba(0,0,0,0.24)'; g.fillRect(-6.5, 2.1, 13, 1.7);
        g.restore();
      }
    }
    const rnd = texRand((seed || 5) + 31);
    for (let i = 0; i < 1500; i++) {
      g.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)';
      g.fillRect(rnd() * S, rnd() * S, 1.4, 1.4);
    }
    LMAT[key] = new T.MeshStandardMaterial({ map: ladderTex(o.c, 3, 1.2), roughness: rough, metalness: metal, envMapIntensity: 0.42 });
    LMAT[key].name = 'ladderPlate';
    return LMAT[key];
  }
  // 平台格栅：暗缝网格
  function ladderGrateMat(hex) {
    const key = 'grate' + hex;
    if (LMAT[key]) return LMAT[key];
    const S = 256, o = ladderCanvas(S), g = o.g;
    g.fillStyle = hexCss(hex); g.fillRect(0, 0, S, S);
    for (let i = 0; i <= S; i += 16) {
      g.strokeStyle = 'rgba(16,20,24,0.68)'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(i, 0); g.lineTo(i, S); g.stroke();
      g.beginPath(); g.moveTo(0, i); g.lineTo(S, i); g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.10)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(i + 3, 0); g.lineTo(i + 3, S); g.stroke();
    }
    LMAT[key] = new T.MeshStandardMaterial({ map: ladderTex(o.c, 1, 1), roughness: 0.5, metalness: 0.55, envMapIntensity: 0.6 });
    LMAT[key].name = 'ladderGrate';
    return LMAT[key];
  }
  function ladderPaintMat(hex, seed, rough) {
    const key = 'paint' + hex;
    if (LMAT[key]) return LMAT[key];
    LMAT[key] = paintMaterial(hex, { seed: seed, rough: rough, metal: 0.06, bump: 0.0022, rust: hex === 0xF2B60E });
    LMAT[key].name = 'ladderPaint';
    return LMAT[key];
  }
  function ladderGalvMat() {
    if (LMAT.galv) return LMAT.galv;
    // 镀锌件：金属度压到 0.5，否则没有环境反射时会发黑成铁杆
    LMAT.galv = new T.MeshStandardMaterial({
      map: metalTexture(0x949A9F, { seed: 61, rough: 0.3, grain: 0.5 }),
      roughness: 0.5, metalness: 0.45, envMapIntensity: 0.45
    });
    LMAT.galv.name = 'ladderGalv';
    return LMAT.galv;
  }
  // 圆钢（踏棍/拉杆）：消光银，圆柱上比花纹板自然
  function ladderBarMat() {
    if (LMAT.bar) return LMAT.bar;
    LMAT.bar = new T.MeshStandardMaterial({ color: 0xBCC1C6, roughness: 0.42, metalness: 0.55, envMapIntensity: 0.45 });
    LMAT.bar.name = 'ladderBar';
    return LMAT.bar;
  }
  function ladderCharcoalMat() {
    if (LMAT.charcoal) return LMAT.charcoal;
    LMAT.charcoal = paintMaterial(0x3A3F44, { seed: 88, rough: 0.64, metal: 0.05, bump: 0.0018, rust: false });
    LMAT.charcoal.name = 'ladderCharcoal';
    return LMAT.charcoal;
  }
  function ladderNosingMat() {
    if (LMAT.nosing) return LMAT.nosing;
    LMAT.nosing = mat(0x1D2124, 0.82, 0.16);
    LMAT.nosing.name = 'ladderNosing';
    return LMAT.nosing;
  }
  function ladderMats(d) {
    const tone = d && d.tone === 'wood' ? 'wood' : d && d.tone === 'steel' ? 'steel' : 'yellow';
    const nos = ladderNosingMat();
    const bar = !!(d && d.form === 'rung');   // 圆踏棍不用花纹板贴图
    const vert = !!(d && d.form === 'vertical');   // 直爬梯：灰花纹钢踏板 + 黄漆梯梁/扶手（图1 / 图2）
    if (tone === 'wood') {
      const fr = ladderCharcoalMat(), wd = ladderWoodMat();
      return { frame: fr, tread: bar ? fr : wd, rail: fr, trim: nos, post: fr, deck: wd, nosing: nos };
    }
    if (tone === 'steel') {
      const gl = ladderGalvMat();
      return { frame: gl, tread: bar ? ladderBarMat() : ladderCheckerMat(0xB6BBC0, 0.52, 0.55, 7), rail: gl,
        trim: nos, post: gl, deck: ladderGrateMat(0xAFB4B8), nosing: nos };
    }
    const yl = ladderPaintMat(0xF2B60E, 21, 0.5);
    const chk = ladderCheckerMat(0xB9BEC3, 0.55, 0.32, 12);
    return { frame: yl, tread: bar ? yl : (vert ? chk : ladderCheckerMat(0xE0A512, 0.56, 0.1, 12)), rail: yl,
      trim: nos, post: ladderGalvMat(), deck: vert ? chk : ladderGrateMat(0xB5BABE), nosing: nos };
  }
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
  // 改完尺寸后即时刷新面板里的派生提示（踏面/踢面/倾角），不重建整个属性卡以免输入框失焦
  function syncLadderHint(d) {
    const D = ladderDims(d), warn = ladderWarn(D);
    const hEl = el('ladderHint');
    if (hEl) hEl.textContent = D.form === 'rung'
      ? '倾角 ' + Math.round(D.angle) + '°'
      : D.form === 'vertical'
        ? '倾角 ' + Math.round(D.angle) + '° · 踏面 ' + Math.round(D.tread * 1000) + 'mm · 踢面 ' + Math.round(D.rise * 1000) + 'mm'
        : '踏面 ' + Math.round(D.tread * 1000) + 'mm · 踢面 ' + Math.round(D.rise * 1000) + 'mm';
    const lEl = el('dLadLen');
    if (lEl && document.activeElement !== lEl) lEl.value = D.len.toFixed(2);
    const aEl = el('dAngle');
    if (aEl && document.activeElement !== aEl && (D.form === 'rung' || D.form === 'vertical')) aEl.value = Math.round(D.angle);
    const tEl = el('ladderTip');
    if (tEl) tEl.innerHTML = (D.form === 'vertical'
      ? '直爬梯（陡梯+平台）：高度＝地面到平台面；长度＝梯段水平投影 + 平台进深（平台两侧各外挑 0.25m）；宽度＝梯宽；倾角默认 66°。'
      : '长度、宽度、高度三项互不影响：改高度不会改变占地进深，改长度只改梯段坡度。')
      + (warn ? '<b style="color:#e0a11a">' + esc(warn) + '</b>' : '');
  }
  function ladderMesh(d) {
    const g = new T.Group();
    const D = ladderDims(d);
    const H = D.H, n = D.n, W = D.W;
    const form = D.form;
    const rail = d.rail !== false, guard = d.guard !== false;
    const grate = !(d && d.tone === 'wood') && form !== 'vertical';   // 木梯平台用木板，钢梯平台用格栅，直爬梯用花纹钢板
    const parts = ladderParts(), mats = ladderMats(d);
    if (form === 'vertical') {
      ladderVertical(parts, D, rail, guard, grate, { stair: d.hideStair === true, side: d.hideSide === true, tail: d.hideTail === true, tailStair: d.tailStair === true });
    } else if (form === 'rung') {
      ladderRungs(parts, H, W, n, D.run, rail);
    } else if (form === 'switchback') {
      const n1 = D.n1, n2 = D.n2, rise = D.rise, gap = 0.18, tread = D.tread, depth = D.deckD;
      const zMid = n1 * tread;                       // 中间休息平台起始 z
      const zTop = (n1 - n2) * tread;                // 第二跑终点（步数为奇数时不回到 0）
      ladderFlight(parts, { x0: 0, z0: 0, dir: 1, count: n1, baseY: 0, rise, tread, w: W, rail });
      ladderDeck(parts, 0, zMid + depth / 2, W, depth, n1 * rise, false, grate);
      ladderFlight(parts, { x0: W + gap, z0: zMid, dir: -1, count: n2, baseY: n1 * rise, rise, tread, w: W, rail });
      ladderDeck(parts, W + gap, zTop, W, depth, H, guard, grate);
    } else {
      ladderFlight(parts, { x0: 0, z0: 0, dir: 1, count: n, baseY: 0, rise: D.rise, tread: D.tread, w: W, rail });
      ladderDeck(parts, 0, D.run + D.deckD / 2, W, D.deckD, H, guard, grate);
    }
    Object.keys(parts).forEach(k => {
      const m = mergeMesh(parts[k], mats[k]);
      if (m) g.add(m);
    });
    g.position.set(+d.x || 0, +d.y || 0, +d.z || 0);
    g.rotation.y = (+d.rot || 0) * D2R;
    g.userData.sel = { type: 'device', id: d.id };
    g.traverse(o => { if (o.isMesh) o.userData.sel = { type: 'device', id: d.id }; });
    return g;
  }

  function deviceMesh(d) {
    if (d.kind === 'ladder') return ladderMesh(d);
    const g = new T.Group();
    const x = d.x, z = d.z, dn = d.dn || 0.6, h = d.h || 2.2, len = d.len || 2.6;
    NOZ_BASE_Y = +d.y || 0;
    NOZ_DEV = d;
    if (d.kind === 'vesselV') {
      const G = vesselVGeom(d);
      const r = G.r, h = G.h, skirtH = G.skirtH, cy = G.cy, headH = G.headH;
      const isY = !!d.yellow, VM = isY ? MAT.yellow : MAT.vessel, LM = isY ? MAT.steel : VM;
      // 管道端已经插到罐体上：按管端位置自动补同径接管（灰色接管颈 + 设备侧单法兰）
      const autos = autoNozzlesForVessel(d);
      autos.forEach(a => {
        nozzle(g, a.root, a.dir, a.r, a.len, { source: 'auto', lockR: true, flangeMat: isY ? MAT.yellow : MAT.flange, mat: VM, pad: false });
        AUTO_NOZ.push({ device: d.id, p: a.p.toArray(), r: a.r, pipe: a.pipe && a.pipe.id });
      });
      // 筒体 + 上封头（现场是浅灰白涂装的立式过滤器，不做镜面金属）
      const body = new T.Mesh(new T.CylinderGeometry(r, r, h, seg(40)), VM);
      body.position.set(x, cy, z);
      body.castShadow = body.receiveShadow = true;
      g.add(body);
      const head = new T.Mesh(new T.SphereGeometry(r, seg(32), seg(16), 0, PI * 2, 0, PI / 2), VM);
      head.scale.y = 0.5;
      head.position.set(x, cy + h / 2, z);
      head.castShadow = head.receiveShadow = true;
      g.add(head);
      // 上封头环焊缝
      const topWeld = new T.Mesh(new T.TorusGeometry(r + 0.004, 0.007, 6, seg(36)), MAT.weld);
      topWeld.rotation.x = PI / 2;
      topWeld.position.set(x, cy + h / 2, z);
      g.add(topWeld);
      // 筒身竖排黑色铭牌 F-1D844 × 22PN7.48MPa
      if (!isY) vesselLabel(g, d, G, r, cy);
      // 下封头（碟形）+ 筒身环焊缝
      const bodyBot = cy - h / 2;
      const botHead = new T.Mesh(new T.SphereGeometry(r, seg(40), seg(16), 0, PI * 2, PI / 2, PI / 2), VM);
      botHead.scale.y = G.headH / r;
      botHead.position.set(x, bodyBot, z);
      botHead.castShadow = botHead.receiveShadow = true;
      g.add(botHead);
      const botWeld = new T.Mesh(new T.TorusGeometry(r + 0.004, 0.007, 6, seg(36)), MAT.weld);
      botWeld.rotation.x = PI / 2;
      botWeld.position.set(x, bodyBot, z);
      g.add(botWeld);
      // 筒身中部环焊缝
      const bodySeam = new T.Mesh(new T.TorusGeometry(r + 0.003, 0.006, 6, seg(36)), MAT.weld);
      bodySeam.rotation.x = PI / 2;
      bodySeam.position.set(x, cy - h * 0.36, z);
      g.add(bodySeam);

      // 圆角胶囊底板 + 四根竖向扁钢支腿 + 顶部三角加强板（按现场照片结构）
      const baseY = 0.045, plateW = Math.max(r * 4.2, 1.05), plateD = Math.max(r * 2.8, 0.82);
      const plateR = Math.min(plateD * 0.47, plateW * 0.3);
      const plateGeo = roundedPlateGeo(plateW, plateD, 0.042, plateR);
      const basePlate2 = new T.Mesh(plateGeo, LM);
      basePlate2.position.set(x, 0.022, z);
      basePlate2.castShadow = basePlate2.receiveShadow = true;
      g.add(basePlate2);
      const padGeo = roundedPlateGeo(plateW + 0.06, plateD + 0.06, 0.018, plateR + 0.02);
      const basePad = new T.Mesh(padGeo, MAT.concDark);
      basePad.position.set(x, 0.002, z);
      basePad.receiveShadow = true;
      g.add(basePad);

      // 筒体底部的加强圈
      const collar = new T.Mesh(new T.CylinderGeometry(r + 0.012, r + 0.012, 0.055, seg(40), 1, true), VM);
      collar.position.set(x, bodyBot + 0.027, z);
      collar.castShadow = collar.receiveShadow = true;
      g.add(collar);

      const legBottomR = Math.max(r + 0.02, 0.36), legTopR = Math.max(r + 0.005, 0.35);
      const legTopY = bodyBot + 0.05;
      const gussetShape = new T.Shape();
      gussetShape.moveTo(0, 0);
      gussetShape.lineTo(0.12, 0.14);
      gussetShape.lineTo(0, 0.14);
      gussetShape.closePath();
      const gussetGeo = new T.ExtrudeGeometry(gussetShape, { depth: 0.022, bevelEnabled: false });
      const foot = [];
      for (let i = 0; i < 4; i++) {
        const a = i / 4 * PI * 2;   // 四角布置，避开正前方，底部排污不被支腿挡住
        const tx = x + Math.cos(a) * legTopR, tz = z + Math.sin(a) * legTopR;
        const bx = x + Math.cos(a) * legBottomR, bz = z + Math.sin(a) * legBottomR;
        const top = V3(tx, legTopY, tz), bot = V3(bx, baseY + 0.075, bz);
        const len = top.distanceTo(bot), up = bot.clone().sub(top).normalize();
        const out = V3(Math.cos(a), 0, Math.sin(a));
        const side = V3(-Math.sin(a), 0, Math.cos(a));
        const zAxis = out.clone().sub(up.clone().multiplyScalar(out.dot(up))).normalize();
        const xAxis = new T.Vector3().crossVectors(up, zAxis);
        const bar = new T.Mesh(new T.BoxGeometry(0.13, len, 0.05), LM);
        bar.position.copy(top).add(bot).multiplyScalar(0.5);
        bar.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(xAxis, up, zAxis));
        bar.castShadow = bar.receiveShadow = true;
        g.add(bar);
        // 支腿顶部三角加强板，贴在筒体下部
        const gus = new T.Mesh(gussetGeo, LM);
        gus.position.set(x + Math.cos(a) * (r + 0.012), bodyBot - 0.005, z + Math.sin(a) * (r + 0.012));
        gus.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(out, V3(0, 1, 0), side));
        gus.castShadow = gus.receiveShadow = true;
        g.add(gus);
        g.add(boxAt(bx, baseY + 0.028, bz, 0.16, 0.022, 0.16, LM, -a));
        foot.push({ geo: new T.CylinderGeometry(0.012, 0.012, 0.055, 6), matrix: trs(bx, baseY + 0.058, bz) });
        foot.push({ geo: new T.CylinderGeometry(0.021, 0.021, 0.016, 6), matrix: trs(bx, baseY + 0.09, bz) });
      }
      const fm = mergeMesh(foot, MAT.bolt);
      if (fm) g.add(fm);
      // 底部排污接管：从碟形底中心落到支腿底板附近
      nozzle(g, V3(x, G.bottomY + 0.005, z), V3(0, -1, 0), Math.max(0.035, r * 0.16), 0.22,
        { pad: false, mat: VM });
      // 顶部接管 / 侧向进出料 / 人孔（已有自动接管的位置不再叠固定接管）
      const topY = G.topY;
      const autoTop = autos.some(a => a.dir.y > 0.7);
      if (!autoTop) nozzle(g, V3(x, topY - 0.03, z), V3(0, 1, 0), Math.max(0.07, r * 0.38), 0.42, { pad: false, mat: VM });
      const sideDefs = [];
      // 左侧大接管已按现场截图要求去掉，只保留右下小接管；黄色立式过滤器按照片不额外加固定小接管
      if (!isY) {
        const aSmallSide = 0.55;
        sideDefs.push({ p: V3(x + Math.cos(aSmallSide) * r * 0.97, cy - h * 0.27, z + Math.sin(aSmallSide) * r * 0.97),
          d: V3(Math.cos(aSmallSide), 0, Math.sin(aSmallSide)), r: Math.max(0.045, r * 0.14), l: 0.16 });
      }
      sideDefs.forEach(sd => {
        if (autos.some(a => a.root.distanceTo(sd.p) < 0.45 || a.p.distanceTo(sd.p) < 0.45)) return;
        nozzle(g, sd.p, sd.d, sd.r, sd.l, { pad: false, mat: VM });
      });
      // 手动接管（独立可控位置/口径/长度）
      (d.nozzles || []).forEach(nz => {
        const sp = manualNozzleSpecV(d, nz);
        if (sp) nozzle(g, sp.p, sp.dir, sp.r, sp.len, { source: 'manual', id: nz.id, lockR: true, blind: !!nz.blind, pad: sp.pad, mat: VM });
      });
      // 直梯（参考图中的立罐没有外爬梯，默认不做；需要时在属性里勾选）
      if (d.ladder) {
      const aL = 3.5, lr = r + 0.22;
      const lx = x + Math.cos(aL) * lr, lz = z + Math.sin(aL) * lr;
      const topL = cy + h / 2 + headH * 0.5, botL = 0.22;
      [-0.17, 0.17].forEach(off => {
        const ox = Math.cos(aL + PI / 2) * off, oz = Math.sin(aL + PI / 2) * off;
        const rail = new T.Mesh(new T.CylinderGeometry(0.016, 0.016, topL - botL, 8), MAT.steel);
        rail.position.set(lx + ox, (topL + botL) / 2, lz + oz);
        rail.castShadow = true;
        g.add(rail);
      });
      const rungs = [];
      for (let yy = botL + 0.2; yy < topL; yy += 0.3) {
        const mtx = new T.Matrix4().makeTranslation(lx, yy, lz)
          .multiply(new T.Matrix4().makeRotationY(-(aL + PI / 2)))
          .multiply(new T.Matrix4().makeRotationZ(PI / 2));
        rungs.push({ geo: new T.CylinderGeometry(0.011, 0.011, 0.34, 6), matrix: mtx });
      }
      const rm = mergeMesh(rungs, MAT.steel);
      if (rm) g.add(rm);
      }
      // 铭牌统一用筒身竖排黑字，不再贴蓝色小铭牌
    } else if (d.kind === 'vesselH') {
      const G = vesselHGeom(d);
      const r = G.r, cy = G.cy, headH = G.headH;
      // 管道端已经插到罐体上：按管端位置自动补同径接管（与立式同逻辑）
      const autos = autoNozzlesForH(d);
      autos.forEach(a => {
        nozzle(g, a.root, a.dir, a.r, a.len, { source: 'auto', lockR: true, mat: MAT.silver });
        AUTO_NOZ.push({ device: d.id, p: a.p.toArray(), r: a.r, pipe: a.pipe && a.pipe.id });
      });
      // 筒体
      const body = new T.Mesh(new T.CylinderGeometry(r, r, len, seg(40)), MAT.silver);
      body.rotation.z = PI / 2;
      body.position.set(x, cy, z);
      body.castShadow = body.receiveShadow = true;
      g.add(body);
      // 快开盲板端盖（默认右端；可选 none/left/right/both）—— 有端盖的一端不再做椭球封头，由端盖直接封口
      const endCap = d.endCap || 'right';
      const capped = k => endCap === 'both' || (endCap === 'right' && k > 0) || (endCap === 'left' && k < 0);
      // 两端封头 + 环焊缝（做了快开端盖的一端跳过）
      [-1, 1].forEach(k => {
        if (capped(k)) return;
        const head = new T.Mesh(new T.SphereGeometry(r, seg(30), seg(16), 0, PI * 2, 0, PI / 2), MAT.silver);
        head.scale.y = 0.5;
        head.rotation.z = k > 0 ? -PI / 2 : PI / 2;
        head.position.set(x + k * len / 2, cy, z);
        head.castShadow = head.receiveShadow = true;
        g.add(head);
        const w = new T.Mesh(new T.TorusGeometry(r + 0.004, 0.008, 6, seg(36)), MAT.steel);
        w.rotation.y = PI / 2;
        w.position.set(x + k * len / 2, cy, z);
        g.add(w);
      });
      g.add(vesselSaddle(x + len * 0.3, z, cy, r));
      g.add(vesselSaddle(x - len * 0.3, z, cy, r));
      // 快开盲板端盖装到对应端
      if (endCap === 'right' || endCap === 'both') quickOpenEndCap(g, d, G, 1);
      if (endCap === 'left' || endCap === 'both') quickOpenEndCap(g, d, G, -1);
      // 手动接管（独立可控位置/口径/长度）—— 与立式同逻辑；固定装饰接管已去掉，罐体保持干净
      (d.nozzles || []).forEach(nz => {
        const sp = manualNozzleSpecH(d, nz);
        if (sp) nozzle(g, sp.p, sp.dir, sp.r, sp.len, { source: 'manual', id: nz.id, lockR: true, blind: !!nz.blind, pad: sp.pad, mat: MAT.silver });
      });
      // 铭牌（tag 驱动，无 tag 不显示，保持罐体干净）
      vesselHLabel(g, d, G);
    } else if (d.kind === 'vent') {
      const hh = Math.max(1.5, d.h || 4.2);
      const r = Math.max(0.06, dn / 2);
      // 基础 + 底板 + 地脚螺栓
      g.add(boxAt(x, 0.075, z, 0.6, 0.15, 0.6, MAT.conc));
      g.add(boxAt(x, 0.16, z, 0.4, 0.02, 0.4, MAT.steel));
      const ap = [];
      [[-0.14, -0.14], [0.14, -0.14], [-0.14, 0.14], [0.14, 0.14]].forEach(([dx, dz]) => {
        ap.push({ geo: new T.CylinderGeometry(0.011, 0.011, 0.07, 6), matrix: trs(x + dx, 0.2, z + dz) });
        ap.push({ geo: new T.CylinderGeometry(0.02, 0.02, 0.016, 6), matrix: trs(x + dx, 0.235, z + dz) });
      });
      const an = mergeMesh(ap, MAT.bolt);
      if (an) g.add(an);
      // 立管
      g.add(tube(V3(x, 0.17, z), V3(x, hh, z), r, MAT.red, seg(24)));
      // 检修法兰对
      [0.7, hh - 0.7].forEach(y => {
        const fl = flangeAssembly(r, MAT.red, {});
        fl.position.set(x, y, z);
        g.add(fl);
      });
      // 阻火器
      const faR = Math.max(0.12, r * 2.1), faY = hh + 0.16;
      const fa = new T.Mesh(new T.CylinderGeometry(faR, faR, 0.3, seg(24)), MAT.red);
      fa.position.set(x, faY, z);
      fa.castShadow = true;
      g.add(fa);
      [-1, 1].forEach(k => {
        const ring = new T.Mesh(new T.CylinderGeometry(faR + 0.022, faR + 0.022, 0.03, seg(24)), MAT.steel);
        ring.position.set(x, faY + k * 0.15, z);
        g.add(ring);
        const w = new T.Mesh(new T.TorusGeometry(faR, 0.008, 6, seg(24)), MAT.steel);
        w.rotation.x = PI / 2;
        w.position.set(x, faY + k * 0.16, z);
        g.add(w);
      });
      // 阻火芯层
      for (let i = 0; i < 4; i++) {
        const rib = new T.Mesh(new T.TorusGeometry(faR * 0.94, 0.006, 6, seg(20)), MAT.steel);
        rib.rotation.x = PI / 2;
        rib.position.set(x, faY - 0.09 + i * 0.06, z);
        g.add(rib);
      }
      // 防雨帽
      const cap = new T.Mesh(new T.ConeGeometry(faR * 1.2, 0.16, seg(24)), MAT.red);
      cap.position.set(x, faY + 0.3, z);
      cap.castShadow = true;
      g.add(cap);
      // 三根支撑腿 + 抱箍
      const legH = Math.min(hh * 0.45, 1.8);
      for (let i = 0; i < 3; i++) {
        const a = i / 3 * PI * 2 + PI / 6;
        const legR = Math.max(0.3, r * 3);
        const lx = x + Math.cos(a) * legR, lz = z + Math.sin(a) * legR;
        const leg = new T.Mesh(new T.CylinderGeometry(0.02, 0.02, legH, 6), MAT.steel);
        leg.position.set(lx, 0.2 + legH / 2, lz);
        g.add(leg);
        g.add(boxAt((lx + x) / 2, 0.2 + legH - 0.04, (lz + z) / 2, legR + 0.03, 0.035, 0.035, MAT.steel, -a));
      }
      const clamp = new T.Mesh(new T.TorusGeometry(r + 0.04, 0.02, 6, seg(20)), MAT.steel);
      clamp.rotation.x = PI / 2;
      clamp.position.set(x, 0.2 + legH, z);
      g.add(clamp);
      // 铭牌
      g.add(boxAt(x + r + 0.02, hh * 0.55, z, 0.008, 0.14, 0.22, MAT.plate));
    }
    // 设备基准标高：几何按地面（y=0）烘焙，组整体上抬 d.y 即可整机抬升，
    // 筒体、裙座、接管、铭牌一起跟着走
    g.position.y = +d.y || 0;
    g.userData.sel = { type: 'device', id: d.id };
    g.traverse(o => { if (o.isMesh) o.userData.sel = { type: 'device', id: d.id }; });
    NOZ_DEV = null;
    // 朝向：设备几何按世界坐标烘焙，用外层组绕自身中心 (x,z) 旋转，内部的绝对坐标一处都不用改
    const devYawA = devYaw(d);
    if (devYawA) {
      const inner = new T.Group();
      while (g.children.length) inner.add(g.children[0]);
      inner.position.set(-x, 0, -z);
      const wrap = new T.Group();
      wrap.add(inner);
      wrap.position.set(x, +d.y || 0, z);
      wrap.rotation.y = devYawA;
      wrap.userData.sel = g.userData.sel;
      return wrap;
    }
    return g;
  }

  /* ---------------- 重建 ---------------- */
  /* ---------------- 资源归属释放（V-02） ----------------
     站场/模型树里混着两类资源：
     ① 共享：材质 MAT.*、LMAT、markMatCache / markTexCache、手柄常驻贴图、Sky/地面等（绝不能 dispose，否则黑模）；
     ② 自建：文字贴片 Sprite、设备铭牌、盲板标牌、手柄线框/命中盒等，创建时标记 userData.ownMaterial = true。
     统一规则：几何一律释放（Sprite 的几何是 three 模块级单例，释放会波及全场景 Sprite，跳过）；
     只有 ownMaterial 材质才释放其贴图槽与材质本身，且按对象去重（同一自建材质可能挂多个网格，如盲板铭牌 rp1/rp2）；
     envMap 属于场景公共环境反射，不在归属资源里，不动。 */
  var PF_TEX_SLOTS = ['map', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'lightMap',
    'bumpMap', 'displacementMap', 'specularMap', 'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap',
    'sheenColorMap', 'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'anisotropyMap', 'iridescenceMap',
    'iridescenceThicknessMap', 'reflectionMap', 'gradientMap', 'matcap'];
  function pfIsSharedTex(t) {
    if (!t) return true;
    try {
      if (typeof WHITE_TEX !== 'undefined' && t === WHITE_TEX) return true;
      if (typeof BLACK_TEX !== 'undefined' && t === BLACK_TEX) return true;
      if (t === pfWhite1 || t === pfRoughTex || t === groundTex) return true;
      for (var k in markTexCache) { if (markTexCache[k] === t) return true; }
    } catch (e) {}
    return false;
  }
  function disposeOwnedTree(root) {
    if (!root || typeof root.traverse !== 'function') return;
    var geos = new Set(), mats = new Set(), texs = new Set();
    root.traverse(function (o) {
      if (!(o.isMesh || o.isLine || o.isPoints || o.isSprite)) return;
      if (o.geometry && !o.isSprite && !geos.has(o.geometry)) {
        geos.add(o.geometry);
        try { o.geometry.dispose(); } catch (e1) {}
      }
      if (!(o.userData && o.userData.ownMaterial) || !o.material) return;
      var list = Array.isArray(o.material) ? o.material : [o.material];
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (!m || mats.has(m)) continue;
        mats.add(m);
        for (var j = 0; j < PF_TEX_SLOTS.length; j++) {
          var t = m[PF_TEX_SLOTS[j]];
          if (!t || texs.has(t) || pfIsSharedTex(t)) continue;
          texs.add(t);
          try { t.dispose(); } catch (e2) {}
        }
        try { m.dispose(); } catch (e3) {}
      }
    });
  }
  function clearGroup(g) {
    if (!g) return;
    var kids = g.children.slice();
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      try { disposeOwnedTree(c); } catch (e) {}
      c.parent = null;
    }
    g.children.length = 0;
  }
  // 按 sel 精确移除世界里的构件组（增量重建用）
  function removeWorldSel(type, id) {
    world.children.slice().forEach(c => {
      const s = c.userData.sel;
      if (!s || s.type !== type || (id != null && s.id !== id)) return;
      world.remove(c);
      try { disposeOwnedTree(c); } catch (e) {}
    });
  }
  // 同材质的静态网格合批：几千个小 Mesh（螺栓/支墩/法兰）合并成少量 draw call
  function mergeStatic(root) {
    root.updateMatrixWorld(true);
    const rel = new T.Matrix4().copy(root.matrixWorld);
    if (rel.invert) rel.invert(); else if (rel.getInverse) rel.getInverse(root.matrixWorld);
    const byMat = new Map();
    root.traverse(o => {
      if (!o.isMesh || !o.geometry || !o.material || o.userData.noMerge) return;
      if (Array.isArray(o.material) || o.material.transparent) return;
      const a = o.geometry.attributes;
      if (!a.position || !a.normal) return;
      const key = o.material.uuid;
      if (!byMat.has(key)) byMat.set(key, []);
      byMat.get(key).push(o);
    });
    const _m4 = new T.Matrix4();
    byMat.forEach(list => {
      if (list.length < 2) return;
      let verts = 0, idxCount = 0;
      list.forEach(o => {
        const g = o.geometry, cnt = g.attributes.position.count;
        verts += cnt;
        idxCount += g.index ? g.index.count : cnt;
      });
      const pos = new Float32Array(verts * 3), nor = new Float32Array(verts * 3), uv = new Float32Array(verts * 2);
      const idx = new Uint32Array(idxCount);
      let vOff = 0, iOff = 0;
      list.forEach(o => {
        const g = o.geometry;
        const pa = g.attributes.position.array, na = g.attributes.normal.array;
        const cnt = g.attributes.position.count;
        // 每个子网格自己的世界矩阵（含嵌套组变换）
        _m4.multiplyMatrices(rel, o.matrixWorld);
        const me = _m4.elements;
        for (let i = 0; i < cnt; i++) {
          const x = pa[i * 3], y = pa[i * 3 + 1], z = pa[i * 3 + 2];
          const o3 = (vOff + i) * 3;
          pos[o3] = me[0] * x + me[4] * y + me[8] * z + me[12];
          pos[o3 + 1] = me[1] * x + me[5] * y + me[9] * z + me[13];
          pos[o3 + 2] = me[2] * x + me[6] * y + me[10] * z + me[14];
          const nx = na[i * 3], ny = na[i * 3 + 1], nz = na[i * 3 + 2];
          let tx = me[0] * nx + me[4] * ny + me[8] * nz;
          let ty = me[1] * nx + me[5] * ny + me[9] * nz;
          let tz = me[2] * nx + me[6] * ny + me[10] * nz;
          const L = Math.hypot(tx, ty, tz) || 1;
          nor[o3] = tx / L; nor[o3 + 1] = ty / L; nor[o3 + 2] = tz / L;
        }
        const ua = g.attributes.uv ? g.attributes.uv.array : null;
        if (ua) for (let i = 0, N = Math.min(ua.length, cnt * 2); i < N; i++) uv[vOff * 2 + i] = ua[i];
        if (g.index) {
          const ia = g.index.array;
          for (let i = 0; i < ia.length; i++) idx[iOff++] = vOff + ia[i];
        } else {
          for (let i = 0; i < cnt; i++) idx[iOff++] = vOff + i;
        }
        vOff += cnt;
      });
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
      geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
      geo.setIndex(new T.BufferAttribute(idx, 1));
      geo.userData.__keepUV = true;                // 合并件的 UV 是各子件世界化之后搬过来的，不能再算
      const mesh = new T.Mesh(geo, list[0].material);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.sel = root.userData.sel;
      list.forEach(o => { if (o.parent) o.parent.remove(o); if (o.geometry) o.geometry.dispose(); });
      root.add(mesh);
    });
  }
  function rebuild(onlyId, fast) {
    if (!onlyId) clearGroup(world);
    clearGroup(handlesG);
    clearGroup(checkG);

    // 先建立全部中心线，便于在生成管身之前判断哪些管端已经接到别的管上
    ST.pipes.forEach(p => {
      if (!onlyId || p.id === onlyId) {
        p._stat = { fl: 0, sup: 0, tee: 0, red: 0 };
        p._tee = []; p._red = []; p._conn = [null, null];
        p._pl = buildPath(p.pts, p.dn, p.bend, p.y);
      }
    });
    // 预先求每个管端最近的另一根管；接到管身＝三通，接到管端＝变径。接上的管端不再装法兰。
    ST.pipes.forEach(a => {
      if (!a._pl) return;
      if (onlyId && a.id !== onlyId) return;
      [0, a._pl.total].forEach((s, k) => {
        let hit = null, hd = 0.3;
        ST.pipes.forEach(b => {
          if (b === a || !b._pl) return;
          const n = nearestOnPath(b._pl, samplePath(a._pl, s).p, hd);
          if (n && n.d < hd) {
            hd = n.d;
            hit = { pipe: b, s: n.s, tan: n.tan, d: n.d, interior: n.s > 0.3 && n.s < b._pl.total - 0.3 };
          }
        });
        if (hit) a._conn[k] = hit;
      });
    });

    // 设备先建：接管会自动读取附近管端并调整到同径，随后管端只留单片法兰对接
    if (!onlyId) {
      DEV_NOZ.length = 0;
      AUTO_NOZ.length = 0;
      let vTag = 0;
      ST.devices.forEach(d => {
        if (d.kind === 'vesselV') {
          vTag++;
          if (!d.tag) d.tag = 'F-' + vTag + 'D844 × 22PN7.48MPa';
        }
      });
      ST.devices.forEach((d, di) => {
        const g = deviceMesh(d);
        g.name = (d.kind === 'ladder' ? '梯子' : '设备') + (di + 1);
        g.userData.sel = { type: 'device', id: d.id };
        world.add(g);
      });
    }

    const pipeFails = [];
    ST.pipes.forEach((p, pi) => {
      const dn = p.dn, r = dn / 2;
      const pl = p._pl;
      if (!pl) return;
      if (onlyId && p.id !== onlyId) return;
      if (onlyId) removeWorldSel('pipe', p.id);
      try {
      const m = MAT[p.color] || MAT.yellow;
      const g = new T.Group();
      g.name = '管段' + (pi + 1);
      const qS0 = samplePath(pl, 0), qS1 = samplePath(pl, pl.total);
      const devEnd = [false, false];
      DEV_NOZ.forEach(n => {
        if (n.p.distanceTo(qS0.p) < 0.30) devEnd[0] = true;
        if (n.p.distanceTo(qS1.p) < 0.30) devEnd[1] = true;
      });
      // 管端贴近地面：管道自身顺延下弯插入地面（不拼「入地模型」，斜着也按真实管轴开口）
      const dive = [false, false];
      let extPts = null, gyHint = null;
      const addDive = (k, q) => {
        if ((k === 0 ? (p.capS || 'flat') : (p.capE || 'flat')) === 'round') return;  // 圆润封头不自动入地
        const outw = k === 0 ? q.tan.clone().multiplyScalar(-1) : q.tan.clone();
        if (outw.y > 0.22) return;              // 端头朝上不自动入地
        // 地面按管端所在位置实际查找：场景表面优先，找不到才用默认地面标高
        const gy = groundAt(q.p.x, q.p.z, q.p.y);
        if (gyHint === null || gy < gyHint) gyHint = gy;
        if (q.p.y < gy - 0.02) { dive[k] = true; return; }   // 管端已经在地下：别再补封头/端部法兰
        if (q.p.y - gy > r + GROUND_CLEAR) return;   // 管底离地还高
        const dp = groundDivePts(q.p, outw, r, gy);
        if (dp.length < 2) return;
        const base = extPts || pl.pts;
        extPts = k === 0 ? dp.slice(1).reverse().concat(base) : base.concat(dp.slice(1));
        dive[k] = true;
      };
      if (!p._conn[0] && !devEnd[0]) addDive(0, qS0);
      if (!p._conn[1] && !devEnd[1]) addDive(1, qS1);
      p._dive = dive;
      // 连续管身：端头封头由 pipeEndFinish 按每根管独立生成。
      // 先把路径按 ~1.4r 加密：入地护套是按「路径点」切材质的，若两点之间是一段 3 m 长直线，
      // 整段都会被判成入地段而染黑（贴地时表现成一根全黑的管子躺在地上）。
      const denseStep = Math.max(0.12, Math.min(0.32, r * 1.4)) * (VIEWER ? 2.4 : 1);
      const bodyPts = densifyPath(extPts || pl.pts, denseStep);
      const cross = groundCrossings(bodyPts, gyHint === null ? (+ST.groundY || 0) : gyHint);
      // 管端正好落在地面上（离地≈0）时，管轴是从端头才开始往下的，
      // 交点检测会因为第一段太缓而漏掉 —— 这里把端头本身补成入地点，黑色护套才不会缺。
      [qS0, qS1].forEach((q, k) => {
        if (!dive[k]) return;
        const g0 = groundAt(q.p.x, q.p.z, q.p.y);
        if (q.p.y <= g0 + 0.05) cross.push(q.p.clone());
      });
      // 入地护套：贴着管身的一圈黑色短环，上下沿都是水平椭圆（与地面平行，斜插管也一样）。
      // 水平外扩宽 / 环高都跟管径成比例；外扩按「水平等宽」算（长轴 r/sinθ + d），
      // 不再用等距斜圆柱的 1/sinθ 拉长 —— 缓坡斜插时黑环不会甩出一大截黑梭子。
      const body = tubeFromPath(bodyPts, r, m, seg(dn >= 0.45 ? 32 : 26), false, null);   // 分段数与护套一致（见 SLEEVE_SEG）
      if (body) g.add(body);
      // 入地收口：底图是透明平面（不写深度），地面以下的东西全看得见 ——
      // 所以不能把管子真埋下去（会看到地下那截黑管/管头），而是在地面处**裁掉**：
      // 交点附近地面以下的三角形直接裁掉（斜插管得到斜切口，弯头落地得到平切口），
      // 再在交点盖一片水平椭圆黑盖把切口封住（长轴 r/sinθ，与圆柱斜切面一致）。
      if (cross.length && body) {
        const nearC = (q) => {
          let best = cross[0], bd = Infinity;
          for (const c of cross) { const d = c.distanceTo(q.p); if (d < bd) { bd = d; best = c; } }
          return best;
        };
        const bp = bodyPts, nb = bp.length;
        // 顶点所在位置的「地面」：归到水平距离最近的入地交点，用它的地面标高；
        // 明显高于该地面的顶点（管子在山坡上绕行的高段）不裁。不能限定水平距离
        // —— 整根贴地的管子（管轴就在地面）中间段离交点有好几米远，也得把埋进地里的下半截裁掉。
        const floorAt = (x, y, z) => {
          let best = null, bd = Infinity;
          for (const c of cross) {
            const d = Math.hypot(x - c.x, z - c.z);
            if (d < bd) { bd = d; best = c; }
          }
          if (!best || y > best.y + 2.5) return -Infinity;
          return best.y;
        };
        // 管身切在盖片平面（地面抬高 4mm）：盖片正好贴在切口下面，不会穿过黄色管壁闪点。
        // SLEEVE_D：护套/盖片比管孔水平外扩的宽度；SLEEVE_H：护套环高（取「显示 → 入地护套高」参数，绝对高度 m）
        const CUT_LIFT = 0.004;
        const CAP_Y = CUT_LIFT - 0.0015;   // 盖片平面（比管身切口低 1.5mm）；护套下沿也切在这个平面上，两者严密合缝
        // 现实中黑环就是管壁上刷的沥青漆，只是薄薄一层：外扩只留「护住多边形棱角」的最小量。
        // 管身是 R 边形（顶点在半径 r 上），护套要整圈罩住它：护套内接半径 (r+d)·cos(π/R) 必须 > r，
        // 所以 d > r·(1/cos(π/R) − 1)，再加 0.8 mm 余量——DN400 约 2.3 mm、DN100 约 1.2 mm，视觉上就是漆层。
        const SLEEVE_SEG = seg(dn >= 0.45 ? 32 : 26);
        const SLEEVE_D = r * (1 / Math.cos(PI / SLEEVE_SEG) - 1) + 0.0008;
        const SLEEVE_H = Math.min(3, Math.max(0.01, +ST.groundSleeve || 0.16));
        clipBelowGround(body, (x, y, z) => floorAt(x, y, z) + CUT_LIFT);
        // 黑色护套 = 管壁上刷的黑漆：不生成任何外套壳，直接把 body 上 [地面, 地面+SLEEVE_H] 的管壁切成黑材质。
        // 弯头入地、缓坡、斜插都天然贴合管壁，不存在壳体和管壁错位/留缝的问题。
        if (dive[0] || dive[1]) {
          body.material = [m, MAT.groundHole];
          paintMeshSDF(body, (x, y, z) => {
            const fy = floorAt(x, y, z);
            return Number.isFinite(fy) ? (fy + SLEEVE_H) - y : -1;
          });
        }
        // 水平椭圆盖：法向朝上、长轴沿管道水平走向，正好盖住切口；与护套底圈同尺寸（水平等宽外扩）
        const addGroundCap = (q) => {
          const c = nearC(q);
          let bi = 0, bd = Infinity;
          for (let i = 0; i < nb; i++) { const d = bp[i].distanceTo(c); if (d < bd) { bd = d; bi = i; } }
          const a = bp[Math.max(0, bi - 1)], b2 = bp[Math.min(nb - 1, bi + 1)];
          const dir = V3(b2.x - a.x, b2.y - a.y, b2.z - a.z);
          if (dir.lengthSq() < 1e-9) dir.set(0, 1, 0); else dir.normalize();
          const sh = Math.hypot(dir.x, dir.z);
          const theta = sh < 1e-3 ? PI / 2 : Math.atan2(Math.abs(dir.y), sh);   // 管轴与地面夹角
          const hx = sh < 1e-3 ? 1 : dir.x / sh, hz = sh < 1e-3 ? 0 : dir.z / sh;
          const steep = theta >= 12 * D2R;
          // 盖片比护套底口再外扩 1.5cm：盖片边缘压到护套底沿外面，不会和管身切口椭圆在屏幕上叠成同一圈缝漏黄点
          const capD = 0.004;
          const A = steep ? (r + capD) / Math.max(0.12, Math.sin(theta)) : r + capD, B = r + capD;
          const cap = new T.Mesh(new T.CircleGeometry(1, seg(32)), MAT.groundHole);
          cap.scale.set(A, B, 1);
          const qx = new T.Quaternion().setFromAxisAngle(V3(1, 0, 0), -PI / 2);
          const qy = new T.Quaternion().setFromAxisAngle(V3(0, 1, 0), Math.atan2(-hz, hx));
          cap.quaternion.copy(qy).multiply(qx);
          // 盖片平面 CAP_Y；护套下沿切在同一平面，避免两者之间留缝看到里面的黄色管壁
          cap.position.set(c.x, c.y + CAP_Y, c.z);
          cap.castShadow = false; cap.receiveShadow = true;
          g.add(cap);
        };
        if (dive[0]) addGroundCap(qS0);
        if (dive[1]) addGroundCap(qS1);
      }
      pipeEndFinish(g, qS0, qS1, r, m, p, devEnd);
      // 法兰：端部必留（已接到三通/变径/设备接管的管端除外）；弯头默认焊接，只有勾选「弯头法兰」才装；按间距另加
      if (!fast) {
      const js = [];
      const addJ = s => { if (s > 0.05 && s < pl.total - 0.05) js.push(s); };
      if (!devEnd[0]) addJ(0.10);
      if (!devEnd[1]) addJ(pl.total - 0.10);
      if (p.jf) (pl.joints || []).forEach(addJ);
      if (p.fl > 0.2) for (let s = p.fl; s < pl.total - 0.2; s += p.fl) addJ(s);
      js.sort((a, b) => a - b);
      // 手动法兰附近不再重复生成自动法兰
      const manualS = ST.flanges.filter(f => f.pipe === p.id).map(f => f.t * pl.total);
      let lastJ = -1;
      js.forEach(s => {
        if (s - lastJ < 0.14) return;
        lastJ = s;
        if (manualS.some(ms => Math.abs(ms - s) < 0.24)) return;
        const isStart = s <= 0.11, isEnd = s >= pl.total - 0.11;
        if (isStart && ((p.capS || 'flat') !== 'flat' || dive[0])) return;
        if (isEnd && ((p.capE || 'flat') !== 'flat' || dive[1])) return;
        if ((isStart && p._conn[0]) || (isEnd && p._conn[1])) return;
        const q = samplePath(pl, s);
        g.add(flangeMesh(q.p, q.tan, r, true, m));
        p._stat.fl++;
      });
      // 管端接设备接管：只做单片法兰，直接贴到设备接管法兰面，不再叠一对法兰
      if (devEnd[0]) {
        g.add(flangeMesh(qS0.p, qS0.tan, r, false, m, true));
        p._stat.fl++;
      }
      if (devEnd[1]) {
        g.add(flangeMesh(qS1.p, qS1.tan, r, false, m, false));
        p._stat.fl++;
      }
      }
      // 支墩：先按现场做法在每台阀门下面单独做支墩，再补管身间距支墩
      if (!fast) {
      const vSup = [];
      ST.valves.forEach(v => {
        if (v.pipe !== p.id) return;
        const s0 = Math.max(0.45, Math.min(pl.total - 0.45, v.t * pl.total));
        if ((dive[0] && s0 < 1.1) || (dive[1] && s0 > pl.total - 1.1)) return;   // 入地段下弯处不放支墩
        const q = samplePath(pl, s0);
        if (Math.abs(q.tan.y) >= 0.35) return;
        const vr = p.dn / 2 + (valveBodyRadius(p.dn, v.kind) - p.dn / 2) * (+v.bodyK > 0 ? +v.bodyK : 1);
        if (q.p.y - vr <= 0.14) return;
        if (vSup.some(x => Math.abs(x - s0) < 0.70)) return;
        g.add(supportMesh(q.p, q.tan, vr, { kind: q.p.y < 0.78 ? 'foot' : 'stand' }));
        p._stat.sup++; vSup.push(s0);
      });
      // 管身支墩：高主管用钢支架，低支管用小垫块+锥形支脚；阀门支墩附近不重复布置
      if (p.sup > 0.2) {
        for (let s = 0.8; s < pl.total - 0.5; s += p.sup) {
          if (vSup.some(x => Math.abs(x - s) < 0.85)) continue;
          if ((dive[0] && s < 1.1) || (dive[1] && s > pl.total - 1.1)) continue;   // 入地段不放支墩
          const q = samplePath(pl, s);
          if (Math.abs(q.tan.y) < 0.35 && q.p.y - r > 0.16) {
            g.add(supportMesh(q.p, q.tan, r, { kind: q.p.y < 0.78 ? 'foot' : 'stand' }));
            p._stat.sup++;
          }
        }
      }
      }
      g.userData.sel = { type: 'pipe', id: p.id };
      g.traverse(o => { if (o.isMesh) o.userData.sel = { type: 'pipe', id: p.id }; });
      world.add(g);
      } catch (err) {
        pipeFails.push(pi + 1);
        console.warn('管段' + (pi + 1) + ' 构建失败，已跳过', err);
      }
    });
    if (pipeFails.length) hint('有 ' + pipeFails.length + ' 段管构建失败（管段' + pipeFails.join('、') + '），已跳过');

    // 异径接头（大小头 / 异径弯头）：两个管端对接且管径不同时补一个；支管接主管直接连接，不生成三通。
    // 同一对接口只在细管端生成一次（以前两边各生成一个，两个锥体重叠、粗管口还弹出封底圆盘）。
    ST.pipes.forEach(a => {
      if (fast) return;
      if (!a._pl) return;
      if (onlyId && a.id !== onlyId) return;
      [0, a._pl.total].forEach((s, k) => {
        const c = a._conn[k];
        if (!c || c.interior) return;
        const b = c.pipe;
        if (!b || !b._pl) return;
        if (Math.abs(b.dn - a.dn) <= 0.03) return;
        if (a.dn > b.dn - 1e-6) return;              // 只在细管端做：细→粗
        const qa = samplePath(a._pl, s);
        const dSmall = (k === 0 ? qa.tan.clone().negate() : qa.tan.clone()).normalize();   // 细管端向外
        const bEnd = c.s <= b._pl.total * 0.5 ? 0 : 1;
        const qb = samplePath(b._pl, bEnd === 0 ? 0 : b._pl.total);
        const dBig = (bEnd === 0 ? qb.tan.clone().negate() : qb.tan.clone()).normalize();   // 粗管端向外
        const pos = qa.p.clone().add(qb.p).multiplyScalar(0.5);
        const jg = reducerMesh(pos, dBig, b.dn / 2, dSmall, a.dn / 2, MAT[a.color] || MAT.yellow);
        if (!jg) return;
        a._stat.red++;
        a._red.push({ from: a.dn, to: b.dn });
        jg.name = '变径' + a._stat.red + '·管段' + (ST.pipes.indexOf(a) + 1);
        jg.userData.sel = { type: 'pipe', id: a.id };
        jg.traverse(o => { if (o.isMesh) o.userData.sel = { type: 'pipe', id: a.id }; });
        world.add(jg);
      });
    });

    // 阀门
    ST.valves.forEach((v, vi) => {
      const p = ST.pipes.find(o => o.id === v.pipe);
      if (!p || !p._pl) return;
      if (onlyId && v.pipe !== onlyId) return;
      if (onlyId) removeWorldSel('valve', v.id);
      const q = samplePath(p._pl, v.t * p._pl.total);
      const g = valveMesh(v, p.dn, q.p, q.tan);
      g.name = '阀门' + (vi + 1);
      g.userData.sel = { type: 'valve', id: v.id };
      g.traverse(o => { if (o.isMesh) o.userData.sel = { type: 'valve', id: v.id }; });
      world.add(g);
    });

    // 手动法兰：可沿线移动、单片/成对、独立颜色
    ST.flanges.forEach((f, fi) => {
      if (fast) return;
      const p = ST.pipes.find(o => o.id === f.pipe);
      if (!p || !p._pl) return;
      if (onlyId && f.pipe !== onlyId) return;
      if (onlyId) removeWorldSel('flange', f.id);
      const q = samplePath(p._pl, Math.max(0.02, Math.min(0.98, f.t)) * p._pl.total);
      const r = p.dn / 2;
      const col = f.color && f.color !== 'auto' ? (MAT[f.color] || MAT[p.color] || MAT.yellow) : (MAT[p.color] || MAT.yellow);
      const g = new T.Group();
      g.add(flangeMesh(q.p, q.tan, r, f.kind !== 'single', col));
      g.name = '法兰' + (fi + 1);
      g.userData.sel = { type: 'flange', id: f.id };
      g.traverse(o => { if (o.isMesh) o.userData.sel = { type: 'flange', id: f.id }; });
      world.add(g);
      p._stat.fl++;
    });

    // 地面标线：贴地窄带（程序化色块贴图），只重建当前标线时不动其他构件
    ST.marks.forEach((mk, mi) => {
      if (onlyId && mk.id !== onlyId) return;
      if (onlyId) removeWorldSel('mark', mk.id);
      const g = markMesh(mk);
      g.name = '标线' + (mi + 1);
      g.userData.sel = { type: 'mark', id: mk.id };
      g.traverse(o => { if (o.isMesh) o.userData.sel = { type: 'mark', id: mk.id }; });
      world.add(g);
    });

    // 设备已在此前建立，接管位置记录在 DEV_NOZ 中

    // 统一按真实尺寸重算 UV（必须在 mergeStatic 合并之前，合并后几何类型信息就丢了）
    applyWorldUV(world);
    drawHandles();
    updateSelBox();
    if (!onlyId) {
      refreshList();
      updateLen();
      updateStats();
      scheduleAutosave();
    }
    if (!fast) {
      world.children.forEach(c => {
        if (!c.userData.sel || c.userData.merged) return;
        mergeStatic(c);
        c.userData.merged = true;
      });
    }
  }

  // 拖动折点等高频操作：同一帧内只重建一次；传入管 id 时只重建该管
  let rebuildQueued = false, queuedPipe = null, queuedFull = false, queuedDetailed = false;
  function scheduleRebuild(pipeId, detailed) {
    if (pipeId) {
      if (queuedPipe && queuedPipe !== pipeId) queuedFull = true; else queuedPipe = pipeId;
      queuedDetailed = !!detailed;
    } else queuedFull = true;
    if (rebuildQueued) return;
    rebuildQueued = true;
    requestAnimationFrame(() => {
      rebuildQueued = false;
      const pid = queuedFull ? null : queuedPipe;
      const det = queuedDetailed;
      queuedPipe = null; queuedFull = false; queuedDetailed = false;
      rebuild(pid, pid ? !det : false);
    });
  }

  // 拖动过程中才记录撤销：纯点击不产生无效的撤销步骤
  function dragBeginUndo() {
    if (!down || down.undoDone) return;
    down.undoDone = true;
    down.undoPushed = pushUndo();
  }

  // 拖动结束后清理重合折点，避免出现零长度管段
  function tidyPipe(p) {
    const pts = p.pts;
    for (let i = pts.length - 2; i >= 0 && pts.length > 2; i--) {
      const a = pts[i], b = pts[i + 1];
      if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.05) pts.splice(i + 1, 1);
    }
  }

  // 管段至少要有两个不重合的折点，否则视为无效编辑
  function validPipe(p) {
    let n = 0, last = null;
    for (const q of p.pts) {
      if (!last || Math.hypot(q[0] - last[0], q[1] - last[1], q[2] - last[2]) > 0.05) { n++; last = q; }
    }
    return n >= 2;
  }

  // 复制整根管：端点、管径、支墩/端头等属性一并复制，可带偏移；
  // 挂在管上的阀门和法兰也一起复制（t 沿线比例不变，pipe 改指向新管，其余参数原样）。
  function copyPipe(src, d) {
    const np = Object.assign({}, src, {
      id: nid(),
      pts: src.pts.map(q => [q[0] + (d ? d[0] : 0), q[1] + (d ? d[1] : 0), q[2] + (d ? d[2] : 0)])
    });
    delete np._pl; delete np._conn; delete np._dive;
    ST.pipes.push(np);
    // 连带复制附着在该管上的阀门、法兰
    ST.valves.filter(o => o.pipe === src.id).forEach(o => {
      ST.valves.push(Object.assign({}, o, { id: nid(), pipe: np.id }));
    });
    ST.flanges.filter(o => o.pipe === src.id).forEach(o => {
      ST.flanges.push(Object.assign({}, o, { id: nid(), pipe: np.id }));
    });
    return np;
  }

  // 以管自身包围盒中心为基准原地镜像：不产生副本，位置基本不变、朝向翻转
  function mirrorPipe(src, axis) {
    let lo = Infinity, hi = -Infinity;
    src.pts.forEach(q => {
      const v = axis === 'x' ? q[0] : q[2];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    });
    const c = (lo + hi) / 2;
    src.pts = src.pts.map(q => axis === 'x' ? [2 * c - q[0], q[1], q[2]] : [q[0], q[1], 2 * c - q[2]]);
    delete src._pl; delete src._conn; delete src._dive;
    return src;
  }

  // Esc 取消正在进行的拖动并还原几何
  function cancelDrag() {
    if (!down) return;
    const st = down;
    down = null;
    // Shift + 拖坐标轴复制：取消时删掉刚生成的副本并恢复原选中
    if (st.dup && st.dupMade) {
      if (st.mode === 'devaxis') {
        const i = ST.devices.findIndex(o => o.id === st.dev.id);
        if (i >= 0) ST.devices.splice(i, 1);
        if (st.dupSrc) ST.sel = { type: 'device', id: st.dupSrc };
      } else {
        const i = ST.models.findIndex(o => o.id === st.md.id);
        if (i >= 0) {
          const md = ST.models.splice(i, 1)[0];
          if (md.group && md.group.parent) md.group.parent.remove(md.group);
        }
        if (st.dupSrc) ST.sel = { type: 'model', id: st.dupSrc };
      }
      if (st.undoPushed) undoStack.pop();
      renderer.domElement.style.cursor = '';
      rebuild(); showProps();
      hint('已取消复制');
      return;
    }
    if ((st.mode === 'vertex' || st.mode === 'extend' || st.mode === 'axis' || st.mode === 'plane' || st.mode === 'pipemove') && st.pipe && st.pts0) st.pipe.pts = st.pts0;
    if ((st.mode === 'markvertex' || st.mode === 'markaxis' || st.mode === 'markmove') && st.mark && st.pts0) st.mark.pts = st.pts0;
    if ((st.mode === 'devaxis' || st.mode === 'devmove') && st.dev && st.dev0) { st.dev.x = st.dev0[0]; st.dev.z = st.dev0[1]; }
    if ((st.mode === 'modelaxis' || st.mode === 'modelmove' || st.mode === 'modelplane') && st.md && st.md.group && st.pos0) {
      st.md.group.position.set(st.pos0[0], st.pos0[1], st.pos0[2]);
      st.md.group.updateMatrixWorld(true);
    }
    if (st.undoPushed) undoStack.pop();
    renderer.domElement.style.cursor = '';
    rebuild(); showProps();
    hint('已取消拖动');
  }

  // 方向箭头：默认移动端点；按住 Shift 时在端点外追加一个折点＝加管（成熟 CAD 的修饰键逻辑）
  function extendAdd() {
    if (down.added) return;
    const pts = down.pipe.pts;
    down.addBase = pts[down.idx].slice();
    if (down.side === 'end') {
      pts.push(down.addBase.slice());
      down.idx2 = pts.length - 1;
    } else {
      pts.unshift(down.addBase.slice());
      down.idx2 = 0;
      down.idx = 1;
    }
    down.added = true;
  }

  function extendRemove() {
    if (!down.added) return;
    const pts = down.pipe.pts;
    if (down.side === 'end') pts.pop();
    else { pts.shift(); down.idx = 0; }
    down.idx2 = -1;
    down.added = false;
  }

  function updateSelBox() {
    if (!ST.sel) { selBox.visible = false; return; }
    let grp = null;
    const pools = [world.children, modelsG.children];
    for (const pool of pools) {
      for (const c of pool) {
        if (c.userData.sel && c.userData.sel.id === ST.sel.id) { grp = c; break; }
      }
      if (grp) break;
    }
    if (!grp) { selBox.visible = false; return; }
    selBox.box.setFromObject(grp).expandByScalar(0.06);
    selBox.visible = true;
  }

  function updateLen() {
    const box = document.getElementById('pLen');
    if (!box || !ST.sel || ST.sel.type !== 'pipe') return;
    const p = ST.pipes.find(o => o.id === ST.sel.id);
    box.textContent = p && p._pl ? p._pl.total.toFixed(2) + ' m' : '—';
  }

  // 三轴移动手柄：从节点沿世界 X/Y/Z 方向伸出，拖动只改变该轴坐标
  const axisHitMat = new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  function axisHandle(from, dir, len, rad, m, giz) {
    const g = new T.Group();
    g.position.copy(from);
    const d = dir.clone().normalize();
    const shaft = new T.Mesh(new T.CylinderGeometry(rad, rad, len, 8), m);
    shaft.position.copy(d).multiplyScalar(len / 2);
    shaft.quaternion.setFromUnitVectors(V3(0, 1, 0), d);
    shaft.renderOrder = 22;
    const head = new T.Mesh(new T.ConeGeometry(rad * 3.2, rad * 6.4, 14), m);
    head.position.copy(d).multiplyScalar(len + rad * 2.1);
    head.quaternion.copy(shaft.quaternion);
    head.renderOrder = 22;
    // 透明加粗命中体：细箭头也能轻松点中
    const hit = new T.Mesh(new T.CylinderGeometry(rad * 4.2, rad * 4.2, len + rad * 6, 6), axisHitMat);
    hit.position.copy(d).multiplyScalar((len + rad * 6) / 2);
    hit.quaternion.copy(shaft.quaternion);
    hit.renderOrder = 21;
    g.add(shaft); g.add(head); g.add(hit);
    g.userData.gizmo = giz;
    return g;
  }

  // 双轴平面手柄：两个轴之间的小方块，拖动＝同时改这两个方向的坐标
  const planeHitMat = new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, side: T.DoubleSide });
  const PLANE_DEF = {
    xy: { a: 0, b: 1, n: 2, rot: [0, 0, 0], m: 'planeXY' },
    yz: { a: 1, b: 2, n: 0, rot: [0, PI / 2, 0], m: 'planeYZ' },
    zx: { a: 0, b: 2, n: 1, rot: [-PI / 2, 0, 0], m: 'planeZX' }
  };
  const AXIS_V = [V3(1, 0, 0), V3(0, 1, 0), V3(0, 0, 1)];
  function planeHandle(org, plane, off, half, extra) {
    const cfg = PLANE_DEF[plane];
    const g = new T.Group();
    g.position.copy(org);
    const pos = AXIS_V[cfg.a].clone().multiplyScalar(off).addScaledVector(AXIS_V[cfg.b], off);
    const quad = new T.Mesh(new T.PlaneGeometry(half * 2, half * 2), MAT[cfg.m]);
    quad.position.copy(pos);
    quad.rotation.set(cfg.rot[0], cfg.rot[1], cfg.rot[2]);
    quad.renderOrder = 22;
    const hit = new T.Mesh(new T.PlaneGeometry(half * 2.4, half * 2.4), planeHitMat);
    hit.position.copy(pos);
    hit.quaternion.copy(quad.quaternion);
    hit.renderOrder = 21;
    // 边框只做视觉提示，不参与拾取（线段的拾取阈值很大，会盖住相邻方块）
    const edge = new T.LineSegments(new T.EdgesGeometry(quad.geometry), [MAT.axisX, MAT.axisY, MAT.axisZ][cfg.n]);
    edge.position.copy(pos);
    edge.quaternion.copy(quad.quaternion);
    edge.renderOrder = 23;
    edge.raycast = () => {};
    g.add(quad); g.add(edge); g.add(hit);
    g.userData.gizmo = Object.assign({ plane: plane }, extra || {});
    return g;
  }

  // 折点手柄：方形发光线框（不再是白球）
  function pointMarker(i, hs) {
    const s = Math.max(0.14, hs * 1.55);
    const g = new T.Group();
    const color = i === 0 ? 0xFFB52E : 0x00CFF5;
    [[1, 1.0], [1.14, 0.46], [1.3, 0.20]].forEach(([k, op], li) => {
      const geo = new T.EdgesGeometry(new T.BoxGeometry(s, s, s));
      const m = new T.LineBasicMaterial({
        color, transparent: true, opacity: op, depthTest: false, depthWrite: false,
        toneMapped: false
      });
      const l = new T.LineSegments(geo, m);
      l.scale.setScalar(k);
      l.renderOrder = 20 + li;
      l.raycast = () => {};
      l.userData.ownMaterial = true;
      g.add(l);
    });
    // 透明命中盒：线框太细，拖动时仍用整个方盒做拾取
    const hit = new T.Mesh(new T.BoxGeometry(s * 1.22, s * 1.22, s * 1.22),
      new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthTest: false, depthWrite: false }));
    hit.userData.handle = i;
    hit.userData.ownMaterial = true;
    g.add(hit);
    // 折点方块也按屏幕像素定尺寸（不挂 gizmo：拾取分支靠 handle，不能被当成轴箭头）
    g.userData.nodePx = { d0: s, px: GIZ_NODE_PX };
    return g;
  }

  // 设备/模型中心方块：地面移动锚点（黄色线框 + 透明命中盒）
  function devCenterMarker(hs, at, flag) {
    const g = new T.Group();
    g.position.copy(at);
    const color = 0xFFC53D;
    [[1, 1.0], [1.2, 0.42]].forEach(([k, op], li) => {
      const geo = new T.EdgesGeometry(new T.BoxGeometry(hs, hs, hs));
      const m = new T.LineBasicMaterial({ color, transparent: true, opacity: op, depthTest: false, depthWrite: false, toneMapped: false });
      const l = new T.LineSegments(geo, m);
      l.scale.setScalar(k); l.renderOrder = 20 + li; l.raycast = () => {};
      l.userData.ownMaterial = true;
      g.add(l);
    });
    const hit = new T.Mesh(new T.BoxGeometry(hs * 1.4, hs * 1.4, hs * 1.4),
      new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthTest: false, depthWrite: false }));
    hit.userData[flag || 'devHandle'] = true;
    hit.userData.ownMaterial = true;
    g.add(hit);
    return g;
  }

  // 轴头字母（X / Z）：材质与贴图模块级常驻，rebuild 时只新建轻量 Sprite。
  // 挂在箭头组内部（跟随组缩放/朝向），并在 scaleGizmos 里反向缩放，保证世界尺寸恒定。
  const AXIS_TAG = {};
  function axisTag(text, cssColor) {
    let t = AXIS_TAG[text];
    if (!t) {
      const sp = textSprite(text, { color: cssColor, worldH: 0.3 });
      t = AXIS_TAG[text] = { mat: sp.material, ratio: sp.scale.x / sp.scale.y };
    }
    const s = new T.Sprite(t.mat);
    s.userData.ownMaterial = false;   // 共享材质：不要把常驻贴图 dispose 掉
    s.userData.axisTag = { ratio: t.ratio, h: 0.3 };
    s.scale.set(0.3 * t.ratio, 0.3, 1);
    s.renderOrder = 24;
    s.raycast = () => {};
    return s;
  }

  function drawHandles() {
    if (!ST.sel) return;
    clearGroup(handlesG);
    // 设备：与「管道折点」「模型库模型」完全同一套 gizmo ——
    // 以设备外廓中心为原点，红 X / 绿 Y / 蓝 Z 三轴箭头 + 三个双轴半透明方块，
    // 箭头尺寸按屏幕像素固定（约 64px），随相机距离反算世界长度（scaleGizmos）。
    if (ST.sel.type === 'device') {
      const dev = ST.devices.find(o => o.id === ST.sel.id);
      if (!dev) return;
      const dg = world.children.find(c => c.userData.sel && c.userData.sel.type === 'device' && c.userData.sel.id === dev.id);
      const box = dg ? new T.Box3().setFromObject(dg) : null;
      const okBox = !!(box && !box.isEmpty());
      const baseY = okBox ? box.min.y : (+dev.y || 0);
      const org = V3(dev.x, Math.max(0.2, baseY + 0.3), dev.z);
      let len = 2.0;
      if (okBox) {
        const sz = box.getSize(new T.Vector3());
        len = Math.max(1.4, Math.min(3.2, Math.max(sz.x, sz.y, sz.z) * 0.5 + 1.1));
      }
      const ot = [org.x, org.y, org.z];
      // d0 + px：几何长度只决定比例，实际胖瘦由 scaleGizmos 按屏幕像素统一折算
      const axRad = 0.075;
      const giz = { dev: true, org: ot, d0: len, px: GIZ_AXIS_PX };
      const center = devCenterMarker(0.26, org);
      center.userData.gizmo = { dev: true, center: true, org: ot, d0: 0.26, px: GIZ_CENTER_PX };
      handlesG.add(center);
      handlesG.add(axisHandle(org, V3(1, 0, 0), len, axRad, MAT.axisX, { dev: true, axis: 'x', org: ot, d0: len, px: GIZ_AXIS_PX }));
      handlesG.add(axisHandle(org, V3(0, 1, 0), len * 0.85, axRad, MAT.axisY, { dev: true, axis: 'y', org: ot, d0: len, px: GIZ_AXIS_PX }));
      handlesG.add(axisHandle(org, V3(0, 0, 1), len, axRad, MAT.axisZ, { dev: true, axis: 'z', org: ot, d0: len, px: GIZ_AXIS_PX }));
      const mOff = len * 0.52, mHalf = Math.max(0.09, len * 0.15);
      ['xy', 'yz', 'zx'].forEach(pm => handlesG.add(planeHandle(org, pm, mOff, mHalf, giz)));
      scaleGizmos();
      return;
    }
    // 模型：黄色方块（地面自由移动）+ 红 X / 绿 Y / 蓝 Z 三轴箭头
    if (ST.sel.type === 'model') {
      const md = ST.models.find(o => o.id === ST.sel.id);
      if (!md || !md.group || md.group.visible === false) return;
      const box = new T.Box3().setFromObject(md.group);
      if (box.isEmpty()) return;
      const sz = box.getSize(new T.Vector3());
      const org = V3((box.min.x + box.max.x) / 2, Math.max(0.18, box.min.y + 0.3), (box.min.z + box.max.z) / 2);
      const len = Math.max(1.4, Math.min(3.2, Math.max(sz.x, sz.y, sz.z) * 0.5 + 1.1));
      const giz = { model: true, org: [org.x, org.y, org.z], d0: len, px: GIZ_AXIS_PX };
      const center = devCenterMarker(0.26, org, 'modelHandle');
      // 中心方块也打上 gizmo 标记：跟箭头共用同一套像素基准，尺寸才协调
      center.userData.gizmo = { model: true, center: true, org: [org.x, org.y, org.z], d0: 0.26, px: GIZ_CENTER_PX };
      handlesG.add(center);
      handlesG.add(axisHandle(org, V3(1, 0, 0), len, 0.075, MAT.axisX, Object.assign({ axis: 'x' }, giz)));
      handlesG.add(axisHandle(org, V3(0, 1, 0), len * 0.85, 0.075, MAT.axisY, Object.assign({ axis: 'y' }, giz)));
      handlesG.add(axisHandle(org, V3(0, 0, 1), len, 0.075, MAT.axisZ, Object.assign({ axis: 'z' }, giz)));
      // 与管段一致的双轴方块：同时在某个平面内移动模型
      const mOff = len * 0.52, mHalf = Math.max(0.09, len * 0.15);
      ['xy', 'yz', 'zx'].forEach(pm => handlesG.add(planeHandle(org, pm, mOff, mHalf, giz)));
      scaleGizmos();
      return;
    }
    if (ST.sel.type === 'mark') {
      const mk = ST.marks.find(o => o.id === ST.sel.id);
      if (!mk) return;
      // 地面标线：每个折点一个方块 + 沿地面 X/Z 双轴箭头（Y 轴不显示，标线始终贴地）
      const hs = 0.10, axLen = 0.78, axRad = 0.036;
      mk.pts.forEach((q, i) => {
        const pos = V3(q[0], q[1] + 0.035, q[2]);
        const h = pointMarker(i, hs);
        h.position.copy(pos);
        h.userData.handle = i;
        handlesG.add(h);
        handlesG.add(axisHandle(pos, V3(1, 0, 0), axLen, axRad, MAT.axisX, { idx: i, axis: 'x', d0: axLen, px: GIZ_AXIS_PX }));
        handlesG.add(axisHandle(pos, V3(0, 0, 1), axLen, axRad, MAT.axisZ, { idx: i, axis: 'z', d0: axLen, px: GIZ_AXIS_PX }));
      });
      scaleGizmos();
      return;
    }
    if (ST.sel.type !== 'pipe') return;
    const p = ST.pipes.find(o => o.id === ST.sel.id);
    if (!p) return;
    const hs = 0.13 + p.dn * 0.26;
    const axLen = 1.1 + p.dn * 1.8;
    const axRad = Math.max(0.045, 0.038 + p.dn * 0.06);
    p.pts.forEach((q, i) => {
      const h = pointMarker(i, hs);
      h.position.set(q[0], q[1], q[2]);
      h.userData.handle = i;
      handlesG.add(h);
      const pos = V3(q[0], q[1], q[2]);
      handlesG.add(axisHandle(pos, V3(1, 0, 0), axLen, axRad, MAT.axisX, { idx: i, axis: 'x', d0: axLen, px: GIZ_AXIS_PX }));
      handlesG.add(axisHandle(pos, V3(0, 1, 0), axLen, axRad, MAT.axisY, { idx: i, axis: 'y', d0: axLen, px: GIZ_AXIS_PX }));
      handlesG.add(axisHandle(pos, V3(0, 0, 1), axLen, axRad, MAT.axisZ, { idx: i, axis: 'z', d0: axLen, px: GIZ_AXIS_PX }));
      // 双轴方块：分别同时控制 X/Y、Y/Z、Z/X 两个方向
      const pOff = axLen * 0.52, pHalf = Math.max(0.09, axLen * 0.15);
      handlesG.add(planeHandle(pos, 'xy', pOff, pHalf, { idx: i, d0: axLen, px: GIZ_AXIS_PX }));
      handlesG.add(planeHandle(pos, 'yz', pOff, pHalf, { idx: i, d0: axLen, px: GIZ_AXIS_PX }));
      handlesG.add(planeHandle(pos, 'zx', pOff, pHalf, { idx: i, d0: axLen, px: GIZ_AXIS_PX }));
    });
    scaleGizmos();
  }

  // 手柄按「屏幕像素」定尺寸：几何长度只管比例，实际大小 = 目标像素 × 该距离下每像素对应的世界尺寸。
  // 好处是近看不会膨胀成一根大棒子（之前半径 14m 时箭头足有 150px、比设备还长），
  // 远看也不会缩成抓不住的小点 —— 管道折点 / 设备 / 模型库模型共用这一套规则。
  const _gizP = new T.Vector3();
  function scaleGizmos() {
    const el = renderer.domElement;
    const hPx = Math.max(160, el.clientHeight || el.height || 900);
    // 透视投影：1 米处 1 像素对应的世界长度（与视口高度、相机 fov 相关）
    const perPxAt1m = 2 * Math.tan((camera.fov * PI / 180) / 2) / hPx;
    handlesG.children.forEach(c => {
      const gz = c.userData.gizmo, np = c.userData.nodePx;
      if (!gz && !np) return;
      const ref = gz || np;
      c.getWorldPosition(_gizP);
      const dist = Math.max(0.4, camera.position.distanceTo(_gizP));
      const s = Math.max(0.002, Math.min(60, (ref.px || GIZ_AXIS_PX) * perPxAt1m * dist / (ref.d0 || 1)));
      c.scale.setScalar(s);
      // 轴头字母：同样按像素目标反向缩放，序号/字母不跟着箭头一起被拉大
      const tagW = GIZ_TAG_PX * perPxAt1m * dist;
      c.traverse(o => {
        const tag = o.userData && o.userData.axisTag;
        if (tag) o.scale.set(tagW * tag.ratio / s, tagW / s, 1);
      });
    });
  }

  /* ---------------- 交互 ---------------- */
  const ray = new T.Raycaster();
  const ndc = new T.Vector2();
  const gp = new T.Plane(V3(0, 1, 0), 0);
  let down = null, moved = false;

  function setNDC(ev) {
    const rc = renderer.domElement.getBoundingClientRect();
    ndc.x = ((ev.clientX - rc.left) / rc.width) * 2 - 1;
    ndc.y = -((ev.clientY - rc.top) / rc.height) * 2 + 1;
    ray.setFromCamera(ndc, camera);
  }
  function groundHit(ev) {
    setNDC(ev);
    const p = new T.Vector3();
    if (!ray.ray.intersectPlane(gp, p)) return null;
    // 视角接近水平时射线几乎与地面平行，交点会飞到极远处（折点被甩出场景）；限制在合理范围内
    const maxD = Math.max(80, cam.radius * 6);
    return p.distanceTo(camera.position) > maxD ? null : p;
  }
  // 放置落点：优先让鼠标射线命中外部导入的场景模型表面（坡地/多层平台/抬高地坪都成立），
  // 直接取命中点的 x/y/z；没命中外景（空场景 / 点在平台外）就退回 y=0 平面 + 默认地面标高。
  // 与 groundAt 的区别：groundAt 需要从已知 x/z 向下打射线（支墩/入地用），这里 x/z 本身未知，
  // 必须先由鼠标射线求交才能定位，否则高差场景里平面交点会落在坡面的错误位置。
  function placeGround(ev) {
    if (ST.groundAuto !== false && ST.models.length) {
      setNDC(ev);
      const objs = ST.models.filter(m => m.group && m.group.visible).map(m => m.group);
      const hits = objs.length ? ray.intersectObjects(objs, true) : [];
      if (hits.length) return hits[0].point.clone();
    }
    return groundHit(ev);
  }

  // 射线与过 origin、沿 dir 的直线最近点参数（用于三轴手柄精确拖动）
  function axisParam(ev, origin, dir) {
    setNDC(ev);
    const ro = new T.Vector3().subVectors(ray.ray.origin, origin);
    const dv = dir.dot(ray.ray.direction);
    const den = 1 - dv * dv;
    if (Math.abs(den) < 0.0008) return null;
    const rd = ro.dot(dir), rv = ro.dot(ray.ray.direction);
    return rd + dv * ((rd * dv - rv) / den);
  }
  // 三维吸附：优先管端点，其次吸附到管身任意位置（便于从管中接支管），否则吸附网格
  function snapPt(x, z, y, excludeId) {
    const defY = y == null ? ST.defaults.y : y;
    ST._snap = null;
    if (!ST.snap) return [x, defY, z];
    const G = 0.25;
    let best = null, bd = 0.5, btype = null;
    ST.pipes.forEach(p => {
      if (!p._pl || p.id === excludeId) return;
      const pts = p._pl.pts;
      pts.forEach(v => {
        if (Math.abs(v.y - defY) > 0.8) return;
        const d = Math.hypot(v.x - x, v.z - z);
        if (d < 0.42 && (bd > 0.42 || d < bd)) { bd = d; best = [v.x, v.y, v.z]; btype = 'endpoint'; }
      });
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const abx = b.x - a.x, abz = b.z - a.z;
        const L2 = abx * abx + abz * abz;
        if (L2 < 1e-8) continue;
        let t = ((x - a.x) * abx + (z - a.z) * abz) / L2;
        t = Math.max(0, Math.min(1, t));
        const qx = a.x + abx * t, qz = a.z + abz * t, qy = a.y + (b.y - a.y) * t;
        if (Math.abs(qy - defY) > 0.8) continue;
        const d = Math.hypot(qx - x, qz - z);
        if (d < bd) { bd = d; best = [qx, qy, qz]; btype = 'edge'; }
      }
    });
    if (best) { ST._snap = { x: best[0], y: best[1], z: best[2], type: btype }; return best; }
    return [Math.round(x / G) * G, Math.round(defY / G) * G, Math.round(z / G) * G];
  }

  // 端点靠近另一根管时，松开后自动吸附到管中心线，并触发生成三通
  function snapEndpointNearPipe(p, idx) {
    if (!p || !p._pl) return false;
    if (idx !== 0 && idx !== p.pts.length - 1) return false;
    const cur = p.pts[idx];
    const pt = V3(cur[0], cur[1], cur[2]);
    let best = null, bd = 0.38;
    ST.pipes.forEach(o => {
      if (o === p || !o._pl) return;
      const n = nearestOnPath(o._pl, pt, bd);
      if (n && n.d < bd && n.s > 0.25 && n.s < o._pl.total - 0.25) {
        bd = n.d;
        best = n;
      }
    });
    if (!best) return false;
    p.pts[idx] = [best.q.x, best.q.y, best.q.z];
    return true;
  }

  // 方向吸附：按 ST.ang（90/45/15 度，0=自由），只在水平面内生效
  function angSnap(last, s) {
    const deg = ST.ang;
    if (!deg) return s;
    const dx = s[0] - last[0], dz = s[2] - last[2];
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return s;
    const step = deg * PI / 180;
    const a = Math.round(Math.atan2(dz, dx) / step) * step;
    return [last[0] + Math.cos(a) * len, s[1], last[2] + Math.sin(a) * len];
  }

  function updateSnapMark() {
    const show = ST._snap && (ST.mode === 'draw' || ST.mode === 'measure' || (down && (down.mode === 'vertex' || down.mode === 'extend' || down.mode === 'plane')));
    if (!show) { snapMark.visible = false; return; }
    snapMark.visible = true;
    snapMark.position.set(ST._snap.x, ST._snap.y + 0.08, ST._snap.z);
    snapMark.material.color.set(ST._snap.type === 'endpoint' ? 0x2ee08a : 0x37d0ff);
    snapMark.scale.setScalar(1 + Math.sin(performance.now() * 0.006) * 0.12);
  }

  function pick(ev) {
    setNDC(ev);
    const hit = ray.intersectObjects(world.children.concat(modelsG.children), true);
    for (const h of hit) {
      let o = h.object;
      while (o && !o.userData.sel) o = o.parent;
      if (o && o.userData.sel) {
        let vis = true, q = h.object;
        while (q) { if (q.visible === false) { vis = false; break; } q = q.parent; }
        if (!vis) continue;
        return Object.assign({}, o.userData.sel, { point: h.point.clone() });
      }
    }
    return null;
  }

  // 管道很细，远视角下直接射线经常点不中。先做精确拾取，没点中再按屏幕距离找最近管道。
  function pickLoose(ev) {
    const hit = pick(ev);
    if (hit) return hit;
    const rc = renderer.domElement.getBoundingClientRect();
    camera.updateMatrixWorld();
    let best = null, bd = 20; // 屏幕像素容差
    ST.pipes.forEach(p => {
      if (!p._pl || p._pl.total < 0.01) return;
      const step = Math.max(0.30, p._pl.total / 90);
      for (let s = 0; s <= p._pl.total + 1e-6; s += step) {
        const q = samplePath(p._pl, Math.min(s, p._pl.total));
        if (!q) continue;
        const v = q.p.clone().project(camera);
        if (v.z < -1 || v.z > 1) continue;
        const sx = rc.left + (v.x + 1) * 0.5 * rc.width;
        const sy = rc.top + (-v.y + 1) * 0.5 * rc.height;
        const d = Math.hypot(sx - ev.clientX, sy - ev.clientY);
        if (d < bd) { bd = d; best = { type: 'pipe', id: p.id, point: q.p.clone() }; }
      }
    });
    // 地面标线是贴地窄带，远视角射线也容易点不中：按屏幕距离兜底拾取
    ST.marks.forEach(mk => {
      if (!mk.pts || mk.pts.length < 2) return;
      for (let i = 0; i < mk.pts.length - 1; i++) {
        const a = mk.pts[i], b = mk.pts[i + 1];
        const segs = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 0.4));
        for (let k = 0; k <= segs; k++) {
          const t = k / segs;
          const p = V3(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + 0.02, a[2] + (b[2] - a[2]) * t);
          const v = p.project(camera);
          if (v.z < -1 || v.z > 1) continue;
          const sx = rc.left + (v.x + 1) * 0.5 * rc.width;
          const sy = rc.top + (-v.y + 1) * 0.5 * rc.height;
          const d = Math.hypot(sx - ev.clientX, sy - ev.clientY);
          if (d < bd) { bd = d; best = { type: 'mark', id: mk.id, point: p.clone() }; }
        }
      }
    });
    return best;
  }

  renderer.domElement.addEventListener('contextmenu', e => e.preventDefault());

  // 拖拽旋转松手后的惯性衰减：让旋转平滑停下而不是瞬间静止
  var orbitVel = { th: 0, ph: 0 };
  var orbitInertiaRaf = null;
  function stopOrbitInertia() { if (orbitInertiaRaf) { cancelAnimationFrame(orbitInertiaRaf); orbitInertiaRaf = null; } }
  function startOrbitInertia() {
    var vth = orbitVel.th, vph = orbitVel.ph;
    if (Math.abs(vth) < 0.0022 && Math.abs(vph) < 0.0022) { orbitVel.th = orbitVel.ph = 0; return; }
    function step() {
      vth *= 0.84; vph *= 0.84;
      cam.theta += vth;
      cam.phi = Math.max(cam.minPhi, Math.min(cam.maxPhi, cam.phi + vph));
      applyCam();
      if (Math.abs(vth) > 0.0002 || Math.abs(vph) > 0.0002) orbitInertiaRaf = requestAnimationFrame(step);
      else { orbitInertiaRaf = null; orbitVel.th = orbitVel.ph = 0; }
    }
    orbitInertiaRaf = requestAnimationFrame(step);
  }

  renderer.domElement.addEventListener('pointerdown', ev => {
    stopOrbitInertia();
    // 材质吸管：这一下只用来选材质，不触发选中/旋转/绘制
    if (ST.matPick) {
      ev.preventDefault();
      const got = fbxPickMaterial(ev);
      if (got) fbxSelectMaterial(got.md, got.idx);
      else hint('没点中模型部件，请点在导入的模型上（Esc 取消吸管）');
      return;
    }
    // 画管前把属性面板里残留的焦点移开，否则回车会被 INPUT/SELECT 吞掉，表现为“结束不了绘制”
    const ae = document.activeElement;
    if (ae && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName || '')) ae.blur();
    moved = false;
    down = { x: ev.clientX, y: ev.clientY, button: ev.button };
    try { renderer.domElement.setPointerCapture(ev.pointerId); } catch (err) {}
    renderer.domElement.style.cursor = 'grabbing';
    if (VIEWER) { down.mode = 'orbit'; return; }
    // Blender/Fusion 惯例：中键环绕、Shift+中键平移；右键平移保持不变
    if (ev.button === 2 || ev.button === 1) {
      down.mode = 'orbit';
      down.pan = (ev.button === 2 || ev.shiftKey);
      return;
    }
    // Alt+左键：任意工具下临时切为旋转视角；选择模式下若正按着折点框，保留 Alt+删除折点
    if (ev.button === 0 && ev.altKey) {
      let onHandle = false;
      if (ST.mode === 'select' && handlesG.children.length) {
        setNDC(ev);
        onHandle = ray.intersectObjects(handlesG.children, true).length > 0;
      }
      if (!onHandle) { down.mode = 'orbit'; return; }
    }

    if (ST.mode === 'draw') {
      // 画管时优先点取现有管道：点在主管上就直接从该点起支管，管端会自动生成三通
      const hit = pick(ev);
      let s = null;
      if (hit && hit.type === 'pipe' && hit.point) {
        const pp = ST.pipes.find(o => o.id === hit.id);
        if (pp && pp._pl) {
          const n = nearestOnPath(pp._pl, hit.point, 10);
          if (n) s = [n.q.x, n.q.y, n.q.z];
        }
      }
      if (!s) {
        const p = placeGround(ev);
        if (!p) return;
        // 管轴高度 = 该处真实地面 + 默认离地量。p.y 已是命中的绝对地面高度，
        // 不能再减 ST.groundY（那是空场景才用的默认地面，减了会把管子压进地里）。
        const axisY = p.y + ST.defaults.y;
        s = snapPt(p.x, p.z, axisY);
        if (ST.drawPts.length && !ev.shiftKey) {
          const last = ST.drawPts[ST.drawPts.length - 1];
          const s2 = angSnap(last, s); s[0] = s2[0]; s[1] = s2[1]; s[2] = s2[2];
        }
        // 画管时，点落在已有管道附近就直接吸到对方中心线，管端接上后会自动生成三通
        let near = null, nd = 0.35;
        ST.pipes.forEach(o => {
          if (!o._pl) return;
          const n = nearestOnPath(o._pl, s, nd);
          if (n && n.d < nd) { nd = n.d; near = n; }
        });
        if (near) { s[0] = near.q.x; s[1] = near.q.y; s[2] = near.q.z; }
      }
      if (ST.drawPts.length && Math.hypot(s[0] - ST.drawPts[ST.drawPts.length - 1][0], s[2] - ST.drawPts[ST.drawPts.length - 1][2]) < 0.2) return;
      ST.drawPts.push(s);
      updatePreview();
      return;
    }

    if (ST.mode === 'mark') {
      // 画标线：与画管同一套落点/网格/方向吸附，只是落在地面（保留地面标高）
      const p = placeGround(ev);
      if (!p) return;
      const s = [p.x, p.y, p.z];
      if (ST.snap) { s[0] = Math.round(s[0] / 0.25) * 0.25; s[2] = Math.round(s[2] / 0.25) * 0.25; }
      if (ST.drawPts.length && !ev.shiftKey) {
        const last = ST.drawPts[ST.drawPts.length - 1];
        const s2 = angSnap(last, s); s[0] = s2[0]; s[1] = s2[1]; s[2] = s2[2];
      }
      if (ST.drawPts.length && Math.hypot(s[0] - ST.drawPts[ST.drawPts.length - 1][0], s[2] - ST.drawPts[ST.drawPts.length - 1][2]) < 0.15) return;
      ST.drawPts.push(s);
      updatePreview();
      return;
    }

    if (ST.mode === 'measure') {
      down.mode = 'measure';
      ST._snap = null;
      const s = pick(ev);
      if (s && s.point) {
        let pt = s.point;
        if (s.type === 'pipe') {
          const pp = ST.pipes.find(o => o.id === s.id);
          if (pp && pp._pl) { const n = nearestOnPath(pp._pl, s.point, 10); if (n) pt = n.q; }
        }
        addMeasurePoint(pt);
      } else {
        const hp = groundHit(ev);
        if (!hp) return;
        const ss = snapPt(hp.x, hp.z, ST.defaults.y);
        ST._snap = null;
        addMeasurePoint(V3(ss[0], ss[1], ss[2]));
      }
      return;
    }

    if (ST.mode === 'valve' || ST.mode === 'flange' || ST.mode === 'device') {
      down.mode = 'clickPlace';
      return;
    }
    // 模型库放置模式：点一下就是落点
    if (ST.mode === 'lib') {
      down.mode = 'clickPlace';
      return;
    }

    // 选择模式：先看手柄
    const oh = handlesG.children;
    if (oh.length) {
      setNDC(ev);
      const hits = ray.intersectObjects(oh, true);
      let h = null, hCenter = null;
      for (const it of hits) {
        let o = it.object;
        while (o && o.userData.handle == null && !o.userData.extend && !o.userData.gizmo && !o.userData.devHandle && !o.userData.modelHandle) o = o.parent;
        if (!o) continue;
        // 三轴箭头根部与中心方块同点，箭头的透明拾取柱会先撞上端盖：
        // 中心方块范围内一律优先当作「地面自由拖动」，箭头中段仍可正常单轴拖。
        if (o.userData.devHandle || o.userData.modelHandle) { hCenter = o; break; }
        if (!h) h = o;
      }
      if (hCenter) h = hCenter;
      // 设备中心方块：沿地面自由拖动（改 x/z）
      if (h && h.userData.devHandle && ST.sel.type === 'device') {
        const dev = ST.devices.find(o => o.id === ST.sel.id);
        if (!dev) return;
        const g = groundHit(ev);
        if (!g) return;
        down.mode = 'devmove';
        down.dev = dev;
        down.dev0 = [dev.x, dev.z];
        down.g0 = g.clone();
        down.undoDone = false;
        hint('拖动设备：沿地面移动' + (ST.snap ? '（网格吸附）' : ''));
        return;
      }
      // 模型中心方块：沿地面自由拖动（改 x/z）
      if (h && h.userData.modelHandle && ST.sel.type === 'model') {
        const md = ST.models.find(o => o.id === ST.sel.id);
        if (!md || !md.group) return;
        const g = groundHit(ev);
        if (!g) return;
        down.mode = 'modelmove';
        down.md = md;
        down.md0 = [md.group.position.x, md.group.position.z];
        down.pos0 = [md.group.position.x, md.group.position.y, md.group.position.z];
        down.g0 = g.clone();
        down.undoDone = false;
        hint('拖动模型：沿地面移动' + (ST.snap ? '（网格吸附）' : ''));
        return;
      }
      // 三轴坐标箭头：拖动只沿该轴改变节点坐标
      if (h && h.userData.gizmo) {
        const gz = h.userData.gizmo;
        // 模型 X/Y/Z 箭头：沿单轴移动模型（Y 轴即抬高/落地）
        if (gz.model && !gz.plane && ST.sel.type === 'model') {
          const md = ST.models.find(o => o.id === ST.sel.id);
          if (!md || !md.group) return;
          const dir = gz.axis === 'x' ? V3(1, 0, 0) : gz.axis === 'y' ? V3(0, 1, 0) : V3(0, 0, 1);
          const origin = V3(gz.org[0], gz.org[1], gz.org[2]);
          const t0 = axisParam(ev, origin, dir);
          if (t0 == null) { hint('当前视角与该轴接近平行，请先转动视角再拖'); return; }
          const p0 = md.group.position;
          down.mode = 'modelaxis';
          down.md = md;
          down.axis = gz.axis;
          down.dir = dir;
          down.originV = origin;
          down.pos0 = [p0.x, p0.y, p0.z];
          down.coord0 = gz.axis === 'x' ? p0.x : gz.axis === 'y' ? p0.y : p0.z;
          down.t0 = t0;
          down.undoDone = false;
          // Shift + 拖坐标轴：复制一个同参数模型并拖动副本（FBX 无源文件句柄，不支持复制）
          down.dup = !!ev.shiftKey && !!md.lib;
          down.dupSrc = md.id;
          hint(ev.shiftKey && !md.lib
            ? 'FBX 模型不支持复制，拖动将移动原模型（Esc 取消）'
            : down.dup
              ? '按住 Shift 拖动 ' + gz.axis.toUpperCase() + ' 轴：复制一个同参数模型并移动副本（松开完成，Esc 取消）'
              : '拖动 ' + gz.axis.toUpperCase() + ' 轴移动模型（Esc 取消）');
          return;
        }
        // 设备 X/Y/Z 箭头：沿单轴移动设备（Y 轴＝整机基准标高）
        if (gz.dev && !gz.plane && ST.sel.type === 'device') {
          const dev = ST.devices.find(o => o.id === ST.sel.id);
          if (!dev) return;
          const dir = gz.axis === 'x' ? V3(1, 0, 0) : gz.axis === 'y' ? V3(0, 1, 0) : V3(0, 0, 1);
          const origin = V3(gz.org[0], gz.org[1], gz.org[2]);
          const t0 = axisParam(ev, origin, dir);
          if (t0 == null) { hint('当前视角与该轴接近平行，请先转动视角再拖'); return; }
          const d3 = [dev.x, +dev.y || 0, dev.z];
          down.mode = 'devaxis';
          down.dev = dev;
          down.axis = gz.axis;
          down.dir = dir;
          down.originV = origin;
          down.dev3 = d3;
          down.coord0 = gz.axis === 'x' ? d3[0] : gz.axis === 'y' ? d3[1] : d3[2];
          down.t0 = t0;
          down.undoDone = false;
          // Shift + 拖坐标轴：复制一个同参数设备并拖动副本
          down.dup = !!ev.shiftKey;
          down.dupSrc = dev.id;
          hint(down.dup
            ? '按住 Shift 拖动 ' + gz.axis.toUpperCase() + ' 轴：复制一个同参数设备并移动副本（松开完成，Esc 取消）'
            : '拖动 ' + gz.axis.toUpperCase() + ' 轴移动设备（Esc 取消）');
          return;
        }
        // 设备双轴方块：在该平面内同时移动设备
        if (gz.plane && gz.dev && ST.sel.type === 'device') {
          const dev = ST.devices.find(o => o.id === ST.sel.id);
          if (!dev) return;
          const cfg = PLANE_DEF[gz.plane];
          const pl = new T.Plane().setFromNormalAndCoplanarPoint(AXIS_V[cfg.n], V3(gz.org[0], gz.org[1], gz.org[2]));
          setNDC(ev);
          const hit0 = new T.Vector3();
          if (!ray.ray.intersectPlane(pl, hit0)) { hint('当前视角与该平面接近平行，请先转动视角再拖'); return; }
          down.mode = 'devplane';
          down.dev = dev;
          down.plane = pl;
          down.axes = [cfg.a, cfg.b];
          down.hit0 = hit0;
          down.dev3 = [dev.x, +dev.y || 0, dev.z];
          down.undoDone = false;
          hint('拖动 ' + gz.plane.toUpperCase() + ' 面：同时沿 ' + 'XYZ'[cfg.a] + ' / ' + 'XYZ'[cfg.b] + ' 移动设备（Esc 取消）');
          return;
        }
        // 模型双轴方块：在该平面内同时移动模型
        if (gz.plane && gz.model && ST.sel.type === 'model') {
          const md = ST.models.find(o => o.id === ST.sel.id);
          if (!md || !md.group) return;
          const cfg = PLANE_DEF[gz.plane];
          const pl = new T.Plane().setFromNormalAndCoplanarPoint(AXIS_V[cfg.n], V3(gz.org[0], gz.org[1], gz.org[2]));
          setNDC(ev);
          const hit0 = new T.Vector3();
          if (!ray.ray.intersectPlane(pl, hit0)) { hint('当前视角与该平面接近平行，请先转动视角再拖'); return; }
          down.mode = 'modelplane';
          down.md = md;
          down.plane = pl;
          down.axes = [cfg.a, cfg.b];
          down.hit0 = hit0;
          down.pos0 = md.group.position.clone();
          down.undoDone = false;
          hint('拖动 ' + gz.plane.toUpperCase() + ' 面：同时沿 ' + 'XYZ'[cfg.a] + ' / ' + 'XYZ'[cfg.b] + ' 移动模型（Esc 取消）');
          return;
        }
        // 双轴方块：拖动＝在该平面内同时改两个方向的坐标
        if (gz.plane) {
          const pipe = ST.pipes.find(o => o.id === ST.sel.id);
          if (!pipe) return;
          const cfg = PLANE_DEF[gz.plane];
          const origin = p3(pipe.pts[gz.idx]);
          const pl = new T.Plane().setFromNormalAndCoplanarPoint(AXIS_V[cfg.n], origin);
          setNDC(ev);
          const hit0 = new T.Vector3();
          if (!ray.ray.intersectPlane(pl, hit0)) { hint('当前视角与该平面接近平行，请先转动视角再拖'); return; }
          down.mode = 'plane';
          down.pipe = pipe;
          down.idx = gz.idx;
          down.plane = pl;
          down.axes = [cfg.a, cfg.b];
          down.hit0 = hit0;
          down.pts0 = pipe.pts.map(q => q.slice());
          down.undoDone = false;
          hint('拖动 ' + gz.plane.toUpperCase() + ' 面：同时沿 ' + 'XYZ'[cfg.a] + ' / ' + 'XYZ'[cfg.b] + ' 移动（Esc 取消）');
          return;
        }
        // 标线折点 X/Z 箭头：沿单轴移动（贴地，不改标高）
        if (gz.axis && !gz.model && !gz.dev && ST.sel.type === 'mark') {
          const mk = ST.marks.find(o => o.id === ST.sel.id);
          if (!mk) return;
          const dir = gz.axis === 'x' ? V3(1, 0, 0) : V3(0, 0, 1);
          const q0 = mk.pts[gz.idx];
          if (!q0) return;
          const origin = V3(q0[0], q0[1] + 0.035, q0[2]);
          const t0 = axisParam(ev, origin, dir);
          if (t0 == null) { hint('当前视角与该轴接近平行，请先转动视角再拖'); return; }
          down.mode = 'markaxis';
          down.mark = mk;
          down.idx = gz.idx;
          down.axis = gz.axis;
          down.dir = dir;
          down.originV = origin;
          down.coord0 = q0[gz.axis === 'x' ? 0 : 2];
          down.pts0 = mk.pts.map(q => q.slice());
          down.t0 = t0;
          down.undoDone = false;
          hint('拖动 ' + gz.axis.toUpperCase() + ' 轴：沿单轴移动标线折点（Esc 取消）');
          return;
        }
        const pipe = ST.pipes.find(o => o.id === ST.sel.id);
        if (!pipe) return;
        const dir = gz.axis === 'x' ? V3(1, 0, 0) : gz.axis === 'y' ? V3(0, 1, 0) : V3(0, 0, 1);
        const origin = p3(pipe.pts[gz.idx]);
        const t0 = axisParam(ev, origin, dir);
        if (t0 == null) { hint('当前视角与该轴接近平行，请先转动视角再拖'); return; }
        down.mode = 'axis';
        down.pipe = pipe;
        down.idx = gz.idx;
        down.axis = gz.axis;
        down.dir = dir;
        down.originV = origin;
        down.coord0 = pipe.pts[gz.idx][gz.axis === 'x' ? 0 : gz.axis === 'y' ? 1 : 2];
        down.pts0 = pipe.pts.map(q => q.slice());
        down.t0 = t0;
        down.undoDone = false;
        down.side = gz.idx === 0 ? 'start' : 'end';
        down.addMode = !!ev.shiftKey && (gz.idx === 0 || gz.idx === pipe.pts.length - 1);
        down.added = false;
        down.addIdx = -1;
        hint(down.addMode
          ? '按住 Shift 拖 ' + gz.axis.toUpperCase() + ' 轴：从端点沿该轴新增一段管（Esc 取消）'
          : '拖动 ' + gz.axis.toUpperCase() + ' 轴：沿单轴移动折点' + (ST.snap ? '（网格吸附）' : ''));
        return;
      }
      // Alt + 点折点框：删除该折点
      if (h && h.userData.handle != null && ev.altKey) {
        if (ST.sel.type === 'mark') {
          const mk = ST.marks.find(o => o.id === ST.sel.id);
          if (mk && mk.pts.length > 2) {
            pushUndo();
            mk.pts.splice(h.userData.handle, 1);
            rebuild(mk.id); showProps();
            hint('已删除标线折点');
          }
          return;
        }
        const pipe = ST.pipes.find(o => o.id === ST.sel.id);
        if (pipe && pipe.pts.length > 2) {
          pushUndo();
          pipe.pts.splice(h.userData.handle, 1);
          rebuild(); showProps();
          hint('已删除折点');
        }
        return;
      }
      if (h && h.userData.extend) {
        const pipe = ST.pipes.find(o => o.id === ST.sel.id);
        if (!pipe) return;
        const ex = h.userData.extend;
        const n0 = pipe.pts.length;
        down.mode = 'extend';
        down.pipe = pipe;
        down.pts0 = pipe.pts.map(q => q.slice());
        down.side = ex.end ? 'end' : 'start';
        down.idx = ex.end ? n0 - 1 : 0;
        down.origin = pipe.pts[down.idx].slice();
        down.vertical = !!ex.vertical;
        down.added = false;
        down.idx2 = -1;
        down.undoDone = false;
        down.sy = ev.clientY;
        return;
      }
      if (h) {
        const idx = h.userData.handle;
        if (ST.sel.type === 'mark') {
          const mk = ST.marks.find(o => o.id === ST.sel.id);
          if (!mk || !mk.pts[idx]) return;
          down.mode = 'markvertex';
          down.idx = idx;
          down.mark = mk;
          down.pts0 = mk.pts.map(q => q.slice());
          down.undoDone = false;
          return;
        }
        down.mode = 'vertex';
        down.idx = idx;
        down.pipe = ST.pipes.find(o => o.id === ST.sel.id);
        down.sy = ev.clientY;
        down.y0 = down.pipe ? down.pipe.pts[idx][1] : 0;
        if (down.pipe) down.pts0 = down.pipe.pts.map(q => q.slice());
        down.undoDone = false;
        return;
      }
    }
    const picked = pickLoose(ev);
    if (picked) {
      down.mode = 'maybeSelect';
      down.sel = picked;
      // 直接拖管身＝整根管平移（Alt+拖仍是转视角）：按下时先记住地面落点
      if (picked.type === 'pipe' && ST.mode === 'select' && !ev.altKey) {
        const g = groundHit(ev);
        if (g) down.g0 = g.clone();
      }
      // 直接拖标线带身＝整条标线沿地面平移
      if (picked.type === 'mark' && ST.mode === 'select' && !ev.altKey) {
        const g = groundHit(ev);
        if (g) down.g0 = g.clone();
      }
    }
    else { down.mode = 'orbit'; }
  });

  renderer.domElement.addEventListener('pointermove', ev => {
    if (down) {
      const dx = ev.clientX - down.x, dy = ev.clientY - down.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
    }
    // 光标反馈：手柄＝move，其余可旋转区域＝grab，工具模式＝十字准星
    if (!down) {
      if (ST.mode === 'lib') renderer.domElement.style.cursor = 'copy';
      else if (ST.mode !== 'select') renderer.domElement.style.cursor = 'crosshair';
      else if (handlesG.children.length) {
        setNDC(ev);
        const hh = ray.intersectObjects(handlesG.children, true);
        renderer.domElement.style.cursor = hh.length ? 'move' : 'grab';
      } else renderer.domElement.style.cursor = 'grab';
    }
    // 模型库放置：幽灵跟着鼠标在地面上走
    if (ST.mode === 'lib' && libGhost && !down) libGhostFollow(ev);
    // 按住管身直接拖＝整根管平移（不用先点「整体移动」；Alt 或 Shift+拖 仍是转视角/平移视角）
    if (down && down.mode === 'maybeSelect' && moved && down.g0 && down.sel && down.sel.type === 'pipe' && !ev.altKey && !ev.shiftKey) {
      const pipe = ST.pipes.find(o => o.id === down.sel.id);
      if (pipe) {
        ST.sel = { type: 'pipe', id: pipe.id };
        down.mode = 'pipemove';
        down.pipe = pipe;
        down.pts0 = pipe.pts.map(q => q.slice());
        down.undoDone = false;
        drawHandles(); updateSelBox();
      }
    }
    // 按住标线带身拖动＝整条标线沿地面平移
    if (down && down.mode === 'maybeSelect' && moved && down.g0 && down.sel && down.sel.type === 'mark' && !ev.altKey && !ev.shiftKey) {
      const mk = ST.marks.find(o => o.id === down.sel.id);
      if (mk) {
        ST.sel = { type: 'mark', id: mk.id };
        down.mode = 'markmove';
        down.mark = mk;
        down.pts0 = mk.pts.map(q => q.slice());
        down.undoDone = false;
        drawHandles(); updateSelBox();
      }
    }
    // 选择模式下点在模型上是 maybeSelect（单击选中），拖过阈值就转为旋转——
    // 这样空白处与模型上的左键拖拽行为一致，锚点仍是固定原点。
    if (down && (down.mode === 'orbit' || (down.mode === 'maybeSelect' && moved)) && (ev.buttons & 7)) {
      // 手动拖拽接管：停掉缩放阻尼/缓动/俯冲/惯性/自动旋转，避免多处同时写 cam
      cancelCamAnim();
      // 展示端：用户一旦真正拖动视角，就记下"等待期已被用户操作"，
      // 后续站点就绪时不再把镜头拽回配置机位、不再自动俯冲
      if (VIEWER) { PF.markUserMoved(); if (PF.clearViewBtns) PF.clearViewBtns(); }
      const dx = ev.clientX - down.x, dy = ev.clientY - down.y;
      // 平移：右键、Shift+左键/中键；中键单独按下为环绕
      if (down.pan || ev.shiftKey || (ev.buttons & 2)) {
        // 屏幕空间平移：用相机自身右/上轴，场景跟手指走相同像素数。
        // 旧实现 right 用视线叉世界 Y（方向反了），up 用世界 Y（顶视时几乎不动），
        // k 也只是 radius 的经验系数，导致不跟手、单方向失效。
        zoomDamp = null;
        const right = V3(1, 0, 0).applyQuaternion(camera.quaternion);
        const up = V3(0, 1, 0).applyQuaternion(camera.quaternion);
        const h = renderer.domElement.clientHeight || app.clientHeight || 800;
        const k = 2 * cam.radius * Math.tan(camera.fov * Math.PI / 360) / h;
        cam.target.addScaledVector(right, -dx * k).addScaledVector(up, dy * k);
      } else {
        // 固定锚点旋转：只改 theta/phi，cam.target 不动，锚点始终是场景原点
        // 降低灵敏度：跟手但不致于轻微移动就转过一大截
        const dth = -dx * 0.0032;
        const dph = -dy * 0.0022;
        cam.theta += dth;
        cam.phi = Math.max(cam.minPhi, Math.min(cam.maxPhi, cam.phi + dph));
        // 平滑记录拖拽角速度（供松手后惯性衰减使用）
        orbitVel.th = orbitVel.th * 0.5 + dth * 0.5;
        orbitVel.ph = orbitVel.ph * 0.5 + dph * 0.5;
      }
      down.x = ev.clientX; down.y = ev.clientY;
      applyCam();
      return;
    }
    // 设备：沿单轴（X/Y/Z）、沿双轴平面、或沿地面自由移动
    if (down && (down.mode === 'devaxis' || down.mode === 'devmove' || down.mode === 'devplane') && down.dev) {
      if (!moved) return;
      dragBeginUndo();
      // Shift + 拖坐标轴：先生成一份同参数副本并选中它，后续移动只作用于副本（原件原地不动）
      if (down.dup && !down.dupMade) {
        const src = down.dev;
        const nd = JSON.parse(JSON.stringify(src));
        nd.id = nid();
        ST.devices.push(nd);
        down.dev = nd;
        down.dupMade = true;
        ST.sel = { type: 'device', id: nd.id };
        rebuild(); showProps();
        hint('已复制设备：拖动 ' + down.axis.toUpperCase() + ' 轴移动副本（松开完成，Esc 取消）');
      }
      const d0 = down.dev3 || [down.dev.x, +down.dev.y || 0, down.dev.z];
      const dev0xz = down.dev0 || [d0[0], d0[2]];
      let nx = d0[0], ny = d0[1], nz = d0[2];
      if (down.mode === 'devaxis') {
        const t = axisParam(ev, down.originV, down.dir);
        if (t == null) return;
        let v = down.coord0 + (t - down.t0);
        const G = down.axis === 'y' ? (ST.snap ? 0.05 : 0) : (ST.snap ? 0.25 : 0);
        if (G) v = Math.round(v / G) * G;
        if (down.axis === 'x') nx = v;
        else if (down.axis === 'y') ny = Math.max(0, v);
        else nz = v;
      } else if (down.mode === 'devplane') {
        setNDC(ev);
        const cur = new T.Vector3();
        if (!ray.ray.intersectPlane(down.plane, cur)) return;
        const dvp = cur.sub(down.hit0);
        const comp = [dvp.x, dvp.y, dvp.z];
        const arr = [nx, ny, nz];
        down.axes.forEach(k => {
          let v = arr[k] + comp[k];
          const G = k === 1 ? (ST.snap ? 0.05 : 0) : (ST.snap ? 0.25 : 0);
          if (G) v = Math.round(v / G) * G;
          if (k === 1) v = Math.max(0, v);
          arr[k] = v;
        });
        nx = arr[0]; ny = arr[1]; nz = arr[2];
      } else {
        const g = groundHit(ev);
        if (!g) return;
        nx = dev0xz[0] + (g.x - down.g0.x);
        nz = dev0xz[1] + (g.z - down.g0.z);
        if (ST.snap) { nx = Math.round(nx / 0.25) * 0.25; nz = Math.round(nz / 0.25) * 0.25; }
      }
      down.dev.x = nx; down.dev.z = nz;
      if (ny !== 0 || down.dev.y != null) down.dev.y = ny;
      // 拖动设备时只平移现有组，松手后再全量重建，避免每帧重建整个站场
      const dg = world.children.find(c => c.userData.sel && c.userData.sel.type === 'device' && c.userData.sel.id === down.dev.id);
      if (dg) {
        if (!down.grp0) down.grp0 = dg.position.clone();
        dg.position.copy(down.grp0).add(new T.Vector3(nx - d0[0], ny - d0[1], nz - d0[2]));
        drawHandles();
        updateSelBox();
      } else scheduleRebuild();
      hint('移动设备：X ' + nx.toFixed(2) + ' / Y ' + ny.toFixed(2) + ' / Z ' + nz.toFixed(2) + '（松开完成）');
      return;
    }
    // 模型：拖黄色方块沿地面移动，或拖红 X / 绿 Y / 蓝 Z 箭头单轴移动
    // 模型双轴方块：在固定平面内同时移动两个方向
    if (down && down.mode === 'modelplane' && down.md && down.md.group) {
      if (!moved) return;
      dragBeginUndo();
      setNDC(ev);
      const cur = new T.Vector3();
      if (!ray.ray.intersectPlane(down.plane, cur)) return;
      const dv = cur.sub(down.hit0);
      const comp = [dv.x, dv.y, dv.z];
      const p = down.pos0.clone();
      down.axes.forEach(k => {
        let v = [p.x, p.y, p.z][k] + comp[k];
        const G = ST.snap ? (k === 1 ? 0.05 : 0.25) : 0;
        if (G) v = Math.round(v / G) * G;
        if (k === 1) v = Math.max(0, v);
        if (k === 0) p.x = v; else if (k === 1) p.y = v; else p.z = v;
      });
      down.md.group.position.copy(p);
      down.md.group.updateMatrixWorld(true);
      drawHandles(); updateSelBox();
      hint('移动模型：X ' + p.x.toFixed(2) + ' / Y ' + p.y.toFixed(2) + ' / Z ' + p.z.toFixed(2) + '（松开完成）');
      return;
    }
    if (down && (down.mode === 'modelaxis' || down.mode === 'modelmove') && down.md && down.md.group) {
      if (!moved) return;
      dragBeginUndo();
      // Shift + 拖坐标轴：复制一个同参数模型库模型并移动副本
      if (down.dup && !down.dupMade) {
        const src = down.md, pos = src.group.position.clone();
        const nm = src.lib ? libAddModel(src.lib, { x: pos.x, z: pos.z, undo: false, sel: false, quiet: true, ground: false }) : null;
        if (nm) {
          nm.rotX = src.rotX; nm.rotY = src.rotY; nm.rotZ = src.rotZ;
          nm.scale = src.scale; nm.doubleSide = src.doubleSide;
          nm.matTune = src.matTune ? JSON.parse(JSON.stringify(src.matTune)) : null;
          fbxApplyTransform(nm); fbxApplyFlags(nm); fbxApplyMatTune(nm);
          nm.group.position.copy(pos);
          nm.group.updateMatrixWorld(true);
          down.md = nm;
          down.dupMade = true;
          ST.sel = { type: 'model', id: nm.id };
          drawHandles(); updateSelBox(); showProps();
          hint('已复制模型：拖动 ' + down.axis.toUpperCase() + ' 轴移动副本（松开完成，Esc 取消）');
        } else {
          down.dup = false;
        }
      }
      const p = down.md.group.position;
      if (down.mode === 'modelaxis') {
        const t = axisParam(ev, down.originV, down.dir);
        if (t == null) return;
        let v = down.coord0 + (t - down.t0);
        const G = ST.snap ? (down.axis === 'y' ? 0.05 : 0.25) : 0;
        if (G) v = Math.round(v / G) * G;
        if (down.axis === 'x') p.x = v;
        else if (down.axis === 'y') p.y = v;
        else p.z = v;
      } else {
        const g = groundHit(ev);
        if (!g) return;
        let nx = down.md0[0] + (g.x - down.g0.x);
        let nz = down.md0[1] + (g.z - down.g0.z);
        if (ST.snap) { nx = Math.round(nx / 0.25) * 0.25; nz = Math.round(nz / 0.25) * 0.25; }
        p.x = nx; p.z = nz;
      }
      down.md.group.updateMatrixWorld(true);
      drawHandles();
      updateSelBox();
      hint('移动模型：X ' + p.x.toFixed(2) + ' / Y ' + p.y.toFixed(2) + ' / Z ' + p.z.toFixed(2) + '（松开完成）');
      return;
    }
    // 标线：整条沿地面平移
    if (down && down.mode === 'markmove' && down.mark) {
      if (!moved) return;
      dragBeginUndo();
      const g = groundHit(ev);
      if (!g) return;
      let dx = g.x - down.g0.x, dz = g.z - down.g0.z;
      if (ST.snap) { dx = Math.round(dx / 0.25) * 0.25; dz = Math.round(dz / 0.25) * 0.25; }
      down.mark.pts = down.pts0.map(q => [q[0] + dx, q[1], q[2] + dz]);
      scheduleRebuild(down.mark.id);
      hint('整体移动标线：ΔX ' + dx.toFixed(2) + ' / ΔZ ' + dz.toFixed(2) + ' m（Esc 取消）');
      return;
    }
    // 标线折点：沿单轴箭头移动
    if (down && down.mode === 'markaxis' && down.mark) {
      if (!moved) return;
      dragBeginUndo();
      const t = axisParam(ev, down.originV, down.dir);
      if (t == null) return;
      const k = down.axis === 'x' ? 0 : 2;
      let v = down.coord0 + (t - down.t0);
      if (ST.snap) v = Math.round(v / 0.25) * 0.25;
      down.mark.pts[down.idx][k] = v;
      scheduleRebuild(down.mark.id);
      hint('沿 ' + down.axis.toUpperCase() + ' 移动标线折点：' + v.toFixed(2) + ' m（松开完成）');
      return;
    }
    // 标线折点：在地面自由拖动（方向吸附与画标线一致）
    if (down && down.mode === 'markvertex' && down.mark) {
      if (!moved) return;
      dragBeginUndo();
      const p = placeGround(ev);
      if (!p) return;
      let q = [p.x, p.y, p.z];
      if (ST.snap) { q[0] = Math.round(q[0] / 0.25) * 0.25; q[2] = Math.round(q[2] / 0.25) * 0.25; }
      if (!ev.shiftKey) {
        const ref = down.idx > 0 ? down.mark.pts[down.idx - 1] : down.mark.pts[1];
        if (ref) { const s2 = angSnap(ref, q); q = [s2[0], q[1], s2[2]]; }
      }
      down.mark.pts[down.idx] = q;
      scheduleRebuild(down.mark.id);
      return;
    }
    // 整管平移：所有折点同步加同一个 X/Z 位移
    if (down && down.mode === 'pipemove' && down.pipe) {
      if (!moved) return;
      dragBeginUndo();
      const g = groundHit(ev);
      if (!g) return;
      let dx = g.x - down.g0.x, dz = g.z - down.g0.z;
      if (ST.snap) { dx = Math.round(dx / 0.25) * 0.25; dz = Math.round(dz / 0.25) * 0.25; }
      down.pipe.pts = down.pts0.map(q => [q[0] + dx, q[1], q[2] + dz]);
      scheduleRebuild(down.pipe.id);
      hint('整体移动：ΔX ' + dx.toFixed(2) + ' / ΔZ ' + dz.toFixed(2) + ' m（Esc 取消）');
      return;
    }
    // 双轴方块拖动：在固定平面内同时改两个方向坐标
    if (down && down.mode === 'plane' && down.pipe) {
      if (!moved) return;
      dragBeginUndo();
      setNDC(ev);
      const cur = new T.Vector3();
      if (!ray.ray.intersectPlane(down.plane, cur)) return;
      const dv = cur.sub(down.hit0);
      const comp = [dv.x, dv.y, dv.z];
      const q = down.pts0[down.idx].slice();
      down.axes.forEach(k => {
        let v = q[k] + comp[k];
        const G = ST.snap ? (k === 1 ? 0.05 : 0.25) : 0;
        if (G) v = Math.round(v / G) * G;
        if (k === 1) v = Math.max(0.15, v);
        q[k] = v;
      });
      down.pipe.pts[down.idx] = q;
      scheduleRebuild(down.pipe.id);
      hint('同时移动 ' + 'XYZ'[down.axes[0]] + ' / ' + 'XYZ'[down.axes[1]] + '：'
        + q[down.axes[0]].toFixed(2) + ' / ' + q[down.axes[1]].toFixed(2) + ' m（松开完成）');
      return;
    }
    if (down && down.mode === 'axis' && down.pipe) {
      if (!moved) return;
      dragBeginUndo();
      const t = axisParam(ev, down.originV, down.dir);
      if (t == null) return;
      const k = down.axis === 'x' ? 0 : down.axis === 'y' ? 1 : 2;
      let v = down.coord0 + (t - down.t0);
      const G = ST.snap ? (down.axis === 'y' ? 0.05 : 0.25) : 0;
      if (G) v = Math.round(v / G) * G;
      if (down.axis === 'y') v = Math.max(0.15, v);
      if (down.addMode) {
        // Shift + 拖端点坐标箭头：原端点不动，沿该轴长出新管段
        const q = [down.originV.x, down.originV.y, down.originV.z];
        q[k] = v;
        if (!down.added) {
          down.added = true;
          if (down.side === 'end') { down.pipe.pts.push(q); down.addIdx = down.pipe.pts.length - 1; }
          else { down.pipe.pts.unshift(q); down.addIdx = 0; }
        } else {
          down.pipe.pts[down.addIdx] = q;
        }
        const seg = Math.hypot(q[0] - down.originV.x, q[1] - down.originV.y, q[2] - down.originV.z);
        scheduleRebuild(down.pipe.id);
        hint('加管：沿 ' + down.axis.toUpperCase() + ' 延伸 ' + seg.toFixed(2) + ' m（松开完成，Esc 取消）');
        return;
      }
      down.pipe.pts[down.idx][k] = v;
      scheduleRebuild(down.pipe.id);
      hint('沿 ' + down.axis.toUpperCase() + ' 移动：' + v.toFixed(2) + ' m（松开完成）');
      return;
    }
    if (down && down.mode === 'vertex' && down.pipe) {
      if (!moved) return;
      dragBeginUndo();
      const cur = down.pipe.pts[down.idx];
      if (ev.shiftKey) {
        // Shift + 上下拖动：调整折点标高（做立管/U 形过桥）
        const dy = (down.sy - ev.clientY) * cam.radius * 0.0022;
        down.pipe.pts[down.idx] = [cur[0], Math.max(0.15, Math.round((down.y0 + dy) / 0.05) * 0.05), cur[2]];
      } else {
        const p = groundHit(ev);
        if (!p) return;
        const s = snapPt(p.x, p.z, cur[1]);
        let q = [s[0], Math.abs(s[1] - cur[1]) < 0.3 ? s[1] : cur[1], s[2]];
        if (!ST._snap) {
          // 与画管一致：未吸附到其他管线时，按方向吸附约束到相邻折点
          const ref = down.idx > 0 ? down.pipe.pts[down.idx - 1] : down.pipe.pts[1];
          if (ref) { const s2 = angSnap(ref, q); q = [s2[0], q[1], s2[2]]; }
        }
        down.pipe.pts[down.idx] = q;
      }
      scheduleRebuild(down.pipe.id);
      return;
    }
    if (down && down.mode === 'extend' && down.pipe) {
      if (!moved) return;
      dragBeginUndo();
      const pipe = down.pipe, o = down.origin;
      const add = ev.shiftKey;
      const ep = pipe.pts[down.idx];
      let q;
      if (down.vertical) {
        // 绿色向上手柄：拖动改端点标高，Shift 时立起新折点（立管）
        const dy = (down.sy - ev.clientY) * cam.radius * 0.0022;
        q = [o[0], Math.max(0.15, Math.round((o[1] + dy) / 0.05) * 0.05), o[2]];
      } else {
        const hp = groundHit(ev);
        if (!hp) return;
        const s = snapPt(hp.x, hp.z, o[1], pipe.id);
        // 加管时以当前端点为参照；移动端点时以相邻折点为参照，保持方向吸附
        let ref = ep;
        if (!add) {
          const n = pipe.pts.length;
          ref = down.side === 'end' ? pipe.pts[n - 2] : pipe.pts[1];
        }
        const s2 = angSnap(ref, s);
        q = [s2[0], o[1], s2[2]];
      }
      if (add) {
        extendAdd();
        pipe.pts[down.idx2] = q;
        hint(down.vertical
          ? '立管标高 ' + q[1].toFixed(2) + ' m（松开完成）'
          : '加管：新段 ' + Math.hypot(q[0] - o[0], q[2] - o[2]).toFixed(2) + ' m（松开完成）');
      } else {
        extendRemove();
        pipe.pts[down.idx] = q;
        hint(down.vertical
          ? '移动端点标高 ' + q[1].toFixed(2) + ' m（按住 Shift 立管）'
          : '移动端点：' + Math.hypot(q[0] - o[0], q[2] - o[2]).toFixed(2) + ' m（按住 Shift 加管）');
      }
      scheduleRebuild(pipe.id);
      return;
    }
    if (ST.mode === 'draw' && ST.drawPts.length) {
      const p = placeGround(ev);
      if (p) {
        const axisY = p.y + ST.defaults.y;
        const s = snapPt(p.x, p.z, axisY);
        const last = ST.drawPts[ST.drawPts.length - 1];
        const s2 = ev.shiftKey ? s : angSnap(last, s); s[0] = s2[0]; s[1] = s2[1]; s[2] = s2[2];
        previewTo(s);
        const pos = document.getElementById('hint');
        const ss = ST.drawPts[ST.drawPts.length - 1];
        const L = Math.hypot(s[0] - ss[0], s[2] - ss[2]);
        const az = (Math.atan2(s[2] - ss[2], s[0] - ss[0]) * 180 / Math.PI + 360) % 360;
        pos.textContent = `画管中：本段 ${L.toFixed(2)} m · 方位 ${az.toFixed(0)}°（双击结束）`;
      }
    }
    if (ST.mode === 'mark' && ST.drawPts.length) {
      const p = placeGround(ev);
      if (p) {
        const s = [p.x, p.y, p.z];
        if (ST.snap) { s[0] = Math.round(s[0] / 0.25) * 0.25; s[2] = Math.round(s[2] / 0.25) * 0.25; }
        const last = ST.drawPts[ST.drawPts.length - 1];
        const s2 = ev.shiftKey ? s : angSnap(last, s);
        s[0] = s2[0]; s[1] = s2[1]; s[2] = s2[2];
        previewTo(s);
        const L = Math.hypot(s[0] - last[0], s[2] - last[2]);
        const az = (Math.atan2(s[2] - last[2], s[0] - last[0]) * 180 / Math.PI + 360) % 360;
        el('hint').textContent = `画标线中：本段 ${L.toFixed(2)} m · 方位 ${az.toFixed(0)}°（双击结束）`;
      }
    }
  });

  renderer.domElement.addEventListener('pointerup', ev => {
    if (!down) return;
    const st = down;
    const mode = down.mode;
    down = null;
    renderer.domElement.style.cursor = ST.mode === 'select' ? 'grab' : 'crosshair';
    if (VIEWER) { if (mode === 'orbit') startOrbitInertia(); return; }
    if (mode === 'devaxis' || mode === 'devmove') {
      rebuild(); showProps();
      if (moved && st.dev) hint((st.dupMade ? '已复制设备并移动：X ' : '设备已移动：X ')
        + st.dev.x.toFixed(2) + ' / Z ' + st.dev.z.toFixed(2) + '（Ctrl+Z 撤销）');
      return;
    }
    if (mode === 'modelaxis' || mode === 'modelmove' || mode === 'modelplane') {
      if (st.dupMade) refreshList();
      drawHandles(); updateSelBox(); showProps(); scheduleAutosave();
      if (moved && st.md && st.md.group) {
        const p = st.md.group.position;
        hint((st.dupMade ? '已复制模型并移动：X ' : '模型已移动：X ')
          + p.x.toFixed(2) + ' / Y ' + p.y.toFixed(2) + ' / Z ' + p.z.toFixed(2) + '（Ctrl+Z 撤销）');
      }
      return;
    }
    if (mode === 'axis') {
      let addCancelled = false;
      if (st.addMode && st.added && st.pipe && st.addIdx >= 0) {
        const q = st.pipe.pts[st.addIdx];
        const d = q ? Math.hypot(q[0] - st.originV.x, q[1] - st.originV.y, q[2] - st.originV.z) : 0;
        if (!q || d < 0.15) {
          st.pipe.pts.splice(st.addIdx, 1);
          st.added = false; addCancelled = true;
          if (st.undoPushed) { undoStack.pop(); st.undoPushed = false; }
        }
      }
      let snapped = false;
      if (st.pipe && moved && !addCancelled) {
        snapped = snapEndpointNearPipe(st.pipe, st.addMode ? st.addIdx : st.idx);
      }
      if (st.pipe) {
        tidyPipe(st.pipe);
        if (!validPipe(st.pipe)) { st.pipe.pts = st.pts0 || st.pipe.pts; hint('管段过短，已还原'); }
      }
      rebuild(st.pipe ? st.pipe.id : null); showProps();
      if (addCancelled) hint('加管太短，已取消');
      else if (snapped) hint('端点已靠近主管，已自动吸附并直接连接');
      else if (st.addMode && st.added) hint('已新增管段（Ctrl+Z 撤销）');
      else if (moved) {
        const q = st.pipe && st.pipe.pts[st.idx];
        hint(q ? '折点已移动：X ' + q[0].toFixed(2) + ' / Y ' + q[1].toFixed(2) + ' / Z ' + q[2].toFixed(2) + '（Ctrl+Z 撤销）' : '折点已移动（Ctrl+Z 撤销）');
      }
    }
    if (mode === 'pipemove') {
      if (st.pipe) {
        tidyPipe(st.pipe);
        if (!validPipe(st.pipe)) st.pipe.pts = st.pts0;
      }
      rebuild(st.pipe ? st.pipe.id : null); showProps();
      if (moved) hint('整根管已移动（Ctrl+Z 撤销）');
    }
    if (mode === 'plane') {
      const snapped = st.pipe && moved ? snapEndpointNearPipe(st.pipe, st.idx) : false;
      if (st.pipe && st.undoDone) {
        tidyPipe(st.pipe);
        if (!validPipe(st.pipe)) { st.pipe.pts = st.pts0; hint('管段过短，已还原'); }
      }
      rebuild(st.pipe ? st.pipe.id : null); showProps();
      if (snapped) hint('端点已靠近主管，已自动吸附并直接连接');
      else if (moved && st.pipe) {
        const q = st.pipe.pts[st.idx];
        hint('折点已移动：X ' + q[0].toFixed(2) + ' / Y ' + q[1].toFixed(2) + ' / Z ' + q[2].toFixed(2) + '（Ctrl+Z 撤销）');
      }
    }
    if (mode === 'vertex') {
      const snapped = st.pipe && moved ? snapEndpointNearPipe(st.pipe, st.idx) : false;
      if (st.pipe && st.undoDone) {
        tidyPipe(st.pipe);
        if (!validPipe(st.pipe)) { st.pipe.pts = st.pts0; hint('管段过短，已还原'); }
      }
      rebuild(st.pipe ? st.pipe.id : null); showProps();
      if (snapped) hint('端点已靠近主管，已自动吸附并直接连接');
    }
    if (mode === 'extend') {
      const p = st.pipe;
      let reverted = false, snapped = false;
      if (p) {
        if (st.added) {
          const q = p.pts[st.idx2];
          const base = st.addBase || st.origin;
          if (!q || Math.hypot(q[0] - base[0], q[1] - base[1], q[2] - base[2]) < 0.08) {
            if (st.side === 'end') p.pts.pop(); else p.pts.shift();
            st.added = false;
          }
        }
        if (moved) snapped = snapEndpointNearPipe(p, st.added ? st.idx2 : st.idx);
        tidyPipe(p);
        if (!validPipe(p)) { p.pts = st.pts0; reverted = true; hint('管段过短，已还原'); }
      }
      rebuild(p ? p.id : null); showProps();
      if (snapped) hint('端点已靠近主管，已自动吸附并直接连接');
      else if (moved && !reverted && p) hint(st.added ? '已加管；拖箭头＝移动端点，按住 Shift 再拖＝加管' : '已移动端点；按住 Shift 拖箭头＝加管/转弯');
    }
    if (mode === 'markvertex' || mode === 'markaxis') {
      if (st.mark && st.undoDone) {
        // 清理拖动后重合的折点（标线至少保留 2 个点）
        const pts = st.mark.pts;
        for (let i = pts.length - 2; i >= 0 && pts.length > 2; i--) {
          if (Math.hypot(pts[i][0] - pts[i + 1][0], pts[i][2] - pts[i + 1][2]) < 0.05) pts.splice(i + 1, 1);
        }
      }
      rebuild(st.mark ? st.mark.id : null); showProps();
      if (moved && st.mark && st.mark.pts[st.idx]) {
        const q = st.mark.pts[st.idx];
        hint('标线折点已移动：X ' + q[0].toFixed(2) + ' / Z ' + q[2].toFixed(2) + '（Ctrl+Z 撤销）');
      }
    }
    if (mode === 'markmove') {
      rebuild(st.mark ? st.mark.id : null); showProps();
      if (moved) hint('标线已整体移动（Ctrl+Z 撤销）');
    }
    if (mode === 'maybeSelect' && !moved) {
      const s = pickLoose(ev);
      if (s) setSel({ type: s.type, id: s.id });
    }
    if (mode === 'orbit' && !moved && ev.button === 0) {
      ST.sel = null; rebuild(); showProps();
    }
    if (mode === 'clickPlace' && !moved) {
      if (ST.mode === 'valve') {
        const s = pickLoose(ev);
        if (s && s.type === 'pipe') placeValve(s.id, ev, s.point);
        else hint('请点在管道上放置阀门');
      } else if (ST.mode === 'flange') {
        const s = pickLoose(ev);
        if (s && s.type === 'pipe') placeFlange(s.id, ev, s.point);
        else if (s && s.type === 'flange') { setSel({ type: 'flange', id: s.id }); hint('已选中法兰，可在右侧调位置/形式'); }
        else hint('请点在管道上放置法兰');
      } else if (ST.mode === 'device') {
        const p = placeGround(ev);
        if (p) {
          const q = snapPt(p.x, p.z, p.y);
          pushUndo();
          // 设备几何按地面烘焙、组整体上抬 d.y：落到该处真实地面上
          const dev = { id: nid(), kind: ST.deviceKind, x: q[0], z: q[2], y: p.y, dn: 0.7, h: ST.deviceKind === 'vent' ? 4.2 : 2.4, len: 2.8 };
          if (ST.deviceKind === 'ladder') {
            delete dev.dn; delete dev.len;
            Object.assign(dev, ladderDefaultsObj());
          }
          ST.devices.push(dev);
          ST.sel = { type: 'device', id: ST.devices[ST.devices.length - 1].id };
          rebuild(); showProps();
          hint('设备已放置，可在右侧属性卡调整尺寸');
        }
      } else if (ST.mode === 'lib') {
        const p = placeGround(ev);
        if (p) libPlaceAt(p.x, p.z, p.y);
      }
    }
  });

  renderer.domElement.addEventListener('pointercancel', () => { if (down) cancelDrag(); else down = null; });
  renderer.domElement.addEventListener('pointerleave', () => {
    ST._snap = null;
    if (!down && ST.mode !== 'lib') renderer.domElement.style.cursor = '';
  });

  // 滚轮缩放：以当前视点原点（cam.target）为固定锚点，只改变相机距离。
  // 不按鼠标位置平移 target，避免锚点漂移；阻尼逼近保证连续滚动平滑、无反向。
  var zoomDamp = null;   // {radius} 目标半径；null 表示无待逼近
  var ZOOM_FACTOR = 0.2; // 每帧逼近比例（指数阻尼）
  // 在渲染循环里推进缩放阻尼；锚点 cam.target 始终不变
  function stepZoomDamp() {
    if (!zoomDamp) return;
    cam.radius += (zoomDamp.radius - cam.radius) * ZOOM_FACTOR;
    if (Math.abs(cam.radius - zoomDamp.radius) < 0.05) {
      cam.radius = zoomDamp.radius;
      zoomDamp = null;              // 到位后释放，避免持续微调
    }
    applyCam();
  }
  renderer.domElement.addEventListener('wheel', ev => {
    ev.preventDefault();
    if (VIEWER) { pfPreview.userMoved = true; pfView.userMoved = true; pfView.autoAdvance = false; pfView.advancing = false; clearTimeout(applyStationView._dv); }
    // Shift+滚轮＝平移（Blender 4.2 惯例）：左右横滚横向平移，滚轮上下沿屏幕上方向平移。
    // 独立分支，不触碰 zoomDamp，普通滚轮的固定原点缩放行为完全不变。
    if (ev.shiftKey && !VIEWER) {
      stopGlide(); stopOrbitInertia();
      if (diveAnim) { cancelAnimationFrame(diveAnim); diveAnim = null; }
      zoomDamp = null;
      const h = renderer.domElement.clientHeight || app.clientHeight || 800;
      const k = 2 * cam.radius * Math.tan(camera.fov * Math.PI / 360) / h;
      const right = V3(1, 0, 0).applyQuaternion(camera.quaternion);
      const up = V3(0, 1, 0).applyQuaternion(camera.quaternion);
      // 与拖拽方向一致：向下滚＝场景向下，向右滚＝场景向右
      cam.target.addScaledVector(right, -(ev.deltaX || 0) * k).addScaledVector(up, ev.deltaY * k);
      applyCam();
      return;
    }
    // 停掉俯冲/视角缓动/自动旋转/拖拽惯性，但保留 zoomDamp 作为连续滚动基准
    stopGlide();
    if (diveAnim) { cancelAnimationFrame(diveAnim); diveAnim = null; }
    stopOrbitInertia();
    if (PF._spinStopper) PF._spinStopper();
    // 固定原点缩放：只更新目标半径，完全不写 cam.target；站点相机可配置缩放上下限（未配置时为 2.2 / 180）
    var baseR = zoomDamp ? zoomDamp.radius : cam.radius;
    var loR = cam.minRadius != null ? cam.minRadius : 2.2;
    var hiR = cam.maxRadius != null ? cam.maxRadius : 180;
    var goalR = Math.max(loR, Math.min(hiR, baseR * (ev.deltaY > 0 ? 1.12 : 0.89)));
    zoomDamp = { radius: goalR };
  }, { passive: false });

  // 双击结束画管 / 画标线；选择模式下双击标线插入折点
  renderer.domElement.addEventListener('dblclick', ev => {
    if (ST.mode === 'draw' || ST.mode === 'mark') { finishDraw(); return; }
    if (ST.mode !== 'select') return;
    const s = pick(ev);
    if (s && s.type === 'mark') {
      const mk = ST.marks.find(o => o.id === s.id);
      if (!mk || mk.pts.length < 2) return;
      let bi = -1, bt = 0, bd = 1e9;
      for (let i = 0; i < mk.pts.length - 1; i++) {
        const a = mk.pts[i], b = mk.pts[i + 1];
        const abx = b[0] - a[0], abz = b[2] - a[2];
        const L2 = abx * abx + abz * abz;
        if (L2 < 1e-6) continue;
        let t = ((s.point.x - a[0]) * abx + (s.point.z - a[2]) * abz) / L2;
        t = Math.max(0.04, Math.min(0.96, t));
        const qx = a[0] + abx * t, qz = a[2] + abz * t;
        const d = Math.hypot(s.point.x - qx, s.point.z - qz);
        if (d < bd) { bd = d; bi = i; bt = t; }
      }
      if (bi < 0 || bd > Math.max(0.35, (mk.w || 0.15) * 2.2)) return;
      const a = mk.pts[bi], b = mk.pts[bi + 1];
      pushUndo();
      mk.pts.splice(bi + 1, 0, [a[0] + (b[0] - a[0]) * bt, a[1] + (b[1] - a[1]) * bt, a[2] + (b[2] - a[2]) * bt]);
      ST.sel = { type: 'mark', id: mk.id };
      rebuild(); showProps();
      hint('已插入标线折点：拖动折点框即可改走向');
      return;
    }
    if (!s || s.type !== 'pipe') return;
    const pipe = ST.pipes.find(o => o.id === s.id);
    if (!pipe || !pipe._pl || pipe.pts.length < 2) return;
    let bi = -1, bt = 0, bd = 1e9;
    for (let i = 0; i < pipe.pts.length - 1; i++) {
      const a = p3(pipe.pts[i]), b = p3(pipe.pts[i + 1]);
      const ab = new T.Vector3().subVectors(b, a);
      const L2 = ab.lengthSq();
      if (L2 < 1e-9) continue;
      let t = new T.Vector3().subVectors(s.point, a).dot(ab) / L2;
      t = Math.max(0.06, Math.min(0.94, t));
      const q = a.clone().addScaledVector(ab, t);
      const d = q.distanceTo(s.point);
      if (d < bd) { bd = d; bi = i; bt = t; }
    }
    if (bi < 0 || bd > 0.4) return;
    const a = p3(pipe.pts[bi]), b = p3(pipe.pts[bi + 1]);
    const q = a.clone().lerp(b, bt);
    pushUndo();
    pipe.pts.splice(bi + 1, 0, [q.x, q.y, q.z]);
    ST.sel = { type: 'pipe', id: pipe.id };
    rebuild(); showProps();
    hint('已插入折点：拖动该折点框即可转弯');
  });

  // 预览
  const previewG = new T.Group();
  scene.add(previewG);
  function clearPreview() {
    while (previewG.children.length) {
      const o = previewG.children.pop();
      if (o.geometry) o.geometry.dispose();
    }
  }
  // 标线预览：折点标记 + 与成品同款条纹贴图的半透明预览带（直接复用最终几何与材质）
  function markPreview(pts) {
    clearPreview();
    pts.forEach((q, i) => {
      const d = new T.Mesh(new T.SphereGeometry(0.1, 12, 8), i === 0 ? MAT.hPt0 : MAT.hPt);
      d.position.set(q[0], q[1] + 0.06, q[2]);
      previewG.add(d);
    });
    if (pts.length >= 2) {
      const def = markDefaultsObj();
      const geo = markRibbonGeo(pts, def.w, def.seg);
      if (geo) {
        const mesh = new T.Mesh(geo, markMat(def.tone, def.seg, def.w));
        mesh.castShadow = false; mesh.receiveShadow = true; mesh.renderOrder = 3;
        previewG.add(mesh);
      }
    }
  }
  function previewTo(pt) {
    if (!ST.drawPts.length) return;
    if (ST.mode === 'mark') { markPreview(ST.drawPts.concat([pt])); return; }
    clearPreview();
    const last = ST.drawPts[ST.drawPts.length - 1];
    const m = tube(V3(last[0], last[1], last[2]), V3(pt[0], pt[1], pt[2]), ST.defaults.dn / 2, MAT.preview, 10);
    if (m) { m.castShadow = false; previewG.add(m); }
    const d = new T.Mesh(new T.SphereGeometry(0.1, 10, 8), MAT.preview);
    d.position.set(pt[0], pt[1], pt[2]);
    previewG.add(d);
  }
  function updatePreview() {
    if (ST.mode === 'mark') {
      markPreview(ST.drawPts);
      if (!ST.drawPts.length) { hint('画标线中：点击地面起点（Shift 自由角度，双击或 Enter 结束）'); return; }
      hint('画标线中：已 ' + ST.drawPts.length + ' 点，移动鼠标继续，Backspace 退点，双击或 Enter 结束');
      return;
    }
    clearPreview();
    ST.drawPts.forEach((q, i) => {
      const d = new T.Mesh(new T.SphereGeometry(0.14, 12, 8), i === 0 ? MAT.hPt0 : MAT.hPt);
      d.position.set(q[0], q[1], q[2]);
      previewG.add(d);
    });
    if (!ST.drawPts.length) { hint('画管中：点击起点（Shift 自由角度，双击或 Enter 结束）'); return; }
    hint("画管中：已 " + ST.drawPts.length + " 点，移动鼠标继续，Backspace 退点，双击或 Enter 结束");
  }

  function finishMarkDraw() {
    if (ST.drawPts.length >= 2) {
      pushUndo();
      const def = markDefaultsObj();
      const mk = { id: nid(), pts: ST.drawPts.map(q => [q[0], q[1], q[2]]), tone: def.tone, w: def.w, seg: def.seg };
      ST.marks.push(mk);
      ST.sel = { type: 'mark', id: mk.id };
      ST.drawPts = [];
      clearPreview();
      rebuild(); showProps();
      hint('已生成地面标线（' + MARK_TONES[mk.tone].name + '），可在右侧属性卡调整配色 / 宽度 / 色块周期');
    } else {
      hint('标线至少需要 2 个点');
    }
    ST.drawPts = [];
    clearPreview();
  }

  function finishDraw() {
    if (ST.mode === 'mark') { finishMarkDraw(); return; }
    if (ST.drawPts.length >= 2) {
      pushUndo();
      const p = Object.assign({ id: nid(), pts: ST.drawPts.map(q => [q[0], q[1], q[2]]) }, ST.defaults);
      ST.pipes.push(p);
      ST.sel = { type: 'pipe', id: p.id };
      ST.drawPts = [];
      rebuild(); showProps();
      const joined = (p._conn || []).some(c => !!c);
      hint(joined ? '已生成管段，端部已直接接入主管' : '已生成管段，可在右侧属性卡调整参数');
    } else {
      hint('至少需要 2 个点');
    }
    ST.drawPts = [];
    clearPreview();
  }

  function placeValve(pipeId, ev, pt) {
    const p = ST.pipes.find(o => o.id === pipeId);
    if (!p || !p._pl) return;
    if (!pt) pt = groundHit(ev);
    if (!pt) return;
    // 找最近参数（三维距离，支持立管上的阀门）
    let best = 0.5, bd = 1e9;
    const N = 160;
    for (let i = 0; i <= N; i++) {
      const q = samplePath(p._pl, p._pl.total * i / N);
      const d = q.p.distanceTo(pt);
      if (d < bd) { bd = d; best = i / N; }
    }
    best = Math.max(0.02, Math.min(0.98, best));
    pushUndo();
    ST.valves.push({ id: nid(), pipe: pipeId, t: best, kind: ST.valveKind, color: ST.valveColor });
    ST.sel = { type: 'valve', id: ST.valves[ST.valves.length - 1].id };
    rebuild(); showProps();
    hint('阀门已放置，可在右侧属性卡调整形式/位置');
  }

  function placeFlange(pipeId, ev, pt) {
    const p = ST.pipes.find(o => o.id === pipeId);
    if (!p || !p._pl) return;
    if (!pt) pt = groundHit(ev);
    if (!pt) return;
    let best = 0.5, bd = 1e9;
    const N = 160;
    for (let i = 0; i <= N; i++) {
      const q = samplePath(p._pl, p._pl.total * i / N);
      const d = q.p.distanceTo(pt);
      if (d < bd) { bd = d; best = i / N; }
    }
    best = Math.max(0.04, Math.min(0.96, best));
    pushUndo();
    ST.flanges.push({ id: nid(), pipe: pipeId, t: best, kind: 'pair', color: 'auto' });
    ST.sel = { type: 'flange', id: ST.flanges[ST.flanges.length - 1].id };
    rebuild(); showProps();
    hint('法兰已放置，可在右侧参数卡调整位置/形式');
  }

  function setSel(s) {
    if (VIEWER) return;
    ST.sel = s;
    rebuild();
    showProps();
  }

  /* ---------------- 面板 ---------------- */
  const el = id => document.getElementById(id);
  function hint(t) { el('hint').textContent = t; }
  // 拼接到 innerHTML 的用户数据必须转义（id / 名称 / 铭牌等可能来自导入的 JSON）
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, ch => ESC_MAP[ch]);

  function refreshList() {
    const box = el('list');
    if (!box) return;
    const rows = [];
    ST.pipes.forEach((p, i) => rows.push(
      `<div class="row ${ST.sel && ST.sel.id === p.id ? 'on' : ''}" data-t="pipe" data-id="${esc(p.id)}">
        <span class="dot" style="background:#${({ yellow: 'F2B90F', red: 'CE2A28', silver: 'C6CBD0' })[p.color]}"></span>
        <span>管段 ${i + 1}</span><span class="mut">DN${Math.round(p.dn * 1000)} · ${p.pts.length}点${p._pl ? ' · ' + p._pl.total.toFixed(1) + 'm' : ''}</span></div>`
    ));
    ST.valves.forEach((v, i) => rows.push(
      `<div class="row ${ST.sel && ST.sel.id === v.id ? 'on' : ''}" data-t="valve" data-id="${esc(v.id)}">
        <span class="dot" style="background:#1747A0"></span><span>阀门 ${i + 1}</span>
        <span class="mut">${({ plug: '蜗轮球阀', auto: '电动闸阀', wheel: '手动闸阀', globe: '截止阀', ball: '球阀', butterfly: '蝶阀', check: '止回阀', slurry: '泥浆阀' })[v.kind] || '阀门'}</span></div>`
    ));
    ST.flanges.forEach((f, i) => {
      const fp = ST.pipes.find(o => o.id === f.pipe);
      const pi = fp ? ST.pipes.indexOf(fp) + 1 : '?';
      rows.push(
        `<div class="row ${ST.sel && ST.sel.id === f.id ? 'on' : ''}" data-t="flange" data-id="${esc(f.id)}">
          <span class="dot" style="background:#C6CBD0"></span><span>法兰 ${i + 1}</span>
          <span class="mut">管${pi} · ${f.kind === 'single' ? '单片' : '成对'} · ${Math.round(f.t * 100)}%</span></div>`
      );
    });
    ST.marks.forEach((mk, i) => rows.push(
      `<div class="row ${ST.sel && ST.sel.id === mk.id ? 'on' : ''}" data-t="mark" data-id="${esc(mk.id)}">
        <span class="dot" style="background:${mk.tone === 'yellow' ? '#F2BE18' : '#D5322A'}"></span><span>标线 ${i + 1}</span>
        <span class="mut">${(MARK_TONES[mk.tone] || MARK_TONES.red).name} · ${markLength(mk).toFixed(1)}m</span></div>`
    ));
    ST.devices.forEach((d, i) => rows.push(
      `<div class="row ${ST.sel && ST.sel.id === d.id ? 'on' : ''}" data-t="device" data-id="${esc(d.id)}">
        <span class="dot" style="background:#C6CBD0"></span><span>设备 ${i + 1}</span>
        <span class="mut">${d.kind === 'ladder' ? ('梯子 · ' + ((LADDER_FORMS.find(f => f.v === (d.form || 'platform')) || LADDER_FORMS[0]).t.split('（')[0])) : ({ vesselV: '立式筒体', vesselH: '卧式筒体', vent: '放空立管' })[d.kind]}</span></div>`
    ));
    ST.models.forEach((m, i) => rows.push(
      `<div class="row ${ST.sel && ST.sel.id === m.id ? 'on' : ''}" data-t="model" data-id="${esc(m.id)}">
        <span class="dot" style="background:#22D3C5"></span><span>模型 ${i + 1}</span>
        <span class="mut">${esc(m.name || 'FBX')}${m.tris ? ' · ' + m.tris.toLocaleString() + ' 面' : ''}</span></div>`
    ));
    box.innerHTML = rows.join('') || '<div class="empty">还没有构件，点「画管」开始</div>';
    box.querySelectorAll('.row').forEach(r => {
      r.addEventListener('click', () => setSel({ type: r.dataset.t, id: r.dataset.id }));
    });
    const tot = ST.pipes.reduce((s, p) => s + (p._pl ? p._pl.total : 0), 0);
    el('count').textContent = `管段 ${ST.pipes.length} · 阀门 ${ST.valves.length} · 法兰 ${ST.flanges.length} · 标线 ${ST.marks.length} · 设备 ${ST.devices.length} · 模型 ${ST.models.length} · 总长 ${tot.toFixed(1)} m`;
    const lc = el('listCount');
    if (lc) {
      lc.textContent = (ST.pipes.length + ST.valves.length + ST.flanges.length + ST.marks.length + ST.devices.length + ST.models.length) + ' 项';
      if (window.__pfV4List) window.__pfV4List(lc.textContent);
    }
  }

  function showProps() {
    const box = el('props');
    const wrap = el('propsWrap');
    if (!ST.sel) {
      if (ST.matPick) { ST.matPick = false; renderer.domElement.style.cursor = 'grab'; }
      box.innerHTML = ''; if (wrap) wrap.classList.remove('on');
      if (window.__pfV4Props) window.__pfV4Props(null);
      return;
    }
    const p = ST.sel.type === 'pipe' ? ST.pipes.find(o => o.id === ST.sel.id) : null;
    const v = ST.sel.type === 'valve' ? ST.valves.find(o => o.id === ST.sel.id) : null;
    const fl = ST.sel.type === 'flange' ? ST.flanges.find(o => o.id === ST.sel.id) : null;
    const d = ST.sel.type === 'device' ? ST.devices.find(o => o.id === ST.sel.id) : null;
    const md = ST.sel.type === 'model' ? ST.models.find(o => o.id === ST.sel.id) : null;
    const mk = ST.sel.type === 'mark' ? ST.marks.find(o => o.id === ST.sel.id) : null;
    // 参数化构件定义需要跨「渲染 HTML」和「绑定事件」两段使用，放在函数作用域
    let pDef = null;
    let h = '';
    if (p) {
      h = `
      <div class="kv"><label>管径 DN</label><select id="pDN">${[100, 150, 200, 250, 300, 400, 500, 600, 800, 860].map(n => `<option value="${n}" ${Math.round(p.dn * 1000) === n ? 'selected' : ''}>DN${n}</option>`).join('')}</select></div>
      <div class="kv"><label>标高 m</label><input id="pY" type="number" step="0.05" value="${p.y.toFixed(2)}"></div>
      <div class="kv"><label>弯曲倍数</label><input id="pBend" type="number" step="0.1" min="0.8" max="4" value="${p.bend}"></div>
      <div class="kv"><label>法兰间距</label><input id="pFl" type="number" step="0.5" min="0" value="${p.fl}"><span class="tipnote" style="flex:1">0=只留端部</span></div>
      <div class="kv"><label>弯头法兰</label><input id="pJF" type="checkbox" ${p.jf ? 'checked' : ''}><span class="tipnote" style="flex:1">默认焊接弯头，不装法兰</span></div>
      <div class="kv"><label>支墩间距</label><input id="pSup" type="number" step="0.5" min="0" value="${p.sup}"></div>
      <div class="kv"><label>颜色</label><select id="pColor">
        <option value="yellow" ${p.color === 'yellow' ? 'selected' : ''}>黄（工艺管）</option>
        <option value="red" ${p.color === 'red' ? 'selected' : ''}>红（放空）</option>
        <option value="silver" ${p.color === 'silver' ? 'selected' : ''}>银（不锈钢）</option>
        <option value="white" ${p.color === 'white' ? 'selected' : ''}>白（色带）</option></select></div>
      <div class="kv"><label>起点端头</label><select id="pCapS">
        <option value="flat" ${(p.capS || 'flat') === 'flat' ? 'selected' : ''}>平口（带法兰）</option>
        <option value="round" ${p.capS === 'round' ? 'selected' : ''}>圆润封头</option></select>
        <span class="tipnote" style="flex:1">${p._dive && p._dive[0] ? '已自动入地' : '贴地自动入地'}</span></div>
      <div class="kv"><label>终点端头</label><select id="pCapE">
        <option value="flat" ${(p.capE || 'flat') === 'flat' ? 'selected' : ''}>平口（带法兰）</option>
        <option value="round" ${p.capE === 'round' ? 'selected' : ''}>圆润封头</option></select>
        <span class="tipnote" style="flex:1">${p._dive && p._dive[1] ? '已自动入地' : '贴地自动入地'}</span></div>
      <div class="kv"><label>总长</label><span id="pLen" style="font-size:12px;color:#c7d2dc">—</span></div>
      <div class="btns"><button id="pDup">复制</button><button id="pMirX">X 镜像</button><button id="pMirZ">Z 镜像</button></div>
      <div class="btns"><button id="pDel" class="danger">删除管段</button><button id="pRev">反转方向</button></div>
      <div class="tip">每个折点带三轴坐标箭头 + 三块双轴小方块：拖箭头只沿对应轴移动；拖两块箭头之间的小方块可在该平面内同时移动两个方向（X/Y、Y/Z、Z/X）；按住 Shift 拖端点箭头＝沿该轴新增一段管；Shift+上下拖球也可改标高；Esc 取消。管端管底离地 ≤ 0.3 m 时自动下弯入地（默认按场景表面自动找地面，可在「显示 → 地面贴合」关闭并手填默认地面），入地处沿管轴套一圈黑色护套。接支管请在「画管」模式下直接点在主管上。「整体移动」不用点按钮：在视口里直接按住管身拖动＝整根管平移（Alt+拖＝转视角）；「复制」沿管侧偏移 1 m 复制一根；「X / Z 镜像」以管自身中心为基准原地翻转（不生成副本）</div>`;
    } else if (v) {
      const VNAME = { plug: '蜗轮球阀', auto: '电动闸阀', wheel: '手动闸阀', globe: '截止阀', ball: '球阀', butterfly: '蝶阀', check: '止回阀', slurry: '泥浆阀' };
      const vp = (val, def) => (+val > 0 ? +val : def);
      const kLen = vp(v.len, 1), kBody = vp(v.bodyK, 1), kNeck = vp(v.neckK, 1), kWheel = vp(v.wheelK, 1), kRot = Math.round(+v.opRot || 0);
      const kPitch = Math.round(+v.opPitch || 0), kSpoke = Math.round(+v.spokes || (v.kind === 'plug' ? 4 : 5)), kFlOD = vp(v.flOD, 1), kBoltN = v.boltN == null ? (v.kind === 'plug' ? 20 : 12) : Math.round(+v.boltN);
      const wheelOpts = [['', '默认(跟机构)'], ['yellow', '黄'], ['red', '红'], ['blue', '蓝'], ['steel', '钢灰'], ['white', '白'], ['dark', '深灰']];
      const wColor = v.wheelColor || '';
      const thumbs = Object.keys(VNAME).map(k =>
        `<button class="vthumb${(v.kind || 'auto') === k ? ' on' : ''}" data-kind="${k}" title="${VNAME[k]}">
          <img src="${valveThumb(k, VTHUMB_COLOR[k])}" alt="${VNAME[k]}"><span>${VNAME[k]}</span></button>`).join('');
      h = `<div class="kv" style="margin-bottom:5px"><label>形式</label>
          <span class="tipnote" style="flex:1;margin:0">点击缩略图切换</span></div>
        <div class="vthumbs">${thumbs}</div>
        <div class="kv"><label>阀体颜色</label><select id="vColor">
        <option value="yellow" ${(v.color || (v.kind === 'plug' ? 'yellow' : '')) === 'yellow' ? 'selected' : ''}>黄</option>
        <option value="red" ${v.color === 'red' ? 'selected' : ''}>红</option>
        <option value="steel" ${v.color === 'steel' ? 'selected' : ''}>银灰</option>
        <option value="blue" ${v.color === 'blue' ? 'selected' : ''}>蓝灰</option>
        <option value="" ${!v.color ? 'selected' : ''}>默认（按形式）</option></select></div>
        <div class="kv"><label>沿线位置</label><input id="vT" type="range" min="0.02" max="0.98" step="0.01" value="${v.t}"></div>
        <div class="kv"><label>手轮颜色</label><select id="vWheelColor">${wheelOpts.map(o => `<option value="${o[0]}" ${wColor === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></div>
        <div class="vsec">结构尺寸</div>
        <div class="kv"><label>结构长度</label><input id="vLen" type="range" min="0.50" max="2.00" step="0.01" value="${kLen}"><span class="vval" id="vLenV">${kLen.toFixed(2)}×</span></div>
        <div class="kv"><label>阀体直径</label><input id="vBody" type="range" min="0.50" max="2.00" step="0.01" value="${kBody}"><span class="vval" id="vBodyV">${kBody.toFixed(2)}×</span></div>
        <div class="kv"><label>颈部高度</label><input id="vNeck" type="range" min="0.30" max="3.00" step="0.01" value="${kNeck}"><span class="vval" id="vNeckV">${kNeck.toFixed(2)}×</span></div>
        <div class="kv"><label>手轮尺寸</label><input id="vWheel" type="range" min="0.40" max="2.00" step="0.01" value="${kWheel}"><span class="vval" id="vWheelV">${kWheel.toFixed(2)}×</span></div>
        <div class="kv"><label>手轮辐条</label><input id="vSpoke" type="range" min="3" max="8" step="1" value="${kSpoke}"><span class="vval" id="vSpokeV">${kSpoke} 根</span></div>
        <div class="vsec">法兰与朝向</div>
        <div class="kv"><label>法兰外径</label><input id="vFlOD" type="range" min="0.70" max="1.50" step="0.01" value="${kFlOD}"><span class="vval" id="vFlODV">${kFlOD.toFixed(2)}×</span></div>
        <div class="kv"><label>螺栓数量</label><input id="vBoltN" type="range" min="0" max="24" step="2" value="${kBoltN}"><span class="vval" id="vBoltNV">${kBoltN ? kBoltN + ' 颗' : '自动'}</span></div>
        <div class="kv"><label>机构偏航</label><input id="vRot" type="range" min="-180" max="180" step="15" value="${kRot}"><span class="vval" id="vRotV">${kRot}°</span></div>
        <div class="kv"><label>机构俯仰</label><input id="vPitch" type="range" min="-90" max="90" step="15" value="${kPitch}"><span class="vval" id="vPitchV">${kPitch}°</span></div>
        <div class="btns"><button id="vResetSize">恢复默认尺寸</button><button id="vDel" class="danger">删除阀门</button></div>`;
    } else if (fl) {
      const fp = ST.pipes.find(o => o.id === fl.pipe);
      const pi = fp ? ST.pipes.indexOf(fp) + 1 : '?';
      h = `<div class="kv"><label>所在管段</label><span style="font-size:12px;color:#c7d2dc">管段 ${pi} · DN${fp ? Math.round(fp.dn * 1000) : '?'}</span></div>
        <div class="kv"><label>形式</label><select id="fKind">
          <option value="pair" ${fl.kind !== 'single' ? 'selected' : ''}>成对法兰</option>
          <option value="single" ${fl.kind === 'single' ? 'selected' : ''}>单片法兰</option></select></div>
        <div class="kv"><label>沿线位置</label><input id="fT" type="range" min="0.02" max="0.98" step="0.01" value="${fl.t}"><span id="fTVal" style="font-size:11px;color:#93a0ad;flex:0 0 34px;text-align:right">${Math.round(fl.t * 100)}%</span></div>
        <div class="kv"><label>法兰颜色</label><select id="fColor">
          <option value="auto" ${(fl.color || 'auto') === 'auto' ? 'selected' : ''}>随管道</option>
          <option value="steel" ${fl.color === 'steel' ? 'selected' : ''}>银灰</option>
          <option value="yellow" ${fl.color === 'yellow' ? 'selected' : ''}>黄</option>
          <option value="red" ${fl.color === 'red' ? 'selected' : ''}>红</option>
          <option value="silver" ${fl.color === 'silver' ? 'selected' : ''}>不锈钢</option></select></div>
        <div class="btns"><button id="fDel" class="danger">删除法兰</button></div>`;
    } else if (d) {
      const kindOpts = [['vesselV', '立式筒体'], ['vesselH', '卧式筒体'], ['vent', '放空立管'], ['ladder', '程序化梯子']]
        .map(([v, t]) => `<option value="${v}" ${d.kind === v ? 'selected' : ''}>${t}</option>`).join('');
      const form = (d.form === 'rung' || d.form === 'switchback' || d.form === 'vertical') ? d.form : 'platform';
      if (d.kind === 'ladder') {
        const formOpts = LADDER_FORMS.map(o => `<option value="${o.v}" ${form === o.v ? 'selected' : ''}>${o.t}</option>`).join('');
        const toneOpts = LADDER_TONES.map(o => `<option value="${o.v}" ${(d.tone || 'yellow') === o.v ? 'selected' : ''}>${o.t}</option>`).join('');
        const D = ladderDims(d), warn = ladderWarn(D);
        const lenLbl = form === 'rung' ? '水平投影 m' : form === 'vertical' ? '进深（梯+平台）m' : '长度（进深）m';
        const sizeHint = form === 'rung'
          ? '倾角 ' + Math.round(D.angle) + '°'
          : form === 'vertical'
            ? '倾角 ' + Math.round(D.angle) + '° · 踏面 ' + Math.round(D.tread * 1000) + 'mm · 踢面 ' + Math.round(D.rise * 1000) + 'mm'
            : '踏面 ' + Math.round(D.tread * 1000) + 'mm · 踢面 ' + Math.round(D.rise * 1000) + 'mm';
        h = `<div class="kv"><label>类型</label><select id="dKind">${kindOpts}</select></div>
        <div class="kv"><label>梯子形式</label><select id="dForm">${formOpts}</select></div>
        <div class="kv"><label>高度 m</label><input id="dH" type="number" step="0.1" min="0.3" max="12" value="${Math.max(0.3, +d.h || 1.6).toFixed(2)}"><span class="tipnote" style="flex:1;margin:0">梯脚→平台面 / 顶层踏步</span></div>
        <div class="kv"><label>${lenLbl}</label><input id="dLadLen" type="number" step="0.1" min="0.4" max="30" value="${D.len.toFixed(2)}"><span class="tipnote" id="ladderHint" style="flex:1;margin:0;text-align:right">${sizeHint}</span></div>
        <div class="kv"><label>踏步数</label><input id="dSteps" type="number" step="1" min="2" max="40" value="${Math.max(2, Math.min(40, Math.round(+d.steps || 5)))}"></div>
        <div class="kv"><label>梯宽 m</label><input id="dWidth" type="number" step="0.05" min="0.4" max="2.4" value="${Math.max(0.4, +d.w || 0.85).toFixed(2)}"></div>
        <div class="kv"><label>朝向 °</label><input id="dRot" type="number" step="15" min="-180" max="180" value="${+d.rot || 0}"></div>
        <div class="kv"><label>配色</label><select id="dTone">${toneOpts}</select></div>
        ${(form === 'rung' || form === 'vertical') ? `<div class="kv"><label>倾角 °</label><input id="dAngle" type="number" step="1" min="${form === 'vertical' ? 45 : 35}" max="80" value="${Math.round(D.angle)}"><span class="tipnote" style="flex:1;margin:0">${form === 'vertical' ? '陡梯倾角，改后梯段投影自动调整' : '改倾角会同步改水平投影'}</span></div>` : ''}
        <div class="kv"><label>侧扶手</label><input id="dRail" type="checkbox" ${d.rail !== false ? 'checked' : ''}><span class="tipnote" style="flex:1;margin:0">${form === 'vertical' ? '两侧顺梯圆管扶手（顶端并入平台护栏）' : '沿梯斜向的扶手'}</span></div>
        <div class="kv"><label>平台护栏</label><input id="dGuard" type="checkbox" ${d.guard !== false ? 'checked' : ''}><span class="tipnote" style="flex:1;margin:0">平台/顶层三面护栏</span></div>
        ${form === 'vertical' ? `
        <div class="kv"><label>隐藏楼梯</label><input id="dHideStair" type="checkbox" ${d.hideStair ? 'checked' : ''}><span class="tipnote" style="flex:1;margin:0">只保留顶部平台（梯段与两侧扶手一并隐藏）</span></div>
        <div class="kv"><label>隐藏两侧护栏</label><input id="dHideSide" type="checkbox" ${d.hideSide ? 'checked' : ''}><span class="tipnote" style="flex:1;margin:0">平台左右两侧护栏</span></div>
        <div class="kv"><label>隐藏尾端护栏</label><input id="dHideTail" type="checkbox" ${d.hideTail ? 'checked' : ''}><span class="tipnote" style="flex:1;margin:0">平台后端（远离楼梯一侧）护栏</span></div>
        <div class="kv"><label>尾端梯步</label><input id="dTailStair" type="checkbox" ${d.tailStair ? 'checked' : ''}><span class="tipnote" style="flex:1;margin:0">平台尾端再加一组对向陡梯（尾端护栏自动留梯口）</span></div>` : ''}
        <div class="kv"><label>X / Y / Z</label><input id="dX" type="number" step="0.1" value="${d.x.toFixed(2)}"><input id="dY" type="number" step="0.1" min="0" value="${(+d.y || 0).toFixed(2)}"><input id="dZ" type="number" step="0.1" value="${d.z.toFixed(2)}"></div>
        <div class="btns"><button id="dDel" class="danger">删除梯子</button></div>
        <div class="tip" id="ladderTip">${form === 'vertical'
          ? '直爬梯（陡梯+平台）：高度＝地面到平台面；长度＝梯段水平投影 + 平台进深（平台两侧各外挑 0.25m）；宽度＝梯宽；倾角默认 66°。'
          : '长度、宽度、高度三项互不影响：改高度不会改变占地进深，改长度只改梯段坡度。'}${warn ? '<b style="color:#e0a11a">' + esc(warn) + '</b>' : ''}</div>`;
      } else {
        const nzs = d.nozzles || [];
        const isV = d.kind === 'vesselV', isH = d.kind === 'vesselH';
        const autoN = isV ? autoNozzlesForVessel(d).length : isH ? autoNozzlesForH(d).length : 0;
        const nzSel = nzs.find(n => n.id === d.nozSel) || null;
        const NOZMODE = isH ? { top: '顶部', side: '侧向', bottom: '底部', end: '右端' } : { top: '顶部', side: '侧向', bottom: '底部' };
        let nozRows = '';
        nzs.forEach(n => {
          const where = (NOZMODE[n.mode || 'side'] || n.mode) + (n.mode === 'side' ? ` ${Math.round(+n.ang || 0)}° ${Math.round((n.hy == null ? 0.5 : +n.hy) * 100)}%` : (isH && (n.mode === 'top' || n.mode === 'bottom') ? ` ${Math.round((n.hy == null ? 0.5 : +n.hy) * 100)}%` : ''));
          nozRows += `<div class="nzrow ${n.id === d.nozSel ? 'on' : ''}" data-id="${esc(n.id)}"><b>${where}</b><span>DN${Math.round((+n.dn || 0.1) * 1000)} · ${(+n.len || 0.28).toFixed(2)}m</span></div>`;
        });
        h = `<div class="kv"><label>类型</label><select id="dKind">${kindOpts}</select></div>
        ${isV || isH ? `<div class="kv"><label>铭牌</label><input id="dTag" type="text" value="${esc(d.tag || (isV ? 'F-1D844 × 22PN7.48MPa' : ''))}"><span class="tipnote" style="flex:1;margin:0">${isH ? '卧式横排显示在筒身侧面' : '竖排显示在筒身'}</span></div>` : ''}
        ${isH ? `<div class="kv"><label>快开端盖</label><select id="dEndCap">
          <option value="right" ${(d.endCap || 'right') === 'right' ? 'selected' : ''}>右端（默认）</option>
          <option value="left" ${d.endCap === 'left' ? 'selected' : ''}>左端</option>
          <option value="both" ${d.endCap === 'both' ? 'selected' : ''}>两端</option>
          <option value="none" ${d.endCap === 'none' ? 'selected' : ''}>无（封头）</option></select></div>
        <div class="kv"><label>端盖型式</label><select id="dCapType">
          <option value="clamp" ${(d.capType || 'clamp') === 'clamp' ? 'selected' : ''}>卡箍式（三瓣卡箍）</option>
          <option value="lockring" ${d.capType === 'lockring' ? 'selected' : ''}>锁环式（锁环涨紧）</option></select></div>` : ''}
        ${isV ? `<div class="kv"><label>底座高 m</label><input id="dBase" type="number" step="0.05" min="0.15" max="2" value="${(d.baseH == null ? Math.max(0.62, (d.h || 2.2) * 0.20) : +d.baseH).toFixed(2)}"><span class="tipnote" style="flex:1;margin:0">地面→筒体底边</span></div>
        <div class="kv"><label>直梯</label><input id="dLadder" type="checkbox" ${d.ladder ? 'checked' : ''}><span class="tipnote" style="flex:1;margin:0">参考图无外爬梯，默认不做</span></div>` : ''}
        <div class="kv"><label>直径 m</label><input id="dDn" type="number" step="0.05" value="${(d.dn || 0.7).toFixed(2)}"></div>
        <div class="kv"><label>高度 m</label><input id="dH" type="number" step="0.1" value="${(d.h || 2.4).toFixed(2)}"></div>
        <div class="kv"><label>长度 m</label><input id="dLen" type="number" step="0.1" value="${(d.len || 2.8).toFixed(2)}"></div>
        <div class="kv"><label>朝向 °</label><input id="dRot" type="number" step="15" min="-180" max="180" value="${+d.rot || 0}"><span class="tipnote" style="flex:1;margin:0">绕设备中心水平旋转，接管一起跟随</span></div>
        <div class="kv"><label>X / Y / Z</label><input id="dX" type="number" step="0.1" value="${d.x.toFixed(2)}"><input id="dY" type="number" step="0.1" min="0" value="${(+d.y || 0).toFixed(2)}"><input id="dZ" type="number" step="0.1" value="${d.z.toFixed(2)}"></div>
        <span class="tipnote" style="display:block;margin:-4px 0 6px">Y＝设备底面标高（放平台/楼板上时抬高，接管一起跟随）</span>
        ${isV || isH ? `
        <div class="kv"><label>接管</label><button id="dNozAdd" class="mini">＋ 手动接管</button><span class="tipnote" style="flex:1;text-align:right;margin:0">自动匹配 ${autoN} 道</span></div>
        <div id="dNozList">${nozRows || '<div class="tipnote">管端插到罐壁会自动生成接管；也可以手动添加独立接管</div>'}</div>
        ${nzSel ? `
        <div class="kv"><label>位置</label><select id="nzMode">
          <option value="top" ${nzSel.mode === 'top' ? 'selected' : ''}>顶部</option>
          <option value="side" ${(nzSel.mode || 'side') === 'side' ? 'selected' : ''}>侧向</option>
          <option value="bottom" ${nzSel.mode === 'bottom' ? 'selected' : ''}>底部</option>
          ${isH ? `<option value="end" ${nzSel.mode === 'end' ? 'selected' : ''}>右端封头</option>` : ''}</select></div>
        ${(nzSel.mode || 'side') === 'side' ? `
        <div class="kv"><label>方位角°</label><input id="nzAng" type="number" step="5" min="0" max="359" value="${Math.round(+nzSel.ang || 0)}"></div>` : ''}
        ${((nzSel.mode || 'side') === 'side') || (isH && (nzSel.mode === 'top' || nzSel.mode === 'bottom')) ? `
        <div class="kv"><label>${isH ? '轴向位置 %' : '高度 %'}</label><input id="nzHy" type="number" step="5" min="${isH ? 2 : 8}" max="${isH ? 98 : 92}" value="${Math.round((nzSel.hy == null ? 0.5 : +nzSel.hy) * 100)}"></div>` : ''}
        <div class="kv"><label>口径 DN</label><input id="nzDn" type="number" step="10" min="20" max="900" value="${Math.round((+nzSel.dn || 0.1) * 1000)}"></div>
        <div class="kv"><label>长度 m</label><input id="nzLen" type="number" step="0.05" min="0.06" max="0.8" value="${(+nzSel.len || 0.28).toFixed(2)}"></div>
        <div class="kv"><label>盲板</label><input id="nzBlind" type="checkbox" ${nzSel.blind ? 'checked' : ''}><span class="tipnote" style="flex:1;margin:0">勾选＝封堵/人孔盖</span></div>
        <div class="btns"><button id="nzDel" class="danger">删除此接管</button></div>` : ''}
        ` : ''}
        <div class="btns"><button id="dDel" class="danger">删除设备</button></div>
        <div class="tip">选中设备后，视口中出现黄色中心方块与红 X / 绿 Y / 蓝 Z 三轴箭头、三块双轴小方块：拖方块沿地面自由移动，拖箭头只沿单轴移动（Y 轴＝整机抬高，接管一起跟随），拖平面方块在该平面内同时移动；也可直接改 X / Y / Z 数值。移动后接管会重新匹配附近管端。</div>`;
      }
    } else if (md) {
      const p = md.group ? md.group.position : { x: 0, y: 0, z: 0 };
      const sz = md.size || [0, 0, 0];
      const matPanel = fbxMatPanelHTML(md);
      // 参数化构件（如绿化树）：为每个可配参数生成滑块控件
      pDef = (md.lib && (MODEL_LIB.find(d => d.key === md.lib) || {}).params) || null;
      let paramHTML = '';
      if (pDef && md.params) {
        paramHTML = '<div class="hl" style="margin-top:10px"><b>形态参数</b></div>';
        pDef.forEach(d => {
          const val = md.params[d.k] != null ? md.params[d.k] : d.def;
          paramHTML += `<div class="kv"><label>${esc(d.n)}</label><input id="pr_${d.k}" type="number" step="${d.step}" min="${d.min}" max="${d.max}" value="${val}"><span id="pr_${d.k}V" style="font-size:11px;color:#93a0ad;min-width:34px;text-align:right">${d.step >= 1 ? Math.round(val) : (+val).toFixed(2)}</span></div>`;
        });
        paramHTML += '<div class="btns"><button id="prReset">恢复默认形态</button></div>';
      }
      const texRows = [];
      if (md.texMatches && md.texMatches.size) md.texMatches.forEach((v, k) => texRows.push(esc(k) + ' → ' + esc(v)));
      if (md.misses && md.misses.size) md.misses.forEach(k => texRows.push(esc(k) + ' → <span style="color:#e0a33a">缺失</span>'));
      const texInfo = texRows.length
        ? `<div class="kv" style="align-items:flex-start"><label>贴图匹配</label><div style="flex:1;font-size:11px;line-height:1.5;color:#93a0ad;word-break:break-all">${texRows.join('<br>')}</div></div>` : '';
      h = `<div class="kv"><label>模型</label><span style="font-size:12px;color:#c7d2dc;word-break:break-all">${esc(md.name || 'FBX')}</span></div>
        <div class="kv"><label>X / Z</label><div class="two"><input id="mX" type="number" step="0.1" value="${(+p.x).toFixed(2)}"><input id="mZ" type="number" step="0.1" value="${(+p.z).toFixed(2)}"></div></div>
        <div class="kv"><label>标高 Y</label><input id="mY" type="number" step="0.05" value="${(+p.y).toFixed(2)}"></div>
        <div class="kv"><label>旋转°</label><div class="three"><input id="mRotX" type="number" step="15" value="${+md.rotX || 0}" title="绕 X 轴"><input id="mRotY" type="number" step="15" value="${+md.rotY || 0}" title="绕 Y 轴（偏航）"><input id="mRotZ" type="number" step="15" value="${+md.rotZ || 0}" title="绕 Z 轴"></div></div>
        <div class="kv"><label>缩放</label><input id="mScale" type="number" step="any" min="0.0001" value="${+(+md.scale).toFixed(4)}"></div>
        <div class="kv"><label>显示</label><input id="mShow" type="checkbox" ${md.group && md.group.visible ? 'checked' : ''}><span class="tipnote" style="flex:1">隐藏后仍保留在清单</span></div>
        <div class="kv"><label>双面</label><input id="mDS" type="checkbox" ${md.doubleSide ? 'checked' : ''}><span class="tipnote" style="flex:1">法线反向不漏面</span></div>
        <div class="kv"><label>阴影</label><input id="mShadow" type="checkbox" ${md.castShadow ? 'checked' : ''}><span class="tipnote" style="flex:1">投射/接收阴影</span></div>
        ${md.lib ? '' : `<div class="kv"><label>防闪烁</label><input id="mSheet" type="checkbox" ${(md.sheetFix === true || (md.sheetFix !== false && fbxIsSheet(md))) ? 'checked' : ''}><span class="tipnote" style="flex:1">薄片/贴片加深度偏移，贴太近拉远不闪</span></div>`}
        ${paramHTML}
        <div class="kv"><label>原始尺寸</label><span style="font-size:11.5px;color:#93a0ad">${sz[0].toFixed(2)} × ${sz[1].toFixed(2)} × ${sz[2].toFixed(2)} m</span></div>
        <div class="kv"><label>网格 / 面</label><span style="font-size:11.5px;color:#93a0ad">${md.meshes || 0} 个 · ${md.tris || 0} 三角面 · ${md.texCount || 0} 贴图${md.misses && md.misses.size ? '（缺 ' + md.misses.size + '）' : ''}</span></div>
        ${texInfo}
        <div class="hl" style="margin-top:12px"><b>材质微调</b></div>
        ${matPanel}
        <div class="btns">${md.lib ? '' : '<button id="mReimport" title="外部软件改完 FBX 后重新选文件；只替换模型几何与贴图，位置 / 旋转 / 缩放 / 显示 / 材质微调全部保留">重新导入</button>'}<button id="mFocus">对准模型</button><button id="mDel" class="danger">删除模型</button></div>
        <div class="tip">${md.lib
          ? '来自「通用模型库」的构件，插入时已落地居中。位置 / 旋转 / 缩放与材质微调都会随项目存档保留。'
          : 'FBX 导入后已自动落地居中。缩放是叠加在单位换算上的附加倍数；位置/旋转可直接改，改动会随项目存档保留。外部改完 FBX 可点「重新导入」，当前位置/旋转/缩放与材质微调不会被重置。'}</div>`;
    } else if (mk) {
      const L = markLength(mk);
      const toneOpts = Object.keys(MARK_TONES).map(k => `<option value="${k}" ${((mk.tone || 'red') === k) ? 'selected' : ''}>${MARK_TONES[k].name}</option>`).join('');
      h = `<div class="kv"><label>配色</label><select id="mkTone">${toneOpts}</select><span class="tipnote" style="flex:1;margin:0">程序化色块贴图</span></div>
        <div class="kv"><label>条带宽 m</label><input id="mkW" type="number" step="0.01" min="0.05" max="1.5" value="${(+mk.w || MARK_DEF.w).toFixed(2)}"><span class="tipnote" style="flex:1;margin:0">贴地窄带宽度</span></div>
        <div class="kv"><label>色块周期 m</label><input id="mkSeg" type="number" step="0.05" min="0.1" max="5" value="${(+mk.seg || MARK_DEF.seg).toFixed(2)}"><span class="tipnote" style="flex:1;margin:0">相邻色块的间距（物理等比 UV）</span></div>
        <div class="kv"><label>总长</label><span id="mkLen" style="font-size:12px;color:#c7d2dc">${L.toFixed(2)} m · ${mk.pts.length} 点</span></div>
        <div class="btns"><button id="mkDup">复制</button><button id="mkRev">反转方向</button></div>
        <div class="btns"><button id="mkDel" class="danger">删除标线</button></div>
        <div class="tip">地面标线：折点带方块 + 沿地面的红 X / 蓝 Z 双轴箭头；拖方块沿地面改走向（90° 吸附，按住 Shift 自由角度），拖箭头沿单轴移动；Alt+点折点删除，双击标线插入折点；直接按住带身拖动＝整条平移；Esc 取消。条纹贴图由 canvas 程序化生成，改带宽 / 周期后自动重铺。</div>`;
    }
    const title = p ? '管段参数' : v ? '阀门参数' : fl ? '法兰参数' : d ? (d.kind === 'ladder' ? '梯子参数' : '设备参数') : md ? '模型参数' : mk ? '地面标线参数' : '属性';
    box.innerHTML = '<div class="pttl">' + title + '</div>' + h;
    if (wrap) wrap.classList.toggle('on', !!(p || v || fl || d || md || mk));

    const on = (id2, fn) => { const e = el(id2); if (e) e.addEventListener('change', fn); };
    if (p) {
      on('pDN', e => { pushUndo(); p.dn = +e.target.value / 1000; rebuild(); });
      on('pY', e => {
        pushUndo();
        const v = +e.target.value, dy = v - p.y;
        p.y = v;
        p.pts.forEach(q => { q[1] += dy; });
        rebuild();
      });
      on('pBend', e => { pushUndo(); p.bend = +e.target.value; rebuild(); });
      on('pFl', e => { pushUndo(); p.fl = +e.target.value; rebuild(); });
      on('pJF', e => { pushUndo(); p.jf = e.target.checked; rebuild(); });
      on('pSup', e => { pushUndo(); p.sup = +e.target.value; rebuild(); });
      on('pColor', e => { pushUndo(); p.color = e.target.value; rebuild(); });
      on('pCapS', e => { pushUndo(); p.capS = e.target.value; rebuild(); });
      on('pCapE', e => { pushUndo(); p.capE = e.target.value; rebuild(); });
      el('pDel').onclick = () => {
        pushUndo();
        ST.pipes = ST.pipes.filter(o => o.id !== p.id);
        ST.valves = ST.valves.filter(o => o.pipe !== p.id);
        ST.flanges = ST.flanges.filter(o => o.pipe !== p.id);
        ST.sel = null; rebuild(); showProps();
      };
      el('pRev').onclick = () => { pushUndo(); p.pts.reverse(); rebuild(); };
      el('pDup').onclick = () => {
        pushUndo();
        // 沿管的法向偏移 1 m，复制体不会压在原件上
        const a = p.pts[0], b = p.pts[p.pts.length - 1];
        const dx = b[0] - a[0], dz = b[2] - a[2];
        const L = Math.hypot(dx, dz);
        const off = L > 0.3 ? [-dz / L, 0, dx / L] : [1, 0, 0];
        const cp = copyPipe(p, [off[0], 0, off[2]]);
        ST.sel = { type: 'pipe', id: cp.id };
        rebuild(); showProps();
        const nv = ST.valves.filter(o => o.pipe === cp.id).length, nf = ST.flanges.filter(o => o.pipe === cp.id).length;
        hint(`已复制管段${nv || nf ? `及附属${nv ? `阀门 ${nv}` : ''}${nv && nf ? '、' : ''}${nf ? `法兰 ${nf}` : ''}` : ''}（沿管侧偏移 1 m），可再点「整体移动」挪到目标位置`);
      };
      el('pMirX').onclick = () => {
        pushUndo();
        mirrorPipe(p, 'x');
        rebuild(p.id); showProps();
        hint('已以管自身中心为基准沿 X 方向镜像');
      };
      el('pMirZ').onclick = () => {
        pushUndo();
        mirrorPipe(p, 'z');
        rebuild(p.id); showProps();
        hint('已以管自身中心为基准沿 Z 方向镜像');
      };
    } else if (v) {
      on('vColor', e => { pushUndo(); v.color = e.target.value; rebuild(); showProps(); });
      on('vWheelColor', e => { pushUndo(); v.wheelColor = e.target.value; rebuild(); });
      document.querySelectorAll('.vthumb').forEach(b => {
        b.onclick = () => { pushUndo(); v.kind = b.dataset.kind; rebuild(); showProps(); };
      });
      const r = el('vT');
      if (r) {
        r.addEventListener('pointerdown', pushUndo);
        r.addEventListener('input', e => { v.t = +e.target.value; scheduleRebuild(v.pipe, true); });
      }
      const vParam = (id, key, fmt) => {
        const inp = el(id);
        if (!inp) return;
        inp.addEventListener('pointerdown', pushUndo);
        inp.addEventListener('input', e => {
          const val = +e.target.value;
          v[key] = val;
          const sp = el(id + 'V');
          if (sp) sp.textContent = fmt ? fmt(val) : val.toFixed(2) + '×';
          scheduleRebuild(v.pipe, true);
        });
      };
      vParam('vLen', 'len');
      vParam('vBody', 'bodyK');
      vParam('vNeck', 'neckK');
      vParam('vWheel', 'wheelK');
      vParam('vSpoke', 'spokes', x => Math.round(x) + ' 根');
      vParam('vFlOD', 'flOD');
      vParam('vBoltN', 'boltN', x => x > 0 ? Math.round(x) + ' 颗' : '自动');
      vParam('vRot', 'opRot', x => Math.round(x) + '°');
      vParam('vPitch', 'opPitch', x => Math.round(x) + '°');
      el('vResetSize').onclick = () => {
        pushUndo();
        v.len = 1; v.bodyK = 1; v.neckK = 1; v.wheelK = 1; v.opRot = 0;
        v.opPitch = 0; v.spokes = v.kind === 'plug' ? 4 : 5; v.flOD = 1; v.boltN = v.kind === 'plug' ? 20 : 12; v.wheelColor = '';
        rebuild(); showProps();
      };
      el('vDel').onclick = () => { pushUndo(); ST.valves = ST.valves.filter(o => o.id !== v.id); ST.sel = null; rebuild(); showProps(); };
    } else if (fl) {
      on('fKind', e => { pushUndo(); fl.kind = e.target.value; rebuild(); });
      on('fColor', e => { pushUndo(); fl.color = e.target.value; rebuild(); });
      const fr = el('fT');
      if (fr) {
        fr.addEventListener('pointerdown', pushUndo);
        fr.addEventListener('input', e => {
          fl.t = +e.target.value;
          const tv = el('fTVal'); if (tv) tv.textContent = Math.round(fl.t * 100) + '%';
          scheduleRebuild(fl.pipe, true);
        });
      }
      el('fDel').onclick = () => { pushUndo(); ST.flanges = ST.flanges.filter(o => o.id !== fl.id); ST.sel = null; rebuild(); showProps(); };
    } else if (d) {
      const nzSel = (d.nozzles || []).find(n => n.id === d.nozSel) || null;
      on('dKind', e => {
        pushUndo();
        const old = d.kind;
        d.kind = e.target.value;
        if (d.kind === 'ladder' && old !== 'ladder') Object.assign(d, ladderDefaultsObj());
        rebuild(); showProps();
      });
      on('dLadder', e => { pushUndo(); d.ladder = e.target.checked; rebuild(); });
      on('dTag', e => { pushUndo(); d.tag = e.target.value; rebuild(); });
      on('dEndCap', e => { pushUndo(); d.endCap = e.target.value; rebuild(); });
      on('dCapType', e => { pushUndo(); d.capType = e.target.value; rebuild(); });
      on('dDn', e => { pushUndo(); d.dn = +e.target.value; rebuild(); });
      on('dBase', e => { pushUndo(); d.baseH = Math.max(0.15, Math.min(2.0, +e.target.value || 0.55)); rebuild(); });
      on('dH', e => {
        pushUndo();
        d.h = d.kind === 'ladder'
          ? Math.max(0.3, Math.min(12, +e.target.value || 1.6))
          : +e.target.value;
        rebuild();
        if (d.kind === 'ladder') syncLadderHint(d);
      });
      on('dLen', e => { pushUndo(); d.len = +e.target.value; rebuild(); });
      on('dX', e => { pushUndo(); d.x = +e.target.value; rebuild(); });
      on('dY', e => { pushUndo(); d.y = Math.max(0, Math.min(60, +e.target.value || 0)); rebuild(); });
      on('dZ', e => { pushUndo(); d.z = +e.target.value; rebuild(); });
      if (d.kind === 'ladder') {
        on('dForm', e => { pushUndo(); d.form = e.target.value; rebuild(); showProps(); });
        on('dSteps', e => { pushUndo(); d.steps = Math.max(2, Math.min(40, Math.round(+e.target.value || 5))); rebuild(); syncLadderHint(d); });
        on('dLadLen', e => { pushUndo(); d.len = Math.max(0.4, Math.min(30, +e.target.value || 1.2)); rebuild(); syncLadderHint(d); });
        on('dWidth', e => { pushUndo(); d.w = Math.max(0.4, Math.min(2.4, +e.target.value || 0.85)); rebuild(); });
        on('dRot', e => { pushUndo(); d.rot = Math.max(-180, Math.min(180, +e.target.value || 0)); rebuild(); });
        on('dTone', e => { pushUndo(); d.tone = e.target.value; rebuild(); });
        // 斜爬梯：倾角与水平投影联动，改倾角就按勾股关系写回长度
        on('dAngle', e => {
          pushUndo();
          if (d.form === 'vertical') {
            // 直爬梯（陡梯+平台）：改倾角时保留平台进深，只改梯段投影
            const H = Math.max(0.3, Math.min(12, +d.h || 1.6));
            const n = Math.max(2, Math.min(40, Math.round(+d.steps || 5)));
            const prev = ladderDims(d);
            const a = Math.max(45, Math.min(80, +e.target.value || 66));
            const run = H / Math.tan(a * D2R);
            d.angle = a;
            d.len = Math.max(0.4, run - run / n + prev.deckD);
          } else {
            const a = Math.max(35, Math.min(80, +e.target.value || 62));
            const H = Math.max(0.3, Math.min(12, +d.h || 1.6));
            d.angle = a;
            d.len = Math.max(0.4, H / Math.tan(a * D2R) + 0.24);
          }
          rebuild(); syncLadderHint(d);
        });
        on('dRail', e => { pushUndo(); d.rail = e.target.checked; rebuild(); });
        on('dGuard', e => { pushUndo(); d.guard = e.target.checked; rebuild(); });
        on('dHideStair', e => { pushUndo(); d.hideStair = e.target.checked; rebuild(); });
        on('dHideSide', e => { pushUndo(); d.hideSide = e.target.checked; rebuild(); });
        on('dHideTail', e => { pushUndo(); d.hideTail = e.target.checked; rebuild(); });
        on('dTailStair', e => { pushUndo(); d.tailStair = e.target.checked; rebuild(); });
      }
      const addNoz = el('dNozAdd');
      if (addNoz) addNoz.onclick = () => {
        pushUndo();
        d.nozzles = d.nozzles || [];
        const id = nid();
        d.nozzles.push({ id: id, mode: 'side', ang: 0, hy: 0.5, dn: 0.1, len: 0.3, blind: false });
        d.nozSel = id;
        rebuild(); showProps();
      };
      box.querySelectorAll('.nzrow').forEach(row => {
        row.onclick = () => { d.nozSel = row.dataset.id; showProps(); };
      });
      on('nzMode', e => {
        if (!nzSel) return;
        pushUndo(); nzSel.mode = e.target.value;
        rebuild(); showProps();
      });
      on('nzAng', e => { if (!nzSel) return; pushUndo(); nzSel.ang = +e.target.value; rebuild(); showProps(); });
      on('nzHy', e => { if (!nzSel) return; pushUndo(); const lo = d.kind === 'vesselH' ? 0.02 : 0.08, hi = d.kind === 'vesselH' ? 0.98 : 0.92; nzSel.hy = Math.max(lo, Math.min(hi, +e.target.value / 100)); rebuild(); showProps(); });
      on('nzDn', e => { if (!nzSel) return; pushUndo(); nzSel.dn = Math.max(0.02, Math.min(0.9, +e.target.value / 1000)); rebuild(); showProps(); });
      on('nzLen', e => { if (!nzSel) return; pushUndo(); nzSel.len = Math.max(0.06, Math.min(0.8, +e.target.value)); rebuild(); showProps(); });
      on('nzBlind', e => { if (!nzSel) return; pushUndo(); nzSel.blind = e.target.checked; rebuild(); });
      const nzDel = el('nzDel');
      if (nzDel) nzDel.onclick = () => {
        pushUndo();
        d.nozzles = (d.nozzles || []).filter(n => n.id !== nzSel.id);
        d.nozSel = null;
        rebuild(); showProps();
      };
      el('dDel').onclick = () => { pushUndo(); ST.devices = ST.devices.filter(o => o.id !== d.id); ST.sel = null; rebuild(); showProps(); };
    } else if (md) {
      const live = () => { fbxApplyTransform(md); updateSelBox(); scheduleAutosave(); };
      const inp = (id2, fn) => { const e = el(id2); if (e) e.addEventListener('input', fn); };
      // 三轴旋转：改角度后按包围盒最低点回落，保证倾斜的模型不悬空/不穿地
      const rotEdit = (key, e) => {
        let minY = null;
        if (md.group) {
          const box = new T.Box3().setFromObject(md.group);
          if (!box.isEmpty()) minY = box.min.y;
        }
        md[key] = +e.target.value || 0;
        fbxApplyTransform(md);
        fbxReground(md, minY);
        updateSelBox(); scheduleAutosave();
      };
      inp('mX', e => { if (md.group) md.group.position.x = +e.target.value || 0; live(); });
      inp('mZ', e => { if (md.group) md.group.position.z = +e.target.value || 0; live(); });
      inp('mY', e => { if (md.group) md.group.position.y = +e.target.value || 0; live(); });
      inp('mRotX', e => rotEdit('rotX', e));
      inp('mRotY', e => rotEdit('rotY', e));
      inp('mRotZ', e => rotEdit('rotZ', e));
      inp('mScale', e => { md.scale = Math.max(0.001, Math.min(1000, +e.target.value || 1)); live(); });
      // 参数化构件滑块：改一个参数即重建几何（防抖），保留位置/材质微调
      if (pDef && md.params) {
        let prTimer = null;
        pDef.forEach(d => {
          const ei = el('pr_' + d.k), sp = el('pr_' + d.k + 'V');
          if (!ei) return;
          ei.addEventListener('input', e => {
            let v = +e.target.value;
            v = Math.max(d.min, Math.min(d.max, v));
            if (sp) sp.textContent = d.step >= 1 ? Math.round(v) : v.toFixed(2);
            md.params[d.k] = v;
            clearTimeout(prTimer);
            prTimer = setTimeout(() => { pushUndo(); libRebuildParams(md); }, 180);
          });
        });
        const rst = el('prReset');
        if (rst) rst.onclick = () => {
          pushUndo();
          pDef.forEach(d => { md.params[d.k] = d.def; });
          libRebuildParams(md); showProps();
        };
      }
      on('mShow', e => { if (md.group) md.group.visible = e.target.checked; md.visible = e.target.checked; updateSelBox(); scheduleAutosave(); });
      on('mDS', e => { md.doubleSide = e.target.checked; fbxApplyFlags(md); scheduleAutosave(); });
      on('mShadow', e => { md.castShadow = e.target.checked; fbxApplyFlags(md); scheduleAutosave(); });
      on('mSheet', e => {
        md.sheetFix = !!e.target.checked;
        fbxApplySheetFix(md);
        scheduleAutosave();
        hint(md.sheetFix ? '已开启防闪烁：薄片材质加了深度偏移' : '已关闭防闪烁');
      });
      /* ---- 材质微调 ---- */
      const mtPickBtn = el('mtPick');
      if (mtPickBtn) mtPickBtn.onclick = () => {
        ST.matPick = !ST.matPick;
        renderer.domElement.style.cursor = ST.matPick ? 'crosshair' : (ST.mode === 'select' ? 'grab' : 'crosshair');
        showProps();
        if (ST.matPick) hint('吸管已开启：在模型上点一下要调的那块，材质会自动切过去');
      };
      const mtSel = el('mtSel');
      if (mtSel) mtSel.addEventListener('change', e => { md.matSel = +e.target.value; showProps(); });
      const mtUp = el('mtUp');
      if (mtUp) mtUp.onclick = () => {
        const it = fbxMatOf(md, md.matSel);
        if (!it) return;
        pushUndo();
        if (fbxUpgradeMat(md, it)) { fbxApplyMatTune(md); hint('已升级为 PBR 物理材质，粗糙度 / 金属度 / 清漆都可以调了'); }
        else hint('当前材质已是 PBR');
        scheduleAutosave(); showProps();
      };
      // 取当前材质；phys 类参数（清漆/高光）需要 Physical，不是就先升级再取一次
      const mtCur = phys => {
        let it = fbxMatOf(md, md.matSel);
        if (!it) return null;
        if (phys && !it.m.isMeshPhysicalMaterial) {
          fbxUpgradeMat(md, it);
          it = fbxMatOf(md, md.matSel);
        }
        return it;
      };
      const mtRange = (id2, key, opt) => {
        const r = el(id2); if (!r) return;
        const fmt = (opt && opt.fmt) || (v => (+v).toFixed(2));
        r.addEventListener('pointerdown', pushUndo);
        r.addEventListener('input', e => {
          const it = mtCur(opt && opt.phys); if (!it) return;
          const v = +e.target.value;
          const t = fbxTune(md, it.key);
          t[key] = v;
          // 拖动 Alpha 裁切阈值视为重新启用遮罩，否则开关处于关闭时滑杆没有效果
          if (key === 'at' && v > 0 && t.ta === 0) delete t.ta;
          // 平铺锁：改 U 时同步 V
          if (t.rlock && (key === 'ru' || key === 'rv')) {
            t.ru = v; t.rv = v;
            const ru = el('mtRu'), rv = el('mtRv');
            if (ru) ru.value = v;
            if (rv) rv.value = v;
            const rvL = el('mtRvV'); if (rvL) rvL.textContent = fmt(v);
          }
          const lb = el(id2 + 'V'); if (lb) lb.textContent = fmt(v);
          fbxApplyMatTune(md); scheduleAutosave();
        });
      };
      mtRange('mtBri', 'bri');
      mtRange('mtSat', 'sat');
      mtRange('mtR', 'r');
      mtRange('mtMt', 'mt');
      mtRange('mtE', 'e');
      mtRange('mtO', 'o');
      mtRange('mtAT', 'at');
      mtRange('mtCC', 'cc', { phys: true });
      mtRange('mtCCR', 'ccr', { phys: true });
      mtRange('mtSI', 'si', { phys: true });
      mtRange('mtEnv', 'env');
      mtRange('mtNs', 'ns');
      mtRange('mtBs', 'bs');
      mtRange('mtRu', 'ru');
      mtRange('mtRv', 'rv');
      mtRange('mtRot', 'rot', { fmt: v => (+v).toFixed(0) });
      // 平铺 U/V 联动锁
      const mtLock = el('mtLock');
      if (mtLock) mtLock.onclick = () => {
        const it = fbxMatOf(md, md.matSel); if (!it) return;
        const t = fbxTune(md, it.key);
        t.rlock = !t.rlock;
        mtLock.textContent = t.rlock ? '锁' : '链';
        if (t.rlock) {
          const v = el('mtRu') ? +el('mtRu').value : 1;
          t.rv = v;
          const rv = el('mtRv'); if (rv) rv.value = v;
          const rvL = el('mtRvV'); if (rvL) rvL.textContent = (+v).toFixed(2);
          fbxApplyMatTune(md); scheduleAutosave();
        }
      };
      const mtSide = el('mtSide');
      if (mtSide) mtSide.addEventListener('change', e => {
        const it = fbxMatOf(md, md.matSel); if (!it) return;
        pushUndo();
        fbxTune(md, it.key).side = +e.target.value;
        fbxApplyMatTune(md); scheduleAutosave();
      });
      const mtFlag = (id2, key) => {
        const c = el(id2); if (!c) return;
        c.addEventListener('change', e => {
          const it = fbxMatOf(md, md.matSel); if (!it) return;
          pushUndo();
          fbxTune(md, it.key)[key] = e.target.checked ? 1 : 0;
          fbxApplyMatTune(md); scheduleAutosave();
        });
      };
      mtFlag('mtFlat', 'flat');
      mtFlag('mtWire', 'wire');
      // 折叠状态写回 matOpenState，重建面板时保持展开情况
      document.querySelectorAll('#props details.mtg').forEach(d => {
        d.addEventListener('toggle', () => {
          matOpenState[d.getAttribute('data-mtg')] = d.open;
        });
      });
      const mtC = el('mtColor');
      if (mtC) {
        mtC.addEventListener('pointerdown', pushUndo);
        mtC.addEventListener('input', e => {
          const it = fbxMatOf(md, md.matSel); if (!it) return;
          const t = fbxTune(md, it.key);
          if (t.c0 == null && it.m.color) t.c0 = '#' + it.m.color.getHexString();
          t.c = e.target.value;
          fbxApplyMatTune(md); scheduleAutosave();
        });
      }
      const mtEc = el('mtEc');
      if (mtEc) {
        mtEc.addEventListener('pointerdown', pushUndo);
        mtEc.addEventListener('input', e => {
          const it = fbxMatOf(md, md.matSel); if (!it) return;
          fbxTune(md, it.key).ec = e.target.value;
          fbxApplyMatTune(md); scheduleAutosave();
        });
      }
      const mtRst = el('mtColorRst');
      if (mtRst) mtRst.onclick = () => {
        const it = fbxMatOf(md, md.matSel); if (!it) return;
        const t = fbxTune(md, it.key);
        if (t.c0 && it.m.color) { it.m.color.set(t.c0); it.m.needsUpdate = true; }
        delete t.c; delete t.c0;
        scheduleAutosave(); showProps();
      };
      const mtMap = el('mtMap');
      if (mtMap) mtMap.addEventListener('change', e => {
        const it = fbxMatOf(md, md.matSel); if (!it) return;
        const t = fbxTune(md, it.key);
        const v = e.target.value;
        if (v === '__none') { t.map = 0; delete t.mapName; fbxApplyMatTune(md); }
        else if (v === '__keep') { t.map = 1; delete t.mapName; fbxApplyMatTune(md); }
        else { t.map = 2; t.mapName = v; fbxSetMatMap(md, it, v); }
        scheduleAutosave();
      });
      // 透明遮罩开关：关 = 强制不透明；开 = 按当前遮罩贴图/Alpha 通道恢复透明
      const mtAlpha = el('mtAlpha');
      if (mtAlpha) mtAlpha.addEventListener('change', e => {
        const it = fbxMatOf(md, md.matSel); if (!it) return;
        pushUndo();
        const t = fbxTune(md, it.key);
        t.ta = e.target.checked ? 1 : 0;
        if (t.ta) {
          // 漫反射贴图自带 Alpha 时直接用原图的 Alpha（three 会自动乘入），
          // 不要再挂一张由 Alpha 生成的 alphaMap，否则透明度会被平方，边缘过透。
          if (!it.m.alphaMap && it.m.map && !it.m.userData.__amAuto) {
            const info = fbxTexAlphaInfo(it.m.map);
            if (info && info.any) it.m.userData.__amAuto = 'diffuse';
          }
        }
        fbxApplyMatTune(md); scheduleAutosave(); showProps();
      });
      const mtAlphaMap = el('mtAlphaMap');
      if (mtAlphaMap) mtAlphaMap.addEventListener('change', e => {
        const it = fbxMatOf(md, md.matSel); if (!it) return;
        pushUndo();
        const t = fbxTune(md, it.key);
        const v = e.target.value;
        t.am = v;
        delete t.ta;   // 选了具体遮罩就视为开启，避免被之前的「关闭」状态压住
        if (v === '__none') t.ta = 0;
        fbxSetAlphaMap(md, it, v);
        fbxApplyMatTune(md); scheduleAutosave(); showProps();
      });
      const mtAutoN = el('mtAutoN');
      if (mtAutoN) mtAutoN.onclick = () => {
        const it = fbxMatOf(md, md.matSel); if (!it) return;
        if (!it.m.map) { hint('该材质没有漫反射贴图，无法生成法线'); return; }
        pushUndo();
        const t = fbxTune(md, it.key);
        if (t.an) {
          fbxApplyAutoNormal(md, it, { an: 0 });
          delete t.an;
          hint('已恢复原法线贴图');
        } else {
          t.an = 1;
          fbxApplyAutoNormal(md, it, t);
          if (it.m.normalMap && it.m.normalMap === it.m.userData.__anOwn) hint('已按漫反射生成法线，强度用法线强度滑杆调');
          else hint('这张贴图读不出像素（可能是跨域图片），无法生成法线');
        }
        scheduleAutosave(); showProps();
      };
      const mtReset = el('mtReset');
      if (mtReset) mtReset.onclick = () => {
        const it = fbxMatOf(md, md.matSel); if (!it) return;
        const t = md.matTune && md.matTune[it.key];
        if (!t) { hint('当前材质还没有调整过'); return; }
        pushUndo();
        // 自动法线要先卸掉，否则会把生成的贴图当成「原法线」再还原一次
        fbxApplyAutoNormal(md, it, { an: 0 });
        // 手动指定的遮罩也要换回模型原贴图，否则「重置」后仍挂着自定义遮罩
        if (it.m.userData.__amCustom) {
          it.m.alphaMap = it.m.userData.__am0 || null;
          delete it.m.userData.__amCustom;
          delete it.m.userData.__amCheckedA;
          delete it.m.userData.__amCheckedD;
        }
        if (t.__o) fbxMatRestore(it.m, t.__o);
        else {
          // 旧版本存档没有出厂快照：至少把本面板改过的项还原
          it.m.opacity = 1; it.m.transparent = !!it.m.alphaMap;
          it.m.alphaTest = 0; it.m.needsUpdate = true;
        }
        delete md.matTune[it.key];
        fbxAutoAlphaMats(md);
        fbxApplySheetFix(md);
        scheduleAutosave(); showProps();
        hint('已恢复该材质的出厂参数');
      };
      const mtAll = el('mtAll');
      if (mtAll) mtAll.onclick = () => {
        const it = fbxMatOf(md, md.matSel); if (!it) return;
        const src = md.matTune && md.matTune[it.key];
        if (!src) { hint('当前材质还没有可复制的调整'); return; }
        pushUndo();
        // 复制除颜色、贴图、出厂快照之外的所有参数
        const keys = ['bri', 'sat', 'r', 'mt', 'e', 'ec', 'o', 'ta', 'at', 'cc', 'ccr', 'si', 'env', 'ns', 'bs', 'ru', 'rv', 'rot', 'side', 'flat', 'wire'];
        let n = 0;
        fbxMatList(md).forEach(x => {
          if (x.key === it.key) return;
          const dst = fbxTune(md, x.key);
          keys.forEach(k => { if (src[k] !== undefined) dst[k] = src[k]; });
          n++;
        });
        fbxApplyMatTune(md); scheduleAutosave();
        hint('质感 / 贴图平铺 / 渲染参数已复制到其余 ' + n + ' 个材质（颜色与贴图选择保留各自设置）');
      };
      el('mFocus').onclick = () => fbxFocus(md);
      const riBtn = el('mReimport');
      if (riBtn) riBtn.onclick = () => fbxReimportPick(md);
      el('mDel').onclick = () => fbxDelete(md);
    } else if (mk) {
      on('mkTone', e => {
        pushUndo();
        mk.tone = MARK_TONES[e.target.value] ? e.target.value : 'red';
        ST.defaults.markTone = mk.tone; syncMarkDefUI();
        rebuild(); showProps();
      });
      on('mkW', e => { pushUndo(); mk.w = Math.max(0.05, Math.min(1.5, +e.target.value || MARK_DEF.w)); rebuild(); });
      on('mkSeg', e => { pushUndo(); mk.seg = Math.max(0.1, Math.min(5, +e.target.value || MARK_DEF.seg)); rebuild(); });
      el('mkRev').onclick = () => { pushUndo(); mk.pts.reverse(); rebuild(); showProps(); };
      el('mkDup').onclick = () => {
        pushUndo();
        const cp = { id: nid(), pts: mk.pts.map(q => [q[0] + 1, q[1], q[2] + 1]), tone: mk.tone, w: mk.w, seg: mk.seg };
        ST.marks.push(cp);
        ST.sel = { type: 'mark', id: cp.id };
        rebuild(); showProps();
        hint('已复制标线（偏移 1 m），可直接拖动带身挪到目标位置');
      };
      el('mkDel').onclick = () => { pushUndo(); ST.marks = ST.marks.filter(o => o.id !== mk.id); ST.sel = null; rebuild(); showProps(); };
    }
    // UI v4：右侧标题与计数随选择更新，不改变原属性 HTML 与事件
    const selObj = p || v || fl || d || md || mk;
    document.body.classList.toggle('has-selection', !!selObj);
    const typeNames = { p: '管道', v: '阀门', fl: '法兰', d: '设备', md: '模型', mk: '地面标线' };
    const kind = p ? 'p' : v ? 'v' : fl ? 'fl' : d ? 'd' : md ? 'md' : mk ? 'mk' : '';
    const typeEl = el('uiInspType'), nameEl = el('uiInspName');
    if (typeEl) typeEl.textContent = kind ? typeNames[kind] : '检查器';
    if (nameEl) nameEl.textContent = p ? ('管段 · DN' + Math.round(p.dn * 1000))
      : v ? ('阀门 · ' + (({ plug: '蜗轮球阀', auto: '电动闸阀', wheel: '手动闸阀', globe: '截止阀', ball: '球阀', butterfly: '蝶阀', check: '止回阀', slurry: '泥浆阀' })[v.kind] || v.kind))
      : fl ? ('法兰 · ' + (fl.kind === 'single' ? '单片' : '成对'))
      : d ? ('设备 · ' + (d.kind === 'ladder' ? ('梯子 · ' + ((LADDER_FORMS.find(f => f.v === (d.form || 'platform')) || LADDER_FORMS[0]).t.split('（')[0])) : (({ vesselV: '立式筒体', vesselH: '卧式筒体', vent: '放空立管' })[d.kind] || d.kind)))
      : md ? (md.name || '模型')
      : mk ? ('地面标线 · ' + (MARK_TONES[mk.tone] || MARK_TONES.red).name) : '未选择对象';
    updateLen();
    if (window.__pfV4Props) window.__pfV4Props({ p, v, fl, d, md, mk, title });
    if (window.__pfV4SyncToolOptions) window.__pfV4SyncToolOptions();
  }

  /* ---------------- 外部 FBX 模型 ---------------- */
  const FBX_TEX_PLACEHOLDER = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const fbxEnt = (name, file) => {
    const clean = String(name || '').replace(/\\/g, '/');
    const bn = clean.split('/').pop().toLowerCase();
    return { name: clean, basename: bn, stem: bn.replace(/\.[a-z0-9]+$/i, ''), file: file, _url: null };
  };
  const fbxBaseOf = p => {
    try { p = decodeURIComponent(String(p || '')); } catch (e) {}
    return p.split('?')[0].replace(/\\/g, '/').split('/').pop().toLowerCase();
  };
  const fbxNormPath = p => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  function fbxReleaseTex(entry) {
    if (!entry || !entry._url) return;
    try { URL.revokeObjectURL(entry._url); } catch (e) {}
    entry._url = null;
  }
  function fbxFindTex(files, url) {
    if (!files || !files.length) return null;
    let raw = String(url || '');
    try { raw = decodeURIComponent(raw); } catch (e) {}
    const path = fbxNormPath(raw.split('?')[0]);
    const bn = path.split('/').pop();
    if (!bn) return null;
    let hit = null;
    // 1) 选了贴图文件夹时保留相对路径，优先按完整路径后缀匹配
    for (const f of files) {
      const fn = fbxNormPath(f.name);
      if (fn === path || fn.endsWith('/' + path)) hit = f;   // 后加入的覆盖先加入的
    }
    if (hit) return hit;
    // 2) FBXLoader 对外置图只保留文件名，按 basename 匹配；同名时取最后加入的（即最新指定）
    for (const f of files) if (f.basename === bn) hit = f;
    if (hit) return hit;
    // 3) 扩展名不一致时按主名匹配（FBX 写 .tga、用户给 .png 等）
    const stem = bn.replace(/\.[a-z0-9]+$/i, '');
    for (const f of files) if (f.stem === stem) hit = f;
    return hit;
  }
  function fbxTexURL(entry) {
    if (!entry || !entry.file) return null;
    // URL 直接挂在条目上：重新指定的同名文件拿到新 blob，不会命中旧缓存
    if (!entry._url) entry._url = URL.createObjectURL(entry.file);
    return entry._url;
  }
  function fbxManager(texFiles, misses, matches) {
    const mgr = new T.LoadingManager();
    mgr.setURLModifier(url => {
      if (!url) return url;
      if (/^(blob:|data:)/i.test(url)) return url;
      if (/^(https?:)?\/\//i.test(url)) return url;   // 允许直接引用网络贴图
      const bn = fbxBaseOf(url);
      const ent = fbxFindTex(texFiles, url);
      if (ent) {
        if (bn && matches) matches.set(bn, ent.name);
        return fbxTexURL(ent) || url;
      }
      if (bn && /\.(png|jpg|jpeg|tga|bmp|webp|gif|tif|tiff|psd)$/i.test(bn)) misses.add(bn);
      return FBX_TEX_PLACEHOLDER;
    });
    if (T.TGALoader) {
      try { mgr.addHandler(/\.tga$/i, new T.TGALoader(mgr)); } catch (e) {}
    }
    return mgr;
  }
  const fbxMaterialsOf = o => Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
  // 吸管高亮期间网格的 material 被临时换掉，读材质一律走原始材质，避免列表/拾取串味
  const fbxRealMatsOf = o => {
    const src = (o.userData && o.userData.__hiMat) || o.material;
    return Array.isArray(src) ? src : (src ? [src] : []);
  };
  const fbxTexKeys = ['map', 'normalMap', 'bumpMap', 'emissiveMap', 'specularMap', 'alphaMap', 'aoMap', 'displacementMap', 'roughnessMap', 'metalnessMap'];
  // 修复 FBX 几何体里的非法顶点法线（零向量/NaN/Inf）：个别退化面会带出 (0,0,0) 法线，
  // 片元着色器 normalize(0) 得到 NaN，写入 HDR 缓冲后被 Bloom 模糊扩散成纯黑方块（旋转时偶发闪烁）。
  // 只修补非法顶点：优先取相邻三角面的几何法线，其次取同面其它有效顶点的法线，其余法线保持原样。
  function fbxFixBadNormals(geo) {
    if (!geo || !geo.attributes || !geo.attributes.normal) return 0;
    const nor = geo.attributes.normal, pos = geo.attributes.position;
    if (!pos || !nor.array || nor.itemSize !== 3) return 0;
    const a = nor.array, n = nor.count;
    const bad = [];
    for (let i = 0; i < n; i++) {
      const o = i * 3, x = a[o], y = a[o + 1], z = a[o + 2];
      const L2 = x * x + y * y + z * z;
      if (!(L2 > 1e-12) || !(L2 < 1e20)) bad.push(i);
    }
    if (!bad.length) return 0;
    const badSet = new Set(bad);
    const acc = new Map(), fb = new Map();
    bad.forEach(i => { acc.set(i, [0, 0, 0]); fb.set(i, [0, 0, 0]); });
    const idx = geo.index, pa = pos.array, stride = pos.itemSize || 3;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(n / 3);
    const getI = k => idx ? idx.getX(k) : k;
    const getP = i => [pa[i * stride], pa[i * stride + 1], pa[i * stride + 2]];
    for (let t = 0; t < triCount; t++) {
      const i0 = getI(t * 3), i1 = getI(t * 3 + 1), i2 = getI(t * 3 + 2);
      if (!(i0 < n && i1 < n && i2 < n)) continue;
      if (!badSet.has(i0) && !badSet.has(i1) && !badSet.has(i2)) continue;
      const p0 = getP(i0), p1 = getP(i1), p2 = getP(i2);
      const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
      const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
      const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
      const tri = [i0, i1, i2];
      for (let c = 0; c < 3; c++) {
        const vi = tri[c];
        if (!badSet.has(vi)) continue;
        const A = acc.get(vi);
        A[0] += fx; A[1] += fy; A[2] += fz;
        const F = fb.get(vi);
        for (let d = 0; d < 3; d++) {
          const vj = tri[d];
          if (vj === vi || badSet.has(vj)) continue;
          F[0] += a[vj * 3]; F[1] += a[vj * 3 + 1]; F[2] += a[vj * 3 + 2];
        }
      }
    }
    // 最后兜底：该几何体有效法线的平均方向
    let gx = 0, gy = 0, gz = 0;
    for (let i = 0; i < n; i++) {
      if (badSet.has(i)) continue;
      const x = a[i * 3], y = a[i * 3 + 1], z = a[i * 3 + 2];
      if (x * x + y * y + z * z > 1e-12) { gx += x; gy += y; gz += z; }
    }
    const gl = Math.hypot(gx, gy, gz);
    const def = gl > 1e-6 ? [gx / gl, gy / gl, gz / gl] : [0, 0, 1];
    bad.forEach(i => {
      let v = acc.get(i);
      let L = Math.hypot(v[0], v[1], v[2]);
      if (!(L > 1e-6)) { v = fb.get(i); L = Math.hypot(v[0], v[1], v[2]); }
      if (!(L > 1e-6)) { v = def; L = 1; }
      const o = i * 3;
      a[o] = v[0] / L; a[o + 1] = v[1] / L; a[o + 2] = v[2] / L;
    });
    nor.needsUpdate = true;
    return bad.length;
  }
  function fbxParseGroup(md) {
    const misses = new Set(), matches = new Map();
    const mgr = fbxManager(md.texFiles, misses, matches);
    const loader = new T.FBXLoader(mgr);
    const root = loader.parse(md.bytes, '');
    // 模型自带的灯光/相机会干扰站场布光，直接剔除
    const junk = [];
    root.traverse(o => { if (o.isLight || o.isCamera) junk.push(o); });
    junk.forEach(o => { if (o.parent) o.parent.remove(o); });
    const orient = new T.Group();
    orient.rotation.x = md.up === 'Z' ? -PI / 2 : 0;
    orient.add(root);
    const holder = new T.Group();
    holder.name = '模型·' + (md.name || 'FBX');
    holder.add(orient);
    holder.rotation.set((+md.rotX || 0) * D2R, (+md.rotY || 0) * D2R, (+md.rotZ || 0) * D2R);
    holder.scale.setScalar(+md.scale || 1);
    holder.updateMatrixWorld(true);

    const geos = new Set(), mats = new Set(), texs = new Set();
    let meshes = 0, tris = 0;
    holder.traverse(o => {
      if (o.isMesh || o.isLine) {
        if (o.geometry) {
          if (o.isMesh && !geos.has(o.geometry)) { try { fbxFixBadNormals(o.geometry); } catch (e) {} }
          geos.add(o.geometry);
          if (o.isMesh && o.geometry.attributes && o.geometry.attributes.position) {
            meshes++;
            const n = o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count;
            tris += Math.floor(n / 3);
          }
        }
        fbxMaterialsOf(o).forEach(m => {
          if (!m || !m.isMaterial) return;
          mats.add(m);
          if (m.userData.origSide == null) m.userData.origSide = m.side;
          fbxTexKeys.forEach(k => { if (m[k] && m[k].isTexture) texs.add(m[k]); });
        });
      }
    });
    md.meshes = meshes;
    md.tris = tris;
    md.texCount = texs.size;
    md.misses = misses;
    md.texMatches = matches;
    md._geos = geos; md._mats = mats; md._texs = texs;
    md.group = holder;
    try { fbxEnsurePBRMats(md); } catch (e) { console.warn('自动转 PBR 失败', e); }
    holder.userData.sel = { type: 'model', id: md.id };
    holder.traverse(o => { if (o.isMesh) o.userData.sel = { type: 'model', id: md.id }; });
    // 原始尺寸（去掉缩放），用于属性卡显示
    const box = new T.Box3().setFromObject(holder);
    const sz = box.isEmpty() ? new T.Vector3() : box.getSize(new T.Vector3());
    const k = Math.max(1e-9, +md.scale || 1);
    md.size = [sz.x / k, sz.y / k, sz.z / k];
    fbxApplyFlags(md);
    fbxApplySheetFix(md);
    // 贴图是异步加载的：等全部贴图到位再补透明（漫反射 Alpha / 不透明度贴图的 Alpha 通道）
    // 同时暴露 _texReady：预热渲染前等贴图解码完成，把贴图上传/透明检测也放到后台，避免全息实体化阶段集中卡顿
    var __texDone = false, __texWaiters = [];
    var __finishTex = function () {
      if (__texDone) return;
      __texDone = true;
      var ws = __texWaiters; __texWaiters = [];
      ws.forEach(function (r) { try { r(); } catch (e) {} });
    };
    md._texReady = new Promise(function (res) {
      __texWaiters.push(res);
      // 没有任何外部贴图时 onLoad 不会触发，稍后直接完成；兜底 4s 防个别坏图卡住
      setTimeout(function () { if (!mgr.itemsTotal || mgr.itemsLoaded >= mgr.itemsTotal) __finishTex(); }, 60);
      setTimeout(__finishTex, 4000);
    });
    mgr.onLoad = () => { try { fbxAutoAlphaMats(md); } catch (e) {} __finishTex(); };
    fbxAutoAlphaMats(md);
    return holder;
  }
  /* ---------- 导入模型的材质微调 ----------
     外部 FBX 的材质由 FBXLoader 每次解析独立创建（md._mats），
     所以可以按模型单独调色/调质感，不会串到其它模型上。
     参数存在 md.matTune（以「材质名#首次出现序号」为 key，重建后仍能对上），
     随 fbxSnapshot / fbxMeta 一起存档，刷新或撤销后自动还原。 */
  // 材质面板分组折叠状态（不写进存档，纯 UI 记忆）
  var matOpenState = { look: true, tex: false, rend: false };
  function fbxMatList(md) {
    if (!md || !md.group) return [];
    const list = [], seen = new Map();
    md.group.traverse(o => {
      if (!o.isMesh && !o.isLine) return;
      fbxRealMatsOf(o).forEach(m => {
        if (!m || !m.isMaterial) return;
        let it = seen.get(m.uuid);
        if (!it) {
          it = {
            m: m, idx: list.length, uses: 0,
            name: m.name || ('材质 ' + (list.length + 1)),
            key: (m.name || ('材质' + (list.length + 1))) + '#' + list.length
          };
          seen.set(m.uuid, it); list.push(it);
        }
        it.uses++;
      });
    });
    return list;
  }
  function fbxMatOf(md, idx) {
    const list = fbxMatList(md);
    if (!list.length) return null;
    return list[Math.max(0, Math.min(list.length - 1, idx | 0))];
  }
  function fbxTune(md, key) {
    md.matTune = md.matTune || {};
    if (!md.matTune[key]) {
      md.matTune[key] = {};
      // 第一次调整时记下材质出厂参数，「重置」才能真的还原
      const it = fbxMatList(md).find(x => x.key === key);
      if (it && it.m) md.matTune[key].__o = fbxMatSnapshot(it.m);
    }
    return md.matTune[key];
  }
  // 材质出厂参数快照（重置用）
  function fbxMatSnapshot(m) {
    if (!m) return null;
    const tx = m.map ? { ru: m.map.repeat.x, rv: m.map.repeat.y, rot: m.map.rotation } : null;
    return {
      c: m.color ? '#' + m.color.getHexString() : null,
      r: m.roughness, mt: m.metalness,
      e: m.emissiveIntensity, ec: m.emissive ? '#' + m.emissive.getHexString() : null,
      o: m.opacity,
      tr: !!m.transparent,
      at: m.alphaTest || 0,
      hasAlphaMap: !!m.alphaMap,
      cc: m.clearcoat, ccr: m.clearcoatRoughness, si: m.specularIntensity, env: m.envMapIntensity,
      ns: m.normalScale ? m.normalScale.x : null, bs: m.bumpScale,
      side: m.side, flat: !!m.flatShading, wire: !!m.wireframe,
      bri: (m.userData && m.userData.__pfGrade) ? m.userData.__pfGrade.brightness.value : 1,
      sat: (m.userData && m.userData.__pfGrade) ? m.userData.__pfGrade.saturation.value : 1,
      hasMap: !!m.map, tx: tx
    };
  }
  function fbxMatRestore(m, s) {
    if (!m || !s) return;
    if (s.c && m.color) m.color.set(s.c);
    if (s.r != null && m.roughness !== undefined) m.roughness = s.r;
    if (s.mt != null && m.metalness !== undefined) m.metalness = s.mt;
    if (s.ec && m.emissive) m.emissive.set(s.ec);
    if (s.e != null && m.emissiveIntensity !== undefined) m.emissiveIntensity = s.e;
    if (s.o != null) { m.opacity = s.o; m.transparent = s.tr != null ? s.tr : (s.o < 0.999 || !!m.alphaMap); }
    if (s.at != null) m.alphaTest = +s.at;
    if (s.hasAlphaMap === false && m.alphaMap) m.alphaMap = null;
    else if (s.hasAlphaMap === true && !m.alphaMap && m.userData.__am0) m.alphaMap = m.userData.__am0;
    if (s.cc != null && m.clearcoat !== undefined) m.clearcoat = s.cc;
    if (s.ccr != null && m.clearcoatRoughness !== undefined) m.clearcoatRoughness = s.ccr;
    if (s.si != null && m.specularIntensity !== undefined) m.specularIntensity = s.si;
    if (s.env != null && m.envMapIntensity !== undefined) m.envMapIntensity = s.env;
    if (s.ns != null && m.normalScale) m.normalScale.set(s.ns, s.ns);
    if (s.bs != null && m.bumpScale !== undefined) m.bumpScale = s.bs;
    if (s.side != null) m.side = s.side;
    if (s.flat != null) m.flatShading = s.flat;
    if (s.wire != null) m.wireframe = s.wire;
    if (s.bri != null || s.sat != null) pfSetGrade(m, s.bri == null ? 1 : s.bri, s.sat == null ? 1 : s.sat);
    // 贴图开关
    if (s.hasMap === false && m.map) { m.userData.map0 = m.map; m.map = null; }
    else if (s.hasMap === true && !m.map && m.userData.map0) { m.map = m.userData.map0; }
    // 贴图平铺 / 旋转
    if (s.tx && m.map) {
      m.map.repeat.set(s.tx.ru, s.tx.rv);
      m.map.rotation = s.tx.rot;
      m.map.center.set(0.5, 0.5);
    }
    m.needsUpdate = true;
  }
  // 把 md.matTune 写回材质：重建、重载贴图、读档、撤销后都调用
  function fbxApplyMatTune(md) {
    if (!md || !md.group) return;
    fbxEnsurePBRMats(md);
    fbxMatList(md).forEach(it => {
      const m = it.m;
      if (!m) return;
      pfAttachGrade(m);
      const t = md.matTune && md.matTune[it.key];
      if (!t) { pfSetGrade(m, 1, 1); return; }
      let structural = false;   // 只有影响 shader 的改动才 needsUpdate，否则拖滑杆会反复重编译
      if (t.c && m.color && m.color.set) m.color.set(t.c);
      if (t.r != null && m.roughness !== undefined) m.roughness = +t.r;
      if (t.mt != null && m.metalness !== undefined) m.metalness = +t.mt;
      if (t.e != null && m.emissive && m.emissive.set) {
        // 自发光：关到 0 时回黑；开启时若材质本身没有自发光色，用白色打底，否则沿用原色
        if (+t.e <= 0) m.emissive.set(t.ec || 0x000000);
        else if (t.ec) m.emissive.set(t.ec);
        else if (!m.emissive.getHex()) m.emissive.set(0xffffff);
        if (m.emissiveIntensity !== undefined) m.emissiveIntensity = +t.e;
      } else if (t.ec && m.emissive && m.emissive.set && +t.e > 0) {
        m.emissive.set(t.ec);
      }
      if (t.o != null) {
        m.opacity = +t.o;
        // 有透明遮罩时不能因为不透明度拉回 1 就把 transparent 关掉，否则遮罩直接失效
        const hasAlpha = !!(m.alphaMap || m.userData.__amAuto === 'diffuse');
        const tr = +t.o < 0.999 || t.ta === 1 || (t.ta == null && hasAlpha);
        if (m.transparent !== tr) { m.transparent = tr; structural = true; }
      }
      // 透明开关（显式覆盖自动判断；关闭遮罩不等于关闭整体不透明度）
      if (t.ta != null) {
        const on = !!+t.ta;
        // 关闭前记住原裁切阈值，重新打开时还原
        if (!on && t.at == null && m.alphaTest > 0) t.at = m.alphaTest;
        const tr = on || m.opacity < 0.999;
        if (m.transparent !== tr) { m.transparent = tr; structural = true; }
      }
      // Alpha 裁切阈值：0 = 柔和透明；>0 = 低于阈值的像素直接丢弃（树叶/栏杆/镂空贴片）
      if (t.at != null) {
        const at = t.ta === 0 ? 0 : +t.at;
        if (m.alphaTest !== at) { m.alphaTest = at; structural = true; }
      }
      // 清漆 / 高光 / 环境反射（仅 Physical 有 clearcoat 与 specularIntensity）
      if (t.cc != null && m.clearcoat !== undefined) m.clearcoat = +t.cc;
      if (t.ccr != null && m.clearcoatRoughness !== undefined) m.clearcoatRoughness = +t.ccr;
      if (t.si != null && m.specularIntensity !== undefined) m.specularIntensity = +t.si;
      if (t.env != null && m.envMapIntensity !== undefined) m.envMapIntensity = +t.env;
      // 法线 / 凹凸强度
      if (t.ns != null && m.normalScale && m.normalScale.set) m.normalScale.set(+t.ns, +t.ns);
      if (t.bs != null && m.bumpScale !== undefined) m.bumpScale = +t.bs;
      // 贴图平铺 / 旋转：改 repeat、rotation 只影响 uv 变换矩阵，不需要重传贴图
      if (t.ru != null || t.rv != null || t.rot != null) {
        const texs = [m.map, m.normalMap, m.bumpMap, m.roughnessMap, m.metalnessMap, m.aoMap, m.emissiveMap, m.alphaMap];
        texs.forEach(tx => {
          if (!tx) return;
          if (t.ru != null) tx.repeat.x = +t.ru;
          if (t.rv != null) tx.repeat.y = +t.rv;
          if (t.rot != null) { tx.center.set(0.5, 0.5); tx.rotation = (+t.rot) * Math.PI / 180; }
        });
      }
      // 面朝向 / 平面着色 / 线框
      if (t.side != null && m.side !== +t.side) { m.side = +t.side; structural = true; }
      if (t.flat != null && !!m.flatShading !== !!t.flat) { m.flatShading = !!t.flat; structural = true; }
      if (t.wire != null && !!m.wireframe !== !!t.wire) { m.wireframe = !!t.wire; structural = true; }
      // 贴图开关
      if (t.map === 0) {
        if (m.map) { m.userData.map0 = m.map; m.map = null; structural = true; }
      } else if (t.map === 1) {
        if (!m.map && m.userData.map0) { m.map = m.userData.map0; structural = true; }
      }
      // 自动法线：从漫反射亮度生成（换贴图后要重新算，所以放在最后）
      if (t.an != null) fbxApplyAutoNormal(md, it, t);
      // 明暗 / 饱和度（统一通过 shader uniform 生效，无贴图纯色材质也适用）
      pfSetGrade(m, t.bri == null ? 1 : t.bri, t.sat == null ? 1 : t.sat);
      if (structural) m.needsUpdate = true;
    });
    if (md._sheetFix) fbxApplySheetFix(md);   // 微调可能改了透明/透明裁切，重新同步薄片的深度设置
  }
  // 自动把模型里的所有非 PBR 材质（Phong/Lambert/Basic 等）升级成 PBR Physical，
  // 并给所有 PBR 材质挂上明暗/饱和度分级；导入、读档、发布到展示端恢复时都会调用。
  function fbxEnsurePBRMats(md) {
    if (!md || !md.group) return 0;
    let n = 0, guard = 0;
    while (guard++ < 2000) {
      const list = fbxMatList(md);
      const bad = list.find(x => x.m && !x.m.isMeshStandardMaterial);
      if (!bad) break;
      if (!fbxUpgradeMat(md, bad)) break;
      n++;
    }
    fbxMatList(md).forEach(x => {
      if (x.m && x.m.isMeshStandardMaterial) pfAttachGrade(x.m);
    });
    return n;
  }
  // 老 FBX 常给 Phong/Lambert 材质，没有粗糙度/金属度；升级成 Physical 才能调清漆等质感
  // Physical 是 Standard 的超集，clearcoat 为 0 时不会多花开销
  function fbxUpgradeMat(md, it) {
    if (!it || !it.m || it.m.isMeshPhysicalMaterial) return false;
    const old = it.m;
    const std = new T.MeshPhysicalMaterial({
      name: old.name || '',
      color: old.color ? old.color.clone() : new T.Color(0xffffff),
      map: old.map || null,
      normalMap: old.normalMap || null,
      normalScale: old.normalScale ? old.normalScale.clone() : new T.Vector2(1, 1),
      bumpMap: old.bumpMap || null,
      bumpScale: old.bumpScale == null ? 0.001 : old.bumpScale,
      aoMap: old.aoMap || null,
      alphaMap: old.alphaMap || null,
      emissive: old.emissive ? old.emissive.clone() : new T.Color(0x000000),
      emissiveMap: old.emissiveMap || null,
      emissiveIntensity: old.emissiveIntensity == null ? 1 : old.emissiveIntensity,
      roughness: old.roughness == null ? 0.72 : old.roughness,
      metalness: old.metalness == null ? 0.04 : old.metalness,
      clearcoat: 0, clearcoatRoughness: 0.1,
      specularIntensity: 1, envMapIntensity: old.envMapIntensity == null ? 0.65 : Math.max(0.2, Math.min(1.4, old.envMapIntensity)),
      transparent: !!old.transparent,
      opacity: old.opacity == null ? 1 : old.opacity,
      alphaTest: old.alphaTest || 0,
      side: old.side,
      flatShading: !!old.flatShading,
      wireframe: !!old.wireframe,
      vertexColors: !!old.vertexColors
    });
    std.userData.origSide = old.userData.origSide != null ? old.userData.origSide : old.side;
    std.userData.map0 = old.userData.map0 || null;
    std.userData.__amAuto = old.userData.__amAuto || '';
    std.userData.__amCustom = !!old.userData.__amCustom;
    std.userData.__am0 = old.userData.__am0 || null;
    md.group.traverse(o => {
      if (!o.isMesh && !o.isLine) return;
      if (Array.isArray(o.material)) o.material = o.material.map(x => (x === old ? std : x));
      else if (o.material === old) o.material = std;
    });
    if (md._mats) { md._mats.delete(old); md._mats.add(std); }
    try { old.dispose(); } catch (e) {}
    return true;
  }
  // 用漫反射贴图的亮度当高度场，中心差分求梯度，重新编码成切线空间法线贴图。
  // 注意：直接把彩色漫反射塞进 normalMap 是错的——法线贴图的 RGB 是法线向量 XYZ，
  // 不是颜色，硬套会得到方向随机错乱的凹凸，看起来又脏又乱。
  function fbxNormalFromTex(tex, maxSize) {
    if (!tex || !tex.image) return null;
    const img = tex.image;
    const iw = img.width || img.naturalWidth || 0, ih = img.height || img.naturalHeight || 0;
    if (!iw || !ih) return null;
    const cap = maxSize || 512;
    const k = Math.min(1, cap / Math.max(iw, ih));
    const w = Math.max(2, Math.round(iw * k)), h = Math.max(2, Math.round(ih * k));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    try { ctx.drawImage(img, 0, 0, w, h); } catch (e) { return null; }
    let src;
    try { src = ctx.getImageData(0, 0, w, h); }
    catch (e) { return null; }   // 跨域贴图读不出像素
    const d = src.data;
    const lum = new Float32Array(w * h);
    for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
      lum[i] = (0.2126 * d[p] + 0.7152 * d[p + 1] + 0.0722 * d[p + 2]) / 255;
    }
    const out = ctx.createImageData(w, h);
    const o = out.data;
    const S = 1.6;   // 梯度放大：太小看不出起伏，太大满是噪点
    // 环绕采样，和 RepeatWrapping 的平铺方式一致，接缝处不会出现硬边
    const at = (x, y) => lum[((y + h) % h) * w + ((x + w) % w)];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const nx = (at(x - 1, y) - at(x + 1, y)) * S;
        const ny = (at(x, y + 1) - at(x, y - 1)) * S;   // canvas 的 y 向下、纹理 v 向上，正好抵消
        const len = Math.sqrt(nx * nx + ny * ny + 1) || 1;
        const i = (y * w + x) * 4;
        o[i] = Math.round((nx / len * 0.5 + 0.5) * 255);
        o[i + 1] = Math.round((ny / len * 0.5 + 0.5) * 255);
        o[i + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
        o[i + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);
    const nt = new T.CanvasTexture(cv);
    nt.wrapS = nt.wrapT = T.RepeatWrapping;
    nt.encoding = T.LinearEncoding;   // 法线贴图必须是线性，不能按 sRGB 解
    nt.anisotropy = tex.anisotropy || 1;
    // 和漫反射贴图对齐平铺与旋转，否则凹凸会和颜色对不上
    nt.repeat.copy(tex.repeat);
    nt.center.copy(tex.center);
    nt.rotation = tex.rotation;
    nt.needsUpdate = true;
    return nt;
  }
  // ---- 透明遮罩 ----
  // three 的 alphaMap 采样的是绿通道。3ds Max 里「漫反射贴图带 Alpha」或「不透明度贴图本身带 Alpha」时，
  // 遮罩实际存在 A 通道里，直接当 alphaMap 用会整片不透明；这里把 A 通道抽成灰度图再挂回去。
  // 另外 3ds Max 的「不透明度」通道常导出成 FBXLoader 不认识的属性（Opacity），会被整条丢掉，
  // 这种情况需要用户在材质面板的「遮罩贴图」里手动指到那张图。
  function fbxTexAlphaInfo(tex) {
    const img = tex && tex.image;
    if (!img) return null;
    let w = 0, h = 0, d = null;
    if (img.data && img.width && img.height) {
      w = img.width; h = img.height; d = img.data;   // TGALoader 等解码后的原始像素
    } else {
      const iw = img.width || img.naturalWidth || 0, ih = img.height || img.naturalHeight || 0;
      if (!iw || !ih) return null;   // 图还没解码完，等 onLoad 再判断
      const cap = 256, k = Math.min(1, cap / Math.max(iw, ih));
      w = Math.max(2, Math.round(iw * k)); h = Math.max(2, Math.round(ih * k));
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      try { ctx.drawImage(img, 0, 0, w, h); d = ctx.getImageData(0, 0, w, h).data; }
      catch (e) { return null; }   // 跨域图读不出像素
    }
    const px = w * h;
    if (!px || !d || d.length < px * 3) return null;
    const stride = Math.floor(d.length / px);
    if (stride < 4) return { w, h, d, any: false, min: 255 };
    let any = false, min = 255;
    for (let i = 3; i < d.length; i += stride) { const a = d[i]; if (a < min) min = a; if (a < 250) any = true; }
    return { w, h, d, any, min };
  }
  function fbxMaskFromInfo(info, tex) {
    if (!info || !info.any) return null;
    const cv = document.createElement('canvas');
    cv.width = info.w; cv.height = info.h;
    const ctx = cv.getContext('2d');
    if (!ctx) return null;
    const out = ctx.createImageData(info.w, info.h), o = out.data, d = info.d;
    for (let i = 0; i < o.length; i += 4) {
      const a = d[i + 3];
      o[i] = o[i + 1] = o[i + 2] = a; o[i + 3] = 255;
    }
    ctx.putImageData(out, 0, 0);
    const nt = new T.CanvasTexture(cv);
    nt.wrapS = nt.wrapT = T.RepeatWrapping;
    nt.encoding = T.LinearEncoding;
    nt.anisotropy = tex.anisotropy || 1;
    nt.repeat.copy(tex.repeat); nt.center.copy(tex.center); nt.rotation = tex.rotation;
    nt.flipY = tex.flipY;
    nt.needsUpdate = true;
    return nt;
  }
  // 贴图到位后自动补透明：alphaMap 取错通道的转灰度；漫反射贴图自带 Alpha 的直接开透明
  function fbxAutoAlphaMats(md) {
    if (!md || !md.group) return;
    const tunes = new Map();
    if (md.matTune) fbxMatList(md).forEach(x => { if (md.matTune[x.key]) tunes.set(x.m, md.matTune[x.key]); });
    md.group.traverse(o => {
      if (!o.isMesh && !o.isLine) return;
      fbxRealMatsOf(o).forEach(m => {
        if (!m || !m.isMaterial) return;
        const t = tunes.get(m);
        // 用户显式关闭遮罩后，不要因贴图异步加载又自动打开
        if (t && t.ta === 0) return;
        if (m.alphaMap) {
          if (!m.userData.__amCheckedA) {
            const info = fbxTexAlphaInfo(m.alphaMap);
            if (info) {
              m.userData.__amCheckedA = true;
              if (info.any) {
                const nt = fbxMaskFromInfo(info, m.alphaMap);
                if (nt) {
                  if (m.userData.__am0 === undefined) m.userData.__am0 = m.alphaMap;
                  nt.userData.__amFromAlpha = true; m.alphaMap = nt; if (md._texs) md._texs.add(nt); m.userData.__amAuto = 'map';
                }
              }
            }
          }
          if (!m.transparent) { m.transparent = true; m.needsUpdate = true; }
          return;
        }
        if (m.map && !m.userData.__amCheckedD) {
          const info = fbxTexAlphaInfo(m.map);
          if (info) {
            m.userData.__amCheckedD = true;
            if (info.any && !m.transparent) { m.transparent = true; m.userData.__amAuto = 'diffuse'; m.needsUpdate = true; }
          }
        }
      });
    });
    if (md._sheetFix) fbxApplySheetFix(md);
  }
  // 自动法线的挂载 / 卸载（t.an = 1 开、0 关）
  function fbxApplyAutoNormal(md, it, t) {
    if (!md || !it || !it.m) return;
    const m = it.m;
    const own = m.userData.__anOwn;
    if (!t.an) {
      if (own) {
        if (m.normalMap === own) m.normalMap = m.userData.__n0 || null;
        try { own.dispose(); } catch (e) {}
        if (md._texs) md._texs.delete(own);
        m.userData.__anOwn = null; m.userData.__anSig = null;
        m.needsUpdate = true;
      }
      return;
    }
    const src = m.map;
    if (!src || !src.image) return;
    const sig = src.uuid + '|' + (src.image.width || 0) + 'x' + (src.image.height || 0);
    // 已经按同一张源贴图生成过就不重算（拖别的滑杆会频繁进这里）
    if (m.userData.__anSig === sig && own && m.normalMap === own) return;
    const nt = fbxNormalFromTex(src);
    if (!nt) { return; }
    if (!own) m.userData.__n0 = m.normalMap || null;   // 记住原法线，关掉时好还原
    else { try { own.dispose(); } catch (e) {} if (md._texs) md._texs.delete(own); }
    m.userData.__anOwn = nt;
    m.userData.__anSig = sig;
    m.normalMap = nt;
    if (md._texs) md._texs.add(nt);
    m.needsUpdate = true;
  }
  // 用贴图库里的图替换当前材质贴图；texName 为空＝恢复模型原贴图
  function fbxSetMatMap(md, it, texName) {
    if (!it || !it.m) return;
    const m = it.m;
    if (!texName) {
      if (m.userData.map0) { m.map = m.userData.map0; m.userData.map0 = null; }
      m.needsUpdate = true;
      return;
    }
    const ent = (ST.texLib || []).find(x => x.name === texName);
    const url = ent ? fbxTexURL(ent) : null;
    if (!url) { hint('贴图不可用，请重新选择文件'); return; }
    const aniso = renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1;
    const prev = m.map;
    new T.TextureLoader().load(url, t => {
      t.anisotropy = aniso;
      t.wrapS = t.wrapT = T.RepeatWrapping;
      t.needsUpdate = true;
      if (prev && !m.userData.map0) m.userData.map0 = prev;
      m.map = t;
      delete m.userData.__amCheckedD;   // 换了漫反射贴图，重新检测它是否带 Alpha
      m.needsUpdate = true;
      if (md._texs) md._texs.add(t);
      // 新贴图是异步到位的：平铺/旋转要重新套一遍，自动法线也要按新贴图重算
      fbxApplyMatTune(md);
      fbxAutoAlphaMats(md);
    });
  }
  // 透明遮罩贴图：v = '__auto' | '__none' | 'f|文件名' | 'l|贴图库名'
  // 3ds Max 的「不透明度」通道常被 FBXLoader 丢掉，这里允许手动指定一张图当遮罩
  function fbxSetAlphaMap(md, it, v) {
    if (!it || !it.m) return;
    const m = it.m;
    if (m.userData.__am0 === undefined) m.userData.__am0 = m.alphaMap || null;
    if (v === '__none') {
      m.alphaMap = null;
      delete m.userData.__amCustom;
      m.userData.__amAuto = '';
      m.transparent = m.opacity < 0.999;
      m.needsUpdate = true;
      return;
    }
    if (v === '__auto') {
      m.alphaMap = m.userData.__am0 || null;
      delete m.userData.__amCustom;
      if (!m.alphaMap) { m.userData.__amAuto = ''; m.transparent = m.opacity < 0.999; m.needsUpdate = true; return; }
      delete m.userData.__amCheckedA;
      const info = fbxTexAlphaInfo(m.alphaMap);
      if (info) {
        if (info.any) {
          const nt = fbxMaskFromInfo(info, m.alphaMap);
          if (nt) { nt.userData.__amFromAlpha = true; m.alphaMap = nt; if (md._texs) md._texs.add(nt); }
        }
        m.userData.__amCheckedA = true;
      }
      m.userData.__amAuto = 'map';
      m.transparent = true;
      m.needsUpdate = true;
      return;
    }
    let ent = null;
    if (v.indexOf('f|') === 0) {
      const nm = v.slice(2);
      ent = (md.texFiles || []).find(x => x.name === nm) || null;
    } else if (v.indexOf('l|') === 0) {
      const nm = v.slice(2);
      ent = (ST.texLib || []).find(x => x.name === nm) || null;
    }
    const url = ent ? fbxTexURL(ent) : null;
    if (!url) { hint('遮罩贴图不可用，请重新指定文件'); return; }
    const aniso = renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1;
    new T.TextureLoader().load(url, tex => {
      tex.anisotropy = aniso;
      tex.wrapS = tex.wrapT = T.RepeatWrapping;
      tex.encoding = T.LinearEncoding;
      tex.needsUpdate = true;
      m.alphaMap = tex;
      m.userData.__amCustom = true;
      m.userData.__amAuto = '';
      const tune = md.matTune && md.matTune[it.key];
      m.transparent = m.opacity < 0.999 || !(tune && tune.ta === 0);
      m.needsUpdate = true;
      if (md._texs) md._texs.add(tex);
      fbxApplySheetFix(md);
    });
  }
  // 贴图库里选的贴图是运行时 blob 加载的，重开项目 / 撤销后必须重新套一遍，
  // 否则 t.mapName 只是存档里一个名字，材质还停在模型自带贴图上
  function fbxRestoreCustomMaps(md) {
    if (!md || !md.matTune) return;
    fbxMatList(md).forEach(it => {
      const t = md.matTune[it.key];
      if (!t) return;
      if (t.map === 2 && t.mapName) fbxSetMatMap(md, it, t.mapName);
      if (t.am) fbxSetAlphaMap(md, it, t.am);
    });
  }
  // 材质面板 HTML（选中模型后显示在属性卡里）
  function fbxMatPanelHTML(md) {
    try { fbxEnsurePBRMats(md); } catch (e) {}
    const list = fbxMatList(md);
    if (!list.length) return '<div class="tipnote">该模型没有可调材质</div>';
    if (md.matSel == null || md.matSel >= list.length) md.matSel = 0;
    const it = list[md.matSel], m = it.m;
    const t = (md.matTune || {})[it.key] || {};
    const isPBR = !!m.isMeshStandardMaterial;
    const isPhys = !!m.isMeshPhysicalMaterial;
    const hex = m.color ? '#' + m.color.getHexString() : '#ffffff';
    const rough = m.roughness == null ? 0.7 : m.roughness;
    const metal = m.metalness == null ? 0.05 : m.metalness;
    const emisLit = !!(m.emissive && m.emissive.getHex && m.emissive.getHex());
    const emis = t.e != null ? +t.e : (emisLit ? (m.emissiveIntensity == null ? 1 : m.emissiveIntensity) : 0);
    const emisHex = '#' + (((m.emissive && m.emissive.getHex && m.emissive.getHex()) || 0xffffff).toString(16).padStart(6, '0'));
    const opac = m.opacity == null ? 1 : m.opacity;
    const alphaTest = m.alphaTest || 0;
    const cc = m.clearcoat == null ? 0 : m.clearcoat;
    const ccr = m.clearcoatRoughness == null ? 0.1 : m.clearcoatRoughness;
    const si = m.specularIntensity == null ? 1 : m.specularIntensity;
    const env = m.envMapIntensity == null ? 1 : m.envMapIntensity;
    const bri = t.bri != null ? +t.bri : ((m.userData && m.userData.__pfGrade) ? m.userData.__pfGrade.brightness.value : 1);
    const sat = t.sat != null ? +t.sat : ((m.userData && m.userData.__pfGrade) ? m.userData.__pfGrade.saturation.value : 1);
    const ns = m.normalScale ? m.normalScale.x : 1;
    const bs = m.bumpScale == null ? 0.001 : m.bumpScale;
    const side = m.side == null ? 0 : m.side;
    const ru = (t.ru != null) ? +t.ru : (m.map ? m.map.repeat.x : 1);
    const rv = (t.rv != null) ? +t.rv : (m.map ? m.map.repeat.y : 1);
    const rot = (t.rot != null) ? +t.rot : 0;
    const anOn = !!t.an;
    // 透明遮罩：有 alphaMap / 贴图 Alpha 才算有遮罩；显式开关 t.ta 优先
    const hasMask = !!(m.alphaMap || m.userData.__amAuto === 'diffuse' || t.am);
    const alphaOn = t.ta != null ? !!+t.ta : (hasMask && !!m.transparent);
    const amTip = t.am === '__none' ? '已关闭遮罩贴图'
      : m.userData.__amCustom ? '已手动指定遮罩贴图'
      : m.alphaMap ? (m.alphaMap.userData && m.alphaMap.userData.__amFromAlpha ? '已用贴图的 Alpha 通道做遮罩' : '已用不透明度贴图做遮罩')
      : m.userData.__amAuto === 'diffuse' ? '已用漫反射贴图的 Alpha 通道做遮罩'
      : '没检测到透明通道，可在下方「贴图」里手动指定';
    // 遮罩贴图候选：模型自带的纹理文件 + 贴图库
    const imgRe = /\.(png|jpe?g|tga|bmp|webp|gif|tif|tiff|psd)$/i;
    const amVals = [];
    (md.texFiles || []).forEach(f => { if (imgRe.test(f.basename || f.name)) amVals.push('f|' + f.name); });
    (ST.texLib || []).forEach(x => amVals.push('l|' + x.name));
    const amCur = t.am || '__auto';
    const amOpts = ['<option value="__auto"' + (amCur === '__auto' ? ' selected' : '') + '>自动（不透明度贴图 / 贴图 Alpha）</option>',
      '<option value="__none"' + (amCur === '__none' ? ' selected' : '') + '>不使用遮罩</option>']
      .concat(amVals.map(v => `<option value="${esc(v)}"${amCur === v ? ' selected' : ''}>${v.indexOf('f|') === 0 ? '已选贴图：' + esc(v.slice(2)) : '贴图库：' + esc(v.slice(2))}</option>`)).join('');
    const opts = list.map((x, i) =>
      `<option value="${i}" ${i === md.matSel ? 'selected' : ''}>${esc(x.name)}${x.uses > 1 ? ' · ' + x.uses + '处' : ''}</option>`
    ).join('');
    const curMap = t.map === 0 ? '__none' : (t.mapName || '__keep');
    const texOpts = ['<option value="__keep"' + (curMap === '__keep' ? ' selected' : '') + '>模型原贴图</option>',
      '<option value="__none"' + (curMap === '__none' ? ' selected' : '') + '>不使用贴图</option>']
      .concat((ST.texLib || []).map(x => `<option value="${esc(x.name)}"${curMap === x.name ? ' selected' : ''}>${esc(x.name)}</option>`)).join('');
    // 折叠状态记在 matOpenState 里，重建面板时保持用户上次的展开情况
    const open = matOpenState;
    ST.matOpen = matOpenState;   // 兼容旧引用
    const V = 'font-size:11px;color:#93a0ad;flex:0 0 40px;text-align:right';
    const rng = (id, label, min, max, step, val, fmt, extra) => `<div class="kv"><label>${label}</label><input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${val}"><span id="${id}V" style="${V}">${fmt ? fmt(val) : (+val).toFixed(2)}</span>${extra || ''}</div>`;
    // 缺哪些贴图就提示哪些，避免滑杆拖了没反应还找不到原因
    const noMap = [];
    if (!m.map) noMap.push('漫反射贴图');
    if (!m.normalMap) noMap.push('法线贴图');
    if (!m.bumpMap) noMap.push('凹凸贴图');
    const dirty = !!(md.matTune && md.matTune[it.key]);
    const physTip = isPhys ? '' : '<div class="tip">「清漆 / 高光强度」属于 PBR 物理材质，拖动时会自动升级当前材质。</div>';
    return `<div class="kv"><label>材质</label><select id="mtSel">${opts}</select></div>
      <div class="btns"><button id="mtPick">${ST.matPick ? '在模型上点一下…（Esc 取消）' : '吸管：点模型上的部件选材质'}</button></div>
      <div class="kv"><label>类型</label><span style="font-size:11.5px;color:#7fd6a2">${isPhys ? 'PBR 物理' : 'PBR 标准'}</span></div>
      <div class="kv"><label>颜色</label><input id="mtColor" type="color" value="${hex}" style="width:44px;height:24px;padding:0;border:1px solid #3a4a58;background:none"><button class="mini" id="mtColorRst">原色</button></div>
      ${rng('mtR', '粗糙度', 0, 1, 0.01, rough)}
      ${rng('mtMt', '金属度', 0, 1, 0.01, metal)}
      ${rng('mtO', '不透明度', 0.05, 1, 0.01, opac)}
      <div class="kv"><label>透明遮罩</label><input id="mtAlpha" type="checkbox"${alphaOn ? ' checked' : ''}><span class="tipnote" style="flex:1">${amTip}</span></div>
      ${rng('mtAT', 'Alpha 裁切', 0, 1, 0.01, t.ta === 0 ? 0 : (t.at != null ? +t.at : alphaTest), v => (+v).toFixed(2), '<span class="tipnote" style="flex:0 0 auto">镂空贴图调到 0.3~0.5 可消除排序闪烁</span>')}

      <details class="mtg" data-mtg="look"${open.look ? ' open' : ''}><summary>质感 / 光照</summary><div class="mbody">
        ${rng('mtBri', '明暗', 0.3, 2, 0.01, bri)}
        ${rng('mtSat', '饱和度', 0, 2, 0.01, sat)}
        <div class="kv"><label>自发光</label><input id="mtE" type="range" min="0" max="2" step="0.02" value="${emis}"><span id="mtEV" style="${V}">${(+emis).toFixed(2)}</span></div>
        <div class="kv"><label>发光色</label><input id="mtEc" type="color" value="${emisHex}" style="width:44px;height:24px;padding:0;border:1px solid #3a4a58;background:none"><span class="tipnote">强度 &gt; 0 才生效</span></div>
        ${rng('mtCC', '清漆', 0, 1, 0.01, cc)}
        ${rng('mtCCR', '清漆粗糙', 0, 1, 0.01, ccr)}
        ${rng('mtSI', '高光强度', 0, 1, 0.01, si)}
        ${rng('mtEnv', '环境反射', 0, 3, 0.05, env)}
        ${physTip}
      </div></details>

      <details class="mtg" data-mtg="tex"${open.tex ? ' open' : ''}><summary>贴图</summary><div class="mbody">
        <div class="kv"><label>贴图</label><select id="mtMap">${texOpts}</select></div>
        <div class="kv"><label>遮罩贴图</label><select id="mtAlphaMap">${amOpts}</select></div>
        <div class="kv"><label>自动法线</label><button class="mini" id="mtAutoN" style="flex:1${m.map ? '' : ';opacity:.45'}"${m.map ? '' : ' disabled'}>${anOn ? '关闭自动法线' : '用漫反射生成法线'}</button></div>
        ${rng('mtNs', '法线强度', 0, 3, 0.05, ns, v => (+v).toFixed(2))}
        ${rng('mtBs', '凹凸强度', 0, 3, 0.01, bs, v => (+v).toFixed(2))}
        ${rng('mtRu', '平铺 U', 0.1, 8, 0.05, ru, v => (+v).toFixed(2), '<button class="mini" id="mtLock" title="锁定 U/V 同比例" style="height:22px;padding:0 5px;font-size:10px;flex:0 0 auto">' + (t.rlock ? '锁' : '链') + '</button>')}
        ${rng('mtRv', '平铺 V', 0.1, 8, 0.05, rv)}
        ${rng('mtRot', '旋转°', 0, 360, 1, rot, v => (+v).toFixed(0))}
        ${noMap.length ? '<div class="tip">该材质没有' + noMap.join('、') + '，相关滑杆不会有效果。</div>' : ''}
        <div class="tip">「自动法线」把漫反射的明暗当高度算出凹凸，适合混凝土、砖石、地面这类有纹理的贴图；纯色贴图看不出效果。</div>
      </div></details>

      <details class="mtg" data-mtg="rend"${open.rend ? ' open' : ''}><summary>渲染</summary><div class="mbody">
        <div class="kv"><label>面朝向</label><select id="mtSide">
          <option value="0"${side === 0 ? ' selected' : ''}>正面</option>
          <option value="1"${side === 1 ? ' selected' : ''}>背面</option>
          <option value="2"${side === 2 ? ' selected' : ''}>双面</option></select></div>
        <div class="kv"><label>平面着色</label><input id="mtFlat" type="checkbox"${m.flatShading ? ' checked' : ''}><span class="tipnote" style="flex:1">去掉平滑法线，显棱角</span></div>
        <div class="kv"><label>线框</label><input id="mtWire" type="checkbox"${m.wireframe ? ' checked' : ''}><span class="tipnote" style="flex:1">只看结构线</span></div>
      </div></details>

      <div class="btns" style="margin-top:9px"><button id="mtAll">参数应用到全部材质</button></div>
      <div class="btns"><button id="mtReset"${dirty ? '' : ' disabled style="opacity:.45"'}>重置此材质</button></div>
      <div class="tip">模型材质已自动转换为 PBR；明暗、饱和度、颜色、质感与贴图参数都会随项目存档并同步到展示端，撤销可回退。</div>`;
  }
  /* ---------- 材质吸管：点模型上的部件，直接选中它的材质 ---------- */
  var _matFlash = null;
  // 让某材质覆盖的所有网格短暂发亮，便于确认「这个材质到底是哪一块」
  function fbxFlashMaterial(md, it, holdMs) {
    if (_matFlash) { try { _matFlash.restore(); } catch (e) {} _matFlash = null; }
    if (!md || !md.group || !it || !it.m) return;
    const hl = new T.MeshBasicMaterial({ color: 0x37d0ff, transparent: true, opacity: 0.62, depthTest: false, depthWrite: false });
    const touched = [];
    md.group.traverse(o => {
      if (!o.isMesh) return;
      const mats = fbxRealMatsOf(o);
      if (mats.indexOf(it.m) < 0) return;
      touched.push({ o: o, m: o.material });
      o.userData.__hiMat = o.material;
      o.material = hl;
    });
    if (!touched.length) { hl.dispose(); return; }
    const restore = () => {
      touched.forEach(x => { x.o.material = x.m; delete x.o.userData.__hiMat; });
      try { hl.dispose(); } catch (e) {}
    };
    _matFlash = { restore: restore };
    setTimeout(() => {
      if (_matFlash && _matFlash.restore === restore) { restore(); _matFlash = null; }
    }, holdMs || 2200);
  }
  // 射线拾取：返回命中的模型、材质索引和网格
  function fbxPickMaterial(ev) {
    setNDC(ev);
    const hits = ray.intersectObjects(modelsG.children, true);
    for (const h of hits) {
      const o = h.object;
      let vis = true, q = o;
      while (q) { if (q.visible === false) { vis = false; break; } q = q.parent; }
      if (!vis) continue;
      let g = o, md = null;
      while (g) {
        md = ST.models.find(m => m.group === g);
        if (md) break;
        g = g.parent;
      }
      if (!md) continue;
      const mats = fbxRealMatsOf(o);
      let mat = mats[0];
      // 一个网格挂多个材质时，用命中面的 materialIndex 精确定位（raycast 已按 group 标好）
      if (mats.length > 1) {
        let mi = h.face && h.face.materialIndex != null ? h.face.materialIndex : -1;
        if (mi < 0 && o.geometry && o.geometry.groups && h.faceIndex != null) {
          // 回退：faceIndex 是三角形序号，换算成索引偏移再比对 group 区间
          const off = h.faceIndex * 3;
          const gi = o.geometry.groups.findIndex(gr => off >= gr.start && off < gr.start + gr.count);
          if (gi >= 0) mi = o.geometry.groups[gi].materialIndex;
        }
        if (mi >= 0 && mats[mi]) mat = mats[mi];
      }
      const list = fbxMatList(md);
      let idx = list.findIndex(x => x.m === mat);
      if (idx < 0) idx = 0;
      return { md: md, idx: idx, object: o };
    }
    return null;
  }
  // 选中某模型的某个材质：切属性卡、闪一下高亮
  function fbxSelectMaterial(md, idx) {
    if (!md) return;
    ST.matPick = false;
    renderer.domElement.style.cursor = ST.mode === 'select' ? 'grab' : 'crosshair';
    ST.sel = { type: 'model', id: md.id };
    md.matSel = Math.max(0, idx | 0);
    const it = fbxMatList(md)[md.matSel];
    updateSelBox();
    showProps();
    if (it) {
      fbxFlashMaterial(md, it);
      hint('已选中材质「' + it.name + '」' + (it.uses > 1 ? '（' + it.uses + ' 处共用）' : '') + '，可调颜色与质感');
    }
  }
  function fbxApplyFlags(md) {
    if (!md.group) return;
    const aniso = renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1;
    // 材质级「面朝向」优先于模型级「双面」开关，先取一遍
    const tunedSide = {};
    if (md.matTune) fbxMatList(md).forEach(x => {
      const t = md.matTune[x.key];
      if (t && t.side != null) tunedSide[x.m.uuid] = +t.side;
    });
    md.group.traverse(o => {
      if (o.isMesh || o.isLine) {
        o.castShadow = !!md.castShadow;
        o.receiveShadow = !!md.castShadow;
        fbxRealMatsOf(o).forEach(m => {
          if (!m || !m.isMaterial) return;
          const ts = tunedSide[m.uuid];
          const want = ts != null ? ts : (md.doubleSide ? T.DoubleSide : (m.userData.origSide != null ? m.userData.origSide : T.FrontSide));
          // 只有真变了才 needsUpdate，否则每次调用都会让所有材质重编译
          if (m.side !== want) { m.side = want; m.needsUpdate = true; }
          fbxTexKeys.forEach(k => {
            const t = m[k];
            if (t && t.isTexture && aniso) { t.anisotropy = aniso; t.needsUpdate = true; }
          });
        });
      }
    });
  }
  /* ---- 薄片 / 贴片防闪烁 ----
     薄片和贴合的表面相差往往只有几毫米，拉远后 24 位深度缓冲分辨不出这点间距，
     两张面就会交替盖住对方（z-fighting）。这里给薄片材质加 polygonOffset 把它
     稳定往前推一点；透明贴片同时不写深度。默认按包围盒厚度自动判断，
     属性卡里可以手动开关（md.sheetFix）。 */
  function fbxIsSheet(md) {
    const s = md && md.size;
    if (!s || !(s[0] > 0) || !(s[1] > 0) || !(s[2] > 0)) return false;
    const mn = Math.min(s[0], s[1], s[2]), mx = Math.max(s[0], s[1], s[2]);
    return mn <= Math.max(0.02, mx * 0.02);
  }
  function fbxApplySheetFix(md) {
    if (!md || md.lib || !md.group) return false;
    const on = md.sheetFix === true ? true : md.sheetFix === false ? false : fbxIsSheet(md);
    md._sheetFix = on;
    const seen = new Set();
    md.group.traverse(o => {
      if (!o.isMesh) return;
      fbxRealMatsOf(o).forEach(m => {
        if (!m || !m.isMaterial || seen.has(m)) return;
        seen.add(m);
        if (!m.userData.sheetBase) m.userData.sheetBase = {
          po: !!m.polygonOffset, pf: m.polygonOffsetFactor, pu: m.polygonOffsetUnits, dw: m.depthWrite
        };
        const b = m.userData.sheetBase;
        if (on) {
          m.polygonOffset = true;
          m.polygonOffsetFactor = -1;
          m.polygonOffsetUnits = -1;
          // 柔和透明才关闭深度写入；Alpha 裁切（镂空）保留深度，避免排序错乱
          const soft = m.transparent && !(m.alphaTest > 0);
          m.depthWrite = soft ? false : b.dw;
        } else {
          m.polygonOffset = b.po; m.polygonOffsetFactor = b.pf; m.polygonOffsetUnits = b.pu;
          m.depthWrite = b.dw;
        }
      });
    });
    return on;
  }
  function fbxApplyTransform(md) {
    if (!md.group) return;
    md.group.rotation.set((+md.rotX || 0) * D2R, (+md.rotY || 0) * D2R, (+md.rotZ || 0) * D2R);
    md.group.scale.setScalar(Math.max(1e-6, +md.scale || 1));
    md.group.visible = md.visible !== false;
    md.group.updateMatrixWorld(true);
  }
  // 倾斜/缩放后按包围盒最低点回落，保持原落脚高度
  function fbxReground(md, prevMinY) {
    if (!md.group || !Number.isFinite(prevMinY)) return;
    const box = new T.Box3().setFromObject(md.group);
    if (box.isEmpty()) return;
    md.group.position.y += prevMinY - box.min.y;
    md.group.updateMatrixWorld(true);
  }
  // 从高空向下探测已在场的场景模型表面，取该 (x,z) 处最高地面标高。
  // 与 groundAt 的区别：这里探测起点足够高，不受“只认 fromY 以下”的限制，
  // 专门给新导入的模型/构件落地用，能落在坡地、高台、楼板上。
  // 调用时新模型尚未进 ST.models，不会把自己误当地面。
  const landRay = new T.Raycaster();
  landRay.far = 200;
  function surfaceGroundAt(x, z) {
    if (ST.groundAuto === false || !ST.models.length) return +ST.groundY || 0;
    const objs = ST.models.filter(m => m.group && m.group.visible).map(m => m.group);
    if (!objs.length) return +ST.groundY || 0;
    // 探测起点取所有场景模型最高点 + 20，保证能从上方打到任意高台/坡面
    let top = +ST.groundY || 0;
    objs.forEach(g => { const b = new T.Box3().setFromObject(g); if (!b.isEmpty() && b.max.y > top) top = b.max.y; });
    landRay.set(V3(x, top + 20, z), V3(0, -1, 0));
    const hits = landRay.intersectObjects(objs, true);
    let best = null;
    for (const h of hits) {
      if (h.point.y < (+ST.groundY || 0) - 0.05) continue;   // 不认地面标高以下的命中
      if (best === null || h.point.y > best) best = h.point.y;
    }
    return best === null ? (+ST.groundY || 0) : best;
  }
  function fbxGroundAt(group, baseX, baseZ, ground, groundY) {
    // 先归零再量包围盒：setFromObject 给的是「世界坐标包围盒」，
    // 如果带着 baseX/baseZ 去量，再用它的中心去减位移，等于把平移量减了两遍，
    // 模型会永远落回原点而不是落在 baseX/baseZ。
    group.position.set(0, 0, 0);
    group.updateMatrixWorld(true);
    if (!ground) {
      group.position.set(baseX, 0, baseZ);
      group.updateMatrixWorld(true);
      return;
    }
    const box = new T.Box3().setFromObject(group);
    if (box.isEmpty()) {
      group.position.set(baseX, 0, baseZ);
      group.updateMatrixWorld(true);
      return;
    }
    const c = box.getCenter(new T.Vector3());
    // groundY 由鼠标射线命中场景表面得到（与设备放置同一机制），最可靠；
    // 没有时（如 FBX 文件导入、读档）才退回垂直射线探测。
    const gy = (groundY != null && ST.groundAuto !== false) ? (+groundY)
             : surfaceGroundAt(baseX, baseZ);
    group.position.set(baseX - c.x, gy - box.min.y, baseZ - c.z);
    group.updateMatrixWorld(true);
  }
  function fbxMeta(md) {
    const p = md.group ? md.group.position : { x: 0, y: 0, z: 0 };
    return {
      id: md.id, name: md.name, x: +p.x, y: +p.y, z: +p.z,
      lib: md.lib || undefined,   // 模型库构件：存档里只记 key，读档时程序化重建
      params: md.params || undefined,  // 参数化构件的可配参数（树高/冠幅等）
      rotX: +md.rotX || 0, rotY: +md.rotY || 0, rotZ: +md.rotZ || 0,
      scale: +md.scale || 1, up: md.up || 'Z',
      visible: md.visible !== false, doubleSide: !!md.doubleSide, castShadow: !!md.castShadow,
      sheetFix: md.sheetFix === true ? true : md.sheetFix === false ? false : undefined,
      meshes: md.meshes || 0, tris: md.tris || 0, texCount: md.texCount || 0,
      missing: md.misses ? md.misses.size : 0,
      size: md.size ? [+md.size[0], +md.size[1], +md.size[2]] : [0, 0, 0],
      mats: md.matTune && Object.keys(md.matTune).length ? JSON.parse(JSON.stringify(md.matTune)) : undefined
    };
  }
  function fbxDisposeGroup(md) {
    if (!md.group) return;
    if (md._texs) md._texs.forEach(t => { try { t.dispose(); } catch (e) {} });
    if (md._mats) md._mats.forEach(m => { try { m.dispose(); } catch (e) {} });
    if (md._geos) md._geos.forEach(g => { try { g.dispose(); } catch (e) {} });
    md._texs = md._mats = md._geos = null;
  }
  function fbxAddModel(buf, texFiles, opts) {
    const o = opts || {};
    const name = o.name || 'FBX 模型';
    const md = {
      id: o.id || nid(), name: name,
      bytes: buf, texFiles: texFiles || [],
      up: o.up === 'Y' ? 'Y' : 'Z',
      rotX: o.rotX == null ? 0 : +o.rotX,
      rotY: o.rotY == null ? 0 : +o.rotY,
      rotZ: o.rotZ == null ? 0 : +o.rotZ,
      doubleSide: o.doubleSide !== false,
      castShadow: o.castShadow !== false,
      visible: o.visible !== false,
      scale: 1
    };
    fbxParseGroup(md);
    // 只有一次解析：拿原始包围盒判断单位（>200 视为毫米，>30 视为厘米）
    if (o.scale != null) md.scale = +o.scale;
    else if (o.unit && o.unit !== 'auto') md.scale = +o.unit;
    else {
      const mx = Math.max(md.size[0], md.size[1], md.size[2]);
      md.scale = mx > 200 ? 0.001 : mx > 30 ? 0.01 : 1;
    }
    if (!(md.scale > 0)) md.scale = 1;
    fbxApplyTransform(md);
    const baseX = Math.round((o.x == null ? cam.target.x : o.x) * 4) / 4;
    const baseZ = Math.round((o.z == null ? cam.target.z : o.z) * 4) / 4;
    fbxGroundAt(md.group, baseX, baseZ, o.ground !== false);
    md.visible = true;
    modelsG.add(md.group);
    ST.models.push(md);
    refreshList(); updateSelBox(); scheduleAutosave();
    fbxSaveRecord(md);
    // 新模型入场可能改变该处真实地面：若有管道，重建让支墩重新落到场景表面
    if (o.quiet !== true && ST.pipes.length) rebuild();
    return md;
  }
  /* --- 本机缓存：原始 FBX + 贴图存 IndexedDB，刷新后恢复 --- */
  const FBX_DB = 'pipeforge-fbx-v1', FBX_STORE = 'models';
  let fbxDBPromise = null;
  function fbxDB() {
    if (fbxDBPromise) return fbxDBPromise;
    fbxDBPromise = new Promise((res, rej) => {
      if (!window.indexedDB) { rej(new Error('浏览器不支持 IndexedDB')); return; }
      const rq = indexedDB.open(FBX_DB, 1);
      rq.onupgradeneeded = () => { const db = rq.result; if (!db.objectStoreNames.contains(FBX_STORE)) db.createObjectStore(FBX_STORE, { keyPath: 'id' }); };
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error || new Error('IndexedDB 打开失败'));
    });
    return fbxDBPromise;
  }
  async function fbxIdb(mode, fn) {
    try {
      const db = await fbxDB();
      return await new Promise((res, rej) => {
        const tx = db.transaction(FBX_STORE, mode);
        const st = tx.objectStore(FBX_STORE);
        const rq = fn(st);
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => rej(rq.error);
      });
    } catch (e) { console.warn('模型缓存', e); return null; }
  }
  async function fbxSaveRecord(md) {
    if (!md || !md.bytes) return;
    try {
      const tex = [];
      for (const t of (md.texFiles || [])) {
        if (!t.file) continue;
        tex.push({ name: t.name, type: t.file.type || '', data: await t.file.arrayBuffer() });
      }
      await fbxIdb('readwrite', st => st.put({ id: PROJ.scope(md.id), proj: PROJ.current(), fbx: md.bytes, tex: tex, meta: fbxMeta(md) }));
      pubAssetRevBump();   // 外部资源变了：展示端 Content/<站编号>.res 需要重写
    } catch (e) { hint('模型较大，未能写入本机缓存：刷新后需重新导入'); }
  }
  function fbxSnapshot(md) {
    return {
      id: md.id, name: md.name, x: md.group.position.x, y: md.group.position.y, z: md.group.position.z,
      lib: md.lib || undefined,
      params: md.params || undefined,
      rotX: md.rotX, rotY: md.rotY, rotZ: md.rotZ, scale: md.scale, up: md.up, visible: md.visible !== false,
      doubleSide: md.doubleSide, castShadow: md.castShadow,
      sheetFix: md.sheetFix === true ? true : md.sheetFix === false ? false : undefined,
      meshes: md.meshes, tris: md.tris, texCount: md.texCount,
      missing: md.misses ? md.misses.size : 0,
      size: md.size || [0, 0, 0],
      mats: md.matTune && Object.keys(md.matTune).length ? JSON.parse(JSON.stringify(md.matTune)) : undefined
    };
  }
  function fbxBuildFromMeta(buf, texFiles, meta) {
    const md = {
      id: meta.id, name: meta.name || 'FBX 模型', bytes: buf, texFiles: texFiles || [],
      up: meta.up === 'Y' ? 'Y' : 'Z',
      rotX: +meta.rotX || 0, rotY: +meta.rotY || 0, rotZ: +meta.rotZ || 0,
      scale: +meta.scale || 1, doubleSide: meta.doubleSide !== false,
      castShadow: meta.castShadow !== false, visible: meta.visible !== false,
      sheetFix: meta.sheetFix === true ? true : meta.sheetFix === false ? false : undefined
    };
    fbxParseGroup(md);
    md.group.position.set(+meta.x || 0, +meta.y || 0, +meta.z || 0);
    md.group.visible = md.visible;
    md.matTune = meta.mats ? JSON.parse(JSON.stringify(meta.mats)) : null;
    fbxApplyMatTune(md);
    fbxRestoreCustomMaps(md);
    modelsG.add(md.group);
    md.group.updateMatrixWorld(true);   // 恢复后立即可被支墩/落地射线正确命中
    return md;
  }
  async function fbxRestoreModels(list, assets) {
    if (!list || !list.length) return;
    let ok = 0, miss = 0, libOk = 0;
    var __pf = window.__pfProfFbx = { decodeMs: 0, parseMs: 0, rebuildMs: 0, count: 0 };
    // 分片让出主线程：展示端等待期要保证点云动画与鼠标旋转/缩放不被整段解析阻塞
    const __yield = function () { return new Promise(function (res) { if (window.__pfNextPaint) window.__pfNextPaint(res); else setTimeout(res, 0); }); };
    var __ly = performance.now();
    for (const meta of list) {
      if (!meta) continue;
      if (performance.now() - __ly > 28) { await __yield(); __ly = performance.now(); }
      const exist = ST.models.find(m => m.id === meta.id);
      if (exist) {
        // 已加载的模型（撤销/重做、重复载入）：只同步材质微调，不重新解析 FBX
        const next = meta.mats ? JSON.stringify(meta.mats) : '';
        const cur = exist.matTune ? JSON.stringify(exist.matTune) : '';
        if (next !== cur) {
          exist.matTune = meta.mats ? JSON.parse(JSON.stringify(meta.mats)) : null;
          fbxApplyMatTune(exist);
          fbxRestoreCustomMaps(exist);
        }
        continue;
      }
      // 模型库构件没有 FBX 缓存，按 key 直接程序化重建（libBuildFromMeta 内部已入列）
      if (meta.lib) {
        if (libBuildFromMeta(meta)) libOk++;
        else miss++;
        continue;
      }
      // 发布数据内嵌的 FBX/贴图（客户电脑没有制作机的 IndexedDB）优先于本机缓存
      let rec = null;
      const emb = assets && assets[meta.id];
      if (emb && emb.fbx) {
        try {
          var __d0 = performance.now();
          // 后台 Worker 解码后这里拿到的是 ArrayBuffer（transfer），本机/旧路径仍是 base64 字符串
          var __fb = (emb.fbx instanceof ArrayBuffer) ? emb.fbx : (ArrayBuffer.isView(emb.fbx) ? emb.fbx.buffer : b64ToBuf(emb.fbx));
          rec = { fbx: __fb, tex: (emb.tex || []).map(t => ({ name: t.name, type: t.type || '',
            data: (t.data instanceof ArrayBuffer) ? t.data : (ArrayBuffer.isView(t.data) ? t.data.buffer : b64ToBuf(t.data)) })) };
          __pf.decodeMs += performance.now() - __d0;
        } catch (e) { console.warn('内嵌模型解码失败', e); rec = null; }
      }
      if (!rec) rec = await fbxIdb('readonly', st => st.get(PROJ.scope(meta.id)));
      if (!rec || !rec.fbx) { miss++; continue; }
      try {
        var __d1 = performance.now();
        const tex = (rec.tex || []).map(t => fbxEnt(t.name, new File([t.data], String(t.name || 'tex').split('/').pop(), { type: t.type || '' })));
        const md = fbxBuildFromMeta(rec.fbx, tex, meta);
        if (meta.visible === false) { md.group.visible = false; md.visible = false; }
        ST.models.push(md);
        __pf.parseMs += performance.now() - __d1;
        ok++;
      } catch (e) { console.warn('模型恢复失败', e); miss++; }
      __ly = performance.now();
    }
    if (ok || miss || libOk) {
      refreshList(); updateSelBox(); scheduleAutosave(); envMarkDirty();
      // 关键：管道/支墩由 applyState 先建好，但那时模型还没异步加载完，
      // groundAt 探测不到场景表面，支墩落到了世界默认地面。模型到位后必须重建，
      // 让支墩按真实场景表面重新落地（sceneSig 变化会自动清 groundAt 缓存）。
      if (ok || libOk) { await __yield(); var __d2 = performance.now(); rebuild(); __pf.rebuildMs = Math.round(performance.now() - __d2); }
      __pf.count = ok + libOk;
      __pf.decodeMs = Math.round(__pf.decodeMs); __pf.parseMs = Math.round(__pf.parseMs);
      const parts = [];
      if (libOk) parts.push(libOk + ' 个模型库构件');
      if (ok) parts.push(ok + ' 个 FBX 模型');
      hint(parts.length
        ? parts.join('、') + '已恢复' + (miss ? '；' + miss + ' 个缓存丢失，需重新导入' : '')
        : miss + ' 个模型缓存丢失，需重新导入');
    }
  }
  /* ================= 通用模型库 =================
     内置一批站场常见构件，全部程序化生成，不依赖外部 FBX。
     约定：每个 build() 返回一个 X/Z 居中、底面贴在 y=0 的 Group；
     材质一律新建实例，并在 name 上写清部件名——同一个模型插两次以后，
     右侧「材质微调」可以分别调色，不会互相串。 */
  const libMat = (name, hex, rough, metal, extra) => {
    const m = new T.MeshStandardMaterial({ color: hex, roughness: rough, metalness: metal });
    if (extra) Object.assign(m, extra);
    // 这套工程是 legacy 色彩管理：颜色值被原样当线性用，只有贴图会在 shader 里解码。
    // 纯色材质必须自己转一次线性，否则 0xC0251C 这种红会被 ACES + sRGB 编码洗成粉色。
    if (m.color && m.color.convertSRGBToLinear) m.color.convertSRGBToLinear();
    if (m.emissive && m.emissive.convertSRGBToLinear) m.emissive.convertSRGBToLinear();
    m.name = name;
    m.toneMapped = true;      // 和管道同一套色调映射，避免插进来的构件比管子亮一截
    m.envMapIntensity = 0.6;
    pfAttachGrade(m);
    return m;
  };
  const libMesh = (geo, m, x, y, z) => {
    const o = new T.Mesh(geo, m);
    o.position.set(x || 0, y || 0, z || 0);
    o.castShadow = o.receiveShadow = true;
    return o;
  };
  // 文字贴图：消防箱、标识牌这类必须有字的构件
  function libTextTex(text, opt) {
    const o = opt || {};
    const W = o.w || 256, H = o.h || 128;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = o.bg || '#C9251C';
    g.fillRect(0, 0, W, H);
    if (o.border) {
      g.strokeStyle = o.border;
      g.lineWidth = Math.max(2, H * 0.055);
      const p = g.lineWidth;
      g.strokeRect(p, p, W - p * 2, H - p * 2);
    }
    if (text) {
      g.fillStyle = o.fg || '#FFFFFF';
      g.font = '700 ' + Math.round(H * (o.scale || 0.5)) + 'px "Microsoft YaHei", sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, W / 2, H / 2 + H * 0.03);
    }
    const t = new T.CanvasTexture(c);
    if (T.sRGBEncoding) t.encoding = T.sRGBEncoding;
    t.anisotropy = 4;
    t.needsUpdate = true;
    return t;
  }

  /* --- 监控立杆：6 m 蓝灰喷塑杆 + 中部设备箱 + 顶部支臂吊装球形摄像机 --- */
  function libMonitor() {
    const g = new T.Group();
    const mPole = libMat('立杆喷塑', 0x8A9AAC, 0.46, 0.55);
    const mSteel = libMat('钢构支架', 0x9AA6B0, 0.42, 0.72);
    const mConc = libMat('混凝土基础', 0x9EA29D, 0.94, 0.03);
    const mShell = libMat('球机外壳', 0xE9ECEF, 0.36, 0.08);
    const mDark = libMat('深色部件', 0x2C3238, 0.52, 0.36);
    const mDome = libMat('球罩玻璃', 0x11161B, 0.05, 0.22, { transparent: true, opacity: 0.90 });
    const mBox = libMat('设备箱体', 0xD2D7DB, 0.50, 0.30);

    const BH = 0.14, H = 6.0, R0 = 0.057, R1 = 0.046;

    // 混凝土基础 + 法兰 + 锚栓 + 加劲肋
    g.add(libMesh(new T.BoxGeometry(0.54, BH, 0.54), mConc, 0, BH / 2, 0));
    g.add(libMesh(new T.CylinderGeometry(0.135, 0.135, 0.024, 24), mSteel, 0, BH + 0.012, 0));
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * Math.PI / 2;
      g.add(libMesh(new T.CylinderGeometry(0.010, 0.010, 0.046, 8), mDark,
        Math.cos(a) * 0.098, BH + 0.036, Math.sin(a) * 0.098));
    }
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2;
      const rib = libMesh(new T.BoxGeometry(0.095, 0.135, 0.010), mSteel,
        Math.cos(a) * 0.070, BH + 0.082, Math.sin(a) * 0.070);
      rib.rotation.y = -a;
      g.add(rib);
    }

    // 杆身：近直筒、微微收径（参考图就是一根光杆，没有分节箍）
    const p0 = BH + 0.024, topY = p0 + H;
    g.add(libMesh(new T.CylinderGeometry(R1, R0, H, 24), mPole, 0, p0 + H / 2, 0));
    // 杆顶封头
    g.add(libMesh(new T.CylinderGeometry(R1 + 0.007, R1 + 0.007, 0.020, 24), mSteel, 0, topY + 0.010, 0));
    const cap = libMesh(new T.SphereGeometry(R1 + 0.007, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2), mSteel, 0, topY + 0.020, 0);
    cap.scale.y = 0.55;
    g.add(cap);

    // 中部设备箱：竖长方，挂在 -X 侧（和 +X 的支臂分开，互不遮挡）
    const eqY = p0 + H * 0.38, BW = 0.30, BHT = 0.50, BD = 0.19;
    const bx = -(R0 + 0.045 + BD / 2);
    g.add(libMesh(new T.BoxGeometry(BD, BHT, BW), mBox, bx, eqY, 0));
    g.add(libMesh(new T.BoxGeometry(BD + 0.022, 0.028, BW + 0.022), mDark, bx, eqY + BHT / 2 + 0.014, 0));
    g.add(libMesh(new T.BoxGeometry(BD + 0.022, 0.028, BW + 0.022), mDark, bx, eqY - BHT / 2 - 0.014, 0));
    // 箱门 + 锁扣
    g.add(libMesh(new T.BoxGeometry(0.012, BHT - 0.07, BW - 0.05), mBox, bx - BD / 2 - 0.006, eqY, 0));
    g.add(libMesh(new T.BoxGeometry(0.018, 0.045, 0.030), mDark, bx - BD / 2 - 0.016, eqY - 0.12, 0));
    // 两道抱箍把箱子卡在杆上
    [-0.16, 0.16].forEach(dy => {
      g.add(libMesh(new T.CylinderGeometry(R0 + 0.010, R0 + 0.010, 0.030, 20), mSteel, 0, eqY + dy, 0));
      g.add(libMesh(new T.BoxGeometry(0.10, 0.030, 0.036), mSteel, -(R0 + 0.030), eqY + dy, 0));
    });
    // 箱底出线 + 沿杆下引的电缆
    g.add(libMesh(new T.CylinderGeometry(0.015, 0.015, 0.045, 10), mDark, bx, eqY - BHT / 2 - 0.040, 0.05));
    const cy0 = eqY - BHT / 2 - 0.045, cy1 = p0 + 0.26;
    if (cy0 > cy1) {
      g.add(libMesh(new T.CylinderGeometry(0.009, 0.009, cy0 - cy1, 8), mDark,
        -(R0 + 0.018), (cy0 + cy1) / 2, 0.055));
    }

    // 顶部支臂：抱箍 + 横臂 + 臂端立板（球机放大后，臂也要跟着加粗才不显得单薄）
    const armY = topY - 0.115, armL = 0.46;
    g.add(libMesh(new T.CylinderGeometry(R1 + 0.015, R1 + 0.015, 0.10, 20), mSteel, 0, armY, 0));
    const arm = libMesh(new T.CylinderGeometry(0.031, 0.036, armL, 16), mSteel, R1 + armL / 2, armY, 0);
    arm.rotation.z = -Math.PI / 2;
    g.add(arm);
    g.add(libMesh(new T.BoxGeometry(0.065, 0.10, 0.075), mSteel, R1 + armL - 0.014, armY - 0.048, 0));

    // 球形摄像机：白色直筒外壳（微拱顶）+ 下方烟灰球罩，吊在臂端
    // 按「基准尺寸」建好再整体缩放，改大小只动 CS 一个数
    // 比例照参考图：白壳高约 0.6D、球罩高约 0.55D，交界处留 2 mm 白边当压圈
    const CS = 1.62;                       // 球机整体放大倍数（相对基准 Ø160 mm）
    const cam = new T.Group();
    cam.scale.setScalar(CS);
    cam.position.set(R1 + armL - 0.012, armY - 0.103 * CS, 0);
    cam.add(libMesh(new T.CylinderGeometry(0.080, 0.080, 0.055, 24), mShell, 0, 0.0275, 0));
    const ctop = libMesh(new T.SphereGeometry(0.080, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), mShell, 0, 0.055, 0);
    ctop.scale.y = 0.44;
    cam.add(ctop);
    const dome = libMesh(new T.SphereGeometry(0.078, 26, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), mDome, 0, 0, 0);
    dome.scale.y = 1.12;      // 比半球稍深，才是真实球罩那种「鼓」的弧度
    cam.add(dome);
    // 球罩里的机芯（透过烟灰球罩隐约能看见，不能露出来）
    cam.add(libMesh(new T.SphereGeometry(0.024, 12, 10), mDark, 0, -0.048, 0.018));
    cam.add(libMesh(new T.CylinderGeometry(0.017, 0.019, 0.030, 14), mDark, 0, -0.040, 0.028));
    g.add(cam);
    return g;
  }

  /* --- 苏铁叶片：沿 +X 前伸、按抛物线向下弯垂的羽状叶，返回顶点数组（便于合并） --- */
  function libCycadFrondPos(len, droop, nSeg) {
    const pos = [];
    const tri = (a, b, c) => { pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); };
    const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
    const N = nSeg || 20;
    // 抛物线弯曲：t=1 时叶尖比叶基低 len*droop
    const at = t => [len * t, -len * droop * t * t];
    const rw = 0.011;
    // 叶轴：一条由粗到细的窄带
    for (let i = 0; i < N; i++) {
      const a = at(i / N), b = at((i + 1) / N);
      const w0 = rw * (1 - 0.62 * i / N), w1 = rw * (1 - 0.62 * (i + 1) / N);
      quad([a[0], a[1], -w0], [a[0], a[1], w0], [b[0], b[1], w1], [b[0], b[1], -w1]);
    }
    // 小叶：每段两侧各一片窄条（不是三角形——尖三角远看会变成一根线，冠就秃了）
    // 宽度按段距定：真实苏铁的小叶间距和叶宽差不多，互相挨着才显得茂密
    for (let i = 1; i < N; i++) {
      const t = i / N, p = at(t);
      const L = len * 0.24 * (0.50 + 0.50 * Math.sin(Math.PI * t));   // 小叶约占叶长 1/4：再长就成棕榈了
      const w = Math.max(L * 0.075, len / N * 0.44);
      const fx = L * 0.30, fy = L * 0.06;   // 小叶微微上翘：侧面看是 V 形叶面，不是一条线
      for (let s = -1; s <= 1; s += 2) {
        quad([p[0] - w, p[1], s * 0.006],
             [p[0] + w, p[1], s * 0.006],
             [p[0] + fx + w * 0.45, p[1] + fy, s * L],
             [p[0] + fx - w * 0.45, p[1] + fy, s * L]);
      }
    }
    return pos;
  }
  /* --- 苏铁：直接种在地里——粗短深褐树干 + 老叶基横纹 + 五圈浓密羽状叶（合并成单网格） --- */
  function libCycad() {
    const g = new T.Group();
    const mSoil = libMat('种植土', 0x3B2E23, 0.98, 0.0);
    const mTrunk = libMat('苏铁树干', 0x3F3226, 0.93, 0.02);
    const mBark = libMat('树干鳞片', 0x382C21, 0.96, 0.02);
    const mLeaf = libMat('苏铁叶片', 0x2A5230, 0.74, 0.04, { side: T.DoubleSide });
    mLeaf.userData.origSide = T.DoubleSide;
    mLeaf.envMapIntensity = 0.55;

    // 地面培土：苏铁是直接栽在地里的，没有花池
    g.add(libMesh(new T.CylinderGeometry(0.33, 0.41, 0.028, 22), mSoil, 0, 0.011, 0));

    // 树干：粗短、向上收径；表面一圈圈老叶基残痕（只微微凸起，别做成"一摞盘子"）
    const TH = 0.80, R0 = 0.205, R1 = 0.160;
    g.add(libMesh(new T.CylinderGeometry(R1, R0, TH, 18, 1), mTrunk, 0, TH / 2, 0));
    for (let i = 0; i < 16; i++) {
      const k = (i + 0.5) / 16;
      const rr = R0 + (R1 - R0) * k;
      // 只凸出两三毫米、做得很薄，读成「老叶基横纹」；凸多或做厚就成了一摞盘子
      const ring = libMesh(new T.CylinderGeometry(rr + 0.0015, rr + 0.004, 0.014, 18), mBark, 0, TH * k, 0);
      ring.rotation.y = i * 0.7;
      g.add(ring);
    }
    g.add(libMesh(new T.SphereGeometry(R1 + 0.008, 16, 10), mBark, 0, TH, 0));

    // 羽状叶：按黄金角 + 连续倾角排布（真实叶序就是这样，不会一圈一圈分层）
    // 分成同心「圈」的话，每圈所有叶倾角相同，侧面看就是几个分开的盘子，冠就空了
    const NF = 84;
    const GA = 2.39996323;               // 黄金角 ≈ 137.5°
    const leafPos = [];
    const crownY = TH + 0.02;
    const pushLeaf = (len, droop, tilt, ang, roll) => {
      const seg = Math.max(12, Math.round(len * 22));
      const base = libCycadFrondPos(len, droop, seg);
      const ct = Math.cos(tilt), st = Math.sin(tilt);
      const cr = Math.cos(roll), sr = Math.sin(roll);
      const ca = Math.cos(ang), sa = Math.sin(ang);
      for (let k = 0; k < base.length; k += 3) {
        const vx = base[k], vy = base[k + 1], vz = base[k + 2];
        // 绕自身轴自转 → 绕 Z 抬起 → 绕 Y 转开
        const y0 = vy * cr - vz * sr, z0 = vy * sr + vz * cr;
        const x1 = vx * ct - y0 * st, y1 = vx * st + y0 * ct;
        leafPos.push(x1 * ca + z0 * sa, y1 + crownY, -x1 * sa + z0 * ca);
      }
    };
    for (let i = 0; i < NF; i++) {
      const t = i / (NF - 1);
      // 指数 > 1 让叶片往外圈偏，外圈才不会稀稀拉拉露空
      const u = Math.pow(t, 1.45);                         // 0 = 最外圈，1 = 冠心
      const r1 = ((i * 37) % 11) / 11 - 0.5;
      const r2 = ((i * 53) % 13) / 13 - 0.5;
      const tilt = 0.22 + 1.26 * Math.pow(u, 0.85) + r1 * 0.12;
      const len = 0.90 - 0.04 * u + r2 * 0.05;
      const droop = 0.82 - 0.74 * u;
      // 外圈叶片多转一点，避免全都平躺着侧面只剩一条线
      pushLeaf(len, droop, tilt, i * GA, r2 * (0.7 + 0.7 * (1 - u)));
    }
    // 冠心再补几片短而直立的嫩叶，把顶补圆
    for (let i = 0; i < 4; i++) {
      pushLeaf(0.62, 0.05, 1.50 + i * 0.03, i * GA + 0.9, ((i % 3) - 1) * 0.3);
    }
    const lg = new T.BufferGeometry();
    lg.setAttribute('position', new T.Float32BufferAttribute(leafPos, 3));
    lg.computeVertexNormals();
    const lm = new T.Mesh(lg, mLeaf);
    lm.castShadow = lm.receiveShadow = true;
    g.add(lm);
    return g;
  }

  /* --- 程序化绿化树工具：叶片贴图 / 树皮贴图 / 锥形枝段 --- */
  function libShadeHex(hex, f) {
    const r = Math.max(0, Math.min(255, Math.round(((hex >> 16) & 255) * f)));
    const g = Math.max(0, Math.min(255, Math.round(((hex >> 8) & 255) * f)));
    const b = Math.max(0, Math.min(255, Math.round((hex & 255) * f)));
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }
  // 一张 alpha 叶片团贴图：大量小椭圆叶 + 深浅抖动，交叉面片用它替代低模二十面体
  function libLeafTex(hex, variant, size, rnd) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.clearRect(0, 0, size, size);
    // 先铺几团暗底色，让叶簇内部有体积阴影，不是单层纸片
    for (let i = 0; i < 10; i++) {
      const a = rnd() * 6.283, r = Math.sqrt(rnd()) * size * 0.35;
      g.fillStyle = 'rgba(12,28,10,' + (0.05 + rnd() * 0.10).toFixed(3) + ')';
      g.beginPath();
      g.ellipse(size / 2 + Math.cos(a) * r, size / 2 + Math.sin(a) * r,
        size * (0.10 + rnd() * 0.16), size * (0.08 + rnd() * 0.12), a, 0, 6.283);
      g.fill();
    }
    const n = Math.round(size * 0.95);
    for (let i = 0; i < n; i++) {
      const a = rnd() * 6.283;
      const rad = Math.sqrt(rnd()) * size * 0.43 * (0.80 + 0.20 * Math.sin(3 * a + variant * 1.7));
      const x = size / 2 + Math.cos(a) * rad;
      const y = size / 2 + Math.sin(a) * rad * 0.92;
      const lw = size * (0.030 + rnd() * 0.042);
      const lh = lw * (0.38 + rnd() * 0.34);
      g.save();
      g.translate(x, y);
      g.rotate(rnd() * 6.283);
      g.globalAlpha = 0.76 + rnd() * 0.24;
      g.fillStyle = libShadeHex(hex, 0.62 + rnd() * 0.68);
      g.beginPath();
      g.ellipse(0, 0, lw, lh, 0, 0, 6.283);
      g.fill();
      if (rnd() < 0.22) {
        g.strokeStyle = 'rgba(255,255,235,0.16)';
        g.lineWidth = Math.max(0.6, size * 0.003);
        g.beginPath();
        g.moveTo(-lw * 0.7, 0);
        g.lineTo(lw * 0.7, 0);
        g.stroke();
      }
      g.restore();
    }
    const t = new T.CanvasTexture(c);
    if (T.sRGBEncoding) t.encoding = T.sRGBEncoding;
    t.minFilter = T.LinearMipmapLinearFilter;
    t.magFilter = T.LinearFilter;
    return t;
  }
  function libBarkTex(rnd) {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#5A4635';
    g.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < 110; i++) {
      const x = rnd() * c.width, y = rnd() * c.height;
      const h = 18 + rnd() * 110, w = 0.8 + rnd() * 3.4;
      g.strokeStyle = rnd() < 0.55
        ? 'rgba(36,24,16,' + (0.10 + rnd() * 0.32).toFixed(3) + ')'
        : 'rgba(190,166,132,' + (0.05 + rnd() * 0.16).toFixed(3) + ')';
      g.lineWidth = w;
      g.beginPath();
      g.moveTo(x, y);
      g.bezierCurveTo(x + rnd() * 5 - 2.5, y + h * 0.33, x + rnd() * 5 - 2.5, y + h * 0.66, x + rnd() * 4 - 2, y + h);
      g.stroke();
    }
    const t = new T.CanvasTexture(c);
    if (T.sRGBEncoding) t.encoding = T.sRGBEncoding;
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.repeat.set(1, 2);
    return t;
  }
  function libBranch(g, a, b, r0, r1, m, seg) {
    const d = b.clone().sub(a), len = d.length();
    if (len < 1e-4) return null;
    const mesh = new T.Mesh(new T.CylinderGeometry(r1, r0, len, seg || 7, 1, false), m);
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(V3(0, 1, 0), d.normalize());
    mesh.castShadow = mesh.receiveShadow = true;
    g.add(mesh);
    return mesh;
  }

  /* --- 程序化绿化树：写实乔木（叶片贴图交叉面片 + 多级枝干），可参数化到 24m --- */
  function libTree(p0) {
    const P = p0 || {};
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const H = clamp(+P.height || 10, 2, 24);            // 树高 m
    const CW = clamp(+P.crown || 11, 1.5, 28);          // 冠幅直径 m
    const NC = Math.round(clamp(+P.clusters || 260, 20, 600)); // 叶簇数
    const TR = clamp(P.trunk == null ? 0.28 : +P.trunk, 0, 1); // 主干露出比例
    const tone = Math.round(clamp(P.tone == null ? 1 : +P.tone, 0, 2));
    const seed = Math.max(1, Math.round(+P.seed || 7));
    const detail = clamp(P.detail == null ? 1 : +P.detail, 0, 1); // 0=低 1=标准

    const g = new T.Group();
    // 确定性伪随机（xorshift），保证同 seed 重建形态一致
    let st = (seed * 2654435761) >>> 0 || 1;
    const rnd = () => { st ^= st << 13; st ^= st >>> 17; st ^= st << 5; st >>>= 0; return st / 4294967296; };
    const rng = (a, b) => a + (b - a) * rnd();

    const palettes = [
      [0x213C24, 0x2A4A2B, 0x355B33, 0x436D3B], // 深绿
      [0x2D4E2B, 0x3A6133, 0x49743C, 0x598746], // 中绿（自然、不荧光）
      [0x3D5C2D, 0x4C6E35, 0x5C803E, 0x6D9148]  // 黄绿
    ];
    const pal = palettes[tone];
    const texSize = detail > 0.5 ? 384 : 256;
    const leafMats = pal.map((hex, i) => {
      const tex = libLeafTex(hex, i, texSize, rnd);
      const m = libMat('叶片' + (i + 1), 0xffffff, 0.98, 0, {
        map: tex, alphaTest: 0.42, side: T.DoubleSide, transparent: false, depthWrite: true
      });
      m.envMapIntensity = 0.55;
      return m;
    });
    const mBark = libMat('树干', 0xffffff, 0.98, 0, { map: libBarkTex(rnd) });
    const mSoil = libMat('种植土', 0x3B2E23, 0.99, 0.0);

    const crownR = CW / 2;
    const trunkH = H * (0.12 + 0.32 * TR);
    const crownBottom = Math.max(H * 0.10, trunkH * 0.85);
    const crownTop = H;
    const crownCY = (crownBottom + crownTop) / 2;
    const crownRY = (crownTop - crownBottom) / 2;

    // 根颈 + 略弯曲主干
    const baseR = Math.max(0.08, crownR * (0.042 + 0.014 * TR));
    const flareH = Math.max(0.18, H * 0.035);
    g.add(libMesh(new T.CylinderGeometry(crownR * 0.12, crownR * 0.17, Math.max(0.05, H * 0.012), 18), mSoil, 0, Math.max(0.025, H * 0.006), 0));
    libBranch(g, V3(0, 0, 0), V3(0, flareH, 0), baseR * 1.55, baseR, mBark, 12);
    const leanX = crownR * rng(-0.035, 0.035), leanZ = crownR * rng(-0.035, 0.035);
    const tp0 = V3(0, flareH * 0.8, 0);
    const tp1 = V3(leanX * 0.35, trunkH * 0.52, leanZ * 0.35);
    const tp2 = V3(leanX, trunkH, leanZ);
    libBranch(g, tp0, tp1, baseR, baseR * 0.72, mBark, 10);
    libBranch(g, tp1, tp2, baseR * 0.72, baseR * 0.42, mBark, 9);

    // 主枝 + 次级枝：叶簇围绕枝端分布，避免规则球体
    const GA = 2.39996323;
    const nb = Math.round(clamp(7 + H * 0.55 + NC / 45, 8, 26));
    const tips = [];
    for (let i = 0; i < nb; i++) {
      const a = i * GA + rng(-0.20, 0.20);
      const sy = trunkH * rng(0.62, 1.02);
      const start = V3(leanX * (sy / trunkH), sy, leanZ * (sy / trunkH));
      const reach = crownR * rng(0.52, 0.90);
      const ey = clamp(crownCY + crownRY * rng(-0.35, 0.55),
        crownBottom + crownRY * 0.12, crownTop - crownRY * 0.12);
      const end = V3(Math.cos(a) * reach, ey, Math.sin(a) * reach);
      const mid = start.clone().lerp(end, 0.55);
      mid.y += crownRY * rng(0.04, 0.16);
      libBranch(g, start, mid, baseR * rng(0.30, 0.46), baseR * 0.22, mBark, 7);
      libBranch(g, mid, end, baseR * 0.22, baseR * 0.09, mBark, 6);
      tips.push({ start: start, end: end });
      const nt = 1 + (rnd() < 0.6 ? 1 : 0);
      for (let k = 0; k < nt; k++) {
        const tw = end.clone();
        tw.x += rng(-1, 1) * crownR * 0.18;
        tw.z += rng(-1, 1) * crownR * 0.18;
        tw.y += crownRY * rng(-0.12, 0.18);
        libBranch(g, end, tw, baseR * 0.10, baseR * 0.035, mBark, 5);
      }
    }

    // 叶簇中心：72% 沿枝端散布，28% 体积填充，形成连续但不规则的冠层
    const clusters = [];
    const perBranch = Math.max(1, Math.floor(NC * 0.72 / nb));
    const addCluster = (c, outer) => {
      const cs = crownR * (outer ? rng(0.16, 0.27) : rng(0.18, 0.30));
      const margin = cs * 0.46;
      const qx = c.x / Math.max(0.1, crownR - margin);
      const qy = (c.y - crownCY) / Math.max(0.1, crownRY - margin);
      const qz = c.z / Math.max(0.1, crownR - margin);
      const q = Math.sqrt(qx * qx + qy * qy + qz * qz);
      if (q > 1) {
        c.x /= q; c.z /= q;
        c.y = crownCY + (c.y - crownCY) / q;
      }
      c.y = clamp(c.y, margin, H - margin * 0.65);
      clusters.push({ c: c, cs: cs, outer: outer });
    };
    tips.forEach(t => {
      for (let j = 0; j < perBranch && clusters.length < NC; j++) {
        const u = rng(0.42, 1.10);
        const c = t.start.clone().lerp(t.end, Math.min(1.10, u));
        const sp = crownR * rng(0.06, 0.20);
        c.x += rng(-sp, sp); c.z += rng(-sp, sp);
        c.y += crownRY * rng(-0.12, 0.12);
        addCluster(c, true);
      }
    });
    while (clusters.length < NC) {
      const dy = rng(-1, 1), az = rng(0, 6.283);
      const hh = Math.sqrt(Math.max(0, 1 - dy * dy));
      const rr = Math.pow(rnd(), 1 / 3) * 0.88;
      const c = V3(hh * Math.cos(az) * crownR * rr,
        crownCY + dy * crownRY * rr,
        hh * Math.sin(az) * crownR * rr);
      addCluster(c, false);
    }

    // 交叉面片合并几何：低面数但有真实叶片轮廓；不用 InstancedMesh 保证包围盒正确
    const quad = new T.PlaneGeometry(1, 1);
    const qp = quad.attributes.position.array, qn = quad.attributes.normal.array, qu = quad.attributes.uv.array;
    const qi = quad.index.array;
    const byMat = [{ p: [], n: [], uv: [] }, { p: [], n: [], uv: [] }, { p: [], n: [], uv: [] }, { p: [], n: [], uv: [] }];
    const dummy = new T.Object3D(), nm = new T.Matrix3();
    const vt = new T.Vector3(), nt = new T.Vector3();
    const planes = detail > 0.5 ? 4 : 2;
    clusters.forEach(cl => {
      const lit = (cl.c.y - crownBottom) / Math.max(1e-6, crownTop - crownBottom);
      let mi = Math.floor(rnd() * 4);
      if (!cl.outer && mi > 1) mi -= 1;
      mi = Math.round(clamp(mi + (lit > 0.62 ? 1 : lit < 0.34 ? -1 : 0), 0, 3));
      const bin = byMat[mi];
      const baseA = rng(0, 6.283);
      for (let p = 0; p < planes; p++) {
        dummy.position.copy(cl.c);
        dummy.rotation.set(rng(-0.20, 0.20), baseA + p * Math.PI / planes + rng(-0.12, 0.12), rng(-0.16, 0.16));
        dummy.scale.set(cl.cs * rng(0.92, 1.12), cl.cs * rng(0.80, 1.12), 1);
        dummy.updateMatrix();
        nm.getNormalMatrix(dummy.matrix);
        for (let k = 0; k < qi.length; k++) {
          const vi = qi[k];
          vt.set(qp[vi * 3], qp[vi * 3 + 1], qp[vi * 3 + 2]).applyMatrix4(dummy.matrix);
          nt.set(qn[vi * 3], qn[vi * 3 + 1], qn[vi * 3 + 2]).applyMatrix3(nm).normalize();
          bin.p.push(vt.x, vt.y, vt.z);
          bin.n.push(nt.x, nt.y, nt.z);
          bin.uv.push(qu[vi * 2], qu[vi * 2 + 1]);
        }
      }
    });
    quad.dispose();
    byMat.forEach(bin => {
      if (!bin.p.length) return;
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.Float32BufferAttribute(bin.p, 3));
      geo.setAttribute('normal', new T.Float32BufferAttribute(bin.n, 3));
      geo.setAttribute('uv', new T.Float32BufferAttribute(bin.uv, 2));
      const mesh = new T.Mesh(geo, leafMats[byMat.indexOf(bin)]);
      mesh.castShadow = mesh.receiveShadow = true;
      g.add(mesh);
    });
    return g;
  }

  /* --- 避雷针：按参考图——蓝灰喷塑锥形光杆 + 底部黄铜套 + 顶部不锈钢球 + 细针 --- */
  function libLightningRod() {
    const g = new T.Group();
    const mPole = libMat('立杆喷塑', 0x8A9AAC, 0.46, 0.55);
    // 金属度别给太高：这套场景没有环境贴图，metalness 接近 1 的细杆会被渲成一条黑线
    const mBrass = libMat('黄铜套筒', 0xC9A63C, 0.36, 0.72);
    const mBall = libMat('不锈钢球头', 0xC2C8CE, 0.32, 0.46);
    const mNeedle = libMat('不锈钢针尖', 0xD8DDE2, 0.26, 0.40);

    const SLV = 0.30, H = 6.0, R0 = 0.055, R1 = 0.037;

    // 底部黄铜套筒：比杆身略粗一圈，顶端收口过渡
    g.add(libMesh(new T.CylinderGeometry(R0 + 0.009, R0 + 0.009, SLV, 24), mBrass, 0, SLV / 2, 0));
    g.add(libMesh(new T.CylinderGeometry(R0 + 0.001, R0 + 0.009, 0.020, 24), mBrass, 0, SLV + 0.010, 0));

    // 杆身：一根到底的锥形光杆，不分节、无箍
    const p0 = SLV + 0.020, topY = p0 + H;
    g.add(libMesh(new T.CylinderGeometry(R1, R0, H, 26), mPole, 0, p0 + H / 2, 0));

    // 球头：杆顶直接插进球体下缘，不留颈圈
    const BR = 0.112, ballY = topY + BR * 0.62;
    g.add(libMesh(new T.SphereGeometry(BR, 28, 20), mBall, 0, ballY, 0));

    // 细针：从球顶正中伸出，越往上越细（根部 Ø16 mm，和真实接闪杆一个量级）
    const nY = ballY + BR * 0.96;
    g.add(libMesh(new T.CylinderGeometry(0.0032, 0.0080, 0.80, 10), mNeedle, 0, nY + 0.40, 0));
    return g;
  }

  /* --- 路灯：6 m 锥形杆 + 弯臂 + 单头灯具 --- */
  function libStreetLight() {
    const g = new T.Group();
    const mConc = libMat('混凝土基础', 0x9EA29D, 0.94, 0.03);
    const mSteel = libMat('喷塑灯杆', 0x8E959B, 0.44, 0.62);
    const mBody = libMat('灯具外壳', 0x8A9096, 0.40, 0.60);
    const mLamp = libMat('灯具出光面', 0xE8EEF2, 0.24, 0.06, { emissive: 0xBFD6E4, emissiveIntensity: 0.35 });

    const BH = 0.20, H = 6.0;
    g.add(libMesh(new T.BoxGeometry(0.56, BH, 0.56), mConc, 0, BH / 2, 0));
    g.add(libMesh(new T.CylinderGeometry(0.21, 0.21, 0.024, 20), mSteel, 0, BH + 0.012, 0));
    const p0 = BH + 0.024;
    g.add(libMesh(new T.CylinderGeometry(0.052, 0.095, H, 20), mSteel, 0, p0 + H / 2, 0));
    // 杆身检修门
    g.add(libMesh(new T.BoxGeometry(0.006, 0.34, 0.10), mSteel, 0.089, p0 + 0.55, 0));
    // 弯臂
    const curve = new T.CatmullRomCurve3([
      new T.Vector3(0, p0 + H - 0.10, 0),
      new T.Vector3(0.30, p0 + H + 0.34, 0),
      new T.Vector3(0.86, p0 + H + 0.40, 0),
      new T.Vector3(1.20, p0 + H + 0.28, 0)
    ]);
    g.add(libMesh(new T.TubeGeometry(curve, 26, 0.046, 10, false), mSteel, 0, 0, 0));
    // 灯头
    const head = new T.Group();
    head.position.set(1.20, p0 + H + 0.22, 0);
    head.rotation.z = 0.12;
    head.add(libMesh(new T.BoxGeometry(0.62, 0.13, 0.26), mBody, 0.10, 0, 0));
    head.add(libMesh(new T.BoxGeometry(0.52, 0.02, 0.20), mLamp, 0.10, -0.072, 0));
    g.add(head);
    return g;
  }

  /* --- 消防箱：红色箱体 + 玻璃门 + 顶面标识 --- */
  function libFireBox() {
    const g = new T.Group();
    const mRed = libMat('消防箱体', 0xC0251C, 0.52, 0.10);
    const mDark = libMat('深色部件', 0x2C3238, 0.52, 0.36);
    const mGlass = libMat('箱门玻璃', 0x9FB4BE, 0.08, 0.10, { transparent: true, opacity: 0.35 });
    const mLabel = libMat('箱体标识', 0xFFFFFF, 0.62, 0.04,
      { map: libTextTex('消防器材', { w: 320, h: 110, bg: '#C0251C', fg: '#FFFFFF', scale: 0.46 }) });

    const W = 0.72, H = 1.02, D = 0.26, legH = 0.16;
    [-1, 1].forEach(s => {
      g.add(libMesh(new T.BoxGeometry(0.06, legH, 0.06), mDark, s * (W / 2 - 0.08), legH / 2, 0));
    });
    const by = legH + H / 2;
    g.add(libMesh(new T.BoxGeometry(W, H, D), mRed, 0, by, 0));
    g.add(libMesh(new T.BoxGeometry(W - 0.06, H - 0.08, 0.02), mRed, 0, by, D / 2 + 0.008));
    g.add(libMesh(new T.BoxGeometry(W - 0.20, H * 0.36, 0.012), mGlass, 0, by + H * 0.12, D / 2 + 0.022));
    g.add(libMesh(new T.BoxGeometry(0.03, 0.11, 0.03), mDark, W / 2 - 0.12, by - H * 0.18, D / 2 + 0.03));
    g.add(libMesh(new T.PlaneGeometry(0.44, 0.14), mLabel, 0, by + H * 0.42, D / 2 + 0.024));
    return g;
  }

  /* --- 消防栓：地上式，三出口 --- */
  function libHydrant() {
    const g = new T.Group();
    const mRed = libMat('消防栓体', 0xC0251C, 0.50, 0.14);
    const mDark = libMat('深色部件', 0x33383D, 0.55, 0.40);
    const mCap = libMat('栓盖', 0xB21F17, 0.46, 0.18);

    const BH = 0.10;
    g.add(libMesh(new T.CylinderGeometry(0.17, 0.19, BH, 18), mDark, 0, BH / 2, 0));
    g.add(libMesh(new T.CylinderGeometry(0.145, 0.145, 0.03, 18), mRed, 0, BH + 0.015, 0));
    const bodyH = 0.56, b0 = BH + 0.03;
    g.add(libMesh(new T.CylinderGeometry(0.105, 0.115, bodyH, 18), mRed, 0, b0 + bodyH / 2, 0));
    g.add(libMesh(new T.CylinderGeometry(0.13, 0.13, 0.05, 18), mRed, 0, b0 + bodyH, 0));
    g.add(libMesh(new T.CylinderGeometry(0.105, 0.115, 0.06, 18), mCap, 0, b0 + bodyH + 0.055, 0));
    g.add(libMesh(new T.SphereGeometry(0.075, 16, 10), mCap, 0, b0 + bodyH + 0.10, 0));
    g.add(libMesh(new T.CylinderGeometry(0.028, 0.028, 0.035, 6), mDark, 0, b0 + bodyH + 0.185, 0));
    [-1, 1].forEach(s => {
      const n = libMesh(new T.CylinderGeometry(0.055, 0.062, 0.10, 14), mRed, s * 0.13, b0 + bodyH - 0.10, 0);
      n.rotation.z = Math.PI / 2;
      g.add(n);
      const c = libMesh(new T.CylinderGeometry(0.048, 0.048, 0.035, 14), mDark, s * 0.185, b0 + bodyH - 0.10, 0);
      c.rotation.z = Math.PI / 2;
      g.add(c);
    });
    const fn = libMesh(new T.CylinderGeometry(0.055, 0.062, 0.10, 14), mRed, 0, b0 + bodyH - 0.10, 0.13);
    fn.rotation.x = Math.PI / 2;
    g.add(fn);
    return g;
  }

  /* --- 消防器材柜：落地红漆钢柜，上部敞开双格 + 下部双开门 + 石材台面 --- */
  function libFireCabinet() {
    const g = new T.Group();
    const mRed = libMat('柜体红漆', 0xB5342A, 0.50, 0.14);
    const mInner = libMat('柜内衬板', 0xD6D6D2, 0.72, 0.04);
    const mDoor = libMat('柜门面板', 0xC2C3CA, 0.48, 0.16);
    const mFrame = libMat('门框白边', 0xEDEDEA, 0.56, 0.06);
    const mTop = libMat('台面石材', 0xBDBCB6, 0.86, 0.04);
    const mBase = libMat('混凝土底座', 0xA8A9A4, 0.93, 0.03);
    const mDark = libMat('五金件', 0x2C3238, 0.52, 0.36);
    const mBlue = libMat('柜体标识', 0xFFFFFF, 0.58, 0.05,
      { map: libTextTex('消防器材', { w: 320, h: 128, bg: '#2F6FBF', fg: '#FFFFFF', scale: 0.52 }) });

    const W = 1.10, H = 1.30, D = 0.52, ST = 0.11;
    const IW = W - ST * 2;            // 内部净宽 0.88

    // 混凝土底座
    const PH = 0.08;
    g.add(libMesh(new T.BoxGeometry(1.26, PH, 0.66), mBase, 0, PH / 2, 0));
    const y0 = PH;

    // 柜体骨架：左右厚边框 + 背板 + 底板 + 中横梁 + 顶封板
    [-1, 1].forEach(s => {
      g.add(libMesh(new T.BoxGeometry(ST, H, D), mRed, s * (W / 2 - ST / 2), y0 + H / 2, 0));
    });
    g.add(libMesh(new T.BoxGeometry(IW, H, 0.04), mRed, 0, y0 + H / 2, -(D / 2 - 0.02)));
    g.add(libMesh(new T.BoxGeometry(IW, 0.06, D), mRed, 0, y0 + 0.03, 0));
    g.add(libMesh(new T.BoxGeometry(IW, 0.06, D), mRed, 0, y0 + 0.71, 0));
    g.add(libMesh(new T.BoxGeometry(IW, 0.13, D), mRed, 0, y0 + 1.235, 0));

    // 上部敞开格（0.74~1.17）：浅色内衬 + 中间隔板
    const nY = y0 + 0.955;
    g.add(libMesh(new T.BoxGeometry(IW, 0.43, 0.016), mInner, 0, nY, -(D / 2 - 0.048)));
    [-1, 1].forEach(s => {
      g.add(libMesh(new T.BoxGeometry(0.016, 0.43, D - 0.10), mInner, s * (IW / 2 - 0.008), nY, 0.01));
    });
    g.add(libMesh(new T.BoxGeometry(IW, 0.016, D - 0.10), mInner, 0, nY + 0.015, 0.01));
    g.add(libMesh(new T.BoxGeometry(IW, 0.016, D - 0.10), mInner, 0, y0 + 0.755, 0.01));
    // 格内左侧小标牌
    g.add(libMesh(new T.BoxGeometry(0.012, 0.13, 0.09), mFrame, -(IW / 2 - 0.014), nY, 0.14));

    // 下部双开门：白边框 + 浅灰门板 + 拉手
    const dW = (IW - 0.02) / 2, dH = 0.62;
    [-1, 1].forEach(s => {
      const dx = s * (dW / 2 + 0.01);
      g.add(libMesh(new T.BoxGeometry(dW, dH, 0.016), mFrame, dx, y0 + 0.37, D / 2 - 0.008));
      g.add(libMesh(new T.BoxGeometry(dW - 0.07, dH - 0.07, 0.010), mDoor, dx, y0 + 0.37, D / 2 - 0.003));
      g.add(libMesh(new T.BoxGeometry(0.018, 0.10, 0.020), mDark, dx - s * (dW / 2 - 0.05), y0 + 0.37, D / 2 + 0.008));
    });

    // 石材台面（略微出挑）
    g.add(libMesh(new T.BoxGeometry(W + 0.06, 0.045, D + 0.06), mTop, 0, y0 + H + 0.0225, 0));

    // 正面顶部蓝色标识
    g.add(libMesh(new T.PlaneGeometry(0.13, 0.075), mBlue, 0, y0 + 1.235, D / 2 + 0.004));
    return g;
  }

  /* --- 标识牌：立柱 + 双面牌面 --- */
  function libSign() {
    const g = new T.Group();
    const mSteel = libMat('标志杆', 0x8E959B, 0.44, 0.66);
    const mConc = libMat('混凝土基础', 0x9EA29D, 0.94, 0.03);
    const mPanel = libMat('标志牌面', 0xFFFFFF, 0.55, 0.05,
      { map: libTextTex('禁止烟火', { w: 384, h: 240, bg: '#1B4FA8', fg: '#FFFFFF', border: '#FFFFFF', scale: 0.30 }) });

    const BH = 0.12, H = 2.15;
    g.add(libMesh(new T.BoxGeometry(0.36, BH, 0.36), mConc, 0, BH / 2, 0));
    g.add(libMesh(new T.CylinderGeometry(0.042, 0.048, H, 14), mSteel, 0, BH + H / 2, 0));
    const py = BH + H - 0.42;
    g.add(libMesh(new T.BoxGeometry(0.86, 0.58, 0.03), mSteel, 0, py, 0));
    g.add(libMesh(new T.PlaneGeometry(0.82, 0.54), mPanel, 0, py, 0.017));
    const back = libMesh(new T.PlaneGeometry(0.82, 0.54), mPanel, 0, py, -0.017);
    back.rotation.y = Math.PI;
    g.add(back);
    return g;
  }

  /* --- 界桩：混凝土方桩 + 红色色带 --- */
  function libBollard() {
    const g = new T.Group();
    const mStone = libMat('界桩混凝土', 0xBEBFB9, 0.92, 0.03);
    const mPaint = libMat('界桩色带', 0xC0251C, 0.60, 0.06);
    const W = 0.18, H = 0.72;
    g.add(libMesh(new T.BoxGeometry(W, H, W), mStone, 0, H / 2, 0));
    g.add(libMesh(new T.BoxGeometry(W - 0.03, 0.05, W - 0.03), mStone, 0, H + 0.02, 0));
    g.add(libMesh(new T.BoxGeometry(W + 0.008, 0.10, W + 0.008), mPaint, 0, H - 0.14, 0));
    g.add(libMesh(new T.BoxGeometry(W + 0.10, 0.08, W + 0.10), mStone, 0, 0.04, 0));
    return g;
  }

  const MODEL_LIB = [
    { key: 'monitor',    name: '监控立杆', cat: '安防监控', tip: '6.2 m · 球机+设备箱', thumb: { y0: 0.62 }, build: libMonitor },
    { key: 'lightning',  name: '避雷针',   cat: '防雷接地', tip: '7.3 m · 球头避雷针', thumb: { y0: 0.74 }, build: libLightningRod },
    { key: 'streetlamp', name: '路灯',     cat: '照明',     tip: '6.0 m · 弯臂单头',     build: libStreetLight },
    { key: 'cycad',      name: '苏铁',     cat: '绿化',     tip: '1.7 m · 88 片羽状叶',   build: libCycad },
    { key: 'tree',       name: '绿化树',   cat: '绿化',     tip: '常绿乔木 · 可调至 24m 大树', build: libTree,
      params: [
        { k: 'height',   n: '树高 m',      min: 2,   max: 24,  step: 0.5, def: 10 },
        { k: 'crown',    n: '冠幅 m',      min: 1.5, max: 28,  step: 0.5, def: 11 },
        { k: 'clusters', n: '叶簇数',      min: 20,  max: 600, step: 10,  def: 260 },
        { k: 'trunk',    n: '主干露出',    min: 0,   max: 1,   step: 0.05,def: 0.28 },
        { k: 'tone',     n: '色调',        min: 0,   max: 2,   step: 1,   def: 1 },
        { k: 'detail',   n: '叶片精度',    min: 0,   max: 1,   step: 1,   def: 1 },
        { k: 'seed',     n: '形态种子',    min: 1,   max: 999, step: 1,   def: 7 }
      ] },
    { key: 'firebox',    name: '消防箱',   cat: '消防',     tip: '1.0 m · 玻璃门',       build: libFireBox },
    { key: 'hydrant',    name: '消防栓',   cat: '消防',     tip: '地上式 · 三出口',      build: libHydrant },
    { key: 'firecab',    name: '消防器材柜', cat: '消防',   tip: '1.4 m · 双格+双开门',  build: libFireCabinet },
    { key: 'sign',       name: '标识牌',   cat: '标识',     tip: '2.2 m · 双面牌面',     build: libSign },
    { key: 'bollard',    name: '界桩',     cat: '标识',     tip: '0.72 m · 混凝土',      build: libBollard }
  ];

  // 统计一个 Group 的几何/材质/贴图，供属性卡与释放用
  function libCollect(g) {
    const geos = new Set(), mats = new Set(), texs = new Set();
    let meshes = 0, tris = 0;
    g.traverse(o => {
      if (!o.isMesh) return;
      meshes++;
      if (o.geometry) {
        geos.add(o.geometry);
        const n = o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count;
        tris += Math.floor(n / 3);
      }
      fbxRealMatsOf(o).forEach(m => {
        if (!m || !m.isMaterial) return;
        mats.add(m);
        if (m.userData.origSide == null) m.userData.origSide = m.side;
        fbxTexKeys.forEach(k => { if (m[k] && m[k].isTexture) texs.add(m[k]); });
      });
    });
    return { geos, mats, texs, meshes, tris };
  }
  // 归一化模型库构件的可配参数：以 def.params 的默认值打底，用传入值覆盖
  function libNormParams(def, src) {
    const out = {};
    (def.params || []).forEach(d => { out[d.k] = d.def; });
    if (src) Object.keys(out).forEach(k => { if (src[k] != null) out[k] = src[k]; });
    return out;
  }
  function libAddModel(key, opts) {
    const o = opts || {};
    const def = MODEL_LIB.find(d => d.key === key);
    if (!def) { console.warn('未知模型库条目', key); return null; }
    const params = def.params ? libNormParams(def, o.params) : null;
    let group = null;
    try { group = def.build(params || undefined); } catch (e) { console.warn('模型构建失败', key, e); return null; }
    if (!group) return null;
    const parts = libCollect(group);
    const md = {
      id: o.id || nid(), name: o.name || def.name, lib: key,
      bytes: null, texFiles: [], up: 'Y',
      rotX: 0, rotY: o.rotY == null ? 0 : +o.rotY, rotZ: 0,
      doubleSide: false, castShadow: true, visible: true, scale: 1,
      params: params,
      meshes: parts.meshes, tris: parts.tris, texCount: parts.texs.size,
      misses: new Set(), texMatches: new Map(),
      _geos: parts.geos, _mats: parts.mats, _texs: parts.texs,
      group: group
    };
    group.name = '模型·' + md.name;
    group.userData.sel = { type: 'model', id: md.id };
    group.traverse(x => { if (x.isMesh) x.userData.sel = { type: 'model', id: md.id }; });
    const box = new T.Box3().setFromObject(group);
    const sz = box.isEmpty() ? new T.Vector3() : box.getSize(new T.Vector3());
    md.size = [sz.x, sz.y, sz.z];
    fbxApplyTransform(md);
    fbxApplyFlags(md);
    modelsG.add(group);
    const baseX = Math.round((o.x == null ? cam.target.x : o.x) * 4) / 4;
    const baseZ = Math.round((o.z == null ? cam.target.z : o.z) * 4) / 4;
    fbxGroundAt(group, baseX, baseZ, o.ground !== false, o.groundY);
    if (!o.quiet && o.undo !== false) pushUndo();
    ST.models.push(md);
    if (!o.quiet) {
      refreshList(); updateSelBox(); scheduleAutosave();
      if (o.sel !== false) setSel({ type: 'model', id: md.id });
      // 新构件入场改变该处地面：重建让管道支墩重新落地
      if (ST.pipes.length) rebuild();
    }
    return md;
  }
  // 参数化构件改参数后重建几何：保留位置/旋转/缩放/可见/材质微调，按原底面重新落地
  function libRebuildParams(md) {
    const def = md && md.lib && MODEL_LIB.find(d => d.key === md.lib);
    if (!def || !def.params || !md.group) return false;
    const old = md.group;
    const pos = old.position.clone(), vis = old.visible;
    let grp = null;
    try { grp = def.build(libNormParams(def, md.params)); } catch (e) { console.warn('模型重建失败', e); return false; }
    if (!grp) return false;
    // 记录旧材质微调（按 材质名#序号），重建后回放
    const tune = md.matTune ? JSON.parse(JSON.stringify(md.matTune)) : null;
    modelsG.remove(old); fbxDisposeGroup(md);
    grp.position.copy(pos); grp.visible = vis;
    md.group = grp;
    grp.name = '模型·' + md.name;
    grp.userData.sel = { type: 'model', id: md.id };
    grp.traverse(x => { if (x.isMesh) x.userData.sel = { type: 'model', id: md.id }; });
    const parts = libCollect(grp);
    md._geos = parts.geos; md._mats = parts.mats; md._texs = parts.texs;
    md.meshes = parts.meshes; md.tris = parts.tris; md.texCount = parts.texs.size;
    const b = new T.Box3().setFromObject(grp);
    if (!b.isEmpty()) md.size = b.getSize(new T.Vector3()).toArray();
    md.matTune = tune;
    if (tune) fbxApplyMatTune(md);
    fbxApplyTransform(md); fbxApplyFlags(md);
    modelsG.add(grp); grp.updateMatrixWorld(true);
    updateSelBox(); scheduleAutosave();
    return true;
  }
  // 读档：模型库构件走程序化重建，不碰 IndexedDB
  function libBuildFromMeta(meta) {
    const md = libAddModel(meta.lib, { id: meta.id, name: meta.name, x: meta.x, z: meta.z, ground: false, quiet: true, params: meta.params });
    if (!md) return null;
    md.rotX = +meta.rotX || 0;
    md.rotY = +meta.rotY || 0;
    md.rotZ = +meta.rotZ || 0;
    md.scale = +meta.scale > 0 ? +meta.scale : 1;
    md.doubleSide = !!meta.doubleSide;
    md.castShadow = meta.castShadow !== false;
    md.visible = meta.visible !== false;
    md.matTune = meta.mats ? JSON.parse(JSON.stringify(meta.mats)) : null;
    md.group.position.set(+meta.x || 0, +meta.y || 0, +meta.z || 0);
    md.group.visible = md.visible;
    fbxApplyTransform(md);
    fbxApplyFlags(md);
    fbxApplyMatTune(md);
    md.group.updateMatrixWorld(true);   // 保证支墩/落地射线命中最新位置
    return md;
  }

  /* --- 缩略图：用主渲染器离屏渲一张小图，首次生成后缓存 --- */
  const libThumbCache = {};
  function libThumb(key) {
    if (libThumbCache[key] != null) return libThumbCache[key];
    const def = MODEL_LIB.find(d => d.key === key);
    if (!def) return '';
    const S = 192;
    let g = null, rt = null, url = '';
    const oldRT = renderer.getRenderTarget();
    const oldClear = renderer.autoClear;
    const oldCC = renderer.getClearColor(new T.Color());
    const oldCA = renderer.getClearAlpha();
    try {
      g = def.build();
      let box = new T.Box3().setFromObject(g);
      // 细高杆件（监控立杆、避雷针）整根塞进方形画框后，顶上的球机 / 球头只剩几个像素，
      // 卡片上根本看不出是什么。允许模型声明 thumb:{ y0 } 只取上半段构图。
      if (def.thumb && def.thumb.y0 != null && !box.isEmpty()) {
        const full = box.clone();
        box.min.y = full.min.y + (full.max.y - full.min.y) * def.thumb.y0;
      }
      const c = box.getCenter(new T.Vector3());
      const sz = box.getSize(new T.Vector3());
      const sc = new T.Scene();
      sc.background = new T.Color(0x171d23);
      sc.add(g);   // 少了这一句就是「渲了个空场景」，缩略图会是一片纯背景色
      // 灯光强度照抄主场景（hemi 0.68 / sun 1.18 / fill 0.22）：
      // 打得比主场景亮一倍的话，ACES 会把红色压成粉色，缩略图和实际插入效果对不上
      sc.add(new T.HemisphereLight(0xFFFFFF, 0x9AA6AD, 0.74));
      const kd = new T.DirectionalLight(0xFFF4E0, 1.24);
      kd.position.set(2.4, 4.0, 2.0); sc.add(kd);
      const fd = new T.DirectionalLight(0xBCD6FF, 0.26);
      fd.position.set(-2.4, 1.6, -2.2); sc.add(fd);
      // 按包围盒算相机距离：用包围球会让细高杆件缩得很小，直接按高度/宽度分别求再取大值
      const FOV = 30 * D2R;
      const halfH = Math.max(sz.y * 0.5, 0.15);
      const halfW = Math.max(Math.hypot(sz.x, sz.z) * 0.5, 0.15);
      const dist = Math.max(halfH, halfW) / Math.tan(FOV / 2) * 1.14;
      const camT = new T.PerspectiveCamera(30, 1, Math.max(0.02, dist * 0.05), dist * 8);
      const dir = new T.Vector3(0.86, 0.52, 1.0).normalize();
      camT.position.copy(c).addScaledVector(dir, dist);
      camT.lookAt(c);
      camT.updateMatrixWorld(true);
      rt = new T.WebGLRenderTarget(S, S, {
        minFilter: T.LinearFilter, magFilter: T.LinearFilter,
        format: T.RGBAFormat, type: T.UnsignedByteType, depthBuffer: true, stencilBuffer: false
      });
      renderer.autoClear = true;
      renderer.setRenderTarget(rt);
      renderer.render(sc, camT);
      const buf = new Uint8Array(S * S * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, S, S, buf);
      // 渲进 RenderTarget 时 three 的输出编码固定退化成线性（r149 对非 XR 目标如此），
      // 读回来的像素是线性的，这里手工补一次 sRGB 传输函数，否则缩略图会一片死黑。
      const lut = new Uint8Array(256);
      for (let i = 0; i < 256; i++) {
        const x = i / 255;
        const y = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
        lut[i] = Math.max(0, Math.min(255, Math.round(y * 255)));
      }
      const cv = document.createElement('canvas');
      cv.width = S; cv.height = S;
      const ctx = cv.getContext('2d');
      const img = ctx.createImageData(S, S);
      for (let y = 0; y < S; y++) {
        const sy = S - 1 - y;   // RT 读回来是上下颠倒的
        for (let x = 0; x < S; x++) {
          const si = (sy * S + x) * 4, di = (y * S + x) * 4;
          img.data[di] = lut[buf[si]];
          img.data[di + 1] = lut[buf[si + 1]];
          img.data[di + 2] = lut[buf[si + 2]];
          img.data[di + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      url = cv.toDataURL('image/png');
    } catch (e) {
      console.warn('模型缩略图生成失败', key, e);
      url = '';
    } finally {
      renderer.setRenderTarget(oldRT);
      renderer.autoClear = oldClear;
      renderer.setClearColor(oldCC, oldCA);
      if (rt) { try { rt.dispose(); } catch (e) {} }
      if (g) g.traverse(o => {
        if (!o.isMesh) return;
        if (o.geometry) { try { o.geometry.dispose(); } catch (e) {} }
        fbxRealMatsOf(o).forEach(m => {
          if (!m) return;
          fbxTexKeys.forEach(k => { if (m[k] && m[k].isTexture) { try { m[k].dispose(); } catch (e) {} } });
          try { m.dispose(); } catch (e) {}
        });
      });
    }
    libThumbCache[key] = url;
    return url;
  }

  /* --- 模型库弹窗 --- */
  let libQueue = [], libThumbRunning = false;
  function libRenderGrid() {
    const box = el('libGrid');
    if (!box) return;
    const q = ((el('libSearch') && el('libSearch').value) || '').trim().toLowerCase();
    const hit = MODEL_LIB.filter(d => !q || (d.name + ' ' + d.cat + ' ' + (d.tip || '') + ' ' + d.key).toLowerCase().indexOf(q) >= 0);
    box.innerHTML = hit.length
      ? hit.map(d =>
          '<button class="libcard" data-k="' + esc(d.key) + '" title="' + esc(d.cat + ' · ' + (d.tip || d.name)) + '">' +
          '<span class="lth"><span class="ph">渲染中…</span>' +
          '<img alt="" style="display:none"><span class="cat">' + esc(d.cat) + '</span></span>' +
          '<b>' + esc(d.name) + '</b><i>' + esc(d.tip || '') + '</i></button>').join('')
      : '<div class="libempty">没有匹配的模型</div>';
    if (el('libCount')) el('libCount').textContent = hit.length + ' / ' + MODEL_LIB.length + ' 个';
    box.querySelectorAll('.libcard').forEach(c => { c.onclick = () => libArm(c.dataset.k); });
    libQueue = Array.from(box.querySelectorAll('.libcard')).map(c => ({ key: c.dataset.k, card: c }));
    libSyncPanel();
    // 缩略图逐帧生成，避免一打开就卡住主线程
    if (!libThumbRunning) { libThumbRunning = true; requestAnimationFrame(libFillThumbs); }
  }
  function libFillThumbs() {
    const job = libQueue.shift();
    if (!job) { libThumbRunning = false; return; }
    if (job.card.isConnected) {
      const url = libThumb(job.key);
      const img = job.card.querySelector('img');
      const ph = job.card.querySelector('.ph');
      if (img && url) { img.src = url; img.style.display = ''; if (ph) ph.style.display = 'none'; }
      else if (ph) ph.textContent = '无预览';
    }
    requestAnimationFrame(libFillThumbs);
  }

  /* --- 放置：鼠标上挂一个半透明幽灵，点场景落地 --- */
  let libGhost = null, libArmed = null;
  const libGhostRingMat = new T.MeshBasicMaterial({
    color: 0x2ED0FF, transparent: true, opacity: 0.6, side: T.DoubleSide,
    depthWrite: false, depthTest: false, toneMapped: false
  });
  function libMakeGhost(key) {
    const def = MODEL_LIB.find(d => d.key === key);
    if (!def) return null;
    let g = null;
    try { g = def.build(); } catch (e) { console.warn('预览构建失败', key, e); return null; }
    if (!g) return null;
    g.traverse(o => {
      if (!o.isMesh) return;
      o.castShadow = o.receiveShadow = false;
      o.renderOrder = 6;
      const list = Array.isArray(o.material) ? o.material : [o.material];
      list.forEach(m => {
        if (!m) return;
        m.transparent = true;
        m.opacity = Math.min(0.45, (m.opacity == null ? 1 : m.opacity) * 0.45 + 0.06);
        m.depthWrite = false;
        m.needsUpdate = true;
      });
    });
    // 落地脚环：一眼看清落点与占位范围
    const box = new T.Box3().setFromObject(g);
    const sz = box.isEmpty() ? new T.Vector3(0.6, 0, 0.6) : box.getSize(new T.Vector3());
    const r = Math.max(0.28, Math.hypot(sz.x, sz.z) * 0.5);
    const ring = new T.Mesh(new T.RingGeometry(r * 0.94, r, 44), libGhostRingMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.015;
    ring.renderOrder = 7;
    g.add(ring);
    // 幽灵不参与拾取
    g.traverse(o => { o.raycast = () => {}; });
    return g;
  }
  // 返回 [x, z] 二元组（不是 Vector3），取 z 用下标 1
  function libSnapXZ(x, z) {
    const G = ST.snap ? 0.25 : 0;
    return G ? [Math.round(x / G) * G, Math.round(z / G) * G] : [x, z];
  }
  // 幽灵跟随鼠标：只更新位置，不重建几何
  function libGhostFollow(ev) {
    if (!libGhost) return;
    const p = placeGround(ev);           // 命中导入场景表面，斜面上 x/z/y 才是真实落点
    if (!p) return;
    const q = libSnapXZ(p.x, p.z);
    libGhost.position.set(q[0], p.y, q[1]);  // 幽灵预览也贴到该处地面，避免看着悬空
  }
  function libArm(key) {
    const def = MODEL_LIB.find(d => d.key === key);
    if (!def) return;
    libDisarm(true);
    libArmed = key;
      libGhost = libMakeGhost(key);
    if (libGhost) {
      const q = libSnapXZ(cam.target.x, cam.target.z);
      libGhost.position.set(q[0], surfaceGroundAt(q[0], q[1]), q[1]);
      modelsG.add(libGhost);
    }
    ST.mode = 'lib';
    renderer.domElement.style.cursor = 'copy';
    const chip = el('modeChip');
    if (chip) chip.textContent = '放置模型';
    hint('已选「' + def.name + '」：在场景里点一下落地（Esc 取消）');
    libSyncPanel();
  }
  function libDisarm(quiet) {
    const wasLib = ST.mode === 'lib';
    if (libGhost) {
      if (libGhost.parent) libGhost.parent.remove(libGhost);
      libGhost.traverse(o => {
        if (o.geometry) { try { o.geometry.dispose(); } catch (e) {} }
        const list = Array.isArray(o.material) ? o.material : [o.material];
        list.forEach(m => {
          if (!m || m === libGhostRingMat) return;
          if (m.map) { try { m.map.dispose(); } catch (e) {} }
          try { m.dispose(); } catch (e) {}
        });
      });
      libGhost = null;
    }
    libArmed = null;
    if (wasLib) {
      ST.mode = 'select';
      renderer.domElement.style.cursor = 'grab';
      const chip = el('modeChip');
      if (chip) chip.textContent = '选择';
      ['select', 'draw', 'valve', 'flange', 'device', 'measure'].forEach(k => {
        const b = el('m_' + k); if (b) b.classList.toggle('on', k === 'select');
      });
    }
    libSyncPanel();
    if (!quiet && wasLib) hint('已取消放置');
  }
  // 在指定落点生成实体模型（幽灵换成真身），生成后自动选中以便拖三轴箭头
  function libPlaceAt(x, z, groundY) {
    const key = libArmed;
    if (!key) return null;
    const q = libSnapXZ(x, z);
    libDisarm(true);
    const md = libAddModel(key, { x: q[0], z: q[1], groundY: groundY });
    if (md) hint('已放置「' + md.name + '」：拖红 X / 绿 Y / 蓝 Z 箭头调位置，右侧可改参数');
    return md;
  }
  function libSyncPanel() {
    const arm = el('libArm');
    const nm = el('libArmName');
    const def = libArmed ? MODEL_LIB.find(d => d.key === libArmed) : null;
    if (arm) arm.classList.toggle('on', !!def);
    if (nm) nm.textContent = def ? def.name : '—';
    const grid = el('libGrid');
    if (grid) grid.querySelectorAll('.libcard').forEach(c => { c.classList.toggle('on', c.dataset.k === libArmed); });
  }
  function libOpenMgr() {
    const d = el('libMgr');
    if (!d) return;
    d.classList.add('on');
    libRenderGrid();
  }
  function libCloseMgr() {
    const d = el('libMgr');
    if (d) d.classList.remove('on');
    libDisarm(true);
  }

  function fbxFocus(md) {
    if (!md || !md.group) return;
    const box = new T.Box3().setFromObject(md.group);
    if (box.isEmpty()) return;
    const c = box.getCenter(new T.Vector3()), s = box.getSize(new T.Vector3());
    cam.target.copy(c);
    cam.radius = Math.max(4, Math.max(s.x, s.y, s.z) * 1.5 + 2);
    applyCam();
    hint('已对准模型：' + md.name);
  }
  function fbxDelete(md, quiet) {
    if (!md) return;
    if (!quiet && !confirm('删除模型「' + md.name + '」？')) return;
    const old = md.group;
    modelsG.remove(old);
    fbxDisposeGroup(md);
    ST.models = ST.models.filter(m => m.id !== md.id);
    // 同步从「应存在的模型」清单里摘掉：serialize() 在 ST.models 为空时会回退到这份清单，
    // 不同步的话删掉最后一个模型后存档里还留着它，刷新就"复活"了
    if (ST.modelMeta) ST.modelMeta = ST.modelMeta.filter(x => x && x.id !== md.id);
    if (ST.sel && ST.sel.id === md.id) ST.sel = null;
    fbxIdb('readwrite', st => st.delete(PROJ.scope(md.id)));
    pubAssetRevBump();   // 外部资源变了：展示端 Content/<站编号>.res 需要重写
    refreshList(); updateSelBox(); showProps(); scheduleAutosave();
    if (!quiet) hint('已删除模型（本机缓存同时清除）');
  }
  // 只清当前项目的缓存，不动其它站点项目
  async function fbxClearProjectCache(pid) {
    const target = pid || PROJ.current();
    if (!target) return;
    try {
      const db = await fbxDB();
      await new Promise(res => {
        const tx = db.transaction(FBX_STORE, 'readwrite');
        const st = tx.objectStore(FBX_STORE);
        const rq = st.openCursor();
        rq.onsuccess = e => {
          const cur = e.target.result;
          if (!cur) return;
          const rec = cur.value;
          const owner = rec && rec.proj ? rec.proj : String(cur.key).split('|')[0];
          if (owner === target) cur.delete();
          cur.continue();
        };
        tx.oncomplete = () => res();
        tx.onerror = () => res();
      });
    } catch (e) { console.warn('清理项目缓存失败', e); }
  }
  // 复制项目：把源项目的模型缓存复制一份到新项目名下
  async function fbxCopyProjectCache(fromId, toId) {
    if (!fromId || !toId || fromId === toId) return;
    try {
      const db = await fbxDB();
      const recs = await new Promise(res => {
        const tx = db.transaction(FBX_STORE, 'readonly');
        const rq = tx.objectStore(FBX_STORE).getAll();
        rq.onsuccess = () => res(rq.result || []);
        rq.onerror = () => res([]);
      });
      await new Promise(res => {
        const tx = db.transaction(FBX_STORE, 'readwrite');
        const st = tx.objectStore(FBX_STORE);
        recs.forEach(rec => {
          if (!rec) return;
          const owner = rec.proj || String(rec.id || '').split('|')[0];
          if (owner !== fromId) return;
          const copy = Object.assign({}, rec);
          const bare = String(rec.id).split('|').pop();
          copy.id = toId + '|' + bare;
          copy.proj = toId;
          st.put(copy);
        });
        tx.oncomplete = () => res();
        tx.onerror = () => res();
      });
    } catch (e) { console.warn('复制项目缓存失败', e); }
  }
  function fbxClearAll() {
    ST.models.slice().forEach(md => fbxDelete(md, true));
    ST.models = []; ST.modelMeta = [];
    fbxClearProjectCache();
    refreshList(); updateSelBox();
  }
  function fbxMergeTex(md) {
    const out = [], pos = new Map();
    const add = t => {
      if (!t || !t.file) return;
      const key = t.name;
      if (pos.has(key)) out[pos.get(key)] = t;   // 同路径同名：后来的覆盖先前的
      else { pos.set(key, out.length); out.push(t); }
    };
    (md.texFiles || []).forEach(add);
    (ST.texLib || []).forEach(add);              // 用户后指定的排在末尾，同名 basename 匹配时优先命中
    md.texFiles = out;
    return out;
  }
  async function fbxReloadTex(md) {
    if (!md || !md.bytes) { hint('该模型没有原始 FBX 数据，无法重载贴图'); return; }
    hint('正在重载贴图…');
    await new Promise(r => setTimeout(r, 30));
    try {
      fbxMergeTex(md);
      const old = md.group;
      const pos = old.position.clone(), vis = old.visible, sel = ST.sel;
      modelsG.remove(old);
      fbxDisposeGroup(md);
      fbxParseGroup(md);
      md.group.position.copy(pos);
      md.group.visible = vis;
      fbxApplyMatTune(md);          // 重建材质后恢复之前的颜色/质感调整
      modelsG.add(md.group);
      ST.sel = sel;
      refreshList(); updateSelBox(); showProps(); scheduleAutosave(); fbxSaveRecord(md);
      const matched = md.texMatches && md.texMatches.size ? '；已匹配 ' + md.texMatches.size + ' 张' : '';
      hint('贴图已重载：' + md.texCount + ' 张' + matched +
        (md.misses && md.misses.size ? '，仍缺 ' + md.misses.size + ' 张（' + Array.from(md.misses).slice(0, 3).join('、') + '）' : ''));
    } catch (e) { hint('重载贴图失败：' + e.message); }
  }
  /* ---- 重新导入：外部软件改完 FBX 后再选一次文件 ----
     只替换几何 / 贴图，模型已有的位置、旋转、缩放、显示、双面、阴影、
     材质微调（颜色 / 质感 / 贴图选择）全部沿用，不会被重置。 */
  function fbxReimportPick(md) {
    if (!md || md.lib || !md.bytes) { hint('模型库构件没有 FBX 源文件，无法重新导入'); return; }
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.fbx';
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      if (f) fbxReimportFile(md, f);
    };
    inp.click();
  }
  async function fbxReimportFile(md, file) {
    if (!file) return;
    if (!/\.fbx$/i.test(file.name || '')) { hint('请选择 .fbx 文件'); return; }
    hint('正在重新导入：' + file.name + '…');
    await new Promise(r => setTimeout(r, 30));
    try {
      const buf = await file.arrayBuffer();
      fbxReimport(md, buf);
    } catch (e) {
      console.error(e);
      hint('重新导入失败：' + (e.message || e) + '；原模型保持不变');
    }
  }
  function fbxReimport(md, buf) {
    if (!md || !buf) return null;
    // 先按原参数解析到临时对象：解析失败时原模型完全不受影响
    const tmp = {
      id: md.id, name: md.name, bytes: buf,
      texFiles: fbxMergeTex(md),
      up: md.up === 'Y' ? 'Y' : 'Z',
      rotX: +md.rotX || 0, rotY: +md.rotY || 0, rotZ: +md.rotZ || 0,
      scale: +md.scale || 1,
      doubleSide: !!md.doubleSide, castShadow: !!md.castShadow, visible: true,
      sheetFix: md.sheetFix
    };
    fbxParseGroup(tmp);
    const old = md.group;
    const pos = old ? old.position.clone() : null;
    const vis = md.visible !== false;
    if (old) modelsG.remove(old);
    fbxDisposeGroup(md);
    md.bytes = buf;
    md.group = tmp.group;
    md.meshes = tmp.meshes; md.tris = tmp.tris; md.texCount = tmp.texCount;
    md.misses = tmp.misses; md.texMatches = tmp.texMatches;
    md._geos = tmp._geos; md._mats = tmp._mats; md._texs = tmp._texs;
    md.size = tmp.size;
    if (pos) md.group.position.copy(pos);
    md.visible = vis;
    fbxApplyTransform(md);
    fbxApplyMatTune(md);        // 材质名没变的话，之前的颜色 / 质感 / 贴图选择继续生效
    fbxRestoreCustomMaps(md);
    fbxApplySheetFix(md);
    modelsG.add(md.group);
    refreshList(); updateSelBox(); showProps(); scheduleAutosave();
    fbxSaveRecord(md);
    // 材质名变了导致对不上的微调项，明确提示
    const cur = new Set(fbxMatList(md).map(x => x.key));
    const lost = Object.keys(md.matTune || {}).filter(k => !cur.has(k) &&
      Object.keys(md.matTune[k] || {}).some(p => p !== '__o'));
    const miss = md.misses && md.misses.size;
    hint('已重新导入「' + md.name + '」：' + md.meshes + ' 网格 / ' + md.tris.toLocaleString() + ' 面 / ' +
      (md.texCount ? md.texCount + ' 张贴图' : '无贴图') +
      '；位置/旋转/缩放与材质微调已保留' +
      (lost.length ? '；' + lost.length + ' 项材质微调因材质名变化未匹配' : '') +
      (miss ? '；缺 ' + miss + ' 张贴图，可点「重载当前贴图」' : ''));
    if (md.meshes === 0) hint('新 FBX 中没有找到网格，请检查导出设置');
    return md;
  }
  function fbxAddTexFiles(files) {
    let n = 0;
    Array.from(files || []).forEach(f => {
      if (!f || !/image|tga|bmp|tiff|photoshop/.test((f.type || '').toLowerCase()) && !/\.(png|jpg|jpeg|tga|bmp|webp|gif|tif|tiff|psd)$/i.test(f.name || '')) return;
      const ent = fbxEnt(f.webkitRelativePath || f.name, f);
      const idx = ST.texLib.findIndex(x => x.name === ent.name);
      if (idx >= 0) { fbxReleaseTex(ST.texLib[idx]); ST.texLib[idx] = ent; }  // 同一文件重新指定：替换，旧 blob 失效
      else ST.texLib.push(ent);
      n++;
    });
    if (n) hint('已加入/更新 ' + n + ' 张贴图；同名以最后一次指定为准，选中模型后点「重载当前贴图」');
    return n;
  }
  async function fbxImportFile(file) {
    if (!file) return;
    if (!/\.fbx$/i.test(file.name || '')) { hint('请选择 .fbx 文件'); return; }
    hint('正在解析 FBX：' + file.name + '…');
    await new Promise(r => setTimeout(r, 40));
    try {
      const buf = await file.arrayBuffer();
      const md = fbxAddModel(buf, (ST.texLib || []).slice(), {
        name: (file.name || 'FBX').replace(/\.fbx$/i, ''),
        unit: el('mUnit') ? el('mUnit').value : 'auto',
        up: el('mUp') ? el('mUp').value : 'Z',
        ground: el('mGround') ? el('mGround').checked : true,
        doubleSide: el('mDouble') ? el('mDouble').checked : true,
        castShadow: true,
        x: cam.target.x, z: cam.target.z
      });
      ST.sel = { type: 'model', id: md.id };
      updateSelBox(); showProps();
      const miss = md.misses && md.misses.size;
      hint('已导入「' + md.name + '」：' + md.meshes + ' 网格 / ' + md.tris.toLocaleString() + ' 面 / ' +
        (md.texCount ? md.texCount + ' 张贴图' : '无贴图') +
        (miss ? '；缺 ' + miss + ' 张，请选贴图文件或文件夹后点「重载当前贴图」' : '') +
        '（尺寸不对可在右侧改缩放；可在「清单」点模型或用「对准选中」查看）' +
        '。右侧「材质微调」全部材质已自动转为 PBR，可改颜色 / 明暗 / 饱和度 / 粗糙度 / 金属度');
      if (md.meshes === 0) hint('FBX 中没有找到网格，可能只有相机/灯光或版本过旧');
    } catch (e) {
      console.error(e);
      hint('FBX 解析失败：' + (e.message || e));
    }
  }
  /* 材质微调内省钩子：供自动化验收与控制台调试 */
  window.__pfFbx = {
    models: function () { return ST.models; },
    ensurePBR: fbxEnsurePBRMats,
    setGrade: pfSetGrade,
    attachGrade: pfAttachGrade,
    list: fbxMatList,
    panel: fbxMatPanelHTML,
    apply: fbxApplyMatTune,
    upgrade: fbxUpgradeMat,
    applyFlags: fbxApplyFlags,
    isSheet: fbxIsSheet,
    applySheetFix: fbxApplySheetFix,
    autoAlpha: fbxAutoAlphaMats,
    setAlphaMap: fbxSetAlphaMap,
    snapshotMat: fbxMatSnapshot,
    restoreMat: fbxMatRestore,
    libList: function () { return MODEL_LIB.map(d => ({ key: d.key, name: d.name, cat: d.cat, tip: d.tip })); },
    libAdd: libAddModel,
    libRebuildParams: libRebuildParams,
    libThumb: libThumb,
    libOpen: libOpenMgr,
    libClose: libCloseMgr,
    libArm: libArm,
    libDisarm: libDisarm,
    libPlaceAt: libPlaceAt,
    libState: function () {
      return {
        mode: ST.mode, armed: libArmed,
        ghost: libGhost ? { pos: libGhost.position.toArray().map(v => +v.toFixed(2)), inScene: !!libGhost.parent } : null,
        handles: handlesG.children.length,
        cursor: renderer.domElement.style.cursor
      };
    },
    // 调试/测试用：把当前所有手柄投影成屏幕坐标，方便按坐标点/拖
    gizmoScreen: function () {
      const r = renderer.domElement.getBoundingClientRect();
      const out = [];
      handlesG.children.forEach(c => {
        const gz = c.userData.gizmo;
        if (!gz) return;
        const b = new T.Box3().setFromObject(c);
        if (b.isEmpty()) return;
        const p = b.getCenter(new T.Vector3()).project(camera);
        out.push({
          axis: gz.axis || null, model: !!gz.model, dev: !!gz.dev, idx: gz.idx,
          center: !!gz.center,
          x: Math.round((p.x * 0.5 + 0.5) * r.width + r.left),
          y: Math.round((-p.y * 0.5 + 0.5) * r.height + r.top)
        });
      });
      return out;
    },
    snapshot: fbxSnapshot,
    restore: fbxRestoreModels,
    reimport: fbxReimport,
    pickAt: function (cx, cy) { return fbxPickMaterial({ clientX: cx, clientY: cy }); },
    debugPick: function (cx, cy) {
      setNDC({ clientX: cx, clientY: cy });
      const hits = ray.intersectObjects(modelsG.children, true);
      const md = ST.models[ST.models.length - 1];
      const meshes = [];
      if (md && md.group) md.group.traverse(o => { if (o.isMesh) meshes.push(o); });
      return {
        ndc: [+ndc.x.toFixed(3), +ndc.y.toFixed(3)],
        origin: ray.ray.origin.toArray().map(v => +v.toFixed(2)),
        dir: ray.ray.direction.toArray().map(v => +v.toFixed(3)),
        hits: hits.length, groups: modelsG.children.length, meshes: meshes.length,
        meshWorld: meshes[0] ? meshes[0].getWorldPosition(new T.Vector3()).toArray().map(v => +v.toFixed(2)) : null,
        camPos: camera.position.toArray().map(v => +v.toFixed(2))
      };
    },
    flash: fbxFlashMaterial,
    forceRender: function () { postRender(); },
    selectMat: fbxSelectMaterial,
    state: function () {
      const md = ST.sel && ST.sel.type === 'model' ? ST.models.find(m => m.id === ST.sel.id) : null;
      return { matPick: !!ST.matPick, sel: ST.sel, matSel: md ? md.matSel : null,
               flashing: !!_matFlash, cursor: renderer.domElement.style.cursor };
    },
    screenOf: function (mdId, i) {
      const md = ST.models.find(m => m.id === mdId);
      if (!md) return null;
      const meshes = [];
      md.group.traverse(o => { if (o.isMesh) meshes.push(o); });
      const o = meshes[i || 0];
      if (!o) return null;
      const c = new T.Box3().setFromObject(o).getCenter(new T.Vector3());
      c.project(camera);
      const r = renderer.domElement.getBoundingClientRect();
      return { x: Math.round(r.left + (c.x + 1) * 0.5 * r.width), y: Math.round(r.top + (1 - c.y) * 0.5 * r.height), z: c.z };
    },
    select: function (id) { ST.sel = id ? { type: 'model', id: id } : null; showProps(); },
    addTestMulti: function () {
      var md = { id: 'o_testm_' + Date.now(), name: '多材质测试', group: new T.Group(), up: 'Z', scale: 1,
        doubleSide: true, castShadow: true, visible: true, size: [6, 6, 6], meshes: 1, tris: 12 };
      var geo = new T.BoxGeometry(6, 6, 6);
      geo.clearGroups();
      geo.addGroup(0, 18, 0);    // +X / -X / +Y 面
      geo.addGroup(18, 18, 1);   // -Y / +Z / -Z 面
      var m1 = new T.MeshStandardMaterial({ color: 0xcc4444, roughness: 0.5, metalness: 0.1, name: '前半' });
      var m2 = new T.MeshStandardMaterial({ color: 0x44cc66, roughness: 0.5, metalness: 0.1, name: '后半' });
      var mesh = new T.Mesh(geo, [m1, m2]);
      mesh.position.set(0, 3, 0);
      md.group.add(mesh);
      md._mats = new Set([m1, m2]); md._geos = new Set([geo]); md._texs = new Set();
      modelsG.add(md.group);
      ST.models.push(md);
      ST.sel = { type: 'model', id: md.id };
      refreshList(); updateSelBox(); showProps();
      return md.id;
    },
    addTest: function () {
      var md = { id: 'o_test_' + Date.now(), name: '测试场地', group: new T.Group(), up: 'Z', scale: 1,
        doubleSide: true, castShadow: true, visible: true, size: [15, 6, 6], meshes: 2, tris: 24 };
      var geo = new T.BoxGeometry(6, 6, 6);
      var m1 = new T.MeshPhongMaterial({ color: 0x9aa6b0, name: '场地混凝土' });
      var m2 = new T.MeshStandardMaterial({ color: 0xb0b0b0, roughness: 0.5, metalness: 0.1, name: '钢结构' });
      var a = new T.Mesh(geo, m1); a.position.set(-4.5, 3, 0);
      var b = new T.Mesh(geo, m2); b.position.set(4.5, 3, 0);
      md.group.add(a, b);
      md._mats = new Set([m1, m2]); md._geos = new Set([geo]); md._texs = new Set();
      modelsG.add(md.group);
      ST.models.push(md);
      ST.sel = { type: 'model', id: md.id };
      refreshList(); updateSelBox(); showProps();
      return md.id;
    }
  };
  if (el('fileFBX')) el('fileFBX').addEventListener('change', e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) fbxImportFile(f);
  });
  ['fileTex', 'fileTexDir'].forEach(id2 => {
    const inp = el(id2);
    if (inp) inp.addEventListener('change', e => { fbxAddTexFiles(e.target.files); e.target.value = ''; });
  });
  if (el('mReloadTex')) el('mReloadTex').onclick = () => {
    let md = ST.sel && ST.sel.type === 'model' ? ST.models.find(m => m.id === ST.sel.id) : null;
    if (!md && ST.models.length === 1) md = ST.models[0];
    if (!md) { hint('请先在场景或清单里选中一个模型，再重载贴图'); return; }
    fbxReloadTex(md);
  };

  /* ---------------- 页签 / 属性卡 ---------------- */
  const TABS = ['tabBuild', 'tabParam', 'tabList', 'tabOut'];
  function switchTab(id) {
    if (TABS.indexOf(id) < 0) return;
    const bar = el('tabs');
    if (bar) bar.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.tab === id));
    TABS.forEach(t => { const tb = el(t); if (tb) tb.classList.toggle('on', t === id); });
    // UI v4：旧业务调用仍切到对应工作区，避免“新建后回到隐藏页”
    if (window.__pfV4Tab) window.__pfV4Tab(id);
  }
  if (el('tabs')) el('tabs').querySelectorAll('button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  if (el('propsClose')) el('propsClose').addEventListener('click', () => { ST.sel = null; rebuild(); showProps(); });

  /* ---------------- 工程统计 / 清单 ---------------- */
  const COLOR_NAME = { yellow: '黄', red: '红', silver: '银' };
  const VALVE_NAME = { plug: '蜗轮球阀', auto: '电动闸阀', wheel: '手动闸阀', globe: '截止阀', ball: '球阀', butterfly: '蝶阀', check: '止回阀', slurry: '泥浆阀' };
  const DEVICE_NAME = { vesselV: '立式筒体', vesselH: '卧式筒体', vent: '放空立管', ladder: '程序化梯子' };
  const dnText = v => 'DN' + Math.round(v * 1000);
  const devSizeText = d => {
    const dn = Math.round((d.dn || 0.7) * 1000), h = (d.h || 2.4).toFixed(1), L = (d.len || 2.8).toFixed(1);
    const yBs = +d.y > 0.001 ? ' @Y+' + (+d.y).toFixed(2) : '';
    if (d.kind === 'ladder') {
      const f = LADDER_FORMS.find(o => o.v === (d.form || 'platform')) || LADDER_FORMS[0];
      const D = ladderDims(d);
      return f.t.split('（')[0] + ' H' + D.H.toFixed(1) + ' × L' + D.len.toFixed(1) + ' × W' + D.W.toFixed(2) + ' · ' + D.n + '步' + yBs;
    }
    if (d.kind === 'vesselH') return '卧式 φ' + dn + ' × L' + L + ' m' + yBs;
    if (d.kind === 'vent') return '放空立管 φ' + dn + ' × H' + h + ' m' + yBs;
    return '立式 φ' + dn + ' × H' + h + ' m' + yBs;
  };

  function collectStats() {
    const rows = [];
    const rowMap = new Map();
    let total = 0, flanges = 0, supports = 0;
    ST.pipes.forEach(p => {
      const dn = Math.round(p.dn * 1000), k = dn + '|' + p.color;
      let o = rowMap.get(k);
      if (!o) { o = { dn, color: p.color, n: 0, len: 0, fl: 0, sup: 0 }; rowMap.set(k, o); rows.push(o); }
      o.n++;
      const L = p._pl ? p._pl.total : 0;
      o.len += L; total += L;
      const fl = p._stat ? p._stat.fl : 0, sp = p._stat ? p._stat.sup : 0;
      o.fl += fl; o.sup += sp; flanges += fl; supports += sp;
    });
    const tees = [], reds = [];
    const teeMap = new Map(), redMap = new Map();
    ST.pipes.forEach(p => {
      (p._tee || []).forEach(t => {
        const k = dnText(t.m) + ' × ' + dnText(t.b);
        let o = teeMap.get(k); if (!o) { o = { k, n: 0 }; teeMap.set(k, o); tees.push(o); } o.n++;
      });
      (p._red || []).forEach(t => {
        const k = dnText(t.from) + ' → ' + dnText(t.to);
        let o = redMap.get(k); if (!o) { o = { k, n: 0 }; redMap.set(k, o); reds.push(o); } o.n++;
      });
    });
    const valves = [], valveMap = new Map();
    ST.valves.forEach(v => {
      const p = ST.pipes.find(o => o.id === v.pipe);
      const k = (VALVE_NAME[v.kind] || '阀门') + (p ? ' ' + dnText(p.dn) : '');
      let o = valveMap.get(k); if (!o) { o = { k, n: 0 }; valveMap.set(k, o); valves.push(o); } o.n++;
    });
    const devices = [], devMap = new Map();
    ST.devices.forEach(d => {
      const k = devSizeText(d);
      let o = devMap.get(k); if (!o) { o = { k, n: 0 }; devMap.set(k, o); devices.push(o); } o.n++;
    });
    const marks = [], markMap = new Map();
    ST.marks.forEach(mk => {
      const k = (MARK_TONES[mk.tone] || MARK_TONES.red).name + ' · 宽 ' + (+mk.w || MARK_DEF.w).toFixed(2) + 'm';
      let o = markMap.get(k); if (!o) { o = { k, n: 0, len: 0 }; markMap.set(k, o); marks.push(o); } o.n++; o.len += markLength(mk);
    });
    return { rows, total, flanges, supports, tees, reds, valves, devices, marks,
      count: ST.pipes.length + ST.valves.length + ST.flanges.length + ST.marks.length + ST.devices.length };
  }

  function updateStats() {
    const box = el('stats');
    if (!box) return;
    if (!ST.pipes.length && !ST.valves.length && !ST.devices.length && !ST.marks.length) {
      box.innerHTML = '<div class="strow"><span>暂无构件，去「建模」画一段管</span></div>';
      return;
    }
    const s = collectStats();
    const rows = [];
    s.rows.forEach(o => {
      const dn = 'DN' + o.dn;
      rows.push(`<div class="strow"><span>${dn} ${COLOR_NAME[o.color] || ''}管 · ${o.n} 段</span><b>${o.len.toFixed(1)} m</b></div>`);
      if (o.fl) rows.push(`<div class="strow"><span>　法兰 ${dn}</span><b>${o.fl} 片</b></div>`);
      if (o.sup) rows.push(`<div class="strow"><span>　支墩 ${dn}</span><b>${o.sup} 座</b></div>`);
    });
    s.tees.forEach(o => rows.push(`<div class="strow"><span>三通 ${o.k}</span><b>${o.n} 个</b></div>`));
    s.reds.forEach(o => rows.push(`<div class="strow"><span>变径 ${o.k}</span><b>${o.n} 个</b></div>`));
    s.valves.forEach(o => rows.push(`<div class="strow"><span>${o.k}</span><b>${o.n} 台</b></div>`));
    s.devices.forEach(o => rows.push(`<div class="strow"><span>${o.k}</span><b>${o.n} 台</b></div>`));
    s.marks.forEach(o => rows.push(`<div class="strow"><span>标线 ${o.k}</span><b>${o.n} 条 · ${o.len.toFixed(1)} m</b></div>`));
    rows.push(`<div class="strow total"><span>管道总长 · 构件总数</span><b>${s.total.toFixed(1)} m · ${s.count} 件</b></div>`);
    box.innerHTML = rows.join('');
  }

  function csvCell(v) {
    v = String(v == null ? '' : v);
    return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function buildBOM() {
    const s = collectStats();
    const rows = [['序号', '类别', '规格 / 型号', '数量', '单位', '备注']];
    let n = 0;
    const add = (cat, spec, qty, unit, note) => { rows.push([++n, cat, spec, qty, unit, note || '']); };
    s.rows.forEach(o => {
      const dn = 'DN' + o.dn;
      add('管道', dn + ' ' + (COLOR_NAME[o.color] || '') + '管', o.len.toFixed(2), 'm', o.n + ' 段');
      if (o.fl) add('法兰', dn, o.fl, '片', '含管端/弯头/定距/手动法兰');
      if (o.sup) add('支墩', dn, o.sup, '座', '按间距自动布置');
    });
    s.tees.forEach(o => add('三通', o.k, o.n, '个', '自动在支管接口生成'));
    s.reds.forEach(o => add('变径', o.k, o.n, '个', '管端对接大一级管径'));
    s.valves.forEach(o => add('阀门', o.k, o.n, '台', '含执行机构/手轮'));
    s.devices.forEach(o => add('设备', o.k, o.n, '台', o.k.indexOf('梯') >= 0 ? '含踏步/平台/护栏' : '含基础/裙座/接管'));
    s.marks.forEach(o => add('地面标线', o.k, o.n, '条', '总长 ' + o.len.toFixed(2) + ' m · 程序化色块贴图'));
    rows.push(['', '合计', '管道总长', s.total.toFixed(2), 'm', '构件 ' + s.count + ' 件']);
    return rows.map(r => r.map(csvCell).join(',')).join('\r\n');
  }

  function exportBOM() {
    const csv = '\uFEFF' + buildBOM();
    downloadData('管道工程清单.csv', csv, 'text/csv;charset=utf-8');
    hint('工程清单已导出（Excel 可直接打开）');
  }

  /* ---------------- 导出辅助 ---------------- */
  function downloadData(name, data, mime) {
    const blob = new Blob([data], { type: mime || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }
  function downloadDataURL(name, url) {
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
  }

  /* ---------------- DXF 平面中心线 ---------------- */
  function exportDXF() {
    if (!ST.pipes.length && !ST.devices.length) { hint('还没有构件可导出'); return; }
    const ents = [];
    const layers = {};
    const ln = (layer, x1, y1, x2, y2) =>
      ents.push(`0\nLINE\n8\n${layer}\n10\n${x1.toFixed(3)}\n20\n${y1.toFixed(3)}\n30\n0.0\n11\n${x2.toFixed(3)}\n21\n${y2.toFixed(3)}\n31\n0.0`);
    const txt = (layer, x, y, h, s) =>
      ents.push(`0\nTEXT\n8\n${layer}\n10\n${x.toFixed(3)}\n20\n${y.toFixed(3)}\n30\n0.0\n40\n${h.toFixed(2)}\n1\n${s}\n7\nSTANDARD`);
    const circ = (layer, x, y, r) =>
      ents.push(`0\nCIRCLE\n8\n${layer}\n10\n${x.toFixed(3)}\n20\n${y.toFixed(3)}\n30\n0.0\n40\n${r.toFixed(3)}`);
    const addLayer = (name, color) => { if (!layers[name]) layers[name] = color; };

    ST.pipes.forEach((p, i) => {
      if (!p._pl) return;
      const dn = Math.round(p.dn * 1000);
      const lay = 'PIPE-DN' + dn;
      addLayer(lay, p.color === 'red' ? 1 : p.color === 'silver' ? 8 : 2);
      const pts = p._pl.pts;
      for (let k = 0; k < pts.length - 1; k++) ln(lay, pts[k].x, pts[k].z, pts[k + 1].x, pts[k + 1].z);
      const q = samplePath(p._pl, p._pl.total * 0.5);
      txt('TEXT', q.p.x + 0.3, q.p.z + 0.3, Math.max(0.28, p.dn * 0.9),
        `P${i + 1} DN${dn} L=${p._pl.total.toFixed(1)}m`);
    });
    ST.valves.forEach((v, vi) => {
      const p = ST.pipes.find(o => o.id === v.pipe);
      if (!p || !p._pl) return;
      addLayer('VALVE', 3);
      const q = samplePath(p._pl, v.t * p._pl.total);
      circ('VALVE', q.p.x, q.p.z, Math.max(0.18, p.dn * 0.75));
      txt('TEXT', q.p.x + 0.25, q.p.z + 0.35, 0.24, 'V' + (vi + 1) + ' DN' + Math.round(p.dn * 1000));
    });
    ST.devices.forEach((d, i) => {
      const kind = d.kind || 'vesselV';
      addLayer('DEVICE', 4);
      const dn = d.dn || 0.7, len = d.len || 2.8;
      let label;
      if (kind === 'ladder') {
        const D = ladderDims(d);
        const w = D.W, H = D.H, steps = D.n;
        const run = D.len;                       // 占地进深
        const spanX = D.spanX || w;
        const rad = (+d.rot || 0) * D2R, ca = Math.cos(rad), sa = Math.sin(rad);
        const at = (lx, lz) => [d.x + lx * ca + lz * sa, d.z - lx * sa + lz * ca];
        const c = [at(-spanX / 2, -0.15), at(spanX / 2, -0.15), at(spanX / 2, run), at(-spanX / 2, run)];
        for (let k = 0; k < 4; k++) ln('DEVICE', c[k][0], c[k][1], c[(k + 1) % 4][0], c[(k + 1) % 4][1]);
        label = 'LADDER E' + (i + 1) + ' H' + H.toFixed(1) + ' N' + steps + ' L' + run.toFixed(1);
      } else if (kind === 'vesselH') {
        // 卧罐俯视轮廓：按 d.rot 绕自身中心转，和 3D 里的朝向保持一致
        const radH = (+d.rot || 0) * D2R, caH = Math.cos(radH), saH = Math.sin(radH);
        const atH = (lx, lz) => [d.x + lx * caH + lz * saH, d.z - lx * saH + lz * caH];
        const cH = [atH(-len / 2, -dn / 2), atH(len / 2, -dn / 2), atH(len / 2, dn / 2), atH(-len / 2, dn / 2)];
        for (let k = 0; k < 4; k++) ln('DEVICE', cH[k][0], cH[k][1], cH[(k + 1) % 4][0], cH[(k + 1) % 4][1]);
        label = 'H-TANK E' + (i + 1) + ' D' + Math.round(dn * 1000);
      } else {
        circ('DEVICE', d.x, d.z, Math.max(dn / 2, kind === 'vent' ? 0.3 : 0.4) + 0.15);
        label = (kind === 'vent' ? 'VENT' : 'V-TANK') + ' E' + (i + 1) + ' D' + Math.round(dn * 1000);
      }
      txt('TEXT', d.x + 0.4, d.z + 0.4, 0.28, label);
    });

    const minX = Math.min(...ST.pipes.flatMap(p => p.pts.map(q => q[0])).concat(ST.devices.map(d => d.x - 3)), -10);
    const maxX = Math.max(...ST.pipes.flatMap(p => p.pts.map(q => q[0])).concat(ST.devices.map(d => d.x + 3)), 10);
    const minZ = Math.min(...ST.pipes.flatMap(p => p.pts.map(q => q[2])).concat(ST.devices.map(d => d.z - 3)), -10);
    const maxZ = Math.max(...ST.pipes.flatMap(p => p.pts.map(q => q[2])).concat(ST.devices.map(d => d.z + 3)), 10);

    const layerEnts = Object.keys(layers).map(k =>
      `0\nLAYER\n2\n${k}\n70\n0\n62\n${layers[k]}\n6\nCONTINUOUS`).join('\n');
    const out = [
      '0', 'SECTION', '2', 'HEADER',
      '9', '$ACADVER', '1', 'AC1009',
      '9', '$EXTMIN', '10', minX.toFixed(3), '20', minZ.toFixed(3), '30', '0.0',
      '9', '$EXTMAX', '10', maxX.toFixed(3), '20', maxZ.toFixed(3), '30', '0.0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'LAYER', '70', String(Object.keys(layers).length + 1),
      '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS',
      layerEnts,
      '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES'
    ].join('\n');
    const dxf = out + '\n' + ents.join('\n') + '\n0\nENDSEC\n0\nEOF\n';
    downloadData('管道平面中心线.dxf', dxf, 'application/dxf');
    hint('DXF 已导出（单位 m）：管中心线在 PIPE-DN* 图层，阀门/设备在 VALVE / DEVICE 图层');
  }

  /* ---------------- GLB（UE5 / Blender） ---------------- */
  function exportGLB() {
    if (!world.children.length && !modelsG.children.length) { hint('还没有构件可导出'); return; }
    try {
      world.updateMatrixWorld(true);
      modelsG.updateMatrixWorld(true);
      const bufferViews = [], accessors = [], materials = [], meshes = [], nodes = [];
      const images = [], textures = [], samplers = [];
      const matMap = new Map(), texMap = new Map(), imgCache = new Map(), smpMap = new Map();
      const chunks = [];
      let byteLen = 0;

      function addView(arr, target) {
        const pad = (4 - (byteLen % 4)) % 4;
        if (pad) { chunks.push(new Uint8Array(pad)); byteLen += pad; }
        const off = byteLen;
        const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength).slice();
        chunks.push(bytes); byteLen += bytes.byteLength;
        const bv = { buffer: 0, byteOffset: off, byteLength: bytes.byteLength };
        if (target) bv.target = target;
        bufferViews.push(bv);
        return bufferViews.length - 1;
      }
      function addAccessor(arr, compType, type, count, target, minMax) {
        const bv = addView(arr, target);
        const a = { bufferView: bv, componentType: compType, count: count, type: type };
        if (minMax) { a.min = minMax.min; a.max = minMax.max; }
        accessors.push(a);
        return accessors.length - 1;
      }
      // 把 three 的贴图（图片/Canvas/DataTexture）统一转成 PNG，写进 GLB
      function texPng(tex) {
        const img = tex && tex.image;
        if (!img) return null;
        const key = tex.uuid;
        if (imgCache.has(key)) return imgCache.get(key);
        const w = img.width || img.naturalWidth || 0, h = img.height || img.naturalHeight || 0;
        if (!w || !h) return null;
        try {
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          const g = c.getContext('2d');
          if (img.data && img.data.length) {
            const id = g.createImageData(w, h);
            const src = img.data, n = w * h;
            const ch = Math.round(src.length / n) || 4;
            for (let i = 0; i < n; i++) {
              id.data[i * 4] = src[i * ch];
              id.data[i * 4 + 1] = src[i * ch + 1];
              id.data[i * 4 + 2] = src[i * ch + 2];
              id.data[i * 4 + 3] = ch >= 4 ? src[i * ch + 3] : 255;
            }
            g.putImageData(id, 0, 0);
          } else {
            if (tex.flipY) { g.translate(0, h); g.scale(1, -1); }
            g.drawImage(img, 0, 0, w, h);
          }
          const url = c.toDataURL('image/png');
          const b64 = url.split(',')[1] || '';
          const raw = atob(b64);
          const bytes = new Uint8Array(raw.length);
          for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
          const rec = { bytes: bytes, w: w, h: h };
          imgCache.set(key, rec);
          return rec;
        } catch (e) { imgCache.set(key, null); return null; }
      }
      function getTex(tex) {
        if (!tex || !tex.isTexture) return -1;
        if (texMap.has(tex.uuid)) return texMap.get(tex.uuid);
        const png = texPng(tex);
        if (!png) { texMap.set(tex.uuid, -1); return -1; }
        const bv = addView(png.bytes);
        images.push({ bufferView: bv, mimeType: 'image/png' });
        const ws = tex.wrapS === T.ClampToEdgeWrapping ? 33071 : tex.wrapS === T.MirroredRepeatWrapping ? 33648 : 10497;
        const wt = tex.wrapT === T.ClampToEdgeWrapping ? 33071 : tex.wrapT === T.MirroredRepeatWrapping ? 33648 : 10497;
        const sk = ws + '|' + wt;
        let si = smpMap.get(sk);
        if (si == null) {
          samplers.push({ wrapS: ws, wrapT: wt, magFilter: 9729, minFilter: 9987 });
          si = samplers.length - 1; smpMap.set(sk, si);
        }
        textures.push({ sampler: si, source: images.length - 1 });
        texMap.set(tex.uuid, textures.length - 1);
        return textures.length - 1;
      }
      function getMat(m, texIndex) {
        const col = (m && m.color) ? m.color : new T.Color(0xcccccc);
        const key = [(m && m.name) || 'mat', col.getHexString(), (m && m.roughness) || 0, (m && m.metalness) || 0,
          (m && m.transparent) ? (m.opacity == null ? 1 : m.opacity) : 1, texIndex, m && m.side].join('|');
        if (matMap.has(key)) return matMap.get(key);
        const lin = col.clone();
        if (lin.convertSRGBToLinear) lin.convertSRGBToLinear();
        const alpha = (m && m.transparent) ? (m.opacity == null ? 1 : m.opacity) : 1;
        const def = {
          name: (m && m.name) || ('Mat' + materials.length),
          pbrMetallicRoughness: {
            baseColorFactor: [lin.r, lin.g, lin.b, alpha],
            metallicFactor: (m && m.metalness != null) ? Math.max(0, Math.min(1, m.metalness)) : 0,
            roughnessFactor: (m && m.roughness != null) ? Math.max(0, Math.min(1, m.roughness)) : (m && m.shininess != null ? 0.35 : 0.6)
          },
          doubleSided: true
        };
        if (texIndex >= 0) {
          def.pbrMetallicRoughness.baseColorTexture = { index: texIndex };
          const nt = m && m.normalMap ? getTex(m.normalMap) : -1;
          if (nt >= 0) def.normalTexture = { index: nt };
        }
        if (alpha < 1 || (m && m.transparent)) def.alphaMode = 'BLEND';
        if (m && m.emissive) {
          const e = m.emissive;
          if (e.r || e.g || e.b) def.emissiveFactor = [e.r, e.g, e.b];
          const et = m.emissiveMap ? getTex(m.emissiveMap) : -1;
          if (et >= 0) def.emissiveTexture = { index: et };
        }
        materials.push(def);
        matMap.set(key, materials.length - 1);
        return materials.length - 1;
      }

      const groups = world.children.concat(modelsG.children);
      groups.forEach(grp => {
        if (grp.visible === false) return;
        const allowTex = modelsG.children.indexOf(grp) >= 0;   // 只导出外部模型的贴图，程序化管件保留纯色材质
        const acc = new Map();
        grp.updateMatrixWorld(true);
        const v = new T.Vector3(), nv = new T.Vector3(), nm = new T.Matrix3();
        grp.traverse(o => {
          if (!o.isMesh || !o.visible || (o.userData && o.userData.noExport) || !o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return;
          const g = o.geometry, pos = g.attributes.position, nor = g.attributes.normal, uvA = g.attributes.uv, idx = g.index;
          const isMulti = Array.isArray(o.material);
          const mats = isMulti ? o.material : [o.material];
          const total = idx ? idx.count : pos.count;
          let parts;
          if (isMulti && g.groups && g.groups.length) {
            parts = g.groups.map(gr => ({ m: mats[gr.materialIndex] || mats[0], start: gr.start, count: gr.count }));
          } else {
            parts = [{ m: mats[0], start: 0, count: total }];
          }
          nm.getNormalMatrix(o.matrixWorld);
          parts.forEach(pt => {
            if (!pt.count) return;
            const needUV = !!(allowTex && pt.m && pt.m.map && uvA);
            const ti = needUV ? getTex(pt.m.map) : -1;
            const mi = getMat(pt.m, ti);
            let a = acc.get(mi);
            if (!a) { a = { p: [], n: [], uv: [], i: [], count: 0, hasN: true, hasUV: !!needUV }; acc.set(mi, a); }
            if (!needUV) a.hasUV = false;
            const base = a.count;
            const end = pt.start + pt.count;
            for (let k = pt.start; k < end; k++) {
              const vi = idx ? idx.getX(k) : k;
              v.fromBufferAttribute(pos, vi).applyMatrix4(o.matrixWorld);
              a.p.push(v.x, v.y, v.z);
              if (nor) { nv.fromBufferAttribute(nor, vi).applyMatrix3(nm).normalize(); a.n.push(nv.x, nv.y, nv.z); }
              else { a.hasN = false; a.n.push(0, 1, 0); }
              if (needUV) a.uv.push(uvA.getX(vi), uvA.getY(vi));
              a.i.push(base + (k - pt.start));
            }
            a.count += pt.count;
          });
        });
        if (!acc.size) return;
        const prims = [];
        acc.forEach((a, mi) => {
          if (!a.count || !a.p.length) return;
          const pArr = new Float32Array(a.p);
          const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
          for (let k = 0; k < pArr.length; k += 3) {
            for (let j = 0; j < 3; j++) { const val = pArr[k + j]; if (val < mn[j]) mn[j] = val; if (val > mx[j]) mx[j] = val; }
          }
          const posAcc = addAccessor(pArr, 5126, 'VEC3', a.count, 34962, { min: mn, max: mx });
          const attributes = { POSITION: posAcc };
          if (a.hasN) attributes.NORMAL = addAccessor(new Float32Array(a.n), 5126, 'VEC3', a.count, 34962);
          if (a.hasUV && a.uv.length) attributes.TEXCOORD_0 = addAccessor(new Float32Array(a.uv), 5126, 'VEC2', a.count, 34962);
          const big = a.count > 65535;
          const iArr = big ? new Uint32Array(a.i) : new Uint16Array(a.i);
          const iAcc = addAccessor(iArr, big ? 5125 : 5123, 'SCALAR', a.i.length, 34963);
          prims.push({ attributes: attributes, indices: iAcc, material: mi, mode: 4 });
        });
        meshes.push({ name: grp.name || ('Mesh' + meshes.length), primitives: prims });
        nodes.push({ name: grp.name || ('Node' + nodes.length), mesh: meshes.length - 1 });
      });

      const bin = new Uint8Array(byteLen);
      let at = 0;
      chunks.forEach(c => { bin.set(c, at); at += c.byteLength; });

      const gltf = {
        asset: { version: '2.0', generator: 'PipeForge' },
        scene: 0,
        scenes: [{ name: 'PipeForge', nodes: nodes.map((_, i) => i) }],
        nodes: nodes, meshes: meshes, materials: materials,
        accessors: accessors, bufferViews: bufferViews,
        buffers: [{ byteLength: bin.length }]
      };
      if (images.length) { gltf.images = images; gltf.textures = textures; gltf.samplers = samplers; }
      const enc = new TextEncoder();
      let jsonBytes = enc.encode(JSON.stringify(gltf));
      const jpad = (4 - jsonBytes.length % 4) % 4;
      if (jpad) {
        const nj = new Uint8Array(jsonBytes.length + jpad);
        nj.set(jsonBytes); for (let i = 0; i < jpad; i++) nj[jsonBytes.length + i] = 0x20;
        jsonBytes = nj;
      }
      const bpad = (4 - bin.length % 4) % 4;
      const binPadded = bpad ? new Uint8Array(bin.length + bpad) : bin;
      if (bpad) binPadded.set(bin);

      const total = 12 + 8 + jsonBytes.length + 8 + binPadded.length;
      const out = new Uint8Array(total);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, 0x46546C67, true);           // 'glTF'
      dv.setUint32(4, 2, true);
      dv.setUint32(8, total, true);
      dv.setUint32(12, jsonBytes.length, true);
      dv.setUint32(16, 0x4E4F534A, true);          // 'JSON'
      out.set(jsonBytes, 20);
      dv.setUint32(20 + jsonBytes.length, binPadded.length, true);
      dv.setUint32(24 + jsonBytes.length, 0x004E4942, true); // 'BIN'
      out.set(binPadded, 28 + jsonBytes.length);

      downloadData('管道模型.glb', out, 'model/gltf-binary');
      hint('GLB 已导出：' + meshes.length + ' 个构件节点、' + materials.length + ' 种材质' + (images.length ? '、' + images.length + ' 张贴图' : ''));
    } catch (err) {
      hint('GLB 导出失败：' + err.message);
      console.error(err);
    }
  }

  /* ---------------- PNG 截图 ---------------- */
  function exportPNG() {
    const scale = Math.max(1, Math.min(4, +(el('pngScale') ? el('pngScale').value : 2) || 2));
    const clean = el('pngClean') ? el('pngClean').checked : true;
    const fit = el('pngFit') ? el('pngFit').checked : true;
    const w = app.clientWidth, h = app.clientHeight;
    const oldPR = renderer.getPixelRatio();
    const gridWas = grid.visible, ovWas = overlay.visible;
    const cam0 = { t: cam.target.clone(), theta: cam.theta, phi: cam.phi, radius: cam.radius };
    const bgWas = scene.background, fogWas = scene.fog;
    if (fit) {
      const box = new T.Box3();
      box.expandByObject(world);
      if (modelsG.children.length) box.expandByObject(modelsG);
      if (!box.isEmpty()) {
        const c = box.getCenter(new T.Vector3()), sz = box.getSize(new T.Vector3());
        cam.target.set(c.x, Math.max(0.8, c.y), c.z);
        cam.theta = 0.55; cam.phi = 0.65;
        cam.radius = Math.max(sz.x, sz.z, 6) * 0.9 + sz.y * 0.4 + 2;
        applyCam(); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
        const fitPts = [], tb = new T.Box3(), tv = new T.Vector3();
        const collect = root => root.traverse(o => {
          if (!o.isMesh || !o.geometry) return;
          if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
          if (!o.geometry.boundingBox) return;
          tb.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
          [tb.min.x, tb.max.x].forEach(px => [tb.min.y, tb.max.y].forEach(py => [tb.min.z, tb.max.z].forEach(pz => {
            fitPts.push(new T.Vector3(px, py, pz));
          })));
        });
        collect(world);
        collect(modelsG);
        for (let it = 0; it < 12; it++) {
          let mm = 0;
          for (let i = 0; i < fitPts.length; i++) {
            tv.copy(fitPts[i]).project(camera);
            mm = Math.max(mm, Math.abs(tv.x), Math.abs(tv.y));
          }
          const k = mm / 0.94;
          if (k <= 1.001) break;
          cam.radius *= Math.min(1.25, Math.max(1.01, k));
          applyCam(); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
        }
      }
    }
    if (clean) {
      grid.visible = false; overlay.visible = false;
      scene.background = new T.Color(0xfafbfc);
      scene.fog = null;
    }
    renderer.setPixelRatio(1);
    renderer.setSize(w * scale, h * scale, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    renderer.setPixelRatio(oldPR);
    renderer.setSize(w, h, false);
    grid.visible = gridWas;
    overlay.visible = ovWas;
    scene.background = bgWas;
    scene.fog = fogWas;
    cam.target.copy(cam0.t); cam.theta = cam0.theta; cam.phi = cam0.phi; cam.radius = cam0.radius;
    applyCam();
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    downloadDataURL('管网站_截图_' + scale + 'x.png', url);
    hint('PNG 已导出（' + (w * scale) + ' × ' + (h * scale) + (fit ? '，已自动取景' : '') + '）');
  }

  /* ---------------- 自动保存 / 恢复 ---------------- */
  const AUTO_KEY = 'pipeforge:auto';
  const SAVE_KEY = 'pipeforge';
  let autoTimer = 0;

  function uiState() {
    return {
      defaults: Object.assign({}, ST.defaults),
      valveKind: ST.valveKind, valveColor: ST.valveColor, deviceKind: ST.deviceKind, detail: ST.detail,
      bg: {
        w: ST.bgW, rot: ST.bgRot, x: ST.bgX, z: ST.bgZ, show: ST.bgShow,
        opacity: el('bgO') ? +el('bgO').value : 0.6
      },
      gridShow: ST.gridShow,
      groundY: +ST.groundY || 0,
      groundAuto: ST.groundAuto !== false,
      groundSleeve: +ST.groundSleeve || 0.16,
      cam: { t: [cam.target.x, cam.target.y, cam.target.z], theta: cam.theta, phi: cam.phi, radius: cam.radius },
      siteCam: stationCamCfg ? JSON.parse(JSON.stringify(stationCamCfg)) : null,
      pngScale: el('pngScale') ? el('pngScale').value : '2',
      pngFit: el('pngFit') ? el('pngFit').checked : true,
      ang: ST.ang
    };
  }
  /* 编辑端「展示端站点相机」面板：读写 stationCamCfg 并同步输入框 */
  function siteCamDeg(rad) { return Math.round(rad * 180 / Math.PI * 10) / 10; }
  function siteCamRad(deg, d) { var v = +deg; return isFinite(v) ? v * Math.PI / 180 : d; }
  function syncSiteCamUI() {
    var on = !!stationCamCfg;
    var c = stationCamCfg || {
      theta: SITE_CAM_DEFAULT.theta, phi: SITE_CAM_DEFAULT.phi, radius: 63,
      minRadius: SITE_CAM_DEFAULT.minRadius, maxRadius: SITE_CAM_DEFAULT.maxRadius,
      minPhi: SITE_CAM_DEFAULT.minPhi, maxPhi: SITE_CAM_DEFAULT.maxPhi, t: null
    };
    setVal('scEnable', on);
    setVal('scTheta', siteCamDeg(c.theta));
    setVal('scPhi', siteCamDeg(c.phi));
    setVal('scRadius', Math.round(c.radius * 10) / 10);
    setVal('scMinR', c.minRadius);
    setVal('scMaxR', c.maxRadius);
    setVal('scMinPhi', siteCamDeg(c.minPhi));
    setVal('scMaxPhi', siteCamDeg(c.maxPhi));
    ['scTheta', 'scPhi', 'scRadius', 'scMinR', 'scMaxR', 'scMinPhi', 'scMaxPhi'].forEach(function (id) {
      var e = el(id); if (e) e.disabled = !on;
    });
    var tEl = el('scTarget');
    if (tEl) tEl.textContent = c.t ? ('X ' + c.t[0].toFixed(1) + ' / Y ' + c.t[1].toFixed(1) + ' / Z ' + c.t[2].toFixed(1)) : '默认（站场中心上方）';
  }
  function readSiteCamUI() {
    var minR = Math.max(0.5, +el('scMinR').value || SITE_CAM_DEFAULT.minRadius);
    var maxR = Math.max(minR, +el('scMaxR').value || SITE_CAM_DEFAULT.maxRadius);
    var minPhi = Math.min(1.55, Math.max(0.02, siteCamRad(el('scMinPhi').value, SITE_CAM_DEFAULT.minPhi)));
    var maxPhi = Math.min(1.56, Math.max(minPhi + 0.02, siteCamRad(el('scMaxPhi').value, SITE_CAM_DEFAULT.maxPhi)));
    var radius = Math.max(minR, Math.min(maxR, +el('scRadius').value || minR));
    stationCamCfg = normSiteCam({
      theta: siteCamRad(el('scTheta').value, SITE_CAM_DEFAULT.theta),
      phi: siteCamRad(el('scPhi').value, SITE_CAM_DEFAULT.phi),
      radius: radius, minRadius: minR, maxRadius: maxR, minPhi: minPhi, maxPhi: maxPhi,
      t: stationCamCfg && stationCamCfg.t ? stationCamCfg.t.slice() : null
    });
    syncSiteCamUI();
    scheduleAutosave();
  }
  function setVal(id, val) {
    const e = el(id);
    if (!e) return;
    if (e.type === 'checkbox') e.checked = !!val;
    else if (e.tagName === 'SELECT') {
      const has = Array.prototype.some.call(e.options, o => o.value === String(val));
      if (has) e.value = String(val);
    } else e.value = val;
  }
  function ladderDefaultsObj() {
    const d = ST.defaults;
    return {
      form: d.ladderForm || 'platform', h: d.ladderH || 1.6, steps: d.ladderSteps || 5,
      w: d.ladderW || 0.85, len: d.ladderLen || 2.8, rot: d.ladderRot || 0, tone: d.ladderTone || 'yellow',
      rail: d.ladderRail !== false, guard: d.ladderGuard !== false, angle: d.ladderAngle || 62,
      hideStair: !!d.ladderHideStair, hideSide: !!d.ladderHideSide, hideTail: !!d.ladderHideTail, tailStair: !!d.ladderTailStair
    };
  }
  function syncLadderDefaultUI() {
    setVal('dLadderForm', ST.defaults.ladderForm || 'platform');
    setVal('dLadderH', ST.defaults.ladderH || 1.6);
    setVal('dLadderSteps', ST.defaults.ladderSteps || 5);
    setVal('dLadderW', ST.defaults.ladderW || 0.85);
    setVal('dLadderLen', ST.defaults.ladderLen || 2.8);
    setVal('dLadderRot', ST.defaults.ladderRot || 0);
    setVal('dLadderTone', ST.defaults.ladderTone || 'yellow');
    setVal('dLadderRail', ST.defaults.ladderRail !== false);
    setVal('dLadderGuard', ST.defaults.ladderGuard !== false);
  }
  function applyUI(ui) {
    if (!ui) return;
    if (ui.defaults) {
      Object.assign(ST.defaults, ui.defaults);
      setVal('dDN', Math.round(ST.defaults.dn * 1000));
      setVal('dColor', ST.defaults.color);
      setVal('dY', ST.defaults.y);
      setVal('dFl', ST.defaults.fl);
      setVal('dSup', ST.defaults.sup);
    }
    syncLadderDefaultUI();
    if (ui.valveKind) { ST.valveKind = ui.valveKind; setVal('dValveKind', ui.valveKind); }
    if (ui.valveColor) { ST.valveColor = ui.valveColor; setVal('dValveColor', ui.valveColor); }
    if (ui.deviceKind) { ST.deviceKind = ui.deviceKind; setVal('dDeviceKind', ui.deviceKind); }
    if (ui.detail) { ST.detail = ui.detail; setVal('dDetail', ui.detail); }
    if (typeof ui.ang === 'number') { ST.ang = ui.ang; setVal('dAng', ui.ang); }
    if (typeof ui.groundY === 'number') { ST.groundY = ui.groundY; setVal('groundY', ui.groundY); }
    if (typeof ui.groundAuto === 'boolean') { ST.groundAuto = ui.groundAuto; setVal('groundAuto', ui.groundAuto); }
    if (typeof ui.groundSleeve === 'number') {
      ST.groundSleeve = Math.min(3, Math.max(0.01, ui.groundSleeve));
      setVal('groundSleeve', ST.groundSleeve);
    }
    if (ui.bg) {
      ST.bgW = +ui.bg.w || 30; ST.bgRot = +ui.bg.rot || 0;
      ST.bgX = +ui.bg.x || 0; ST.bgZ = +ui.bg.z || 0;
      ST.bgShow = ui.bg.show !== false;
      setVal('bgW', ST.bgW); setVal('bgRot', ST.bgRot); setVal('bgX', ST.bgX); setVal('bgZ', ST.bgZ);
      setVal('bgO', ui.bg.opacity == null ? 0.6 : ui.bg.opacity);
      setVal('bgShow', ST.bgShow);
      setVal('chkBg', ST.bgShow);
      if (ST.bg) ST.bg.material.opacity = ui.bg.opacity == null ? 0.6 : ui.bg.opacity;
      applyBG();
    }
    if (ui.cam) {
      cam.target.set(+ui.cam.t[0] || 0, +ui.cam.t[1] || 0, +ui.cam.t[2] || 0);
      cam.theta = +ui.cam.theta || 0; cam.phi = +ui.cam.phi || 0.95; cam.radius = +ui.cam.radius || 26;
      applyCam();
    }
    stationCamCfg = ui.siteCam ? normSiteCam(ui.siteCam) : null;
    syncSiteCamUI();
    if (ui.pngScale) setVal('pngScale', ui.pngScale);
    if (ui.pngFit != null) setVal('pngFit', ui.pngFit);
    if (ui.gridShow != null) {
      ST.gridShow = !!ui.gridShow;
      setVal('chkGrid', ST.gridShow);
      grid.visible = ST.gridShow;
    }
  }
  function scheduleAutosave() {
    envMarkDirty();       // 任何场景/模型/材质编辑后延迟重拍环境反射
    if (VIEWER) return;   // 展示端只读：不往客户机浏览器写存档
    clearTimeout(autoTimer);
    autoTimer = setTimeout(saveAuto, 900);
  }
  function saveAuto() {
    const t = el('autosaveTip');
    let pid = '';
    try {
      const pack = { v: 3, model: stateObj(), ui: uiState() };
      localStorage.setItem(AUTO_KEY, JSON.stringify(pack));
      if (PROJ.current()) {
        pid = PROJ.current();
        try {
          localStorage.setItem(projKey(pid), JSON.stringify(pack));
          const m = PROJ.meta();
          if (m) { m.updated = Date.now(); PROJ.save(); }
        } catch (e) { /* 项目存档失败时旧自动存档仍可用 */ }
      }
      if (t) {
        t.classList.remove('warn');
        const s = t.querySelector('span');
        if (s) s.textContent = '已自动保存 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      }
    } catch (err) {
      if (t) { t.classList.add('warn'); const s = t.querySelector('span'); if (s) s.textContent = '自动保存失败：存储空间不足'; }
    }
    // 已连接展示端目录时，保存后静默同步 Content/<站编号>.pkg（未连接/未授权则什么都不做）
    if (pid) { try { pubAutoSync(pid); } catch (e) {} }
  }

  /* ---------------- 站点项目：新建 / 切换 / 改名 / 复制 / 删除 / 导入导出 ---------------- */
  function projNow() { return Date.now(); }
  function projBlank() {
    const ui = uiState(); ui.siteCam = null;   // 新建空白站点不继承上一站的展示端相机配置
    return { v: 3, model: { pipes: [], valves: [], flanges: [], marks: [], devices: [], models: [] }, ui: ui };
  }
  function projPack() { return { v: 3, model: stateObj(), ui: uiState() }; }
  function projWrite(id, pack) {
    try { localStorage.setItem(projKey(id), JSON.stringify(pack || projPack())); return true; }
    catch (e) { return false; }
  }
  function projRead(id) {
    try {
      const raw = localStorage.getItem(projKey(id));
      if (!raw) return null;
      const o = JSON.parse(raw);
      return o && o.model ? o : null;
    } catch (e) { return null; }
  }
  function projSaveCurrent() {
    const id = PROJ.current();
    if (!id) return false;
    const ok = projWrite(id, projPack());
    if (ok) {
      const m = PROJ.meta();
      if (m) { m.updated = projNow(); PROJ.save(); }
    }
    return ok;
  }
  function projEnsure() {
    const idx = PROJ.idx();
    if (idx.list.length) {
      if (!idx.list.some(p => p.id === idx.current)) idx.current = idx.list[0].id;
      PROJ.save();
      return;
    }
    // 迁移旧版单存档：把现有自动存档变成第一个站点
    let pack = null;
    try {
      const raw = localStorage.getItem(AUTO_KEY) || localStorage.getItem(SAVE_KEY);
      if (raw) {
        const o = JSON.parse(raw);
        pack = o && o.model ? o : { v: 3, model: o, ui: null };
      }
    } catch (e) {}
    const id = newProjId();
    idx.list.push({ id: id, name: '默认站点', created: projNow(), updated: projNow() });
    idx.current = id;
    PROJ.save();
    projWrite(id, pack || projBlank());
  }
  function projApply(id, pack) {
    const model = (pack && pack.model) || {};
    ST.sel = null; ST.drawPts = [];
    clearMeasure(); clearGroup(checkG);
    ST.models.slice().forEach(md => { if (md.group) modelsG.remove(md.group); fbxDisposeGroup(md); });
    ST.models = [];
    applyState(model);
    if (pack && pack.ui) applyUI(pack.ui);
    else { stationCamCfg = null; syncSiteCamUI(); }
    if (model.models && model.models.length) fbxRestoreModels(model.models);
    const m = PROJ.meta(id);
    hint('已打开站点「' + (m ? m.name : '') + '」：' + ST.pipes.length + ' 段管');
  }
  function projSwitch(id) {
    if (!id) return false;
    if (id === PROJ.current()) { hint('已经是当前站点'); return false; }
    projSaveCurrent();
    const pack = projRead(id) || projBlank();
    PROJ.setCurrent(id);
    projApply(id, pack);
    renderProjUI(); scheduleAutosave();
    return true;
  }
  async function projCreate(name, copyCurrent) {
    projSaveCurrent();
    const from = PROJ.current();
    const id = newProjId();
    const idx = PROJ.idx();
    idx.list.push({ id: id, name: name || '新站点 ' + (idx.list.length + 1), created: projNow(), updated: projNow() });
    PROJ.save();
    const pack = copyCurrent ? projPack() : projBlank();
    projWrite(id, pack);
    if (copyCurrent) await fbxCopyProjectCache(from, id);
    PROJ.setCurrent(id);
    projApply(id, pack);
    renderProjUI(); scheduleAutosave();
    hint(copyCurrent ? '已复制当前站点为新站点' : '已新建空白站点');
    return id;
  }
  async function projDuplicate(id) {
    const src = PROJ.meta(id);
    if (!src) return false;
    const current = PROJ.current();
    if (id === current) return projCreate(src.name + ' 副本', true);
    projSaveCurrent();
    const pack = projRead(id) || projBlank();
    const nid2 = newProjId();
    const idx = PROJ.idx();
    idx.list.push({ id: nid2, name: src.name + ' 副本', created: projNow(), updated: projNow() });
    PROJ.save();
    projWrite(nid2, pack);
    await fbxCopyProjectCache(id, nid2);
    renderProjUI();
    hint('已复制站点「' + src.name + '」');
    return nid2;
  }
  function projRename(id, name) {
    const m = PROJ.meta(id);
    if (!m || !name) return false;
    m.name = name; m.updated = projNow(); PROJ.save();
    renderProjUI(); hint('站点已改名为「' + name + '」');
    return true;
  }
  async function projDelete(id) {
    const idx = PROJ.idx();
    if (idx.list.length <= 1) { hint('至少保留一个站点'); return false; }
    const m = PROJ.meta(id);
    if (!m) return false;
    if (!confirm('删除站点「' + m.name + '」？该站点的模型缓存也会清除，且不可恢复。')) return false;
    const wasCurrent = id === PROJ.current();
    if (wasCurrent) projSaveCurrent();
    idx.list = idx.list.filter(p => p.id !== id);
    if (wasCurrent) idx.current = idx.list[0].id;
    PROJ.save();
    try { localStorage.removeItem(projKey(id)); } catch (e) {}
    await fbxClearProjectCache(id);
    if (wasCurrent) {
      const pack = projRead(idx.current) || projBlank();
      projApply(idx.current, pack);
    }
    renderProjUI(); scheduleAutosave();
    hint('已删除站点「' + m.name + '」');
    return true;
  }
  function projExport(id) {
    const pid = id || PROJ.current();
    const pack = projRead(pid) || (pid === PROJ.current() ? projPack() : null);
    if (!pack) { hint('站点不存在'); return false; }
    const m = PROJ.meta(pid);
    const name = (m && m.name) || '站点';
    const out = Object.assign({}, pack, { project: { name: name, id: pid } });
    downloadData(name + '.json', JSON.stringify(out, null, 1), 'application/json');
    hint('站点「' + name + '」已导出（外部 FBX 需单独保存）');
    return true;
  }
  function projImport(text) {
    let o;
    try { o = JSON.parse(text); } catch (e) { hint('站点文件解析失败：' + e.message); return false; }
    if (!o || !o.model) { hint('不是有效的站点文件'); return false; }
    projSaveCurrent();
    const id = newProjId();
    const idx = PROJ.idx();
    const name = (o.project && o.project.name) || '导入站点 ' + (idx.list.length + 1);
    idx.list.push({ id: id, name: name, created: projNow(), updated: projNow() });
    PROJ.save();
    projWrite(id, o);
    PROJ.setCurrent(id);
    projApply(id, projRead(id));
    renderProjUI(); scheduleAutosave();
    hint('已导入站点「' + name + '」；原外部 FBX 需在本机重新导入');
    return true;
  }

  /* ---------------- 发布到展示端（制作机 → 客户机 数据互通） ----------------
     编辑数据保存在制作机浏览器 localStorage / IndexedDB 里，客户电脑上并没有。
     制作机点一次「连接展示端目录」（选中展示端根目录，File System Access 授权），
     之后每次保存自动把当前站场写成 展示端目录/Content/ 下的资源包：
       · Content/<站编号>.pkg   —— 场景模型 + 显示设置（GTPK 容器 + gzip，很小，每次保存都重写）
       · Content/<站编号>.res   —— 该站外部 FBX 与贴图（GTPK 容器 + gzip，体积大，仅资源变化时重写）
     单站一对文件，互不覆盖，不需要“合并”旧文件；站编号取站点 code（如 CK-01）。
     展示端（Electron）通过自定义协议 gt-res://station/<文件> 读取，解包后还原场景。 */
  const PUB_SUB = 'Content';
  const PUB_FS_DB = 'pipeforge-fs-v1', PUB_FS_STORE = 'kv', PUB_DIR_KEY = 'pubdir', PUB_LAST_KEY = 'pipeforge:pubLast';
  const PUB_ASSET_REV_KEY = 'pipeforge:assetRev';   // 外部 FBX / 贴图 每变一次 +1，用来判断 resources 文件是否需要重写
  let PUB_DIR = null;        // 已连接的展示端目录句柄 FileSystemDirectoryHandle（存在 IndexedDB 里，下次打开自动恢复）
  let PUB_DIR_PERM = 'none'; // granted | prompt | none
  function pubAssetRevBump() {
    let v = 0; try { v = +localStorage.getItem(PUB_ASSET_REV_KEY) || 0; } catch (e) {}
    v += 1; try { localStorage.setItem(PUB_ASSET_REV_KEY, String(v)); } catch (e) {}
    return v;
  }
  function pubFsDb(mode, fn) {
    return new Promise(res => {
      try {
        const rq = indexedDB.open(PUB_FS_DB, 1);
        rq.onupgradeneeded = () => { const db = rq.result; if (!db.objectStoreNames.contains(PUB_FS_STORE)) db.createObjectStore(PUB_FS_STORE); };
        rq.onerror = () => res(null);
        rq.onsuccess = () => {
          try {
            const tx = rq.result.transaction(PUB_FS_STORE, mode);
            const req = fn(tx.objectStore(PUB_FS_STORE));
            tx.oncomplete = () => res(req && 'result' in req ? req.result : null);
            tx.onerror = () => res(null);
            tx.onabort = () => res(null);
          } catch (e) { res(null); }
        };
      } catch (e) { res(null); }
    });
  }
  function bufToB64(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let bin = '';
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(bin);
  }
  function b64ToBuf(s) {
    const bin = atob(s || '');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  // 收集指定项目外部 FBX（原始 FBX + 贴图），供客户机离线还原；模型库构件程序化生成，无需打包
  async function pubCollectAssets(model, pid) {
    const assets = {};
    const list = (model && model.models) || [];
    for (const meta of list) {
      if (!meta || !meta.id || meta.lib) continue;
      if (assets[meta.id]) continue;
      const key = (pid ? pid + '|' : '') + meta.id;
      const rec = await fbxIdb('readonly', st => st.get(key));
      if (!rec || !rec.fbx) continue;
      assets[meta.id] = {
        fbx: bufToB64(rec.fbx),
        tex: (rec.tex || []).map(t => ({ name: t.name, type: t.type || '', data: bufToB64(t.data) }))
      };
    }
    return assets;
  }
  // 外部资源编码缓存：真实站场贴图可达上百 MB，base64 编码和 JSON 序列化很重，资源没变就复用上次的结果
  const pubAssetCache = {};
  function pubAssetSig(pid, model) {
    let rev = 0; try { rev = +localStorage.getItem(PUB_ASSET_REV_KEY) || 0; } catch (e) {}
    const ids = ((model && model.models) || []).filter(m => m && m.id && !m.lib).map(m => m.id).join(',');
    return rev + '|' + ids;
  }
  async function pubAssetsFor(pid, sid, model) {
    const sig = pubAssetSig(pid, model);
    const key = pid + '|' + sid;
    const hit = pubAssetCache[key];
    if (hit && hit.sig === sig) return hit;
    const assets = await pubCollectAssets(model, pid);
    const out = { sig: sig, count: Object.keys(assets).length, text: JSON.stringify(assets) };
    pubAssetCache[key] = out;
    return out;
  }
  function pubStations() {
    return (window.GAS_DATA && Array.isArray(window.GAS_DATA.stations)) ? window.GAS_DATA.stations : [];
  }
  function pubLastAll() { try { return JSON.parse(localStorage.getItem(PUB_LAST_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function pubLastSet(sid, iso) { try { const o = pubLastAll(); o[sid] = iso; localStorage.setItem(PUB_LAST_KEY, JSON.stringify(o)); } catch (e) {} }
  function pubStationMeta(sid) {
    const s = pubStations().find(x => x.id === sid);
    return s ? { id: s.id, name: s.name, short: s.short || '', code: s.code || '' } : { id: sid, name: sid };
  }
  function pubHeaderText(what, rec) {
    const now = new Date().toLocaleString('zh-CN', { hour12: false });
    return '/* 管道程序化建模工具 · ' + what + '（编辑工具保存/发布时自动生成，请勿手改）\n' +
      ' * 站场：' + ((rec.station && rec.station.name) || rec.id) + '（' + rec.id + '）  项目：' + (rec.projectName || '') + '  生成：' + now + ' */\n';
  }
  function stationFileText(rec) {
    return pubHeaderText('站场模型数据', rec) + '(window.PF_STATIONS = window.PF_STATIONS || {})[' + JSON.stringify(rec.id) + '] = ' + JSON.stringify(rec) + ';\n';
  }
  function stationAssetsText(sid, assetsJson, rec) {
    return pubHeaderText('站场外部模型资源 FBX + 贴图', Object.assign({ id: sid }, rec || {})) + '(window.PF_STATION_ASSETS = window.PF_STATION_ASSETS || {})[' + JSON.stringify(sid) + '] = ' + assetsJson + ';\n';
  }
  // 向已连接的展示端目录写 Content/<文件名>（parts 分块写入，避免把上百 MB 的资源再拼成一整串）
  async function pubWriteChunks(fname, parts) {
    if (!PUB_DIR) return false;
    if (typeof PUB_DIR.queryPermission === 'function') {
      let p = 'prompt';
      try { p = await PUB_DIR.queryPermission({ mode: 'readwrite' }); } catch (e) {}
      if (p !== 'granted') return false;
    }
    const dir = await PUB_DIR.getDirectoryHandle(PUB_SUB, { create: true });
    const fh = await dir.getFileHandle(fname, { create: true });
    const w = await fh.createWritable();
    for (const part of parts) await w.write(part);
    await w.close();
    return true;
  }
  function pubWriteText(fname, text) { return pubWriteChunks(fname, [text]); }
  // 写二进制资源包（GTPK 容器）
  async function pubWriteBytes(fname, bytes) {
    if (!PUB_DIR) return false;
    if (typeof PUB_DIR.queryPermission === 'function') {
      let p = 'prompt';
      try { p = await PUB_DIR.queryPermission({ mode: 'readwrite' }); } catch (e) {}
      if (p !== 'granted') return false;
    }
    const dir = await PUB_DIR.getDirectoryHandle(PUB_SUB, { create: true });
    const fh = await dir.getFileHandle(fname, { create: true });
    const w = await fh.createWritable();
    await w.write(bytes);
    await w.close();
    return true;
  }
  // 资源包容器：GTPK 头(8B) + gzip(JSON UTF-8)；体积接近原始资源，且不是可读脚本
  async function pkgBytes(jsonText) {
    const body = new TextEncoder().encode(jsonText);
    let flags = 0, payload = body;
    if (typeof CompressionStream === 'function') {
      try {
        const ab = await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
        payload = new Uint8Array(ab); flags = 1;
      } catch (e) { flags = 0; payload = body; }
    }
    const out = new Uint8Array(8 + payload.length);
    out[0] = 0x47; out[1] = 0x54; out[2] = 0x50; out[3] = 0x4b; // "GTPK"
    out[4] = 1; out[5] = flags;
    out.set(payload, 8);
    return out;
  }
  // 站场编号（文件名）：优先用站点 code（CK-01 等），避免用内部 id 命名
  function pubStationCode(sid) {
    const m = pubStationMeta(sid);
    return String((m && m.code) || sid || 'STATION').replace(/[^A-Za-z0-9._-]/g, '_');
  }
  /* ---------------- 展示端秒开预览点云 ----------------
     发布时对当前场景（管道/设备/模型库/FBX）做「按三角形面积均匀采样」：每个三角形按面积权重随机取重心点，
     避免顶点疏密不均导致的团块；颜色取材质贴图平均色（无贴图取材质基色），量化成 Uint16 位置 + Uint8 颜色，
     base64 写入资源包 rec.preview；展示端加载层在三维场景里用同一相机立刻渲染点云，真实模型就绪后无缝淡出。 */
  function makeScenePreview(maxPts) {
    maxPts = maxPts || 26000;
    try {
      const meshes = [];
      let totalArea = 0;
      const matColorCache = new Map();
      function matAvgColor(mat) {
        if (!mat) return [150, 190, 220];
        if (matColorCache.has(mat)) return matColorCache.get(mat);
        let rgb = null;
        try {
          const img = mat.map && mat.map.image;
          const iw = img && (img.width || img.naturalWidth), ih = img && (img.height || img.naturalHeight);
          // 1×1/2×2 是 FBX 缺失贴图时的占位纯色图（如地面板常被塞成纯红），不代表真实外观，改用材质基色
          if (iw > 2 && ih > 2) {
            const c = document.createElement('canvas'); c.width = 4; c.height = 4;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0, 4, 4);
            const d = ctx.getImageData(0, 0, 4, 4).data;
            let r = 0, g = 0, b = 0, cnt = 0;
            for (let i = 0; i < d.length; i += 4) {
              if (d[i + 3] < 24) continue;
              r += d[i]; g += d[i + 1]; b += d[i + 2]; cnt++;
            }
            if (cnt) rgb = [r / cnt, g / cnt, b / cnt];
          }
        } catch (e) {}
        if (!rgb) {
          const col = mat.color;
          if (col && col.getHex) {
            const hex = col.getHex();
            rgb = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
          }
        }
        if (!rgb) rgb = [150, 190, 220];
        // 颜色整形：压掉过曝高光、把近黑材质（沥青/阴影/深色墙）提亮为冷色微光，
        // 保证深色背景上加色混合也能看清场地轮廓；其余保留真实材质色
        const mx = Math.max(rgb[0], rgb[1], rgb[2]);
        if (mx > 232) { const k = 222 / mx; rgb = [rgb[0] * k, rgb[1] * k, rgb[2] * k]; }
        const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
        if (lum < 92) {
          const t = Math.min(1, (92 - lum) / 92) * 0.78;
          rgb = [rgb[0] + (96 - rgb[0]) * t, rgb[1] + (146 - rgb[1]) * t, rgb[2] + (192 - rgb[2]) * t];
        }
        const out = [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2])];
        matColorCache.set(mat, out);
        return out;
      }
      [world, modelsG].forEach(function (root) {
        if (!root) return;
        root.updateMatrixWorld(true);
        root.traverse(function (o) {
          if (!o.isMesh || !o.geometry || !o.visible) return;
          const pos = o.geometry.attributes && o.geometry.attributes.position;
          if (!pos || pos.count < 3) return;
          const idx = o.geometry.index;
          const triCount = Math.floor((idx ? idx.count : pos.count) / 3);
          if (!triCount) return;
          const pa = pos.array, ia = idx ? idx.array : null;
          const cum = new Float32Array(triCount);
          let area = 0;
          for (let t = 0; t < triCount; t++) {
            const i0 = ia ? ia[t * 3] : t * 3, i1 = ia ? ia[t * 3 + 1] : t * 3 + 1, i2 = ia ? ia[t * 3 + 2] : t * 3 + 2;
            const ax = pa[i0 * 3], ay = pa[i0 * 3 + 1], az = pa[i0 * 3 + 2];
            const bx = pa[i1 * 3] - ax, by = pa[i1 * 3 + 1] - ay, bz = pa[i1 * 3 + 2] - az;
            const cx = pa[i2 * 3] - ax, cy = pa[i2 * 3 + 1] - ay, cz = pa[i2 * 3 + 2] - az;
            const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
            area += Math.sqrt(nx * nx + ny * ny + nz * nz) * 0.5;
            cum[t] = area;
          }
          if (area <= 1e-9) return;
          const sc = new T.Vector3().setFromMatrixScale(o.matrixWorld);
          const areaScale = Math.max(1e-6, (sc.x * sc.y + sc.y * sc.z + sc.z * sc.x) / 3);
          const mat = Array.isArray(o.material) ? o.material[0] : o.material;
          const wArea = area * areaScale;
          meshes.push({ o: o, pos: pos, idx: idx, cum: cum, area: area, wArea: wArea, color: matAvgColor(mat) });
          totalArea += wArea;
        });
      });
      if (!meshes.length || totalArea <= 0) return null;
      const pts = [];
      let minx = 1e9, miny = 1e9, minz = 1e9, maxx = -1e9, maxy = -1e9, maxz = -1e9;
      const v = new T.Vector3();
      let seed = 0x9e3779b9;
      function rnd() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
      meshes.forEach(function (m) {
        const quota = Math.max(4, Math.round(maxPts * m.wArea / totalArea));
        const pa = m.pos.array, ia = m.idx ? m.idx.array : null;
        const cum = m.cum, triCount = cum.length, totalA = m.area;
        const cr = m.color[0], cg = m.color[1], cb = m.color[2];
        for (let k = 0; k < quota; k++) {
          // 按面积均匀抽三角形（二分查找累计面积），再取随机重心点
          const r = rnd() * totalA;
          let lo = 0, hi = triCount - 1;
          while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
          const t = lo;
          const i0 = ia ? ia[t * 3] : t * 3, i1 = ia ? ia[t * 3 + 1] : t * 3 + 1, i2 = ia ? ia[t * 3 + 2] : t * 3 + 2;
          const r1 = Math.sqrt(rnd()), r2 = rnd();
          const a = 1 - r1, b = r1 * (1 - r2), c = r1 * r2;
          const px = pa[i0 * 3] * a + pa[i1 * 3] * b + pa[i2 * 3] * c;
          const py = pa[i0 * 3 + 1] * a + pa[i1 * 3 + 1] * b + pa[i2 * 3 + 1] * c;
          const pz = pa[i0 * 3 + 2] * a + pa[i1 * 3 + 2] * b + pa[i2 * 3 + 2] * c;
          v.set(px, py, pz).applyMatrix4(m.o.matrixWorld);
          if (!isFinite(v.x) || !isFinite(v.y) || !isFinite(v.z)) continue;
          const jit = 0.86 + rnd() * 0.28;   // 轻微明暗抖动，接近真实表面质感
          pts.push([v.x, v.y, v.z,
            Math.min(255, Math.round(cr * jit)), Math.min(255, Math.round(cg * jit)), Math.min(255, Math.round(cb * jit))]);
          if (v.x < minx) minx = v.x; if (v.x > maxx) maxx = v.x;
          if (v.y < miny) miny = v.y; if (v.y > maxy) maxy = v.y;
          if (v.z < minz) minz = v.z; if (v.z > maxz) maxz = v.z;
        }
      });
      if (pts.length < 10) return null;
      const n = pts.length;
      const dx = Math.max(1e-3, maxx - minx), dy = Math.max(1e-3, maxy - miny), dz = Math.max(1e-3, maxz - minz);
      const pb = new Uint8Array(n * 6), cbuf = new Uint8Array(n * 3);
      const dv = new DataView(pb.buffer);
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        dv.setUint16(i * 6, Math.round((p[0] - minx) / dx * 65535), true);
        dv.setUint16(i * 6 + 2, Math.round((p[1] - miny) / dy * 65535), true);
        dv.setUint16(i * 6 + 4, Math.round((p[2] - minz) / dz * 65535), true);
        cbuf[i * 3] = p[3]; cbuf[i * 3 + 1] = p[4]; cbuf[i * 3 + 2] = p[5];
      }
      const b64 = function (u8) {
        let s = '';
        for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(s);
      };
      return {
        v: 2, n: n,
        bb: [+minx.toFixed(2), +miny.toFixed(2), +minz.toFixed(2), +maxx.toFixed(2), +maxy.toFixed(2), +maxz.toFixed(2)],
        p: b64(pb), c: b64(cbuf)
      };
    } catch (e) { console.warn('生成站点预览点云失败', e); return null; }
  }
  // 写出一个站场：场景包每次都写；外部资源包只在资源变化（或上次没写成）时才重写
  async function pubWriteStation(sid, pid, meta, pack) {
    const model = (pack && pack.model) || {};
    const a = await pubAssetsFor(pid, sid, model);
    const code = pubStationCode(sid);
    const preview = (!pid || pid === PROJ.current()) ? makeScenePreview(26000) : null;
    const rec = {
      id: sid, code: code, station: pubStationMeta(sid), projectId: pid || '', projectName: (meta && meta.name) || '',
      updated: new Date().toISOString(), model: model, ui: (pack && pack.ui) || null, preview: preview
    };
    let assetsWritten = false;
    if (a.count > 0) {
      rec.assetsFile = code + '.res';
      const wKey = 'pipeforge:pubAssetDone:' + sid;
      let prev = ''; try { prev = localStorage.getItem(wKey) || ''; } catch (e) {}
      if (prev !== a.sig) {
        if (!(await pubWriteBytes(code + '.res', await pkgBytes(a.text)))) return { ok: false, rec: rec, nFbx: a.count, assetsWritten: false };
        assetsWritten = true;
        try { localStorage.setItem(wKey, a.sig); } catch (e) {}
      }
    }
    const ok = await pubWriteBytes(code + '.pkg', await pkgBytes(JSON.stringify(rec)));
    return { ok: ok, rec: rec, nFbx: a.count, assetsWritten: assetsWritten, file: code + '.pkg' };
  }
  function setPubDirState(h, perm) {
    PUB_DIR = h || null;
    PUB_DIR_PERM = h ? (perm || 'granted') : 'none';
    try { renderPubUI(); } catch (e) {}
  }
  async function pubUseDir(h) {
    setPubDirState(h, 'granted');
    try { await pubFsDb('readwrite', st => st.put(h, PUB_DIR_KEY)); } catch (e) { /* 句柄持久化失败只影响下次是否需重选 */ }
  }
  // 启动时恢复上次连接的展示端目录（写入权限可能需要用户点一下才恢复）
  async function pubInitDir() {
    if (VIEWER) return;
    try {
      const h = await pubFsDb('readonly', st => st.get(PUB_DIR_KEY));
      if (!h) return;
      let p = 'prompt';
      if (typeof h.queryPermission === 'function') { try { p = await h.queryPermission({ mode: 'readwrite' }); } catch (e) { p = 'prompt'; } }
      setPubDirState(h, p);
    } catch (e) {}
  }
  // 选择展示端目录（含 index.html 或 GasTwinConsole.exe 的文件夹），只需一次
  async function pickPubDir() {
    if (typeof window.showDirectoryPicker !== 'function') {
      hint('当前浏览器不支持直接写入目录：请改用新版 Edge / Chrome，或点「立即发布」下载站点文件后手动放进 Content 文件夹');
      return false;
    }
    let h = null;
    try {
      h = await window.showDirectoryPicker({ id: 'pipeforge-pub', mode: 'readwrite', startIn: 'documents' });
    } catch (e) {
      if (e && e.name === 'AbortError') return false;
      hint('选择目录失败：' + (e && e.message ? e.message : e));
      return false;
    }
    // 展示端根目录有两种形态：制作机项目根（含 index.html）或客户交付文件夹（含 GasTwinConsole.exe / Content）
    let okDir = true;
    try { await h.getFileHandle('index.html'); } catch (e) { okDir = false; }
    if (!okDir) { try { await h.getFileHandle('GasTwinConsole.exe'); okDir = true; } catch (e) {} }
    if (!okDir) { try { await h.getDirectoryHandle('Content'); okDir = true; } catch (e) {} }
    if (!okDir && !confirm('文件夹「' + h.name + '」里没有 index.html / GasTwinConsole.exe / Content，看起来不是展示端目录。仍然使用它吗？')) return false;
    try {
      if (typeof h.requestPermission === 'function') {
        const p = await h.requestPermission({ mode: 'readwrite' });
        if (p !== 'granted') { hint('没有拿到该目录的写入权限'); return false; }
      }
    } catch (e) {}
    await pubUseDir(h);
    const cur = PROJ.meta();
    hint('已连接展示端目录「' + h.name + '」' + (cur && cur.station ? '：正在写入 Content/' + pubStationCode(cur.station) + '.pkg' : '：请先在「所属站场」选择本站场对应的站点'));
    if (cur && cur.station) await publishStation();
    return true;
  }
  // 手动发布：把当前项目写入 展示端目录/Content/<站编号>.pkg（未连接目录时退回下载单站文件）
  async function publishStation(sid) {
    const meta = PROJ.meta();
    if (!meta) { hint('还没有站点项目'); return false; }
    const target = sid || meta.station || '';
    if (!target) { hint('请先在「所属站场」选择本站场对应的展示站点，再发布'); return false; }
    hint('正在整理站点模型…');
    await new Promise(r => setTimeout(r, 30));
    try {
      projSaveCurrent();
      const pack = projPack();
      const label = (pubStations().find(x => x.id === target) || {}).name || target;
      if (PUB_DIR) {
        if (PUB_DIR_PERM !== 'granted' && typeof PUB_DIR.requestPermission === 'function') {
          try { PUB_DIR_PERM = await PUB_DIR.requestPermission({ mode: 'readwrite' }); } catch (e) {}
        }
        if (PUB_DIR_PERM !== 'granted') { hint('没有展示端目录「' + PUB_DIR.name + '」的写入权限：请重新点「连接展示端目录」授权'); renderPubUI(); return false; }
        const r = await pubWriteStation(target, PROJ.current(), meta, pack);
        if (!r.ok) { hint('未能写入展示端目录「' + PUB_DIR.name + '」：请重新点「连接展示端目录」授权'); renderPubUI(); return false; }
        pubLastSet(target, r.rec.updated);
        hint('已发布到展示端：Content/' + r.file + ' ←「' + meta.name + '」→ 站场「' + label + '」：管段 ' + ((r.rec.model.pipes || []).length) +
          '、外部 FBX ' + r.nFbx + ' 个' + (r.assetsWritten ? '（资源包已重写）' : '') + '。把 Content 文件夹随展示端一起拷到客户电脑即可看到最新模型。');
        renderPubUI();
        return true;
      }
      // 未连接展示端目录：下载单站资源包（场景 + 资源），手动放进 展示端目录/Content/
      const a = await pubAssetsFor(PROJ.current(), target, pack.model || {});
      const code = pubStationCode(target);
      const rec = { id: target, code: code, station: pubStationMeta(target), projectId: PROJ.current(), projectName: meta.name, updated: new Date().toISOString(), model: pack.model || {}, ui: pack.ui || null, preview: makeScenePreview(26000) };
      if (a.count > 0) rec.assetsFile = code + '.res';
      downloadData(code + '.pkg', await pkgBytes(JSON.stringify(rec)), 'application/octet-stream');
      if (a.count > 0) {
        const resBytes = await pkgBytes(a.text);
        setTimeout(() => { try { downloadData(code + '.res', resBytes, 'application/octet-stream'); } catch (e) {} }, 400);
      }
      pubLastSet(target, rec.updated);
      hint('未连接展示端目录：已下载 ' + code + '.pkg' + (a.count > 0 ? ' 和 ' + code + '.res' : '') + '，请放进展示端目录的 Content 文件夹；以后点「连接展示端目录」可自动写入。');
      renderPubUI();
      return true;
    } catch (err) {
      console.error(err);
      hint('发布失败：' + (err && err.message ? err.message : err));
      return false;
    }
  }
  // 自动保存后静默同步到已连接的展示端目录（权限未授予时跳过，等用户点「立即发布」授权）
  let pubSyncBusy = false, pubSyncPending = null;
  function pubAutoSync(pid) {
    if (VIEWER || !PUB_DIR || !pid) return;
    pubSyncPending = pid;
    if (pubSyncBusy) return;
    pubSyncBusy = true;
    (async () => {
      try {
        while (pubSyncPending) {
          const id = pubSyncPending; pubSyncPending = null;
          const m = PROJ.meta(id);
          if (!m || !m.station) continue;
          if (typeof PUB_DIR.queryPermission === 'function') {
            let p = 'prompt';
            try { p = await PUB_DIR.queryPermission({ mode: 'readwrite' }); } catch (e) {}
            if (p !== 'granted') continue;
          }
          const pack = projRead(id);
          if (!pack) continue;
          const r = await pubWriteStation(m.station, id, m, pack);
          if (r.ok) pubLastSet(m.station, r.rec.updated);
        }
      } catch (e) { console.warn('展示端自动同步失败', e); }
      finally { pubSyncBusy = false; try { renderPubUI(); } catch (e) {} }
    })();
  }
  function renderPubUI() {
    const sel = el('pubStation');
    if (!sel) return;
    const list = pubStations();
    const cur = PROJ.meta();
    if (list.length) {
      sel.innerHTML = '<option value="">— 未关联站场 —</option>' + list.map(s => '<option value="' + projHtml(s.id) + '">' + projHtml(s.name) + '（' + projHtml(s.code || s.id) + '）</option>').join('');
      sel.value = (cur && cur.station && list.some(s => s.id === cur.station)) ? cur.station : '';
    }
    const btn = el('btnPubDir');
    if (btn) {
      btn.textContent = PUB_DIR ? ('展示端目录：' + PUB_DIR.name) : '连接展示端目录';
      btn.title = PUB_DIR ? '已连接，点击可更换展示端目录' : '选中展示端根目录（含 index.html 或 GasTwinConsole.exe 的文件夹），之后保存时自动写入 Content/<站编号>.pkg';
    }
    const tip = el('pubTip');
    if (tip) {
      if (!PUB_DIR) {
        tip.textContent = '还没连接展示端目录。点「连接展示端目录」选中展示端根目录（含 index.html 或 GasTwinConsole.exe 的文件夹，如 E:\\PY\\管道建模工具 或已打包的交付文件夹）后，每次保存都会自动写入该目录的 Content/<站编号>.pkg；整个文件夹拷到客户电脑，双击 exe 即可看到最新模型。未连接时点「立即发布」会下载单个站场资源包，需手动放进 Content 文件夹。';
      } else {
        const last = cur && cur.station ? pubLastAll()[cur.station] : '';
        const sname = cur && cur.station ? ((pubStations().find(s => s.id === cur.station) || {}).name || cur.station) : '';
        tip.textContent = '已连接展示端目录「' + PUB_DIR.name + '」' + (PUB_DIR_PERM === 'granted' ? '' : '（写入权限待授权，点「立即发布」时确认）') + '。' +
          (cur && cur.station ? '当前项目归属站场「' + sname + '」，保存后自动写入 Content/' + pubStationCode(cur.station) + '.pkg' : '当前项目还没有选择「所属站场」，选好后才会自动同步') +
          (last ? '（上次写入 ' + new Date(last).toLocaleString('zh-CN', { hour12: false }) + '）' : '') + '。';
      }
    }
  }

  function projHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function renderProjUI() {
    const chip = el('projChip');
    if (chip) {
      const cur = PROJ.meta();
      chip.textContent = cur ? cur.name : '未设置站点';
    }
    const box = el('projList');
    if (!box) return;
    const curId = PROJ.current();
    const items = PROJ.list().map(p => {
      const pack = projRead(p.id);
      const model = (pack && pack.model) || {};
      const pipes = (model.pipes || []).length, models = (model.models || []).length;
      const dt = new Date(p.updated || p.created || Date.now());
      const when = dt.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
      return '<div class="proj-item' + (p.id === curId ? ' on' : '') + '" data-id="' + projHtml(p.id) + '">' +
        '<div class="proj-main"><b>' + projHtml(p.name) + '</b><span>' + pipes + ' 段管 · ' + models + ' 模型 · ' + when + '</span></div>' +
        '<div class="proj-ops">' +
        (p.id === curId ? '<em>当前</em>' : '<button data-act="open">打开</button>') +
        '<button data-act="bind">' + (p.station ? '关联 ' + projHtml(p.station) : '关联站点') + '</button>' +
        '<button data-act="rename">改名</button><button data-act="dup">复制</button>' +
        '<button data-act="export">导出</button><button data-act="del" class="danger">删除</button>' +
        '</div></div>';
    });
    box.innerHTML = items.join('') || '<div class="proj-empty">还没有站点，点「新建站点」开始</div>';
  }

  /* ---------------- 底图整体对位 ---------------- */
  function applyBG() {
    if (!ST.bg) { bgG.visible = false; return; }
    ST.bg.scale.set(ST.bgW, ST.bgW * (ST.bgAspect || 0.62), 1);
    bgG.position.set(ST.bgX, 0.007, ST.bgZ);
    bgG.rotation.y = ST.bgRot * D2R;
    bgG.visible = !!ST.bgShow;
  }

  /* ---------------- 测量 ---------------- */
  function clearMeasure() {
    clearGroup(measureG);
    ST.measurePts = [];
  }
  function addMeasurePoint(p) {
    if (ST.measurePts.length >= 2) ST.measurePts = [];
    ST.measurePts.push(p.clone());
    drawMeasure();
  }
  function drawMeasure() {
    clearGroup(measureG);
    const P = ST.measurePts;
    P.forEach((p, i) => {
      const d = new T.Mesh(new T.SphereGeometry(0.09, 12, 10), i === 0 ? MAT.hPt0 : MAT.hUp);
      d.position.copy(p); measureG.add(d);
    });
    if (P.length < 2) {
      hint(P.length ? '测量：点第二个点（Esc 清除）' : '测量：点第一个点（可点管道或地面）');
      return;
    }
    const a = P[0], b = P[1];
    const line = tube(a, b, 0.022, MAT.hPt0, 8);
    if (line) { line.castShadow = false; line.renderOrder = 11; measureG.add(line); }
    const sp = textSprite('水平 ' + Math.hypot(b.x - a.x, b.z - a.z).toFixed(2) + ' m · 斜长 ' + a.distanceTo(b).toFixed(2) + ' m · 高差 ' + Math.abs(b.y - a.y).toFixed(2) + ' m', { worldH: 0.34 });
    sp.position.copy(a).add(b).multiplyScalar(0.5);
    sp.position.y += 0.45;
    measureG.add(sp);
    hint('测量：水平 ' + Math.hypot(b.x - a.x, b.z - a.z).toFixed(2) + ' m · 斜长 ' + a.distanceTo(b).toFixed(2) + ' m · 高差 ' + Math.abs(b.y - a.y).toFixed(2) + ' m（再点一次重新测量，Esc 清除）');
  }

  /* ---------------- 连接检查 ---------------- */
  const openMat = new T.MeshBasicMaterial({ color: 0xff4b4b, transparent: true, opacity: 0.92, depthTest: false });
  function checkConnections() {
    clearGroup(checkG);
    const open = [];
    ST.pipes.forEach((p, i) => {
      if (!p.pts || p.pts.length < 2) { open.push('管段' + (i + 1) + ' 折点不足'); return; }
      [0, p.pts.length - 1].forEach((idx, k) => {
        const q = p3(p.pts[idx]);
        let hit = false;
        ST.pipes.forEach(b => {
          if (b === p || !b._pl) return;
          if (nearestOnPath(b._pl, q, 0.3)) hit = true;
        });
        if (!hit) {
          ST.pipes.forEach(b => {
            if (b === p || !b.pts || b.pts.length < 2) return;
            if (q.distanceTo(p3(b.pts[0])) < 0.25 || q.distanceTo(p3(b.pts[b.pts.length - 1])) < 0.25) hit = true;
          });
        }
        if (!hit) {
          const lab = '管段' + (i + 1) + (k === 0 ? ' 起点' : ' 终点');
          open.push(lab);
          const m = new T.Mesh(new T.SphereGeometry(0.16, 12, 10), openMat);
          m.position.copy(q); m.renderOrder = 12;
          checkG.add(m);
        }
      });
    });
    ST.valves.forEach((v, i) => {
      if (!ST.pipes.some(p => p.id === v.pipe)) open.push('阀门' + (i + 1) + ' 未挂管');
    });
    if (!open.length) hint('检查通过：所有管端均已连接（红点会在下次编辑时消失）');
    else hint('发现 ' + open.length + ' 处断点：' + open.slice(0, 4).join('、') + (open.length > 4 ? ' …（详见场景红点）' : ''));
  }

  /* ---------------- 工具栏 ---------------- */
  function setMode(m) {
    // 切到别的工具就退出模型库放置状态
    if (ST.mode === 'lib' && m !== 'lib') libDisarm(true);
    if ((ST.mode === 'draw' || ST.mode === 'mark') && m !== ST.mode && ST.drawPts.length) finishDraw();
    if (ST.mode === 'measure' && m !== 'measure') clearMeasure();
    ST.mode = m;
    renderer.domElement.style.cursor = m === 'select' ? 'grab' : 'crosshair';
    ['select', 'draw', 'mark', 'valve', 'flange', 'device', 'measure'].forEach(k => {
      const mb = el('m_' + k);
      if (mb) mb.classList.toggle('on', k === m);
    });
    const chip = el('modeChip');
    if (chip) chip.textContent = { select: '选择', draw: '画管', mark: '标线', valve: '放阀', flange: '放法兰', device: '设备', measure: '测量' }[m] || m;
    if (window.__pfV4Mode) window.__pfV4Mode(m);
    const tips = {
      select: '选择模式：单击选中，拖动旋转（模型上也可旋转）；中键环绕、Shift+中键平移；折点带红 X / 绿 Y / 蓝 Z 三轴箭头，拖箭头沿单轴移动；选中设备同样是三轴箭头＋黄色方块（Y 轴＝抬高），拖方块沿地面移动、拖箭头单轴移动、拖平面方块双轴移动；Shift+拖端点箭头＝沿该轴新增一段管',
      draw: '画管模式：逐点点击即可转弯（90°吸附）；点主管起支管；双击或 Enter 结束；中键或 Alt+左键可旋转视角',
      mark: '画标线模式：沿地面逐点点击（90°吸附），双击或 Enter 结束；Backspace 退点；Esc 取消。选中标线后可拖折点 / 整体移动 / 双击插点',
      valve: '阀门模式：点击管道放置阀门；中键或 Alt+左键可旋转视角',
      flange: '法兰模式：点击管道放置成对法兰；中键或 Alt+左键可旋转视角',
      device: '设备模式：点击场地放置筒体/放空立管/程序化梯子；中键或 Alt+左键可旋转视角',
      measure: '测量模式：依次点两个点，显示水平距离、斜长与高差；中键或 Alt+左键可旋转视角'
    };
    hint(tips[m]);
    if (m !== 'select') { ST.sel = null; rebuild(); showProps(); }
  }
  ['select', 'draw', 'mark', 'valve', 'flange', 'device', 'measure'].forEach(k => {
    const mb = el('m_' + k);
    if (mb) mb.addEventListener('click', () => setMode(k));
  });

  el('dDN').addEventListener('change', e => {
    ST.defaults.dn = +e.target.value / 1000;
    const sel = el('dColor'); ST.defaults.color = sel.value;
  });
  el('dColor').addEventListener('change', e => { ST.defaults.color = e.target.value; });
  el('dY').addEventListener('change', e => { ST.defaults.y = +e.target.value; });
  el('dFl').addEventListener('change', e => { ST.defaults.fl = +e.target.value; });
  el('dSup').addEventListener('change', e => { ST.defaults.sup = +e.target.value; });
  el('dValveKind').addEventListener('change', e => {
    ST.valveKind = e.target.value;
    // 泥浆阀现场为红色涂装：选型时自动切到红色，仍可再手动改
    if (ST.valveKind === 'slurry' && el('dValveColor')) { ST.valveColor = 'red'; el('dValveColor').value = 'red'; }
  });
  el('dValveColor').addEventListener('change', e => { ST.valveColor = e.target.value; });
  el('dDeviceKind').addEventListener('change', e => { ST.deviceKind = e.target.value; });
  const bindLadderDefault = (id, key, get) => {
    const e = el(id);
    if (!e) return;
    e.addEventListener('change', () => { ST.defaults[key] = get ? get(e) : (e.type === 'checkbox' ? e.checked : e.value); });
  };
  bindLadderDefault('dLadderForm', 'ladderForm');
  bindLadderDefault('dLadderH', 'ladderH', e => Math.max(0.3, Math.min(12, +e.value || 1.6)));
  bindLadderDefault('dLadderSteps', 'ladderSteps', e => Math.max(2, Math.min(40, Math.round(+e.value || 5))));
  bindLadderDefault('dLadderW', 'ladderW', e => Math.max(0.4, Math.min(2.4, +e.value || 0.85)));
  bindLadderDefault('dLadderLen', 'ladderLen', e => Math.max(0.4, Math.min(30, +e.value || 2.8)));
  bindLadderDefault('dLadderRot', 'ladderRot', e => Math.max(-180, Math.min(180, +e.value || 0)));
  bindLadderDefault('dLadderTone', 'ladderTone');
  bindLadderDefault('dLadderRail', 'ladderRail', e => e.checked);
  bindLadderDefault('dLadderGuard', 'ladderGuard', e => e.checked);
  const ladderPresets = {
    ladderPresetVertical: { ladderForm: 'vertical', ladderH: 1.8, ladderSteps: 6, ladderLen: 1.5, ladderW: 0.66, ladderAngle: 66, ladderTone: 'yellow', ladderRail: true, ladderGuard: true },
    ladderPresetPlatform: { ladderForm: 'platform', ladderH: 1.6, ladderSteps: 5, ladderLen: 2.8, ladderTone: 'yellow', ladderRail: true, ladderGuard: true },
    ladderPresetRung: { ladderForm: 'rung', ladderH: 2.6, ladderSteps: 8, ladderLen: 1.6, ladderTone: 'steel', ladderRail: true, ladderGuard: false },
    ladderPresetSwitch: { ladderForm: 'switchback', ladderH: 3.0, ladderSteps: 10, ladderLen: 3.0, ladderTone: 'yellow', ladderRail: true, ladderGuard: true }
  };
  Object.keys(ladderPresets).forEach(id => {
    const btn = el(id);
    if (!btn) return;
    btn.addEventListener('click', () => {
      Object.assign(ST.defaults, ladderPresets[id]);
      ST.deviceKind = 'ladder';
      setVal('dDeviceKind', 'ladder');
      syncLadderDefaultUI();
      setMode('device');
      hint('梯子预设已选：点击地面放置');
    });
  });
  // 地面标线默认参数（红白相间 / 黄白相间）与进入画标线模式
  function syncMarkDefUI() {
    const tone = MARK_TONES[ST.defaults.markTone] ? ST.defaults.markTone : 'red';
    const r = el('mkRed'), y = el('mkYellow');
    if (r) r.classList.toggle('on', tone === 'red');
    if (y) y.classList.toggle('on', tone === 'yellow');
    const w = el('mkDefW'), sg = el('mkDefSeg');
    if (w && document.activeElement !== w) w.value = (+ST.defaults.markW || MARK_DEF.w).toFixed(2);
    if (sg && document.activeElement !== sg) sg.value = (+ST.defaults.markSeg || MARK_DEF.seg).toFixed(2);
  }
  const bindMarkTone = (id, tone) => {
    const b = el(id);
    if (!b) return;
    b.addEventListener('click', () => {
      ST.defaults.markTone = tone;
      syncMarkDefUI();
      setMode('mark');
      hint('画标线（' + MARK_TONES[tone].name + '）：点击地面起点（Shift 自由角度，双击或 Enter 结束）');
    });
  };
  bindMarkTone('mkRed', 'red');
  bindMarkTone('mkYellow', 'yellow');
  const mkDefWEl = el('mkDefW');
  if (mkDefWEl) mkDefWEl.addEventListener('change', e => {
    ST.defaults.markW = Math.max(0.05, Math.min(1.5, +e.target.value || MARK_DEF.w));
    syncMarkDefUI();
  });
  const mkDefSegEl = el('mkDefSeg');
  if (mkDefSegEl) mkDefSegEl.addEventListener('change', e => {
    ST.defaults.markSeg = Math.max(0.1, Math.min(5, +e.target.value || MARK_DEF.seg));
    syncMarkDefUI();
  });
  syncMarkDefUI();
  el('dDetail').addEventListener('change', e => {
    ST.detail = +e.target.value || 1;
    rebuild();
  });
  el('chkSnap').addEventListener('change', e => { ST.snap = e.target.checked; });
  const angSel = el('dAng');
  if (angSel) angSel.addEventListener('change', e => { ST.ang = +e.target.value; });
  const cs = el('camSpd');
  if (cs) cs.addEventListener('input', e => { cam.spd = +e.target.value; });
  function bind(id2, fn) { const b = el(id2); if (b) b.addEventListener('click', fn); }
  bind('vTop', () => { cam.phi = 0.06; cam.theta = 0.0; cam.radius = Math.max(37, cam.radius); hint('顶视'); applyCam(); });
  bind('vIso', () => { cam.phi = 0.92; cam.theta = 0.78; cam.radius = Math.max(21, cam.radius); hint('45° 视角'); applyCam(); });
  bind('vReset', () => { cam.target.set(1.5, 0.6, 2.0); cam.theta = 0.78; cam.phi = 0.95; cam.radius = 26; hint('视角已复位'); applyCam(); });
  bind('vFit', () => {
    const box = new T.Box3();
    if (world.children.length) box.expandByObject(world);
    if (modelsG.children.length) box.expandByObject(modelsG);
    if (box.isEmpty()) { hint('还没有构件'); return; }
    const c = box.getCenter(new T.Vector3()), sz = box.getSize(new T.Vector3());
    cam.target.set(c.x, Math.max(0.8, c.y), c.z);
    cam.radius = Math.max(sz.x, sz.z, 6) * 1.9 + sz.y * 0.35 + 8;
    hint('已对准全部构件'); applyCam();
  });
  bind('vSel', () => {
    if (!ST.sel) { hint('先在右侧场景里点选一个构件'); return; }
    if (ST.sel.type === 'pipe') {
      const p = ST.pipes.find(o => o.id === ST.sel.id); if (!p) return;
      let cx = 0, cz = 0; p.pts.forEach(q => { cx += q[0]; cz += q[2]; });
      cx /= p.pts.length; cz /= p.pts.length;
      cam.target.set(cx, 0.8, cz); cam.radius = Math.max(8, p._pl ? p._pl.total * 0.9 + 4 : 14);
    } else if (ST.sel.type === 'device') {
      const d = ST.devices.find(o => o.id === ST.sel.id); if (d) { cam.target.set(d.x, 0.8, d.z); cam.radius = 6.5; }
    } else if (ST.sel.type === 'flange') {
      const f = ST.flanges.find(o => o.id === ST.sel.id);
      const p = f && ST.pipes.find(o => o.id === f.pipe);
      if (p && p._pl) {
        const q = samplePath(p._pl, f.t * p._pl.total);
        cam.target.copy(q.p); cam.radius = 3.2;
      }
    } else if (ST.sel.type === 'model') {
      const md = ST.models.find(o => o.id === ST.sel.id);
      if (md && md.group) {
        const b = new T.Box3().setFromObject(md.group);
        if (!b.isEmpty()) {
          const c = b.getCenter(new T.Vector3()), s = b.getSize(new T.Vector3());
          cam.target.copy(c); cam.radius = Math.max(4, Math.max(s.x, s.y, s.z) * 1.5 + 2);
        }
      }
    } else if (ST.sel.type === 'mark') {
      const mk = ST.marks.find(o => o.id === ST.sel.id);
      if (mk && mk.pts.length) {
        let cx = 0, cz = 0, minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9;
        mk.pts.forEach(q => { cx += q[0]; cz += q[2]; minx = Math.min(minx, q[0]); maxx = Math.max(maxx, q[0]); minz = Math.min(minz, q[2]); maxz = Math.max(maxz, q[2]); });
        cx /= mk.pts.length; cz /= mk.pts.length;
        cam.target.set(cx, 0.4, cz);
        cam.radius = Math.max(5, Math.max(maxx - minx, maxz - minz) * 0.9 + 5);
      }
    }
    hint('已对准选中构件'); applyCam();
  });

  const keys = Object.create(null);
  window.addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
  let lastT = performance.now();
  function applyKeys() {
    const now = performance.now(), dt = Math.min(0.06, (now - lastT) / 1000); lastT = now;
    const spd = (cam.radius * 0.55 + 2) * dt * cam.spd;
    const fx = -Math.sin(cam.theta), fz = -Math.cos(cam.theta);
    const rx = Math.cos(cam.theta), rz = -Math.sin(cam.theta);
    let dx = 0, dz = 0, dth = 0;
    if (keys['w'] || keys['arrowup']) { dx += fx; dz += fz; }
    if (keys['s'] || keys['arrowdown']) { dx -= fx; dz -= fz; }
    if (keys['a'] || keys['arrowleft']) { dx -= rx; dz -= rz; }
    if (keys['d'] || keys['arrowright']) { dx += rx; dz += rz; }
    if (keys['q']) dth -= 1;
    if (keys['e']) dth += 1;
    if (dx || dz) { cam.target.x += dx * spd; cam.target.z += dz * spd; }
    if (dth) cam.theta += dth * dt * 1.7 * cam.spd;
    if (keys['r']) cam.radius = Math.max(cam.minRadius != null ? cam.minRadius : 2.2, cam.radius - cam.radius * dt * 2.2);
    if (keys['f']) cam.radius = Math.min(cam.maxRadius != null ? cam.maxRadius : 180, cam.radius + cam.radius * dt * 2.2);
    if (dx || dz || dth || keys['r'] || keys['f']) applyCam();
  }

  function duplicateSel() {
    if (!ST.sel) { hint('先选择一个构件再复制'); return; }
    if (ST.sel.type === 'model') {
      const src = ST.models.find(o => o.id === ST.sel.id);
      // 模型库构件是程序化生成的，可以直接重建一份；FBX 没有源文件句柄，只能重新导入
      if (!src || !src.lib) { hint('FBX 模型不支持复制，请重新导入或隐藏后再导出一份'); return; }
      pushUndo();
      const nm = libAddModel(src.lib, { x: src.group.position.x + 1, z: src.group.position.z + 1, undo: false });
      if (!nm) { hint('复制失败'); return; }
      nm.rotX = src.rotX; nm.rotY = src.rotY; nm.rotZ = src.rotZ;
      nm.scale = src.scale;
      nm.doubleSide = src.doubleSide;
      nm.matTune = src.matTune ? JSON.parse(JSON.stringify(src.matTune)) : null;
      fbxApplyTransform(nm); fbxApplyFlags(nm); fbxApplyMatTune(nm);
      refreshList(); updateSelBox(); scheduleAutosave();
      setSel({ type: 'model', id: nm.id });
      hint('已复制「' + nm.name + '」（Ctrl+D）');
      return;
    }
    pushUndo();
    const off = 1;
    if (ST.sel.type === 'pipe') {
      const p = ST.pipes.find(o => o.id === ST.sel.id);
      if (!p) return;
      const np = Object.assign({}, p, { id: nid(), pts: p.pts.map(q => [q[0] + off, q[1], q[2] + off]) });
      ST.pipes.push(np);
      ST.sel = { type: 'pipe', id: np.id };
    } else if (ST.sel.type === 'valve') {
      const v = ST.valves.find(o => o.id === ST.sel.id);
      if (!v) return;
      const nv = Object.assign({}, v, { id: nid(), t: Math.min(0.95, v.t + 0.06) });
      ST.valves.push(nv);
      ST.sel = { type: 'valve', id: nv.id };
    } else if (ST.sel.type === 'flange') {
      const f = ST.flanges.find(o => o.id === ST.sel.id);
      if (!f) return;
      const nf = Object.assign({}, f, { id: nid(), t: Math.min(0.96, f.t + 0.06) });
      ST.flanges.push(nf);
      ST.sel = { type: 'flange', id: nf.id };
    } else if (ST.sel.type === 'mark') {
      const mk = ST.marks.find(o => o.id === ST.sel.id);
      if (!mk) return;
      const nmk = { id: nid(), pts: mk.pts.map(q => [q[0] + off, q[1], q[2] + off]), tone: mk.tone, w: mk.w, seg: mk.seg };
      ST.marks.push(nmk);
      ST.sel = { type: 'mark', id: nmk.id };
    } else {
      const d = ST.devices.find(o => o.id === ST.sel.id);
      if (!d) return;
      const nd = Object.assign({}, d, { id: nid(), x: d.x + off, z: d.z + off });
      ST.devices.push(nd);
      ST.sel = { type: 'device', id: nd.id };
    }
    rebuild(); showProps();
    hint('已复制选中构件（Ctrl+D）');
  }

  window.addEventListener('keydown', e => {
    if (VIEWER) {
      // 焦点进入三维 iframe 后父页收不到按键：把导航/全屏快捷键转发给宿主统一处理
      var vk = e.key;
      if (vk === 'Escape' || vk === 'ArrowLeft' || vk === 'ArrowRight' || vk === 'f' || vk === 'F') {
        e.preventDefault();
        try { pfReply({ type: 'pf-key', key: vk }); } catch (err) {}
      }
      return;
    }
    // 画管模式下回车始终结束绘制，即使焦点还停在管径/颜色等下拉框里
    if (e.key === 'Enter' && (ST.mode === 'draw' || ST.mode === 'mark')) {
      e.preventDefault();
      finishDraw();
      return;
    }
    const tag = (e.target && e.target.tagName) ? e.target.tagName : '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
      if (k === 'y') { e.preventDefault(); doRedo(); return; }
      if (k === 'd') { e.preventDefault(); duplicateSel(); return; }
      if (k === 's') { e.preventDefault(); saveAuto(); hint('已保存到本机（浏览器）'); return; }
    }
    // 框显快捷键（Blender 惯例）：Home 全览、小键盘 . / Shift+F 对准选中
    if (e.key === 'Home') { e.preventDefault(); el('vFit').click(); return; }
    if (e.code === 'NumpadDecimal') { e.preventDefault(); el('vSel').click(); return; }
    if (e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); el('vSel').click(); return; }
    keys[e.key.toLowerCase()] = true;
    if (e.key === 'Enter' && (ST.mode === 'draw' || ST.mode === 'mark')) finishDraw();
    if (e.key === '?') { setHelp(true); return; }
    if (e.key === 'Escape') {
      if (ST.mode === 'lib') { libDisarm(); return; }
      if (el('libMgr') && el('libMgr').classList.contains('on')) { libCloseMgr(); return; }
      if (ST.matPick) {
        ST.matPick = false;
        renderer.domElement.style.cursor = ST.mode === 'select' ? 'grab' : 'crosshair';
        showProps();
        hint('已取消吸管');
        return;
      }
      if (down) { cancelDrag(); return; }
      if (ST.mode === 'measure' && ST.measurePts.length) { clearMeasure(); hint('已清除测量'); return; }
      if (ST.drawPts.length) { ST.drawPts = []; clearPreview(); rebuild(); hint('已取消当前绘制'); }
      else if (el('help').classList.contains('on')) setHelp(false);
      else if (window.__pfV4InspectorEsc && window.__pfV4InspectorEsc()) return;
      else if (ST.sel) { ST.sel = null; rebuild(); showProps(); hint('已取消选择'); }
    }
    // 画管过程中退点
    if ((e.key === 'Delete' || e.key === 'Backspace') && (ST.mode === 'draw' || ST.mode === 'mark') && ST.drawPts.length) {
      e.preventDefault();
      ST.drawPts.pop();
      clearPreview();
      updatePreview();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (down) return;
      if (ST.sel) {
        e.preventDefault();
        if (ST.sel.type === 'model') {
          const md = ST.models.find(o => o.id === ST.sel.id);
          if (md) fbxDelete(md);
          return;
        }
        pushUndo();
        if (ST.sel.type === 'pipe') { ST.pipes = ST.pipes.filter(o => o.id !== ST.sel.id); ST.valves = ST.valves.filter(o => o.pipe !== ST.sel.id); ST.flanges = ST.flanges.filter(o => o.pipe !== ST.sel.id); }
        if (ST.sel.type === 'valve') ST.valves = ST.valves.filter(o => o.id !== ST.sel.id);
        if (ST.sel.type === 'flange') ST.flanges = ST.flanges.filter(o => o.id !== ST.sel.id);
        if (ST.sel.type === 'mark') ST.marks = ST.marks.filter(o => o.id !== ST.sel.id);
        if (ST.sel.type === 'device') ST.devices = ST.devices.filter(o => o.id !== ST.sel.id);
        ST.sel = null; rebuild(); showProps();
        hint('已删除选中构件（Ctrl+Z 撤销）');
      }
    }
    if (e.key === '1') setMode('select');
    if (e.key === '2') setMode('draw');
    if (e.key === '3') setMode('valve');
    if (e.key === '4') setMode('device');
    if (e.key === '5') setMode('measure');
    if (e.key === '6') setMode('flange');
    if (e.key === '7') setMode('mark');
  });

  /* ---------------- 存盘 / 导出 ---------------- */
  function download(name, text) {
    const a = document.createElement('a');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function stateObj() {
    return {
      pipes: ST.pipes.map(p => ({
        id: p.id, pts: p.pts.map(q => [q[0], q[1], q[2]]),
        dn: p.dn, y: p.y, bend: p.bend, fl: p.fl, sup: p.sup, color: p.color, jf: !!p.jf,
        capS: p.capS || 'flat', capE: p.capE || 'flat'
      })),
      valves: ST.valves.map(v => ({ id: v.id, pipe: v.pipe, t: v.t, kind: v.kind, color: v.color,
        len: v.len, bodyK: v.bodyK, neckK: v.neckK, wheelK: v.wheelK, opRot: v.opRot,
        opPitch: v.opPitch, spokes: v.spokes, flOD: v.flOD, boltN: v.boltN, wheelColor: v.wheelColor })),
      flanges: ST.flanges.map(f => ({ id: f.id, pipe: f.pipe, t: f.t, kind: f.kind || 'pair', color: f.color || 'auto' })),
      marks: ST.marks.map(mk => ({
        id: mk.id, pts: mk.pts.map(q => [q[0], q[1], q[2]]),
        tone: MARK_TONES[mk.tone] ? mk.tone : 'red',
        w: +mk.w || MARK_DEF.w, seg: +mk.seg || MARK_DEF.seg
      })),
      devices: ST.devices.map(d => ({ id: d.id, kind: d.kind, x: d.x, z: d.z, y: +d.y || 0, dn: d.dn, h: d.h,
        // 梯子写实际生效的占地进深，避免未初始化时存成 0
        len: d.kind === 'ladder' ? +ladderDims(d).len.toFixed(3) : d.len, ladder: !!d.ladder, tag: d.tag || '', yellow: !!d.yellow,
        form: d.form || 'platform', steps: d.steps || 5, w: d.w || 0.85, rot: d.rot || 0,
        tone: d.tone || 'yellow', rail: d.rail !== false, guard: d.guard !== false, angle: d.angle || 62,
        hideStair: !!d.hideStair, hideSide: !!d.hideSide, hideTail: !!d.hideTail, tailStair: !!d.tailStair,
        baseH: d.baseH == null ? null : +d.baseH,
        endCap: d.endCap || 'right',
        capType: d.capType === 'lockring' ? 'lockring' : 'clamp',
        nozzles: (d.nozzles || []).map(n => ({ id: n.id, mode: n.mode || 'side', ang: +n.ang || 0,
          hy: n.hy == null ? 0.5 : +n.hy, dn: +n.dn || 0.1, len: +n.len || 0.28, blind: !!n.blind })) })),
      // 外部模型只保存摆放参数；原始 FBX/贴图在本机 IndexedDB，刷新后可恢复
      models: ST.models.length ? ST.models.map(fbxSnapshot) : (ST.modelMeta || []).slice()
    };
  }
  function serialize() {
    return JSON.stringify(Object.assign({ v: 3, ui: uiState() }, stateObj()), null, 1);
  }
  function bumpUid() {
    let mx = 0;
    ST.pipes.concat(ST.valves, ST.flanges, ST.marks, ST.devices).forEach(o => {
      const n = parseInt(String(o.id || '').replace(/^o/, ''), 10);
      if (n > mx) mx = n;
    });
    ST.devices.forEach(d => (d.nozzles || []).forEach(nz => {
      const n = parseInt(String(nz.id || '').replace(/^o/, ''), 10);
      if (n > mx) mx = n;
    }));
    ST.models.forEach(m => {
      const n = parseInt(String(m.id || '').replace(/^o/, ''), 10);
      if (n > mx) mx = n;
    });
    uid = Math.max(uid, mx + 1);
  }
  // 存档字段校验：非法值回落到默认值并限制在合理区间，避免 NaN/负值进入场景
  const numIn = (v, def, min, max) => {
    const n = +v;
    if (!Number.isFinite(n)) return def;
    return Math.max(min, Math.min(max, n));
  };
  function applyState(o) {
    const keepSel = ST.sel;
    ST.pipes = (o.pipes || []).filter(p => p && typeof p === 'object').map(p => {
      const yy = numIn(p.y, 0.62, -10, 60);
      return {
        id: p.id || nid(),
        pts: (p.pts || []).map(q => {
          const src = q.length >= 3 ? [q[0], q[1], q[2]] : [q[0], yy, q[1]];
          const v = src.map(Number);
          return v.every(Number.isFinite) ? v : null;
        }).filter(Boolean),
        dn: numIn(p.dn, 0.4, 0.02, 3), y: yy,
        bend: numIn(p.bend, 1.6, 0.8, 4),
        fl: numIn(p.fl, 3, 0, 500),
        sup: numIn(p.sup, 3, 0, 500),
        color: p.color || 'yellow',
        jf: !!p.jf,
        capS: p.capS === 'round' ? 'round' : 'flat',
        capE: p.capE === 'round' ? 'round' : 'flat'
      };
    }).filter(p => p.pts.length >= 2);
    ST.valves = (o.valves || []).filter(v => v && typeof v === 'object').map(v => ({
      id: v.id || nid(), pipe: v.pipe, t: numIn(v.t, 0.5, 0.02, 0.98),
      kind: v.kind || 'auto', color: v.color || '',
      len: numIn(v.len, 1, 0.4, 2.5), bodyK: numIn(v.bodyK, 1, 0.4, 2.5),
      neckK: numIn(v.neckK, 1, 0.2, 3.5), wheelK: numIn(v.wheelK, 1, 0.3, 2.5),
      opRot: numIn(v.opRot, 0, -180, 360),
      opPitch: numIn(v.opPitch, 0, -90, 90),
      spokes: v.spokes == null ? (v.kind === 'plug' ? 4 : 5) : numIn(v.spokes, 5, 3, 12),
      flOD: numIn(v.flOD, 1, 0.7, 1.5),
      boltN: v.boltN == null ? (v.kind === 'plug' ? 20 : 12) : numIn(v.boltN, 12, 0, 24),
      wheelColor: typeof v.wheelColor === 'string' ? v.wheelColor : ''
    }));
    ST.flanges = (o.flanges || []).filter(f => f && typeof f === 'object').map(f => ({
      id: f.id || nid(), pipe: f.pipe, t: numIn(f.t, 0.5, 0.02, 0.98),
      kind: f.kind === 'single' ? 'single' : 'pair', color: f.color || 'auto'
    })).filter(f => ST.pipes.some(p => p.id === f.pipe));
    ST.marks = (o.marks || []).filter(mk => mk && typeof mk === 'object').map(mk => ({
      id: mk.id || nid(),
      pts: (mk.pts || []).map(q => {
        const v = [Number(q[0]), Number(q[1]), Number(q[2])];
        return v.every(Number.isFinite) ? v : null;
      }).filter(Boolean),
      tone: MARK_TONES[mk.tone] ? mk.tone : 'red',
      w: numIn(mk.w, MARK_DEF.w, 0.05, 1.5),
      seg: numIn(mk.seg, MARK_DEF.seg, 0.1, 5)
    })).filter(mk => mk.pts.length >= 2);
    ST.devices = (o.devices || []).filter(d => d && typeof d === 'object').map(d => {
      const kind = d.kind || 'vesselV';
      const dev = {
        id: d.id || nid(), kind: kind,
        x: numIn(d.x, 0, -1e4, 1e4), z: numIn(d.z, 0, -1e4, 1e4),
        y: numIn(d.y, 0, 0, 60),
        dn: numIn(d.dn, 0.7, 0.1, 8), h: numIn(d.h, 2.4, 0.2, 40),
        // 梯子的 len 是占地进深；罐体是筒体长度。缺省时梯子先记 0，下面按老规则补算
        len: kind === 'ladder' ? numIn(d.len, 0, 0, 30) : numIn(d.len, 2.8, 0.2, 40),
        ladder: !!d.ladder, tag: String(d.tag == null ? '' : d.tag), yellow: !!d.yellow,
        form: d.form === 'rung' || d.form === 'switchback' || d.form === 'vertical' ? d.form : 'platform',
        steps: numIn(d.steps, 5, 2, 40), w: numIn(d.w, 0.85, 0.4, 2.4),
        rot: numIn(d.rot, 0, -180, 180),
        tone: d.tone === 'wood' || d.tone === 'steel' ? d.tone : 'yellow',
        rail: d.rail !== false, guard: d.guard !== false, angle: numIn(d.angle, 62, 35, 80),
        hideStair: !!d.hideStair, hideSide: !!d.hideSide, hideTail: !!d.hideTail, tailStair: !!d.tailStair,
        baseH: d.baseH == null || !Number.isFinite(+d.baseH) ? null : numIn(d.baseH, 0.62, 0.15, 2),
        endCap: ['none', 'left', 'right', 'both'].indexOf(d.endCap) >= 0 ? d.endCap : 'right',
        capType: d.capType === 'lockring' ? 'lockring' : 'clamp',
        nozzles: (d.nozzles || []).map(n => ({ id: n.id || nid(), mode: n.mode || 'side',
          ang: numIn(n.ang, 0, 0, 359), hy: numIn(n.hy, 0.5, 0.08, 0.92), dn: numIn(n.dn, 0.1, 0.02, 0.9),
          len: numIn(n.len, 0.28, 0.06, 0.8), blind: !!n.blind }))
      };
      // 旧存档里梯子没有 len：按当时的推导固化一次，之后改高度就不再牵动进深
      if (dev.kind === 'ladder' && !(dev.len > 0.15)) dev.len = ladderDims(dev).len;
      return dev;
    });
    // 外部模型：以本次存档的元数据为准，先移除不在存档里的旧模型，避免载入后残留
    const modelIds = new Set((o.models || []).map(m => m && m.id).filter(Boolean));
    ST.models.slice().forEach(md => {
      if (modelIds.has(md.id)) return;
      if (md.group) { modelsG.remove(md.group); fbxDisposeGroup(md); }
      if (ST.sel && ST.sel.id === md.id) ST.sel = null;
    });
    ST.models = ST.models.filter(md => modelIds.has(md.id));
    // 已有实体的沿用摆放参数；只有元数据时留给异步恢复
    ST.modelMeta = (o.models || []).slice();
    // 模型库构件是程序化生成的，撤销/重做可以直接同步重建，不用等异步缓存
    ST.modelMeta.forEach(meta => {
      if (!meta || !meta.lib) return;
      if (ST.models.some(m => m.id === meta.id)) return;
      const md = libBuildFromMeta(meta);
      if (md && meta.visible === false) { md.group.visible = false; md.visible = false; }
    });
    ST.modelMeta.forEach(meta => {
      const md = ST.models.find(m => m.id === meta.id);
      if (!md) return;
      md.rotX = +meta.rotX || 0;
      md.rotY = +meta.rotY || 0;
      md.rotZ = +meta.rotZ || 0;
      md.scale = +meta.scale || 1;
      md.up = meta.up === 'Y' ? 'Y' : 'Z';
      md.visible = meta.visible !== false;
      md.doubleSide = meta.doubleSide !== false;
      md.castShadow = meta.castShadow !== false;
      if (md.group) {
        md.group.position.set(+meta.x || 0, +meta.y || 0, +meta.z || 0);
        md.group.visible = md.visible;
        fbxApplyTransform(md); fbxApplyFlags(md);
      }
    });
    // 撤销后尽量保留选中项
    if (keepSel) {
      const arr = keepSel.type === 'pipe' ? ST.pipes : keepSel.type === 'valve' ? ST.valves : keepSel.type === 'flange' ? ST.flanges : keepSel.type === 'mark' ? ST.marks : keepSel.type === 'device' ? ST.devices : ST.models;
      ST.sel = arr.some(x => x.id === keepSel.id) ? keepSel : null;
    } else {
      ST.sel = null;
    }
    bumpUid();
    rebuild(); showProps();
  }
  function loadJSON(text, undoable) {
    let o;
    try { o = JSON.parse(text); }
    catch (err) { hint('JSON 解析失败：' + err.message); return false; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) { hint('JSON 解析失败：内容不是项目对象'); return false; }
    // 先留存载入前状态：只有应用成功才写入撤销栈，失败可原样回滚
    const before = JSON.stringify(stateObj());
    try {
      applyState(o);
      if (o.ui) applyUI(o.ui);
      if (o.models && o.models.length) fbxRestoreModels(o.models);
      if (undoable !== false) {
        if (undoStack[undoStack.length - 1] !== before) {
          undoStack.push(before);
          if (undoStack.length > 80) undoStack.shift();
        }
        redoStack.length = 0;
      }
      hint('已载入 ' + ST.pipes.length + ' 段管');
      return true;
    } catch (err) {
      try { applyState(JSON.parse(before)); } catch (e2) { console.warn('载入回滚失败', e2); }
      hint('载入失败（文件格式异常）：' + err.message);
      return false;
    }
  }

  /* 撤销 / 重做 */
  const undoStack = [], redoStack = [];
  function pushUndo() {
    const s = JSON.stringify(stateObj());
    if (undoStack[undoStack.length - 1] === s) return false;
    undoStack.push(s);
    if (undoStack.length > 80) undoStack.shift();
    redoStack.length = 0;
    return true;
  }
  function doUndo() {
    if (!undoStack.length) { hint('没有可撤销的操作'); return; }
    redoStack.push(JSON.stringify(stateObj()));
    applyState(JSON.parse(undoStack.pop()));
    hint('已撤销');
  }
  function doRedo() {
    if (!redoStack.length) { hint('没有可重做的操作'); return; }
    undoStack.push(JSON.stringify(stateObj()));
    applyState(JSON.parse(redoStack.pop()));
    hint('已重做');
  }
  el('btnUndo').onclick = doUndo;
  el('btnRedo').onclick = doRedo;
  function setHelp(on) { el('help').classList.toggle('on', !!on); }
  el('btnHelp').onclick = () => setHelp(true);
  el('helpClose').onclick = () => setHelp(false);
  el('help').addEventListener('pointerdown', e => { if (e.target === el('help')) setHelp(false); });

  /* 通用模型库：界面绑定 */
  if (el('btnLib')) el('btnLib').onclick = libOpenMgr;
  if (el('libClose')) el('libClose').onclick = libCloseMgr;
  if (el('libMgr')) el('libMgr').addEventListener('pointerdown', e => { if (e.target === el('libMgr')) libCloseMgr(); });
  if (el('libSearch')) el('libSearch').addEventListener('input', () => libRenderGrid());

  /* 站点项目管理：界面绑定 */
  function setProjMgr(on) { el('projMgr').classList.toggle('on', !!on); if (on) renderProjUI(); }
  function openProjMgr() { setProjMgr(true); }
  if (el('btnProjMgr')) el('btnProjMgr').onclick = openProjMgr;
  if (el('btnProjMgr2')) el('btnProjMgr2').onclick = openProjMgr;
  if (el('projClose')) el('projClose').onclick = () => setProjMgr(false);
  if (el('projMgr')) el('projMgr').addEventListener('pointerdown', e => { if (e.target === el('projMgr')) setProjMgr(false); });
  if (el('projNew')) el('projNew').onclick = () => {
    const name = prompt('新站点名称：', '新站点 ' + (PROJ.list().length + 1));
    if (name && name.trim()) projCreate(name.trim(), false);
  };
  if (el('projCopy')) el('projCopy').onclick = () => {
    const cur = PROJ.meta();
    if (!cur) { hint('请先建一个站点'); return; }
    const name = prompt('复制为新站点：', cur.name + ' 副本');
    if (name && name.trim()) projCreate(name.trim(), true);
  };
  if (el('projExport')) el('projExport').onclick = () => projExport();
  if (el('btnPublish')) el('btnPublish').onclick = () => { publishStation(); };
  if (el('btnPubDir')) el('btnPubDir').onclick = () => { pickPubDir(); };
  if (el('pubStation')) el('pubStation').addEventListener('change', () => {
    // 「所属站场」= 这个项目对应展示端的哪个站场；切换后自动保存并同步到 展示端目录/Content/<站编号>.pkg
    const cur = PROJ.meta();
    if (cur) {
      PROJ.bind(cur.id, el('pubStation').value || '');
      scheduleAutosave();
      const s = pubStations().find(x => x.id === el('pubStation').value);
      hint(el('pubStation').value ? ('项目「' + cur.name + '」已归属站场「' + (s ? s.name : el('pubStation').value) + '」' + (PUB_DIR ? '，正在同步到 Content/' + pubStationCode(el('pubStation').value) + '.pkg' : '')) : '已取消关联站场');
    }
    renderPubUI();
  });
  if (el('projImportFile')) el('projImportFile').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => projImport(rd.result);
    rd.readAsText(f);
    e.target.value = '';
  });
  if (el('projList')) el('projList').addEventListener('click', e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const item = btn.closest('.proj-item');
    if (!item) return;
    const id = item.getAttribute('data-id');
    const act = btn.getAttribute('data-act');
    if (act === 'open') { if (confirm('切换到该站点？当前站点会自动保存。')) { projSwitch(id); renderProjUI(); } }
    else if (act === 'bind') {
      const m = PROJ.meta(id);
      const list = (window.GAS_DATA && GAS_DATA.stations ? GAS_DATA.stations : [])
        .map(s => s.id + '=' + s.name).join(', ');
      const a = prompt('关联到哪个可视化站点？\n可选：' + list + '\n留空取消关联，取消按钮关闭。',
        m && m.station ? m.station : '');
      if (a !== null) {
        PROJ.bind(id, a.trim());
        renderProjUI();
        hint(a.trim() ? '已关联到可视化站点 ' + a.trim() : '已取消站点关联');
      }
    }
    else if (act === 'rename') {
      const m = PROJ.meta(id);
      const name = prompt('站点名称：', m ? m.name : '');
      if (name && name.trim()) projRename(id, name.trim());
    }
    else if (act === 'dup') projDuplicate(id);
    else if (act === 'export') projExport(id);
    else if (act === 'del') projDelete(id).then(renderProjUI);
  });
  el('btnSave').onclick = () => {
    try {
      localStorage.setItem(SAVE_KEY, serialize());
      const ok = projSaveCurrent();
      hint(ok ? '当前站点已保存到本机' : '已保存到本机（浏览器）');
    } catch (e) { hint('保存失败：' + e.message); }
  };
  el('btnLoadLocal').onclick = () => {
    const pack = projRead(PROJ.current());
    if (pack) {
      if (confirm('放弃未保存的改动，恢复当前站点的存档？')) {
        projApply(PROJ.current(), pack);
        renderProjUI();
      }
      return;
    }
    const t = localStorage.getItem(SAVE_KEY) || localStorage.getItem(AUTO_KEY);
    if (t) projImport(t); else hint('还没有本机存档');
  };
  el('btnExport').onclick = () => downloadData('管网站.json', serialize(), 'application/json');
  el('fileImp').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => loadJSON(rd.result);
    rd.readAsText(f);
    e.target.value = '';
  });
  el('btnClear').onclick = () => {
    if (!confirm('清空所有构件和已导入的 FBX 模型？')) return;
    pushUndo();
    ST.pipes = []; ST.valves = []; ST.flanges = []; ST.marks = []; ST.devices = []; ST.sel = null;
    clearMeasure(); clearGroup(checkG);
    fbxClearAll();
    rebuild(); showProps(); switchTab('tabBuild');
  };
  if (el('btnDemo')) el('btnDemo').onclick = () => {
    if (!confirm('载入参考站场会替换当前模型，继续？')) return;
    pushUndo();
    ST.pipes = []; ST.valves = []; ST.flanges = []; ST.marks = []; ST.devices = []; ST.sel = null;
    clearMeasure(); clearGroup(checkG);
    demo();
    switchTab('tabList');
    hint('已载入航拍参考站场：北侧长输汇管 / 东北计量调压 / 中部阀组 / 西侧收发球 / 南侧球筒排 / 东南分离器');
  };
  if (el('btnBOM')) el('btnBOM').onclick = exportBOM;
  if (el('btnGLB')) el('btnGLB').onclick = exportGLB;
  if (el('btnDXF')) el('btnDXF').onclick = exportDXF;
  if (el('btnPNG')) el('btnPNG').onclick = exportPNG;
  if (el('btnCheck')) el('btnCheck').onclick = checkConnections;

  el('btnOBJ').onclick = () => {
    if (!world.children.length && !modelsG.children.length) { hint('还没有构件可导出'); return; }
    const lines = ['# PipeForge OBJ export', '# units: meters, Y-up'];
    let off = 1, parts = 0;
    const v = new T.Vector3();
    world.updateMatrixWorld(true);
    modelsG.updateMatrixWorld(true);
    world.children.concat(modelsG.children).forEach((grp, gi) => {
      const gname = grp.name || ('Part' + (gi + 1));
      let head = false;
      grp.traverse(o => {
        if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
        if (!head) { lines.push('o ' + gname); head = true; parts++; }
        const g = o.geometry, pos = g.attributes.position;
        lines.push('g ' + gname + '_' + (o.name || 'mesh'));
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
          lines.push('v ' + v.x.toFixed(4) + ' ' + v.y.toFixed(4) + ' ' + v.z.toFixed(4));
        }
        if (g.index) {
          for (let i = 0; i < g.index.count; i += 3) {
            lines.push('f ' + (g.index.getX(i) + off) + ' ' + (g.index.getX(i + 1) + off) + ' ' + (g.index.getX(i + 2) + off));
          }
        } else {
          for (let i = 0; i < pos.count; i += 3) lines.push('f ' + (i + off) + ' ' + (i + 1 + off) + ' ' + (i + 2 + off));
        }
        off += pos.count;
      });
    });
    downloadData('管网站.obj', lines.join('\n'), 'text/plain');
    hint('OBJ 已导出：' + parts + ' 个构件');
  };

  /* 底图 */
  // GeoTIFF：投影坐标系（GeoKey 1024=1，单位米）时按像素比例换算实际宽度
  // 依据 GeoTIFF 标签换算真实地面尺寸：mpp = 每像素地面米数，aspect = 真实高宽比
  function tifGeo(ifd) {
    const sc = ifd.t33550 || ifd[33550], gk = ifd.t34735 || ifd[34735];
    const tp = ifd.t33922 || ifd[33922];
    const none = { mpp: 0, aspect: 0 };
    if (!sc || !gk || sc.length < 2) return none;
    let model = 0, epsg = 0, unit = 0;
    for (let i = 4; i + 3 < gk.length; i += 4) {
      if (gk[i] === 1024) model = gk[i + 3];
      else if (gk[i] === 3072) epsg = gk[i + 3];
      else if (gk[i] === 2048 && !epsg) epsg = gk[i + 3];
      else if (gk[i] === 3076) unit = gk[i + 3];
    }
    const sx = Math.abs(+sc[0]) || 0, sy = Math.abs(+sc[1]) || sx;
    if (!(sx > 0)) return none;
    const y0 = tp ? +tp[4] : 0;
    if (model === 1) {
      // 投影坐标：Web 墨卡托的投影米需按纬度折算成地面米
      if (epsg === 3857 || epsg === 900913 || epsg === 102100) {
        const R = 20037508.342789244;
        const lat = 180 / Math.PI * (2 * Math.atan(Math.exp(y0 / R * Math.PI)) - Math.PI / 2);
        return { mpp: sx * Math.cos(lat * Math.PI / 180), aspect: sy / sx };
      }
      const u = unit === 9002 ? 0.3048 : unit === 9003 ? 0.3048006096 : 1;
      return { mpp: sx * u, aspect: sy / sx };
    }
    if (model === 2) {
      // 经纬度坐标：按中心纬度把经纬度差换算为地面米（经度缩短、纬度拉长）
      const lat = Math.abs(y0) <= 90 ? y0 : 0;
      const rad = lat * Math.PI / 180;
      const perLon = 111319.49 * Math.cos(rad);
      const perLat = 111132.92 - 559.82 * Math.cos(2 * rad) + 1.175 * Math.cos(4 * rad);
      return { mpp: sx * perLon, aspect: (sy * perLat) / (sx * perLon) };
    }
    return none;
  }
  function bgSet(src, pxW, pxH, totalMeters, name, aspect) {
    if (ST.bg) {
      bgG.remove(ST.bg);
      ST.bg.geometry.dispose();
      if (ST.bg.material.map) ST.bg.material.map.dispose();
      ST.bg.material.dispose();
    }
    const tex = new T.Texture(src);
    tex.needsUpdate = true;
    if (T.sRGBEncoding) tex.encoding = T.sRGBEncoding;
    ST.bgAspect = aspect > 0 ? aspect : pxH / pxW;
    const auto = totalMeters > 0.5 && isFinite(totalMeters);
    if (auto) {
      ST.bgW = Math.round(totalMeters * 100) / 100;
      setVal('bgW', ST.bgW);
    } else {
      ST.bgW = Math.max(1, +el('bgW').value || 30);
    }
    // 每次载入都回到操作原点，避免沿用上一张图的偏移
    ST.bgX = 0; ST.bgZ = 0;
    setVal('bgX', 0); setVal('bgZ', 0);
    const mesh = new T.Mesh(new T.PlaneGeometry(1, 1),
      new T.MeshBasicMaterial({ map: tex, transparent: true, opacity: +el('bgO').value, depthWrite: false }));
    mesh.renderOrder = -1;
    mesh.rotation.x = -PI / 2;
    mesh.position.set(0, 0, 0);
    ST.bg = mesh;
    bgG.add(mesh);
    applyBG();
    hint('底图「' + name + '」已载入：' + pxW + '×' + pxH + ' px · 宽度 ' + ST.bgW + ' m' +
      (auto ? '（按 GeoTIFF 比例自动换算）' : '') + '；可用旋转/偏移与实测图对齐');
  }
  // 解码结果按目标尺寸直接缩放，避免全尺寸中间画布与多余像素拷贝
  function tifCanvas(rgba, w, h, maxSide, cb) {
    const k = Math.min(1, maxSide / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
    const cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch;
    const c = cv.getContext('2d');
    c.imageSmoothingQuality = 'high';
    const data = (rgba instanceof Uint8ClampedArray) ? rgba
      : new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    const id = new ImageData(data, w, h);
    if (cw === w && ch === h) { c.putImageData(id, 0, 0); cb(cv); return; }
    const fallback = () => {
      const raw = document.createElement('canvas');
      raw.width = w; raw.height = h;
      raw.getContext('2d').putImageData(id, 0, 0);
      c.drawImage(raw, 0, 0, cw, ch);
      cb(cv);
    };
    if (typeof createImageBitmap === 'function') {
      try {
        createImageBitmap(id, { resizeWidth: cw, resizeHeight: ch, resizeQuality: 'high' })
          .then(bm => { c.drawImage(bm, 0, 0, cw, ch); if (bm.close) bm.close(); cb(cv); })
          .catch(fallback);
        return;
      } catch (e) { /* 走兜底 */ }
    }
    fallback();
  }
  function loadTIFFBG(f) {
    const fr = new FileReader();
    fr.onload = () => {
      try {
        if (typeof UTIF === 'undefined') throw new Error('TIFF 解码器未加载');
        const ab = fr.result;
        const ifds = UTIF.decode(ab);
        if (!ifds || !ifds.length) throw new Error('TIF 中没有图像页');
        const ifd = ifds[0];
        UTIF.decodeImage(ab, ifd);
        const rgba = UTIF.toRGBA8(ifd);
        const w = ifd.width || 0, h = ifd.height || 0;
        if (!(w > 0 && h > 0)) throw new Error('图像尺寸无效');
        const geo = tifGeo(ifd);
        // 超大图缩到最长边 4096，避免超出显卡纹理上限
        tifCanvas(rgba, w, h, 4096, cv => bgSet(cv, w, h, geo.mpp * w, f.name, geo.aspect));
      } catch (err) {
        hint('TIF 解析失败：' + (err && err.message ? err.message : err) + '；可另存为 PNG 后导入');
      }
    };
    fr.onerror = () => hint('文件读取失败');
    fr.readAsArrayBuffer(f);
  }
  el('fileBG').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    e.target.value = '';
    if (/\.tiff?$/i.test(f.name) || f.type === 'image/tiff') { loadTIFFBG(f); return; }
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      bgSet(img, img.width, img.height, 0, f.name);
    };
    img.onerror = () => { URL.revokeObjectURL(url); hint('底图载入失败'); };
    img.src = url;
  });
  // 宽度 / 旋转 / 偏移实时生效，便于和卫星图、总平面图精确套合
  el('bgW').addEventListener('input', e => { ST.bgW = Math.max(1, +e.target.value || 1); applyBG(); });
  el('bgRot').addEventListener('input', e => { ST.bgRot = +e.target.value || 0; applyBG(); });
  el('bgX').addEventListener('input', e => { ST.bgX = +e.target.value || 0; applyBG(); });
  el('bgZ').addEventListener('input', e => { ST.bgZ = +e.target.value || 0; applyBG(); });
  el('bgO').addEventListener('input', e => {
    if (!ST.bg) return;
    ST.bg.material.opacity = +e.target.value;
    if (ST.bg.material.transparent !== true) ST.bg.material.transparent = true;
  });
  el('bgShow').addEventListener('change', e => {
    ST.bgShow = e.target.checked;
    const c = el('chkBg'); if (c) c.checked = ST.bgShow;
    applyBG();
  });
  el('chkGrid').addEventListener('change', e => { ST.gridShow = e.target.checked; grid.visible = ST.gridShow; });
  // 地面：默认按场景表面自动查找；关掉后统一用「默认地面」标高
  el('groundAuto').addEventListener('change', e => {
    ST.groundAuto = e.target.checked;
    _gCache.clear();
    rebuild();
    hint(ST.groundAuto
      ? '入地已改为按场景表面自动找地面（每一处管端各自投射）'
      : '入地改用统一默认地面 ' + (+ST.groundY || 0).toFixed(2) + ' m');
  });
  el('groundY').addEventListener('change', e => {
    ST.groundY = Math.round((+e.target.value || 0) * 1000) / 1000;
    e.target.value = ST.groundY;
    _gCache.clear();
    rebuild();
    hint('默认地面标高已设为 ' + ST.groundY.toFixed(2) + ' m（场景命中处仍按场景表面）');
  });
  if (el('groundSleeve')) el('groundSleeve').addEventListener('change', e => {
    ST.groundSleeve = Math.round(Math.min(3, Math.max(0.01, +e.target.value || 0.16)) * 100) / 100;
    e.target.value = ST.groundSleeve;
    rebuild();
    hint('入地护套高度已设为 ' + ST.groundSleeve.toFixed(2) + ' m');
  });
  /* 展示端站点相机面板事件：修改即写入当前站点配置并自动保存 */
  if (el('scEnable')) el('scEnable').addEventListener('change', e => {
    if (e.target.checked) { readSiteCamUI(); hint('已启用站点自定义镜头，展示端进入该站时按此镜头显示'); }
    else { stationCamCfg = null; syncSiteCamUI(); scheduleAutosave(); hint('已关闭站点自定义镜头，展示端用默认镜头'); }
  });
  ['scTheta', 'scPhi', 'scRadius', 'scMinR', 'scMaxR', 'scMinPhi', 'scMaxPhi'].forEach(id => {
    const e = el(id);
    if (e) e.addEventListener('change', () => { readSiteCamUI(); });
  });
  if (el('scCapture')) el('scCapture').addEventListener('click', () => {
    const r = Math.round(cam.radius * 100) / 100;
    let minR = stationCamCfg ? stationCamCfg.minRadius : SITE_CAM_DEFAULT.minRadius;
    let maxR = stationCamCfg ? stationCamCfg.maxRadius : SITE_CAM_DEFAULT.maxRadius;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    stationCamCfg = normSiteCam({
      theta: cam.theta, phi: cam.phi, radius: r, minRadius: minR, maxRadius: maxR,
      minPhi: stationCamCfg ? stationCamCfg.minPhi : SITE_CAM_DEFAULT.minPhi,
      maxPhi: stationCamCfg ? stationCamCfg.maxPhi : SITE_CAM_DEFAULT.maxPhi,
      t: [cam.target.x, cam.target.y, cam.target.z]
    });
    syncSiteCamUI();
    scheduleAutosave();
    hint('已把当前视角填入站点相机：θ ' + siteCamDeg(stationCamCfg.theta) + '° / φ ' + siteCamDeg(stationCamCfg.phi) +
      '° / 距离 ' + stationCamCfg.radius.toFixed(1) + ' m');
  });
  if (el('scReset')) el('scReset').addEventListener('click', () => {
    stationCamCfg = null; syncSiteCamUI(); scheduleAutosave(); hint('站点相机已恢复默认');
  });
  if (el('chkAO')) el('chkAO').addEventListener('change', e => { window.__pfSetAO(e.target.checked); });
  if (el('aoRange')) el('aoRange').addEventListener('input', e => { window.__pfSetAOStrength(e.target.value); });
  el('chkBg').addEventListener('change', e => {
    ST.bgShow = e.target.checked;
    const c = el('bgShow'); if (c) c.checked = ST.bgShow;
    applyBG();
  });

  /* ---------------- 旧版默认示例：输气站平铺管系 ---------------- */
  function demoOld() {
    const P = (pts, o) => Object.assign({
      id: nid(), pts: pts, dn: 0.4, y: 1.2, bend: 2.2, fl: 0, sup: 3.0,
      color: 'yellow', jf: false, capS: 'flat', capE: 'flat'
    }, o || {});
    const addV = (pipe, t, kind, color) =>
      ST.valves.push({ id: nid(), pipe: ST.pipes[pipe].id, t: t, kind: kind, color: color });

    // 五条平行工艺汇管（平铺、低支墩，现场主轴线）
    ST.pipes.push(P([[-24, 1.25, -8], [24, 1.25, -8]], { dn: 0.5, sup: 2.8, fl: 8 }));       // 0 主汇管 DN500
    ST.pipes.push(P([[-20, 1.2, -4.4], [20, 1.2, -4.4]], { dn: 0.4, sup: 3.0, fl: 8 }));      // 1 汇管 DN400
    ST.pipes.push(P([[-18, 1.15, -0.8], [18, 1.15, -0.8]], { dn: 0.3, sup: 3.2, fl: 8 }));    // 2 汇管 DN300
    ST.pipes.push(P([[-16, 1.15, 2.8], [16, 1.15, 2.8]], { dn: 0.25, sup: 3.4, fl: 8 }));     // 3 汇管 DN250
    ST.pipes.push(P([[-14, 1.2, 6.2], [14, 1.2, 6.2]], { dn: 0.2, sup: 3.6, fl: 8 }));        // 4 计量/调节 DN200

    // 立式过滤器进料：从 DN250 管抬头，翻过 DN200 后接过滤器顶部（长半径弯头，无弯头法兰）
    ST.pipes.push(P([[-7, 1.15, 2.8], [-7, 4.9, 2.8], [-7, 4.9, 11.8], [-7, 4.25, 11.8]],
      { dn: 0.25, sup: 0, bend: 3.0 }));                                              // 5 F-1 进料
    ST.pipes.push(P([[-3, 1.15, 2.8], [-3, 4.9, 2.8], [-3, 4.9, 11.8], [-3, 4.25, 11.8]],
      { dn: 0.25, sup: 0, bend: 3.0 }));                                              // 6 F-2 进料

    // 卧式分离器/清管筒进料
    ST.pipes.push(P([[11, 1.2, 6.2], [11, 1.0, 9.0], [11, 1.0, 12.8], [13.42, 1.0, 12.8]],
      { dn: 0.2, sup: 0, bend: 3.0 }));                                              // 7 分离器进料

    // 红色放空/旁通小管（跨过主汇管的门形弯）
    ST.pipes.push(P([[-4, 1.25, -8], [-4, 3.4, -8], [5, 3.4, -8], [5, 1.25, -8]],
      { dn: 0.12, color: 'red', sup: 0, bend: 4.0 }));                               // 8 红色旁通
    ST.pipes.push(P([[-6, 1.2, -4.4], [-6, 2.7, -4.4], [-1, 2.7, -4.4], [-1, 1.2, -4.4]],
      { dn: 0.15, sup: 0, bend: 3.5 }));                                             // 9 黄色旁通
    ST.pipes.push(P([[13, 1.2, 6.2], [13, 0.55, 6.2], [13, 0.55, 14], [16, 0.55, 14]],
      { dn: 0.12, color: 'red', sup: 0, bend: 2.5 }));                               // 10 放空管线
    ST.pipes.push(P([[7, 1.2, -4.4], [7, 2.9, -4.4], [7, 2.9, 6.2], [7, 1.2, 6.2]],
      { dn: 0.2, sup: 0, bend: 3.0 }));                                              // 11 跨线连通（门形）

    // 立式过滤器 F-1/F-2 + 卧式分离器 + 放空立管
    ST.devices.push({ id: nid(), kind: 'vesselV', x: -7, z: 11.8, dn: 0.8, h: 3.2, len: 2.8, tag: 'F-1D844 × 22PN7.48MPa' });
    ST.devices.push({ id: nid(), kind: 'vesselV', x: -3, z: 11.8, dn: 0.8, h: 3.2, len: 2.8, tag: 'F-2D844 × 22PN7.48MPa' });
    ST.devices.push({ id: nid(), kind: 'vesselH', x: 11, z: 12.8, dn: 0.7, h: 2.4, len: 4.0 });
    ST.devices.push({ id: nid(), kind: 'vent', x: 16, z: 14, dn: 0.25, h: 5.5, len: 1 });

    rebuild();

    // 阀门：黄色旋塞阀为主，红色放空/旁通阀点缀
    setTimeout(() => {
      addV(0, 0.16, 'plug', 'yellow'); addV(0, 0.48, 'plug', 'yellow'); addV(0, 0.80, 'plug', 'yellow');
      addV(1, 0.30, 'plug', 'yellow'); addV(1, 0.72, 'plug', 'yellow');
      addV(2, 0.32, 'ball', 'red'); addV(2, 0.68, 'wheel', 'red');
      addV(3, 0.38, 'plug', 'yellow'); addV(3, 0.74, 'wheel', 'red');
      addV(4, 0.50, 'auto', 'red');
      addV(5, 0.80, 'ball', 'red'); addV(6, 0.80, 'ball', 'red');
      addV(7, 0.62, 'ball', 'red');
      addV(8, 0.50, 'wheel', 'red');
      addV(9, 0.50, 'plug', 'yellow');
      addV(11, 0.50, 'plug', 'yellow');
      rebuild();
    }, 0);

    cam.target.set(0, 1.0, 3.5);
    cam.theta = 0.72;
    cam.phi = 0.92;
    cam.radius = 56;
    applyCam();
  }

  /* ---------------- 参考站场：按航拍输气站照片还原 ---------------- */
  function demoScene() {
    const P = (pts, o) => Object.assign({
      id: nid(), pts: pts, dn: 0.4, y: 1.2, bend: 2.2, fl: 0, sup: 3.0,
      color: 'yellow', jf: false, capS: 'flat', capE: 'flat'
    }, o || {});
    const add = (pts, o) => { ST.pipes.push(P(pts, o)); return ST.pipes.length - 1; };
    const addV = (i, t, kind, color) =>
      ST.valves.push({ id: nid(), pipe: ST.pipes[i].id, t: t, kind: kind, color: color || '' });

    /* 0. 北侧长输干线：两根横贯站场的大口径黄色汇管 + 白色标识带 */
    const h1 = add([[-52, 1.55, -30], [46, 1.55, -30]], { dn: 0.86, sup: 3.2, fl: 5, capS: 'round', capE: 'round' });
    const h2 = add([[-52, 1.55, -26], [30, 1.55, -26]], { dn: 0.62, sup: 3.2, fl: 4, capS: 'round', capE: 'round' });
    [-44, -28, -12, 6].forEach(x => {
      const i = add([[x, 1.55, -30], [x, 1.55, -26]], { dn: 0.32, sup: 0 });
      addV(i, 0.5, 'plug', 'yellow');
    });
    [0.05, 0.24, 0.43, 0.62, 0.80, 0.94].forEach((t, k) =>
      addV(h1, t, k % 2 ? 'plug' : 'wheel', k % 2 ? 'yellow' : 'red'));
    [0.12, 0.36, 0.60, 0.84].forEach(t => addV(h2, t, 'plug', 'yellow'));
    [-34, -14, 8, 30].forEach(x =>
      add([[x - 0.55, 1.55, -30], [x + 0.55, 1.55, -30]], { dn: 0.875, sup: 0, color: 'white' }));

    /* 1. 东北计量调压区：四排平行短管 + 东西联络管 + 两台黄色立式过滤器 */
    [-24, -19, -14, -9].forEach((z, k) => {
      const i = add([[40, 1.35, z], [66, 1.35, z]], { dn: 0.38, sup: 3.0, fl: 4 });
      addV(i, 0.35, k === 1 ? 'wheel' : 'auto', k === 1 ? 'red' : 'steel');
      addV(i, 0.72, 'plug', 'yellow');
    });
    add([[40, 1.35, -24], [40, 1.35, -9]], { dn: 0.34, sup: 0 });
    add([[66, 1.35, -24], [66, 1.35, -9]], { dn: 0.34, sup: 0 });
    ST.devices.push({ id: nid(), kind: 'vesselV', x: 43, z: -24, dn: 0.8, h: 3.8, baseH: 1.0, len: 2.6, yellow: true, tag: '' });
    ST.devices.push({ id: nid(), kind: 'vesselV', x: 60, z: -14, dn: 0.9, h: 4.2, baseH: 1.0, len: 2.8, yellow: true, tag: '' });
    add([[43, 1.35, -9], [43, 1.35, -20]], { dn: 0.28, sup: 0 });
    add([[60, 1.35, -14], [60, 1.35, -9]], { dn: 0.26, sup: 0 });

    /* 2. 中部阀组区：三条东西向汇管 + 两侧南北联络管（照片中央大片阀组） */
    const c1 = add([[-22, 1.2, -2], [32, 1.2, -2]], { dn: 0.5, sup: 3.2, fl: 5 });
    const c2 = add([[-22, 1.2, 5], [32, 1.2, 5]], { dn: 0.5, sup: 3.2, fl: 5 });
    const c3 = add([[-22, 1.2, 12], [24, 1.2, 12]], { dn: 0.45, sup: 3.2, fl: 4 });
    [-14, 22].forEach(x => {
      const i = add([[x, 1.2, -2], [x, 1.2, 12]], { dn: 0.34, sup: 0 });
      addV(i, 0.5, 'auto', 'steel');
    });
    addV(c1, 0.18, 'auto', 'steel'); addV(c1, 0.52, 'wheel', 'red'); addV(c1, 0.84, 'plug', 'yellow');
    addV(c2, 0.28, 'auto', 'steel'); addV(c2, 0.66, 'plug', 'yellow');
    addV(c3, 0.34, 'wheel', 'red'); addV(c3, 0.74, 'plug', 'yellow');

    /* 3. 西侧清管器接收区：卧式筒体 + 上方 U 形跨管（照片左侧蓝色棚一带） */
    const w1 = add([[-66, 1.0, 6], [-34, 1.0, 6]], { dn: 0.3, sup: 0 });
    const w2 = add([[-66, 1.0, 13], [-34, 1.0, 13]], { dn: 0.28, sup: 0 });
    const u1 = add([[-62, 1.0, 6], [-62, 3.0, 6], [-50, 3.0, 6], [-50, 1.0, 6]], { dn: 0.22, bend: 3.0, sup: 0 });
    const u2 = add([[-62, 1.0, 13], [-62, 2.8, 13], [-48, 2.8, 13], [-48, 1.0, 13]], { dn: 0.2, bend: 3.0, sup: 0 });
    addV(u1, 0.5, 'wheel', 'red'); addV(u2, 0.5, 'plug', 'yellow');
    addV(w1, 0.2, 'plug', 'yellow'); addV(w1, 0.8, 'wheel', 'red');
    addV(w2, 0.3, 'plug', 'yellow');
    ST.devices.push({ id: nid(), kind: 'vesselH', x: -56, z: 6, dn: 0.85, h: 2.5, len: 5.0, tag: '' });
    ST.devices.push({ id: nid(), kind: 'vesselH', x: -56, z: 13, dn: 0.75, h: 2.3, len: 4.5, tag: '' });

    /* 4. 南侧收发球筒排：三列长筒 + 端部放空，照片下方最密集的几排 */
    [22, 27, 32].forEach((z, k) => {
      const i = add([[-30, 1.35, z], [16, 1.35, z]], { dn: 0.55, sup: 3.5, fl: 3, capE: 'round' });
      addV(i, 0.26, 'plug', 'yellow');
      addV(i, 0.6, k === 0 ? 'wheel' : 'auto', k === 0 ? 'red' : 'steel');
      const j = add([[12, 1.35, z], [12, 3.0, z]], { dn: 0.2, sup: 0, capE: 'round' });
      addV(j, 0.55, 'wheel', 'red');
    });
    add([[-24, 1.35, 22], [-24, 2.9, 22], [-8, 2.9, 22], [-8, 1.35, 22]], { dn: 0.24, bend: 3.0, sup: 0 });
    add([[-20, 1.35, 27], [-20, 2.9, 27], [-2, 2.9, 27], [-2, 1.35, 27]], { dn: 0.22, bend: 3.0, sup: 0 });

    /* 5. 东南分离器区：两台大立式分离器 + 连通管 + 放空立管 */
    ST.devices.push({ id: nid(), kind: 'vesselV', x: 44, z: 24, dn: 0.95, h: 4.8, baseH: 0.9, len: 2.8, yellow: true, tag: '' });
    ST.devices.push({ id: nid(), kind: 'vesselV', x: 54, z: 30, dn: 0.85, h: 4.4, baseH: 0.8, len: 2.6, yellow: true, tag: '' });
    const s1 = add([[44, 1.25, 24], [44, 1.25, 18], [30, 1.25, 18]], { dn: 0.32, sup: 3.0, fl: 3 });
    const s2 = add([[54, 1.25, 30], [54, 1.25, 22], [64, 1.25, 22]], { dn: 0.3, sup: 3.0, fl: 3 });
    addV(s1, 0.6, 'plug', 'yellow'); addV(s2, 0.45, 'auto', 'steel');
    ST.devices.push({ id: nid(), kind: 'vent', x: 66, z: 26, dn: 0.12, h: 8.5, tag: '' });

    /* 6. 区间联络管：把北、中、南、西各工艺区串起来 */
    add([[-52, 1.55, -30], [-52, 1.55, 6], [-34, 1.55, 6]], { dn: 0.45, bend: 2.5, sup: 3.0, fl: 4 });
    add([[40, 1.35, -9], [40, 1.2, 12], [24, 1.2, 12]], { dn: 0.4, bend: 2.5, sup: 3.0, fl: 3 });
    add([[-30, 1.35, 32], [-30, 1.2, 12]], { dn: 0.35, sup: 3.0 });
    add([[16, 1.35, 22], [30, 1.35, 22], [30, 1.25, 18]], { dn: 0.3, bend: 2.5, sup: 3.0 });
    ST.devices.push({ id: nid(), kind: 'vent', x: 68, z: -28, dn: 0.12, h: 9.0, tag: '' });

    rebuild();
    /* 站点初始相机：先放到高空俯视，再俯冲到站场视角（与展示端进站一致） */
    var dz = { tx: 0, ty: 1.4, tz: 0, theta: 0.5, phi: 0.92, radius: 136 };
    cam.target.set(dz.tx, dz.ty, dz.tz);
    cam.theta = dz.theta - 0.32;
    cam.phi = Math.max(cam.minPhi || 0.12, dz.phi - 0.62);
    cam.radius = 340;
    applyCam();
    glideCam(dz, 1500, function (k) { return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; });
    envMarkDirty();
  }

  function demo() { demoScene(); envMarkDirty(); }

  function boot() {
    let restored = false, restoreMsg = '';
    if (!VIEWER) {
      try {
        // 旧版本首次升级标记；保留已有自动存档
        if (!localStorage.getItem('pipeforge:refSceneV1')) localStorage.setItem('pipeforge:refSceneV1', '1');
        projEnsure();
        const id = PROJ.current();
        const pack = projRead(id);
        if (pack) {
          projApply(id, pack);
          restored = true;
          const m = PROJ.meta(id);
          restoreMsg = '已恢复站点「' + (m ? m.name : '') + '」：' + ST.pipes.length + ' 段管';
        }
      } catch (err) { console.warn('站点存档读取失败', err); }
      if (!restored) demo();
    }
    // 展示端（viewer=1）只读：不创建/恢复本机项目、不加载演示场景，模型由 viewerLoadSaved 读取 Content/<站编号>.pkg
    applyBG();
    setMode('select');
    switchTab('tabBuild');
    showProps();
    updateStats();
    renderProjUI();
    try { renderPubUI(); } catch (e) {}
    try { pubInitDir(); } catch (e) {}
    try { syncSiteCamUI(); } catch (e) {}
    if (restoreMsg) hint(restoreMsg);
  }

  /* ---------------- UE5 风格后处理（轻量版，仅 viewer 启用） ----------------
   * r149 内联核心版没有 EffectComposer，这里手写 HDR 亮部提取 + 高斯模糊
   * + ACES 色调映射与电影调色。四个全屏 pass，模糊走半分辨率。 */
  var post = {
    // 默认不启用后处理：viewer 对齐编辑器原生 ACES 渲染。需要 UE5 风格时控制台调 __pfSetPost(true)
    enabled: false, bloomOn: false, w: 0, h: 0, quad: null,
    rtScene: null, rtBright: null, rtA: null, rtB: null,
    quadScene: new T.Scene(),
    quadCam: new T.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    matBright: null, matBlur: null, matFinal: null
  };
  var viewerToneExposure = 1.02;
  /* ---------------- 屏幕空间反射（SSR，仅后处理链启用） ----------------
   * 复用 AO 法线/深度缓冲与半分辨率粗糙度遮罩，在金属/光滑涂层上叠加近场真实反射。
   * 环境 IBL 仍负责远景反射；SSR 只补充屏幕内可见的近处物体反射。 */
  var ssr = { enabled: true, strength: 0.55, ok: true, mat: null, rtMask: null, maskCache: null };
  var VS_QUAD = 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}';
  var FS_BRIGHT = [
    'uniform sampler2D tDiffuse;uniform float threshold;varying vec2 vUv;',
    'void main(){vec3 c=clamp(texture2D(tDiffuse,vUv).rgb,vec3(0.0),vec3(64.0));',
    'float l=dot(c,vec3(0.2126,0.7152,0.0722));',
    'gl_FragColor=vec4(c*smoothstep(threshold*0.55,threshold*1.5,l),1.0);}'
  ].join('\n');
  var FS_BLUR = [
    'uniform sampler2D tDiffuse;uniform vec2 dir;varying vec2 vUv;',
    'void main(){vec3 s=texture2D(tDiffuse,vUv).rgb*0.227027;',
    's+=texture2D(tDiffuse,vUv+dir*1.384615).rgb*0.316216;',
    's+=texture2D(tDiffuse,vUv-dir*1.384615).rgb*0.316216;',
    's+=texture2D(tDiffuse,vUv+dir*3.230769).rgb*0.070270;',
    's+=texture2D(tDiffuse,vUv-dir*3.230769).rgb*0.070270;',
    'gl_FragColor=vec4(s,1.0);}'
  ].join('\n');
  var FS_FINAL = [
    'uniform sampler2D tBase;uniform sampler2D tBloom;uniform float bloom;',
    'uniform sampler2D tAO;uniform float aoStrength;',
    'uniform float exposure;uniform float vignette;uniform float contrast;uniform float saturation;uniform float uDay;varying vec2 vUv;',
    'vec3 aces(vec3 x){return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0);}',
    'void main(){',
    'if(uDay>0.5){',
    // === UE5-DAY-VIEWER === 与「UE5风格可视化设计」白昼完全相同的调色：ACES(x*0.6) → 饱和度 → 轻度暗角 → gamma 1/2.2
    '  vec3 c=(max(texture2D(tBase,vUv).rgb,vec3(0.0))+max(texture2D(tBloom,vUv).rgb,vec3(0.0))*bloom)*exposure;',
    '  c*=0.6;c=aces(c);',
    '  float l=dot(c,vec3(0.2126,0.7152,0.0722));',
    '  c=mix(vec3(l),c,saturation);',
    '  float aoV=pow(clamp(texture2D(tAO,vUv).r,0.0,1.0),1.2);',
    '  c*=mix(1.0,aoV,aoStrength);',
    '  vec2 d=vUv-0.5;float r2=dot(d,d);',
    '  c*=1.0-vignette*smoothstep(0.10,0.80,r2*1.9);',
    '  gl_FragColor=vec4(pow(clamp(c,0.0,1.0),vec3(1.0/2.2)),1.0);',
    '}else{',
    '  vec3 c=(max(texture2D(tBase,vUv).rgb,vec3(0.0))+max(texture2D(tBloom,vUv).rgb,vec3(0.0))*bloom)*exposure;',
    '  vec3 graded=aces(c);',
    // 冷暗优先：对 ACES 输出再做一条压暗曲线，把中间调往电影暗部推，高光保留
    '  graded*=mix(vec3(0.62,0.72,0.86),vec3(1.0),smoothstep(0.12,0.82,dot(graded,vec3(0.2126,0.7152,0.0722))));',
    '  graded=(graded-0.5)*contrast+0.5;',
    '  float l=dot(graded,vec3(0.2126,0.7152,0.0722));',
    '  graded=mix(vec3(l),graded,saturation);',
    '  graded*=mix(vec3(0.80,0.92,1.12),vec3(1.08,1.02,0.88),smoothstep(0.05,0.9,l));',
    '  float aoV=pow(clamp(texture2D(tAO,vUv).r,0.0,1.0),1.2);',
    '  graded*=mix(1.0,aoV,aoStrength);',
    '  vec2 d=vUv-0.5;graded*=1.0-dot(d,d)*vignette;',
    '  gl_FragColor=vec4(pow(clamp(graded,0.0,1.0),vec3(0.4545)),1.0);',
    '}',
    '}'
  ].join('\n');

  /* ---------------- 屏幕空间环境光遮蔽（N8AO 思路升级版） ----------------
   * 先渲染半分辨率视空间法线缓冲（独立 normal pass，彻底避免深度重建法线在
   * 大面积地面上的精度噪声与自遮蔽波浪纹）；再半分辨率 16 采样余弦加权半球 +
   * 屏幕空间 IGN 旋转 + 深度遮挡/厚度判断；深度感知双边降噪（横纵两遍）+
   * 深度感知上采样回全分辨率；最后与画面相乘。 */
  var FS_SSAO = [
    'uniform sampler2D tDepth;uniform sampler2D tNormal;uniform vec2 resolution;uniform vec2 depthTexel;',
    'uniform float cameraNear;uniform float cameraFar;',
    'uniform mat4 projMatrix;uniform mat4 projMatrixInverse;',
    'uniform float radius;uniform float bias;uniform float intensity;uniform float thickness;',
    'uniform float distanceExponent;uniform float distanceFallOff;uniform float scaleU;',
    'uniform float fadeNear;uniform float fadeFar;',
    'uniform vec3 kernels[16];',
    'varying vec2 vUv;',
    'float readDepth(vec2 uv){return texture2D(tDepth,uv).x;}',
    'vec3 viewPos(vec2 uv,float d){',
    '  vec4 clip=vec4(uv*2.0-1.0,d*2.0-1.0,1.0);',
    '  vec4 v=projMatrixInverse*clip;return v.xyz/v.w;}',
    'void main(){',
    '  float d=readDepth(vUv);',
    '  if(d>=0.99999){gl_FragColor=vec4(1.0);return;}',
    '  vec4 nr=texture2D(tNormal,vUv);',
    '  if(nr.a<0.5){gl_FragColor=vec4(1.0);return;}',
    '  vec3 viewNormal=nr.rgb*2.0-1.0;',
    '  if(dot(viewNormal,viewNormal)<0.01){gl_FragColor=vec4(1.0);return;}',
    '  viewNormal=normalize(viewNormal);',
    '  vec3 viewPos0=viewPos(vUv,d);',
    // === GTAO：屏幕空间地平线求交（Jimenez 2016） ===
    '  float ign=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))));',
    '  float ang0=ign*6.2831853;',
    '  vec3 tang=normalize(vec3(cos(ang0),sin(ang0),0.0));',
    '  vec3 bitang=vec3(-tang.y,tang.x,0.0);',
    '  mat3 kernelMatrix=mat3(tang,bitang,vec3(0.0,0.0,1.0));',
    '  vec3 viewDir=normalize(-viewPos0);',
    '  float ao=0.0;',
    '  const int DIRECTIONS=4;',
    '  const int STEPS=4;',
    '  for(int i=0;i<DIRECTIONS;i++){',
    '    float angle=float(i)/float(DIRECTIONS)*3.14159265;',
    '    vec3 sampleDir=normalize(kernelMatrix*vec3(cos(angle),sin(angle),0.0));',
    '    float jitter=0.5+0.5*ign;',
    '    vec3 sliceBitangent=normalize(cross(sampleDir,viewDir));',
    '    vec3 sliceTangent=cross(sliceBitangent,viewDir);',
    '    vec3 normalInSlice=viewNormal-sliceBitangent*dot(viewNormal,sliceBitangent);',
    '    float nl=length(normalInSlice);',
    '    normalInSlice=(nl>0.0001)?(normalInSlice/nl):viewNormal;',
    '    vec3 tangentToNormalInSlice=cross(normalInSlice,sliceBitangent);',
    '    vec2 cosH=vec2(dot(viewDir,tangentToNormalInSlice),dot(viewDir,-tangentToNormalInSlice));',
    '    for(int j=0;j<STEPS;j++){',
    '      float k=pow(float(j+1)/float(STEPS),distanceExponent);',
    '      vec3 offv=sampleDir*radius*jitter*k;',
    '      float wj=mix(1.0,2.0/float(j+2),distanceFallOff);',
    // 正方向
    '      vec4 sc=projMatrix*vec4(viewPos0+offv,1.0);',
    '      vec2 suv=sc.xy/sc.w*0.5+0.5;',
    '      if(suv.x>=0.0&&suv.x<=1.0&&suv.y>=0.0&&suv.y<=1.0){',
    '        float sd=readDepth(suv);',
    '        if(sd<0.99999){',
    '          vec3 sp=viewPos(suv,sd);vec3 vd=sp-viewPos0;',
    '          if(abs(vd.z)<thickness){float sch=dot(viewDir,normalize(vd));cosH.x+=max(0.0,(sch-cosH.x)*wj);}',
    '        }',
    '      }',
    // 负方向
    '      sc=projMatrix*vec4(viewPos0-offv,1.0);',
    '      suv=sc.xy/sc.w*0.5+0.5;',
    '      if(suv.x>=0.0&&suv.x<=1.0&&suv.y>=0.0&&suv.y<=1.0){',
    '        float sd=readDepth(suv);',
    '        if(sd<0.99999){',
    '          vec3 sp=viewPos(suv,sd);vec3 vd=sp-viewPos0;',
    '          if(abs(vd.z)<thickness){float sch=dot(viewDir,normalize(vd));cosH.y+=max(0.0,(sch-cosH.y)*wj);}',
    '        }',
    '      }',
    '    }',
    '    cosH=clamp(cosH,-1.0,1.0);',
    '    vec2 sinH=sqrt(max(vec2(0.0),1.0-cosH*cosH));',
    '    float nx=dot(normalInSlice,sliceTangent);',
    '    float ny=dot(normalInSlice,viewDir);',
    '    float nxb=0.5*(acos(cosH.y)-acos(cosH.x)+sinH.x*cosH.x-sinH.y*cosH.y);',
    '    float nyb=0.5*(2.0-cosH.x*cosH.x-cosH.y*cosH.y);',
    '    ao+=nx*nxb+ny*nyb;',
    '  }',
    '  ao=clamp(ao/float(DIRECTIONS),0.0,1.0);',
    '  ao=pow(ao,scaleU);',
    // 远处衰减：只在半径够得着的范围保留接触阴影
    '  float fade=smoothstep(fadeFar,fadeNear,-viewPos0.z);',
    '  ao=mix(1.0,ao,fade);',
    '  gl_FragColor=vec4(vec3(ao),1.0);}'
  ].join('\n');
  // 深度感知双边模糊（半分辨率，横纵各一遍）
  var FS_AO_BLUR = [
    'uniform sampler2D tAO;uniform sampler2D tDepth;',
    'uniform vec2 dir;uniform vec2 depthTexel;',
    'uniform float cameraNear;uniform float cameraFar;',
    'uniform mat4 projMatrixInverse;uniform float radius;',
    'varying vec2 vUv;',
    'float readDepth(vec2 uv){return texture2D(tDepth,uv).x;}',
    'vec3 viewPos(vec2 uv,float d){',
    '  vec4 clip=vec4(uv*2.0-1.0,d*2.0-1.0,1.0);',
    '  vec4 v=projMatrixInverse*clip;return v.xyz/v.w;}',
    'void main(){',
    '  float dC=readDepth(vUv);',
    '  if(dC>=0.99999){gl_FragColor=vec4(1.0);return;}',
    '  vec3 pC=viewPos(vUv,dC);',
    '  float r=max(radius,0.05);',
    '  float sig=r*0.65;',
    '  float sum=0.0;float wsum=0.0;',
    '  for(int i=-4;i<=4;i++){',
    '    float fi=float(i);',
    '    vec2 uv2=vUv+dir*fi;',
    '    float d=readDepth(uv2);',
    '    float valid=step(d,0.9999);',
    '    vec3 p=viewPos(uv2,d);',
    '    float dz=p.z-pC.z;',
    '    float w=exp(-fi*fi*0.18)*exp(-dz*dz/(sig*sig))*valid;',
    '    sum+=texture2D(tAO,uv2).r*w;wsum+=w;',
    '  }',
    '  float ao=wsum>0.0001?(sum/wsum):texture2D(tAO,vUv).r;',
    '  gl_FragColor=vec4(vec3(clamp(ao,0.0,1.0)),1.0);}'
  ].join('\n');
  // 深度感知上采样：AO 半分辨率 → 全分辨率，按深度相似度混合 4 个邻像素
  var FS_AO_UP = [
    'uniform sampler2D tAO;uniform sampler2D tDepth;',
    'uniform vec2 halfRes;',
    'uniform mat4 projMatrixInverse;uniform float radius;',
    'varying vec2 vUv;',
    'float readDepth(vec2 uv){return texture2D(tDepth,uv).x;}',
    'vec3 viewPos(vec2 uv,float d){',
    '  vec4 clip=vec4(uv*2.0-1.0,d*2.0-1.0,1.0);',
    '  vec4 v=projMatrixInverse*clip;return v.xyz/v.w;}',
    'void main(){',
    '  float dC=readDepth(vUv);',
    '  if(dC>=0.99999){gl_FragColor=vec4(1.0);return;}',
    '  vec3 pC=viewPos(vUv,dC);',
    '  vec2 hp=vUv*halfRes-0.5;',
    '  vec2 base=floor(hp);vec2 f=hp-base;',
    '  float r=max(radius,0.05);float sig=r*0.58;',
    '  float sum=0.0;float wsum=0.0;',
    '  for(int j=0;j<2;j++){for(int i=0;i<2;i++){',
    '    vec2 cell=base+vec2(float(i),float(j));',
    '    vec2 huv=(cell+0.5)/halfRes;',
    '    float wb=((i==0)?(1.0-f.x):f.x)*((j==0)?(1.0-f.y):f.y);',
    '    float d=readDepth(huv);',
    '    float valid=step(d,0.9999);',
    '    vec3 p=viewPos(huv,d);',
    '    float dz=p.z-pC.z;',
    '    float w=wb*valid*exp(-dz*dz/(sig*sig));',
    '    sum+=texture2D(tAO,huv).r*w;wsum+=w;',
    '  }}',
    '  float ao=wsum>0.0001?(sum/wsum):texture2D(tAO,vUv).r;',
    '  gl_FragColor=vec4(vec3(clamp(ao,0.0,1.0)),1.0);}'
  ].join('\n');
  var FS_AOCOMP = [
    'uniform sampler2D tBase;uniform sampler2D tAO;uniform float strength;uniform float debugAO;varying vec2 vUv;',
    'void main(){',
    '  float a=texture2D(tAO,vUv).r;',
    '  if(debugAO>0.5){gl_FragColor=vec4(vec3(a),1.0);return;}',
    // 对比增强：轻微遮挡（>0.95）几乎不变，中等遮挡压得更深，避免整片发灰
    '  a=pow(clamp(a,0.0,1.0),1.2);',
    '  vec3 c=texture2D(tBase,vUv).rgb;',
    '  c*=mix(1.0,a,strength);',
    '  gl_FragColor=vec4(c,1.0);',
    // 场景渲进 RT 时 three 仍然做 ACES 色调映射，只是输出编码退化成线性（3e3）。
    // 所以这里只补 sRGB 编码、绝不能再做一次色调映射，否则就是双重 ACES——
    // 表现为一开 AO 整幅画面偏暗、天空发灰，看着就像「AO 太重」。
    '#include <encodings_fragment>',
    '}'
  ].join('\n');
  var WHITE_TEX = (function () {
    var t = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, T.RGBAFormat);
    t.needsUpdate = true;
    return t;
  })();
  // 1×1 黑贴图：低档关 Bloom 时接到 tBloom，让 FS_FINAL 的 bloom 增益乘 0（不沿用上一帧残留的亮部贴图）
  var BLACK_TEX = (function () {
    var t = new T.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, T.RGBAFormat);
    t.needsUpdate = true;
    return t;
  })();
  var ao = {
    enabled: true, want: true, perfOk: true, w: 0, h: 0, ok: false, strength: 0.65,
    radiusMul: 0.8, biasMul: 0.012, intensity: 2.2, thicknessMul: 1.0,
    rtScene: null, rtAO: null, rtBlur: null, rtBlurB: null, rtFull: null, rtNormal: null,
    quadScene: new T.Scene(),
    quadCam: new T.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    quad: null, matSSAO: null, matBlur: null, matUp: null, matComp: null, kernels: [], normalMat: null
  };
  function aoInit() {
    if (ao.quad) return;
    // 深度纹理是 SSAO 的前提：WebGL2 原生支持，WebGL1 需要扩展
    if (!renderer.capabilities.isWebGL2 && !renderer.extensions.get('WEBGL_depth_texture')) {
      ao.enabled = false; ao.ok = false;
      console.warn('SSAO：当前环境不支持深度纹理，已关闭');
      return;
    }
    // N8AO 思路：16 个余弦加权半球采样点（Fibonacci 盘），近法线方向权重更高
    var k = [];
    for (var i = 0; i < 16; i++) {
      var rr = Math.sqrt((i + 0.5) / 16);
      var phi = i * 2.399963229728653;
      k.push(new T.Vector3(rr * Math.cos(phi), rr * Math.sin(phi), Math.sqrt(Math.max(0, 1 - rr * rr))));
    }
    ao.kernels = k;
    var dt = new T.DepthTexture(2, 2);
    dt.type = T.UnsignedIntType;
    // 用半浮点存线性色：8 位线性在暗部会明显断层，后面要自己走 ACES + sRGB
    var hdr = renderer.capabilities.isWebGL2 || !!renderer.extensions.get('OES_texture_half_float');
    ao.rtScene = new T.WebGLRenderTarget(2, 2, {
      minFilter: T.LinearFilter, magFilter: T.LinearFilter, type: hdr ? T.HalfFloatType : T.UnsignedByteType,
      depthBuffer: true, stencilBuffer: false, depthTexture: dt,
      // 画布本身开了 MSAA，AO 路径要经过 RT，这里补上同样的采样数，否则边缘会变糙
      samples: renderer.capabilities.isWebGL2 ? 4 : 0
    });
    var opt = { minFilter: T.LinearFilter, magFilter: T.LinearFilter, type: T.UnsignedByteType, depthBuffer: false, stencilBuffer: false };
    ao.rtAO = new T.WebGLRenderTarget(2, 2, opt);
    ao.rtBlur = new T.WebGLRenderTarget(2, 2, opt);
    ao.rtBlurB = new T.WebGLRenderTarget(2, 2, opt);
    ao.rtFull = new T.WebGLRenderTarget(2, 2, opt);
    // 法线+深度预通道：全分辨率、最近邻采样（与深度逐像素对齐，避免半分辨率法线/深度错位在轮廓处产生虚线状伪影）；α=0 表示背景/被跳过物体
    var ndt = new T.DepthTexture(2, 2);
    ndt.type = T.UnsignedIntType;
    ao.rtNormal = new T.WebGLRenderTarget(2, 2, {
      minFilter: T.NearestFilter, magFilter: T.NearestFilter, type: T.UnsignedByteType,
      depthBuffer: true, stencilBuffer: false, depthTexture: ndt
    });
    ao.normalMat = new T.MeshNormalMaterial({ side: T.DoubleSide });
    ao.normalMat.toneMapped = false;
    ao.matSSAO = new T.ShaderMaterial({
      uniforms: {
        tDepth: { value: null }, tNormal: { value: null }, resolution: { value: new T.Vector2(2, 2) }, depthTexel: { value: new T.Vector2(1 / 2, 1 / 2) },
        cameraNear: { value: camera.near }, cameraFar: { value: camera.far },
        projMatrix: { value: new T.Matrix4() }, projMatrixInverse: { value: new T.Matrix4() },
        radius: { value: 0.6 }, bias: { value: 0.01 }, intensity: { value: 2.2 }, thickness: { value: 1.0 },
        distanceExponent: { value: 1.0 }, distanceFallOff: { value: 1.0 }, scaleU: { value: 1.6 },
        fadeNear: { value: 25 }, fadeFar: { value: 90 },
        kernels: { value: k }
      },
      vertexShader: VS_QUAD, fragmentShader: FS_SSAO, depthTest: false, depthWrite: false
    });
    ao.matBlur = new T.ShaderMaterial({
      uniforms: {
        tAO: { value: null }, tDepth: { value: null }, dir: { value: new T.Vector2() },
        depthTexel: { value: new T.Vector2(1 / 2, 1 / 2) },
        cameraNear: { value: camera.near }, cameraFar: { value: camera.far },
        projMatrixInverse: { value: new T.Matrix4() }, radius: { value: 0.6 }
      },
      vertexShader: VS_QUAD, fragmentShader: FS_AO_BLUR, depthTest: false, depthWrite: false
    });
    ao.matUp = new T.ShaderMaterial({
      uniforms: {
        tAO: { value: null }, tDepth: { value: null }, halfRes: { value: new T.Vector2(2, 2) },
        projMatrixInverse: { value: new T.Matrix4() }, radius: { value: 0.6 }
      },
      vertexShader: VS_QUAD, fragmentShader: FS_AO_UP, depthTest: false, depthWrite: false
    });
    ao.matComp = new T.ShaderMaterial({
      uniforms: {
        tBase: { value: null }, tAO: { value: null }, strength: { value: ao.strength },
        debugAO: { value: 0 }
      },
      vertexShader: VS_QUAD, fragmentShader: FS_AOCOMP, depthTest: false, depthWrite: false
    });
    ao.quad = new T.Mesh(new T.PlaneGeometry(2, 2), ao.matSSAO);
    ao.quad.frustumCulled = false;
    ao.quadScene.add(ao.quad);
    ao.ok = true;
    aoSetSize(app.clientWidth, app.clientHeight);
  }
  function aoSetSize(w, h) {
    if (!ao.rtScene) return;
    var dpr = renderer.getPixelRatio();
    var fw = Math.max(2, Math.round(w * dpr)), fh = Math.max(2, Math.round(h * dpr));
    ao.w = fw; ao.h = fh;
    ao.rtScene.setSize(fw, fh);
    // r149 的 setSize 不会同步深度纹理尺寸，必须手动更新，否则深度采样全错
    var dt = ao.rtScene.depthTexture;
    if (dt) { dt.image.width = fw; dt.image.height = fh; dt.needsUpdate = true; }
    var hw = Math.max(2, fw >> 1), hh = Math.max(2, fh >> 1);
    ao.rtAO.setSize(hw, hh);
    ao.rtBlur.setSize(hw, hh);
    ao.rtBlurB.setSize(hw, hh);
    ao.rtFull.setSize(fw, fh);
    if (ao.rtNormal) {
      ao.rtNormal.setSize(fw, fh);
      var ndt = ao.rtNormal.depthTexture;
      if (ndt) { ndt.image.width = fw; ndt.image.height = fh; ndt.needsUpdate = true; }
    }
    ao.matSSAO.uniforms.resolution.value.set(hw, hh);
    ao.matSSAO.uniforms.depthTexel.value.set(1 / fw, 1 / fh);
    ao.matBlur.uniforms.depthTexel.value.set(1 / fw, 1 / fh);
    ao.matUp.uniforms.halfRes.value.set(hw, hh);
  }
  // 渲染全分辨率视空间法线缓冲（只画不透明实体；天空/线框/网格/透明贴片/标签临时隐藏）
  function aoRenderNormals() {
    if (!ao.normalMat) {
      ao.normalMat = new T.MeshNormalMaterial({ side: T.DoubleSide });
      ao.normalMat.toneMapped = false;
    }
    var hidden = [];
    var hide = function (o) { if (o && o.visible) { o.visible = false; hidden.push(o); } };
    hide(typeof sky !== 'undefined' ? sky : null);
    hide(grid); hide(bgG); hide(handlesG); hide(checkG);
    if (typeof snapG !== 'undefined') hide(snapG);
    if (typeof measureG !== 'undefined') hide(measureG);
    var extra = [];
    scene.traverse(function (o) {
      if (!o.visible) return;
      if (o.isSprite || o.isLine || o.isPoints) { o.visible = false; extra.push(o); return; }
      if (o.isMesh) {
        var mats = Array.isArray(o.material) ? o.material : [o.material];
        var skip = false;
        for (var i = 0; i < mats.length; i++) {
          var m = mats[i];
          if (!m) continue;
          if (m.isShaderMaterial) { skip = true; break; }
          if (m.transparent && m.opacity < 0.9) { skip = true; break; }
          if (m.depthWrite === false) { skip = true; break; }
        }
        if (skip) { o.visible = false; extra.push(o); }
      }
    });
    var prevBg = scene.background, prevOverride = scene.overrideMaterial;
    var prevClear = renderer.getClearColor(new T.Color()), prevAlpha = renderer.getClearAlpha();
    scene.background = null;
    scene.overrideMaterial = ao.normalMat;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(ao.rtNormal);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.setClearColor(prevClear, prevAlpha);
    scene.background = prevBg;
    scene.overrideMaterial = prevOverride;
    for (var j = 0; j < extra.length; j++) extra[j].visible = true;
    for (var k = 0; k < hidden.length; k++) hidden[k].visible = true;
  }
  // 跑一遍 AO：法线+深度预通道 → 半分辨率 GTAO → 横向双边 → 纵向双边 → 深度感知上采样，返回全分辨率 AO 纹理
  // 该 pass 在渲染主场景之前执行，主场景材质直接读取本次 AO 结果（无上一帧延迟）
  function aoPass() {
    aoRenderNormals();
    var depthTex = ao.rtNormal.depthTexture;
    var u = ao.matSSAO.uniforms;
    u.tDepth.value = depthTex;
    u.tNormal.value = ao.rtNormal.texture;
    u.cameraNear.value = camera.near;
    u.cameraFar.value = camera.far;
    u.projMatrix.value.copy(camera.projectionMatrix);
    u.projMatrixInverse.value.copy(camera.projectionMatrixInverse);
    // 半径随观察距离自适应：近看得到细部接触阴影，远看不会糊成一片
    var r = Math.max(0.9, Math.min(2.2, (cam.radius || 30) * 0.05)) * ao.radiusMul;
    u.radius.value = r;
    u.bias.value = r * ao.biasMul;
    u.intensity.value = ao.intensity;
    u.thickness.value = r * ao.thicknessMul;
    u.distanceExponent.value = 1.0;
    u.distanceFallOff.value = 1.0;
    // 用 intensity 控制 GTAO 可见性曲线的对比度：默认 2.2 → 1.58
    u.scaleU.value = Math.max(0.2, ao.intensity * 0.72);
    // 衰减范围随相机距离自适应：全景时照样有接触阴影，但又不会一路灰到天边
    var cr = cam.radius || 30;
    u.fadeNear.value = Math.max(6, cr * 2.2);
    u.fadeFar.value = Math.max(20, cr * 5.0);
    ao.quad.material = ao.matSSAO;
    renderer.setRenderTarget(ao.rtAO);
    renderer.render(ao.quadScene, ao.quadCam);
    // 深度感知双边：横向 → 纵向
    var b = ao.matBlur.uniforms;
    b.tDepth.value = depthTex;
    b.cameraNear.value = camera.near; b.cameraFar.value = camera.far;
    b.projMatrixInverse.value.copy(camera.projectionMatrixInverse);
    b.radius.value = r;
    ao.quad.material = ao.matBlur;
    b.tAO.value = ao.rtAO.texture; b.dir.value.set(1.0 / ao.rtAO.width, 0);
    renderer.setRenderTarget(ao.rtBlur); renderer.render(ao.quadScene, ao.quadCam);
    b.tAO.value = ao.rtBlur.texture; b.dir.value.set(0, 1.0 / ao.rtBlur.height);
    renderer.setRenderTarget(ao.rtBlurB); renderer.render(ao.quadScene, ao.quadCam);
    // 深度感知上采样到全分辨率
    var up = ao.matUp.uniforms;
    up.tAO.value = ao.rtBlurB.texture; up.tDepth.value = depthTex;
    up.projMatrixInverse.value.copy(camera.projectionMatrixInverse);
    up.radius.value = r;
    ao.quad.material = ao.matUp;
    renderer.setRenderTarget(ao.rtFull); renderer.render(ao.quadScene, ao.quadCam);
    return ao.rtFull.texture;
  }
  window.__pfSetAO = function (on) {
    ao.want = !!on;
    ao.enabled = ao.want && ao.perfOk;
    if (ao.enabled) aoInit();
    var cb = el('chkAO'); if (cb) cb.checked = ao.want;
    var row = el('aoRangeRow'); if (row) row.style.display = ao.want ? '' : 'none';
    return ao.want;
  };
  // AO 强度：0 关掉压暗效果，1 以上会明显发脏，默认 0.7
  window.__pfSetAOStrength = function (v) {
    v = Math.max(0, Math.min(1.5, isNaN(+v) ? 0.7 : +v));
    ao.strength = v;
    if (ao.matComp) ao.matComp.uniforms.strength.value = v;
    if (post.matFinal) post.matFinal.uniforms.aoStrength.value = (ao.enabled && ao.ok) ? v : 0;
    var r = el('aoRange'); if (r) r.value = v;
    var lab = el('aoRangeV'); if (lab) lab.textContent = v.toFixed(2);
    return v;
  };
  // 调参钩子：直接改 SSAO 采样参数，用于对比不同半径/强度下的接触阴影
  window.__pfAOTune = function (radiusMul, intensity, biasMul) {
    if (radiusMul != null) ao.radiusMul = +radiusMul;
    if (intensity != null) ao.intensity = +intensity;
    if (biasMul != null) ao.biasMul = +biasMul;
    if (ao.matSSAO) {
      ao.matSSAO.uniforms.intensity.value = ao.intensity;
      var r = Math.max(0.9, Math.min(2.2, (cam.radius || 30) * 0.05)) * ao.radiusMul;
      ao.matSSAO.uniforms.radius.value = r;
      ao.matSSAO.uniforms.bias.value = r * ao.biasMul;
      ao.matSSAO.uniforms.thickness.value = r * ao.thicknessMul;
    }
    return { radiusMul: ao.radiusMul, intensity: ao.intensity, biasMul: ao.biasMul };
  };
  // 界面滑杆跟随代码里的默认值，避免出现「显示 0.70、实际 0.65」这种不一致
  (function () {
    var r = el('aoRange');
    if (r) { r.value = ao.strength; }
    var lab = el('aoRangeV');
    if (lab) { lab.textContent = ao.strength.toFixed(2); }
  })();
  // 调试：直接把 AO 缓冲当灰度图输出，便于确认遮挡是否算对
  var pfAODebugOn = false;
  window.__pfAODebug = function (on) {
    pfAODebugOn = !!on;
    if (ao.matComp) ao.matComp.uniforms.debugAO.value = on ? 1 : 0;
    return pfAODebugOn;
  };
  window.__pfAODbg = function () {
    return {
      enabled: ao.enabled, ok: ao.ok, size: ao.rtScene ? ao.rtScene.width + 'x' + ao.rtScene.height : null,
      radius: ao.matSSAO ? +ao.matSSAO.uniforms.radius.value.toFixed(3) : null,
      intensity: ao.matSSAO ? +ao.matSSAO.uniforms.intensity.value.toFixed(2) : null,
      strength: +ao.strength.toFixed(2),
      compStrength: ao.matComp ? +ao.matComp.uniforms.strength.value.toFixed(2) : null
    };
  };

  // === UE5-AA === 与「UE5风格可视化设计」一致：WebGL2 下场景 RT 开 MSAA 4x，输出端再走一遍 FXAA 收细边缘
  var FS_FXAA = [
    'uniform sampler2D tDiffuse;uniform vec2 resolution;varying vec2 vUv;',
    'void main(){',
    '  vec2 rcp=1.0/resolution;',
    '  vec3 rgbM=texture2D(tDiffuse,vUv).rgb;',
    '  vec3 rgbNW=texture2D(tDiffuse,vUv+vec2(-1.0,-1.0)*rcp).rgb;',
    '  vec3 rgbNE=texture2D(tDiffuse,vUv+vec2( 1.0,-1.0)*rcp).rgb;',
    '  vec3 rgbSW=texture2D(tDiffuse,vUv+vec2(-1.0, 1.0)*rcp).rgb;',
    '  vec3 rgbSE=texture2D(tDiffuse,vUv+vec2( 1.0, 1.0)*rcp).rgb;',
    '  vec3 luma=vec3(0.299,0.587,0.114);',
    '  float lumaM=dot(rgbM,luma), lumaNW=dot(rgbNW,luma), lumaNE=dot(rgbNE,luma), lumaSW=dot(rgbSW,luma), lumaSE=dot(rgbSE,luma);',
    '  float lumaMin=min(lumaM,min(min(lumaNW,lumaNE),min(lumaSW,lumaSE)));',
    '  float lumaMax=max(lumaM,max(max(lumaNW,lumaNE),max(lumaSW,lumaSE)));',
    '  vec2 dir; dir.x=-((lumaNW+lumaNE)-(lumaSW+lumaSE)); dir.y=((lumaNW+lumaSW)-(lumaNE+lumaSE));',
    '  float dirReduce=max((lumaNW+lumaNE+lumaSW+lumaSE)*(0.25*0.125),1.0/128.0);',
    '  float rcpDirMin=1.0/(min(abs(dir.x),abs(dir.y))+dirReduce);',
    '  dir=clamp(dir*rcpDirMin,vec2(-8.0),vec2(8.0))*rcp;',
    '  vec3 rgbA=0.5*(texture2D(tDiffuse,vUv+dir*(1.0/3.0-0.5)).rgb+texture2D(tDiffuse,vUv+dir*(2.0/3.0-0.5)).rgb);',
    '  vec3 rgbB=rgbA*0.5+0.25*(texture2D(tDiffuse,vUv+dir*-0.5).rgb+texture2D(tDiffuse,vUv+dir*0.5).rgb);',
    '  float lumaB=dot(rgbB,luma);',
    '  gl_FragColor=vec4(((lumaB<lumaMin)||(lumaB>lumaMax))?rgbA:rgbB,1.0);',
    '}'
  ].join('\n');
  function postInit() {
    if (post.quad) return;
    var hdr = renderer.capabilities.isWebGL2 || !!renderer.extensions.get('OES_texture_half_float');
    var typ = hdr ? T.HalfFloatType : T.UnsignedByteType;
    var pdt = new T.DepthTexture(2, 2);
    pdt.type = T.UnsignedIntType;
    // 已接受折中：MSAA 4x 在 RT 创建时固定（运行期降档不重建 RT，见 applyQuality 注释）
    post.rtScene = new T.WebGLRenderTarget(2, 2, { minFilter: T.LinearFilter, magFilter: T.LinearFilter, type: typ, depthBuffer: true, stencilBuffer: false, depthTexture: pdt, samples: renderer.capabilities.isWebGL2 ? 4 : 0 });
    var opt = { minFilter: T.LinearFilter, magFilter: T.LinearFilter, type: typ, depthBuffer: false, stencilBuffer: false };
    post.rtBright = new T.WebGLRenderTarget(2, 2, opt);
    post.rtA = new T.WebGLRenderTarget(2, 2, opt);
    post.rtB = new T.WebGLRenderTarget(2, 2, opt);
    post.rtFX = new T.WebGLRenderTarget(2, 2, { minFilter: T.LinearFilter, magFilter: T.LinearFilter, type: T.UnsignedByteType, depthBuffer: false, stencilBuffer: false });
    post.rtSSR = new T.WebGLRenderTarget(2, 2, opt);
    post.matBright = new T.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, threshold: { value: 0.72 } }, vertexShader: VS_QUAD, fragmentShader: FS_BRIGHT, depthTest: false, depthWrite: false });
    post.matBlur = new T.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, dir: { value: new T.Vector2() } }, vertexShader: VS_QUAD, fragmentShader: FS_BLUR, depthTest: false, depthWrite: false });
    post.matFinal = new T.ShaderMaterial({ uniforms: { tBase: { value: null }, tBloom: { value: null }, tAO: { value: WHITE_TEX }, aoStrength: { value: 0 }, exposure: { value: 0.72 }, bloom: { value: 0 }, vignette: { value: 0.62 }, contrast: { value: 1.12 }, saturation: { value: 1.10 }, uDay: { value: 0 } }, vertexShader: VS_QUAD, fragmentShader: FS_FINAL, depthTest: false, depthWrite: false });
    post.matFXAA = new T.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, resolution: { value: new T.Vector2(2, 2) } }, vertexShader: VS_QUAD, fragmentShader: FS_FXAA, depthTest: false, depthWrite: false });
    post.quad = new T.Mesh(new T.PlaneGeometry(2, 2), post.matBright);
    post.quad.frustumCulled = false;
    post.quadScene.add(post.quad);
    ssrInit();
    postSetSize(app.clientWidth, app.clientHeight);
  }
  function postSetSize(w, h) {
    if (!post.quad) return;
    var dpr = renderer.getPixelRatio();
    var fw = Math.max(2, Math.round(w * dpr)), fh = Math.max(2, Math.round(h * dpr));
    var hw = Math.max(2, fw >> 1), hh = Math.max(2, fh >> 1);
    post.w = w; post.h = h;
    post.rtScene.setSize(fw, fh);
    var pdt = post.rtScene.depthTexture;
    if (pdt) { pdt.image.width = fw; pdt.image.height = fh; pdt.needsUpdate = true; }
    post.rtBright.setSize(hw, hh); post.rtA.setSize(hw, hh); post.rtB.setSize(hw, hh);
    if (post.rtFX) post.rtFX.setSize(fw, fh);
    if (post.rtSSR) post.rtSSR.setSize(fw, fh);
    if (ssr.rtMask) ssr.rtMask.setSize(hw, hh);
    if (ssr.mat) ssr.mat.uniforms.resolution.value.set(fw, fh);
    if (post.matFXAA) post.matFXAA.uniforms.resolution.value.set(fw, fh);
  }
  var VS_SSRMASK = 'varying vec3 vN;void main(){vec4 mv=modelViewMatrix*vec4(position,1.0);vN=normalize(normalMatrix*normal);gl_Position=projectionMatrix*mv;}';
  var FS_SSRMASK = 'uniform vec3 uParam;varying vec3 vN;void main(){gl_FragColor=vec4(uParam,1.0);}';
  var FS_SSR = [
    'uniform sampler2D tColor;uniform sampler2D tDepth;uniform sampler2D tNormal;uniform sampler2D tMask;',
    'uniform mat4 projMatrix;uniform mat4 projInv;uniform vec2 resolution;uniform float strength;uniform float uDebug;',
    'varying vec2 vUv;',
    'float hash12(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}',
    'vec3 viewPos(vec2 uv,float d){vec4 c=vec4(uv*2.0-1.0,d*2.0-1.0,1.0);vec4 p=projInv*c;return p.xyz/p.w;}',
    'void main(){',
    '  vec3 base=texture2D(tColor,vUv).rgb;',
    '  float d=texture2D(tDepth,vUv).x;',
    '  if(d>=0.99999){gl_FragColor=vec4(uDebug>0.5?vec3(0.0):base,1.0);return;}',
    '  vec4 M=texture2D(tMask,vUv);',
    '  if(uDebug>0.5&&uDebug<1.5){gl_FragColor=vec4(M.rgb,1.0);return;}',
    '  float wmask=M.b;',
    '  if(wmask<0.01){gl_FragColor=vec4(base,1.0);return;}',
    '  float rough=clamp(M.r,0.0,1.0), metal=clamp(M.g,0.0,1.0);',
    '  vec3 N=normalize(texture2D(tNormal,vUv).rgb*2.0-1.0);',
    '  vec3 P=viewPos(vUv,d);',
    '  vec3 V=normalize(-P);',
    '  vec3 I=normalize(P);',
    '  vec3 R=reflect(I,N);',
    '  if(dot(R,N)<0.0) R=reflect(R,N);',
    '  float ndv=max(dot(N,V),0.0);',
    '  float f0=mix(0.04,1.0,metal);',
    '  float F=f0+(1.0-f0)*pow(1.0-ndv,5.0);',
    '  float rw=1.0-smoothstep(0.38,0.62,rough);',
    '  float weight=wmask*F*strength*rw*(1.0-0.55*rough);',
    '  if(weight<0.002){gl_FragColor=vec4(base,1.0);return;}',
    '  float camDist=-P.z;',
    '  vec3 O=P+N*(0.02+0.01*camDist);',
    '  float start=0.12+0.02*camDist;',
    '  float t=start+0.05*hash12(vUv*resolution);',
    '  float stepLen=0.16+0.03*camDist;',
    '  float maxDist=55.0;',
    '  bool hit=false;vec2 hitUv=vec2(0.0);float hitT=t;float prevT=t;',
    '  for(int i=0;i<26;i++){',
    '    prevT=t;t+=stepLen;stepLen*=1.16;',
    '    if(t>maxDist) break;',
    '    vec3 Rp=O+R*t;',
    '    if(Rp.z>=-0.05) break;',
    '    vec4 cp=projMatrix*vec4(Rp,1.0);',
    '    if(cp.w<=0.0001) break;',
    '    vec2 uv=cp.xy/cp.w*0.5+0.5;',
    '    if(uv.x<0.0||uv.x>1.0||uv.y<0.0||uv.y>1.0) break;',
    '    float sd=texture2D(tDepth,uv).x;',
    '    if(sd>=0.99999) continue;',
    '    vec3 Sp=viewPos(uv,sd);',
    '    float dz=Sp.z-Rp.z;',
    '    float thick=0.35+0.018*t;',
    '    if(dz>0.025&&dz<thick){hit=true;hitUv=uv;hitT=t;break;}',
    '  }',
    '  if(hit){',
    '    float lo=prevT,hi=hitT;',
    '    for(int k=0;k<4;k++){',
    '      float mid=(lo+hi)*0.5;',
    '      vec3 Rp2=O+R*mid;vec4 cp2=projMatrix*vec4(Rp2,1.0);',
    '      if(cp2.w>0.0001){',
    '        vec2 uv2=cp2.xy/cp2.w*0.5+0.5;',
    '        float sd2=texture2D(tDepth,uv2).x;',
    '        if(sd2<0.99999){',
    '          vec3 Sp2=viewPos(uv2,sd2);',
    '          float dz2=Sp2.z-Rp2.z;',
    '          if(dz2>0.025&&dz2<(0.35+0.018*mid)){hi=mid;hitUv=uv2;}else{lo=mid;}',
    '        }else{lo=mid;}',
    '      }else{lo=mid;}',
    '    }',
    '    float edge=smoothstep(0.0,0.05,hitUv.x)*smoothstep(0.0,0.05,1.0-hitUv.x)*smoothstep(0.0,0.06,hitUv.y)*smoothstep(0.0,0.06,1.0-hitUv.y);',
    '    float fade=1.0-smoothstep(maxDist*0.62,maxDist,hitT);',
    '    float rad=0.0015+rough*rough*0.006;',
    '    vec2 texel=1.0/resolution;',
    '    vec3 refl=vec3(0.0);',
    '    refl+=texture2D(tColor,hitUv+texel*vec2(rad,0.0)).rgb;',
    '    refl+=texture2D(tColor,hitUv+texel*vec2(-rad,0.0)).rgb;',
    '    refl+=texture2D(tColor,hitUv+texel*vec2(0.0,rad)).rgb;',
    '    refl+=texture2D(tColor,hitUv+texel*vec2(0.0,-rad)).rgb;',
    '    refl*=0.25;',
    '    float lum=dot(refl,vec3(0.2126,0.7152,0.0722));',
    '    refl*=min(1.0,4.0/max(lum,4.0));',
    '    base+=refl*weight*edge*fade;',
    '  }',
    '  if(uDebug>1.5){gl_FragColor=vec4(wmask,hit?1.0:0.0,clamp(weight,0.0,1.0),1.0);return;}',
    '  gl_FragColor=vec4(base,1.0);',
    '}'
  ].join('\n');
  function ssrInit() {
    if (ssr.mat) return;
    if (!ssr.maskCache) ssr.maskCache = new WeakMap();
    ssr.rtMask = new T.WebGLRenderTarget(2, 2, { minFilter: T.LinearFilter, magFilter: T.LinearFilter, type: T.UnsignedByteType, depthBuffer: true, stencilBuffer: false });
    ssr.mat = new T.ShaderMaterial({
      uniforms: {
        tColor: { value: null }, tDepth: { value: null }, tNormal: { value: null }, tMask: { value: null },
        projMatrix: { value: new T.Matrix4() }, projInv: { value: new T.Matrix4() },
        resolution: { value: new T.Vector2(2, 2) }, strength: { value: ssr.strength }, uDebug: { value: 0 }
      },
      vertexShader: VS_QUAD, fragmentShader: FS_SSR, depthTest: false, depthWrite: false
    });
    ssr.mat.toneMapped = false;
    ssr.zeroMat = new T.ShaderMaterial({
      uniforms: { uParam: { value: new T.Vector3(0, 0, 0) } },
      vertexShader: VS_SSRMASK, fragmentShader: FS_SSRMASK,
      side: T.DoubleSide, depthTest: true, depthWrite: true
    });
    ssr.zeroMat.toneMapped = false;
  }
  function ssrSmooth(a, b, x) {
    var k = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return k * k * (3 - 2 * k);
  }
  function ssrMaskFor(mat) {
    var key = mat;
    var cached = ssr.maskCache.get(key);
    if (cached) return cached;
    var rough = Math.max(0, Math.min(1, mat.roughness === undefined ? 0.8 : mat.roughness));
    var metal = Math.max(0, Math.min(1, mat.metalness === undefined ? 0 : mat.metalness));
    var w = ssrSmooth(0.62, 0.22, rough) * (metal > 0.25 ? 1.0 : 0.5);
    var sm = new T.ShaderMaterial({
      uniforms: { uParam: { value: new T.Vector3(rough, metal, w) } },
      vertexShader: VS_SSRMASK, fragmentShader: FS_SSRMASK,
      side: T.FrontSide, depthTest: true, depthWrite: true
    });
    sm.toneMapped = false;
    ssr.maskCache.set(key, sm);
    return sm;
  }
  // 半分辨率粗糙度/金属度遮罩：仅绘制 PBR 实体，供 SSR 判断哪些像素参与反射
  function ssrMaskPass() {
    if (!ssr.rtMask) return;
    var hidden = [];
    var hide = function (o) { if (o && o.visible) { o.visible = false; hidden.push(o); } };
    hide(typeof sky !== 'undefined' ? sky : null);
    hide(grid); hide(bgG); hide(handlesG); hide(checkG);
    if (typeof snapG !== 'undefined') hide(snapG);
    if (typeof measureG !== 'undefined') hide(measureG);
    var swapped = [], extra = [];
    scene.traverse(function (o) {
      if (!o.visible) return;
      if (o.isSprite || o.isLine || o.isPoints) { o.visible = false; extra.push(o); return; }
      if (!o.isMesh || !o.material) return;
      var mats = Array.isArray(o.material) ? o.material : [o.material];
      var best = null, bestW = -1, bad = false;
      for (var i = 0; i < mats.length; i++) {
        var m = mats[i];
        if (!m) continue;
        if (m.isShaderMaterial || !m.isMeshStandardMaterial) { bad = true; break; }
        if (m.transparent && m.opacity < 0.9) { bad = true; break; }
        if (m.depthWrite === false) { bad = true; break; }
        var rough = Math.max(0, Math.min(1, m.roughness === undefined ? 0.8 : m.roughness));
        var metal = Math.max(0, Math.min(1, m.metalness === undefined ? 0 : m.metalness));
        var w = ssrSmooth(0.62, 0.22, rough) * (metal > 0.25 ? 1.0 : 0.5);
        if (w > bestW) { bestW = w; best = m; }
      }
      // 非 SSR 材质也画成零权重遮罩，保证遮挡关系正确，避免后方金属从粗糙/透明物体中“透出”反射
      swapped.push([o, o.material]);
      o.material = (bad || !best || bestW < 0.02) ? ssr.zeroMat : ssrMaskFor(best);
    });
    var prevBg = scene.background, prevOverride = scene.overrideMaterial;
    var prevClear = renderer.getClearColor(new T.Color()), prevAlpha = renderer.getClearAlpha();
    scene.background = null;
    scene.overrideMaterial = null;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(ssr.rtMask);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.setClearColor(prevClear, prevAlpha);
    scene.background = prevBg;
    scene.overrideMaterial = prevOverride;
    for (var i = 0; i < swapped.length; i++) swapped[i][0].material = swapped[i][1];
    for (var j = 0; j < extra.length; j++) extra[j].visible = true;
    for (var k = 0; k < hidden.length; k++) hidden[k].visible = true;
  }
  function ssrComposite(baseTex) {
    if (!ssr.mat) ssrInit();
    var u = ssr.mat.uniforms;
    u.tColor.value = baseTex;
    u.tDepth.value = ao.rtNormal.depthTexture;
    u.tNormal.value = ao.rtNormal.texture;
    u.tMask.value = ssr.rtMask.texture;
    u.projMatrix.value.copy(camera.projectionMatrix);
    u.projInv.value.copy(camera.projectionMatrixInverse);
    u.strength.value = ssr.strength;
    post.quad.material = ssr.mat;
    renderer.setRenderTarget(post.rtSSR);
    renderer.clear();
    renderer.render(post.quadScene, post.quadCam);
    return post.rtSSR.texture;
  }
  function setPostEnabled(on) {
    post.enabled = !!on;
    if (on) { postInit(); renderer.toneMapping = T.NoToneMapping; }
    else { renderer.toneMapping = T.ACESFilmicToneMapping; renderer.toneMappingExposure = viewerToneExposure; }
  }
  // 诊断钩子 / 运行时开关：辉光默认关闭，__pfSetBloom(true) 可临时开回来看效果
  window.__pfSetPost = function (on) { setPostEnabled(!!on); return post.enabled; };
  window.__pfPostDbg = function () {
    return { enabled: post.enabled, bloom: post.bloomOn, quad: !!post.quad, size: post.rtScene ? post.rtScene.width + 'x' + post.rtScene.height : null,
             toneMapping: renderer.toneMapping, calls: renderer.info.render.calls,
             ao: window.__pfAODbg ? window.__pfAODbg() : null,
             ssr: { enabled: ssr.enabled, strength: ssr.strength, ok: ssr.ok },
             env: { hdr: !!(envRT && envRT.texture && envRT.texture.type === T.HalfFloatType), pmrem: !!envPM, captures: envCaptureCount, dirty: envDirty } };
  };
  window.__pfEnvRefresh = function () { envMarkDirty(); var ok = envCaptureNow(true); return { ok: ok, captures: envCaptureCount }; };
  window.__pfSetSSR = function (on) { ssr.enabled = !!on; return ssr.enabled; };
  window.__pfSSRDebug = function (on) { if (!ssr.mat) ssrInit(); ssr.mat.uniforms.uDebug.value = on === 2 ? 2 : (on ? 1 : 0); return ssr.mat.uniforms.uDebug.value; };
  window.__pfSetSSRStrength = function (v) { ssr.strength = Math.max(0, Math.min(1.5, +v || 0)); if (ssr.mat) ssr.mat.uniforms.strength.value = ssr.strength; return ssr.strength; };
  window.__pfSetBloom = function (on) {
    post.bloomOn = !!on;
    if (post.matFinal) post.matFinal.uniforms.bloom.value = post.bloomOn ? (post.dayMode ? 0.06 : 0.85) : 0;
    return post.bloomOn;
  };
  // 把全分辨率 AO 贴图接到所有 PBR 材质（共享 uniform，只改一次）
  function pfSetAOTexture(tex) {
    pfAOUni.tAO.value = tex || pfWhite1;
    pfAOUni.on.value = tex ? ao.strength : 0;
    pfAOUni.res.value.set(ao.w || 1, ao.h || 1);
  }
  function pfRenderAODebug() {
    if (!ao.quad) aoInit();
    if (!ao.matComp) return;
    ao.matComp.uniforms.debugAO.value = 1;
    ao.matComp.uniforms.tAO.value = ao.rtFull.texture;
    ao.matComp.uniforms.tBase.value = WHITE_TEX;
    ao.matComp.uniforms.strength.value = 0;
    ao.quad.material = ao.matComp;
    renderer.setRenderTarget(null);
    renderer.render(ao.quadScene, ao.quadCam);
  }
  function postRender() {
    if (ao.enabled && !ao.quad) aoInit();
    var needAO = ao.enabled && !!ao.quad;
    var aoTex = null;
    if (needAO) {
      try { aoTex = aoPass(); } catch (e) { console.warn('AO pass 失败', e); needAO = false; aoTex = null; }
    }
    pfSetAOTexture(aoTex);
    if (pfAODebugOn) { pfRenderAODebug(); return; }
    if (!post.enabled) {
      // 未开 UE5 后处理时：AO 已在材质间接光阶段生效，直接原生渲染
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      return;
    }
    if (!post.quad) postInit();
    renderer.setRenderTarget(post.rtScene);
    renderer.render(scene, camera);
    // 屏幕空间反射：复用 AO 法线/深度 + 半分辨率材质遮罩，在 HDR 线性空间叠加近场反射
    // 降级矩阵（V-03）：SSR 只在高档（qLevel>1）跑；不改写 ssr.enabled，升档后自动恢复
    var baseTex = post.rtScene.texture;
    if (ssr.enabled && ssr.ok && qLevel > 1) {
      try {
        if (!ao.quad) aoInit();
        if (ao.ok) {
          if (!needAO) { try { aoRenderNormals(); } catch (e0) {} }
          camera.updateMatrixWorld();
          camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
          ssrMaskPass();
          baseTex = ssrComposite(baseTex);
        }
      } catch (e) { ssr.ok = false; console.warn('SSR pass 失败', e); baseTex = post.rtScene.texture; }
    }
    // 辉光：低档（qLevel===0）整段跳过（省 5 个全屏 pass），tBloom 接黑贴图而不是沿用旧贴图
    var bloomActive = post.bloomOn && qLevel > 0;
    if (bloomActive) {
      post.quad.material = post.matBright;
      post.matBright.uniforms.tDiffuse.value = baseTex;
      renderer.setRenderTarget(post.rtBright); renderer.render(post.quadScene, post.quadCam);
      var q = post.matBlur.uniforms;
      post.quad.material = post.matBlur;
      q.tDiffuse.value = post.rtBright.texture; q.dir.value.set(1.2 / post.rtBright.width, 0);
      renderer.setRenderTarget(post.rtA); renderer.render(post.quadScene, post.quadCam);
      q.tDiffuse.value = post.rtA.texture; q.dir.value.set(0, 1.2 / post.rtA.height);
      renderer.setRenderTarget(post.rtB); renderer.render(post.quadScene, post.quadCam);
      q.tDiffuse.value = post.rtB.texture; q.dir.value.set(2.4 / post.rtB.width, 0);
      renderer.setRenderTarget(post.rtA); renderer.render(post.quadScene, post.quadCam);
      q.tDiffuse.value = post.rtA.texture; q.dir.value.set(0, 2.4 / post.rtA.height);
      renderer.setRenderTarget(post.rtB); renderer.render(post.quadScene, post.quadCam);
      post.matFinal.uniforms.tBloom.value = post.rtB.texture;
    } else {
      post.matFinal.uniforms.tBloom.value = BLACK_TEX;
    }
    post.quad.material = post.matFinal;
    post.matFinal.uniforms.tBase.value = baseTex;
    // AO 已在 PBR 材质内部只作用于间接光；最终调色不再整体乘 AO
    post.matFinal.uniforms.tAO.value = WHITE_TEX;
    post.matFinal.uniforms.aoStrength.value = 0;
    // 先合成到 LDR 缓冲，再过 FXAA 收边，最后输出到屏幕（与 UE5 风格页 MSAA + FXAA 的双重抗锯齿一致）
    // 降级矩阵（V-03）：最低档（qLevel===0）跳过 rtFX 与 FXAA，合成结果直接上屏；升档自动恢复完整路径
    if (qLevel === 0) {
      renderer.setRenderTarget(null);
      renderer.render(post.quadScene, post.quadCam);
    } else {
      renderer.setRenderTarget(post.rtFX); renderer.render(post.quadScene, post.quadCam);
      post.quad.material = post.matFXAA;
      post.matFXAA.uniforms.tDiffuse.value = post.rtFX.texture;
      renderer.setRenderTarget(null); renderer.render(post.quadScene, post.quadCam);
    }
  }

  function resize() {
    // 折叠/隐藏瞬间视口可能为 0，防 0 容错避免 aspect=NaN 让相机投影矩阵失效
    const w = Math.max(1, app.clientWidth), h = Math.max(1, app.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    postSetSize(w, h);
    aoSetSize(w, h);
    // 视口变化（含跨屏 DPI 变化）后按自适应质量档重算像素比
    try { applyQuality(); } catch (eA) {}
    // 视口变化且用户尚未手动操作时，重新计算当前初始概览取景距离
    try { pfOnViewportResize(); } catch (e) {}
  }
  window.addEventListener('resize', resize);
  var viewerPaused = false;   // 详情关闭时由上层页面通知暂停渲染
  /* 自适应质量 + 降级矩阵（V-03）：帧间隔持续偏高就降档，流畅时逐级恢复；只在 viewer 模式生效，编辑器保持全质量。
   * 档位效果（applyQuality 管像素比/AO/阴影贴图尺寸，postRender 管 SSR/Bloom/FXAA 的 pass 门控，不改写 post.bloomOn / ssr.enabled）：
   *   高档 2：dpr=min(2,dpr)    AO 按 ao.want  SSR 开  Bloom 开  FXAA 开  阴影 4096
   *   中档 1：dpr=min(1.25,dpr) AO 开         SSR 关  Bloom 开  FXAA 开  阴影 2048
   *   低档 0：dpr=min(0.8,dpr)  AO 关         SSR 关  Bloom 关  FXAA 关  阴影 1024
   * 任何档位都不关 shadowMap 总开关 —— ①关 shadowMap 后已编译的材质不会自动重编译，阴影回不来；只调贴图尺寸；
   * ②60Hz 垂直同步下平均帧间隔恒为 16.7ms，恢复阈值 (<18ms) 只在实测更快时升档，避免永久低画质；
   * ③进站加载/全息转场期间帧率天然偏低，不参与采样，避免转场把画质档位拉低。
   * 已接受折中：post.rtScene / ao.rtScene 的 MSAA 4x 在创建时固定（见 postInit / aoInit），运行期降档不重建 RT，
   *              避免缩放抖动与 RT 资源反复重分配；降档靠像素比 + pass 裁剪拿到主要收益。 */
  var qLevel = 2, qCheck = 0, qFrames = 0, qTime = 0, qLast = 0;
  var qAuto = true;            // 手动 __pfSetQuality(0/1/2) 后置 false（自适应不再改档），'auto' 恢复自适应
  var qShadowSize = 4096;      // 当前档位阴影贴图边长（实际值以 sun.shadow.mapSize 为准，预热期间会临时缩到 256）
  function setShadowQuality(size) {
    var sz = Math.max(256, Math.min(8192, Math.round(+size || 4096)));
    if (typeof sun !== 'undefined' && sun && sun.shadow) {
      if (sun.shadow.mapSize.x !== sz || sun.shadow.mapSize.y !== sz) {
        // three 在 shadow.map 非空时直接复用旧贴图，只改 mapSize 不会重建：必须显式释放旧 map 再改尺寸
        if (sun.shadow.map) { try { sun.shadow.map.dispose(); } catch (e) {} sun.shadow.map = null; }
        sun.shadow.mapSize.set(sz, sz);
      }
    }
    qShadowSize = sz;
    return sz;
  }
  function applyQuality() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (qLevel === 0) renderer.setPixelRatio(Math.min(0.8, dpr));
    else renderer.setPixelRatio(qLevel === 1 ? Math.min(1.25, dpr) : dpr);
    postSetSize(app.clientWidth, app.clientHeight);
    aoSetSize(app.clientWidth, app.clientHeight);
    ao.perfOk = qLevel > 0;               // 最低质量档关掉 AO 保帧率
    ao.enabled = ao.want && ao.perfOk;
    setShadowQuality(qLevel === 0 ? 1024 : qLevel === 1 ? 2048 : 4096);
    try { loopSchedule(); } catch (eQ) {}   // 画质变更后确保主循环在跑（暂停中由 loopPausedNow 拦截，不会强行恢复）
  }
  function adaptQuality(now) {
    if (!VIEWER) return;
    // 手动指定档位期间不做自适应（避免诊断/验收脚本刚设的档位被帧率采样改掉）
    if (!qAuto) { qLast = 0; qFrames = 0; qTime = 0; qCheck = now; return; }
    // 点云等待/分片预热阶段帧间隔天然偏长（着色器分片编译），同样不参与采样，避免把画质档位拉低
    if ((pfHolo && pfHolo.on) || (pfPreview && (pfPreview.pts || pfPreview.target > 0))) { qLast = 0; qFrames = 0; qTime = 0; qCheck = now; return; }
    if (qLast) { qFrames++; qTime += Math.min(100, now - qLast); }
    qLast = now;
    if (now - qCheck < 1800 || qFrames < 20) return;
    qCheck = now;
    const avg = qTime / qFrames;
    qFrames = 0; qTime = 0;
    if (avg > 21 && qLevel > 0) { qLevel--; applyQuality(); }
    else if (avg < 18 && qLevel < 2) { qLevel++; applyQuality(); }
  }
  // 画质诊断钩子（V-03）：ssr/bloom/fxaa 返回「当前档位下实际是否生效」——后处理链未启用（编辑器默认）时一律 false
  window.__pfQualityInfo = function () {
    var postOn = !!post.enabled;
    return {
      level: qLevel, auto: qAuto,
      dpr: Math.round(renderer.getPixelRatio() * 1000) / 1000,
      ao: !!(ao.want && ao.perfOk),
      ssr: !!(postOn && ssr.enabled && ssr.ok && qLevel > 1),
      bloom: !!(postOn && post.bloomOn && qLevel > 0),
      fxaa: !!(postOn && qLevel > 0),
      shadow: (typeof sun !== 'undefined' && sun && sun.shadow) ? sun.shadow.mapSize.x : qShadowSize,
      post: postOn,
      running: !!loopOn,
      paused: !!viewerPaused,
      holo: !!(pfHolo && pfHolo.on)
    };
  };
  // 0/1/2 手动锁定档位（不再自适应），'auto' 恢复自适应
  window.__pfSetQuality = function (lvl) {
    if (lvl === 'auto' || lvl == null) { qAuto = true; qLast = 0; qFrames = 0; qTime = 0; qCheck = performance.now(); return window.__pfQualityInfo(); }
    var n = Math.round(+lvl);
    if (isNaN(n)) return window.__pfQualityInfo();
    n = Math.max(0, Math.min(2, n));
    qAuto = false;
    qLevel = n;
    try { applyQuality(); } catch (e) {}
    return window.__pfQualityInfo();
  };
  function loopPausedNow() {
    if (document.hidden) return true;   // 页面不可见（最小化/切后台/宿主隐藏）：rAF 本来就不触发，停掉调度不空转
    if (VIEWER && viewerPaused && !(pfHolo && pfHolo.on)) return true;
    return false;
  }
  var loopRaf = 0, loopOn = false;
  function loopSchedule() {
    if (loopRaf) return;
    if (loopPausedNow()) { loopOn = false; return; }
    loopOn = true;
    loopRaf = requestAnimationFrame(loop);
  }
  function loopStop() {
    if (loopRaf) { try { cancelAnimationFrame(loopRaf); } catch (e) {} loopRaf = 0; }
    loopOn = false;
    qLast = 0; qFrames = 0; qTime = 0;
  }
  var pfPreview = { pts: null, mat: null, pivot: null, opacity: 0, target: 0, baseSize: 0.4, token: 0, last: 0,
    userMoved: false, yMin: 0, yMax: 1, floatAmp: 0.05, n: 0,
    holo: 0, holoTarget: 0 };   // 点云预览状态（首帧 loop 同步执行前就要就绪）；userMoved=等待期用户是否手动动过镜头
  // 让出主线程一帧：先等 rAF（主循环渲染一帧、处理输入事件），再排一个宏任务，保证真正画过一帧后继续
  window.__pfNextPaint = function (cb) {
    var done = false;
    var fin = function () { if (!done) { done = true; cb(); } };
    try { loopSchedule(); } catch (e0) {}   // 主循环可能处于停 rAF 状态（暂停/隐藏）：先确保恢复再等帧
    requestAnimationFrame(function () { setTimeout(fin, 0); });
    setTimeout(fin, 80);
  };
  function loop(now) {
    loopRaf = 0;
    // 暂停/页面隐藏时不重新调度（停 rAF，不再每帧空转）；恢复由 loopSchedule 触发
    if (loopPausedNow()) { loopOn = false; qLast = 0; qFrames = 0; qTime = 0; return; }
    loopOn = true;
    loopRaf = requestAnimationFrame(loop);
    applyKeys();
    stepZoomDamp();   // 缩放阻尼逼近（每帧平滑拉向滚轮目标）
    if (VIEWER) pfPreviewTick(now || performance.now());
    updateSnapMark();
    var nowT = now || performance.now();
    adaptQuality(nowT);
    if (VIEWER && pfHolo && pfHolo.on) pfHoloTick(nowT);
    // 环境反射按需重拍：编辑后 260ms 空闲合并一次（主题/站点变化触发的 envMarkDirty/envCaptureNow 仍是即时的）；
    // 观察中心移动超过 7m 且距上次捕捉 ≥2s（V-03：原 800ms 节流在连续旋转/平移时仍会频繁重拍 CubeCamera+PMREM）
    if (envDirty && nowT - envLastTry > 260) envCaptureNow();
    else if (nowT - envLastCapture > 2000 && cam.target.distanceTo(envLastPos) > 7) envMarkDirty();
    // 三维网格光场：贴着当前站场地面标高（groundY 随切站变化），高亮中心跟随观察目标
    if (deepBgG && deepBgG.visible) pfDeepGridSync();
    postRender();
  }
  loop(performance.now());
  // 页面重新可见时恢复主循环（隐藏期间 rAF 停调度；viewer 暂停中由 loopPausedNow 拦截）
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { try { loopSchedule(); } catch (e) {} } });
  envMarkDirty();
  window.PF = { T: T, ST: ST, DEV_NOZ: DEV_NOZ, AUTO_NOZ: AUTO_NOZ, rebuild: rebuild, finishDraw: finishDraw, setMode: setMode, nid: nid, world: world, modelsG: modelsG, buildPath: buildPath, cam: cam, applyCam: applyCam, camera: camera, renderer: renderer, handlesG: handlesG, grid: grid, checkG: checkG, exportGLB: exportGLB, exportDXF: exportDXF, exportBOM: exportBOM, buildBOM: buildBOM, collectStats: collectStats, exportPNG: exportPNG, applyState: applyState, applyUI: applyUI, serialize: serialize, uiState: uiState, switchTab: switchTab, checkConnections: checkConnections, doUndo: doUndo, doRedo: doRedo, bgG: bgG, showProps: showProps, setSel: setSel, placeValve: placeValve, placeFlange: placeFlange, pushUndo: pushUndo, demo: demo, demoScene: demoScene, demoOld: demoOld, pick: pick, pickLoose: pickLoose, importModelFile: fbxImportFile, addModel: fbxAddModel, restoreModels: fbxRestoreModels, focusModel: fbxFocus, deleteModel: fbxDelete, reloadModelTex: fbxReloadTex, addTexFiles: fbxAddTexFiles, PROJ: PROJ, projList: projRead, projEnsure: projEnsure, projSwitch: projSwitch, projCreate: projCreate, projDuplicate: projDuplicate, projRename: projRename, projDelete: projDelete, projSaveCurrent: projSaveCurrent, projRead: projRead, projWrite: projWrite, projExport: projExport, projImport: projImport, publishStation: publishStation, pickPubDir: pickPubDir, renderPubUI: renderPubUI, makePreview: makeScenePreview, pubSetDir: function (h, perm) { setPubDirState(h, perm || 'granted'); }, pubState: function () { return { dir: PUB_DIR ? PUB_DIR.name : '', perm: PUB_DIR_PERM }; }, renderProjUI: renderProjUI, valveMesh: valveMesh, valveThumb: valveThumb, applyWorldUV: applyWorldUV, worldUVGeo: worldUVGeo, UV_TILE: UV_TILE, UV_TEX: UV_TEX, MAT: MAT, valveBodyRadius: valveBodyRadius, ladderMesh: ladderMesh };
  /* ---------------- 受保护的 GPU 资源释放入口（V-02） ----------------
     幂等：重复调用返回 false。只释放渲染器与后期/环境 RT；调用方负责页面生命周期（pagehide / 宿主销毁）。
     编辑器正常刷新与截图导出（exportPNG 同步 render→toDataURL）不经过这里，不受影响。 */
  var pfDisposed = false;
  function pfDispose() {
    if (pfDisposed) return false;
    pfDisposed = true;
    try { loopStop(); } catch (e0) {}
    try { cancelCamAnim(); } catch (e1) {}
    function dropRT(rt) { if (rt && typeof rt.dispose === 'function') { try { rt.dispose(); } catch (e) {} } }
    try {
      dropRT(post.rtScene); dropRT(post.rtBright); dropRT(post.rtA); dropRT(post.rtB); dropRT(post.rtFX); dropRT(post.rtSSR);
      dropRT(ao.rtScene); dropRT(ao.rtNormal); dropRT(ao.rtAO); dropRT(ao.rtBlur); dropRT(ao.rtBlurB); dropRT(ao.rtFull);
      dropRT(ssr.rtMask); dropRT(typeof warmRT !== 'undefined' ? warmRT : null);
      dropRT(envRT); dropRT(envPM); if (envPMGen && envPMGen.dispose) { try { envPMGen.dispose(); } catch (e) {} }
    } catch (e2) {}
    try { renderer.dispose(); } catch (e3) {}
    return true;
  }
  PF.dispose = pfDispose;
  // 页面卸载（宿主销毁 webview / 导航离开）时释放一次；pagehide 不触发于普通编辑与截图导出
  try { window.addEventListener('pagehide', function () { try { pfDispose(); } catch (ePD) {} }); } catch (ePH) {}
  boot();

  /* ---------------- 统一相机缓动引擎：缩放 / 视角切换 / 旋转惯性共用 ---------------- */
  function camEaseOut(t) { return 1 - Math.pow(1 - t, 3); }
  // 把相机从当前状态平滑过渡到目标状态（可只给部分字段）
  function glideCam(to, dur, ease, done) {
    if (pfReducedMotion) dur = 1;   // 系统要求减少动态效果：镜头直接到位
    var from = { theta: cam.theta, phi: cam.phi, radius: cam.radius,
                 tx: cam.target.x, ty: cam.target.y, tz: cam.target.z };
    var goal = {
      theta: to.theta !== undefined ? to.theta : from.theta,
      phi: to.phi !== undefined ? to.phi : from.phi,
      radius: to.radius !== undefined ? to.radius : from.radius,
      tx: to.tx !== undefined ? to.tx : from.tx,
      ty: to.ty !== undefined ? to.ty : from.ty,
      tz: to.tz !== undefined ? to.tz : from.tz
    };
    var t0 = performance.now(), fn = ease || camEaseOut;
    function step(now) {
      var k = Math.min(1, Math.max(0, (now - t0) / dur)), e = fn(k);
      cam.theta = from.theta + (goal.theta - from.theta) * e;
      cam.phi = from.phi + (goal.phi - from.phi) * e;
      cam.radius = from.radius + (goal.radius - from.radius) * e;
      cam.target.set(from.tx + (goal.tx - from.tx) * e,
                     from.ty + (goal.ty - from.ty) * e,
                     from.tz + (goal.tz - from.tz) * e);
      applyCam();
      if (k < 1) glideCam.raf = requestAnimationFrame(step);
      else { glideCam.raf = null; if (done) done(); }
    }
    if (glideCam.raf) cancelAnimationFrame(glideCam.raf);
    glideCam.raf = requestAnimationFrame(step);
  }
  glideCam.raf = null;
  function stopGlide() { if (glideCam.raf) { cancelAnimationFrame(glideCam.raf); glideCam.raf = null; } }
  PF.glideCam = glideCam;
  PF.stopGlide = stopGlide;

  /* ---------------- 交付版：进站相机俯冲，衔接主界面地图的拉近 ---------------- */
  var diveTarget = null;   // 由 buildStationScene 写入的最终相机参数
  var diveAnim = null;
  var diveAnim = null;
  function setCam(o) {
    cam.radius = o.radius; cam.phi = o.phi; cam.theta = o.theta;
    cam.target.set(o.tx, o.ty, o.tz);
    applyCam();
  }
  // 从当前镜头（初始概览）平滑推进到最终站点视角；不再重置起点，避免阶段切换回跳
  function playDive(dur) {
    if (!diveTarget) return;
    if (pfPreview.userMoved || (pfView && pfView.userMoved)) return;
    var t = diveTarget;
    if (diveAnim) cancelAnimationFrame(diveAnim);
    var from = { theta: cam.theta, phi: cam.phi, radius: cam.radius,
                 tx: cam.target.x, ty: cam.target.y, tz: cam.target.z };
    function easeInOutCubic(x) { return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }
    var t0 = performance.now();
    function step(now) {
      var k = Math.min(1, Math.max(0, (now - t0) / dur));
      var e = easeInOutCubic(k);
      cam.radius = from.radius + (t.radius - from.radius) * e;
      cam.phi = from.phi + (t.phi - from.phi) * e;
      cam.theta = from.theta + (t.theta - from.theta) * e;
      cam.target.set(from.tx + (t.tx - from.tx) * e,
                     from.ty + (t.ty - from.ty) * e,
                     from.tz + (t.tz - from.tz) * e);
      applyCam();
      if (k < 1) diveAnim = requestAnimationFrame(step);
      else {
        diveAnim = null;
        if (pfView) {
          pfView.advancing = false;
          if (pfView.maxRadiusLimit != null) cam.maxRadius = pfView.maxRadiusLimit;
        }
      }
    }
    diveAnim = requestAnimationFrame(step);
  }

  // 统一取消所有相机动画：滚轮/视角/俯冲/旋转之间互斥，避免多段 rAF 同时写 cam 造成抖动或反向
  function cancelCamAnim() {
    stopGlide();
    if (diveAnim) { cancelAnimationFrame(diveAnim); diveAnim = null; }
    stopOrbitInertia();
    if (PF._spinStopper) PF._spinStopper();
    zoomDamp = null;   // 视角/俯冲/旋转接管时清掉缩放阻尼，避免相机被两处同时拉扯
  }
  PF.cancelCamAnim = cancelCamAnim;
  // 进站俯冲开始时停掉其它动画，避免与残留缓动/旋转打架
  var _origPlayDive = playDive;
  playDive = function (dur) {
    stopGlide();
    stopOrbitInertia();
    if (PF._spinStopper) PF._spinStopper();
    zoomDamp = null;
    _origPlayDive(pfReducedMotion ? 1 : dur);   // 系统要求减少动态效果：直接切到目标机位，不做推镜
  };

  /* ---------------- 交付版：按站场配置生成差异化三维场景 ---------------- */
  // 回传通道：Electron webview 走独立进程，需用 preload 暴露的 bridge；
  // 浏览器 iframe 仍走 parent.postMessage。两条路径并存，互不影响。
  function pfReply(d) {
    if (window.__viewerBridge && typeof window.__viewerBridge.post === 'function') {
      try { window.__viewerBridge.post(d); return; } catch (err) {}
    }
    try { window.parent.postMessage(d, location.protocol === 'file:' ? '*' : location.origin); } catch (err) {}
  }
  /* ---------------- 交付版：整场全息生成动画（两段式，自下而上） ----------------
     ① 线框生成：真实站场（world + modelsG）以全息着色器整体绘制，自下而上扫描「打印」出三维全息线框；
     ② 停留片刻后实体化：真实网格由下往上逐层解裁剪显现（材质挂水平裁剪面），全息层同步自下而上消隐，
        扫描面再次自下而上扫过，像把实体从底部「打印」出来。
     全息层是共享几何体的镜像网格（不复制顶点、不改真实材质）；裁剪面常驻材质（裁到无限高时不生效），
     避免阶段切换时重编译着色器。实体化完成时回传 pf-holo-done，上层收起加载层 HUD。 */
  var pfHolo = { on: false, grp: null, mat: null, scan: null, scanMat: null, grid: null,
    rings: null, parts: null, partMat: null,
    real: [], t0: 0, tPhase: 0, phase: 'in', reveal: 0, solid: 0, y0: 0, span: 1, lut: null,
    sMin: 0, sSpan: 1, tx: 0, tz: 0, cx: 0, cz: 0, hideConst: -1e6,
    durIn: 1900, durHold: 240, durSolid: 1500, durFade: 320, advanceDur: 1250,
    scale: 30, detail: 1,
    bg: null, fog: null, hasBg: false, skyVis: false, shown: false, clipPlane: null, mats: [] };
  // 全息材质（线框 / 扫描面 / 参考网格 / 粒子）全局复用：不再每次切站新建+销毁，避免点击瞬间同步编译多个着色器程序
  var pfHoloMatCache = null, pfHoloScanMatCache = null, pfHoloGridMatCache = null, pfHoloMatsWarm = false;
  var pfHoloParticleMatCache = null, pfHoloParticleGeoCache = null, pfHoloRingGeoCache = null;
  // 减少动态效果 / 低性能设备：关闭色散、粒子与高频闪烁，保留核心扫描生成与实体化
  var pfReducedMotion = false;
  try { pfReducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (eRM) {}
  var pfLowPerf = pfReducedMotion || (function () {
    try {
      var hc = navigator.hardwareConcurrency, dm = navigator.deviceMemory;
      return (hc && hc <= 2) || (dm && dm <= 2);
    } catch (eLP) { return false; }
  })();
  function pfPerfDetail() { return (pfLowPerf || qLevel === 0) ? 0 : 1; }

  function pfHoloMat() {
    if (pfHoloMatCache) return pfHoloMatCache;
    return (pfHoloMatCache = new T.ShaderMaterial({
      transparent: true, depthWrite: false, depthTest: true,
      blending: T.AdditiveBlending, side: T.DoubleSide,
      uniforms: {
        uTime: { value: 0 }, uReveal: { value: 0 }, uSolid: { value: 0 }, uFade: { value: 1 },
        uY0: { value: 0 }, uSpan: { value: 1 }, uColor: { value: new T.Color(0x3fc6ff) },
        uHiColor: { value: new T.Color(0xcaf6ff) },
        uTiltX: { value: 0 }, uTiltZ: { value: 0 }, uCx: { value: 0 }, uCz: { value: 0 },
        uScale: { value: 30 }, uDetail: { value: 1 }, uDither: { value: 0.03 }
      },
      vertexShader: [
        'varying vec3 vWP; varying vec3 vN; varying vec3 vV;',
        'void main(){',
        '  vec4 wp = modelMatrix * vec4(position, 1.0);',
        '  vWP = wp.xyz;',
        '  vN = normalize(mat3(modelMatrix) * normal);',
        '  vV = cameraPosition - wp.xyz;',
        '  gl_Position = projectionMatrix * viewMatrix * wp;',
        '}'
      ].join('\n'),
      fragmentShader: [
        'uniform float uTime, uReveal, uSolid, uFade, uY0, uSpan, uTiltX, uTiltZ, uCx, uCz;',
        'uniform float uScale, uDetail, uDither;',
        'uniform vec3 uColor, uHiColor;',
        'varying vec3 vWP; varying vec3 vN; varying vec3 vV;',
        'float pfHash(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }',
        'void main(){',
        // 扫描前沿：竖直为主、略带水平倾斜的斜面 s = y + tx*(x-cx) + tz*(z-cz)，
        // 同高度的水平管道因此沿长度方向依次显现，而不是整片同时冒出
        '  float sv = vWP.y + uTiltX * (vWP.x - uCx) + uTiltZ * (vWP.z - uCz);',
        '  float h = (sv - uY0) / max(0.001, uSpan);',
        '  float rev = uReveal * 1.03;',
        '  if (h > rev) discard;',
        // 实体化：噪声抖动溶解（避免整片硬切）；边界以下按噪声概率逐步剔除
        '  if (uSolid > 0.0005) {',
        '    float edge0 = uSolid - uDither;',
        '    if (h < edge0) discard;',
        '    if (h < uSolid) {',
        '      float n = pfHash(floor(vWP * (6.0 + clamp(uScale * 0.12, 0.0, 10.0))));',
        '      float k = (h - edge0) / max(0.0001, uDither);',
        '      if (n > k) discard;',
        '    }',
        '  }',
        '  vec3 N = normalize(vN + vec3(0.0, 0.0001, 0.0));',
        '  vec3 V = normalize(vV);',
        '  float ndv = abs(dot(N, V));',
        '  float fr = pow(1.0 - ndv, 2.6);',
        '  float fr2 = pow(1.0 - ndv, 5.0);',
        // 低透明度体积填充：让模型有体积感，但明显暗于轮廓与扫描前沿
        '  float fill = 0.055 + 0.045 * (0.5 + 0.5 * dot(N, normalize(vec3(0.35, 0.8, 0.5))));',
        // 细密扫描线：按模型高度归一化，小模型不过密、大模型不过疏
        '  float scan = 0.5 + 0.5 * sin(h * 96.0 - uTime * 3.2);',
        // 缓慢上移的宽扫描光带
        '  float bandPos = fract(uTime * 0.055);',
        '  float band = smoothstep(0.14, 0.0, abs(h - bandPos)) * 0.5;',
        // 生成前沿：细亮线 + 柔和拖尾
        '  float frontLine = smoothstep(rev - 0.014, rev, h);',
        '  float trail = smoothstep(rev - 0.17, rev, h) * (1.0 - smoothstep(rev - 0.014, rev, h));',
        // 实体化前沿：亮边 + 柔和拖尾
        '  float sFront = (1.0 - smoothstep(0.0, 0.022, h - uSolid)) * step(0.001, uSolid) * step(h, uSolid + 0.022);',
        '  float sTrail = (1.0 - smoothstep(0.0, 0.16, h - uSolid)) * step(0.001, uSolid) * step(h, uSolid);',
        // 结构网格线：间距随模型尺度自适应
        '  float gstep = clamp(uScale / 22.0, 0.6, 3.2);',
        '  vec3 gp = vWP / gstep;',
        '  float gx = step(0.962, fract(gp.x));',
        '  float gy = step(0.962, fract(gp.y));',
        '  float gz = step(0.962, fract(gp.z));',
        '  float grid = clamp(gx + gy + gz, 0.0, 1.0);',
        // 克制的呼吸；高性能档位才有极轻微高频闪烁
        '  float breathe = 0.88 + 0.12 * sin(uTime * 1.45);',
        '  float flicker = 1.0 + (uDetail > 0.5 ? 0.035 * sin(uTime * 16.0 + vWP.x * 2.3 + vWP.z * 1.7) : 0.0);',
        // 极克制的边缘色散（低性能/减少动态效果时关闭）
        '  vec3 disp = vec3(0.10, 0.015, -0.015) * fr2 * uDetail;',
        '  vec3 base = uColor * (fill * 0.8 + fr * 1.35 + scan * 0.06 + grid * 0.55 + trail * 0.85 + band * 0.4 + sTrail * 0.5);',
        '  vec3 hi = uHiColor * (frontLine * 2.1 + sFront * 1.9 + fr * 0.45 + grid * 0.16 + scan * 0.02);',
        '  vec3 col = (base + hi + disp) * breathe * flicker;',
        '  float a = (fill * 0.55 + fr * 0.62 + scan * 0.04 + grid * 0.4 + frontLine * 0.7 + trail * 0.5 + band * 0.2 + sFront * 0.65 + sTrail * 0.22) * uFade;',
        '  col = min(col, vec3(1.7));',
        '  gl_FragColor = vec4(col * uFade, clamp(a, 0.0, 0.94));',
        '}'
      ].join('\n')
    }));
  }
  // 扫描面：随生成高度上移的柔和发光面（亮边框 + 柔光边 + 自适应行波网格）
  function pfHoloScanMat() {
    if (pfHoloScanMatCache) return pfHoloScanMatCache;
    return (pfHoloScanMatCache = new T.ShaderMaterial({
      transparent: true, depthWrite: false, depthTest: true,
      blending: T.AdditiveBlending, side: T.DoubleSide,
      uniforms: { uTime: { value: 0 }, uFade: { value: 1 }, uScale: { value: 30 }, uDetail: { value: 1 }, uLineFreq: { value: 96 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: [
        'uniform float uTime, uFade, uScale, uDetail, uLineFreq; varying vec2 vUv;',
        'void main(){',
        '  vec2 d = min(vUv, 1.0 - vUv);',
        '  float edgeDist = min(d.x, d.y);',
        // 扫描面只保留边缘亮线 + 柔和内晕 + 很淡的行波网格，内部通透，避免大平面盖住模型主体
        '  float border = smoothstep(0.03, 0.0, edgeDist);',
        '  float glow = exp(-edgeDist * 26.0) * 0.10;',
        '  float interior = smoothstep(0.5, 0.0, edgeDist);',
        '  float lines = smoothstep(0.9, 1.0, sin(vUv.x * uLineFreq + uTime * 2.4) * 0.5 + 0.5);',
        '  float lines2 = smoothstep(0.92, 1.0, sin(vUv.y * uLineFreq * 0.85 - uTime * 1.9) * 0.5 + 0.5);',
        '  float grid = max(lines, lines2) * 0.02 * interior;',
        '  float pulse = 0.86 + 0.14 * sin(uTime * 2.2);',
        '  float a = (glow + border * 0.34 + grid) * uFade * pulse;',
        '  vec3 col = mix(vec3(0.10, 0.58, 1.0), vec3(0.76, 0.96, 1.0), border) * 0.92;',
        '  gl_FragColor = vec4(col * uFade, clamp(a, 0.0, 0.85));',
        '}'
      ].join('\n')
    }));
  }
  function pfHoloGridMat() {
    if (pfHoloGridMatCache) return pfHoloGridMatCache;
    return (pfHoloGridMatCache = new T.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending }));
  }
  // 粒子光尘材质/共享几何（单位盒内随机点，按站点包围盒缩放复用；低性能或减少动态效果时不启用）
  function pfHoloParticleMat() {
    if (pfHoloParticleMatCache) return pfHoloParticleMatCache;
    return (pfHoloParticleMatCache = new T.ShaderMaterial({
      transparent: true, depthWrite: false, depthTest: true, blending: T.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 }, uReveal: { value: 0 }, uSolid: { value: 0 }, uFade: { value: 1 },
        uSize: { value: 0.12 }, uHalfH: { value: 400 }, uDetail: { value: 1 }
      },
      vertexShader: [
        'uniform float uTime, uReveal, uSolid, uFade, uSize, uHalfH, uDetail;',
        'attribute float aRnd;',
        'varying float vA;',
        'void main(){',
        '  vec3 p = position;',
        '  float h = p.y;',
        '  float rise = fract(h + uTime * (0.018 + aRnd * 0.012));',
        '  p.y = rise;',
        '  p.x += sin(uTime * 0.6 + aRnd * 41.0) * 0.02;',
        '  p.z += cos(uTime * 0.5 + aRnd * 27.0) * 0.02;',
        '  vec4 wp = modelMatrix * vec4(p, 1.0);',
        '  vec4 mv = viewMatrix * wp;',
        '  gl_Position = projectionMatrix * mv;',
        '  float dist = max(1.0, -mv.z);',
        '  float tw = 0.55 + 0.45 * sin(uTime * 1.8 + aRnd * 63.0);',
        '  gl_PointSize = uSize * (0.7 + aRnd * 0.8) * (0.75 + 0.35 * tw) * (uHalfH / dist);',
        '  float hh = rise * 0.92 + 0.04;',
        '  float vis = step(hh, uReveal * 1.02);',
        '  if (uSolid > 0.001) vis *= smoothstep(uSolid - 0.03, uSolid + 0.07, hh);',
        '  vA = vis * uFade * (0.35 + 0.65 * tw) * (0.55 + 0.45 * uDetail);',
        '}'
      ].join('\n'),
      fragmentShader: [
        'varying float vA;',
        'void main(){',
        '  vec2 c = gl_PointCoord - 0.5;',
        '  float d = length(c);',
        '  float a = smoothstep(0.5, 0.05, d);',
        '  if (a <= 0.001 || vA <= 0.001) discard;',
        '  gl_FragColor = vec4(vec3(0.55, 0.90, 1.0) * (0.9 + vA * 0.8), a * vA);',
        '}'
      ].join('\n')
    }));
  }
  function pfHoloParticleGeo() {
    if (pfHoloParticleGeoCache) return pfHoloParticleGeoCache;
    var N = 280, pos = new Float32Array(N * 3), rnd = new Float32Array(N), acc = 0;
    for (var i = 0; i < N; i++) {
      acc = (acc + 0.6180339887) % 1;
      var a = acc * 6.2831853;
      var r = Math.sqrt((i * 0.7548776662) % 1);
      pos[i * 3] = Math.cos(a) * 0.5 * r;
      pos[i * 3 + 1] = (i * 0.5698402909) % 1;
      pos[i * 3 + 2] = Math.sin(a) * 0.5 * r;
      rnd[i] = ((acc * 9301 + 0.31 * (i % 89)) % 1 + 1) % 1;
    }
    var g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.setAttribute('aRnd', new T.BufferAttribute(rnd, 1));
    pfHoloParticleGeoCache = g;
    return g;
  }
  // 地面刻度环：共享单位圆几何（XZ 平面，半径 1），按站点尺寸缩放
  function pfHoloRingGeo() {
    if (pfHoloRingGeoCache) return pfHoloRingGeoCache;
    var N = 72, pos = new Float32Array((N + 1) * 3), col = new Float32Array((N + 1) * 3);
    for (var i = 0; i <= N; i++) {
      var a = (i / N) * Math.PI * 2;
      pos[i * 3] = Math.cos(a); pos[i * 3 + 1] = 0; pos[i * 3 + 2] = Math.sin(a);
      col[i * 3] = 0.35; col[i * 3 + 1] = 0.82; col[i * 3 + 2] = 1.0;
    }
    var g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.setAttribute('color', new T.BufferAttribute(col, 3));
    pfHoloRingGeoCache = g;
    return g;
  }
  function pfHoloStop(restore) {
    if (pfHolo.grp && pfHolo.grp.parent) pfHolo.grp.parent.remove(pfHolo.grp);
    if (pfHolo.scan && pfHolo.scan.parent) pfHolo.scan.parent.remove(pfHolo.scan);
    if (pfHolo.grid && pfHolo.grid.parent) pfHolo.grid.parent.remove(pfHolo.grid);
    if (pfHolo.rings) pfHolo.rings.forEach(function (r) { if (r && r.parent) r.parent.remove(r); });
    if (pfHolo.parts && pfHolo.parts.parent) pfHolo.parts.parent.remove(pfHolo.parts);
    // 材质与共享几何缓存复用，不随停止销毁；只释放每次新建的几何体（GridHelper 自带材质若与缓存不同则一并释放）
    if (pfHolo.scan) pfHolo.scan.geometry.dispose();
    if (pfHolo.grid) {
      pfHolo.grid.geometry.dispose();
      var gmm = pfHolo.grid.material;
      if (gmm && gmm !== pfHoloGridMatCache) gmm.dispose();
    }
    if (restore) {
      pfHolo.real.forEach(function (m) { m.visible = true; });
      if (pfHolo.hasBg) { scene.background = pfHolo.bg; scene.fog = pfHolo.fog; }
      if (typeof sky !== 'undefined' && sky) sky.visible = !!pfHolo.skyVis;
      if (typeof deepBgG !== 'undefined' && deepBgG) deepBgG.visible = !!window.__pfDeepBg;
    }
    // 裁剪面挪到无限高：材质保持挂载但不再裁剪，避免下次切换重新编译着色器
    if (pfHolo.clipPlane) pfHolo.clipPlane.constant = 1e6;
    pfHolo.real = []; pfHolo.grp = pfHolo.mat = pfHolo.scan = pfHolo.scanMat = pfHolo.grid = null;
    pfHolo.rings = null; pfHolo.parts = null; pfHolo.partMat = null;
    pfHolo.mats = []; pfHolo.lut = null;
    pfHolo.on = false; pfHolo.shown = false; pfHolo.hasBg = false;
    window.__pfHolo = { on: false, phase: 'off' };
  }
  // 按顶点在扫描场 s = y + tx*(x-cx) + tz*(z-cz) 上的实际分布生成分位表：让「进度 → 扫描高度」
  // 按几何量均匀推进，低处密集处慢扫、高处稀疏处快扫，避免构件在极短时间内成片冒出来
  function pfHoloBuildLut(srcs, sMin, sSpan, tx, tz, cx, cz) {
    var NB = 64, hist = new Float32Array(NB), total = 0;
    // 全局等距抽样（按顶点数占比）：大管段/大阀门权重大，小螺栓权重小，
    // 避免「每个 mesh 等权」导致大量小件把低处权重撑爆、进度过半就扫完
    var totalV = 0;
    srcs.forEach(function (o) {
      var pos = o.geometry && o.geometry.attributes && o.geometry.attributes.position;
      if (pos) totalV += pos.count;
    });
    var step = Math.max(1, Math.floor(totalV / 24000));
    var acc = 0;
    srcs.forEach(function (o) {
      var pos = o.geometry && o.geometry.attributes && o.geometry.attributes.position;
      if (!pos) return;
      var cnt = pos.count;
      var start = (step - (acc % step)) % step;
      acc += cnt;
      var me = o.matrixWorld.elements;
      for (var i = start; i < cnt; i += step) {
        var lx = pos.getX(i), ly = pos.getY(i), lz = pos.getZ(i);
        var y = me[1] * lx + me[5] * ly + me[9] * lz + me[13];
        var x = me[0] * lx + me[4] * ly + me[8] * lz + me[12];
        var z = me[2] * lx + me[6] * ly + me[10] * lz + me[14];
        var s = y + tx * (x - cx) + tz * (z - cz);
        var h = (s - sMin) / sSpan;
        if (h < 0) h = 0; else if (h > 1) h = 1;
        hist[Math.min(NB - 1, Math.floor(h * NB))] += 1;
        total += 1;
      }
    });
    if (!total) return null;
    var lut = new Float32Array(NB + 1);
    var bin = 0, cum = 0;
    for (var k = 0; k <= NB; k++) {
      var target = (k / NB) * total;
      while (bin < NB && cum + hist[bin] < target) { cum += hist[bin]; bin++; }
      if (bin >= NB) { lut[k] = 1; continue; }
      var frac = hist[bin] > 0 ? (target - cum) / hist[bin] : 0;
      lut[k] = Math.max(0, Math.min(1, (bin + Math.max(0, Math.min(1, frac))) / NB));
    }
    // 首尾拉到几何实际最低/最高（避免开头空扫）
    var lo = 0, hi = NB - 1;
    while (lo < NB && hist[lo] <= 0) lo++;
    while (hi > lo && hist[hi] <= 0) hi--;
    if (lo > 0) for (var a2 = 0; a2 <= NB; a2++) if (lut[a2] < lo / NB) lut[a2] = lo / NB;
    lut[0] = Math.max(0, lo / NB);
    lut[NB] = Math.min(1, (hi + 1) / NB);
    return lut;
  }
  function pfHoloStart(short, skipCompile) {
    if (!VIEWER) return;
    try { loopSchedule(); } catch (e0) {}   // 全息生成依赖主循环逐帧推进：启动前确保 rAF 已恢复（暂停态由 loopPausedNow 拦截）
    pfHoloStop(true);
    var __h0 = performance.now(), __hPrep = 0, __hLut = 0, __hCompile = 0, __hSrcs = 0;
    // 首次生成用完整时长（自下而上慢慢打印）；切站转场用缩短版（约 1.6s，与相机推进同步）
    if (short) { pfHolo.durIn = 620; pfHolo.durHold = 120; pfHolo.durSolid = 680; pfHolo.durFade = 220; pfHolo.advanceDur = 900; }
    else { pfHolo.durIn = 1900; pfHolo.durHold = 240; pfHolo.durSolid = 1500; pfHolo.durFade = 320; pfHolo.advanceDur = 1250; }
    // 系统要求减少动态效果：扫描/实体化压缩成极短的淡入（仍回传 holo-done，不改变流程）
    if (pfReducedMotion) { pfHolo.durIn = 80; pfHolo.durHold = 0; pfHolo.durSolid = 140; pfHolo.durFade = 80; pfHolo.advanceDur = 1; }
    try {
      scene.updateMatrixWorld(true);
      var srcs = [];
      [world, modelsG].forEach(function (root) {
        if (!root) return;
        root.traverse(function (o) { if (o.isMesh && o.visible && o.geometry) srcs.push(o); });
      });
      if (!srcs.length) return;
      var box = new T.Box3();
      srcs.forEach(function (o) { box.expandByObject(o); });
      if (box.isEmpty()) return;
      var cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
      var sw = (box.max.x - box.min.x) + 2.5, sd = (box.max.z - box.min.z) + 2.5;
      var y0 = Math.min(0, box.min.y) - 0.35, yTop = box.max.y + 0.5;
      var span = Math.max(1.5, yTop - y0);
      // 模型尺度与性能档位：驱动扫描线/网格/光带/粒子自适应
      var hx = Math.max(1, box.max.x - box.min.x), hz = Math.max(1, box.max.z - box.min.z);
      var modelScale = Math.max(hx, hz, box.max.y - box.min.y, 4);
      var detail = pfPerfDetail();
      pfHolo.scale = modelScale; pfHolo.detail = detail;
      // 扫描前沿斜面：竖直为主（自下而上），横向/纵向各带约 2.4m / 1.6m 落差，
      // 同一高度的水平管道沿长度方向依次显现，不再整片同时冒出
      var halfW = Math.max(1, (box.max.x - box.min.x) / 2), halfD = Math.max(1, (box.max.z - box.min.z) / 2);
      var latX = Math.min(2.4, span * 0.24), latZ = Math.min(1.6, span * 0.16);
      var tx = latX / (2 * halfW), tz = latZ / (2 * halfD);
      var sMin = y0 - latX / 2 - latZ / 2, sMax = yTop + latX / 2 + latZ / 2;
      var sSpan = Math.max(1.5, sMax - sMin);
      pfHolo.y0 = y0; pfHolo.span = span;
      pfHolo.sMin = sMin; pfHolo.sSpan = sSpan; pfHolo.tx = tx; pfHolo.tz = tz;
      pfHolo.cx = cx; pfHolo.cz = cz;
      pfHolo.hideConst = (sMin - 2) + tx * cx + tz * cz;
      __hSrcs = srcs.length; __hPrep = performance.now() - __h0;
      var __hl0 = performance.now();
      try { pfHolo.lut = pfHoloBuildLut(srcs, sMin, sSpan, tx, tz, cx, cz); } catch (eLut) { pfHolo.lut = null; }
      __hLut = performance.now() - __hl0;
      var mat = pfHoloMat(); pfHolo.mat = mat;
      mat.uniforms.uY0.value = sMin; mat.uniforms.uSpan.value = sSpan;
      mat.uniforms.uTiltX.value = tx; mat.uniforms.uTiltZ.value = tz;
      mat.uniforms.uCx.value = cx; mat.uniforms.uCz.value = cz;
      mat.uniforms.uScale.value = modelScale;
      mat.uniforms.uDetail.value = detail;
      mat.uniforms.uDither.value = Math.max(0.018, Math.min(0.05, 0.55 / Math.max(6, span)));
      mat.uniforms.uReveal.value = 0; mat.uniforms.uSolid.value = 0; mat.uniforms.uFade.value = 1;
      // 全息镜像网格：共享几何体，只换材质
      var grp = new T.Group(); grp.name = '全息生成层';
      srcs.forEach(function (o) {
        var m = new T.Mesh(o.geometry, mat);
        m.matrixAutoUpdate = false;
        m.matrix.copy(o.matrixWorld);
        m.frustumCulled = o.frustumCulled;
        m.renderOrder = 5;
        grp.add(m);
      });
      scene.add(grp); pfHolo.grp = grp;
      // 扫描面：与倾斜前沿同向（法线 (tx,1,tz)），沿斜面法向自下而上推进
      var sm = pfHoloScanMat(); pfHolo.scanMat = sm;
      sm.uniforms.uFade.value = 1; sm.uniforms.uTime.value = 0;   // 复用材质：复位上次残留的淡出/时间
      sm.uniforms.uScale.value = modelScale;
      sm.uniforms.uDetail.value = detail;
      sm.uniforms.uLineFreq.value = Math.max(10, Math.min(46, modelScale * 0.32));
      var scan = new T.Mesh(new T.PlaneGeometry(sw, sd), sm);
      scan.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), new T.Vector3(tx, 1, tz).normalize());
      scan.position.set(cx, sMin, cz);
      scan.renderOrder = 6;
      scene.add(scan); pfHolo.scan = scan;
      // 全息地面参考网格：按模型水平包围盒自适应尺寸与密度，小模型不过密、大模型不过疏
      var extent = Math.max(hx, hz, 8);
      var cell = Math.max(0.8, Math.min(3.2, extent / 22));
      var gs = Math.ceil(extent * 1.35 / cell) * cell;
      var hg = new T.GridHelper(gs, Math.max(6, Math.round(gs / cell)), 0x4fd0ff, 0x1f6f9e);
      hg.position.set(cx, 0.04, cz);
      var ogm = hg.material;
      hg.material = pfHoloGridMat();
      if (ogm && ogm !== hg.material) ogm.dispose();
      hg.material.opacity = 0;
      hg.renderOrder = 4;
      scene.add(hg); pfHolo.grid = hg;
      // 地面刻度环：共享单位圆几何，按模型尺寸缩放
      pfHolo.rings = [];
      try {
        var rg = pfHoloRingGeo();
        [0.62, 0.36].forEach(function (rf, ri) {
          var ring = new T.LineLoop(rg, hg.material);
          var rr = extent * rf;
          ring.scale.set(rr, 1, rr);
          ring.position.set(cx, 0.05 + ri * 0.01, cz);
          ring.renderOrder = 4;
          ring.frustumCulled = false;
          scene.add(ring);
          pfHolo.rings.push(ring);
        });
      } catch (eRing) { pfHolo.rings = []; }
      // 粒子光尘：低性能/减少动态效果时关闭；共享单位盒几何按站点包围盒缩放
      if (detail > 0.5) {
        try {
          var pm = pfHoloParticleMat(); pfHolo.partMat = pm;
          var pgeo = pfHoloParticleGeo();
          var pcount = Math.max(120, Math.min(280, Math.round(110 + modelScale * 1.6)));
          pgeo.setDrawRange(0, pcount);
          pm.uniforms.uTime.value = 0; pm.uniforms.uReveal.value = 0; pm.uniforms.uSolid.value = 0; pm.uniforms.uFade.value = 1;
          pm.uniforms.uSize.value = Math.max(0.07, Math.min(0.42, modelScale * 0.008));
          pm.uniforms.uHalfH.value = (renderer.domElement.height || 800) * 0.5;
          pm.uniforms.uDetail.value = detail;
          var parts = new T.Points(pgeo, pm);
          parts.position.set(cx, y0, cz);
          parts.scale.set(hx + 2.0, span, hz + 2.0);
          parts.frustumCulled = false;
          parts.renderOrder = 7;
          scene.add(parts); pfHolo.parts = parts;
        } catch (ePart) { pfHolo.parts = null; pfHolo.partMat = null; }
      } else { pfHolo.parts = null; pfHolo.partMat = null; }
      // 实体裁剪面：挂在真实材质上（裁到 y0 以下＝全裁），实体化阶段逐帧抬高
      renderer.localClippingEnabled = true;
      var plane = pfHolo.clipPlane || (pfHolo.clipPlane = new T.Plane(new T.Vector3(0, -1, 0), 1e6));
      plane.normal.set(-tx, -1, -tz);
      plane.constant = pfHolo.hideConst;
      var mats = [];
      srcs.forEach(function (o) {
        var m = o.material;
        (Array.isArray(m) ? m : [m]).forEach(function (mm) {
          if (!mm || mats.indexOf(mm) >= 0) return;
          mats.push(mm);
          if (!mm.clippingPlanes || mm.clippingPlanes.indexOf(plane) < 0) {
            mm.clippingPlanes = [plane];
            mm.clipShadows = true;
            mm.needsUpdate = true;
          }
        });
      });
      pfHolo.mats = mats;
      // 预编译带裁剪面的真实材质：把编译耗时藏在加载阶段，实体化切换时不卡帧
      // 已后台预热过的站（warm）裁剪面变体与阴影深度变体都已编译，跳过整场 compile 省 ~100ms
      var __hc0 = performance.now();
      if (!skipCompile) pfCompileScene();
      __hCompile = performance.now() - __hc0;
      window.__pfProfHolo = { short: !!short, srcs: __hSrcs, prepMs: Math.round(__hPrep), lutMs: Math.round(__hLut), compileMs: Math.round(__hCompile), totalMs: Math.round(performance.now() - __h0) };
      // 隐藏真实网格并压暗背景（同时隐藏白昼天空球，避免全息叠在亮天空上发灰）
      srcs.forEach(function (o) { o.visible = false; pfHolo.real.push(o); });
      pfHolo.bg = scene.background; pfHolo.fog = scene.fog; pfHolo.hasBg = true;
      pfHolo.skyVis = (typeof sky !== 'undefined' && sky) ? sky.visible : false;
      if (typeof sky !== 'undefined' && sky) sky.visible = false;
      // 三维网格背景在全息转场期间一并隐藏，避免叠在 0x04101c 暗底上；实体化/收尾时按当前主题(__pfDeepBg)恢复
      if (typeof deepBgG !== 'undefined' && deepBgG) deepBgG.visible = false;
      scene.background = new T.Color(0x04101c);
      pfHolo.on = true; pfHolo.phase = 'in'; pfHolo.reveal = 0; pfHolo.solid = 0; pfHolo.shown = false;
      pfHolo.t0 = performance.now(); pfHolo.tPhase = pfHolo.t0;
      window.__pfHolo = { on: true, phase: 'in', reveal: 0, solid: 0, meshes: srcs.length };
    } catch (e) { console.warn('全息生成启动失败', e); pfHoloStop(true); }
  }
  function pfHoloEase(k) { return k * k * (3 - 2 * k); }
  // 站场几何高度分布不均匀（管道集中在低处、立管很高）：按顶点高度分位表把进度映射为高度，
  // 让单位时间内扫过的几何量基本一致，低处慢扫、高处快扫，不会像「突然出现」
  function pfHoloHeight(e) {
    var lut = pfHolo.lut;
    if (!lut || !lut.length) return Math.pow(e, 1.9);
    var f = Math.max(0, Math.min(0.9999, e)) * (lut.length - 1);
    var i = Math.floor(f), t = f - i;
    var a = lut[i], b = lut[Math.min(lut.length - 1, i + 1)];
    return a + (b - a) * t;
  }
  function pfHoloTick(now) {
    if (!pfHolo.on) return;
    var mat = pfHolo.mat;
    if (!mat) { pfHoloStop(true); return; }
    // rAF 时间戳可能早于长任务里记录的起始时刻，夹到 0 避免负进度
    var t = Math.max(0, now - pfHolo.tPhase);
    mat.uniforms.uTime.value = now / 1000;
    if (pfHolo.scanMat) pfHolo.scanMat.uniforms.uTime.value = now / 1000;
    if (pfHolo.partMat) {
      var pu = pfHolo.partMat.uniforms;
      pu.uTime.value = now / 1000;
      pu.uHalfH.value = (renderer.domElement.height || 800) * 0.5;
      pu.uReveal.value = pfHolo.reveal;
      pu.uSolid.value = pfHolo.solid;
    }
    if (pfHolo.phase === 'in') {
      // ① 全息线框自下而上生成（缓入缓出，避免突然出现）
      var k = Math.min(1, t / pfHolo.durIn);
      var e = pfHoloEase(k);
      var hf = pfHoloHeight(e);
      pfHolo.reveal = hf;
      mat.uniforms.uReveal.value = hf;
      if (pfHolo.scan) pfHolo.scan.position.y = pfHolo.sMin + hf * pfHolo.sSpan;
      if (pfHolo.grid) pfHolo.grid.material.opacity = 0.24 * Math.min(1, k * 2.2);
      if (pfHolo.partMat) pfHolo.partMat.uniforms.uFade.value = 1;
      if (k >= 1) { pfHolo.phase = 'hold'; pfHolo.tPhase = now; pfHolo.reveal = 1; mat.uniforms.uReveal.value = 1; }
    } else if (pfHolo.phase === 'hold') {
      // ② 全息成型后短暂停留，扫描面淡出
      var sf = Math.max(0, 1 - t / 260);
      if (pfHolo.scanMat) pfHolo.scanMat.uniforms.uFade.value = sf;
      if (pfHolo.scan && sf <= 0) pfHolo.scan.visible = false;
      if (pfHolo.partMat) pfHolo.partMat.uniforms.uFade.value = 1;
      if (t >= pfHolo.durHold) {
        pfHolo.phase = 'solid'; pfHolo.tPhase = now; pfHolo.solid = 0;
        mat.uniforms.uSolid.value = 0;
        // 实体化开始：显示真实网格（此时裁剪面仍裁掉全部），扫描面回到起点重新自下而上扫
        if (!pfHolo.shown) {
          pfHolo.shown = true;
          pfHolo.real.forEach(function (m) { m.visible = true; });
          // 实体化期间保持暗底，让真实材质与全息前沿对比更清晰；背景在余辉淡出阶段再恢复
          if (pfHolo.clipPlane) pfHolo.clipPlane.constant = pfHolo.hideConst;
        }
        if (pfHolo.scan) { pfHolo.scan.visible = true; pfHolo.scan.position.y = pfHolo.sMin; }
        if (pfHolo.scanMat) pfHolo.scanMat.uniforms.uFade.value = 1;
      }
    } else if (pfHolo.phase === 'solid') {
      // ③ 实体自下而上生成：裁剪面抬高逐层显现真实材质，全息层同步自下而上消隐
      var ks = Math.min(1, t / pfHolo.durSolid);
      var es = pfHoloEase(ks);
      var hs = pfHoloHeight(es);
      pfHolo.solid = hs;
      var level = pfHolo.sMin + hs * pfHolo.sSpan;
      if (pfHolo.clipPlane) pfHolo.clipPlane.constant = level + pfHolo.tx * pfHolo.cx + pfHolo.tz * pfHolo.cz;
      mat.uniforms.uSolid.value = hs;
      if (pfHolo.scan) pfHolo.scan.position.y = level;
      if (pfHolo.grid) pfHolo.grid.material.opacity = 0.24 * (1 - hs * 0.88);
      if (pfHolo.partMat) pfHolo.partMat.uniforms.uFade.value = 1;
      if (ks >= 1) {
        pfHolo.phase = 'fade'; pfHolo.tPhase = now;
        if (pfHolo.clipPlane) pfHolo.clipPlane.constant = 1e6;
        if (pfHolo.scan) pfHolo.scan.visible = false;
        // 实体化完成、余辉淡出开始：恢复真实场景背景/天空/网格光场背景
        if (pfHolo.hasBg) { scene.background = pfHolo.bg; scene.fog = pfHolo.fog; }
        if (typeof sky !== 'undefined' && sky) sky.visible = !!pfHolo.skyVis;
        if (typeof deepBgG !== 'undefined' && deepBgG) deepBgG.visible = !!window.__pfDeepBg;
        // 实体化完成：相机从初始概览平滑推进到站点配置视角（用户手动操作过则跳过）
        try { pfAdvanceToFinal(pfHolo.advanceDur); } catch (eAdv) {}
        pfReply({ type: 'pf-holo-done', id: window.__pfCurrentStation || '' });
      }
    } else if (pfHolo.phase === 'fade') {
      // ④ 残余全息光膜淡出
      var kf = Math.min(1, t / pfHolo.durFade);
      var ff = 1 - kf;
      mat.uniforms.uFade.value = ff;
      if (pfHolo.grid) pfHolo.grid.material.opacity = 0.05 * ff;
      if (pfHolo.partMat) pfHolo.partMat.uniforms.uFade.value = ff;
      if (kf >= 1) { pfHoloStop(true); return; }
    }
    if (window.__pfHolo) { window.__pfHolo.phase = pfHolo.phase; window.__pfHolo.reveal = pfHolo.reveal; window.__pfHolo.solid = pfHolo.solid; }
  }
  PF.pfHoloStart = pfHoloStart;
  PF.pfHoloStop = pfHoloStop;
  PF.pfHolo = pfHolo;
  // 按实际渲染管线预编译着色器：展示端开后处理时场景渲到 HDR 离屏 RT（线性输出），
  // 直接 renderer.compile(scene, camera)（当前目标为空＝屏幕 sRGB 输出）编译出的是永远用不到的变体，
  // 真正渲染时还要再编译一次（实测白费 1.4 秒）；这里先绑到 post.rtScene 再编译，命中真正使用的变体。
  function pfCompileScene() {
    var prev = renderer.getRenderTarget();
    var useRT = (post.enabled && post.rtScene) ? post.rtScene : null;
    try {
      if (useRT) renderer.setRenderTarget(useRT);
      renderer.compile(scene, camera);
    } catch (e) { console.warn('着色器预编译失败', e); }
    finally { if (useRT) renderer.setRenderTarget(prev); }
  }
  // 只生成演示场景几何（不碰相机/HUD）：后台预热与切站未命中缓存时共用
  function buildStationDemo(id, cfg) {
    const s = (window.GAS_DATA && window.GAS_DATA.get(id)) || null;
    const sc = cfg.scale || 1;
    const k = v => +(v * sc).toFixed(3);
    // 切站时先清掉上一站的模型组，避免新站回落到演示场景后残留旧 FBX/模型库构件
    ST.models.slice().forEach(md => { if (md.group) modelsG.remove(md.group); try { fbxDisposeGroup(md); } catch (e) {} });
    ST.pipes = []; ST.valves = []; ST.flanges = []; ST.marks = []; ST.devices = [];
    ST.models = []; ST.modelMeta = []; ST.sel = null;
    const P = (pts, o) => Object.assign({
      id: nid(), pts: pts.map(q => [k(q[0]), q[1], k(q[2])]), dn: 0.42 * sc,
      y: 1.25, bend: 2.6, fl: 2, sup: 3.0, color: 'yellow',
      capS: 'flat', capE: 'flat'
    }, o || {});
    const add = (pts, o) => { ST.pipes.push(P(pts, o)); return ST.pipes.length - 1; };
    const addV = (i, t, kind, color) => ST.valves.push({ id: nid(), pipe: ST.pipes[i].id, t: t,
      kind: kind || 'plug', color: color || '' });
    const dev = (kind, x, z, o) => ST.devices.push(Object.assign({ id: nid(), kind: kind,
      x: k(x), z: k(z), dn: 0.8 * sc, h: 3.4, len: 3.2, baseH: 0.9, tag: '' }, o || {}));

    const lanes = cfg.lanes || 3;
    const kind = cfg.kind;
    const y = 1.25;
    const halfX = kind === 'distribution' ? 26 : 40;
    const laneGap = kind === 'distribution' ? 7 : 9;
    const z0 = -((lanes - 1) * laneGap) / 2;

    // 主干汇管（所有站场共有，尺寸随站场规模变化）
    const h1 = add([[-halfX, 1.5, k(z0 - 13)], [halfX, 1.5, k(z0 - 13)]],
      { dn: 0.78 * sc, sup: 3.2, fl: 5, capS: 'round', capE: 'round' });
    const h2 = add([[-halfX, 1.5, k(z0 - 9)], [halfX - 6, 1.5, k(z0 - 9)]],
      { dn: 0.56 * sc, sup: 3.2, fl: 4, capS: 'round' });
    [-0.8, -0.58, -0.35, -0.12, 0.12, 0.38, 0.64, 0.86].forEach((t, i) =>
      addV(h1, t, i % 3 === 0 ? 'wheel' : 'plug', i % 3 === 0 ? 'red' : 'yellow'));
    [-0.72, -0.3, 0.18, 0.68].forEach(t => addV(h2, t, 'plug', 'yellow'));

    // 工艺支路：每座站场的路数、阀型与颜色不同
    for (let i = 0; i < lanes; i++) {
      const z = k(z0 + i * laneGap);
      const alarm = i === cfg.alarmLane;
      const idx = add([[-halfX + 5, y, z], [halfX - 3, y, z]], {
        dn: (kind === 'distribution' ? 0.34 : 0.46) * sc, sup: 3.0, fl: 4,
        color: alarm ? 'red' : 'yellow'
      });
      addV(idx, 0.26, alarm ? 'wheel' : 'auto', alarm ? 'red' : 'steel');
      addV(idx, 0.68, 'plug', alarm ? 'red' : 'yellow');
      // 与汇管的联络短节
      const link = add([[-halfX + 5, y, k(z0 - 9)], [-halfX + 5, y, z]], { dn: 0.26 * sc, sup: 0 });
      addV(link, 0.5, 'plug', 'yellow');
    }

    if (kind === 'gateway' || kind === 'compressor') {
      // 计量调压区：纵向阀组 + 立式分离器
      for (let i = 0; i < Math.min(4, lanes); i++) {
        const x = k(-18 + i * 11);
        const idx = add([[x, y, k(z0 + lanes * laneGap - 3)], [x, 3.0, k(z0 + lanes * laneGap - 3)]],
          { dn: 0.3 * sc, sup: 0, capE: 'round' });
        addV(idx, 0.55, 'auto', 'steel');
      }
      for (let i = 0; i < cfg.vessels; i++) {
        const x = k(-24 + i * 15), z = k(z0 + lanes * laneGap + 6);
        dev('vesselV', x, z, { dn: 0.86 * sc, h: (3.6 + i * 0.2), len: 2.6, yellow: true });
        const feed = add([[x, 1.25, z], [x, 1.25, k(z0 + lanes * laneGap - 2)]], { dn: 0.26 * sc, sup: 0 });
        addV(feed, 0.5, 'plug', 'yellow');
      }
      // 清管球筒（卧式）
      dev('vesselH', k(halfX - 8), k(z0 - 18), { dn: 0.9 * sc, h: 2.4, len: 5.2 });
      const pig = add([[k(halfX - 18), 1.2, k(z0 - 18)], [k(halfX - 8), 1.2, k(z0 - 18)]],
        { dn: 0.34 * sc, sup: 0, fl: 3 });
      addV(pig, 0.35, 'wheel', 'red');
    } else if (kind === 'filter') {
      for (let i = 0; i < cfg.vessels; i++) {
        const x = k(-18 + i * 24), z = k(z0 + lanes * laneGap + 6);
        const warn = i === 1;
        dev('vesselV', x, z, { dn: 0.92 * sc, h: 4.3, len: 3.0, yellow: !warn });
        const feed = add([[x, 1.25, z], [x, 1.25, k(z0 + lanes * laneGap - 2)]],
          { dn: 0.3 * sc, sup: 0, color: warn ? 'red' : 'yellow' });
        addV(feed, 0.5, warn ? 'wheel' : 'auto', warn ? 'red' : 'steel');
        // U 形旁通，突出过滤区工艺特征
        add([[x - 3, 1.25, k(z - 5)], [x - 3, 3.0, k(z - 5)], [x + 3, 3.0, k(z - 5)], [x + 3, 1.25, k(z - 5)]],
          { dn: 0.2 * sc, bend: 3.0, sup: 0 });
      }
    } else if (kind === 'regulation') {
      const riser = add([[-halfX + 12, 1.25, k(z0 - 3)], [-halfX + 12, 4.2, k(z0 - 3)],
        [k(halfX - 12), 4.2, k(z0 - 3)], [k(halfX - 12), 1.25, k(z0 - 3)]],
        { dn: 0.36 * sc, bend: 2.8, sup: 0, fl: 4 });
      addV(riser, 0.24, 'auto', 'steel');
      addV(riser, 0.75, 'wheel', 'red');
      dev('vesselV', k(halfX - 20), k(z0 + lanes * laneGap + 5),
        { dn: 0.74 * sc, h: 3.2, len: 2.4, yellow: true });
    } else if (kind === 'distribution') {
      for (let i = 0; i < lanes; i++) {
        const z = k(z0 + i * laneGap);
        const out = add([[k(halfX - 10), y, z], [k(halfX + 4), y, z], [k(halfX + 4), y, k(z + 9)]],
          { dn: 0.24 * sc, bend: 2.6, sup: 2.6, fl: 2 });
        addV(out, 0.35, 'auto', 'steel');
        addV(out, 0.72, 'plug', 'yellow');
      }
    }

    // 放空立管（配气站较矮）
    dev('vent', k(halfX + 6), k(z0 - 13),
      { dn: 0.12 * sc, h: kind === 'distribution' ? 6.5 : 9.5, tag: '' });

    rebuild();
  }
  function buildStationScene(id, cfg) {
    buildStationDemo(id, cfg);
    applyStationView(id, cfg, false);
  }

  /* 站场展示状态（HUD + 相机 + 俯冲）统一入口：
     buildStationScene 建完演示场景后调用；读已发布资源包/本机存档（applyState 自带 rebuild）后也调用，
     保证无论场景来源，镜头/俯冲/HUD 状态一致。 */
  /* === 自适应取景与镜头生命周期 ===
     · 初始概览镜头由模型包围盒 + 相机 FOV + 视口宽高比计算，点云/全息/实体共用同一机位；
     · 真实模型加载、贴图就绪且全息实体化完成后，再从概览平滑推进到 ui.siteCam 配置视角（或包围盒派生默认视角）；
     · 用户等待/全息期间手动旋转、缩放、平移后取消自动推进，保留用户当前视角。 */
  var pfView = {
    stationId: '', previewBB: null, realBB: null,
    overview: null, finalView: null, maxRadiusLimit: null,
    inOverview: false, userMoved: false, autoAdvance: true, advancing: false
  };
  function pfBoxFromArr(a) {
    if (!a || a.length < 6) return null;
    var b = new T.Box3(new T.Vector3(a[0], a[1], a[2]), new T.Vector3(a[3], a[4], a[5]));
    return b.isEmpty() ? null : b;
  }
  function pfSceneBBox(roots) {
    var box = new T.Box3();
    (roots || [world, modelsG]).forEach(function (root) {
      if (!root) return;
      try { root.updateMatrixWorld(true); } catch (e) {}
      root.traverse(function (o) {
        if (!o.isMesh || !o.geometry) return;
        if (!o.geometry.boundingBox) { try { o.geometry.computeBoundingBox(); } catch (e2) { return; } }
        var gb = o.geometry.boundingBox;
        if (!gb || gb.isEmpty()) return;
        box.union(gb.clone().applyMatrix4(o.matrixWorld));
      });
    });
    return box.isEmpty() ? null : box;
  }
  // 输入包围盒、水平/俯仰角、安全边距：按相机 FOV 与视口宽高比求刚好完整容纳模型的镜头半径
  function pfFitView(box, theta, phi, margin) {
    if (!box || box.isEmpty()) return null;
    var c = box.getCenter(new T.Vector3());
    var sz = box.getSize(new T.Vector3());
    var maxDim = Math.max(sz.x, sz.y, sz.z);
    if (!(maxDim > 0.01)) return null;
    var aspect = (camera && camera.aspect > 0.1) ? camera.aspect : 1.5;
    var vFov = ((camera && camera.fov) || 48) * Math.PI / 180;
    var hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    var tv = Math.max(0.001, Math.tan(vFov / 2));
    var th = Math.max(0.001, Math.tan(hFov / 2));
    var sp = Math.sin(phi), cp = Math.cos(phi);
    // 相机位于目标点沿 dir 方向 radius 处，forward = -dir
    var dir = new T.Vector3(sp * Math.sin(theta), cp, sp * Math.cos(theta));
    var f = dir.clone().negate();
    var up = new T.Vector3(0, 1, 0);
    var right = new T.Vector3().crossVectors(f, up);
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0); else right.normalize();
    var camUp = new T.Vector3().crossVectors(right, f).normalize();
    var m = margin || 1.16;
    var d = 0;
    var mn = box.min, mx = box.max;
    for (var i = 0; i < 8; i++) {
      var px = (i & 1) ? mx.x : mn.x;
      var py = (i & 2) ? mx.y : mn.y;
      var pz = (i & 4) ? mx.z : mn.z;
      var ox = px - c.x, oy = py - c.y, oz = pz - c.z;
      var pr = ox * right.x + oy * right.y + oz * right.z;
      var pu = ox * camUp.x + oy * camUp.y + oz * camUp.z;
      var pf = ox * f.x + oy * f.y + oz * f.z;
      d = Math.max(d, Math.abs(pr) * m / th - pf, Math.abs(pu) * m / tv - pf);
    }
    d = Math.max(d, maxDim * 0.45, 1.5);
    return { tx: c.x, ty: c.y, tz: c.z, theta: theta, phi: phi, radius: d };
  }
  function pfSetOverviewState(id, vp, previewBB, realBB) {
    pfView.stationId = id;
    pfView.previewBB = previewBB || null;
    pfView.realBB = realBB || null;
    pfView.overview = vp.overview;
    pfView.finalView = { tx: vp.tx, ty: vp.ty, tz: vp.tz, theta: vp.theta, phi: vp.phi, radius: vp.radius };
    pfView.maxRadiusLimit = vp.maxRadius;
    pfView.inOverview = true;
    pfView.advancing = false;
    diveTarget = pfView.finalView;
  }
  function pfAdvanceToFinal(dur) {
    if (!VIEWER || !diveTarget) return;
    if (pfPreview.userMoved || pfView.userMoved) { pfView.autoAdvance = false; return; }
    if (!pfView.autoAdvance) return;
    pfView.inOverview = false;
    pfView.advancing = true;
    if (diveAnim) { cancelAnimationFrame(diveAnim); diveAnim = null; }
    playDive(dur || 1250);
  }
  function pfOnViewportResize() {
    if (!VIEWER || !pfView || !pfView.overview) return;
    if (pfPreview.userMoved || pfView.userMoved) return;
    if (!pfView.inOverview) return;
    var bb = pfView.previewBB || pfView.realBB;
    if (!bb) return;
    var fit = pfFitView(bb, pfView.overview.theta, pfView.overview.phi, 1.18);
    if (!fit) return;
    pfView.overview = fit;
    if (glideCam.raf) stopGlide();
    cam.radius = Math.max(cam.minRadius || 1, fit.radius);
    cam.target.set(fit.tx, fit.ty, fit.tz);
    applyCam();
  }
  PF.markUserMoved = function () {
    if (!VIEWER) return;
    pfPreview.userMoved = true;
    pfView.userMoved = true; pfView.autoAdvance = false; pfView.advancing = false;
    clearTimeout(applyStationView._dv);
    if (diveAnim) { cancelAnimationFrame(diveAnim); diveAnim = null; }
  };
  PF.getViewState = function () {
    function cp(v) { return v ? { tx: +v.tx.toFixed(2), ty: +v.ty.toFixed(2), tz: +v.tz.toFixed(2), theta: +v.theta.toFixed(3), phi: +v.phi.toFixed(3), radius: +v.radius.toFixed(2) } : null; }
    return {
      stationId: pfView.stationId, inOverview: pfView.inOverview, userMoved: pfView.userMoved,
      autoAdvance: pfView.autoAdvance, advancing: pfView.advancing,
      preloading: preloadActive && !preloadActive.done ? preloadActive.id : '',
      overview: cp(pfView.overview), finalView: cp(pfView.finalView),
      cam: { tx: +cam.target.x.toFixed(2), ty: +cam.target.y.toFixed(2), tz: +cam.target.z.toFixed(2), theta: +cam.theta.toFixed(3), phi: +cam.phi.toFixed(3), radius: +cam.radius.toFixed(2) },
      preview: { active: !!pfPreview.pts, opacity: +pfPreview.opacity.toFixed(3), userMoved: !!pfPreview.userMoved, holo: +pfPreview.holo.toFixed(3) },
      holo: { on: !!pfHolo.on, phase: pfHolo.phase, reveal: +pfHolo.reveal.toFixed(3), solid: +pfHolo.solid.toFixed(3),
        scale: +(+pfHolo.scale).toFixed(1), detail: pfHolo.detail,
        gridOpacity: pfHolo.grid ? +pfHolo.grid.material.opacity.toFixed(3) : 0,
        rings: pfHolo.rings ? pfHolo.rings.length : 0, parts: !!pfHolo.parts,
        scanFreq: pfHolo.scanMat ? pfHolo.scanMat.uniforms.uLineFreq.value : 0,
        dither: pfHolo.mat ? +pfHolo.mat.uniforms.uDither.value.toFixed(4) : 0,
        matDetail: pfHolo.mat ? pfHolo.mat.uniforms.uDetail.value : -1 }
    };
  };
  // 站点相机参数（预览点云与真实场景共用，保证点云切到真实场景时镜头完全一致、无跳变）
  function stationViewParams(id, cfg, ui, realBB) {
    const siteCam = ui ? normSiteCam(ui && ui.siteCam) : siteCamOf(id);
    const sc = (cfg && cfg.scale) || 1;
    const k = v => +(v * sc).toFixed(3);
    const rec = window.PF_STATIONS && window.PF_STATIONS[id];
    const prevBB = pfBoxFromArr(rec && rec.preview && rec.preview.bb);
    const rBB = realBB || null;
    const finalBB = rBB || prevBB;
    const overviewBB = prevBB || rBB;
    var minPhi = siteCam ? siteCam.minPhi : SITE_CAM_DEFAULT.minPhi;
    var maxPhi = siteCam ? siteCam.maxPhi : SITE_CAM_DEFAULT.maxPhi;
    var minR = siteCam ? siteCam.minRadius : SITE_CAM_DEFAULT.minRadius;
    var maxR = siteCam ? siteCam.maxRadius : SITE_CAM_DEFAULT.maxRadius;
    // 最终视角：优先 ui.siteCam；未配置时由真实/预览包围盒派生（仍无包围盒才回退旧默认）
    var finalView;
    if (siteCam) {
      const st = siteCam.t;
      finalView = {
        tx: st ? st[0] : (finalBB ? (finalBB.min.x + finalBB.max.x) * 0.5 : 0),
        ty: st ? st[1] : (finalBB ? (finalBB.min.y + finalBB.max.y) * 0.5 : 1.2),
        tz: st ? st[2] : (finalBB ? (finalBB.min.z + finalBB.max.z) * 0.5 : k(-5)),
        theta: siteCam.theta, phi: siteCam.phi, radius: siteCam.radius
      };
    } else {
      var fitF = finalBB ? pfFitView(finalBB, SITE_CAM_DEFAULT.theta, SITE_CAM_DEFAULT.phi, 1.14) : null;
      finalView = fitF || {
        tx: 0, ty: 1.2, tz: k(-5), theta: SITE_CAM_DEFAULT.theta, phi: SITE_CAM_DEFAULT.phi,
        radius: Math.max(42, ((cfg && cfg.radius) || 90) * 0.7)
      };
    }
    // 初始概览角度：站点配置角度优先，否则标准三分之四俯视；限制在站点允许俯仰范围内
    var oTheta = siteCam ? siteCam.theta : SITE_CAM_DEFAULT.theta;
    var oPhi = siteCam ? siteCam.phi : SITE_CAM_DEFAULT.phi;
    oPhi = Math.max(minPhi, Math.min(maxPhi, oPhi));
    var fitO = overviewBB ? pfFitView(overviewBB, oTheta, oPhi, 1.18) : null;
    var overview = fitO || {
      tx: finalView.tx, ty: finalView.ty, tz: finalView.tz,
      theta: oTheta, phi: oPhi, radius: finalView.radius
    };
    finalView.phi = Math.max(minPhi, Math.min(maxPhi, finalView.phi));
    finalView.radius = Math.max(minR, Math.min(maxR, finalView.radius));
    overview.theta = oTheta;
    overview.phi = oPhi;
    overview.radius = Math.max(minR, overview.radius);
    return {
      tx: finalView.tx, ty: finalView.ty, tz: finalView.tz,
      theta: finalView.theta, phi: finalView.phi, radius: finalView.radius,
      minRadius: minR, maxRadius: maxR, minPhi: minPhi, maxPhi: maxPhi,
      overview: overview, previewBB: prevBB, realBB: rBB
    };
  }

  /* ---------------- 等待期站场点云预览（与真实场景同场景、同相机，无缝衔接） ----------------
     资源包 rec.preview 是发布时按面积均匀采样得到的点云（位置 + 真实材质色）。切站时一拿到小包就立刻在
     three 场景里画出柔光点云，并把镜头放到与真实场景完全一致的俯冲起点；真实模型建好开始全息生成时，
     点云原地淡出、全息/实体在相同位置与镜头下接替，实现无缝过渡。 */
  var _pfPvTex = null;
  function pfPreviewDotTex() {
    if (_pfPvTex) return _pfPvTex;
    var c = document.createElement('canvas'); c.width = c.height = 32;
    var g = c.getContext('2d');
    var grd = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.42, 'rgba(255,255,255,0.92)');
    grd.addColorStop(0.72, 'rgba(255,255,255,0.3)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 32, 32);
    var t = new T.CanvasTexture(c);
    t.needsUpdate = true;
    _pfPvTex = t;
    return t;
  }
  function pfB64Bytes(s) {
    var bin = atob(s || ''), n = bin.length, out = new Uint8Array(n);
    for (var i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function pfDecodePreview(pv) {
    if (!pv || !pv.n || !pv.p || !pv.bb) return null;
    var pb = pfB64Bytes(pv.p), cb = pfB64Bytes(pv.c || '');
    var n = Math.min(pv.n, Math.floor(pb.length / 6));
    if (!n) return null;
    var dv = new DataView(pb.buffer, pb.byteOffset, pb.byteLength);
    var bb = pv.bb;
    var dx = bb[3] - bb[0], dy = bb[4] - bb[1], dz = bb[5] - bb[2];
    var pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    for (var i = 0; i < n; i++) {
      pos[i * 3] = bb[0] + dv.getUint16(i * 6, true) / 65535 * dx;
      pos[i * 3 + 1] = bb[1] + dv.getUint16(i * 6 + 2, true) / 65535 * dy;
      pos[i * 3 + 2] = bb[2] + dv.getUint16(i * 6 + 4, true) / 65535 * dz;
      var r = (cb[i * 3] || 150) / 255, g = (cb[i * 3 + 1] || 190) / 255, b = (cb[i * 3 + 2] || 225) / 255;
      // 转到线性空间并整体提亮，加色混合下更像全息光点
      col[i * 3] = Math.pow(r, 1.42) * 1.42 + 0.035;
      col[i * 3 + 1] = Math.pow(g, 1.42) * 1.42 + 0.05;
      col[i * 3 + 2] = Math.pow(b, 1.42) * 1.42 + 0.075;
    }
    var span = Math.max(dx, dy, dz) || 1;
    var size = Math.max(0.2, Math.min(1.6, span * 0.0125));
    return { pos: pos, col: col, n: n, size: size };
  }
  function pfDisposePreview() {
    if (pfPreview.pivot) { try { scene.remove(pfPreview.pivot); } catch (e) {} }
    else if (pfPreview.pts) { try { scene.remove(pfPreview.pts); } catch (e) {} }
    if (pfPreview.pts) { try { pfPreview.pts.geometry.dispose(); } catch (e) {} }
    if (pfPreview.mat) { try { pfPreview.mat.dispose(); } catch (e) {} }
    pfPreview.pts = null; pfPreview.mat = null; pfPreview.pivot = null;
    pfPreview.opacity = 0; pfPreview.target = 0; pfPreview.n = 0;
    pfPreview.holo = 0; pfPreview.holoTarget = 0;
  }
  function pfClearPreview() {
    pfPreview.token++;
    pfDisposePreview();
  }
  function pfFadePreview() {
    if (pfPreview.pts) { pfPreview.target = 0; pfPreview.holoTarget = 1; }
  }
  // 点云着色器：柔光圆点 + 每点闪烁 + 上下漂浮 + 自下而上循环的扫描光带（纯程序化，不依赖贴图）
  function pfPreviewMat(size) {
    return new T.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uOpacity: { value: 0 }, uSize: { value: size },
        uHalfH: { value: 400 }, uYMin: { value: 0 }, uYMax: { value: 10 }, uFloat: { value: 0.05 },
        uHolo: { value: 0 }
      },
      vertexShader: [
        'uniform float uTime, uSize, uHalfH, uYMin, uYMax, uFloat;',
        'attribute vec3 aCol; attribute float aRnd;',
        'varying vec3 vCol; varying float vMul;',
        'void main() {',
        '  vec3 p = position;',
        // 每点按不同相位轻微上下漂浮，像悬空的全息粒子
        '  p.y += sin(uTime * 1.25 + aRnd * 43.98) * uFloat;',
        '  vec4 mv = modelViewMatrix * vec4(p, 1.0);',
        '  gl_Position = projectionMatrix * mv;',
        '  float dist = max(1.0, -mv.z);',
        // 每点独立相位的闪烁
        '  float tw = 0.68 + 0.26 * sin(uTime * 2.1 + aRnd * 31.4);',
        // 自下而上循环扫描光带：靠近扫描高度的点提亮并放大，带一条拖尾
        '  float h = (p.y - uYMin) / max(0.001, uYMax - uYMin);',
        '  float scanY = fract(uTime * 0.09);',
        '  float band = smoothstep(0.07, 0.0, abs(h - scanY));',
        '  float trail = smoothstep(0.03, 0.0, abs(h - scanY + 0.13)) * 0.35;',
        '  vMul = tw * (1.0 + band * 1.35 + trail);',
        '  gl_PointSize = uSize * (0.82 + 0.26 * tw + band * 0.55) * (uHalfH / dist);',
        '  vCol = aCol;',
        '}'
      ].join('\n'),
      fragmentShader: [
        'uniform float uOpacity, uHolo;',
        'varying vec3 vCol; varying float vMul;',
        'void main() {',
        '  vec2 c = gl_PointCoord - 0.5;',
        '  float d = length(c);',
        '  float a = smoothstep(0.5, 0.06, d);',
        '  if (a <= 0.001) discard;',
        // 点云到全息：颜色向青白过渡并略提亮，配合淡出形成交叉衔接
        '  vec3 holoCol = vec3(0.42, 0.88, 1.0);',
        '  vec3 col = mix(vCol, holoCol, uHolo * 0.72) * (1.0 + uHolo * 0.35);',
        '  gl_FragColor = vec4(col * vMul, a * uOpacity);',
        '}'
      ].join('\n'),
      transparent: true, depthWrite: false, depthTest: true, blending: T.AdditiveBlending
    });
  }
  function pfShowStationPreview(id, cfg) {
    try { loopSchedule(); } catch (e0) {}   // 点云淡入/浮动依赖主循环：先确保 rAF 已恢复
    // 该站的点云已经在显示：直接复用（重建会重置淡入进度、镜头与 token）
    if (window.__pfPreviewShownFor === id && pfPreview.pts && pfPreview.target > 0) return Promise.resolve(true);
    pfClearPreview();
    var token = ++pfPreview.token;
    return ensureStationData(id).then(function (ok) {
      if (token !== pfPreview.token || !ok) return false;
      var rec = window.PF_STATIONS && window.PF_STATIONS[id];
      var data = pfDecodePreview(rec && rec.preview);
      if (!data) return false;
      var geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(data.pos, 3));
      geo.setAttribute('aCol', new T.BufferAttribute(data.col, 3));
      var n = data.n, rnd = new Float32Array(n), acc = 0;
      for (var i = 0; i < n; i++) { acc = (acc + 0.6180339887) % 1; rnd[i] = ((acc * 9301 + 0.17 * (i % 97)) % 1 + 1) % 1; }
      geo.setAttribute('aRnd', new T.BufferAttribute(rnd, 1));
      var bb = (rec.preview && rec.preview.bb) || [0, 0, 0, 1, 1, 1];
      var size = data.size;
      var mat = pfPreviewMat(size);
      mat.uniforms.uYMin.value = bb[1];
      mat.uniforms.uYMax.value = Math.max(bb[4], bb[1] + 0.5);
      mat.uniforms.uFloat.value = Math.min(0.12, Math.max(0.02, size * 0.075));
      mat.uniforms.uHalfH.value = (renderer.domElement.height || 800) * 0.5;
      var pts = new T.Points(geo, mat);
      pts.frustumCulled = false;
      pts.renderOrder = 20;
      pts.name = '__pfPreview';
      // 以点云水平中心为轴做一个极小幅度的摆动（±0.7°），既有"活"的感觉又不至于和真实场景朝向脱节
      var cx = (bb[0] + bb[3]) * 0.5, cz = (bb[2] + bb[5]) * 0.5;
      var pivot = new T.Group();
      pivot.position.set(cx, 0, cz);
      pts.position.set(-cx, 0, -cz);
      pivot.add(pts);
      scene.add(pivot);
      pfPreview.pts = pts; pfPreview.mat = mat; pfPreview.pivot = pivot; pfPreview.baseSize = size; pfPreview.n = n;
      pfPreview.opacity = 0; pfPreview.target = 1; pfPreview.last = performance.now();
      pfPreview.holo = 0; pfPreview.holoTarget = 0;
      mat.uniforms.uHolo.value = 0;
      // 按预览点云包围盒计算初始概览镜头（自适应模型尺度与视口比例），全息/实体阶段沿用同一机位
      var vp = stationViewParams(id, cfg, rec && rec.ui, null);
      cam.minRadius = vp.minRadius;
      cam.maxRadius = Math.max(vp.maxRadius, Math.ceil(vp.overview.radius * 1.15));
      cam.minPhi = vp.minPhi; cam.maxPhi = vp.maxPhi;
      zoomDamp = null;
      pfSetOverviewState(id, vp, vp.previewBB, null);
      // 等待期用户已手动调过镜头：保留当前视角，只把半径/俯仰夹回本站允许范围
      if (pfPreview.userMoved || pfView.userMoved) {
        cam.radius = Math.max(vp.minRadius, Math.min(cam.maxRadius, cam.radius));
        cam.phi = Math.max(vp.minPhi, Math.min(vp.maxPhi, cam.phi));
        applyCam();
      } else setCam(vp.overview);
      window.__pfPreviewShownFor = id;
      return true;
    }).catch(function () { return false; });
  }
  function pfPreviewTick(now) {
    if (!pfPreview || !pfPreview.pts) return;
    var t = now || performance.now();
    var dt = pfPreview.last ? Math.min(0.1, Math.max(0, (t - pfPreview.last) / 1000)) : 0.016;
    pfPreview.last = t;
    if (pfPreview.opacity < pfPreview.target) pfPreview.opacity = Math.min(pfPreview.target, pfPreview.opacity + dt * 3.2);
    else if (pfPreview.opacity > pfPreview.target) pfPreview.opacity = Math.max(pfPreview.target, pfPreview.opacity - dt * 0.95);
    pfPreview.holo += (pfPreview.holoTarget - pfPreview.holo) * Math.min(1, dt * 3.2);
    var u = pfPreview.mat && pfPreview.mat.uniforms;
    if (u) {
      u.uTime.value = t / 1000;
      // 呼吸式明暗（等待时不呆板；淡出阶段不闪）
      var k = pfPreview.target > 0 ? (0.9 + 0.1 * Math.sin(t * 0.0038)) : 1;
      u.uOpacity.value = pfPreview.opacity * k;
      u.uSize.value = pfPreview.baseSize * (pfPreview.target > 0 ? (0.97 + 0.03 * Math.sin(t * 0.0026)) : 1);
      u.uHalfH.value = (renderer.domElement.height || 800) * 0.5;
      u.uHolo.value = pfPreview.holo;
    }
    if (pfPreview.pivot) pfPreview.pivot.rotation.y = Math.sin(t * 0.0006) * 0.012;
    if (pfPreview.target === 0 && pfPreview.opacity <= 0.001) pfDisposePreview();
  }
  PF.pfPreviewState = function () {
    return { active: !!pfPreview.pts, opacity: pfPreview.opacity, target: pfPreview.target,
      n: pfPreview.pts ? pfPreview.pts.geometry.attributes.position.count : 0, userMoved: !!pfPreview.userMoved };
  };
  function applyStationView(id, cfg, keepStats) {
    const s = (window.GAS_DATA && window.GAS_DATA.get(id)) || null;
    const sc = (cfg && cfg.scale) || 1;
    const k = v => +(v * sc).toFixed(3);
    window.__stationSceneBuilt = true;
    window.__pfCurrentStation = id;
    // 注意：这里不再淡出点云。点云在分片预热完成、全息生成真正开始时才原地淡出（见 doSwitch 的 go()），
    // 等待期间点云保持可见、可旋转缩放。

    // 展示 HUD 数据
    const nameEl = document.getElementById('vhName');
    const codeEl = document.getElementById('vhCode');
    const statusEl = document.getElementById('vhStatus');
    const statsEl = document.getElementById('vhStats');
    const eqEl = document.getElementById('vhEquip');
    if (nameEl && s) nameEl.textContent = s.name;
    if (codeEl && s) codeEl.textContent = s.code + ' / ' + s.type + ' / ' + GAS_DATA.meta.dataLabel;
    if (statusEl && s) {
      statusEl.textContent = '运行正常';
      statusEl.className = 'vh-status';
    }
    if (statsEl && !keepStats) statsEl.innerHTML = '管段 <b>' + ST.pipes.length + '</b> · 阀门 <b>' + ST.valves.length +
      '</b> · 设备 <b>' + ST.devices.length + '</b> · 站场规模 <b>' + Math.round(s ? s.capacity : 100) + ' 万Nm³/d</b>';
    if (eqEl && s) eqEl.innerHTML = s.equipment.map(function (e) {
      return '<div class="vh-eq"><i></i>' + e.name + '<span>' + e.count + '</span></div>';
    }).join('');

    // 站点相机：优先用编辑端为该站配置的镜头（ui.siteCam），未配置时由真实模型包围盒自适应派生
    const realBB = VIEWER ? pfSceneBBox([world, modelsG]) : null;
    const vp = stationViewParams(id, cfg, null, realBB);
    cam.minRadius = vp.minRadius;
    cam.maxRadius = Math.max(vp.maxRadius, Math.ceil(Math.max(vp.overview.radius, vp.radius) * 1.15));
    cam.minPhi = vp.minPhi;
    cam.maxPhi = vp.maxPhi;
    // 展示端：等待期（点云/分片预热/全息）用户已手动旋转、缩放或平移 —— 尊重用户当前视角：
    // 只把半径/俯仰夹回本站允许范围，不把镜头拽回配置机位，也不再自动推进。
    if (VIEWER && (pfPreview.userMoved || pfView.userMoved)) {
      var limR = Math.max(vp.maxRadius, Math.ceil(cam.radius));
      cam.maxRadius = limR;
      cam.radius = Math.max(vp.minRadius, Math.min(limR, cam.radius));
      cam.phi = Math.max(vp.minPhi, Math.min(vp.maxPhi, cam.phi));
      zoomDamp = null;
      pfView.stationId = id; pfView.realBB = realBB;
      pfView.userMoved = true; pfView.autoAdvance = false; pfView.inOverview = false; pfView.advancing = false;
      pfView.overview = vp.overview;
      pfView.maxRadiusLimit = vp.maxRadius;
      diveTarget = { tx: cam.target.x, ty: cam.target.y, tz: cam.target.z,
                     theta: cam.theta, phi: cam.phi, radius: cam.radius };
      pfView.finalView = diveTarget;
      clearTimeout(applyStationView._dv);
      applyCam();
      return;
    }
    if (VIEWER) {
      // 若预览阶段已建立初始概览镜头：保持同一机位（不重设），仅当真实包围盒与预览差异明显时平滑修正
      var keepOverview = !!(pfView.inOverview && pfView.overview && pfView.stationId === id);
      pfView.stationId = id; pfView.realBB = realBB;
      pfView.finalView = { tx: vp.tx, ty: vp.ty, tz: vp.tz, theta: vp.theta, phi: vp.phi, radius: vp.radius };
      pfView.maxRadiusLimit = vp.maxRadius;
      pfView.autoAdvance = true; pfView.userMoved = false; pfView.advancing = false;
      diveTarget = pfView.finalView;
      if (keepOverview) {
        var fitReal = realBB ? pfFitView(realBB, pfView.overview.theta, pfView.overview.phi, 1.18) : null;
        if (fitReal) {
          var o = pfView.overview;
          var dR = Math.abs(fitReal.radius - o.radius) / Math.max(1, o.radius);
          var dT = Math.sqrt(Math.pow(fitReal.tx - o.tx, 2) + Math.pow(fitReal.ty - o.ty, 2) + Math.pow(fitReal.tz - o.tz, 2));
          if (dR > 0.08 || dT > Math.max(1, o.radius * 0.04)) {
            pfView.overview = { tx: fitReal.tx, ty: fitReal.ty, tz: fitReal.tz, theta: fitReal.theta, phi: fitReal.phi, radius: fitReal.radius };
            glideCam({ tx: fitReal.tx, ty: fitReal.ty, tz: fitReal.tz, theta: fitReal.theta, phi: fitReal.phi, radius: fitReal.radius }, 520, camEaseOut);
          }
        }
      } else {
        pfView.overview = vp.overview;
        pfView.inOverview = true;
        zoomDamp = null;
        setCam(vp.overview);
      }
      clearTimeout(applyStationView._dv);
      return;
    }
    // 编辑端保持既有行为：直接使用最终站点相机
    cam.target.set(vp.tx, vp.ty, vp.tz);
    cam.theta = vp.theta;
    cam.phi = vp.phi;
    cam.radius = vp.radius;
    zoomDamp = null;
    diveTarget = { tx: cam.target.x, ty: cam.target.y, tz: cam.target.z,
                   theta: cam.theta, phi: cam.phi, radius: cam.radius };
    applyCam();
  }

  /* 站场级三维地形：把 viewer 的平面地面换成真实高程网格。
   * 数据由 tools/make_station_terrain.py 生成，用 script 标签加载以兼容 file://。 */
  var terrainToken = 0, terrainLoader = null;
  function applyTerrain(sid) {
    if (!VIEWER || !sid || !ground) return;
    var mine = ++terrainToken;
    if (!terrainLoader) terrainLoader = new T.TextureLoader();
    function build() {
      var d = window.PF_TERRAIN && window.PF_TERRAIN[sid];
      if (!d || mine !== terrainToken) return;
      var n = d.size, span = d.span;
      var bin = atob(d.h), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var dv = new DataView(bytes.buffer);
      var geo = new T.PlaneGeometry(span, span, n - 1, n - 1);
      var pos = geo.attributes.position;
      // PlaneGeometry 旋转 -90° 后局部 z 即世界高度
      for (var v = 0; v < pos.count; v++) pos.setZ(v, dv.getInt16(v * 2, true) / 100);
      pos.needsUpdate = true;
      geo.computeVertexNormals();
      terrainLoader.load('tiles/dem/' + sid + '.jpg', function (tex) {
        if (mine !== terrainToken) { tex.dispose(); return; }
        if (T.sRGBEncoding) tex.encoding = T.sRGBEncoding;
        tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        // viewer 下压暗地形影像，避免亮绿地面抢走主体；保留纹理起伏信息
        var mat = new T.MeshStandardMaterial({ map: tex, roughness: 0.97, metalness: 0.01,
          color: VIEWER ? 0x24333c : 0x7d93a4 });
        ground.geometry.dispose(); ground.geometry = geo;
        if (ground.material.map) ground.material.map.dispose();
        ground.material.dispose(); ground.material = mat;
        ground.receiveShadow = true;
        // 起伏地形上再画 1m 参考网格会穿模，站场展示时隐藏
        if (grid) grid.visible = false;
      });
    }
    // 数据由静态 all.js 一次性载入，避免动态 script 在 file:// 下的时序问题
    if (window.PF_TERRAIN && window.PF_TERRAIN[sid]) build();
    else console.warn('缺少地形数据，沿用平面地面：' + sid);
  }

  /* 读取「发布到展示端」的数据：制作机保存/发布时写入 展示端目录/Content/ 下的资源包（<站编号>.pkg / .res）。
     展示端（Electron）通过自定义协议 gt-res://station/<文件> 读取 GTPK 包（gzip JSON）；
     浏览器模式没有该协议，回退旧脚本方式（stations/<站场id>.js）。 */
  const stationScriptPending = {};
  const stationDataMiss = {};   // 展示端负缓存（存失败时间戳）：短时去重，超时后允许重试，绝不永久钉死
  const MISS_TTL = 8000;        // 负缓存有效期 ms：Worker 并发抖动导致的偶发失败可在用户进站/下轮预热时恢复
  function missFresh(map, sid) {
    const t = map[sid];
    return !!(VIEWER && t && (performance.now() - t) < MISS_TTL);
  }
  function clearStationMiss(sid) {
    delete stationDataMiss[sid];
    delete stationAssetsMiss[sid];
  }
  function stationCodeOf(sid) {
    try {
      const s = window.GAS_DATA && window.GAS_DATA.get ? window.GAS_DATA.get(sid) : null;
      return String((s && s.code) || sid || '').toUpperCase().replace(/[^A-Za-z0-9._-]/g, '_');
    } catch (e) { return String(sid || '').toUpperCase(); }
  }
  function hasResProtocol() {
    return !!(window.dt || window.__viewerBridge || /Electron/i.test(navigator.userAgent || ''));
  }
  // 读取资源包原始字节；无协议（浏览器）或文件不存在返回 null
  async function fetchStationPkg(name) {
    if (!hasResProtocol() || typeof fetch !== 'function') return null;
    try {
      const res = await fetch('gt-res://station/' + encodeURIComponent(name), { cache: 'no-store' });
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch (e) { return null; }
  }
  // 解包：GTPK 头(8B) + gzip(JSON)；也兼容裸 gzip / 未压缩 JSON
  async function decodeStationPkg(ab) {
    var __pt = performance.now(), __raw = ab.byteLength;
    const u8 = new Uint8Array(ab);
    let payload = u8;
    let gz = false;
    if (u8.length >= 8 && u8[0] === 0x47 && u8[1] === 0x54 && u8[2] === 0x50 && u8[3] === 0x4b) {
      gz = !!(u8[5] & 1);
      payload = u8.subarray(8);
    } else if (u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b) {
      gz = true;
    }
    if (gz) {
      if (typeof DecompressionStream !== 'function') throw new Error('DecompressionStream unavailable');
      const stream = new Blob([payload]).stream().pipeThrough(new DecompressionStream('gzip'));
      payload = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    const out = JSON.parse(new TextDecoder().decode(payload));
    var __pl = window.__pfProf = window.__pfProf || { decodes: [] };
    __pl.decodes.push({ raw: __raw, json: payload.length, ms: Math.round(performance.now() - __pt) });
    if (__pl.decodes.length > 8) __pl.decodes.shift();
    return out;
  }
  /* === RES-WORKER === 大资源包（.res：几十 MB gzip JSON + base64 FBX/贴图）在后台 Worker 里解压、JSON 解析、
     base64 解码，并把超大贴图降采样到 2048 以内再回传 ArrayBuffer（transfer 零拷贝）。主线程只等 Promise，
     不再被同步解包/贴图解码阻塞；贴图变小后 GPU 上传和显存占用也大幅下降。 */
  var resWorker = null, resWorkerSeq = 0, resWorkerJobs = {};
  function resWorkerSrc() {
    return [
      'var MAXTEX=2048;',
      'function b64ToU8(s){var bin=atob(s||"");var n=bin.length;var out=new Uint8Array(n);for(var i=0;i<n;i++)out[i]=bin.charCodeAt(i);return out;}',
      'function mimeOf(name,type){if(type)return type;var e=String(name||"").toLowerCase();if(e.slice(-4)===".png")return "image/png";if(e.slice(-5)===".webp")return "image/webp";if(e.slice(-4)===".bmp")return "image/bmp";if(e.slice(-4)===".tga")return "image/x-tga";return "image/jpeg";}',
      'async function shrink(u8,name,type){try{var mt=mimeOf(name,type);var blob=new Blob([u8],{type:mt});var bmp=await createImageBitmap(blob);var w=bmp.width,h=bmp.height;var sc=Math.min(1,MAXTEX/Math.max(w,h));if(sc>=1){if(bmp.close)bmp.close();return u8.buffer;}var nw=Math.max(1,Math.round(w*sc)),nh=Math.max(1,Math.round(h*sc));var cv=new OffscreenCanvas(nw,nh);var ctx=cv.getContext("2d");ctx.drawImage(bmp,0,0,nw,nh);if(bmp.close)bmp.close();var png=mt.indexOf("png")>=0||mt.indexOf("webp")>=0||mt.indexOf("gif")>=0;var out=await cv.convertToBlob({type:png?"image/png":"image/jpeg",quality:0.9});return await out.arrayBuffer();}catch(e){return u8.buffer;}}',
      'async function gunzip(u8){var st=new Blob([u8]).stream().pipeThrough(new DecompressionStream("gzip"));return new Uint8Array(await new Response(st).arrayBuffer());}',
      'async function handle(d){var u8=new Uint8Array(d.buf);var gz=false;if(u8.length>=8&&u8[0]===71&&u8[1]===84&&u8[2]===80&&u8[3]===75){gz=!!(u8[5]&1);u8=u8.subarray(8);}else if(u8.length>=2&&u8[0]===31&&u8[1]===139)gz=true;if(gz)u8=await gunzip(u8);var obj=JSON.parse(new TextDecoder().decode(u8));var assets={};var transfer=[];for(var k in obj){var v=obj[k];if(!v||typeof v!=="object"||!v.fbx)continue;var fbx=b64ToU8(v.fbx);var list=v.tex||[];var done=await Promise.all(list.map(function(t){var raw=b64ToU8(t&&t.data);return shrink(raw,t&&t.name,t&&t.type).then(function(ab){return {name:t&&t.name,type:(t&&t.type)||"",data:ab};});}));var texs=[];for(var i=0;i<done.length;i++){texs.push(done[i]);transfer.push(done[i].data);}transfer.push(fbx.buffer);assets[k]={fbx:fbx.buffer,tex:texs};}return {assets:assets,transfer:transfer};}',
      'var q=Promise.resolve();',
      'self.onmessage=function(ev){var d=ev.data;q=q.then(function(){return handle(d);}).then(function(r){self.postMessage({id:d.id,ok:true,assets:r.assets},r.transfer);},function(e){self.postMessage({id:d.id,ok:false,err:String(e&&e.message||e)});});};'
    ].join('\n');
  }
  function resWorkerGet() {
    if (resWorker) return resWorker;
    if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined') return null;
    try {
      var url = URL.createObjectURL(new Blob([resWorkerSrc()], { type: 'text/javascript' }));
      var w = new Worker(url);
      w.onmessage = function (ev) {
        var d = ev.data || {};
        var job = resWorkerJobs[d.id];
        if (!job) return;
        delete resWorkerJobs[d.id];
        if (d.ok) job.resolve(d.assets);
        else job.reject(new Error(d.err || 'worker decode failed'));
      };
      w.onerror = function () {
        Object.keys(resWorkerJobs).forEach(function (k) { try { resWorkerJobs[k].reject(new Error('worker error')); } catch (e) {} delete resWorkerJobs[k]; });
        try { w.terminate(); } catch (e) {}
        if (resWorker === w) resWorker = null;
      };
      resWorker = w;
      return w;
    } catch (e) { resWorker = null; return null; }
  }
  function resWorkerReset() {
    Object.keys(resWorkerJobs).forEach(function (k) {
      try { resWorkerJobs[k].reject(new Error('worker reset')); } catch (e) {}
      delete resWorkerJobs[k];
    });
    if (resWorker) { try { resWorker.terminate(); } catch (e) {} resWorker = null; }
  }
  function decodeResInWorker(buf) {
    return new Promise(function (resolve, reject) {
      var w = resWorkerGet();
      if (!w) { reject(new Error('no worker')); return; }
      var id = ++resWorkerSeq;
      var done = false;
      // Worker 单例串行队列：大 .res 若 OOM/卡住可能既不回消息也不触发 onerror，
      // 没有超时会让 stationAssetsPending 永久 pending，此后该站再也无法加载外部场景。
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        delete resWorkerJobs[id];
        console.warn('资源包后台解码超时，重建 Worker', id);
        resWorkerReset();
        reject(new Error('worker decode timeout'));
      }, 25000);
      resWorkerJobs[id] = {
        resolve: function (v) { if (done) return; done = true; clearTimeout(timer); resolve(v); },
        reject: function (e) { if (done) return; done = true; clearTimeout(timer); reject(e); }
      };
      try { w.postMessage({ id: id, buf: buf }, [buf]); }
      catch (e) { clearTimeout(timer); delete resWorkerJobs[id]; reject(e); }
    });
  }
  function loadStationScript(sid, suffix) {
    return new Promise(res => {
      let done = false;
      const s = document.createElement('script');
      s.src = 'stations/' + encodeURIComponent(sid) + suffix;
      s.onload = () => { if (done) return; done = true; res(true); };
      s.onerror = () => { if (done) return; done = true; try { s.remove(); } catch (e) {} res(false); };
      document.head.appendChild(s);
    });
  }
  // 站场模型数据：Content/<站编号>.pkg → window.PF_STATIONS[sid]（回退旧 stations/<sid>.js）
  function ensureStationData(sid) {
    if (!sid) return Promise.resolve(false);
    if (window.PF_STATIONS && window.PF_STATIONS[sid]) return Promise.resolve(true);
    if (missFresh(stationDataMiss, sid)) return Promise.resolve(false);
    if (stationScriptPending[sid]) return stationScriptPending[sid];
    const p = (async () => {
      try {
        const ab = await fetchStationPkg(stationCodeOf(sid) + '.pkg');
        if (ab) {
          const rec = await decodeStationPkg(ab);
          if (rec && (rec.model || rec.id)) {
            (window.PF_STATIONS = window.PF_STATIONS || {})[sid] = rec;
            return true;
          }
        }
      } catch (e) { console.warn('读取站场数据包失败', e); }
      const ok = await loadStationScript(sid, '.js').then(() => !!(window.PF_STATIONS && window.PF_STATIONS[sid]));
      return ok;
    })().then(ok => { delete stationScriptPending[sid]; if (!ok && VIEWER) stationDataMiss[sid] = performance.now(); return ok; }, () => { delete stationScriptPending[sid]; if (VIEWER) stationDataMiss[sid] = performance.now(); return false; });
    stationScriptPending[sid] = p;
    return p;
  }
  // 站场外部模型资源：Content/<站编号>.res → window.PF_STATION_ASSETS[sid]（只在站场有外部 FBX 时才有；回退旧 stations/<sid>.assets.js）
  const stationAssetsPending = {};
  const stationAssetsMiss = {};
  function ensureStationAssets(sid) {
    if (!sid) return Promise.resolve(false);
    if (window.PF_STATION_ASSETS && window.PF_STATION_ASSETS[sid]) return Promise.resolve(true);
    if (missFresh(stationAssetsMiss, sid)) return Promise.resolve(false);
    if (stationAssetsPending[sid]) return stationAssetsPending[sid];
    const p = (async () => {
      try {
        const rec = window.PF_STATIONS && window.PF_STATIONS[sid];
        const fname = (rec && rec.assetsFile) || (stationCodeOf(sid) + '.res');
        let ab = await fetchStationPkg(fname);
        if (ab) {
          let assets = null;
          // 大资源包走后台 Worker 解压/解析/贴图降采样，主线程只等 Promise（不阻塞渲染与交互）
          if (ab.byteLength > 8192 && typeof Worker === 'function') {
            try { assets = await decodeResInWorker(ab); ab = null; }
            catch (eW) {
              // Worker 单例被并发大包挤崩/超时后已重建；postMessage 已把 ab 转移（byteLength=0），必须重新读取。
              // 优先用新 Worker 重试（贴图降采样、内存隔离），仍失败再回退主线程，避免单次抖动永久丢场景。
              console.warn('资源包后台解码失败，重建 Worker 重试', eW);
              ab = null;
              for (var rTry = 0; rTry < 3 && !assets; rTry++) {
                var ab2 = await fetchStationPkg(fname);
                if (!ab2) break;
                if (rTry < 2 && typeof Worker === 'function') {
                  try { assets = await decodeResInWorker(ab2); ab2 = null; }
                  catch (eW2) { console.warn('资源包 Worker 重试失败', eW2); }
                }
                if (!assets && ab2) {
                  try { assets = await decodeStationPkg(ab2); }
                  catch (eM) { console.warn('资源包主线程解码重试失败', eM); }
                }
              }
            }
          }
          if (!assets && ab) assets = await decodeStationPkg(ab);
          if (assets && typeof assets === 'object') {
            (window.PF_STATION_ASSETS = window.PF_STATION_ASSETS || {})[sid] = assets;
            return true;
          }
        }
      } catch (e) { console.warn('读取站场资源包失败', e); }
      const ok = await loadStationScript(sid, '.assets.js').then(() => !!(window.PF_STATION_ASSETS && window.PF_STATION_ASSETS[sid]));
      return ok;
    })().then(ok => { delete stationAssetsPending[sid]; if (!ok && VIEWER) stationAssetsMiss[sid] = performance.now(); return ok; }, () => { delete stationAssetsPending[sid]; if (VIEWER) stationAssetsMiss[sid] = performance.now(); return false; });
    stationAssetsPending[sid] = p;
    return p;
  }
  // 发布数据里的 ui 只回填影响几何/显示的少量字段（不改相机，展示端自己控制镜头）
  function applyViewerUI(ui) {
    if (!ui) return;
    if (typeof ui.groundY === 'number') { ST.groundY = ui.groundY; setVal('groundY', ui.groundY); }
    if (typeof ui.groundAuto === 'boolean') { ST.groundAuto = ui.groundAuto; setVal('groundAuto', ui.groundAuto); }
    if (typeof ui.groundSleeve === 'number') { ST.groundSleeve = Math.min(3, Math.max(0.01, ui.groundSleeve)); setVal('groundSleeve', ST.groundSleeve); }
    if (ui.detail) { ST.detail = ui.detail; setVal('dDetail', ui.detail); }
    if (typeof ui.ang === 'number') ST.ang = ui.ang;
    if (ui.defaults) Object.assign(ST.defaults, ui.defaults);
    if (ui.bg) {
      ST.bgW = +ui.bg.w || 30; ST.bgRot = +ui.bg.rot || 0;
      ST.bgX = +ui.bg.x || 0; ST.bgZ = +ui.bg.z || 0;
      ST.bgShow = ui.bg.show !== false;
      if (ST.bg) ST.bg.material.opacity = ui.bg.opacity == null ? 0.6 : +ui.bg.opacity;
      try { applyBG(); } catch (e) {}
    }
    // 展示端不显示编辑参考网格：即使编辑器里打开了网格，也保持隐藏
    if (ui.gridShow != null) { ST.gridShow = !!ui.gridShow; setVal('chkGrid', ST.gridShow); }
    if (grid) grid.visible = false;
  }

  /* 可视化嵌入：优先读取已发布的资源包 Content/<站编号>.pkg（随展示端文件夹一起拷到客户电脑），
     其次本机存档（制作机未连接目录时同浏览器预览），都没有才用 station-data 里的演示场景 */
  async function viewerLoadSaved(sid, abortFn) {
    window.__viewerSource = ''; window.__viewerUsingSaved = '';
    window.__pfSiteUi = window.__pfSiteUi || {};
    clearStationMiss(sid);   // 真正开始加载这一站时给一次干净尝试：上次 Worker/网络抖动不该拖累本次
    delete window.__pfSiteUi[sid];   // 先清掉旧配置，读到发布包/本机存档的 ui 后再写入
    var __p0 = performance.now();
    // 1) 已发布的站场数据文件
    try {
      const ok = await ensureStationData(sid);
      if (ok) {
        if (abortFn && abortFn()) return 'abort';
        const rec = window.PF_STATIONS[sid];
        const model = (rec && rec.model) || null;
        if (model) {
          const pipes = (model.pipes || []).length, models = (model.models || []).length;
          if (pipes || models) {
            ST.sel = null; ST.drawPts = [];
            clearMeasure(); clearGroup(checkG);
            window.__pfSiteUi[sid] = rec.ui || null;
            applyViewerUI(rec.ui);
            var __p1 = performance.now();
            applyState(model);
            var __p2 = performance.now();
            let assets = {};
            let assetsIncomplete = false;
            if (models && rec.assetsFile) {
              // 外部 FBX/贴图单独一个资源文件；若本次没读到，标记残缺而非伪装成完整发布包
              try { await ensureStationAssets(sid); assets = (window.PF_STATION_ASSETS && window.PF_STATION_ASSETS[sid]) || {}; } catch (e) {}
              assetsIncomplete = !Object.keys(assets).length;
            }
            if (abortFn && abortFn()) return 'abort';
            var __p3 = performance.now();
            const pending = models ? fbxRestoreModels(model.models, assets) : null;
            window.__viewerUsingSaved = sid;
            window.__viewerSource = 'published';
            // 外部场景资源缺失：仅加载了 .pkg 里的编辑物体，绝不能当作完整 published 缓存固化
            if (assetsIncomplete) {
              (window.__pfIncompleteAssets = window.__pfIncompleteAssets || {})[sid] = true;
              console.warn('站场外部场景资源未就绪，仅显示编辑物体：' + sid + '（' + rec.assetsFile + '）');
            } else if (window.__pfIncompleteAssets) {
              delete window.__pfIncompleteAssets[sid];
            }
            const when = rec.updated ? new Date(rec.updated).toLocaleString('zh-CN', { hour12: false }) : '';
            const statsEl = document.getElementById('vhStats');
            if (statsEl) statsEl.innerHTML = '管段 <b>' + ST.pipes.length + '</b> · 阀门 <b>' + ST.valves.length +
              '</b> · 设备 <b>' + ST.devices.length + '</b> · ' + (when ? '已发布 ' + when : '已发布模型');
            // 外部 FBX/模型库构件必须恢复完成后再返回：fbxRestoreModels 是 async，
            // 其 Promise resolve 值是 undefined，直接 return 会被上层当成「没有存档」而回退演示场景
            if (pending) { try { await pending; } catch (e) {} }
            window.__pfProfSaved = { stage: 'published', dataMs: Math.round(__p1 - __p0), applyMs: Math.round(__p2 - __p1),
              assetsMs: Math.round(__p3 - __p2), fbxMs: Math.round(performance.now() - __p3), totalMs: Math.round(performance.now() - __p0) };
            return true;
          }
        }
      }
    } catch (err) { console.warn('可视化读取站场数据失败', err); }
    // 2) 本机存档（同一台电脑上编辑后直接预览，且尚未连接展示端目录）
    try {
      const bind = stationProject(sid);
      if (!bind) return false;
      const pack = projRead(bind.id);
      const model = pack && pack.model;
      if (!model) return false;
      const pipes = (model.pipes || []).length, models = (model.models || []).length;
      if (!pipes && !models) return false;
      ST.sel = null; ST.drawPts = [];
      clearMeasure(); clearGroup(checkG);
      window.__pfSiteUi[sid] = pack.ui || null;
      applyViewerUI(pack.ui);
      applyState(model);
      if (abortFn && abortFn()) return 'abort';
      // 本机存档里的 FBX 从 IndexedDB 异步恢复，同样要等模型与二次 rebuild 完成再切站/入缓存
      if (models) { try { await fbxRestoreModels(model.models); } catch (e) {} }
      window.__viewerUsingSaved = sid;
      window.__viewerSource = 'local';
      const statsEl = document.getElementById('vhStats');
      if (statsEl) statsEl.innerHTML = '管段 <b>' + ST.pipes.length + '</b> · 阀门 <b>' + ST.valves.length +
        '</b> · 设备 <b>' + ST.devices.length + '</b> · 本机存档';
      return true;
    } catch (err) { console.warn('可视化读取本地存档失败', err); return false; }
  }  /* 可视化嵌入（viewer=1）：场景对齐编辑器观感——浅灰蓝背景、正常光照、原色材质。
     站场场景统一在文件末尾的 VIEWER 区块里按 ?station= 参数或上层 pf-switch-station 消息加载。 */
  if (document.body.classList.contains('viewer')) {
    if (!new URLSearchParams(location.search).get('station')) {
      // 预载模式（无 station 参数）：不构建任何站场场景，只给一个中性远景相机，等上层指定目标站
      cam.target = V3(0, 1.0, 6.0);
      cam.theta = 0.68;
      cam.phi = 1.0;
      cam.radius = 72;
      applyCam();
    }
  }

  /* 可逆主题切换：默认浅色（对齐编辑器）。控制台调 __pfTheme('dark') 可切回 UE5 冷暗电影风
     （深色背景/雾 + 冷暗布光 + 轮廓光 + 降饱和漆面 + 后处理）；__pfTheme('light') 切回。 */
  window.__pfTheme = function (mode) {
    try { loopSchedule(); } catch (eL) {}   // 主题切换需立即出图：确保主循环在跑（暂停/隐藏在 loopPausedNow 拦截）
    /* === REAL-DAY === 展示端写实自然光：复用白昼全套天空/阴影/PBR/IBL，仅把日光压成低角度傍晚，
       保留真实材质与自然阴影，整体亮度收敛以融入深蓝大屏 UI（不是科幻发光风）。 */
    if (mode === 'real') {
      __pfTheme('light');
      var rdir = dayDirFrom(28, 20);
      try {
        skyU.sunPosition.value.copy(rdir).multiplyScalar(450000);
        skyU.turbidity.value = 2.6; skyU.rayleigh.value = 3.0;
        skyU.mieCoefficient.value = 0.003; skyU.mieDirectionalG.value = 0.80;
        skyU.skyGain.value = 0.070; skyU.skyTint.value.setRGB(0.74, 0.86, 1.0);
        scene.background = new T.Color(0x7f94a8);
        hemi.color.setHex(0xb2c8dd); hemi.groundColor.setHex(0x736c60); hemi.intensity = 0.72;
        sun.color.setHex(0xffe4cc); sun.intensity = 1.9;
        sun.position.set(rdir.x * 90, rdir.y * 90, rdir.z * 90);
        fill.color.setHex(0xc6d8eb); fill.intensity = 0.22;
        if (post.matFinal) {
          var uR = post.matFinal.uniforms;
          uR.uDay.value = 1; uR.exposure.value = 0.95; uR.bloom.value = 0.02;
          uR.vignette.value = 0.18; uR.contrast.value = 1.0; uR.saturation.value = 1.02;
        }
        if (post.matBright) post.matBright.uniforms.threshold.value = 1.35;
        envMarkDirty(); envCaptureNow(true);
      } catch (e) { console.warn('real 主题应用失败', e); }
      return 'real';
    }
    var dark = mode === 'dark';
    var deepBg = mode === 'deepday';   // 白昼光照 + 深蓝背景（对齐地图页深蓝沙盘）
    // 三维网格光场背景只在 deepday 主题显示；其余主题（light/dark/real）一律隐藏，保持原有观感
    if (typeof deepBgG !== 'undefined' && deepBgG) deepBgG.visible = false;
    if (dark) {
      if (typeof sky !== 'undefined' && sky) sky.visible = false;
      scene.background = new T.Color(0x04101c);
      scene.fog = new T.Fog(0x04101c, 118, 420);
      if (bgG) bgG.visible = false;
      if (ground) {
        ground.material.map = null; ground.material.color.setRGB(0.0035, 0.0105, 0.019);
        ground.material.roughness = 0.97; ground.material.metalness = 0;
        ground.material.envMapIntensity = 0.1; ground.material.needsUpdate = true;
      }
      if (grid && grid.material) { grid.material.opacity = 0.14; grid.material.color.setRGB(0.06, 0.24, 0.32); }
      hemi.color.setHex(0xbcd8ec); hemi.groundColor.setHex(0x5a4630); hemi.intensity = 0.34;
      sun.color.setHex(0xfff1da); sun.intensity = 1.35;
      fill.color.setHex(0x8fb8dd); fill.intensity = 0.2;
      if (MAT.yellow) MAT.yellow.color.setHex(0xd9a13a);
      if (MAT.yellow2) MAT.yellow2.color.setHex(0xc48c2c);
      if (MAT.red) MAT.red.color.setHex(0xc4574b);
      Object.keys(MAT).forEach(function (k) { var mm = MAT[k]; if ('envMapIntensity' in mm) mm.envMapIntensity = Math.max(mm.envMapIntensity, 0.8); });
      if (!window.__pfRimLights) {
        var r1 = new T.DirectionalLight(0x86e6ff, 1.1); r1.position.set(-45, 28, -65); scene.add(r1);
        var r2 = new T.DirectionalLight(0xff9d5c, 0.62); r2.position.set(60, 16, 40); scene.add(r2);
        var tp = new T.DirectionalLight(0xffffff, 0.42); tp.position.set(8, 70, 5); scene.add(tp);
        window.__pfRimLights = [r1, r2, tp];
      }
      post.dayMode = false;
      setPostEnabled(true);
      if (post.matBright) post.matBright.uniforms.threshold.value = 0.72;
      if (post.matFinal) {
        var mD = post.matFinal.uniforms;
        mD.uDay.value = 0; mD.exposure.value = 0.9; mD.bloom.value = post.bloomOn ? 0.55 : 0;
        mD.vignette.value = 0.5; mD.contrast.value = 1.08; mD.saturation.value = 1.12;
      }
    } else {
      if (typeof sky !== 'undefined' && sky) sky.visible = true;
      scene.background = new T.Color(0xd9e2e8);
      scene.fog = null;
      if (deepBg) {
        // 深背景白昼：保留上面的白昼光照/材质/后处理，仅隐藏天空球、加深背景与雾。
        // 环境贴图捕获时 envCaptureNow 会临时恢复天空球，金属反射仍是白昼天空。
        // === DEEP-DAY-3D-BG === 背景改为真实三维：世界空间天穹渐变（地平线辉光）+ 世界地面透视网格
        sky.visible = false;
        scene.background = new T.Color(0x04101e);
        scene.fog = new T.Fog(0x071a2e, 118, 420);
        if (typeof deepBgG !== 'undefined' && deepBgG) {
          deepBgG.visible = true;
          try { pfDeepGridSync(); } catch (e) {}
        }
      }
      if (bgG) bgG.visible = !!ST.bgShow;
      if (grid && grid.material) { grid.material.opacity = 0.24; grid.material.color.setHex(0x8fa0a8); }
      // === DAY-ENV-SYNC === 恢复白昼灯光
      hemi.color.setHex(DAY.hemiSky); hemi.groundColor.setHex(DAY.hemiGround); hemi.intensity = DAY.hemiInt;
      sun.color.setHex(DAY.sunColor); sun.intensity = DAY.sunInt; sun.position.set(DAY.sunPos[0], DAY.sunPos[1], DAY.sunPos[2]);
      fill.color.setHex(DAY.fillColor); fill.intensity = DAY.fillInt; fill.position.set(DAY.fillPos[0], DAY.fillPos[1], DAY.fillPos[2]);
      if (MAT.yellow) MAT.yellow.color.setHex(0xffffff);
      if (MAT.yellow2) MAT.yellow2.color.setHex(0xffffff);
      if (MAT.red) MAT.red.color.setHex(0xffffff);
      Object.keys(MAT).forEach(function (k) { var mm = MAT[k]; if ('envMapIntensity' in mm) mm.envMapIntensity = 0.6; });
      if (MAT.silver) MAT.silver.envMapIntensity = 0.80;
      if (MAT.vessel) MAT.vessel.envMapIntensity = 0.88;
      if (MAT.steel) MAT.steel.envMapIntensity = 0.76;
      if (MAT.flange) MAT.flange.envMapIntensity = 0.76;
      if (MAT.bolt) MAT.bolt.envMapIntensity = 0.76;
      if (window.__pfRimLights) { window.__pfRimLights.forEach(function (l) { scene.remove(l); }); window.__pfRimLights = null; }
      // === UE5-DAY-VIEWER === 与「UE5风格可视化设计」白昼同款渲染方式：
      // 线性 HDR → Bloom(阈值 1.35 / 强度 0.06) → ACES(x*0.6)·曝光 1.04·饱和 1.16·暗角 0.16 → gamma 1/2.2
      post.dayMode = true;
      post.bloomOn = true;
      setPostEnabled(true);
      if (post.matBright) post.matBright.uniforms.threshold.value = 1.35;
      if (post.matFinal) {
        var mL = post.matFinal.uniforms;
        mL.uDay.value = 1; mL.exposure.value = DAY.exposure; mL.bloom.value = 0.06;
        mL.vignette.value = 0.16; mL.contrast.value = 1.0; mL.saturation.value = 1.16;
      }
    }
    // 主题切换后按需重拍环境贴图（深背景白昼反射白昼天空，暗色主题反射暗色场景）
    window.__pfDeepBg = !!deepBg;
    envMarkDirty();
    try { envCaptureNow(true); } catch (e) {}
    return deepBg ? 'deepday' : (dark ? 'dark' : 'light');
  };

  /* 供上层数字孪生页面无缝切换站场：不重新加载页面，也不重建已建好的站场。
     === 全站预构建缓存 ===
     · 每座站场构建到独立的 world/modelsG 组（常驻 scene，非当前站隐藏），ST 状态做浅快照；
     · 切站只切组可见性 + 恢复 ST + 相机/HUD（0 几何构建、0 加载层），全息生成作为缩短版转场播放；
     · 启动后在查看器暂停（地图页）时空闲分帧预热其余站场，首次点击即秒开；未命中时回退按需构建并入缓存。 */
  if (VIEWER) {
    // === UE5-DAY-VIEWER === 展示端默认使用 UE5 白昼主题（Preetham 天空 + CubeCamera IBL + UE5 调色链）；上层仍可通过 pf-viewer-theme 切 dark
    try { __pfTheme('light'); } catch (err) {}
    if (grid) grid.visible = false;   // 展示端不显示编辑用的参考网格

    var stationCache = {};            // id -> { id, w, m, snap, statsHtml, source, usingSaved, warm, warming, state }
    var baseWorld = world, baseModels = modelsG;   // 初始空组（尚无当前站时回退用）
    var stationSeq = 0;
    var sceneJob = Promise.resolve(); // 场景构建串行锁：切站与后台预热互斥
    var preloadTimer = 0, preloadGen = 0;
    // 缓存状态机：''/loading/building/built/warming/ready/failed/evicted
    var preloadState = {};
    var preloadFailed = {};           // 失败负缓存：预加载失败不无限重试；用户进站时重试一次
    var preloadActive = null;         // 当前正在后台构建的站 { id, gen, done, built, builtP }，用户进入时复用其构建 Promise
    var stationLRU = [];              // 最近使用顺序（淘汰非当前站时按最久未用）
    var PF_CACHE_BUDGET = 6;          // 常驻缓存站点数上限（可通过 PF.setCacheBudget 调整；仅淘汰非当前站点）
    var PF_CACHE_BYTES = 360 * 1024 * 1024;   // 粗算字节上限：几何按属性字节、贴图按 RGBA+mipmap 估（同一贴图/几何只算一次）
    // 按站数限缓存对模型体量差异无感（一个 300MB 的站抵十个轻站），这里同时按估算字节数淘汰
    function estimateBytes(w, m) {
      var bytes = 0;
      var seenG = new Set(), seenT = new Set();   // 几何/贴图常被多个网格共享，按对象去重才不会把同一张图算十遍
      [w, m].forEach(function (root) {
        if (!root) return;
        root.traverse(function (o) {
          if (!o.isMesh) return;
          var g = o.geometry;
          if (g && !seenG.has(g)) {
            seenG.add(g);
            if (g.index && g.index.count) bytes += g.index.count * (g.index.array && g.index.array.BYTES_PER_ELEMENT || 4);
            var at = g.attributes || {};
            for (var k in at) {
              var a = at[k];
              if (a && a.count && a.itemSize) bytes += a.count * a.itemSize * (a.array && a.array.BYTES_PER_ELEMENT || 4);
            }
          }
          var ms = Array.isArray(o.material) ? o.material : [o.material];
          ms.forEach(function (mm) {
            if (!mm) return;
            ['map', 'alphaMap', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap', 'lightMap', 'specularMap'].forEach(function (key) {
              var t = mm[key];
              if (!t || !t.image || seenT.has(t)) return;
              var iw = t.image.width || t.image.videoWidth || 0, ih = t.image.height || t.image.videoHeight || 0;
              if (!iw || !ih) return;
              seenT.add(t);
              bytes += iw * ih * 4 * 1.34;
            });
          });
        });
      });
      return bytes;
    }
    function cacheBytesUsed() {
      var s = 0;
      for (var k in stationCache) s += (stationCache[k].bytes || 0);
      return s;
    }
    var warmRT = null, warmCam = null, holoWarmTmp = null, holoWarmGeos = [];
    // 详情页观看期间暂停非目标站预热，返回总览（viewerPaused）后继续；引擎就绪后即可运行，不依赖暂停消息
    function preloadBlocked() { return !viewerPaused && !!window.__pfCurrentStation; }
    function touchStationLRU(id) {
      var i = stationLRU.indexOf(id);
      if (i >= 0) stationLRU.splice(i, 1);
      stationLRU.push(id);
    }
    function markPreloadFailed(id, why) {
      if (!id) return;
      preloadFailed[id] = true;
      preloadState[id] = 'failed';
      if (window.__pfCache) delete window.__pfCache[id];
      try { pfReply({ type: 'pf-station-cached', id: id, ok: false, failed: true, why: why || '' }); } catch (e) {}
    }
    // 丢弃未入缓存的临时站场组（切站中断 / 取消 / 残缺缓存重建）：统一走资源归属释放，
    // 不再只 scene.remove —— 否则新建组里的几何、自建材质与贴图（文字贴片 / 铭牌 / 手柄线框）全部留在 GPU
    function discardBuildGroups(g) {
      if (!g) return;
      [g.w, g.m].forEach(function (root) {
        if (!root) return;
        try { disposeOwnedTree(root); } catch (e) {}
        try { scene.remove(root); } catch (e2) {}
      });
    }
    function disposeStationCache(c) {
      if (!c) return;
      try {
        (c.snap && c.snap.models || []).forEach(function (md) { try { fbxDisposeGroup(md); } catch (e) {} });
      } catch (eM) {}
      // c.w / c.m：几何 + 自建材质/贴图统一走归属释放；共享材质（MAT.* / LMAT / 标线缓存）保留
      [c.w, c.m].forEach(function (root) {
        if (!root) return;
        try { disposeOwnedTree(root); } catch (e1) {}
        try { scene.remove(root); } catch (e2) {}
        try { if (root.clear) root.clear(); } catch (e3) {}
      });
      c.w = null; c.m = null;   // 清空引用：后续误用会显式报错而不是悄悄操作已释放的组
    }
    function evictCacheIfNeeded(keepId) {
      while (Object.keys(stationCache).length > PF_CACHE_BUDGET || cacheBytesUsed() > PF_CACHE_BYTES) {
        var ids = Object.keys(stationCache);
        var victim = null;
        for (var i = 0; i < stationLRU.length; i++) {
          var id = stationLRU[i];
          if (id === keepId || id === window.__pfCurrentStation) continue;
          var c = stationCache[id];
          if (c && !c.warming) { victim = id; break; }
        }
        if (!victim) {
          for (var j = 0; j < ids.length; j++) {
            var id2 = ids[j];
            if (id2 === keepId || id2 === window.__pfCurrentStation) continue;
            var c2 = stationCache[id2];
            if (c2 && !c2.warming) { victim = id2; break; }
          }
        }
        if (!victim) break;
        var vc = stationCache[victim];
        delete stationCache[victim];
        if (window.__pfCache) delete window.__pfCache[victim];
        preloadState[victim] = 'evicted';
        stationLRU = stationLRU.filter(function (x) { return x !== victim; });
        disposeStationCache(vc);
        try { pfReply({ type: 'pf-station-cached', id: victim, ok: false, evicted: true }); } catch (eEv) {}
      }
    }
    PF.setCacheBudget = function (n, bytes) {
      PF_CACHE_BUDGET = Math.max(1, +n || 6);
      if (bytes > 0) PF_CACHE_BYTES = bytes;
      evictCacheIfNeeded(window.__pfCurrentStation);
    };
    PF.cacheStats = function () {
      return { count: Object.keys(stationCache).length, bytes: cacheBytesUsed(), budget: PF_CACHE_BUDGET, bytesBudget: PF_CACHE_BYTES };
    };
    // 用极小离屏 RT 把隐藏站场组渲染一帧：触发所有材质的着色器编译（含阴影深度/裁剪变体）与贴图上传，
    // 把原本在点击进站/实体化阶段集中爆发的 1~2 秒卡顿挪到地图页后台完成。
    function pfWarmRender(w, m) {
      if (!VIEWER) return false;
      var pw = w ? w.visible : false, pm = m ? m.visible : false;
      var flipped = [];
      try {
        if (!w && !m) return false;
        if (w) w.updateMatrixWorld(true);
        if (m) m.updateMatrixWorld(true);
        var box = new T.Box3();
        if (w) box.expandByObject(w);
        if (m) box.expandByObject(m);
        if (box.isEmpty()) return false;
        var c = box.getCenter(new T.Vector3()), sz = box.getSize(new T.Vector3());
        if (!warmCam) warmCam = new T.PerspectiveCamera(45, 1, 0.1, 6000);
        var d = Math.max(sz.x, sz.y, sz.z, 1) * 1.5;
        warmCam.near = Math.max(0.05, d * 0.01); warmCam.far = d * 8 + 200;
        warmCam.position.set(c.x + d * 0.7, c.y + d * 0.6, c.z + d * 0.7);
        warmCam.lookAt(c);
        warmCam.updateProjectionMatrix();
        warmCam.updateMatrixWorld(true);
        [w, m].forEach(function (root) {
          if (!root) return;
          root.traverse(function (o) { if (o.isMesh && o.frustumCulled) { o.frustumCulled = false; flipped.push(o); } });
        });
        if (w) w.visible = true;
        if (m) m.visible = true;
        if (!warmRT) warmRT = new T.WebGLRenderTarget(32, 32);
        var prevRT = renderer.getRenderTarget();
        // 首次预热时顺带把全息层材质（线框/扫描面/参考网格）按真实渲染路径编译一次（含阴影/双面变体），
        // 点击切站时 pfHoloStart 新建全息层不再同步编译着色器（实测点击瞬间省 ~250ms）
        if (!pfHoloMatsWarm) {
          try {
            holoWarmTmp = new T.Group();
            var hpg = new T.PlaneGeometry(1, 1);
            holoWarmGeos = [hpg];
            var hm1 = new T.Mesh(hpg, pfHoloMat()); hm1.position.copy(c); holoWarmTmp.add(hm1);
            var hm2 = new T.Mesh(hpg, pfHoloScanMat()); hm2.position.copy(c); holoWarmTmp.add(hm2);
            var hlg = new T.BufferGeometry();
            hlg.setAttribute('position', new T.Float32BufferAttribute([c.x - 0.5, c.y, c.z, c.x + 0.5, c.y, c.z], 3));
            hlg.setAttribute('color', new T.Float32BufferAttribute([1, 1, 1, 1, 1, 1], 3));
            holoWarmGeos.push(hlg);
            holoWarmTmp.add(new T.LineSegments(hlg, pfHoloGridMat()));
            try {
              var hpt = new T.Points(pfHoloParticleGeo(), pfHoloParticleMat());
              hpt.position.copy(c); hpt.scale.set(0.5, 0.5, 0.5);
              holoWarmTmp.add(hpt);
            } catch (eHP) {}
            scene.add(holoWarmTmp);
          } catch (eH) { holoWarmTmp = null; }
        }
        var __w0 = performance.now();
        renderer.setRenderTarget(warmRT);
        renderer.render(scene, warmCam);
        renderer.setRenderTarget(prevRT);
        if (holoWarmTmp) {
          try { scene.remove(holoWarmTmp); holoWarmGeos.forEach(function (g) { g.dispose(); }); pfHoloMatsWarm = true; } catch (eH2) {}
          holoWarmTmp = null;
        }
        window.__pfProfWarm = { ms: Math.round(performance.now() - __w0), at: Math.round(performance.now()) };
        return true;
      } catch (e) { console.warn('预热渲染失败', e); return false; }
      finally {
        if (w) w.visible = pw;
        if (m) m.visible = pm;
        flipped.forEach(function (o) { o.frustumCulled = true; });
        if (holoWarmTmp) {
          try { scene.remove(holoWarmTmp); holoWarmGeos.forEach(function (g) { g.dispose(); }); } catch (eH3) {}
          holoWarmTmp = null;
        }
      }
    }

    // 分片版 pfWarmRender（切站未命中缓存时用）：做同样的事（挂裁剪面 + 按真实渲染管线把全部材质变体编译一遍
    // + 贴图预上传），但按材质分组、按时间预算（~55ms/批）渲染到 32×32 离屏 RT，批与批之间让出一帧主线程，
    // 让点云等待期的动画、旋转、缩放不被几秒的同步编译卡死。abortFn() 返回 true 时立刻中止并恢复可见性。
    function pfWarmStationChunked(w, m, abortFn) {
      if (!VIEWER || (!w && !m)) return Promise.resolve(false);
      var __w0 = performance.now();
      renderer.localClippingEnabled = true;
      var plane = pfHolo.clipPlane || (pfHolo.clipPlane = new T.Plane(new T.Vector3(0, -1, 0), 1e6));
      plane.normal.set(0, -1, 0); plane.constant = 1e6;
      var groups = [], gmap = new Map(), meshes = [];
      [w, m].forEach(function (root) {
        if (!root) return;
        root.traverse(function (o) {
          if (!o.isMesh || !o.geometry) return;
          var ms = Array.isArray(o.material) ? o.material : [o.material];
          ms.forEach(function (mm) {
            if (!mm) return;
            if (!mm.clippingPlanes || mm.clippingPlanes.indexOf(plane) < 0) {
              mm.clippingPlanes = [plane]; mm.clipShadows = true; mm.needsUpdate = true;
            }
          });
          var key = o.material;
          var gi = gmap.get(key);
          if (gi === undefined) { gi = groups.length; gmap.set(key, gi); groups.push([]); }
          groups[gi].push(o);
          meshes.push(o);
        });
      });
      if (!meshes.length) return Promise.resolve(true);
      if (!warmCam) warmCam = new T.PerspectiveCamera(45, 1, 0.1, 6000);
      if (!warmRT) warmRT = new T.WebGLRenderTarget(32, 32);
      var box = new T.Box3();
      if (w) { w.updateMatrixWorld(true); box.expandByObject(w); }
      if (m) { m.updateMatrixWorld(true); box.expandByObject(m); }
      if (box.isEmpty()) return Promise.resolve(true);
      var c = box.getCenter(new T.Vector3()), sz = box.getSize(new T.Vector3());
      var d = Math.max(sz.x, sz.y, sz.z, 1) * 1.5;
      warmCam.near = Math.max(0.05, d * 0.01); warmCam.far = d * 8 + 200;
      warmCam.position.set(c.x + d * 0.7, c.y + d * 0.6, c.z + d * 0.7);
      warmCam.lookAt(c);
      warmCam.updateProjectionMatrix();
      warmCam.updateMatrixWorld(true);
      var origVis = new Map(), origCull = new Map();
      meshes.forEach(function (o) {
        origVis.set(o, o.visible);
        if (o.frustumCulled) { origCull.set(o, true); o.frustumCulled = false; }
      });
      var pw = w ? w.visible : false, pm = m ? m.visible : false;
      var prevRT = renderer.getRenderTarget();
      var restoreVis = function () {
        meshes.forEach(function (o) { o.visible = origVis.get(o); });
        if (w) w.visible = pw;
        if (m) m.visible = pm;
      };
      var restore = function () {
        restoreVis();
        origCull.forEach(function (v, o) { o.frustumCulled = true; });
      };
      // 预热期间把太阳阴影贴图临时缩到 256²：每个批次渲染都会走一遍阴影深度通道（顺带编译深度材质变体），
      // 若沿用 4096² 每批都要重光栅化整张阴影图（实测单批峰值 1.2s）；缩图后深度通道几乎零成本，
      // 预热结束按当前画质档恢复原规格，切到实体显示时按原规格重新生成一次。
      var shSaved = null;
      try {
        if (typeof sun !== 'undefined' && sun && sun.shadow && sun.shadow.mapSize.x > 256) {
          shSaved = { w: sun.shadow.mapSize.x, h: sun.shadow.mapSize.y };
          if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
          sun.shadow.mapSize.set(256, 256);
        }
      } catch (eSH) {}
      var restoreShadow = function () {
        if (!shSaved) return;
        try {
          if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
          // 预热期间档位若被切换（__pfSetQuality / adaptQuality），按新档位尺寸恢复而不是旧值
          var want = (typeof qShadowSize === 'number' && qShadowSize >= 256) ? qShadowSize : shSaved.w;
          sun.shadow.mapSize.set(want, want);
        } catch (eRS) {}
        shSaved = null;
      };
      var WARM_BUDGET = 80;   // 单批实际渲染耗时预算（ms）：按实测耗时累积，大材质组也不会被拼成超长阻塞
      var holoWarmUsed = false;
      function warmHoloAdd() {
        try {
          holoWarmTmp = new T.Group();
          var hpg = new T.PlaneGeometry(1, 1);
          holoWarmGeos = [hpg];
          var hm1 = new T.Mesh(hpg, pfHoloMat()); hm1.position.copy(c); holoWarmTmp.add(hm1);
          var hm2 = new T.Mesh(hpg, pfHoloScanMat()); hm2.position.copy(c); holoWarmTmp.add(hm2);
          var hlg = new T.BufferGeometry();
          hlg.setAttribute('position', new T.Float32BufferAttribute([c.x - 0.5, c.y, c.z, c.x + 0.5, c.y, c.z], 3));
          hlg.setAttribute('color', new T.Float32BufferAttribute([1, 1, 1, 1, 1, 1], 3));
          holoWarmGeos.push(hlg);
          holoWarmTmp.add(new T.LineSegments(hlg, pfHoloGridMat()));
          try {
            var hpt = new T.Points(pfHoloParticleGeo(), pfHoloParticleMat());
            hpt.position.copy(c); hpt.scale.set(0.5, 0.5, 0.5);
            holoWarmTmp.add(hpt);
          } catch (eHP) {}
          scene.add(holoWarmTmp);
        } catch (eH) { holoWarmTmp = null; }
      }
      function warmHoloDrop(markWarm) {
        if (holoWarmTmp) {
          try { scene.remove(holoWarmTmp); holoWarmGeos.forEach(function (g) { g.dispose(); }); if (markWarm) pfHoloMatsWarm = true; } catch (eH2) {}
          holoWarmTmp = null;
        }
      }
      var gi = 0, batches = 0, peakMs = 0, compileMs = 0, chunkMs = [];
      function step() {
        if (abortFn && abortFn()) { warmHoloDrop(false); restoreShadow(); restore(); renderer.setRenderTarget(prevRT); return Promise.resolve(false); }
        if (gi >= groups.length) {
          warmHoloDrop(true); restoreShadow(); restore(); renderer.setRenderTarget(prevRT);
          window.__pfProfWarm = { ms: Math.round(performance.now() - __w0), chunks: batches, peakMs: Math.round(peakMs), compileMs: Math.round(compileMs), at: Math.round(performance.now()), chunked: true, groups: groups.length, chunkMs: chunkMs.slice(0, 60) };
          return Promise.resolve(true);
        }
        var __b0 = performance.now(), __cnt = 0;
        meshes.forEach(function (o) { o.visible = false; });
        if (w) w.visible = true;
        if (m) m.visible = true;
        renderer.setRenderTarget(warmRT);
        while (gi < groups.length) {
          var grp = groups[gi++];
          for (var ii = 0; ii < grp.length; ii++) grp[ii].visible = origVis.get(grp[ii]);
          __cnt++;
          try {
            if (!pfHoloMatsWarm && !holoWarmUsed) { holoWarmUsed = true; warmHoloAdd(); }
            renderer.render(scene, warmCam);
          } catch (e) {}
          if (performance.now() - __b0 > WARM_BUDGET || __cnt >= 12) break;
        }
        warmHoloDrop(true);
        // 同步恢复可见性再让出主线程：主循环永远不会看到"只显示单批材质"的半成品
        restoreVis();
        renderer.setRenderTarget(prevRT);
        batches++;
        var __dt = performance.now() - __b0;
        peakMs = Math.max(peakMs, __dt);
        chunkMs.push(Math.round(__dt));
        return new Promise(function (res) {
          if (window.__pfNextPaint) window.__pfNextPaint(res); else setTimeout(res, 0);
        }).then(step);
      }
      return Promise.resolve().then(step);
    }

    function snapshotST() {
      var snap = {};
      Object.keys(ST).forEach(function (k) {
        var v = ST[k];
        if (k === 'defaults') snap[k] = Object.assign({}, v);
        else if (Array.isArray(v)) snap[k] = v.slice();
        else snap[k] = v;
      });
      return snap;
    }
    function restoreST(snap) {
      Object.keys(ST).forEach(function (k) { delete ST[k]; });
      Object.keys(snap).forEach(function (k) {
        var v = snap[k];
        if (k === 'defaults') ST[k] = Object.assign({}, v);
        else if (Array.isArray(v)) ST[k] = v.slice();
        else ST[k] = v;
      });
      ST.sel = null; ST.drawPts = []; ST.measurePts = [];
    }
    var baseST = snapshotST();        // 无当前站时的初始 ST（后台预热后回滚用）
    function demoStatsHtml(id) {
      var s = (window.GAS_DATA && window.GAS_DATA.get(id)) || null;
      return '管段 <b>' + ST.pipes.length + '</b> · 阀门 <b>' + ST.valves.length +
        '</b> · 设备 <b>' + ST.devices.length + '</b> · 站场规模 <b>' + Math.round(s ? s.capacity : 100) + ' 万Nm³/d</b>';
    }
    function bindPFWorld() {
      if (window.PF) { PF.world = world; PF.modelsG = modelsG; }
    }
    function publishCached(id) {
      (window.__pfCache = window.__pfCache || {})[id] = true;
      pfReply({ type: 'pf-station-cached', id: id });
    }
    // 用空闲组开始构建某站：隐藏当前站、换到新的 world/modelsG 组（构建期间当前站保持可见直到完成）
    function beginBuildGroups() {
      var nw = new T.Group(), nm = new T.Group();
      nw.visible = false; nm.visible = false;
      scene.add(nw); scene.add(nm);
      world = nw; modelsG = nm;
      return { w: nw, m: nm };
    }
    function activateGroups(c) {
      var prev = stationCache[window.__pfCurrentStation];
      if (prev && prev !== c) { prev.w.visible = false; prev.m.visible = false; }
      world = c.w; modelsG = c.m;
      c.w.visible = true; c.m.visible = true;
      bindPFWorld();
    }

    /* 后台预热：仅在查看器暂停（地图页 / 后台）时进行，避免在用户观看三维时卡顿。
       先做异步数据预取，再在场景锁内同步构建到隐藏组并恢复当前站状态。 */
    function stationIdsAll() {
      var out = [];
      try {
        if (window.GAS_DATA && window.GAS_DATA.stations) {
          window.GAS_DATA.stations.forEach(function (s) { if (s && s.model) out.push(s.id); });
        }
      } catch (e) {}
      return out;
    }
    function cancelPreload() {
      preloadGen++;
      clearTimeout(preloadTimer); preloadTimer = 0;
    }
    function schedulePreload(delay) {
      if (!VIEWER) return;
      clearTimeout(preloadTimer);
      preloadTimer = setTimeout(preloadStep, delay == null ? PF_TIMING.PRELOAD_STEP_DELAY : delay);
    }
    function stationHasModels(id) {
      var rec = window.PF_STATIONS && window.PF_STATIONS[id];
      if (rec) return !!(rec.model && (rec.model.models || []).length);
      var bind = null; try { bind = stationProject(id); } catch (e) {}
      if (bind) {
        var pk = null; try { pk = projRead(bind.id); } catch (e2) {}
        if (pk && pk.model && (pk.model.models || []).length) return true;
      }
      return false;
    }
    // 分片预热①：逐张贴图预上传到 GPU（每张之间让出事件循环），把 2048² 贴图上传的几十毫秒抖动分散开
    function warmTexChunked(w, m, abortW) {
      var texs = [];
      [w, m].forEach(function (root) {
        if (!root) return;
        root.traverse(function (o) {
          if (!o.isMesh || !o.material) return;
          (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (mm) {
            if (!mm) return;
            ['map', 'alphaMap', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap', 'lightMap', 'specularMap'].forEach(function (k) {
              var t = mm[k];
              if (t && t.isTexture && texs.indexOf(t) < 0) texs.push(t);
            });
          });
        });
      });
      var i = 0;
      function step() {
        if (abortW()) return Promise.resolve(false);
        if (i >= texs.length) return Promise.resolve(true);
        try { renderer.initTexture(texs[i]); } catch (e) {}
        i++;
        return new Promise(function (res) { if (window.__pfNextPaint) window.__pfNextPaint(res); else setTimeout(res, 0); }).then(step);
      }
      return step();
    }
    // 分片预热②：按材质分组分批渲染到 32×32 预热 RT（真实渲染路径），每批只显示 2 组材质，
    // 把裁剪面变体 / 阴影深度变体的着色器编译分散成每批 ~150ms；批间让出事件循环，用户点击立即中止。
    function warmRenderChunked(w, m, abortW) {
      if (!w && !m) return Promise.resolve(false);
      renderer.localClippingEnabled = true;
      var plane = pfHolo.clipPlane || (pfHolo.clipPlane = new T.Plane(new T.Vector3(0, -1, 0), 1e6));
      plane.normal.set(0, -1, 0); plane.constant = 1e6;
      var groups = [], gmap = new Map(), meshes = [];
      [w, m].forEach(function (root) {
        if (!root) return;
        root.traverse(function (o) {
          if (!o.isMesh || !o.geometry) return;
          var ms = Array.isArray(o.material) ? o.material : [o.material];
          ms.forEach(function (mm) {
            if (!mm) return;
            if (!mm.clippingPlanes || mm.clippingPlanes.indexOf(plane) < 0) {
              mm.clippingPlanes = [plane]; mm.clipShadows = true; mm.needsUpdate = true;
            }
          });
          var key = Array.isArray(o.material) ? o.material : o.material;
          var gi = gmap.get(key);
          if (gi === undefined) { gi = groups.length; gmap.set(key, gi); groups.push([]); }
          groups[gi].push(o);
          meshes.push(o);
        });
      });
      if (!meshes.length) return Promise.resolve(true);
      // 预热相机：取站点包围盒斜上方
      if (!warmCam) warmCam = new T.PerspectiveCamera(45, 1, 0.1, 6000);
      if (!warmRT) warmRT = new T.WebGLRenderTarget(32, 32);
      var box = new T.Box3();
      if (w) { w.updateMatrixWorld(true); box.expandByObject(w); }
      if (m) { m.updateMatrixWorld(true); box.expandByObject(m); }
      if (box.isEmpty()) return Promise.resolve(true);
      var c = box.getCenter(new T.Vector3()), sz = box.getSize(new T.Vector3());
      var d = Math.max(sz.x, sz.y, sz.z, 1) * 1.5;
      warmCam.near = Math.max(0.05, d * 0.01); warmCam.far = d * 8 + 200;
      warmCam.position.set(c.x + d * 0.7, c.y + d * 0.6, c.z + d * 0.7);
      warmCam.lookAt(c);
      warmCam.updateProjectionMatrix();
      warmCam.updateMatrixWorld(true);
      var origVis = new Map(), origCull = new Map();
      meshes.forEach(function (o) {
        origVis.set(o, o.visible);
        if (o.frustumCulled) { origCull.set(o, true); o.frustumCulled = false; }
      });
      var pw = w ? w.visible : false, pm = m ? m.visible : false;
      var prevRT = renderer.getRenderTarget();
      var gi = 0;
      function restore() {
        meshes.forEach(function (o) { o.visible = origVis.get(o); });
        origCull.forEach(function (v, o) { o.frustumCulled = true; });
        if (w) w.visible = pw;
        if (m) m.visible = pm;
        renderer.setRenderTarget(prevRT);
      }
      function step() {
        if (abortW()) { restore(); return Promise.resolve(false); }
        if (gi >= groups.length) { restore(); return Promise.resolve(true); }
        var end = Math.min(groups.length, gi + 1);   // 每批 1 组材质：单次阻塞控制在 ~100ms 内
        meshes.forEach(function (o) { o.visible = false; });
        for (var k = gi; k < end; k++) groups[k].forEach(function (o) { o.visible = origVis.get(o); });
        gi = end;
        if (w) w.visible = true;
        if (m) m.visible = true;
        try {
          renderer.setRenderTarget(warmRT);
          renderer.render(scene, warmCam);
        } catch (e) {}
        // 同步恢复可见性再让出事件循环，避免主循环把只显示单批材质的半成品画面渲染出来
        meshes.forEach(function (o) { o.visible = origVis.get(o); });
        if (w) w.visible = pw;
        if (m) m.visible = pm;
        renderer.setRenderTarget(prevRT);
        return new Promise(function (res) { if (window.__pfNextPaint) window.__pfNextPaint(res); else setTimeout(res, 0); }).then(step);
      }
      return step();
    }
    // 预热一个已入缓存但尚未预热的站（挂裁剪面编译 + 贴图预上传 + 极小 RT 渲染一帧：编译阴影深度变体）。
    // 全程分片并在片间让出事件循环：若用户此时点击切站，立即放弃剩余预热，不让点击等后台任务跑完。
    function warmCached(id, gen) {
      if (gen !== preloadGen || pfHolo.on || preloadBlocked()) return Promise.resolve(false);
      if (id === window.__pfCurrentStation) return Promise.resolve(false);
      var c = stationCache[id];
      if (!c || c.warm || c.warming) return Promise.resolve(false);
      c.warming = true; c.state = 'warming'; preloadState[id] = 'warming';
      var __w0 = performance.now(), __wClip = 0, okW = false;
      // 该站正在被切过去（用户点了它）：预热立刻让出，改由 doSwitch 的切站流程按 seq 接管，避免两处同时编译同一套几何
      var abortW = function () { return gen !== preloadGen || pfHolo.on || id === window.__pfCurrentStation || window.__pfPendingStation === id || preloadBlocked(); };
      var fail = function () { c.warming = false; c.state = 'built'; preloadState[id] = 'built'; return false; };
      var yield0 = function () { return new Promise(function (res) { if (window.__pfNextPaint) window.__pfNextPaint(res); else setTimeout(res, 0); }); };
      return yield0().then(function () {
        if (abortW()) return fail();
        // 浏览器/桌面统一走分片预热：贴图预上传 + 按材质分组渲染编译，批间让出主线程，可被点击/切站中断
        return warmTexChunked(c.w, c.m, abortW).then(function (okT) {
          if (!okT) return fail();
          return yield0();
        }).then(function (r) {
          if (r === false) return false;
          if (abortW()) return fail();
          return warmRenderChunked(c.w, c.m, abortW);
        }).then(function (okR) {
          if (!okR) return fail();
          __wClip = Math.round(performance.now() - __w0);
          return yield0();
        }).then(function (r2) {
          if (r2 === false) return false;
          if (abortW()) return fail();
          try { okW = pfWarmRender(c.w, c.m); } catch (eR) {}
          return true;
        });
      }).then(function (ok) {
        if (ok === false) return false;
        c.warm = true;
        c.warming = false;
        c.state = 'ready';
        preloadState[id] = 'ready';
        touchStationLRU(id);
        publishCached(id);   // 预热完成（着色器/贴图都就绪）后才通知上层「可秒开」，预热期间点击会正常显示加载骨架
        (window.__pfWarmLog = window.__pfWarmLog || []).push({ id: id, ok: okW, heavy: !!(c.source === 'published' || c.source === 'local'), clipMs: __wClip, ms: Math.round(performance.now() - __w0), at: Math.round(performance.now()) });
        return true;
      }).catch(function (eW) {
        c.warming = false; c.state = 'built'; preloadState[id] = 'built';
        c.warmFail = (c.warmFail || 0) + 1;
        console.warn('站场预热失败', id, eW);
        if (c.warmFail >= 2) markPreloadFailed(id, 'warm');
        return false;
      });
    }
    function preloadStep() {
      preloadTimer = 0;
      if (!window.__pfViewerReady) return;
      if (pfHolo.on) { schedulePreload(600); return; }
      // 页面在后台（最小化/被遮挡）时不抢 CPU/GPU，回来后再继续
      if (document.hidden) { schedulePreload(1500); return; }
      // 详情页观看期间暂停非目标站重型预热，返回总览后恢复；启动/总览/后台均可持续运行
      if (preloadBlocked()) { schedulePreload(1400); return; }
      var ids = stationIdsAll(), heavy = null, light = null, warmId = null, waitPkg = false;
      for (var i = 0; i < ids.length; i++) {
        var id = ids[i];
        if (id === window.__pfCurrentStation) continue;
        var cEntry = stationCache[id];
        if (cEntry && cEntry.incomplete) {
          // 残缺缓存（缺外部场景）：后台重试一次完整重建，成功即覆盖，不让编辑端只有通过进站才能修复
          try { disposeStationCache(cEntry); } catch (eDI) {}
          delete stationCache[id];
          if (window.__pfCache) delete window.__pfCache[id];
          clearStationMiss(id);
          preloadState[id] = '';
        } else if (cEntry) {
          if (!cEntry.warm && !cEntry.warming && !warmId && !preloadFailed[id]) warmId = id;   // 之前被切站打断、还没预热的站
          continue;
        }
        if (preloadFailed[id] || preloadState[id] === 'evicted') continue;
        if (preloadActive && preloadActive.id === id && !preloadActive.done) continue;   // 正在后台构建
        var rec = window.PF_STATIONS && window.PF_STATIONS[id];
        if (!rec && !missFresh(stationDataMiss, id)) {
          // 资源包很小，先异步取一遍（不阻塞），拿到后才能判断哪些站带大模型、优先预热
          try { ensureStationData(id).catch(function () {}); } catch (e0) {}
          waitPkg = true;
          continue;
        }
        // 队列覆盖全部站点：带 FBX/贴图的大模型站优先预热（不再因浏览器同进程而跳过）
        if (stationHasModels(id)) { if (!heavy) heavy = id; }
        else if (!light) light = id;
      }
      var next = heavy || light;
      if (!next && warmId) {
        var wGen = preloadGen;
        sceneJob = sceneJob.then(function () { return warmCached(warmId, wGen); }, function () { return warmCached(warmId, wGen); });
        sceneJob.then(function () { if (wGen === preloadGen) schedulePreload(300); }, function () { if (wGen === preloadGen) schedulePreload(600); });
        return;
      }
      if (!next) {
        if (waitPkg) { schedulePreload(240); return; }
        window.__pfPreloadDone = true; return;
      }
      var myGen = preloadGen;
      preloadState[next] = 'loading';
      sceneJob = sceneJob.then(function () {
        if (myGen !== preloadGen || pfHolo.on || preloadBlocked()) { if (preloadState[next] === 'loading') preloadState[next] = ''; return; }
        if (stationCache[next] || next === window.__pfCurrentStation) return;
        return preloadBuild(next, myGen);
      }, function () {
        if (myGen !== preloadGen || pfHolo.on || preloadBlocked()) { if (preloadState[next] === 'loading') preloadState[next] = ''; return; }
        if (stationCache[next] || next === window.__pfCurrentStation) return;
        return preloadBuild(next, myGen);
      });
      sceneJob.then(function () {
        if (myGen !== preloadGen) return;
        if (!window.__pfPreloadDone) schedulePreload(heavy ? 200 : 300);
      }, function () { if (myGen === preloadGen) schedulePreload(1200); });
    }
    function preloadBuild(id, gen) {
      var cfg = window.GAS_DATA && window.GAS_DATA.get(id);
      if (!cfg || !cfg.model) return Promise.resolve();
      // builtP 只表示"几何建好并进入缓存"，不含后续着色器/贴图预热：
      // 用户点开正在后台构建的站时，构建一完成就能切站，不必等预热跑完
      var active = preloadActive = { id: id, gen: gen, done: false, built: false };
      active.builtP = new Promise(function (res) { active._settle = res; });
      var settleBuild = function () {
        if (active.built) return;
        active.built = true;
        try { active._settle(); } catch (eS) {}
      };
      preloadState[id] = 'building';
      // 异步预取数据包；只有确实带外部模型的站才去取资源包（.res/.assets.js），
      // 纯演示场景的站不再为一个必然 404 的资源包多打两次请求
      var needAssets = (function () {
        var rec0 = window.PF_STATIONS && window.PF_STATIONS[id];
        return !!(rec0 && rec0.model && (rec0.model.models || []).length);
      })();
      var p = Promise.all([
        ensureStationData(id).catch(function () { return false; }),
        needAssets ? ensureStationAssets(id).catch(function () { return false; }) : Promise.resolve(false)
      ]).then(function () {
        if (gen !== preloadGen || pfHolo.on) { preloadState[id] = ''; return; }
        if (stationCache[id] || id === window.__pfCurrentStation) { preloadState[id] = stationCache[id] ? 'built' : ''; return; }
        var recP = window.PF_STATIONS && window.PF_STATIONS[id];
        var heavy = !!(recP && recP.model && (recP.model.models || []).length);
        var statsEl = document.getElementById('vhStats');
        var savedHud = statsEl ? statsEl.innerHTML : '';
        var savedSrc = window.__viewerSource, savedUsing = window.__viewerUsingSaved;
        var savedCur = window.__pfCurrentStation;
        var g = beginBuildGroups();
        var restoreCur = function () {
          var cur = stationCache[savedCur];
          if (cur) { world = cur.w; modelsG = cur.m; restoreST(cur.snap); }
          else { world = baseWorld; modelsG = baseModels; restoreST(baseST); }
          if (statsEl) statsEl.innerHTML = savedHud;
          window.__viewerSource = savedSrc; window.__viewerUsingSaved = savedUsing;
          window.__pfCurrentStation = savedCur;
          bindPFWorld();
        };
        // 预加载不再依赖 viewerPaused；仅当切站（gen 变化）或全息转场时中断
        var abort = function () { return gen !== preloadGen || pfHolo.on; };
        var finish = function (loaded) {
          // 先收集本站模型的贴图就绪 Promise（restoreCur 之后 ST.models 会换回当前站）
          var waits = [];
          try { ST.models.forEach(function (md) { if (md && md._texReady) waits.push(md._texReady); }); } catch (eT) {}
          var c = stationCache[id] = { id: id, w: g.w, m: g.m, snap: snapshotST(), bytes: estimateBytes(g.w, g.m),
            statsHtml: loaded ? (statsEl ? statsEl.innerHTML : '') : demoStatsHtml(id),
            source: loaded ? (window.__viewerSource || 'saved') : '',
            usingSaved: loaded ? (window.__viewerUsingSaved || '') : '',
            incomplete: !!(window.__pfIncompleteAssets && window.__pfIncompleteAssets[id]),
            warm: false, warming: false, state: 'built' };
          preloadState[id] = 'built';
          touchStationLRU(id);
          c.w.visible = false; c.m.visible = false;
          // 恢复当前站（场景/ST/HUD/来源标记）；尚无当前站时回滚到初始空状态
          restoreCur();
          try { applyBG(); } catch (e) {}
          try { evictCacheIfNeeded(id); } catch (eEv) {}
          settleBuild();   // 几何已入缓存：排队等这站的切站请求可以立刻开始，预热留在下面继续
          window.__pfPreloadLast = { id: id, at: Math.round(performance.now()), heavy: heavy, prof: { saved: window.__pfProfSaved || null, fbx: window.__pfProfFbx || null, holo: window.__pfProfHolo || null } };
          // 预热被切站/恢复打断：几何已建好先入缓存，着色器/贴图预热留到下次总览/空闲时补（见 warmCached），
          // 避免用户已经点了别的站还要等这站的预热跑完
          if (abort()) return;
          // 等外部模型贴图解码完再预热渲染（把贴图上传/透明检测也放到后台，不在全息实体化阶段集中卡顿）
          // 返回预热 Promise，让 preloadStep 的串行队列等它跑完再开始下一站（避免两站预热分片交错）
          if (!waits.length) return warmCached(id, gen);
          return Promise.race([
            Promise.all(waits),
            new Promise(function (res) { setTimeout(res, PF_TIMING.PRELOAD_WAIT_MAX); })
          ]).then(function () { if (!abort()) return warmCached(id, gen); });
        };
        return Promise.resolve()
          .then(function () { return viewerLoadSaved(id, abort); })
          .catch(function () { return false; })
          .then(function (loaded) {
            if (loaded === 'abort') {
              // 预热被切站/恢复打断：丢弃新建组并恢复当前站引用与 ST（Worker 解码结果保留，切站可直接复用）
              discardBuildGroups(g);
              restoreCur();
              preloadState[id] = '';
              try { applyBG(); } catch (e) {}
              return;
            }
            if (!loaded) {
              // 让出事件循环后再构建演示场景：若此时用户已点击切站，直接放弃本步预热
              return new Promise(function (res) { if (window.__pfNextPaint) window.__pfNextPaint(res); else setTimeout(res, 0); }).then(function () {
                if (abort()) { discardBuildGroups(g); restoreCur(); preloadState[id] = ''; try { applyBG(); } catch (e) {} return; }
                buildStationDemo(id, cfg.model);
                return finish(loaded);
              });
            }
            return finish(loaded);
          });
      });
      return p.then(function () {
        settleBuild();
        active.done = true;
        if (preloadActive === active) preloadActive = null;
      }, function (err) {
        settleBuild();
        active.done = true;
        if (preloadActive === active) preloadActive = null;
        if (gen === preloadGen) markPreloadFailed(id, 'build');
        console.warn('站场预加载失败', id, err);
      });
    }

    function doSwitch(id, cfg, seq, t0) {
      if (seq !== stationSeq) return Promise.resolve();
      // 旧站残留的俯冲 / 缓动 / 自动旋转仍在写 cam，会把新站概览镜头拽走：切站开始先统一取消
      try { cancelCamAnim(); } catch (eCa) {}
      // 目标站在后台预加载中且已提前显示点云：保留点云与用户在此期间的手动操作，不重置镜头状态
      var previewActiveForId = !!(window.__pfPreviewShownFor === id && pfPreview.pts && pfPreview.target > 0);
      pfHoloStop(true);   // 上一次整场全息生成若仍在播放，先收尾恢复真实网格
      if (!previewActiveForId) {
        try { pfClearPreview(); } catch (ePv) {}
        pfPreview.userMoved = false;   // 每次进站重新判断"等待期用户是否手动操作过镜头"
        pfView.userMoved = false; pfView.autoAdvance = true; pfView.inOverview = false; pfView.stationId = '';
        window.__pfPreviewShownFor = '';
      }
      var cached = stationCache[id];
      if (cached) {
        touchStationLRU(id);
        // 命中缓存：0 构建，直接切换可见组 + 恢复 ST/HUD/相机，播放缩短版全息转场
        var showCached = function () {
          activateGroups(cached);
          restoreST(cached.snap);
          var statsEl = document.getElementById('vhStats');
          if (statsEl) statsEl.innerHTML = cached.statsHtml;
          window.__viewerSource = cached.source || '';
          window.__viewerUsingSaved = cached.usingSaved || '';
          window.__pfCurrentStation = id;
          try { applyBG(); } catch (e) {}
          var ta = performance.now();
          applyStationView(id, cfg.model, true);
          var tb = performance.now();
          pfHoloStart(true, true);
          var tc = performance.now();
          requestAnimationFrame(function () {
            if (seq !== stationSeq) return;
            if (window.__pfPendingStation === id) window.__pfPendingStation = '';
            window.__pfLoadTiming = { station: id, source: cached.source || 'cache', cache: true,
              probeMs: 0, applyMs: Math.round(tb - ta), holoMs: Math.round(tc - tb),
              buildMs: Math.round(tb - ta + tc - tb), totalMs: Math.round(performance.now() - t0),
              prof: { holo: window.__pfProfHolo || null, warm: window.__pfProfWarm || null } };
            pfReply({ type: 'pf-viewer-switched', id: id, cached: true });
            if (!pfHolo.on) { pfReply({ type: 'pf-holo-done', id: id }); try { pfAdvanceToFinal(900); } catch (eA) {} }
            schedulePreload(1600);
          });
        };
        // 极少见：预热被打断导致几何已入缓存但着色器/贴图还没预热——先分片补齐（不阻塞渲染帧，加载层仍在），
        // 完成后再切场景播全息，避免切站瞬间同步编译卡 0.4s
        if (!cached.warm) {
          var abS = function () { return seq !== stationSeq; };
          return warmTexChunked(cached.w, cached.m, abS).then(function (okT) {
            if (!okT || seq !== stationSeq) return;
            return warmRenderChunked(cached.w, cached.m, abS);
          }).then(function (okR) {
            if (okR === false || seq !== stationSeq) return;
            return new Promise(function (res) { setTimeout(res, 0); }).then(function () {
              if (seq !== stationSeq) return;
              try { pfWarmRender(cached.w, cached.m); } catch (eR1) {}
              cached.warm = true; cached.state = 'ready'; preloadState[id] = 'ready';
              touchStationLRU(id);
              publishCached(id);
              showCached();
            });
          });
        }
        showCached();
        return Promise.resolve();
      }
      // 未命中缓存：构建到新的独立组，完成后入缓存
      var prev = stationCache[window.__pfCurrentStation];
      var prevId = window.__pfCurrentStation;
      if (prev) { prev.w.visible = false; prev.m.visible = false; }   // 先隐藏上一站，让位给点云预览
      // 立刻用资源包里的小点云（rec.preview）在真实场景中显示站场轮廓，镜头与真实场景俯冲起点一致；
      // 该站的点云已经在显示（后台构建中切过来）就复用，重建会重置透明度并把镜头拽回概览
      var pvP = null;
      if (!previewActiveForId) { try { pvP = pfShowStationPreview(id, cfg.model); } catch (ePv1) {} }
      var g = beginBuildGroups();
      var discardGroups = function () {
        // 过期/中断结果：丢弃新建的组（连同几何/自建材质/贴图一并释放），恢复当前站引用
        discardBuildGroups(g);
        var cur = stationCache[window.__pfCurrentStation];
        if (cur) {
          world = cur.w; modelsG = cur.m;
          if (seq === stationSeq) { cur.w.visible = true; cur.m.visible = true; }
        } else { world = baseWorld; modelsG = baseModels; }
        bindPFWorld();
        if (seq === stationSeq) { try { pfClearPreview(); } catch (ePv2) {} }
      };
      return Promise.resolve(pvP).catch(function () {})
        // 先让点云真正画出来、主循环跑一两帧（用户此时即可旋转/缩放），再开始同步的 applyState/模型解析
        .then(function () { return new Promise(function (res) { if (window.__pfNextPaint) window.__pfNextPaint(res); else setTimeout(res, 0); }); })
        .then(function () {
          if (seq !== stationSeq) { discardGroups(); return 'abort'; }
          return viewerLoadSaved(id, function () { return seq !== stationSeq; });
        })
        .catch(function () { return false; })
        .then(function (loaded) {
          if (loaded === 'abort' || seq !== stationSeq) { discardGroups(); return; }
          var t1 = performance.now();
          // 等外部模型贴图解码完（最多 1.8s）再做预热渲染与全息动画，避免实体化阶段集中上传/取像素卡顿
          var waits = [];
          try { ST.models.forEach(function (md) { if (md && md._texReady) waits.push(md._texReady); }); } catch (eT) {}
          var go = function () {
            if (seq !== stationSeq) { discardGroups(); return Promise.resolve(); }
            if (loaded) applyStationView(id, cfg.model, true);
            else buildStationScene(id, cfg.model);
            var statsEl2 = document.getElementById('vhStats');
            var c = stationCache[id] = { id: id, w: g.w, m: g.m, snap: snapshotST(), bytes: estimateBytes(g.w, g.m),
              statsHtml: statsEl2 ? statsEl2.innerHTML : '',
              source: loaded ? (window.__viewerSource || 'saved') : '',
              usingSaved: loaded ? (window.__viewerUsingSaved || '') : '',
              incomplete: !!(window.__pfIncompleteAssets && window.__pfIncompleteAssets[id]),
              warm: false, warming: false, state: 'built' };
            preloadState[id] = 'built';
            touchStationLRU(id);
            window.__pfCurrentStation = id;
            if (prev && prev !== c) { prev.w.visible = false; prev.m.visible = false; }
            try { evictCacheIfNeeded(id); } catch (eEv2) {}
            // 真实场景组先保持隐藏：点云继续动画/可操控，随后分片（按材质分组、逐帧让出主线程）预热着色器变体与贴图，
            // 预热完成再收起点云并开始两段式全息生成，避免点云阶段主线程被几秒同步编译卡死
            c.w.visible = false; c.m.visible = false;
            bindPFWorld();
            var abWarm = function () { return seq !== stationSeq; };
            return pfWarmStationChunked(g.w, g.m, abWarm).catch(function () { return true; }).then(function (okWarm) {
              if (abWarm()) {
                // 预热期间用户又切去别的站：丢弃本次结果（解码后的资源仍在 window 缓存，下次切回可复用）
                delete stationCache[id];
                if (window.__pfPendingStation === id) window.__pfPendingStation = '';
                try { discardBuildGroups(g); } catch (eRm) {}
                if (prev && stationCache[prev.id] === prev) {
                  world = prev.w; modelsG = prev.m; prev.w.visible = false; prev.m.visible = false;
                  window.__pfCurrentStation = prevId || null;
                } else {
                  world = baseWorld; modelsG = baseModels; window.__pfCurrentStation = '';
                  restoreST(baseST);
                }
                bindPFWorld();
                return;
              }
              c.warm = true; c.state = 'ready'; preloadState[id] = 'ready';
              c.w.visible = true; c.m.visible = true;
              try { pfFadePreview(); } catch (ePv3) {}   // 真实场景即将接管：点云原地淡出，全息/实体在相同镜头下接替
              pfHoloStart(false, true);   // 首次生成：完整两段式动画（上面已分片预热编译，跳过重复 compile）
              var t2 = performance.now();
              return new Promise(function (res) {
                requestAnimationFrame(function () {
                  if (seq === stationSeq) {
                    if (window.__pfPendingStation === id) window.__pfPendingStation = '';
                    window.__pfLoadTiming = { station: id, source: loaded ? 'saved' : 'demo', cache: false,
                      probeMs: Math.round(t1 - t0), buildMs: Math.round(t2 - t1), totalMs: Math.round(performance.now() - t0),
                      prof: { saved: window.__pfProfSaved || null, fbx: window.__pfProfFbx || null, holo: window.__pfProfHolo || null,
                        warm: window.__pfProfWarm || null, decodes: (window.__pfProf && window.__pfProf.decodes) || [] } };
                    pfReply({ type: 'pf-viewer-switched', id: id });
                    // 场景为空等情况下全息层未启动：立刻回执完成并推进相机，避免上层加载层 HUD 干等
                    if (!pfHolo.on) { pfReply({ type: 'pf-holo-done', id: id }); try { pfAdvanceToFinal(1250); } catch (eA2) {} }
                    publishCached(id);
                    schedulePreload(1600);
                  }
                  res();
                });
              });
            });
          };
          if (!waits.length) return go();
          return Promise.race([
            Promise.all(waits),
            new Promise(function (res) { setTimeout(res, PF_TIMING.SWITCH_WAIT_MAX); })
          ]).then(go);
        });
    }
    function switchStation(id) {
      var cfg = window.GAS_DATA && window.GAS_DATA.get(id);
      if (!cfg || !cfg.model) return;
      try { loopSchedule(); } catch (e0) {}   // 切站/点云/全息都依赖主循环：进站前确保 rAF 已恢复
      var seq = ++stationSeq;
      var t0 = performance.now();
      window.__pfPendingStation = id;   // 目标站排队/构建中：上层重复的 resume(id) 不会把它当成"切到了别的站"而清掉正在显示的点云
      // 用户已经点了别的站：上一站残留的自动旋转 / 俯冲 / 缓动立刻停掉，别让它们把新站镜头拽走
      try { cancelCamAnim(); } catch (eCs) {}
      // 目标站正在后台构建：提升为最高优先级并复用同一构建 Promise（不递增 preloadGen、不重复解析/建组），
      // 同时立刻展示点云预览；若目标站此前预加载失败，则清除负缓存按需重试一次。
      var act = preloadActive;
      var activeTarget = !!(act && act.id === id && !act.done && !stationCache[id]);
      var job = sceneJob;
      if (activeTarget) {
        clearTimeout(preloadTimer); preloadTimer = 0;
        if (window.__pfPreviewShownFor !== id || !pfPreview.pts) { try { pfShowStationPreview(id, cfg.model); } catch (ePvA) {} }
        if (act.builtP) job = act.builtP;   // 构建完成即可切站，不等该站后续的着色器/贴图预热
      } else {
        cancelPreload();   // 停止后台预热排队；正在进行的预热步骤会在场景锁里先完成并恢复当前站
        if (preloadFailed[id]) { delete preloadFailed[id]; delete preloadState[id]; }
        // 上次若因 .res 抖动只缓存了编辑物体（缺外部场景），进站时清负缓存并丢弃残缺缓存，强制完整重建
        clearStationMiss(id);
        var inc = stationCache[id];
        if (inc && inc.incomplete) {
          try { disposeStationCache(inc); } catch (eI) {}
          delete stationCache[id];
          if (window.__pfCache) delete window.__pfCache[id];
          preloadState[id] = '';
          touchStationLRU(id);
        }
      }
      sceneJob = job.then(function () { return doSwitch(id, cfg, seq, t0); },
        function () { return doSwitch(id, cfg, seq, t0); });
    }
    window.addEventListener('message', function (e) {
      // 只接受宿主发来的指令：iframe 下来源是 parent，桌面端由 preload 转发后来源是自身窗口
      if (e.source && e.source !== window.parent && e.source !== window) return;
      var d = e.data;
      if (!d || typeof d.type !== 'string' || d.type.indexOf('pf-') !== 0) return;
      if (d.type === 'pf-viewer-theme') { try { __pfTheme(['light','dark','real','deepday'].indexOf(d.mode) >= 0 ? d.mode : 'light'); } catch (err) {} return; }
      if (d.type === 'pf-viewer-hud') { document.body.classList.toggle('hud-min', !d.on); return; }
      // 暂停渲染时一并停掉自动旋转/缓动与主循环 rAF：它们走独立定时器与 rAF，不受主循环的暂停判断约束
      if (d.type === 'pf-viewer-pause') {
        viewerPaused = true;
        try { PF.cancelCamAnim(); } catch (eP) {}
        try { if (loopPausedNow()) loopStop(); } catch (eP2) {}
        schedulePreload(600);
        return;
      }
      // 宿主详情页布局变化：右侧面板宽度 / 底部按钮占位，右下角视角工具条按安全区让开
      if (d.type === 'pf-viewer-inset') {
        var rt = document.documentElement.style;
        rt.setProperty('--pf-safe-r', Math.max(0, +d.right || 0) + 'px');
        rt.setProperty('--pf-safe-b', Math.max(0, +d.bottom || 0) + 'px');
        return;
      }
      if (d.type === 'pf-viewer-resume') {
        viewerPaused = false;
        try { loopSchedule(); } catch (eRS) {}   // 暂停时 rAF 已停：恢复渲染必须显式重新调度
        // 若目标站正在后台构建：保留其构建 Promise（不取消 gen），只停掉后续排队，复用构建结果
        var keepActive = !!(d.id && preloadActive && preloadActive.id === d.id && !preloadActive.done);
        if (keepActive) { clearTimeout(preloadTimer); preloadTimer = 0; }
        else cancelPreload();
        // 进站/切站意向（带目标站 id）：若目标不是当前正在显示的站，立刻藏掉上一站模型并停掉它的全息/点云，
        // 避免详情页打开的瞬间闪出上一次打开过的站场；随后点云/全息在新数据到位后自然接替。
        if (d.id && d.id !== window.__pfCurrentStation && d.id !== window.__pfPendingStation) {
          var pc = stationCache[window.__pfCurrentStation];
          if (pc) { pc.w.visible = false; pc.m.visible = false; }
          try { pfHoloStop(true); } catch (eHR) {}
          try { pfClearPreview(); } catch (ePR) {}
          try { PF.cancelCamAnim(); } catch (eDR) {}
        }
        return;
      }
      if (d.type === 'pf-viewer-resize') { resize(); return; }
      if (d.type !== 'pf-switch-station') return;
      switchStation(d.id);
    });
    setTimeout(function () {
      window.__pfViewerReady = true;
      pfReply({ type: 'pf-viewer-ready' });
      // 引擎就绪即启动全站预加载与缓存（不依赖暂停消息、不等待用户打开详情）：
      // 先异步把环境贴图/PMREM 着色器预热一次（否则首次进站会同步编译卡约 0.6s），随后后台预热全部站点
      setTimeout(function () {
        if (pfHolo.on) return;
        try { envCaptureNow(true); } catch (e) {}
      }, PF_TIMING.ENV_WARM_DELAY);
      // 首次后台预构建延后到宿主开场动画之后：立刻跑重型建模会抢主线程/GPU，把地图开场缩放拖卡
      schedulePreload(PF_TIMING.PRELOAD_FIRST_DELAY);
    }, PF_TIMING.VIEWER_READY_DELAY);
    // 带 ?station= 参数直接打开（单独调试 / 旧嵌入方式）时立即加载该站；
    // 预载模式（无参数）已在上面设好中性相机，不构建任何场景。
    var initSid = new URLSearchParams(location.search).get('station');
    if (initSid) switchStation(initSid);
  }

  if (/selftest/.test(location.search)) {
    setTimeout(function () {
      const pid = nid();
      const pipe = { id: pid, pts: [[-5, -6], [6, -6], [6, 5], [12, 5]], dn: 0.4, y: 0.62, bend: 1.8, fl: 3, sup: 2.8, color: "yellow" };
      ST.pipes.push(pipe);
      ST.valves.push({ id: nid(), pipe: pid, t: 0.35, kind: "auto" });
      ST.valves.push({ id: nid(), pipe: pid, t: 0.72, kind: "wheel" });
      ST.devices.push({ id: nid(), kind: "vesselV", x: -9, z: -3, dn: 0.8, h: 2.8, len: 3 });
      rebuild();
      ST.sel = { type: "pipe", id: pid };
      rebuild();
      const pl = pipe._pl;
      document.getElementById("hint").textContent = pl
        ? "SELFTEST OK pts=" + pl.pts.length + " len=" + pl.total.toFixed(2) + " m"
        : "SELFTEST FAIL: 路径生成失败";
    }, 200);
  }
  showProps();
})();

