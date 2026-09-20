#!/usr/bin/env python3
# 用法: hc-board.py <canvas.png> <out_board.png> <gx> <gy> <gw> <gh>
# 从挑战 canvas 裁出 9 个切片，组成带红色编号的 3x3 拼图（白底，独立切片）
import sys
from PIL import Image, ImageDraw, ImageFont

canvas_path, out_path = sys.argv[1], sys.argv[2]
gx, gy, gw, gh = int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6])
img = Image.open(canvas_path).convert('RGB')
tw, th = gw / 3.0, gh / 3.0
tiles = [img.crop((int(gx + tw * c), int(gy + th * r), int(gx + tw * c) + int(tw), int(gy + th * r) + int(th)))
         for r in range(3) for c in range(3)]
T = 150
board = Image.new('RGB', (T * 3 + 40, T * 3 + 40), 'white')
d = ImageDraw.Draw(board)
try:
    font = ImageFont.truetype('/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', 36)
except Exception:
    font = ImageFont.load_default()
for i, t in enumerate(tiles):
    r, c = divmod(i, 3)
    x, y = 10 + c * (T + 10), 10 + r * (T + 10)
    board.paste(t.resize((T, T)), (x, y))
    d.ellipse([x + 4, y + 4, x + T - 4, y + T - 4], outline='red', width=3)
    d.text((x + T - 46, y + 2), str(i + 1), fill='red', font=font)
board.save(out_path)
