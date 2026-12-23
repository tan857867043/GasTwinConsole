from PIL import Image, ImageDraw, ImageFont
ref = Image.open(r'C:\Users\Administrator\.workbuddy\clipboard-images\clipboard-2026-12-10T07-24-42-622Z-18f75df5.webp').convert('RGB')
# 裁掉参考图下方长管，只留阀门主体+短管，便于与模型对照
ref = ref.crop((30, 20, 490, 365))
mod = Image.open(r'E:/PY/管道建模工具/.screenshots/slurry_after3.png').convert('RGB')
# 裁掉渲染图四周空白
bbox = mod.getbbox()
mod = mod.crop(bbox)
S = 560
def fit(im, size=S):
    im.thumbnail((size, size), Image.LANCZOS)
    out = Image.new('RGB', (size, size), 'white')
    out.paste(im, ((size-im.width)//2, (size-im.height)//2))
    return out
a, b = fit(ref), fit(mod)
canvas = Image.new('RGB', (S*2+30, S+56), 'white')
canvas.paste(a, (0, 46)); canvas.paste(b, (S+30, 46))
d = ImageDraw.Draw(canvas)
d.text((10, 14), 'Reference', fill=(20,20,20))
d.text((S+40, 14), 'Rebuilt in tool (slurry valve)', fill=(20,20,20))
d.line((S+15, 46, S+15, S+46), fill=(190,190,190), width=2)
canvas.save(r'E:/PY/管道建模工具/.screenshots/泥浆阀_参考与重建对比.png')
print(canvas.size)
