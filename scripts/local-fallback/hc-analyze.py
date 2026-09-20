#!/usr/bin/env python3
# hCaptcha canvas 分析：检测圆切片或网格 → 输出点击目标 + 编号标注图
# 用法: python3 hc-analyze.py <canvas.png> <out_annotated.png>
# 输出 JSON: {mode, targets: [{id, x, y}], grid: {x,y,w,h}}
import sys, json
from PIL import Image, ImageDraw, ImageFont

src, dst = sys.argv[1], sys.argv[2]
img = Image.open(src).convert('RGB')
W, H = img.size
px = img.load()

# 非白色掩码（排除顶部文字区 y<40）
nonwhite = [[False]*W for _ in range(H)]
for y in range(H):
    for x in range(W):
        r, g, b = px[x, y]
        if not (r > 225 and g > 225 and b > 225):
            nonwhite[y][x] = True

# 连通域（8邻域，迭代栈）
seen = [[False]*W for _ in range(H)]
comps = []
for y0 in range(H):
    for x0 in range(W):
        if nonwhite[y0][x0] and not seen[y0][x0]:
            stack = [(x0, y0)]
            seen[y0][x0] = True
            minx = maxx = x0; miny = maxy = y0; n = 0
            while stack:
                x, y = stack.pop()
                n += 1
                if x < minx: minx = x
                if x > maxx: maxx = x
                if y < miny: miny = y
                if y > maxy: maxy = y
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        if dx == 0 and dy == 0: continue
                        nx, ny = x+dx, y+dy
                        if 0 <= nx < W and 0 <= ny < H and nonwhite[ny][nx] and not seen[ny][nx]:
                            seen[ny][nx] = True
                            stack.append((nx, ny))
            if n > 500:
                comps.append({'n': n, 'x1': minx, 'y1': miny, 'x2': maxx, 'y2': maxy})

# 尝试1：独立圆切片（60-190px，近正方形，面积>2500）
circles = []
for c in comps:
    bw = c['x2']-c['x1']+1; bh = c['y2']-c['y1']+1
    if 60 <= bw <= 190 and 60 <= bh <= 190 and abs(bw-bh) < 0.35*max(bw, bh) and c['n'] > 2500:
        circles.append({'cx': (c['x1']+c['x2'])//2, 'cy': (c['y1']+c['y2'])//2, 'r': (bw+bh)//4})

targets = []
mode = None
grid = None
if len(circles) >= 6:
    mode = 'circles'
    circles.sort(key=lambda c: (round(c['cy']/90), c['cx']))
    for i, c in enumerate(circles):
        targets.append({'id': i+1, 'x': c['cx'], 'y': c['cy']})
else:
    # 尝试2：最大连通域 bbox = 网格区（排除顶部文字：y1 > 60）
    big = [c for c in comps if c['n'] > 30000 and c['y1'] > 60]
    if big:
        b = max(big, key=lambda c: c['n'])
        grid = {'x': b['x1'], 'y': b['y1'], 'w': b['x2']-b['x1']+1, 'h': b['y2']-b['y1']+1}
    else:
        grid = {'x': 0, 'y': 0, 'w': W, 'h': H}
    mode = 'grid3x3'
    cw, ch = grid['w']/3, grid['h']/3
    for row in range(3):
        for col in range(3):
            targets.append({'id': row*3+col+1, 'x': int(grid['x'] + cw*(col+0.5)), 'y': int(grid['y'] + ch*(row+0.5))})

# 画标注图
d = ImageDraw.Draw(img)
if mode == 'grid3x3' and grid:
    for i in range(1, 3):
        d.line([(grid['x'] + grid['w']*i/3, grid['y']), (grid['x'] + grid['w']*i/3, grid['y']+grid['h'])], fill='red', width=2)
        d.line([(grid['x'], grid['y'] + grid['h']*i/3), (grid['x']+grid['w'], grid['y'] + grid['h']*i/3)], fill='red', width=2)
try:
    font = ImageFont.truetype('/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', 30)
except Exception:
    font = ImageFont.load_default()
for t in targets:
    x, y = t['x'], t['y']
    d.ellipse([x-16, y-16, x+16, y+16], fill='red')
    d.text((x-9, y-16), str(t['id']), fill='white', font=font)
img.save(dst)
print(json.dumps({'mode': mode, 'grid': grid, 'targets': targets, 'canvas': {'w': W, 'h': H}}))
