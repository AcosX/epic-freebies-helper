#!/usr/bin/env python3
# 用法: hc-drag.py <canvas.png> <debug_out.png>
# 拖拽题分析：定位左侧可拖图形 + 右侧白色轮廓，按阅读顺序编号，画标注图给 GLM 选目标
import sys
import json
import cv2
import numpy as np

canvas_path = sys.argv[1]
debug_path = sys.argv[2] if len(sys.argv) > 2 else None
img = cv2.imread(canvas_path)
H, W = img.shape[:2]
hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)

# ---- 1. 可拖图形：左侧区域（x < W*0.34）内非灰色背景的亮色连通域 ----
left_w = int(W * 0.34)
left_hsv = hsv[:, :left_w]
sat = left_hsv[:, :, 1]
val = left_hsv[:, :, 2]
mask_piece = ((sat > 50) | (val > 235)).astype(np.uint8) * 255
mask_piece[:int(H * 0.28), :] = 0
mask_piece[:, :8] = 0
kernel = np.ones((5, 5), np.uint8)
mask_piece = cv2.morphologyEx(mask_piece, cv2.MORPH_CLOSE, kernel, iterations=2)
cnts, _ = cv2.findContours(mask_piece, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
piece = None
if cnts:
    cand = max(cnts, key=cv2.contourArea)
    if cv2.contourArea(cand) > 400:
        piece = cand
if piece is None:
    print(json.dumps({'error': 'piece not found'}))
    sys.exit(0)
px, py, pw, ph = cv2.boundingRect(piece)
pcx, pcy = int(px + pw / 2), int(py + ph / 2)

# ---- 2. 白色轮廓：右侧区域细白线 → 膨胀连通 → 过滤 ----
mask_white = cv2.inRange(hsv, (0, 0, 200), (179, 70, 255)).astype(np.uint8)
mask_white[:, :left_w] = 0
mask_white[:int(H * 0.28), :] = 0
# 排除左侧可拖块区域附近的白色（保险）
mask_white[:, :max(left_w, px + pw + 20)] = 0
dil = cv2.dilate(mask_white, np.ones((7, 7), np.uint8), iterations=2)
cnts2, _ = cv2.findContours(dil, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
raw_boxes = []
piece_area = pw * ph
for c in cnts2:
    a = cv2.contourArea(c)
    x, y, w, h = cv2.boundingRect(c)
    if a < 500 or w > W * 0.6 or h > H * 0.75:  # 过滤超大背景域
        continue
    raw_boxes.append({'cx': int(x + w / 2), 'cy': int(y + h / 2), 'w': int(w), 'h': int(h), 'x': int(x), 'y': int(y)})
boxes = [b for b in raw_boxes if 0.5 <= (b['w'] * b['h']) / piece_area <= 2.5]
if not boxes:
    boxes = raw_boxes  # 兑底：过滤后为空则放宽
# 阅读顺序编号：按行聚类（cy 相差 < 60 视为同行），行内按 cx
boxes.sort(key=lambda b: b['cy'])
rows = []
for b in boxes:
    placed = False
    for row in rows:
        if abs(row[0]['cy'] - b['cy']) < 60:
            row.append(b); placed = True; break
    if not placed:
        rows.append([b])
ordered = []
for row in rows:
    row.sort(key=lambda b: b['cx'])
    ordered.extend(row)
for i, b in enumerate(ordered):
    b['n'] = i + 1

# ---- 3. matchShapes 距离（作参考信息，不作决定）----
results = []
for b in ordered:
    sub = dil[b['y']:b['y'] + b['h'], b['x']:b['x'] + b['w']]
    fc, _ = cv2.findContours(sub, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if fc:
        d1 = cv2.matchShapes(piece, max(fc, key=cv2.contourArea), cv2.CONTOURS_MATCH_I1, 0)
        b['cvDist'] = round(float(d1), 3)

out = {
    'canvas': {'w': int(W), 'h': int(H)},
    'piece': {'cx': pcx, 'cy': pcy, 'x': int(px), 'y': int(py), 'w': int(pw), 'h': int(ph)},
    'outlines': [{k: b[k] for k in ('n', 'cx', 'cy', 'w', 'h') if k in b} for b in ordered],
}
print(json.dumps(out))

if debug_path:
    dbg = img.copy()
    cv2.rectangle(dbg, (px, py), (px + pw, py + ph), (0, 255, 0), 3)
    cv2.putText(dbg, 'PIECE', (px, py - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 255, 0), 2)
    for b in ordered:
        cv2.rectangle(dbg, (b['x'], b['y']), (b['x'] + b['w'], b['y'] + b['h']), (0, 0, 255), 3)
        cv2.putText(dbg, str(b['n']), (b['cx'] - 8, b['cy'] + 10), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (0, 0, 255), 3)
    cv2.imwrite(debug_path, dbg)
