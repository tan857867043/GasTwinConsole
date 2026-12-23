/* js/tiles/scheduler.js 瓦片调度核心单元测试（node:test，零依赖）
   覆盖：SSE 选层（缩放/倾斜/俯冲/边界）、可见瓦片（wrap/bounds）、best-available 父级垫底、
        预取候选排序与上限、LRU 淘汰（失败限额/在线重试/pinned/超限）、LRU 缓存、并发队列。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/tiles/scheduler.js'), 'utf8');

function load() {
  vm.runInThisContext(SRC, { filename: 'js/tiles/scheduler.js' });
  return globalThis.DT_TILES.TileScheduler;
}
const TS = load();

// 简化的 Web 墨卡托投影（测试用，256px 世界尺寸）
function project(lon, lat, z) {
  const n = 256 * Math.pow(2, z);
  const x = (lon + 180) / 360 * n;
  const s = Math.sin(lat * Math.PI / 180);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
  return { x: x, y: y };
}

test('selectZoom：站点特写阈值（>=14.2 用 z15），正常段四舍五入夹到 [9,12]', () => {
  assert.equal(TS.selectZoom({ zoom: 8.5 }), 9);
  assert.equal(TS.selectZoom({ zoom: 10.4 }), 10);
  assert.equal(TS.selectZoom({ zoom: 10.6 }), 11);
  assert.equal(TS.selectZoom({ zoom: 13.5 }), 12);
  assert.equal(TS.selectZoom({ zoom: 14.19 }), 12);
  assert.equal(TS.selectZoom({ zoom: 14.2 }), 15);
  assert.equal(TS.selectZoom({ zoom: 16 }), 15);
});

test('selectZoom：倾斜补偿只作用于总览段（z10~z12），站点特写不受影响', () => {
  // tiltScale=2 → +1 层
  assert.equal(TS.selectZoom({ zoom: 10.4, tilted: true, tiltScale: 2 }), 11);
  assert.equal(TS.selectZoom({ zoom: 10.4, tilted: false, tiltScale: 2 }), 10);
  // 倾斜态不会把总览推过 z12
  assert.equal(TS.selectZoom({ zoom: 12.4, tilted: true, tiltScale: 4 }), 12);
  // 站点特写只看 zoom
  assert.equal(TS.selectZoom({ zoom: 14.6, tilted: true, tiltScale: 4 }), 15);
  // 非法 tiltScale 不产生 NaN
  assert.equal(TS.selectZoom({ zoom: 10.4, tilted: true, tiltScale: 0.5 }), 10);
  assert.equal(TS.selectZoom({ zoom: 10.4, tilted: true, tiltScale: NaN }), 10);
});

test('selectZoom：俯冲锁层优先于一切，且夹在 [minZoom,maxZoom]', () => {
  assert.equal(TS.selectZoom({ zoom: 8, diveZi: 12 }), 12);
  assert.equal(TS.selectZoom({ zoom: 15, diveZi: 12 }), 12);
  assert.equal(TS.selectZoom({ zoom: 10, diveZi: 3 }), 9);
  assert.equal(TS.selectZoom({ zoom: 10, diveZi: 99, maxZoom: 15 }), 15);
  assert.equal(TS.selectZoom({ zoom: NaN }), 9);
});

test('visibleTiles：覆盖视口且坐标落点正确，越界 y 丢弃，x 跨经度回绕', () => {
  const zi = 10, zoom = 10, W = 800, H = 600;
  const tiles = TS.visibleTiles({ lon: 106.5, lat: 29.5, zoom, zi, W, H, tile: 256, project });
  assert.ok(tiles.length > 0);
  const keys = new Set(tiles.map(t => t.key));
  assert.equal(keys.size, tiles.length, '可见瓦片 key 不重复');
  const n = Math.pow(2, zi);
  for (const t of tiles) {
    assert.ok(t.x >= 0 && t.x < n);
    assert.ok(t.y >= 0 && t.y < n);
    assert.equal(t.key, zi + '/' + t.x + '/' + t.y);
    assert.ok(t.dw >= 256 - 0.01);
  }
  // 所有瓦片应覆盖整个视口：宽高边界都在屏幕内
  const minDx = Math.min(...tiles.map(t => t.dx));
  const maxDx = Math.max(...tiles.map(t => t.dx + t.dw));
  assert.ok(minDx <= 0.01 && maxDx >= W - 0.01);

  // 经度 180° 边界：rawX 为负或 >= n 时 x 仍回绕到 [0,n)
  const wrap = TS.visibleTiles({ lon: -180, lat: 0, zoom: 10, zi, W: 400, H: 300, tile: 256, project });
  for (const t of wrap) {
    assert.ok(t.x >= 0 && t.x < n);
  }
  // 极区附近越界 y：直接裁掉，但不会抛错
  const pole = TS.visibleTiles({ lon: 0, lat: 85, zoom: 9, zi: 9, W: 400, H: 300, tile: 256, project });
  for (const t of pole) assert.ok(t.y >= 0 && t.y < 512);
});

test('visibleTiles：缩放拉远时瓦片像素尺寸按 2^(zoom-zi) 缩放', () => {
  const tiles = TS.visibleTiles({ lon: 106.5, lat: 29.5, zoom: 8, zi: 9, W: 800, H: 600, tile: 256, project });
  for (const t of tiles) {
    assert.ok(Math.abs(t.s - 0.5) < 1e-9);
    assert.ok(Math.abs(t.dw - (128 + 0.6)) < 1e-6);
  }
});

test('parentFallback：只能命中已就绪祖先，最多上溯 maxUp 级，最低 z3', () => {
  const cached = new Set(['12/10/20', '11/5/10']);
  // z13 瓦片 (40,80) 的 z12 父级是 (20,40) 未缓存，z11 父级是 (10,20) 未缓存，z10 是 (5,10) → 未在集合；z9 (2,5)
  let got = TS.parentFallback({ zi: 13, x: 40, y: 80, hasCached: k => cached.has(k), maxUp: 4 });
  assert.equal(got, null);
  // z13 (40,82) → z12 (20,41) 未命中；z13 (80,160) → z12 (40,80) 命中 '12/40/80'（不在集合）→ null
  got = TS.parentFallback({ zi: 13, x: 80, y: 160, hasCached: k => cached.has(k) });
  assert.equal(got, null);
  // 构造真实命中：z13 (80,160) 的 z12 父级 (40,80) → 让它存在
  cached.add('12/40/80');
  got = TS.parentFallback({ zi: 13, x: 80, y: 160, hasCached: k => cached.has(k) });
  assert.ok(got);
  assert.equal(got.key, '12/40/80');
  assert.equal(got.zi, 12);
  assert.equal(got.x, 40);
  assert.equal(got.y, 80);
  assert.ok(Math.abs(got.dx - 0) < 1e-9);
  assert.ok(Math.abs(got.dy - 0) < 1e-9);
  // x 在父级内部的偏移：z13 (81,160) → 同一 z12 父级，dx=0.5
  got = TS.parentFallback({ zi: 13, x: 81, y: 160, hasCached: k => cached.has(k) });
  assert.equal(got.key, '12/40/80');
  assert.ok(Math.abs(got.dx - 0.5) < 1e-9);
  // 低层保护：z5 上溯到 z4 之后不再低于 z3
  const low = new Set(['3/1/1', '2/0/0']);
  const gotLow = TS.parentFallback({ zi: 5, x: 4, y: 4, hasCached: k => low.has(k), maxUp: 8 });
  assert.ok(gotLow && gotLow.zi >= 3);
});

test('prefetchCandidates：只选未就绪且未失败的候选，按距离升序、限 maxOut，y 越界跳过', () => {
  const ready = new Set(['10/10/10']);
  const list = TS.prefetchCandidates({
    zi: 10, cx: 10.5, cy: 10.5, hw: 2, hh: 2,
    isReadyOrFailed: k => ready.has(k), maxOut: 5
  });
  assert.equal(list.length, 5);
  for (const k of list) assert.ok(!ready.has(k));
  // 最近的四个对角候选应排在最前
  assert.equal(list[0].split('/')[0], '10');
  assert.ok(list.some(k => k === '10/11/10'));
  // maxOut 不被超出；n 边界 y<0 或 >=n 被跳过
  const edge = TS.prefetchCandidates({ zi: 2, cx: 1, cy: 0.2, hw: 1, hh: 1, isReadyOrFailed: () => false, maxOut: 40 });
  for (const k of edge) {
    const y = +k.split('/')[2];
    assert.ok(y >= 0 && y < 4);
  }
  const none = TS.prefetchCandidates({ zi: 10, cx: 1, cy: 1, hw: 0, hh: 0, isReadyOrFailed: () => true, maxOut: 40 });
  assert.deepEqual(none, []);
});

test('planEvict：失败条目超限先删最旧失败项，不占正常配额', () => {
  const entries = [];
  for (let i = 0; i < 10; i++) entries.push({ key: 'ok' + i, fail: false });
  for (let i = 0; i < 6; i++) entries.push({ key: 'fail' + i, fail: true, failT: 1000 + i });
  const plan = TS.planEvict({ entries, max: 10, failMax: 3, netDead: true, now: 2000 });
  // 6 个失败 → 超 3，删最旧 3 个
  assert.deepEqual(plan.remove, ['fail0', 'fail1', 'fail2']);
  assert.equal(plan.kept, 10);
  assert.equal(plan.failKept, 3);
});

test('planEvict：在线时过期失败条目优先删除以允许重试', () => {
  const entries = [{ key: 'f1', fail: true, failT: 1000 }, { key: 'f2', fail: true, failT: 19000 }, { key: 'ok', fail: false }];
  const plan = TS.planEvict({ entries, max: 100, failMax: 10, netDead: false, now: 20000, failRetryMs: 15000 });
  assert.deepEqual(plan.remove, ['f1']);
  assert.equal(plan.failKept, 1);
});

test('planEvict：正常条目超限按 LRU 从旧到新删，pinned（可见）不删', () => {
  const entries = [];
  for (let i = 0; i < 8; i++) entries.push({ key: 'k' + i, fail: false });
  const plan = TS.planEvict({ entries, max: 5, failMax: 3, netDead: true, now: 0, visKeys: { k0: true, k1: true } });
  // 需删 3 个：k0/k1 被 pinned，删 k2,k3,k4
  assert.deepEqual(plan.remove, ['k2', 'k3', 'k4']);
  assert.equal(plan.kept, 5);
});

test('planEvict：全被 pinned 时不强删，kept 保持超限状态', () => {
  const entries = ['a', 'b', 'c'].map(k => ({ key: k, fail: false }));
  const vis = { a: true, b: true, c: true };
  const plan = TS.planEvict({ entries, max: 1, failMax: 3, netDead: true, now: 0, visKeys: vis });
  assert.deepEqual(plan.remove, []);
  assert.equal(plan.kept, 3);
});

test('createCache：LRU 命中刷新顺序，put 超限触发淘汰，失败独立限额，stats 准确', () => {
  const c = TS.createCache({ max: 3, failMax: 2, failRetryMs: 15000 });
  c.put('a', { state: 'ok' });
  c.put('b', { state: 'ok' });
  c.put('c', { state: 'ok' });
  assert.equal(c.stats().ok, 3);
  c.get('a');                       // a 变最新 → 顺序 b,c,a
  c.put('d', { state: 'ok' });      // 超 1：删最旧 b
  assert.equal(c.has('b'), false);
  assert.equal(c.has('a'), true);
  assert.deepEqual(c.keys(), ['c', 'a', 'd']);
  // 失败条目超限：独立删最旧失败项，不动正常条目
  c.put('f1', { state: 'fail', failT: 1000 });
  c.put('f2', { state: 'fail', failT: 1001 });
  c.put('f3', { state: 'fail', failT: 1002 });
  assert.equal(c.stats().fail, 2);
  assert.equal(c.stats().ok, 3);
  assert.equal(c.has('f1'), false);
  // 删除
  c.del('d');
  assert.equal(c.has('d'), false);
  assert.equal(c.get('missing'), null);
});

test('createRequestQueue：并发不超过上限，按释放补位，同 key 去重', async () => {
  const q = TS.createRequestQueue({ concurrency: 2 });
  let running = 0, peak = 0;
  const releases = [];
  const p = [];
  for (let i = 0; i < 5; i++) {
    p.push(q.enqueue('k' + i, (done) => {
      running++; peak = Math.max(peak, running);
      releases.push(() => { running--; done(); });
    }));
  }
  assert.deepEqual(q.stats(), { active: 2, queued: 3, concurrency: 2 });
  // 同 key 在途去重
  q.enqueue('k0', () => { throw new Error('不应重复执行'); });
  assert.equal(peak, 2);
  releases[0]();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(q.stats().active, 2);
  assert.equal(peak, 2);
  // 全部释放
  while (releases.length) {
    const r = releases.shift();
    r();
    await new Promise(r2 => setTimeout(r2, 0));
  }
  await Promise.all(p);
  assert.equal(q.stats().active, 0);
  assert.equal(peak, 2);
});

test('createRequestQueue：abortAll 取消排队任务并清空队列；cancelKey 标记在途作废', async () => {
  const q = TS.createRequestQueue({ concurrency: 1 });
  let abortedSeen = false;
  let rel = null;
  const p1 = q.enqueue('a', (done, isAborted) => { rel = () => { abortedSeen = isAborted(); done(); }; });
  const p2 = q.enqueue('b', () => { throw new Error('被取消的任务不应执行'); });
  q.abortAll();
  assert.deepEqual(q.stats(), { active: 1, queued: 0, concurrency: 1 });
  rel();
  await Promise.all([p1, p2]);
  assert.equal(abortedSeen, true);
  q.reset();
  let ran = false;
  await q.enqueue('c', (done) => { ran = true; done(); });
  assert.equal(ran, true);
  assert.equal(q.stats().queued, 0);
});

test('stationWarmJobs：默认配置生成地面 165+99、高程 63+25 共 352 个预热瓦片', () => {
  const jobs = TS.stationWarmJobs({
    lon: 108.12, lat: 30.86,
    project: () => ({ x: 256 * 50.5, y: 256 * 50.5 })
  });
  assert.equal(jobs.length, 352);
  assert.equal(jobs.filter(j => j.z === 15 && !j.hill).length, 165);
  assert.equal(jobs.filter(j => j.z === 12 && !j.hill).length, 99);
  assert.equal(jobs.filter(j => j.z === 11 && j.hill).length, 63);
  assert.equal(jobs.filter(j => j.z === 13 && j.hill).length, 25);
  assert.deepEqual(jobs[0], { hill: false, z: 15, x: 43, y: 45 });
});

test('stationWarmJobs：越界瓦片被丢弃，支持自定义配置与 tile 尺寸', () => {
  const jobs = TS.stationWarmJobs({
    lon: 0, lat: 0,
    tile: 128,
    project: () => ({ x: 64, y: 64 }),
    configs: [{ hill: true, z: 1, rx: 2, ry: 2 }]
  });
  const keys = jobs.map(j => `${j.x}/${j.y}`);
  assert.deepEqual(keys.sort(), ['0/0', '0/1', '1/0', '1/1']);
  assert.ok(jobs.every(j => j.hill === true && j.z === 1));
});
