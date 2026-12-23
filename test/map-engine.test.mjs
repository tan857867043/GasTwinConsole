/* js/state/map-engine.js 总览取景纯计算单元测试（node:test，零依赖） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const rel of ['js/state/camera-motion.js', 'js/state/map-engine.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), { filename: rel });
}
const CAM = globalThis.DT_STATE.CameraMotion;
const ENG = globalThis.DT_STATE.MapEngine;
const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

const STATIONS = [
  { id: 'a', lon: 106.0, lat: 30.0 },
  { id: 'b', lon: 108.4, lat: 31.2 },
  { id: 'c', lon: 108.4, lat: 30.2 },
  { id: 'd', lon: 106.2, lat: 31.0 }
];
const OPTS = {
  safeL: 340, safeR: 1260, safeT: 212, safeB: 800, W: 1600, H: 900,
  toView: (x, y) => ({ x, y }),
  localScale: () => ({ x: 1, y: 1 })
};

test('computeOverview：返回有限且夹在 7.2–12 的镜头', () => {
  const ov = ENG.computeOverview(STATIONS, OPTS);
  assert.ok(ov && isFinite(ov.lon) && isFinite(ov.lat) && isFinite(ov.zoom));
  assert.ok(ov.zoom >= 7.2 && ov.zoom <= 12);
});

test('computeOverview：站点投影落在安全区内，且聚焦到安全区中心附近', () => {
  const ov = ENG.computeOverview(STATIONS, OPTS);
  const xs = [], ys = [];
  for (const s of STATIONS) {
    const lx = CAM.lon2x(s.lon, ov.zoom) - CAM.lon2x(ov.lon, ov.zoom) + OPTS.W / 2;
    const ly = CAM.lat2y(s.lat, ov.zoom) - CAM.lat2y(ov.lat, ov.zoom) + OPTS.H / 2;
    xs.push(lx); ys.push(ly);
  }
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  near(cx, (OPTS.safeL + OPTS.safeR) / 2, 25);
  near(cy, (OPTS.safeT + OPTS.safeB) / 2, 25);
  assert.ok(Math.min(...xs) - 70 >= OPTS.safeL - 6);
  assert.ok(Math.max(...xs) + 70 <= OPTS.safeR + 6);
});

test('computeOverview：空站场返回 null；单站居中且不会发散', () => {
  assert.equal(ENG.computeOverview([], OPTS), null);
  const one = ENG.computeOverview([{ lon: 108.12, lat: 30.86 }], OPTS);
  assert.ok(isFinite(one.lon) && isFinite(one.lat) && one.zoom >= 7.2 && one.zoom <= 12);
  const lx = CAM.lon2x(108.12, one.zoom) - CAM.lon2x(one.lon, one.zoom) + OPTS.W / 2;
  const ly = CAM.lat2y(30.86, one.zoom) - CAM.lat2y(one.lat, one.zoom) + OPTS.H / 2;
  near(lx, (OPTS.safeL + OPTS.safeR) / 2, 3);
  near(ly, (OPTS.safeT + OPTS.safeB) / 2, 40);
});

test('computeOverview：透视 toView/localScale 参与迭代且不修改入参', () => {
  const snapshot = JSON.stringify(STATIONS);
  const tilted = Object.assign({}, OPTS, {
    toView: (x, y) => ({ x: x * 0.98, y: y * 0.86 + 6 }),
    localScale: () => ({ x: 0.98, y: 0.86 })
  });
  const ov = ENG.computeOverview(STATIONS, tilted);
  assert.ok(isFinite(ov.lon) && isFinite(ov.lat) && isFinite(ov.zoom));
  assert.notDeepEqual(ov, ENG.computeOverview(STATIONS, OPTS), '透视参数应影响取景结果');
  assert.equal(JSON.stringify(STATIONS), snapshot, '不得修改站点入参');
});

test('MapEngine 导出常量与接口稳定', () => {
  assert.equal(ENG.VERSION, 1);
  assert.equal(ENG.HALF_W_MULTI, 160);
  assert.equal(typeof ENG.computeOverview, 'function');
});
