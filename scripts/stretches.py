"""Per-frame product points (ROI around the phone's box, above its floor) and the moments the product moved."""
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from common import *
import open3d as o3d
fs = frames()
boxes = [j['box'] for _, _, j in fs if j.get('box')]
c = np.median([b['centre'] for b in boxes], 0); floor = float(np.median([b['floorY'] for b in boxes]))
print('box centre', c.round(3), 'floorY', round(floor, 3), 'n boxes', len(boxes), 'median size', {k: round(float(np.median([b['size'][k] for b in boxes])), 3) for k in ('width','depth','height')})
R = 0.55
def roi(P):
    d = np.hypot(P[:, 0] - c[0], P[:, 2] - c[2])
    return P[(d < R) & (P[:, 1] > floor + 0.015) & (P[:, 1] < floor + 1.25)]
clouds = []
for n, stem, j in fs:
    depth, conf, mask, T = load(stem, j)
    P = roi(backproject(depth, conf, T, j, min_conf=1))
    pc = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(P)).voxel_down_sample(0.01)
    clouds.append((n, j['t'], pc, T))
# overlap of each frame with the previous 3 frames (fraction of points within 2 cm)
rows = []
for i, (n, t, pc, T) in enumerate(clouds):
    if i == 0 or len(pc.points) < 200: rows.append((n, t, len(pc.points), None)); continue
    ref = o3d.geometry.PointCloud()
    for k in range(max(0, i - 3), i): ref += clouds[k][2]
    d = np.asarray(pc.compute_point_cloud_distance(ref))
    rows.append((n, t, len(pc.points), float((d < 0.02).mean()) if len(ref.points) else None))
np.save(os.path.expanduser('~/work/oc-spike/out/overlap.npy'), np.array([(r[0], r[1], r[2], -1 if r[3] is None else r[3]) for r in rows]))
t0 = rows[0][1]
for n, t, k, f in rows:
    flag = '  <-- low' if f is not None and f < 0.6 else ''
    if flag or n % 10 == 0: print(f'{n:5d} t={t - t0:6.1f}s pts={k:5d} overlap={"-" if f is None else round(f, 2)}{flag}')
