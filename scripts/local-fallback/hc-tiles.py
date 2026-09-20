#!/usr/bin/env python3
# 用法: hc-tiles.py <canvas.png> <out_prefix> <gx> <gy> <gw> <gh>
# 从挑战 canvas 裁出 9 个切片，各自放大到 256px 单独保存（无标注，纯净图）
import sys
from PIL import Image

canvas_path, prefix = sys.argv[1], sys.argv[2]
gx, gy, gw, gh = int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6])
img = Image.open(canvas_path).convert('RGB')
tw, th = gw / 3.0, gh / 3.0
for i in range(9):
    r, c = divmod(i, 3)
    x1, y1 = int(gx + tw * c), int(gy + th * r)
    t = img.crop((x1, y1, x1 + int(tw), y1 + int(th)))
    t = t.resize((256, 256), Image.LANCZOS)
    t.save(f'{prefix}-{i + 1}.png')
print('ok')
