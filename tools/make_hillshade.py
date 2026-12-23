# -*- coding: utf-8 -*-
"""
离线高程瓦片（山体阴影）生成器

数据源：AWS Terrain Tiles（Mapzen Terrarium 编码，SRTM 30m 等公开高程）
        https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png
输出：<项目根>/tiles/hill/{z}/{y}/{x}.png  —— 与卫星瓦片同目录规则（z/y/x）

页面只做 drawImage 叠加，不需要读像素，因此 file:// 直接打开也能用。

用法：
    python tools/make_hillshade.py            生成缺失的阴影瓦片（已存在自动跳过）
    python tools/make_hillshade.py --dry      只统计数量
    python tools/make_hillshade.py --force    全部重算

说明：
- 高程原图缓存到系统临时目录，不占交付包体积
- z11 覆盖总览（同卫星 z12 的范围），z13 覆盖各站点特写
- 每块瓦片带 1 像素外扩环，梯度跨瓦片连续，拼接无缝
"""
import os
import sys
import math
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tiles', 'hill')
CACHE = os.path.join(os.environ.get('TEMP', '/tmp'), 'pipe-dem-cache')
SRC = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
DRY = '--dry' in sys.argv
FORCE = '--force' in sys.argv

# 站点坐标（与 index.html / station-data.js 一致）
STATIONS = [
    (107.97128629, 31.36387420),
    (107.98134397, 31.36398306),
    (107.55966578, 30.59202300),
    (108.05741066, 30.34776021),
    (108.31906835, 30.70260303),
    (108.40194473, 30.74724897),
]
# 总览范围（与 fetch-tiles.js 的 z12 BANDS 相同）
# 分级：z9/z10 供远景整屏少瓦片，z11 供中近景
BAND = {'zooms': (9, 10, 11), 'lon0': 105.55, 'lon1': 110.1, 'lat0': 29.65, 'lat1': 32.05}
# 站点特写范围（z13 ≈ 19m/px，足够体现站场周边沟谷）
# 半径要略大于「高倍视野半宽 + 站点命中阈值」，否则视口边缘会露出低层阴影
LOCAL = {'z': 13, 'dLon': 0.13, 'dLat': 0.10}

# 光照：西北 45° 高角，符合制图惯例
AZ_DEG, ALT_DEG, Z_FACTOR = 315.0, 45.0, 1.25
K_SHADOW, K_LIGHT = 1.5, 0.6


def lon2x(lon, z):
    return (lon + 180.0) / 360.0 * (2 ** z)


def lat2y(lat, z):
    s = math.sin(math.radians(lat))
    return (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * (2 ** z)


def y2lat(y, z):
    n = math.pi - 2 * math.pi * y / (2 ** z)
    return math.degrees(math.atan(0.5 * (math.exp(n) - math.exp(-n))))


def tile_list():
    s = set()
    b = BAND
    for z in b['zooms']:
        x0, x1 = int(math.floor(lon2x(b['lon0'], z))), int(math.floor(lon2x(b['lon1'], z)))
        y0, y1 = int(math.floor(lat2y(b['lat1'], z))), int(math.floor(lat2y(b['lat0'], z)))
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                s.add((z, x, y))
    loc = LOCAL
    for lon, lat in STATIONS:
        x0, x1 = int(math.floor(lon2x(lon - loc['dLon'], loc['z']))), int(math.floor(lon2x(lon + loc['dLon'], loc['z'])))
        y0, y1 = int(math.floor(lat2y(lat + loc['dLat'], loc['z']))), int(math.floor(lat2y(lat - loc['dLat'], loc['z'])))
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                s.add((loc['z'], x, y))
    return sorted(s)


def cache_path(z, x, y):
    d = os.path.join(CACHE, str(z), str(y))
    return os.path.join(d, '%d.png' % x)


def fetch(z, x, y):
    """下载高程原图到临时缓存（已存在则跳过），返回本地路径或 None"""
    p = cache_path(z, x, y)
    if os.path.exists(p) and os.path.getsize(p) > 100:
        return p
    os.makedirs(os.path.dirname(p), exist_ok=True)
    url = SRC.format(z=z, x=x, y=y)
    for n in range(4):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'pipe-hillshade/1.0'})
            with urllib.request.urlopen(req, timeout=30) as r:
                buf = r.read()
            if len(buf) < 100:
                raise IOError('empty')
            with open(p, 'wb') as f:
                f.write(buf)
            return p
        except Exception as e:
            if n == 3:
                print('  下载失败 %d/%d/%d: %s' % (z, x, y, e))
                return None
    return None


_elev_cache = {}


def elevation(z, x, y):
    """读 Terrarium 高程（米）；返回 256x256 float32 或 None"""
    key = (z, x, y)
    if key in _elev_cache:
        return _elev_cache[key]
    p = fetch(z, x, y)
    a = None
    if p:
        try:
            im = Image.open(p).convert('RGB')
            v = np.asarray(im, dtype=np.float32)
            a = v[:, :, 0] * 256.0 + v[:, :, 1] + v[:, :, 2] / 256.0 - 32768.0
        except Exception as e:
            print('  解码失败 %d/%d/%d: %s' % (z, x, y, e))
            a = None
    if a is not None and len(_elev_cache) < 240:
        _elev_cache[key] = a
    return a


def padded(z, x, y):
    """带 1 像素外扩环的高程块（258x258），邻块缺失则边缘复制"""
    c = elevation(z, x, y)
    if c is None:
        return None
    p = np.pad(c, 1, mode='edge').astype(np.float32)
    w = elevation(z, x - 1, y)
    e = elevation(z, x + 1, y)
    n = elevation(z, x, y - 1)
    s = elevation(z, x, y + 1)
    if w is not None:
        p[1:-1, 0] = w[:, -1]
    if e is not None:
        p[1:-1, -1] = e[:, 0]
    if n is not None:
        p[0, 1:-1] = n[-1, :]
    if s is not None:
        p[-1, 1:-1] = s[0, :]
    nw = elevation(z, x - 1, y - 1)
    ne = elevation(z, x + 1, y - 1)
    sw = elevation(z, x - 1, y + 1)
    se = elevation(z, x + 1, y + 1)
    p[0, 0] = (nw[-1, -1] if nw is not None else (n[-1, 0] if n is not None else p[1, 0]))
    p[0, -1] = (ne[-1, 0] if ne is not None else (n[-1, -1] if n is not None else p[1, -1]))
    p[-1, 0] = (sw[0, -1] if sw is not None else (s[0, 0] if s is not None else p[-2, 0]))
    p[-1, -1] = (se[0, 0] if se is not None else (s[0, -1] if s is not None else p[-2, -1]))
    return p


def blur3(a):
    """3 点高斯可分离模糊（边缘复制），用于压掉高倍层的地物噪声"""
    p = np.pad(a, 1, mode='edge')
    out = (p[:-2, 1:-1] + 2.0 * p[1:-1, 1:-1] + p[2:, 1:-1]) / 4.0
    q = np.pad(out, 1, mode='edge')
    return (q[1:-1, :-2] + 2.0 * q[1:-1, 1:-1] + q[1:-1, 2:]) / 4.0


def hillshade(z, x, y):
    """生成 256x256 RGBA 山体阴影（平坦处全透明）"""
    p = padded(z, x, y)
    if p is None:
        return None
    if z >= 13:
        # 高倍层：SRTM 30m 上采样后会把房屋、林冠当成起伏，做两次平滑再求梯度
        p = blur3(blur3(p))
    n = 2 ** z
    rows = np.arange(256, dtype=np.float64) + 0.5
    lat = np.array([y2lat(y + r / 256.0, z) for r in rows])
    mpp = 156543.03392 * np.cos(np.radians(lat)) / n       # 米/像素
    dzdx = (p[1:-1, 2:] - p[1:-1, :-2]) / (2.0 * mpp[:, None]) * Z_FACTOR
    dzdy = (p[2:, 1:-1] - p[:-2, 1:-1]) / (2.0 * mpp[:, None]) * Z_FACTOR
    slope = np.arctan(np.hypot(dzdx, dzdy))
    aspect = np.arctan2(dzdy, -dzdx)
    zen = math.radians(90.0 - ALT_DEG)
    az = math.radians(360.0 - AZ_DEG + 90.0)
    shade = (math.cos(zen) * np.cos(slope) +
             math.sin(zen) * np.sin(slope) * np.cos(az - aspect)) / math.cos(zen)
    d = shade - 1.0                                  # >0 迎光，<0 背光，0 平坦
    a = np.where(d < 0, -d * K_SHADOW, d * K_LIGHT)
    # 抖动，避免 8 位 alpha 在平滑坡面上出现色阶
    a = np.clip(a + (np.random.random(a.shape) - 0.5) / 255.0, 0.0, 1.0)
    rgb = np.where(d < 0, 0, 255)
    out = np.empty((256, 256, 4), dtype=np.uint8)
    out[:, :, 0] = rgb
    out[:, :, 1] = rgb
    out[:, :, 2] = rgb
    out[:, :, 3] = (a * 255.0 + 0.5).astype(np.uint8)
    return Image.fromarray(out, 'RGBA')


def out_path(z, x, y):
    return os.path.join(OUT, str(z), str(y), '%d.png' % x)


def build(t):
    z, x, y = t
    p = out_path(z, x, y)
    if not FORCE and os.path.exists(p) and os.path.getsize(p) > 200:
        return 'skip'
    im = hillshade(z, x, y)
    if im is None:
        return 'fail'
    os.makedirs(os.path.dirname(p), exist_ok=True)
    im.save(p, optimize=True)
    return 'ok'


def main():
    lst = tile_list()
    print('高程阴影瓦片：%d 块（z%s 总览, z%d 站点特写）'
          % (len(lst), '/z'.join(str(z) for z in BAND['zooms']), LOCAL['z']))
    if DRY:
        return
    # 先并发下载原图（含外扩环邻居），再并发计算阴影
    halo = set()
    for (z, x, y) in lst:
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                halo.add((z, x + dx, y + dy))
    halo_list = sorted(halo - set(lst))
    print('下载高程原图 %d 块（含邻块外环 %d 块）...' % (len(lst), len(halo_list)))
    with ThreadPoolExecutor(max_workers=8) as ex:
        list(ex.map(lambda t: fetch(*t), halo_list))
        list(ex.map(lambda t: fetch(*t), lst))

    ok = skip = fail = 0
    done = 0
    with ThreadPoolExecutor(max_workers=8) as ex:
        for r in ex.map(build, lst):
            done += 1
            if r == 'ok':
                ok += 1
            elif r == 'skip':
                skip += 1
            else:
                fail += 1
            if done % 100 == 0:
                print('进度 %d/%d  新增 %d  跳过 %d  失败 %d' % (done, len(lst), ok, skip, fail))
    size = 0
    for (z, x, y) in lst:
        p = out_path(z, x, y)
        if os.path.exists(p):
            size += os.path.getsize(p)
    print('完成：新增 %d，跳过 %d，失败 %d，阴影瓦片共 %.1f MB'
          % (ok, skip, fail, size / 1048576.0))


if __name__ == '__main__':
    main()
