# -*- coding: utf-8 -*-
"""端盖比例校验：把渲染图的边缘按量测出的槽圆对齐到参考图上，红色=模型轮廓。

参考图与渲染图必须用同一个圆做基准：
  参考图: 盖面暗槽圆心 (rcx,rcy) 半径 rr
  渲染图: 盖面暗槽圆心 (ncx,ncy) 半径 nr  (由 tools/shot 的投影给出 pr，nr = 0.948*pr)

用法:
  python tools/cap_overlay.py <ref.png> <render.png> \
      --rcx 170.68 --rcy 217.19 --rr 77.2 \
      --ncx 254 --ncy 700.9 --npr 122.6 --out overlay.png [--crop 2.3,1.5]
"""
import sys, math
import numpy as np
from PIL import Image


def args_kv(argv):
    kv, pos = {}, []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a.startswith('--'):
            kv[a[2:]] = argv[i + 1]; i += 2
        else:
            pos.append(a); i += 1
    return pos, kv


def edges(rgb):
    g = np.asarray(rgb.convert('L'), dtype=np.float32)
    gy, gx = np.gradient(g)
    return np.hypot(gx, gy)


def main():
    pos, kv = args_kv(sys.argv[1:])
    ref = Image.open(pos[0]).convert('RGB')
    ren = Image.open(pos[1]).convert('RGB')
    rcx, rcy, rr = float(kv['rcx']), float(kv['rcy']), float(kv['rr'])
    ncx, ncy = float(kv['ncx']), float(kv['ncy'])
    nprx = float(kv.get('nprx', kv.get('npr')))
    npry = float(kv.get('npry', kv.get('npr')))
    ref_px_per_r = rr / 0.948            # 参考图 1r 的像素数
    eg = edges(ren)
    H, W = eg.shape
    # 输出画布：参考图裁切
    cl = float(kv.get('cropL', 2.2)); cr = float(kv.get('cropR', 2.1))
    ct = float(kv.get('cropT', 2.45)); cb = float(kv.get('cropB', 1.55))
    x0, x1 = int(rcx - cl * rr), int(rcx + cr * rr)
    y0, y1 = int(rcy - ct * rr), int(rcy + cb * rr)
    base = np.asarray(ref.crop((x0, y0, x1, y1)), dtype=np.float32).copy()
    out = base * 0.55 + 255 * 0.45         # 淡化的参考图
    ys, xs = np.mgrid[y0:y1, x0:x1]
    # 参考像素 → 渲染像素（x / y 允许各自的比例：截图在 headless 下实测有 ~9% 的纵向拉伸）
    mx = np.round(ncx + (xs - rcx) / ref_px_per_r * nprx).astype(int)
    my = np.round(ncy + (ys - rcy) / ref_px_per_r * npry).astype(int)
    valid = (mx >= 0) & (mx < W) & (my >= 0) & (my < H)
    e = np.zeros(xs.shape, dtype=np.float32)
    e[valid] = eg[my[valid], mx[valid]]
    # 取局部极大做细线
    thr = float(kv.get('thr', 26))
    mask = (e > thr) & valid
    out[mask] = (255, 40, 40)
    Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).resize(
        ((x1 - x0) * 3, (y1 - y0) * 3), Image.LANCZOS).save(kv['out'])
    print('saved', kv['out'], 'nprx', nprx, 'npry', npry)


if __name__ == '__main__':
    main()
