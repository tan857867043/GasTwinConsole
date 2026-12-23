/* js/state/camera-motion.js 投影与镜头运动纯函数单元测试（node:test，零依赖） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = fs.readFileSync(path.join(ROOT, 'js/state/camera-motion.js'), 'utf8');
vm.runInThisContext(SRC, { filename: 'js/state/camera-motion.js' });
const CAM = globalThis.DT_STATE.CameraMotion;

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const SAMPLE = { lon: 108.12, lat: 30.86, zoom: 7.6 };

test('投影往返：经纬度 ↔ 瓦片世界坐标在多个缩放级别可逆', () => {
  for (const z of [0, 7.6, 12, 15, 16.4]) {
    near(CAM.x2lon(CAM.lon2x(SAMPLE.lon, z), z), SAMPLE.lon);
    near(CAM.y2lat(CAM.lat2y(SAMPLE.lat, z), z), SAMPLE.lat);
  }
  const p = CAM.project(SAMPLE.lon, SAMPLE.lat, 12);
  near(p.x, CAM.lon2x(SAMPLE.lon, 12));
  near(p.y, CAM.lat2y(SAMPLE.lat, 12));
});

test('lat2y：北半球纬度越高 y 越小，赤道位于世界半高', () => {
  near(CAM.lat2y(0, 0), CAM.TILE / 2, 1e-9);
  assert.ok(CAM.lat2y(40, 0) < CAM.lat2y(30, 0));
});

test('boundsOf：按站场包围盒外扩默认 2%，空列表返回 null', () => {
  const b = CAM.boundsOf([
    { lon: 106, lat: 29 }, { lon: 108, lat: 31 }, { lon: 107, lat: 30 }
  ]);
  near(b.loLon, 106 - 2 * 0.02);
  near(b.hiLon, 108 + 2 * 0.02);
  near(b.loLat, 29 - 2 * 0.02);
  near(b.hiLat, 31 + 2 * 0.02);
  assert.equal(CAM.boundsOf([]), null);
  const custom = CAM.boundsOf([{ lon: 100, lat: 30 }, { lon: 110, lat: 40 }], 0);
  assert.deepEqual(custom, { loLon: 100, hiLon: 110, loLat: 30, hiLat: 40 });
});

test('clampGeo：限制在边界内，bounds 为空时原样返回', () => {
  const b = { loLon: 104, hiLon: 109, loLat: 28, hiLat: 32 };
  assert.deepEqual(CAM.clampGeo(103, 33, b), { lon: 104, lat: 32 });
  assert.deepEqual(CAM.clampGeo(105, 30, b), { lon: 105, lat: 30 });
  assert.deepEqual(CAM.clampGeo(105, 30, null), { lon: 105, lat: 30 });
});

test('panGeo：画布位移反向平移地图中心，并执行边界夹取', () => {
  const open = CAM.panGeo(SAMPLE.lon, SAMPLE.lat, SAMPLE.zoom, 110, 0, null);
  const before = CAM.project(SAMPLE.lon, SAMPLE.lat, SAMPLE.zoom);
  const after = CAM.project(open.lon, open.lat, SAMPLE.zoom);
  near(after.x, before.x - 110, 1e-3);
  near(after.y, before.y, 1e-3);
  const b = { loLon: 106, hiLon: 108, loLat: 29, hiLat: 31 };
  const bounded = CAM.panGeo(108, 31, SAMPLE.zoom, -10000, -10000, b);
  assert.deepEqual(bounded, { lon: 108, lat: 29 });
});

test('anchorGeo：缩放后锚点仍落在画布 (mx,my)，边界夹取生效', () => {
  const W = 1280, H = 720, mx = 320, my = 220;
  const anchor = { lon: SAMPLE.lon, lat: SAMPLE.lat };
  for (const z of [8.2, 12, 15]) {
    const c = CAM.anchorGeo(anchor, z, mx, my, W, H, null);
    const pa = CAM.project(anchor.lon, anchor.lat, z);
    const pc = CAM.project(c.lon, c.lat, z);
    near(pa.x - pc.x + W / 2, mx, 1e-3);
    near(pa.y - pc.y + H / 2, my, 1e-3);
  }
  const b = { loLon: 107, hiLon: 109, loLat: 30, hiLat: 32 };
  const clamped = CAM.anchorGeo({ lon: 108, lat: 30.5 }, 12, 0, 0, W, H, b);
  assert.ok(clamped.lon >= b.loLon && clamped.lon <= b.hiLon);
  assert.ok(clamped.lat >= b.loLat && clamped.lat <= b.hiLat);
});

test('pure：函数不修改入参且不依赖外部状态', () => {
  const anchor = { lon: SAMPLE.lon, lat: SAMPLE.lat };
  const bounds = CAM.boundsOf([anchor]);
  const snapshot = JSON.stringify({ anchor, bounds });
  CAM.anchorGeo(anchor, 12, 100, 100, 800, 600, bounds);
  CAM.panGeo(anchor.lon, anchor.lat, 12, 10, 20, bounds);
  CAM.clampGeo(anchor.lon, anchor.lat, bounds);
  assert.equal(JSON.stringify({ anchor, bounds }), snapshot);
});
