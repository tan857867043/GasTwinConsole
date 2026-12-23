# -*- coding: utf-8 -*-
"""
总览地图 2.5D 地形高程数据生成器

数据源：AWS Terrarium (SRTM 30m)，与 make_hillshade.py 同源。
输出：tiles/dem/overview.js  —— 覆盖总览范围的一张低分辨率高程网格，
      打包成 base64 Int16（米），供前端构建 2.5D 地形网格做顶点位移。

范围（与 index.html overviewView / make_hillshade BAND 一致）：
  lon 105.55~110.10, lat 29.65~32.05, 目标网格约 240x160 采样点。
做法：按 z10 瓦片下载 Terrarium，双线性重采样到规则经纬网格，
      垂直夸张由前端控制，这里只存真实海拔米数。

用法：
  D:/ProgramData/anaconda3/python.exe tools/make_overview_dem.py
"""
import os, sys, math, base64, struct, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tiles', 'dem', 'overview.js')
CACHE = os.path.join(os.environ.get('TEMP', '/tmp'), 'pipe-dem-cache')
SRC = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'

LON0, LON1 = 105.55, 110.10
LAT0, LAT1 = 29.65, 32.05
Z = 10
NX, NY = 256, 168          # 网格采样点；约 1.8km/点，足够表现大巴山/Parallel岭谷
FORMAT = 0                 # 0 = Int16 米, -32768 = 无效


def lon2x(lon, z): return (lon + 180.0) / 360.0 * (2 ** z)
def lat2y(lat, z):
    s = math.sin(math.radians(lat))
    return (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * (2 ** z)


def fetch(z, x, y):
    p = os.path.join(CACHE, 'ov_%d_%d_%d.png' % (z, x, y))
    if os.path.exists(p) and os.path.getsize(p) > 100:
        return p
    os.makedirs(os.path.dirname(p), exist_ok=True)
    url = SRC.format(z=z, x=x, y=y)
    for n in range(4):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'pipe-dem/1.0'})
            with urllib.request.urlopen(req, timeout=30) as r:
                buf = r.read()
            if len(buf) < 100: raise IOError('empty')
            with open(p, 'wb') as f: f.write(buf)
            return p
        except Exception as e:
            if n == 3:
                print('  下载失败 %d/%d/%d: %s' % (z, x, y, e)); return None
    return None


def decode(p):
    v = np.asarray(Image.open(p).convert('RGB'), dtype=np.float32)
    return v[:, :, 0] * 256.0 + v[:, :, 1] + v[:, :, 2] / 256.0 - 32768.0


def main():
    x0, x1 = int(math.floor(lon2x(LON0, Z))), int(math.floor(lon2x(LON1, Z)))
    y0, y1 = int(math.floor(lat2y(LAT1, Z))), int(math.floor(lat2y(LAT0, Z)))
    tiles = [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
    print('总览高程：z%d，%d 块瓦片，重采样到 %dx%d 网格' % (Z, len(tiles), NX, NY))
    with ThreadPoolExecutor(max_workers=8) as ex:
        paths = list(ex.map(lambda t: fetch(Z, t[0], t[1]), tiles))
    # 拼接地高程大图
    big = np.full(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256), np.nan, dtype=np.float32)
    for (x, y), p in zip(tiles, paths):
        if p is None: continue
        a = decode(p)
        big[(y - y0) * 256:(y - y0 + 1) * 256, (x - x0) * 256:(x - x0 + 1) * 256] = a
    # 目标网格：每个采样点的像素坐标（瓦片空间）
    px = np.linspace(lon2x(LON0, Z) * 256 - x0 * 256,
                     lon2x(LON1, Z) * 256 - x0 * 256, NX)
    py = np.linspace(lat2y(LAT1, Z) * 256 - y0 * 256,
                     lat2y(LAT0, Z) * 256 - y0 * 256, NY)
    gx = np.clip(np.rint(px).astype(int), 0, big.shape[1] - 1)
    gy = np.clip(np.rint(py).astype(int), 0, big.shape[0] - 1)
    grid = big[gy[:, None], gx[None, :]]
    # 无效点用邻域均值填补（双线性近似：3x3 均值）
    nan = np.isnan(grid)
    if nan.any():
        from scipy.ndimage import generic_filter
        filled = generic_filter(np.nan_to_num(grid, nan=0.0), np.mean, size=5, mode='nearest')
        cnt = generic_filter((~nan).astype(float), np.mean, size=5, mode='nearest')
        grid = np.where(nan, filled / np.maximum(cnt, 1e-6), grid)
    grid = np.nan_to_num(grid, nan=0.0)
    lo, hi = float(grid.min()), float(grid.max())
    q = np.clip(np.rint(grid), -32768, 32767).astype('<i2')
    raw = q.tobytes()
    b64 = base64.b64encode(raw).decode('ascii')
    js = ('window.PF_OVERVIEW_DEM={lon0:%r,lon1:%r,lat0:%r,lat1:%r,nx:%d,ny:%d,min:%d,max:%d,h:"%s"};\n'
          % (LON0, LON1, LAT0, LAT1, NX, NY, int(lo), int(hi), b64))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f: f.write(js)
    print('完成：%s  %.1f KB，海拔 %d~%d m' % (OUT, len(js) / 1024.0, int(lo), int(hi)))


if __name__ == '__main__':
    main()
