/*
 * 离线卫星瓦片下载器
 * 用法：node tools/assets/fetch-tiles.js           下载缺失瓦片（已存在自动跳过）
 *       node tools/fetch-tiles.js --dry     只统计数量，不下载
 *
 * 输出目录：<项目根>/tiles/{z}/{y}/{x}.jpg
 * 数据源：Esri World Imagery（与页面在线底图一致）
 */
const https = require('https');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');   // tools/assets → 仓库根
const OUT = path.join(ROOT, 'tiles');
const DRY = process.argv.includes('--dry');
const TILE_BASE = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/';

// 站点坐标（与 index.html 中 STATIONS 保持一致）
const STATIONS = [
  [107.97128629, 31.36387420],
  [107.98134397, 31.36398306],
  [107.55966578, 30.59202300],
  [108.05741066, 30.34776021],
  [108.31906835, 30.70260303],
  [108.40194473, 30.74724897]
];

// 分级覆盖：只有两层瓦片，z12（总览 + 俯冲）与 z15（站点特写）
const BANDS = [
  // z12：覆盖总览整屏，含最小缩放与开场动画的视野
  { z0: 12, z1: 12, lon0: 105.55, lon1: 110.1, lat0: 29.65, lat1: 32.05 }
];

// 进站范围（z15）：每个站点周边足够填满 2560×1400 视口
const LOCAL = [
  { z0: 15, z1: 15, dLon: 0.09, dLat: 0.075 }
];

const lon2x = (lon, z) => (lon + 180) / 360 * Math.pow(2, z);
const lat2y = (lat, z) => {
  const s = Math.sin(lat * Math.PI / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * Math.pow(2, z);
};

function collect() {
  const set = new Set();
  const add = (z, x, y) => set.add(z + '/' + x + '/' + y);
  BANDS.forEach(b => {
    for (let z = b.z0; z <= b.z1; z++) {
      const x0 = Math.floor(lon2x(b.lon0, z)), x1 = Math.floor(lon2x(b.lon1, z));
      const y0 = Math.floor(lat2y(b.lat1, z)), y1 = Math.floor(lat2y(b.lat0, z));
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) add(z, x, y);
    }
  });
  LOCAL.forEach(box => {
    STATIONS.forEach(([lon, lat]) => {
      for (let z = box.z0; z <= box.z1; z++) {
        const x0 = Math.floor(lon2x(lon - box.dLon, z)), x1 = Math.floor(lon2x(lon + box.dLon, z));
        const y0 = Math.floor(lat2y(lat + box.dLat, z)), y1 = Math.floor(lat2y(lat - box.dLat, z));
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) add(z, x, y);
      }
    });
  });
  return [...set];
}

function download(key) {
  const [z, x, y] = key.split('/');
  const file = path.join(OUT, z, y, x + '.jpg');
  return new Promise(resolve => {
    if (fs.existsSync(file) && fs.statSync(file).size > 512) return resolve('skip');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const attempt = (n) => {
      https.get(TILE_BASE + z + '/' + y + '/' + x, res => {
        if (res.statusCode !== 200) {
          res.resume();
          if (n < 2) return setTimeout(() => attempt(n + 1), 400);
          return resolve('fail');
        }
        const chunks = [];
        res.on('data', d => chunks.push(d));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (buf.length < 512) return resolve('fail');
          fs.writeFileSync(file, buf);
          resolve('ok');
        });
      }).on('error', () => {
        if (n < 2) return setTimeout(() => attempt(n + 1), 600);
        resolve('fail');
      });
    };
    attempt(0);
  });
}

(async () => {
  const list = collect();
  console.log('瓦片总数：' + list.length + '（z12 总览区域 + 各站点 z15）');
  if (DRY) return;

  let ok = 0, skip = 0, fail = 0, bytes = 0, done = 0;
  const CONCURRENCY = 8;
  const queue = list.slice();
  const failed = [];

  async function worker() {
    while (queue.length) {
      const key = queue.shift();
      const r = await download(key);
      done++;
      if (r === 'ok') {
        ok++;
        const [z, x, y] = key.split('/');
        try { bytes += fs.statSync(path.join(OUT, z, y, x + '.jpg')).size; } catch (e) {}
      } else if (r === 'skip') skip++;
      else { fail++; failed.push(key); }
      if (done % 100 === 0) console.log('进度 ' + done + '/' + list.length + '  成功 ' + ok + '  跳过 ' + skip + '  失败 ' + fail);
    }
  }

  const t0 = Date.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log('完成：新增 ' + ok + '，已存在 ' + skip + '，失败 ' + fail +
    '，本次写入 ' + (bytes / 1048576).toFixed(1) + ' MB，用时 ' + ((Date.now() - t0) / 1000).toFixed(0) + ' s');
  if (failed.length) console.log('失败清单（可重跑本脚本补全）：\n' + failed.slice(0, 40).join('\n'));
})();