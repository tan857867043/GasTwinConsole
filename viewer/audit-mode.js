
/* 几何审计模式：?audit=1&kind=plug&dn=0.3&bolt=22
   不做渲染，只建一台阀，把所有带 name 的构件量出世界包围盒，
   两两做 AABB 相交检测，把 JSON 写进 <pre id="audit-out">。
   配合 msedge --headless --dump-dom 抓取，不需要 CDP。 */
(function () {
  var q = new URLSearchParams(location.search);
  if (q.get('audit') !== '1') return;
  var tries = 0;
  function run() {
    if (!window.PF || !PF.valveMesh || !PF.world) { if (tries++ < 300) setTimeout(run, 200); return; }
    try {
    var T = PF.T, w = PF.world;
    var kind = q.get('kind') || 'plug';
    var dn = parseFloat(q.get('dn') || '0.30');
    var bolt = parseInt(q.get('bolt') || '22', 10);
    while (w.children.length) w.remove(w.children[0]);
    var vm = PF.valveMesh({ kind: kind, color: 'yellow', boltN: bolt }, dn, new T.Vector3(0, 0, 0), new T.Vector3(1, 0, 0));
    w.add(vm);
    if (w.parent) w.parent.updateMatrixWorld(true);

    var parts = {}, order = [];
    function note(name, obj) {
      var b = new T.Box3().setFromObject(obj);
      var c = obj.getWorldPosition(new T.Vector3());
      var p = parts[name];
      if (!p) { p = parts[name] = { name: name, min: b.min.clone(), max: b.max.clone(), c: c.clone() }; order.push(name); }
      else { p.min.min(b.min); p.max.max(b.max); }
    }
    vm.traverse(function (o) {
      if (!o.isMesh) return;
      // 用最近的具名祖先分组；没有则用自身名字
      var nm = null, p = o;
      while (p && p !== vm) { if (p.name) { nm = p.name; break; } p = p.parent; }
      if (!nm) nm = o.name || 'unnamed';
      note(nm, o);
    });
    var mm = function (v) { return Math.round(v * 1000 * 10) / 10; };   // 米→毫米，留一位
    var M = function (v) { return [mm(v.x), mm(v.y), mm(v.z)]; };

    var ps = order.map(function (n) {
      var p = parts[n];
      var sz = new T.Vector3().subVectors(p.max, p.min);
      return { name: n, min: M(p.min), max: M(p.max), size: M(sz), c: M(p.c) };
    });

    // 两两 AABB 相交：只报重叠体积 > 0 的对，并按重叠深度排序
    var hits = [];
    for (var i = 0; i < ps.length; i++) {
      for (var j = i + 1; j < ps.length; j++) {
        var a = parts[ps[i].name], b = parts[ps[j].name];
        var ox = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
        var oy = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
        var oz = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z);
        if (ox > 0 && oy > 0 && oz > 0) {
          hits.push({ a: ps[i].name, b: ps[j].name, ov: [mm(ox), mm(oy), mm(oz)], vol: mm(ox * oy * oz) });
        }
      }
    }
    hits.sort(function (p, q2) { return q2.vol - p.vol; });

    // 顶点级穿插排查：AABB 对倾斜的手轮太粗（disk 的包围盒是整块方框）。
    // 把手轮/轴的每个顶点变换到世界坐标，实测是否落进对夹盘实体（x≈[1.9r,3.12r]、半径<1.70r）
    // 或阀体母线以内（|x|≤L/2 且半径<rBody(x)）。单位 mm。
    var probes = [], clear = [];
    (function () {
      var r0 = dn / 2, hh = Math.max(0.06, dn * 1.95) / 2, rB0 = r0 * 1.64;
      var barrelR = function (ax) {
        var t = hh - Math.abs(ax);                 // 离阀体端面的距离（与 plugBodyRadius 同式）
        if (t < 0) return 0;
        var rEnd = r0 * 1.18, rMid = r0 * 1.22, neck = r0 * 0.32, sh = r0 * 0.34;
        if (t < neck) return rEnd + (rMid - rEnd) * (t / neck);
        if (t < neck + sh) { var u = (t - neck) / sh, s = u * u * (3 - 2 * u); return rMid + (rB0 - rMid) * s; }
        return rB0;
      };
      // 盘面/箱侧壁参考位置：按已量出的实际包围盒取，不另猜参数
      var pWall = parts['plug.wall'], pBelt = parts['plug.belt'];
      var boxX = pBelt ? pBelt.max.x : (pWall ? pWall.max.x : 1.37 * r0);
      var jointR = 1.70 * r0;
      vm.traverse(function (o) {
        if (!o.isMesh) return;
        var nm = null, p = o;
        while (p && p !== vm) { if (p.name) { nm = p.name; break; } p = p.parent; }
        if (!nm || !/wheel|shaft/.test(nm)) return;   // 对夹盘本身就在盘体积内，不自测
        var pos = o.geometry.attributes.position, v = new T.Vector3();
        var hitFl = 0, hitBody = 0, hitBox = 0, worstFl = 0, worstBody = 0, worstBox = 0;
        var gapFl = 1e9, gapBox = 1e9;
        for (var i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
          var rad = Math.hypot(v.y, v.z), ax = Math.abs(v.x);
          if (ax > 1.95 * r0 && ax < 3.56 * r0) {
            if (rad - jointR < gapFl) gapFl = rad - jointR;
            if (rad < jointR) { hitFl++; if (jointR - rad > worstFl) worstFl = jointR - rad; }
          }
          var br = barrelR(v.x);
          if (br > 0) { if (rad - br < gapFl) gapFl = Math.min(gapFl, rad - br); }
          if (br > 0 && rad < br) { hitBody++; if (br - rad > worstBody) worstBody = br - rad; }
          // 手轮/轴是否顶进箱体侧面：只看落在箱体 y/z 投影（各放 20mm 余量）内的顶点
          if (pWall && v.y > pWall.min.y - 0.02 && v.y < pWall.max.y + 0.02 && v.z > pWall.min.z - 0.02 && v.z < pWall.max.z + 0.02) {
            var d = v.x - boxX;                      // >0 = 越过箱侧壁（穿插），<0 = 还差多少留缝
            if (d > 0) { hitBox++; if (d > worstBox) worstBox = d; }
            if (-d < gapBox) gapBox = -d;
          }
        }
        var rec = {
          name: nm, verts: pos.count, inFlange: hitFl, depthFlange_mm: Math.round(worstFl * 10000) / 10,
          inBarrel: hitBody, depthBarrel_mm: Math.round(worstBody * 10000) / 10
        };
        if (hitFl || hitBody) probes.push(rec);
        clear.push({ name: nm, verts: pos.count, gapFlange_mm: gapFl > 900 ? null : Math.round(gapFl * 10000) / 10, intoBox_mm: hitBox ? Math.round(worstBox * 10000) / 10 : 0, gapBox_mm: gapBox > 900 ? null : Math.round(gapBox * 10000) / 10 });
      });
    })();

    var out = { kind: kind, dn: dn, r_mm: mm(dn / 2), parts: ps, hits: hits, probes: probes, clear: clear };
    var pre = document.createElement('pre');
    pre.id = 'audit-out';
    pre.textContent = JSON.stringify(out, null, 1);
    document.body.appendChild(pre);
    document.title = 'AUDIT-DONE';
    } catch (err) {
      var pe = document.getElementById('audit-out') || document.body.appendChild(document.createElement('pre'));
      pe.id = 'audit-out';
      pe.textContent = 'AUDIT-ERROR ' + (err && err.stack ? err.stack : err);
    }
  }
  run();
})();
