# -*- coding: utf-8 -*-
"""从已有的 z12 卫星影像瓦片离线降采样生成 z11 / z10 / z9。

目录约定与页面一致： tiles/<z>/<y>/<x>.jpg
生成规则：z+1 级瓦片 (x, y) 对应 z 级 (x//2, y//2) 的四个象限，
先拼成 512x512 再缩到 256x256。缺失象限留黑（离线包只覆盖管网走廊）。

用法： python tools/make_lowzoom_tiles.py [--src-level 12] [--min-level 9]
"""
import argparse
import shutil
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent   # 项目根目录（tools/assets/ → ../..）
TILE = 256


def level_dir(z):
    return ROOT / 'tiles' / str(z)


def collect(z, base=None, ext='.jpg'):
    """返回 {(x, y): path}"""
    d = (base / str(z)) if base else level_dir(z)
    out = {}
    if not d.exists():
        return out
    for f in d.glob('*/*' + ext):
        try:
            y = int(f.parent.name)
            x = int(f.stem)
        except ValueError:
            continue
        out[(x, y)] = f
    return out


def downsample(src_z):
    from PIL import Image   # 仅降采样路径需要 Pillow；--pad-only 纯复制无需依赖
    src = collect(src_z)
    if not src:
        print('  z%d 无瓦片，跳过' % src_z)
        return 0
    groups = defaultdict(dict)
    for (x, y), path in src.items():
        groups[(x // 2, y // 2)][(x % 2, y % 2)] = path

    dst = level_dir(src_z - 1)
    made = 0
    for (x, y), quads in groups.items():
        canvas = Image.new('RGB', (TILE * 2, TILE * 2), (3, 11, 20))
        for (qx, qy), path in quads.items():
            try:
                with Image.open(path) as im:
                    im = im.convert('RGB')
                    if im.size != (TILE, TILE):
                        im = im.resize((TILE, TILE), Image.LANCZOS)
                    canvas.paste(im, (qx * TILE, qy * TILE))
            except Exception as exc:
                print('  跳过损坏瓦片', path, exc)
        small = canvas.resize((TILE, TILE), Image.LANCZOS)
        out = dst / str(y) / (str(x) + '.jpg')
        out.parent.mkdir(parents=True, exist_ok=True)
        small.save(out, 'JPEG', quality=82, optimize=True)
        made += 1
    print('  z%d: %d 块 -> z%d: %d 块' % (src_z, len(src), src_z - 1, made))
    return made


def pad_edges(z, rings=2, base=None, ext='.jpg'):
    """在已生成层级外圈补复制边缘瓦片，避免视口外扩时出现暗边和 404。"""
    tiles = collect(z, base, ext)
    if not tiles:
        return 0
    xs = [x for x, _ in tiles]
    ys = [y for _, y in tiles]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    made = 0
    for y in range(y0 - rings, y1 + rings + 1):
        for x in range(x0 - rings, x1 + rings + 1):
            if (x, y) in tiles:
                continue
            # 层级覆盖可能是不连续的（例如高程阴影只在站点附近），
            # 直接夹到包围盒会取到不存在的瓦片，改为找最近的一块。
            src = min(tiles.items(), key=lambda kv: (kv[0][0] - x) ** 2 + (kv[0][1] - y) ** 2)[1]
            out = ((base / str(z)) if base else level_dir(z)) / str(y) / (str(x) + ext)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(src.read_bytes())
            made += 1
    print('  z%d 边缘补位 %d 块' % (z, made))
    return made


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--src-level', type=int, default=12)
    ap.add_argument('--min-level', type=int, default=9)
    ap.add_argument('--pad', type=int, default=2, help='边缘复制圈数')
    ap.add_argument('--pad-z9', type=int, default=5, help='z9 总览外圈补位（覆盖最大视口，默认 5）')
    ap.add_argument('--pad-only', action='store_true', help='只做外圈补位，不重新降采样已有瓦片')
    a = ap.parse_args()
    if a.pad_only:
        print('仅补位低层级外圈：')
        pad_edges(9, max(a.pad_z9, a.pad))
        hill = ROOT / 'tiles' / 'hill'
        if hill.exists():
            pad_edges(9, max(a.pad_z9, a.pad), hill, '.png')
        return
    print('生成低层级影像瓦片：')
    # 先清空产物目录，保证从 z12 源重新推导，重复运行不会层层放大
    for z in range(a.src_level - 1, a.min_level - 1, -1):
        d = level_dir(z)
        if d.exists():
            shutil.rmtree(d)
    for z in range(a.src_level, a.min_level, -1):
        downsample(z)
    if a.pad:
        for z in range(a.src_level - 1, a.min_level - 1, -1):
            pad_edges(z, max(a.pad_z9, a.pad) if z == 9 else a.pad)
        hill = ROOT / 'tiles' / 'hill'
        marker = hill / '.padded_v1'
        if marker.exists():
            print('  hill 边缘已补位，跳过')
        else:
            # z13 只在站点周边有数据，包围盒补位会凭空造出上千块假瓦片，
            # 只补总览/中景用到的 z9~z11。
            for z in (9, 10, 11):
                pad_edges(z, max(a.pad_z9, a.pad) if z == 9 else a.pad, hill, '.png')
            marker.touch()


if __name__ == '__main__':
    main()
