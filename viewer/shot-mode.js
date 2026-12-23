
/* 出图模式：?shot=1&kind=plug&dn=0.3&bolt=22&theta/phi/radius/ty
   清场景只留一台阀+一段管、隐藏全部 UI、摆好相机，供命令行一次性截图抓取。
   这样出图不再依赖 CDP 实时调试通道（那玩意在这台机器上反复失联）。 */
(function () {
  var q = new URLSearchParams(location.search);
  if (q.get('shot') !== '1') return;
  var tries = 0;
  function run() {
    if (!window.PF || !PF.valveMesh || !PF.world) { if (tries++ < 300) setTimeout(run, 200); return; }
    var T = PF.T, w = PF.world;
    var kind = q.get('kind') || 'plug';
    var dn = parseFloat(q.get('dn') || '0.30');
    var bolt = parseInt(q.get('bolt') || '22', 10);
    while (w.children.length) w.remove(w.children[0]);
    var vm = PF.valveMesh({ kind: kind, color: 'yellow', boltN: bolt }, dn, new T.Vector3(0, 0, 0), new T.Vector3(1, 0, 0));
    PF.applyWorldUV(vm);
    w.add(vm);
    var r = dn / 2;
    if (q.get('pipe') !== '0') {
      var pm = new T.MeshStandardMaterial({ color: 0xefab1c, roughness: 0.55, metalness: 0.12 });
      var p = new T.Mesh(new T.CylinderGeometry(r, r, parseFloat(q.get('plen') || '5.4'), 40), pm);
      p.rotation.z = Math.PI / 2;
      w.add(p);
    }
    var sc = w.parent;
    if (sc) sc.background = new T.Color(0xf2f4f6);
    var cv = document.querySelector('canvas');
    if (cv) {
      var box = cv.parentElement;
      if (box && box.parentElement) {
        Array.prototype.forEach.call(box.parentElement.children, function (el) { if (el !== box) el.style.display = 'none'; });
        Array.prototype.forEach.call(box.children, function (el) { if (el !== cv) el.style.display = 'none'; });
      }
      cv.style.width = '100%';
      cv.style.height = '100%';
    }
    var bb = new T.Box3().setFromObject(vm);
    var c = bb.getCenter(new T.Vector3());
    PF.cam.target.set(c.x, c.y + parseFloat(q.get('ty') || '0.02'), c.z);
    PF.cam.theta = parseFloat(q.get('theta') || '-0.456');
    PF.cam.phi = parseFloat(q.get('phi') || '1.307');
    PF.cam.radius = parseFloat(q.get('radius') || '2.0');
    PF.applyCam();
    document.title = 'SHOT-READY';
  }
  run();
})();
