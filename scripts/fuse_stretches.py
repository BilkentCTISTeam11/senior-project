"""Split at product moves, fuse each static stretch in ARKit world, measure it (floor-aligned min-area rectangle)."""
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from common import *
import open3d as o3d, cv2
OUT = os.path.expanduser('~/work/oc-spike/out')
fs = frames()
boxes = [j['box'] for _, _, j in fs if j.get('box')]
c = np.median([b['centre'] for b in boxes], 0); floor = float(np.median([b['floorY'] for b in boxes]))
def roi(P, R=0.55):
    d = np.hypot(P[:, 0] - c[0], P[:, 2] - c[2])
    return P[(d < R) & (P[:, 1] > floor + 0.015) & (P[:, 1] < floor + 1.25)]
data = []
for n, stem, j in fs:
    depth, conf, mask, T = load(stem, j)
    P = roi(backproject(depth, conf, T, j, min_conf=1))
    data.append((n, j['t'], o3d.geometry.PointCloud(o3d.utility.Vector3dVector(P)).voxel_down_sample(0.01)))
# segmentation against a running stretch model
stretches, cur, model, low = [], [], o3d.geometry.PointCloud(), 0
for n, t, pc in data:
    if len(pc.points) < 800: continue
    if len(model.points) == 0:
        cur, model = [(n, t, pc)], o3d.geometry.PointCloud(pc); continue
    f = float((np.asarray(pc.compute_point_cloud_distance(model)) < 0.02).mean())
    if f < 0.5:
        low += 1
        if low >= 2:
            stretches.append(cur); cur = [(n, t, pc)]; model = o3d.geometry.PointCloud(pc); low = 0; continue
    else:
        low = 0
    cur.append((n, t, pc)); model += pc; model = model.voxel_down_sample(0.01)
stretches.append(cur)
def measure(pc):
    pc, _ = pc.remove_statistical_outlier(20, 2.0)
    labels = np.array(pc.cluster_dbscan(eps=0.03, min_points=10))
    if labels.max() >= 0:
        big = np.bincount(labels[labels >= 0]).argmax(); pc = pc.select_by_index(np.where(labels == big)[0])
    P = np.asarray(pc.points)
    xz = P[:, [0, 2]].astype(np.float32)
    (cx, cz), (a, b), ang = cv2.minAreaRect(xz)
    lo, hi = np.percentile(P[:, 1], [0, 100])
    return pc, sorted([a, b]), hi - floor, ang
t0 = data[0][1]
for k, s in enumerate(stretches):
    pc = o3d.geometry.PointCloud()
    for _, _, p in s: pc += p
    pc = pc.voxel_down_sample(0.008)
    if len(s) < 5: print(f'stretch {k}: frames {s[0][0]}-{s[-1][0]} ({len(s)}) too short'); continue
    pc2, (short, long), h, ang = measure(pc)
    o3d.io.write_point_cloud(f'{OUT}/stretch{k}.ply', pc2)
    print(f'stretch {k}: frames {s[0][0]}-{s[-1][0]} ({len(s)} fr, {s[0][1]-t0:5.1f}-{s[-1][1]-t0:5.1f}s) pts={len(pc2.points)}  footprint {short*100:5.1f} x {long*100:5.1f} cm  height {h*100:5.1f} cm  rect angle {ang:5.1f}')
