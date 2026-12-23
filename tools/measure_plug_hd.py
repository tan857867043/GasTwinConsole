# -*- coding: utf-8 -*-
"""按现场高清图量蜗轮球阀：沿管轴做垂直剖面，读出法兰/颈部/鼓包各级直径。
黄色掩膜 = 管道 + 阀体 + 法兰（整体喷漆）；蓝色掩膜 = 蜗轮箱 + 手轮。"""
import numpy as np
from PIL import Image

SRC = r'C:\Users\Administrator\.workbuddy\clipboard-images\clipboard-2026-12-11T10-53-15-952Z-e95b61c0.jpg'
a = np.asarray(Image.open(SRC).convert('RGB')).astype(np.int16)
r, g, b = a[..., 0], a[..., 1], a[..., 2]
H, W = r.shape

yel = (r > 120) & (g > 80) & (b < 110) & (r - b > 60)
blu = (b > 110) & (b - r > 40) & (b - g > 20)

# 去掉透明棋盘（白/灰小格）：整图铺的是浅灰白格，不会进黄色掩膜
def bbox(m):
    ys, xs = np.nonzero(m)
    return xs.min(), xs.max(), ys.min(), ys.max()

print('img', W, H, 'yellow px', yel.sum(), 'blue px', blu.sum())
print('yellow bbox', bbox(yel))
print('blue   bbox', bbox(blu))

# 管轴：取左右两端（最外侧 120px 内）黄色带的中心，连成轴线
def band_center(x0, x1):
    m = yel[:, x0:x1]
    ys, xs = np.nonzero(m)
    return (x0 + x1) / 2, (ys.min() + ys.max()) / 2 if len(ys) else None

cL = band_center(0, 90)
cR = band_center(W - 90, W)
print('center L/R', cL, cR)
P0 = np.array([cL[0], cL[1]], float)
P1 = np.array([cR[0], cR[1]], float)
d = P1 - P0
L = np.hypot(*d)
d = d / L
n = np.array([-d[1], d[0]])
ang = np.degrees(np.arctan2(-d[1], d[0]))
print('axis len %.1f px  angle %.2f deg' % (L, ang))

# 垂直剖面：沿轴线逐点看法向跨度（黄色），得到阀门外轮廓
print('\n u      ySpan   D(perp)   note')
prof = []
for u in range(0, int(L) + 1, 6):
    p = P0 + d * u
    ts = np.arange(-460, 461, 1.0)
    pts = p[None, :] + ts[:, None] * n[None, :]
    xi = np.clip(pts[:, 0].round().astype(int), 0, W - 1)
    yi = np.clip(pts[:, 1].round().astype(int), 0, H - 1)
    Y = yel[yi, xi]
    tv = ts[Y]
    if len(tv) < 3:
        prof.append((u, 0.0, 0.0))
        continue
    span = tv.max() - tv.min()
    prof.append((u, span, span))
    if u % 60 == 0:
        print('%5d  %6.1f  %6.1f' % (u, span, span))

prof = np.array(prof)
# 找局部极大（法兰盘、鼓包）
print('\n--- profile peaks ---')
for i in range(2, len(prof) - 2):
    if prof[i, 1] > prof[i - 2, 1] and prof[i, 1] > prof[i + 2, 1] and prof[i, 1] > 300:
        print('u=%4d  span=%6.1f' % (prof[i, 0], prof[i, 1]))

np.save('tools/_plug_profile.npy', prof)

# 手轮：蓝色在左半部分
mx = W // 2
m = np.zeros_like(blu); m[:, :mx] = blu[:, :mx]
x0, x1, y0, y1 = bbox(m)
print('\nwheel bbox x %d-%d y %d-%d  ->  %.1f x %.1f' % (x0, x1, y0, y1, x1 - x0, y1 - y0))
# 箱体：蓝色在右半部分
m2 = np.zeros_like(blu); m2[:, mx:] = blu[:, mx:]
x2, x3, y2, y3 = bbox(m2)
print('gear  bbox x %d-%d y %d-%d  ->  %.1f x %.1f' % (x2, x3, y2, y3, x3 - x2, y3 - y2))
