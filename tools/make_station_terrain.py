# -*- coding: utf-8 -*-
"""生成站场级三维地形数据（高程 + 卫星影像纹理）。

数据源：
  - 高程：AWS Terrarium (SRTM 30m)，z15，约 4.8 m/px
  - 影像：本地 tiles/15/{y}/{x}.jpg（已在离线包内）

输出（tiles/dem/）：
  - <id>.js   window.PF_TERRAIN[<id>] = {size, span, h: base64(Int16 高度厘米)}
  - <id>.jpg  512x512 卫星纹理，与高度网格同范围同朝向

用法： python tools/make_station_terrain.py [--force]
"""
import argparse
import base64
import io
import math
import os
import struct
import sys
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'tiles' / 'dem'
CACHE = Path(os.environ.get('TEMP', '/tmp')) / 'pipe-dem-cache'
SRC = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
ZOOM = 15
SPAN_M = 160            # 地形网格边长（米），与 viewer 的 ground 一致
GRID = 129              # 高度网格顶点数（每边）
TEX = 512               # 纹理尺寸
EXAGGERATION = 1.35     # 垂直夸张，让平缓站场也能看出起伏

STATIONS = [
    ('dk', 107.97128629, 31.36387420),
    ('nb', 107.98134397, 31.36398306),
    ('pj', 107.55966578, 30.59202300),
    ('zx', 108.05741066, 30.34776021),
    ('wz', 108.31906835, 30.70260303),
    ('wzp', 108.40194473, 30.74724897),
]


def geo_px(lon, lat, z):
    x = (lon + 180) / 360 * 256 * (2 ** z)
    s = math.sin(math.radians(lat))
    y = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * 256 * (2 ** z)
    return x, y


def m_per_px(lat):
    return 156543.03392 * math.cos(math.radians(lat)) / (2 ** ZOOM)


def get_tile(ix, iy, cache=True):
    """取一块 z15 Terrarium 瓦片的高度数组（米）。"""
    f = CACHE / ('terrarium_%d_%d.npy' % (ix, iy))
    if cache and f.exists():
        return np.load(f)
    url = SRC.format(z=ZOOM, x=ix, y=iy)
    data = urllib.request.urlopen(url, timeout=30).read()
    im = np.asarray(Image.open(io.BytesIO(data)).convert('RGB'), dtype=np.float64)
    h = im[:, :, 0] * 256 + im[:, :, 1] + im[:, :, 2] / 256 - 32768
    CACHE.mkdir(parents=True, exist_ok=True)
    if cache:
        np.save(f, h)
    return h


def get_image(ix, iy):
    """取本地 z15 卫星瓦片，缺失时返回 None。"""
    f = ROOT / 'tiles' / '15' / str(iy) / (str(ix) + '.jpg')
    if not f.exists():
        return None
    return np.asarray(Image.open(f).convert('RGB'), dtype=np.uint8)


def stitch(getter, x0, y0, x1, y1, channels, dtype):
    """把 [x0,x1) x [y0,y1) 范围的瓦片拼成一张大图。"""
    h = (y1 - y0) * 256
    w = (x1 - x0) * 256
    canvas = np.full((h, w) + ((channels,) if channels else ()), 0, dtype=dtype)
    for iy in range(y0, y1):
        for ix in range(x0, x1):
            v = getter(ix, iy)
            if v is None:
                continue
            yy = (iy - y0) * 256
            xx = (ix - x0) * 256
            canvas[yy:yy + 256, xx:xx + 256] = v
    return canvas


def build(sid, lon, lat, force=False):
    js = OUT / (sid + '.js')
    tex = OUT / (sid + '.jpg')
    if js.exists() and tex.exists() and not force:
        print('  %s 已存在，跳过' % sid)
        return

    px, py = geo_px(lon, lat, ZOOM)
    half_px = SPAN_M / 2 / m_per_px(lat)
    left, right = px - half_px, px + half_px
    top, bottom = py - half_px, py + half_px
    x0, x1 = int(math.floor(left // 256)), int(math.floor(right // 256)) + 1
    y0, y1 = int(math.floor(top // 256)), int(math.floor(bottom // 256)) + 1

    dem = stitch(lambda x, y: get_tile(x, y), x0, y0, x1, y1, 0, np.float64)
    img = stitch(lambda x, y: get_image(x, y), x0, y0, x1, y1, 3, np.uint8)

    # 裁剪到站点中心 160m，重采样为规则网格
    def crop_resize(arr, size, order):
        from PIL import Image as PILImage
        # 拼接图本身就是像素坐标，窗口边界直接减去瓦片原点即可
        ox = left - x0 * 256
        oy = top - y0 * 256
        sx = right - left
        sy = bottom - top
        iw, ih = arr.shape[1], arr.shape[0]
        xo, yo = int(round(ox)), int(round(oy))
        xw, yh = max(1, int(round(sx))), max(1, int(round(sy)))
        xo = max(0, min(xo, iw - xw)); yo = max(0, min(yo, ih - yh))
        sub = arr[yo:yo + yh, xo:xo + xw]
        im = PILImage.fromarray(sub)
        return np.asarray(im.resize((size, size), PILImage.BICUBIC))

    heights = crop_resize(dem, GRID, 3)
    center = float(heights[GRID // 2, GRID // 2])
    rel = (heights - center) * EXAGGERATION
    # 站场本身是平整过的：中心 40m 压平到 0，40~72m 平滑过渡到真实地形。
    # 否则陡坡会把 y=1.25 的管道和设备埋进地里。
    axis = (np.arange(GRID) + 0.5) / GRID * SPAN_M - SPAN_M / 2
    xx, yy = np.meshgrid(axis, axis)
    dist = np.sqrt(xx * xx + yy * yy)
    t = np.clip((dist - 40) / 32, 0, 1)
    t = t * t * (3 - 2 * t)
    rel = rel * t
    # 量化到厘米存入 Int16（±327.67 m 足够）
    q = np.clip(np.round(rel * 100), -32768, 32767).astype('<i2')
    b64 = base64.b64encode(q.tobytes()).decode('ascii')
    js.write_text(
        '(function(){var w=window;w.PF_TERRAIN=w.PF_TERRAIN||{};'
        'w.PF_TERRAIN["%s"]={size:%d,span:%d,origin:%s,h:"%s"};})();\n'
        % (sid, GRID, SPAN_M, ('%.3f' % center), b64),
        encoding='ascii')

    rgb = crop_resize(img, TEX, 3)
    Image.fromarray(rgb).save(tex, 'JPEG', quality=86, optimize=True)
    print('  %s: 起伏 %.1f~%.1f m (中心 %.1f), js %d KB, tex %d KB'
          % (sid, rel.min(), rel.max(), center, js.stat().st_size // 1024, tex.stat().st_size // 1024))
    return js.read_text(encoding='ascii')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    print('生成站场三维地形：')
    blocks = []
    for sid, lon, lat in STATIONS:
        r = build(sid, lon, lat, a.force)
        f = OUT / (sid + '.js')
        if r is None:
            r = f.read_text(encoding='ascii')
        blocks.append(r.replace('(function(){var w=window;w.PF_TERRAIN=w.PF_TERRAIN||{};', '', 1).rsplit('})();', 1)[0])
    all_js = '(function(){var w=window;w.PF_TERRAIN=w.PF_TERRAIN||{};\n' + '\n'.join(blocks) + '\n})();\n'
    (OUT / 'all.js').write_text(all_js, encoding='ascii')
    print('  合并 all.js: %d KB' % (len(all_js) // 1024))


if __name__ == '__main__':
    main()
