/* 底图瓦片调度核心（P0.2 / T-1，纯逻辑、零依赖）
   参考 MapLibre GL JS 的调度模型：SSE 选层 + best-available 父级垫底 + pinned 当前层 + LRU 淘汰 +
   失败负缓存单列限额 + 并发上限请求队列。本文件只提供纯函数与纯数据结构，不触碰 DOM / Image / Canvas，
   可直接被 node --test 单测；js/app.js 负责把决策结果落成真实的 Image 加载与绘制。

   导出（UMD 风格，浏览器挂 window.DT_TILES.TileScheduler，Node 走 module.exports）：
     selectZoom({ zoom, tilted, tiltScale, diveZi, minZoom=9, maxZoom=15, siteZoom=15, siteAt=14.2 })
     visibleTiles({ lon, lat, zoom, zi, W, H, tile=256, project })
     parentFallback({ zi, x, y, maxUp=4, hasCached })
     prefetchCandidates({ zi, cx, cy, hw, hh, tileCount, isReadyOrFailed, maxOut=40 })
     planEvict({ entries, max, failMax, visKeys, failRetryMs, now, netDead, failOf, atOf })
     createCache({ max, failMax, failRetryMs })
     createRequestQueue({ concurrency })
   ========================================================================== */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.DT_TILES = root.DT_TILES || {};
    root.DT_TILES.TileScheduler = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function wrapX(x, n) { return ((x % n) + n) % n; }

  /* ---------------- 选层（SSE 等效实现） ----------------
     以 256px 瓦片为基准：1 瓦片在屏幕上占 2^zoom 逻辑像素，缩放补偿 tiltScale（倾斜态 CSS 放大）后
     等效视觉缩放 = zoom + log2(tiltScale)。目标层取最近整数并夹到 [minZoom, maxZoom]。
     站点特写（siteZoom=15）只在高缩放（>=siteAt）启用，避免从站场拉回总览途中请求过渡瓦片。
     俯冲期锁层（diveZi）优先，全程不切层。 */
  function selectZoom(o) {
    o = o || {};
    var zoom = +o.zoom;
    if (!isFinite(zoom)) zoom = 0;
    var minZoom = o.minZoom == null ? 9 : o.minZoom;
    var maxZoom = o.maxZoom == null ? 15 : o.maxZoom;
    var diveZi = o.diveZi || 0;
    if (diveZi) return clamp(diveZi, minZoom, maxZoom);
    var siteAt = o.siteAt == null ? 14.2 : o.siteAt;
    if (zoom >= siteAt) return clamp(o.siteZoom == null ? 15 : o.siteZoom, minZoom, maxZoom);
    var comp = 0;
    if (o.tilted) {
      var ts = +o.tiltScale;
      if (isFinite(ts) && ts > 1) comp = Math.log2(ts);
    }
    var z = Math.round(zoom + comp);
    if (z > 12) z = 12;               // 总览/俯冲段最高 z12（z15 已由站点特写分支处理）
    return clamp(z, minZoom, maxZoom);
  }

  /* ---------------- 可见瓦片 ----------------
     project(lon, lat, zi) → { x, y }（世界像素坐标，y 向下），返回需绘制的瓦片：
     { x(已 wrap), rawX, y, key, dx, dy, dw, s }，按屏幕坐标可直接 drawImage。 */
  function visibleTiles(o) {
    var zi = o.zi, W = o.W, H = o.H, tile = o.tile == null ? 256 : o.tile;
    var project = o.project;
    var s = Math.pow(2, o.zoom - zi);
    var c = project(o.lon, o.lat, zi);
    var left = c.x - (W / 2) / s, top = c.y - (H / 2) / s;
    var right = left + W / s, bottom = top + H / s;
    var x0 = Math.floor(left / tile), x1 = Math.floor(right / tile);
    var y0 = Math.floor(top / tile), y1 = Math.floor(bottom / tile);
    var n = Math.pow(2, zi);
    var out = [];
    for (var x = x0; x <= x1; x++) {
      for (var y = y0; y <= y1; y++) {
        if (y < 0 || y >= n) continue;
        var xx = wrapX(x, n);
        out.push({
          x: xx, rawX: x, y: y, zi: zi, key: zi + '/' + xx + '/' + y,
          dx: (x * tile - left) * s, dy: (y * tile - top) * s, dw: tile * s + 0.6, s: s
        });
      }
    }
    return out;
  }

  /* ---------------- best-available 父级垫底 ----------------
     从 zi-1 逐级向上（最多 maxUp 级、最低到 z3），返回第一个已就绪祖先：
     { key, zi, x, y, fx, fy, k, dx, dy, dw }（fx/fy 为子瓦片在父瓦片内的 0..1 偏移，k 为层级差）。
     只查缓存（hasCached），绝不触发新请求。 */
  function parentFallback(o) {
    var zi = o.zi, x = o.x, y = o.y, maxUp = o.maxUp == null ? 4 : o.maxUp;
    var hasCached = o.hasCached;
    for (var k = 1; k <= maxUp; k++) {
      var az = zi - k;
      if (az < 3) break;
      var f = Math.pow(2, k), an = Math.pow(2, az);
      var ax = Math.floor(x / f), ay = Math.floor(y / f);
      if (ay < 0 || ay >= an) continue;
      var awx = wrapX(ax, an);
      var key = az + '/' + awx + '/' + ay;
      if (!hasCached(key)) continue;
      return { key: key, zi: az, x: awx, y: ay, f: f, dx: (x - ax * f) / f, dy: (y - ay * f) / f };
    }
    return null;
  }

  /* ---------------- 预取候选 ----------------
     只挑「未就绪且未失败」的候选，按到视口中心的距离平方升序，最多 maxOut 个。 */
  function prefetchCandidates(o) {
    var zi = o.zi, n = 1 << zi, tile = o.tile || 256;
    var hw = o.hw, hh = o.hh, isReadyOrFailed = o.isReadyOrFailed;
    var cx = o.cx, cy = o.cy;
    var list = [];
    for (var dx = -hw; dx <= hw; dx++) {
      for (var dy = -hh; dy <= hh; dy++) {
        var x = Math.floor(cx + dx), y = Math.floor(cy + dy);
        if (y < 0 || y >= n) continue;
        var xx = wrapX(x, n);
        var key = zi + '/' + xx + '/' + y;
        if (isReadyOrFailed(key)) continue;
        list.push({ k: key, d: dx * dx + dy * dy });
      }
    }
    list.sort(function (a, b) { return a.d - b.d; });
    var out = [];
    var maxOut = o.maxOut == null ? 40 : o.maxOut;
    for (var i = 0; i < list.length && i < maxOut; i++) out.push(list[i].k);
    return out;
  }

  /* ---------------- 淘汰决策 ----------------
     输入按 LRU 顺序（最早→最新）排列的 entries：[{ key, fail, failT, ok }]。
     规则：
       1) 失败条目超 failMax：从最旧的失败条目开始删到 failMax（不占正常配额）；
       2) 正常条目（非 fail）数超 max：跳过 pinned（当前画面可见）与失败条目，从最旧开始删；
       3) 在线状态（netDead=false）下，失败条目超过 failRetryMs 允许删除（重试）；
     返回 { remove: [key…], kept: 正常条目数 }，纯函数不改输入。 */
  function planEvict(o) {
    var entries = o.entries || [];
    var max = o.max, failMax = o.failMax;
    var now = o.now == null ? 0 : o.now;
    var retryMs = o.failRetryMs == null ? 15000 : o.failRetryMs;
    var netDead = !!o.netDead;
    var vis = o.visKeys || null;
    var remove = [];
    var removeSet = Object.create(null);
    var failCount = 0, okCount = 0;
    var i, e;
    for (i = 0; i < entries.length; i++) {
      e = entries[i];
      if (e.fail) failCount++;
      else okCount++;
    }
    // 1) 失败条目：在线且过期的优先删（允许重试），其次超限时删最旧
    var failEntries = [];
    for (i = 0; i < entries.length; i++) {
      e = entries[i];
      if (!e.fail) continue;
      if (!netDead && retryMs > 0 && now - (e.failT || 0) > retryMs) {
        remove.push(e.key); removeSet[e.key] = 1; failCount--;
      } else {
        failEntries.push(e);
      }
    }
    for (i = 0; i < failEntries.length && failCount > failMax; i++) {
      var fk = failEntries[i].key;
      if (removeSet[fk]) continue;
      remove.push(fk); removeSet[fk] = 1; failCount--;
    }
    // 2) 正常条目超限：LRU 顺序淘汰非 pinned
    for (i = 0; i < entries.length && okCount > max; i++) {
      e = entries[i];
      if (e.fail || removeSet[e.key]) continue;
      // pinned：当前画面正在使用（visKeys 可为 Set（有 has）或普通对象）
      if (vis && (typeof vis.has === 'function' ? vis.has(e.key) : vis[e.key])) continue;
      remove.push(e.key); removeSet[e.key] = 1; okCount--;
    }
    return { remove: remove, kept: okCount, failKept: failCount };
  }

  /* ---------------- LRU 瓦片缓存（供接线与单测复用） ----------------
     条目：{ key, state: 'loading'|'ok'|'fail', t0, failT, value }
     get 命中即刷新 LRU（Map 删除再插入）；put 超限时按 planEvict 淘汰。 */
  function createCache(o) {
    o = o || {};
    var cache = new Map();
    var max = o.max == null ? 1400 : o.max;
    var failMax = o.failMax == null ? 320 : o.failMax;
    var retryMs = o.failRetryMs == null ? 15000 : o.failRetryMs;
    function touch(key, e) { cache.delete(key); cache.set(key, e); }
    function get(key) {
      var e = cache.get(key);
      if (!e) return null;
      touch(key, e);
      return e;
    }
    function has(key) { return cache.has(key); }
    function put(key, entry) {
      if (cache.has(key)) cache.delete(key);
      cache.set(key, entry);
      return evict();
    }
    function del(key) { return cache.delete(key); }
    function evict(netDead, now) {
      var entries = [];
      cache.forEach(function (e, k) { entries.push({ key: k, fail: e.state === 'fail', failT: e.failT || 0 }); });
      var plan = planEvict({ entries: entries, max: max, failMax: failMax, visKeys: null, failRetryMs: retryMs, now: now == null ? 0 : now, netDead: !!netDead });
      for (var i = 0; i < plan.remove.length; i++) cache.delete(plan.remove[i]);
      return plan;
    }
    function stats() {
      var ok = 0, fail = 0, loading = 0;
      cache.forEach(function (e) {
        if (e.state === 'ok') ok++;
        else if (e.state === 'fail') fail++;
        else loading++;
      });
      return { size: cache.size, ok: ok, fail: fail, loading: loading };
    }
    return {
      get: get, has: has, put: put, del: del, delete: del, evict: evict, stats: stats,
      get max() { return max; }, set max(v) { max = v; }, get failMax() { return failMax; }, set failMax(v) { failMax = v; },
      keys: function () { return Array.from(cache.keys()); }
    };
  }

  /* ---------------- 请求队列（并发上限 + 可中止） ----------------
     enqueue(taskKey, run) → Promise；run(done) 里在加载成功后调用 done() 释放并发位。
     支持按 key 去重；abortKey(key) 把在途任务标记为作废（由调用方检查）；abortAll() 清空排队。 */
  function createRequestQueue(o) {
    o = o || {};
    var concurrency = o.concurrency == null ? 6 : Math.max(1, o.concurrency | 0);
    var queue = [], inflight = Object.create(null), active = 0, abortedAll = false;
    function pump() {
      while (active < concurrency && queue.length) {
        var item = queue.shift();
        if (item.cancelled) continue;
        active++;
        inflight[item.key] = item;
        var remain = false;
        var release = function () {
          if (remain) return;
          remain = true;
          active--;
          if (inflight[item.key] === item) delete inflight[item.key];
          try { item.resolve(); } catch (e) {}
          pump();
        };
        try {
          item.run(release, function isAborted() { return item.cancelled || abortedAll; });
        } catch (e) {
          release();
        }
      }
    }
    function enqueue(key, run) {
      if (inflight[key]) return Promise.resolve();   // 在途去重
      return new Promise(function (resolve) {
        queue.push({ key: key, run: run, resolve: resolve, cancelled: false });
        pump();
      });
    }
    function cancelKey(key) {
      var it = inflight[key];
      if (it) { it.cancelled = true; delete inflight[key]; }
      for (var i = 0; i < queue.length; i++) if (queue[i].key === key) { queue[i].cancelled = true; break; }
    }
    function abortAll() {
      abortedAll = true;
      queue.forEach(function (q) { q.cancelled = true; q.resolve(); });
      queue.length = 0;
      Object.keys(inflight).forEach(function (k) { inflight[k].cancelled = true; });
    }
    function reset() { abortedAll = false; queue.length = 0; inflight = Object.create(null); active = 0; }
    function stats() { return { active: active, queued: queue.length, concurrency: concurrency }; }
    return { enqueue: enqueue, cancelKey: cancelKey, abortAll: abortAll, reset: reset, stats: stats };
  }

  /* ---------------- 进站预热瓦片清单 ----------------
     站点特写周边预热：地面 z15/z12 + 高程阴影 z11/z13；按世界像素投影切瓦片，
     自动丢弃越界 y。返回 [{ hill, z, x, y }]，调用方按分片发送请求。 */
  function stationWarmJobs(o) {
    o = o || {};
    var tile = o.tile == null ? 256 : o.tile;
    var project = o.project;
    var configs = o.configs || [
      { hill: false, z: 15, rx: 7, ry: 5 },
      { hill: false, z: 12, rx: 5, ry: 4 },
      { hill: true, z: 11, rx: 4, ry: 3 },
      { hill: true, z: 13, rx: 2, ry: 2 }
    ];
    var jobs = [];
    configs.forEach(function (cfg) {
      var z = cfg.z, rx = cfg.rx, ry = cfg.ry;
      var c = project(o.lon, o.lat, z), n = Math.pow(2, z);
      var cx = Math.floor(c.x / tile), cy = Math.floor(c.y / tile);
      for (var dx = -rx; dx <= rx; dx++) {
        for (var dy = -ry; dy <= ry; dy++) {
          var x = cx + dx, y = cy + dy;
          if (x < 0 || x >= n || y < 0 || y >= n) continue;
          jobs.push({ hill: !!cfg.hill, z: z, x: x, y: y });
        }
      }
    });
    return jobs;
  }

  return {
    VERSION: 1,
    selectZoom: selectZoom,
    visibleTiles: visibleTiles,
    parentFallback: parentFallback,
    prefetchCandidates: prefetchCandidates,
    planEvict: planEvict,
    createCache: createCache,
    createRequestQueue: createRequestQueue,
    stationWarmJobs: stationWarmJobs
  };
});
