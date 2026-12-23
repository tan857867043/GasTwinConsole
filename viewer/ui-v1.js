
(function () {
  'use strict';
  if (!document.body.classList.contains('viewer') || !window.PF) return;
  // 视角预设的取景半径按当前站场实时取：优先用站点最终配置镜头（ui.siteCam 派生的 finalView），
  // 没有才退回模型自带 radius。预载模式下 URL 不带 station，站场由上层按需切换。
  function baseRadius() {
    var vs = PF.getViewState ? PF.getViewState() : null;
    if (vs && vs.finalView && vs.finalView.radius > 0) return vs.finalView.radius;
    var sid = window.__pfCurrentStation || new URLSearchParams(location.search).get('station');
    var cfg = sid && window.GAS_DATA ? (window.GAS_DATA.get(sid) || {}).model : null;
    return (cfg && cfg.radius) || 90;
  }
  var spin = null;
  var spinV = 0;           // 当前角速度，启停时缓入缓出
  var spinTarget = 0;      // 目标角速度
  // 用户手动转动镜头后，预设视角的高亮状态不再成立
  PF.clearViewBtns = function () {
    ['vhIso', 'vhTop', 'vhFront'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.classList.remove('on');
    });
  };
  function markViewBtn(btn) {
    ['vhIso', 'vhTop', 'vhFront'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.classList.toggle('on', id === btn);
    });
  }
  function setView(theta, phi, radius, btn) {
    // 视角切换用缓动过渡，先取消其它动画，避免与俯冲/旋转打架；遵循站点相机配置的缩放/俯仰范围
    var c = PF.cam;
    if (c.minPhi != null) phi = Math.max(c.minPhi, Math.min(c.maxPhi, phi));
    if (c.minRadius != null) radius = Math.max(c.minRadius, Math.min(c.maxRadius, radius));
    PF.cancelCamAnim();
    if (PF.markUserMoved) PF.markUserMoved();
    PF.glideCam({ theta: theta, phi: phi, radius: radius }, 720);
    markViewBtn(btn);
  }
  function stopSpin() {
    // 不立即停，让角速度平滑衰减到 0 后再清除定时器
    spinTarget = 0;
    var el = document.getElementById('vhSpin');
    if (el) el.classList.remove('on');
  }
  // 供主脚本块的统一取消入口调用：立即停止自动旋转
  PF._spinStopper = function () {
    if (spin) { clearInterval(spin); spin = null; spinV = 0; spinTarget = 0; }
    var el = document.getElementById('vhSpin');
    if (el) el.classList.remove('on');
  };
  function spinTick() {
    spinV += (spinTarget - spinV) * 0.09;   // 缓入 / 缓出
    if (Math.abs(spinV) < 0.00005 && spinTarget === 0) {
      spinV = 0; clearInterval(spin); spin = null; PF.applyCam(); return;
    }
    PF.cam.theta += spinV;
    PF.applyCam();
  }
  var iso = document.getElementById('vhIso');
  var top = document.getElementById('vhTop');
  var front = document.getElementById('vhFront');
  var spinBtn = document.getElementById('vhSpin');
  if (iso) iso.onclick = function () { stopSpin(); setView(0.62, 0.90, baseRadius(), 'vhIso'); };
  if (top) top.onclick = function () { stopSpin(); setView(0, 0.10, baseRadius() * 1.05, 'vhTop'); };
  if (front) front.onclick = function () { stopSpin(); setView(0, 1.28, baseRadius() * 0.95, 'vhFront'); };
  if (spinBtn) spinBtn.onclick = function () {
    if (spin) { stopSpin(); return; }
    PF.cancelCamAnim();                     // 启动前取消缩放/俯冲缓动，避免 theta 被同时写
    if (PF.markUserMoved) PF.markUserMoved();
    spinBtn.classList.add('on');
    spinV = 0; spinTarget = 0.0035;          // 从静止平滑加速
    spin = setInterval(spinTick, 16);
  };
})();
