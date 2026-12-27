# Карта нагрузки: PNG (исходники) -> WebP (то, что грузит приложение). Прозрачность без потерь: по ней определяется мышца под пальцем.
# запуск из корня репозитория: python3 tools/loadmap_webp.py   (нужен Pillow). После правки PNG запустить заново и поднять V в sw.js
import glob, io, os
from PIL import Image, ImageChops, ImageStat
bad = 0
for s in 'mf':
    a = b = 0; worst = 0
    for f in sorted(glob.glob(f'loadmap/{s}/*.png')):
        im = Image.open(f).convert('RGBA'); o = f[:-4] + '.webp'
        im.save(o, 'WEBP', quality=88, method=4, alpha_quality=100)
        w = Image.open(o).convert('RGBA')
        if w.size != im.size or ImageChops.difference(w.getchannel('A'), im.getchannel('A')).getbbox(): bad += 1; print('прозрачность отличается', o)
        on = lambda x: Image.alpha_composite(Image.new('RGBA', x.size, 'white'), x).convert('RGB')
        worst = max(worst, max(ImageStat.Stat(ImageChops.difference(on(im), on(w))).mean))
        a += os.path.getsize(f); b += os.path.getsize(o)
    print(s, f'{a/1e6:.2f} МБ -> {b/1e6:.2f} МБ, наибольшее среднее отличие цвета {worst:.2f} из 255')
raise SystemExit(bad)
