"""Object-centric tracking: every frame's isolated product registered to a growing model with a yaw + floor-shift pose.
The phone's turn tracker is NOT used. Output: canonical cloud, per-frame yaw, measurements."""
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from isolate import *
import cv2, pickle, json
OUT = os.path.expanduser('~/work/oc-spike/out')
def pcd(P): return o3d.geometry.PointCloud(o3d.utility.Vector3dVector(P))
def pose(yaw, tx, tz, piv):
    """World->canonical: rotate by -yaw about the vertical through piv, then shift."""
    c, s = np.cos(yaw), np.sin(yaw); M = np.eye(4)
    M[0, 0], M[0, 2], M[2, 0], M[2, 2] = c, s, -s, c
    T1 = np.eye(4); T1[[0, 2], 3] = -piv[[0, 2]]
    T2 = np.eye(4); T2[[0, 2], 3] = piv[[0, 2]] + [tx, tz]
    return T2 @ M @ T1
def apply(M, P): return P @ M[:3, :3].T + M[:3, 3]
def yaw_of(M): return np.arctan2(M[0, 2], M[0, 0])
items = []
for n, stem, j in fs:
    P = product_points(stem, j)
    if P is not None and len(P) > 300: items.append((n, j['t'], P))
piv = np.median(np.vstack([it[2] for it in items[:6]]), 0)
model = pcd(np.vstack([it[2] for it in items[:6]])).voxel_down_sample(0.006); model.estimate_normals()
state = np.array([0.0, 0.0, 0.0]); log = []; used = []
crit = o3d.pipelines.registration.ICPConvergenceCriteria(max_iteration=60)
for n, t, P in items:
    src = pcd(P).voxel_down_sample(0.008)
    best = None
    cands = [state[0] + np.radians(d) for d in (0, -8, 8, -16, 16, -30, 30, -45, 45, -90, 90, 180)]
    for yaw0 in cands:
        M0 = pose(yaw0, state[1], state[2], piv)
        r = o3d.pipelines.registration.registration_icp(src, model, 0.03, M0, o3d.pipelines.registration.TransformationEstimationPointToPlane(), crit)
        M = r.transformation; y = yaw_of(M)
        # project to yaw + floor shift
        Mp = pose(y, 0, 0, piv); shift = apply(M, piv[None])[0] - apply(Mp, piv[None])[0]
        Mp = pose(y, shift[0], shift[2], piv)
        d = np.asarray(pcd(apply(Mp, np.asarray(src.points))).compute_point_cloud_distance(model))
        fit = float((d < 0.015).mean())
        if best is None or fit > best[0]: best = (fit, y, shift[0], shift[2], Mp)
        if fit > 0.8 and yaw0 == cands[0]: break
    fit, y, tx, tz, Mp = best
    ok = fit > 0.6
    log.append({'frame': n, 't': t, 'yawDeg': float(np.degrees(y)), 'fit': round(fit, 3), 'used': ok})
    if ok:
        state = np.array([y, tx, tz]); used.append(apply(Mp, P))
        if len(used) % 3 == 0:
            model = pcd(np.vstack([np.asarray(model.points), *used[-3:]])).voxel_down_sample(0.006); model.estimate_normals()
json.dump(log, open(f'{OUT}/track_log.json', 'w'))
Q = pcd(np.vstack(used)).voxel_down_sample(0.005); Q, _ = Q.remove_statistical_outlier(20, 2.0)
o3d.io.write_point_cloud(f'{OUT}/canonical.ply', Q); Q = np.asarray(Q.points)
(_, _), (a, b), ang = cv2.minAreaRect(Q[:, [0, 2]].astype(np.float32))
print('frames used', len(used), 'of', len(items))
print(f'canonical footprint {min(a,b)*100:.1f} x {max(a,b)*100:.1f} cm, height {(np.percentile(Q[:,1],99.5)-FLOOR)*100:.1f} cm (tape 50 x 60 x 101)')
ys = [l['yawDeg'] for l in log if l['used']]
print('yaw range used: %.0f .. %.0f deg' % (min(ys), max(ys)))
for l in log[::12]: print(l['frame'], round(l['t'] - log[0]['t'], 1), round(l['yawDeg'], 1), l['fit'], l['used'])

# ---- pass 2: keep voxels supported by many frames, re-register every frame to that clean model, vote again ----
def support_filter(clouds, vox=0.01, min_frames=8):
    keys = {}
    for i, P in enumerate(clouds):
        for k in set(map(tuple, np.floor(P / vox).astype(np.int64))): keys[k] = keys.get(k, 0) + 1
    good = {k for k, c in keys.items() if c >= min_frames}
    allP = np.vstack(clouds); kk = np.floor(allP / vox).astype(np.int64)
    m = np.fromiter((tuple(k) in good for k in kk), bool, len(kk))
    return allP[m]
clean = pcd(support_filter(used)).voxel_down_sample(0.005); clean.estimate_normals()
used2, log2 = [], []
for (n, t, P), l in zip([it for it in items], log):
    src = pcd(P).voxel_down_sample(0.008)
    y0 = np.radians(l['yawDeg']); best = None
    for dy in (0, -10, 10, -20, 20):
        M0 = pose(y0 + np.radians(dy), 0, 0, piv)
        r = o3d.pipelines.registration.registration_icp(src, clean, 0.03, M0, o3d.pipelines.registration.TransformationEstimationPointToPlane(), crit)
        y = yaw_of(r.transformation); Mp = pose(y, 0, 0, piv); sh = apply(r.transformation, piv[None])[0] - apply(Mp, piv[None])[0]
        Mp = pose(y, sh[0], sh[2], piv)
        d = np.asarray(pcd(apply(Mp, np.asarray(src.points))).compute_point_cloud_distance(clean))
        fit = float((d < 0.01).mean())
        if best is None or fit > best[0]: best = (fit, Mp, y)
    fit, Mp, y = best
    log2.append({'frame': n, 'yawDeg': float(np.degrees(y)), 'fit10mm': round(fit, 3)})
    if fit > 0.7: used2.append(apply(Mp, P))
final = support_filter(used2, min_frames=6)
F = pcd(final).voxel_down_sample(0.004); F, _ = F.remove_statistical_outlier(20, 2.0)
o3d.io.write_point_cloud(f'{OUT}/canonical2.ply', F); Q = np.asarray(F.points)
json.dump(log2, open(f'{OUT}/track_log2.json', 'w'))
(_, _), (a, b), ang = cv2.minAreaRect(Q[:, [0, 2]].astype(np.float32))
print('pass 2 frames used', len(used2), 'of', len(items), '| fit10mm median', np.median([l['fit10mm'] for l in log2]))
print(f'PASS2 footprint {min(a,b)*100:.1f} x {max(a,b)*100:.1f} cm, height {(np.percentile(Q[:,1],99.8)-FLOOR)*100:.1f} cm (tape 50 x 60 x 101)')
pickle.dump({'piv': piv, 'floor': FLOOR, 'used2': [(l['frame'], l['yawDeg']) for l in log2 if l['fit10mm'] > 0.7],
             'clouds2': used2}, open(f'{OUT}/track2.pkl', 'wb'))
