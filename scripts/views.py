import os, sys, cv2, numpy as np, open3d as o3d
OUT = os.path.expanduser('~/work/oc-spike/out'); name = sys.argv[1]
Q = np.asarray(o3d.io.read_point_cloud(f'{OUT}/{name}.ply').points); c = np.median(Q, 0); fl = Q[:, 1].min()
S = 360; img = np.full((S, 3 * S, 3), 255, np.uint8)
for col, (a, b) in enumerate([(0, 2), (0, 1), (2, 1)]):
    x = ((Q[:, a] - c[a]) / 1.3 + 0.5) * S
    y = ((Q[:, b] - (fl + 0.6 if b == 1 else c[b])) / 1.3 + 0.5) * S
    if b == 1: y = S - y
    m = (x >= 0) & (x < S) & (y >= 0) & (y < S); img[y[m].astype(int), x[m].astype(int) + col * S] = 0
    cv2.line(img, (col * S, 0), (col * S, S), (0, 0, 255), 1)
    for k in range(-6, 7):  # 10 cm grid ticks
        p = int((k * 0.1 / 1.3 + 0.5) * S); cv2.line(img, (col * S + p, S - 4), (col * S + p, S), (0, 0, 255), 1)
cv2.putText(img, f'{name}: top | front(x,y) | side(z,y)  ticks 10 cm', (5, 15), 0, 0.45, (255, 0, 0), 1)
cv2.imwrite(f'{OUT}/{name}_views.png', img)
