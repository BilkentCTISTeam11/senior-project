import os, sys, cv2, numpy as np, open3d as o3d
OUT = os.path.expanduser('~/work/oc-spike/out')
Q = np.asarray(o3d.io.read_point_cloud(f'{OUT}/{sys.argv[1]}.ply').points); fl = Q[:, 1].min()
(_, _), (a, b), ang = cv2.minAreaRect(Q[:, [0, 2]].astype(np.float32))
t = np.radians(ang); R = np.array([[np.cos(t), np.sin(t)], [-np.sin(t), np.cos(t)]])
U = Q[:, [0, 2]] @ R.T
for lo, hi in [(0, 100), (0.5, 99.5), (1, 99), (2, 98)]:
    e = [np.percentile(U[:, k], hi) - np.percentile(U[:, k], lo) for k in (0, 1)]
    h = np.percentile(Q[:, 1], hi) - fl
    print(f'trim {lo:>3}-{hi:<5}: {min(e)*100:5.1f} x {max(e)*100:5.1f} x {h*100:5.1f} cm')
# by height band: footprint of legs (0-40 cm), seat (40-50), back (60+)
for y0, y1 in [(0.02, 0.40), (0.40, 0.50), (0.60, 1.0)]:
    m = (Q[:, 1] - fl > y0) & (Q[:, 1] - fl < y1); V = U[m]
    e = [np.percentile(V[:, k], 99.5) - np.percentile(V[:, k], 0.5) for k in (0, 1)]
    print(f'band {y0*100:3.0f}-{y1*100:3.0f} cm: {e[0]*100:5.1f} x {e[1]*100:5.1f}  (rect axes)')
