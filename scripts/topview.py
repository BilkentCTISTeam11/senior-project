import os, sys, pickle, cv2, numpy as np
OUT = os.path.expanduser('~/work/oc-spike/out'); d = pickle.load(open(f'{OUT}/stretches.pkl', 'rb'))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from isolate import C, FLOOR
for k, frames_, Q in d['stretches'][:2]:
    S = 400; img = np.full((S, 2 * S, 3), 255, np.uint8)
    for col, (a, b) in enumerate([(0, 2), (0, 1)]):
        x = ((Q[:, a] - C[a]) / 1.4 + 0.5) * S; y = ((Q[:, b] - (C[b] if b != 1 else FLOOR + 0.6)) / 1.4 + 0.5) * S
        if b == 1: y = S - y
        hue = (np.linspace(0, 150, len(Q))).astype(np.uint8)
        for xi, yi in zip(x.astype(int), y.astype(int)):
            if 0 <= xi < S and 0 <= yi < S: img[yi, xi + col * S] = (0, 0, 0)
    cv2.line(img, (S, 0), (S, S), (0, 0, 255), 1)
    cv2.putText(img, f'S{k} top (x,z) | side (x,y)  grid 1.4 m', (5, 15), 0, 0.45, (255, 0, 0), 1)
    cv2.imwrite(f'{OUT}/S{k}_views.png', img)
