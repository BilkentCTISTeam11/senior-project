"""Isolated product per frame; stretches split against a FIXED stretch reference; fuse + measure each stretch."""
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from isolate import *
import cv2, pickle
OUT = os.path.expanduser('~/work/oc-spike/out')
items = []
for n, stem, j in fs:
    P = product_points(stem, j)
    if P is not None and len(P) > 300: items.append((n, j['t'], P))
print('frames with product', len(items))
def pcd(P): return o3d.geometry.PointCloud(o3d.utility.Vector3dVector(P))
stretches, cur, ref, low = [], [], None, 0
for n, t, P in items:
    if ref is None: cur, ref = [(n, t, P)], pcd(P); continue
    d = np.asarray(pcd(P).compute_point_cloud_distance(ref)); f = float((d < 0.025).mean())
    if f < 0.55:
        low += 1
        if low >= 3:
            stretches.append(cur[:-2]); cur = cur[-2:] + [(n, t, P)]; ref = pcd(np.vstack([c[2] for c in cur])); low = 0; continue
    else: low = 0
    cur.append((n, t, P))
    if len(cur) <= 8: ref = pcd(np.vstack([c[2] for c in cur])).voxel_down_sample(0.008)
stretches.append(cur)
def measure(P):
    pc = pcd(P).voxel_down_sample(0.006); pc, _ = pc.remove_statistical_outlier(20, 2.0); Q = np.asarray(pc.points)
    (_, _), (a, b), ang = cv2.minAreaRect(Q[:, [0, 2]].astype(np.float32))
    return Q, min(a, b), max(a, b), np.percentile(Q[:, 1], 99.5) - FLOOR, ang
t0 = items[0][1]; keep = []
for k, s in enumerate(stretches):
    if len(s) < 6: print(f'S{k}: frames {s[0][0]}-{s[-1][0]} ({len(s)}) short'); continue
    Q, a, b, h, ang = measure(np.vstack([x[2] for x in s]))
    o3d.io.write_point_cloud(f'{OUT}/S{k}.ply', pcd(Q)); keep.append((k, [x[0] for x in s], Q))
    print(f'S{k}: frames {s[0][0]}-{s[-1][0]} ({len(s)} fr, {s[0][1]-t0:5.1f}-{s[-1][1]-t0:5.1f}s) pts={len(Q)} footprint {a*100:5.1f} x {b*100:5.1f} cm height {h*100:5.1f} rect angle {ang:6.1f}')
pickle.dump({'floor': FLOOR, 'stretches': keep}, open(f'{OUT}/stretches.pkl', 'wb'))
