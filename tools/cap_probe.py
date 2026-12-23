# -*- coding: utf-8 -*-
"""快开盲板参考图/渲染图量测：给定盖圆的圆心与半径，沿指定方位角做亮度扫描，
输出"半径比 → 亮度"的跳变表，用来精确读出各构件的比例（不必再靠肉眼估百分比）。

用法:
  python tools/cap_probe.py <图片> --cx 134 --cy 168 --r 76 [--deg 150,200,90] [--out out.csv]
  python tools/cap_probe.py <图片> --auto            # 自动估计盖圆（灰度阈值 + 最大连通域拟合）

输出:
  - 每条射线上的亮度跳变点（半径比 r/R、灰度前值→后值）
  - 极坐标展开图 <图片名>_polar.png（角度→行，半径比→列），便于核对分缝、构件方位
"""
import sys, os, json, math
from PIL import Image
import numpy as np


def load_gray(path):
    im = Image.open(path).convert('L')
    return np.asarray(im, dtype=np.float32), im.size


def auto_circle(g, size):
    """粗略自动找盖圆：取中灰区域的最大连通域，用其外接圆估计圆心与半径。"""
    h, w = g.shape
    # 去掉纯背景：背景多为 >235 或 <40
    m = (g < 232) & (g > 12)
    # 只看画面中部 80% 区域，避开底座/背景
    m[: int(h * 0.04), :] = False
    m[int(h * 0.97):, :] = False
    m[:, : int(w * 0.02)] = False
    m[:, int(w * 0.98):] = False
    ys, xs = np.where(m)
    if len(xs) < 100:
        return None
    cx = float(xs.mean()); cy = float(ys.mean())
    d = np.hypot(xs - cx, ys - cy)
    r = float(np.percentile(d, 82))
    return cx, cy, r


def scan(g, cx, cy, r, deg, rmax=1.35, step=0.5):
    """沿方位角 deg 扫描，返回亮度跳变列表 [(半径比, 前值, 后值)]。"""
    h, w = g.shape
    a = math.radians(deg)
    dx, dy = math.cos(a), -math.sin(a)
    out = []
    prev = None
    n = int(rmax * r / step)
    for i in range(n):
        t = i * step
        x = int(round(cx + dx * t)); y = int(round(cy + dy * t))
        if not (0 <= x < w and 0 <= y < h):
            break
        v = float(g[y, x])
        if prev is not None and abs(v - prev) >= 6.0:
            out.append((round(t / r, 4), round(prev, 1), round(v, 1)))
        prev = v
    return out


def polar(g, cx, cy, r, out, nr=260, na=360, rmax=1.30):
    """极坐标展开：行=角度 0..360（0=右，逆时针），列=半径比 0..rmax。"""
    h, w = g.shape
    canvas = np.zeros((na, nr), dtype=np.uint8)
    for j in range(na):
        a = math.radians(j)
        dx, dy = math.cos(a), -math.sin(a)
        for i in range(nr):
            t = rmax * r * i / nr
            x = int(round(cx + dx * t)); y = int(round(cy + dy * t))
            if 0 <= x < w and 0 <= y < h:
                canvas[j, i] = int(max(0, min(255, g[y, x])))
    Image.fromarray(canvas).resize((nr * 3, na * 2), Image.LANCZOS).save(out)
    return out


def main():
    args = sys.argv[1:]
    if not args:
        print(__doc__); return
    path = args[0]
    kv = {}
    for i in range(1, len(args) - 1, 2):
        kv[args[i].lstrip('-')] = args[i + 1]
    g, size = load_gray(path)
    if 'auto' in kv or 'cx' not in kv:
        c = auto_circle(g, size)
        if not c:
            print('自动估计失败，请手动给 --cx --cy --r'); return
        cx, cy, r = c
        print(f'# 自动估计: cx={cx:.1f} cy={cy:.1f} r={r:.1f}')
    else:
        cx, cy, r = float(kv['cx']), float(kv['cy']), float(kv['r'])
    degs = [float(x) for x in kv.get('deg', '150,190,230,270,310,350,90').split(',')]
    print(f'# {os.path.basename(path)}  cx={cx:.1f} cy={cy:.1f} R={r:.1f}')
    for d in degs:
        print(f'-- deg {d:g} --')
        for t, a, b in scan(g, cx, cy, r, d):
            print(f'   r/R={t:6.3f}   {a:5.1f} -> {b:5.1f}')
    base = os.path.splitext(path)[0]
    out = kv.get('out') or (base + '_polar.png')
    polar(g, cx, cy, r, out)
    print('polar:', out)


if __name__ == '__main__':
    main()
