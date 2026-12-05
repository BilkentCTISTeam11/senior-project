"""OC-13 spike v2: deterministic object-centric tracking + 3-DoF pose graph (yaw + floor shift) + fusion + one frozen
measuring rule. Parameters are FROZEN here before any new capture is processed (no per-product tuning)."""
import os, sys, json, pickle, time
os.environ.setdefault('OMP_NUM_THREADS', '1')
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, open3d as o3d, cv2
from scipy.optimize import least_squares
from isolate import fs, product_points, FLOOR
PARAMS = dict(min_pts=300, vox_src=0.008, vox_model=0.006, icp_dist=0.03, fit_dist=0.015, accept_fit=0.6, fit_tie=0.05,
              yaw_cands=(0, -8, 8, -16, 16, -30, 30, -45, 45, -90, 90, 180), edge_dist=0.02, edge_fit=0.55,
              edge_fit_dist=0.01, loop_step=6, edge_max_dyaw_deg=15, edge_max_dshift=0.10, shift_bound=0.6, loop_min_gap=6, loop_overlap=0.35, support_vox=0.01, support_min=6,
              trim=(0.5, 99.5))
OUT = os.path.expanduser(sys.argv[1] if len(sys.argv) > 1 else '~/work/oc-spike/out/v2')
os.makedirs(OUT, exist_ok=True)
P_ = PARAMS
def pcd(P, normals=False):
    pc = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(P))
    if normals: pc.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=0.03, max_nn=30))
    return pc
def M_of(yaw, tx, tz, piv):
    c, s = np.cos(yaw), np.sin(yaw); M = np.eye(4); M[0, 0], M[0, 2], M[2, 0], M[2, 2] = c, s, -s, c
    T1 = np.eye(4); T1[[0, 2], 3] = -piv[[0, 2]]; T2 = np.eye(4); T2[[0, 2], 3] = piv[[0, 2]] + [tx, tz]
    return T2 @ M @ T1
def proj(M, piv):
    """Nearest yaw + floor-shift transform to a rigid 4x4."""
    y = np.arctan2(M[0, 2], M[0, 0]); Mp = M_of(y, 0, 0, piv)
    sh = (M[:3, :3] @ piv + M[:3, 3]) - (Mp[:3, :3] @ piv + Mp[:3, 3]); return np.array([y, sh[0], sh[2]])
def apply(M, P): return P @ M[:3, :3].T + M[:3, 3]
def frac_close(A, B_pcd, d): return float((np.asarray(pcd(A).compute_point_cloud_distance(B_pcd)) < d).mean())
crit = o3d.pipelines.registration.ICPConvergenceCriteria(max_iteration=60)
p2l = o3d.pipelines.registration.TransformationEstimationPointToPlane()
t0 = time.time()
items = []
for n, stem, j in fs:
    P = product_points(stem, j)
    if P is not None and len(P) > P_['min_pts']: items.append((n, j['t'], P, pcd(P).voxel_down_sample(P_['vox_src'])))
piv = np.median(np.vstack([it[2] for it in items[:6]]), 0)
# ---- pass A: sequential tracking against a growing model ----
model = pcd(np.vstack([it[2] for it in items[:6]])).voxel_down_sample(P_['vox_model']); model.estimate_normals()
state = np.zeros(3); X = []; ok = []; added = []
for k, (n, t, P, src) in enumerate(items):
    cands = []
    for dy in P_['yaw_cands']:
        M0 = M_of(state[0] + np.radians(dy), state[1], state[2], piv)
        r = o3d.pipelines.registration.registration_icp(src, model, P_['icp_dist'], M0, p2l, crit)
        x = proj(r.transformation, piv); f = frac_close(apply(M_of(*x, piv), np.asarray(src.points)), model, P_['fit_dist'])
        cands.append((round(f, 3), x))
        if dy == 0 and f > 0.8: break
    # near-ties (within fit_tie) go to the yaw closest to the previous pose: stable under float noise and symmetric views
    top = max(c[0] for c in cands)
    near = [c for c in cands if c[0] >= top - P_['fit_tie']]
    f, x = min(near, key=lambda c: (abs((np.degrees(c[1][0] - state[0]) + 180) % 360 - 180), -c[0]))
    good = f > P_['accept_fit']; X.append(x if good else state.copy()); ok.append(good)
    if good:
        state = x; added.append(apply(M_of(*x, piv), P))
        if len(added) % 3 == 0:
            model = pcd(np.vstack([np.asarray(model.points), *added[-3:]])).voxel_down_sample(P_['vox_model']); model.estimate_normals()
X = np.array(X); ok = np.array(ok)
# ---- pass B: pairwise edges (consecutive + loop closures) and a 3-DoF pose graph ----
nrm = [pcd(np.asarray(it[3].points), normals=True) for it in items]
def edge(i, j):
    """Measured transform E (world->world, yaw+shift) mapping frame i's chair onto frame j's chair."""
    Mi, Mj = M_of(*X[i], piv), M_of(*X[j], piv); E0 = np.linalg.inv(Mj) @ Mi
    r = o3d.pipelines.registration.registration_icp(nrm[i], nrm[j], P_['edge_dist'], E0, p2l, crit)
    e = proj(r.transformation, piv); e0 = proj(E0, piv); E = M_of(*e, piv)
    dyaw = abs((np.degrees(e[0] - e0[0]) + 180) % 360 - 180)
    if dyaw > P_['edge_max_dyaw_deg'] or np.hypot(*(e[1:] - e0[1:])) > P_['edge_max_dshift']: return (None, 0.0)
    f = frac_close(apply(E, np.asarray(nrm[i].points)), nrm[j], P_['edge_fit_dist'])
    return (E, f) if f > P_['edge_fit'] else (None, f)
idx = [k for k in range(len(items)) if ok[k]]
edges = []
for a, b in zip(idx, idx[1:]):
    E, f = edge(a, b)
    if E is not None: edges.append((a, b, E, f))
loops = 0
sub = idx[::P_['loop_step']]
for ii, a in enumerate(sub):
    Ma = M_of(*X[a], piv); Pa = apply(Ma, np.asarray(nrm[a].points))
    for b in sub[ii + 1:]:
        if b - a < P_['loop_min_gap']: continue
        Mb = M_of(*X[b], piv)
        if frac_close(Pa, pcd(apply(Mb, np.asarray(nrm[b].points))), 0.02) < P_['loop_overlap']: continue
        E, f = edge(a, b)
        if E is not None: edges.append((a, b, E, f)); loops += 1
anch = piv + np.array([[0, 0, 0], [0.3, 0, 0], [0, 0, 0.3]])
pos = {k: m for m, k in enumerate(idx)}
def resid(v):
    V = v.reshape(-1, 3); out = []
    for a, b, E, f in edges:
        Ma = M_of(*V[pos[a]], piv); Mb = M_of(*V[pos[b]], piv)
        out.append(np.sqrt(f) * (apply(Ma, anch) - apply(Mb @ E, anch)).ravel())
    out.append(10 * (V[0] - X[idx[0]]))  # gauge: the first frame keeps its pose
    return np.concatenate(out)
v0 = X[idx].ravel()
lb = np.tile([-np.inf, -P_['shift_bound'], -P_['shift_bound']], len(idx)); ub = -lb
v0 = np.clip(v0, lb + 1e-9, ub - 1e-9)
sol = least_squares(resid, v0, loss='soft_l1', f_scale=0.01, max_nfev=200, bounds=(lb, ub))
V = sol.x.reshape(-1, 3)
# ---- fusion with support filter ----
clouds = [apply(M_of(*V[pos[k]], piv), items[k][2]) for k in idx]
from collections import Counter
def support(clouds, vox, kmin):
    cnt = Counter()
    for P in clouds: cnt.update(set(map(tuple, np.floor(P / vox).astype(np.int64))))
    P = np.vstack(clouds); return P[np.fromiter((cnt[t] >= kmin for t in map(tuple, np.floor(P / vox).astype(np.int64))), bool, len(P))]
F = pcd(support(clouds, P_['support_vox'], P_['support_min'])).voxel_down_sample(0.004)
F, _ = F.remove_statistical_outlier(20, 2.0); Q = np.asarray(F.points)
o3d.io.write_point_cloud(f'{OUT}/fused.ply', F)
# ---- frozen measuring rule: width across the chair's front axis, depth along it, height from the floor ----
h = Q[:, 1] - FLOOR
back = Q[(h > 0.7 * h.max()) & (h < 0.95 * h.max())].mean(0)
(_, _), (ra, rb), ang = cv2.minAreaRect(Q[:, [0, 2]].astype(np.float32)); t = np.radians(ang)
axes = np.array([[np.cos(t), np.sin(t)], [-np.sin(t), np.cos(t)]])
cen = Q[:, [0, 2]].mean(0); dvec = cen - back[[0, 2]]
k_depth = int(np.argmax(np.abs(axes @ dvec))); k_width = 1 - k_depth
U = Q[:, [0, 2]] @ axes.T; lo, hi = P_['trim']
ext = lambda k: float(np.percentile(U[:, k], hi) - np.percentile(U[:, k], lo))
res = {'width_cm': ext(k_width) * 100, 'depth_cm': ext(k_depth) * 100, 'height_cm': float(np.percentile(h, hi)) * 100,
       'frames': len(items), 'tracked': int(ok.sum()), 'edges': len(edges), 'loops': loops,
       'graph_cost': float(sol.cost), 'secs': round(time.time() - t0, 1), 'params': PARAMS}
yaws = {int(items[k][0]): float(np.degrees(V[pos[k]][0])) for k in idx}
json.dump({'result': res, 'yaws': yaws}, open(f'{OUT}/result.json', 'w'), indent=1)
pickle.dump({'piv': piv, 'floor': FLOOR, 'idx': [items[k][0] for k in idx], 'V': V, 'XA': X[idx]}, open(f'{OUT}/poses.pkl', 'wb'))
print(json.dumps({k: (round(v, 2) if isinstance(v, float) else v) for k, v in res.items() if k != 'params'}))
