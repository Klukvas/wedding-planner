# Palette-quantises the rendered PNGs in place to keep the folder small. Usage: python3 optimise.py
from pathlib import Path
from PIL import Image

for png in sorted(Path(__file__).resolve().parent.parent.glob('direction-*/*.png')):
    before = png.stat().st_size
    image = Image.open(png)
    if image.mode == 'P':
        continue
    image.convert('RGB').quantize(colors=192, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(png, optimize=True)
    print(f'{png.parent.name}/{png.name}: {before // 1024} -> {png.stat().st_size // 1024} KB')
