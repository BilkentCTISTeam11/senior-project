"""One rule for all axes (rect axes of the floor footprint; 0.5-99.5 % of points per axis; height from the floor),
on all pass-2 frames and leaving out one yaw group at a time."""
import os, pickle, numpy as np, cv2
OUT = os.path.expanduser('~/work/oc-spike/out'); d = pickle.load(open(f'{OUT}/track2.pkl', 'rb')); fl = d['floor']
ids = d['used2']; C = d['clouds2']
def group(y):
    y = (y + 180) % 360 - 180
    return '0' if abs(y) < 30 else '-90' if -130 < y < -30 else '+180' if abs(y) > 110 else 'other'
G = np.array([group(y) for _, y in ids])
def vox_support(clouds, vox=0.01, k=6):
    from collections import Counter
    cnt = Counter()
    keys = [set(map(tuple, np.floor(P / vox).astype(np.int64))) for P in clouds]
    for s in keys: cnt.update(s)
    P = np.vstack(clouds); kk = map(tuple, np.floor(P / vox).astype(np.int64))
    return P[np.fromiter((cnt[k_] >= k for k_ in kk), bool, len(P))]
def measure(P, lo=0.5, hi=99.5):
    (_, _), (a, b), ang = cv2.minAreaRect(P[:, [0, 2]].astype(np.float32)); t = np.radians(ang)
    U = P[:, [0, 2]] @ np.array([[np.cos(t), np.sin(t)], [-np.sin(t), np.cos(t)]]).T
    e = sorted(np.percentile(U[:, k], hi) - np.percentile(U[:, k], lo) for k in (0, 1))
    return e[0] * 100, e[1] * 100, (np.percentile(P[:, 1], hi) - fl) * 100
print('groups:', {g: int((G == g).sum()) for g in sorted(set(G))})
for name, keep in [('all', np.ones(len(G), bool))] + [(f'without {g}', G != g) for g in sorted(set(G))]:
    P = vox_support([c for c, k in zip(C, keep) if k])
    w, dd, h = measure(P); w0, d0, h0 = measure(P, 0, 100)
    print(f'{name:14s} n={keep.sum():3d}  trim0.5: {w:5.1f} x {dd:5.1f} x {h:5.1f}   untrimmed: {w0:5.1f} x {d0:5.1f} x {h0:5.1f}')
