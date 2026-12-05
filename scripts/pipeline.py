"""OC-13 spike, generalised (no phone-box margin gate, no chair-specific rules, paths as arguments).

Usage:
  pipeline.py --cap <capture dir with manifest.json> --rec <recording frames dir> --out <dir> [--set key=value ...]

Every threshold is in PARAMS. `--set` overrides one (used only for the sensitivity check; a product run uses the
defaults unchanged).

1. Isolation: per frame, points at confidence >= conf_floor, inside a generous ROI derived from the phone's median box
   (radius roi_scale * the box's largest side, height roi_scale * box height), above the floor (floor_clear). Large
   vertical planes (walls and doors, RANSAC) are removed. DBSCAN clusters are kept when they hold mask seeds, so legs
   the mask misses come back through 3D contiguity.
2. Tracking: object-centric yaw + floor-shift tracking, then a gated 3-DoF pose graph (as track3.py).
3. Fusion: support filter (support_min frames per voxel) and statistical outlier removal.
4. Measuring rule: the front axis comes from the still the AI labelled `front` (camera direction in the product frame),
   snapped to the nearest axis of the footprint's min-area rectangle. Width is across it, depth along it, height from
   the floor; 0.5-99.5 % per axis. Fallback when no still is labelled front: the rectangle's axes, width the shorter one.
"""
import os, sys, json, pickle, time, argparse, glob
os.environ.setdefault('OMP_NUM_THREADS', '1')
import numpy as np, open3d as o3d, cv2
from scipy.optimize import least_squares
from collections import Counter

PARAMS = dict(
    # isolation
    conf_floor=1, roi_scale=1.5, floor_clear=0.015, vox_iso=0.008, plane_dist=0.012, max_planes=6,
    wall_span_ratio=1.3, wall_top_ratio=1.12, low_plane_h=0.05, bottom_band=0.04, dbscan_eps=0.035, dbscan_min=4, seed_min=5, seed_xz_dist=0.08, seed_cluster_frac=0.15,
    # tracking
    min_pts=300, vox_src=0.008, vox_model=0.006, icp_dist=0.03, fit_dist=0.015, accept_fit=0.6, fit_tie=0.05,
    yaw_cands=(0, -8, 8, -16, 16, -30, 30, -45, 45, -90, 90, 180), edge_dist=0.02, edge_fit=0.55,
    edge_fit_dist=0.01, loop_step=6, edge_max_dyaw_deg=15, edge_max_dshift=0.10, shift_bound=0.6, loop_min_gap=6,
    loop_overlap=0.35,
    # fusion and measurement
    support_vox=0.01, support_min=6, trim=(0.5, 99.5), front_snap_deg=30,
)

ap = argparse.ArgumentParser()
ap.add_argument('--cap', required=True); ap.add_argument('--rec', required=True); ap.add_argument('--out', required=True)
ap.add_argument('--set', action='append', default=[])
ap.add_argument('--iso-check', action='store_true')
a = ap.parse_args()
P_ = dict(PARAMS)
for kv in a.set:
    k, v = kv.split('=', 1)
    if k not in P_: raise SystemExit(f'unknown parameter {k}')
    P_[k] = type(P_[k])(json.loads(v)) if not isinstance(P_[k], tuple) else tuple(json.loads(v))
CAP, REC, OUT = (os.path.expanduser(x) for x in (a.cap, a.rec, a.out))
os.makedirs(OUT, exist_ok=True)
o3d.utility.random.seed(0)


# ---------------- reading ----------------
def frames():
    out = []
    for p in sorted(glob.glob(os.path.join(REC, '*.json'))):
        stem = p[:-5]; j = json.load(open(p))
        if j.get('depthSize') and os.path.exists(stem + '.depth'): out.append((int(os.path.basename(stem)), stem, j))
    return out


def load(stem, j):
    w, h = j['depthSize']
    depth = np.fromfile(stem + '.depth', dtype='<f4').reshape(h, w)
    conf = np.fromfile(stem + '.conf', dtype=np.uint8).reshape(h, w) if os.path.exists(stem + '.conf') else None
    mask = None
    if os.path.exists(stem + '.mask'):
        m = np.fromfile(stem + '.mask', dtype=np.uint8); s = int(round(len(m) ** 0.5)); mask = m.reshape(s, s)
    return depth, conf, mask, np.array(j['transform'], dtype=np.float64).reshape(4, 4).T


def backproject(depth, conf, T, j, keep=None):
    h, w = depth.shape; fx, fy, cx, cy = j['depthIntrinsics']
    u, v = np.meshgrid(np.arange(w) + 0.5, np.arange(h) + 0.5)
    ok = (depth > 0.2) & (depth < 4)
    if conf is not None: ok &= conf >= P_['conf_floor']
    if keep is not None: ok &= keep
    d = depth[ok]; x = (u[ok] - cx) / fx * d; y = -(v[ok] - cy) / fy * d
    return (np.stack([x, y, -d, np.ones_like(d)], 1) @ T.T)[:, :3]


def mask_at_depth(mask, dw, dh):
    mh, mw = mask.shape
    ys = ((np.arange(dh) + 0.5) * mh / dh).astype(int); xs = ((np.arange(dw) + 0.5) * mw / dw).astype(int)
    return mask[ys][:, xs] > 0


def pcd(P, normals=False):
    pc = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(P))
    if normals: pc.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=0.03, max_nn=30))
    return pc


FS = frames()
boxes = [j['box'] for _, _, j in FS if j.get('box')]
G_C = np.median([b['centre'] for b in boxes], 0); FLOOR = float(np.median([b['floorY'] for b in boxes]))
G_SIZE = {k: float(np.median([b['size'][k] for b in boxes])) for k in ('width', 'depth', 'height')}
G_MAX = max(G_SIZE.values())


# ---------------- 1. isolation ----------------
def product_points(stem, j):
    depth, conf, mask, T = load(stem, j)
    if mask is None: return None
    P = backproject(depth, conf, T, j)
    r = np.hypot(P[:, 0] - G_C[0], P[:, 2] - G_C[2])
    P = P[(r < P_['roi_scale'] * G_MAX) & (P[:, 1] > FLOOR + P_['floor_clear']) & (P[:, 1] < FLOOR + P_['roi_scale'] * G_SIZE['height'])]
    if len(P) < 50: return None
    h, w = depth.shape
    S = backproject(depth, conf, T, j, keep=mask_at_depth(mask, w, h))
    if len(S) < 30: return None
    # mask edges bleed onto the background behind: the seeds are the mask points' own main 3D clusters
    Sp = pcd(S).voxel_down_sample(P_['vox_iso']); S = np.asarray(Sp.points)
    ls = np.array(Sp.cluster_dbscan(eps=P_['dbscan_eps'], min_points=P_['dbscan_min']))
    if (ls >= 0).sum() < 30: return None
    sizes = np.bincount(ls[ls >= 0])                     # main clusters only: bleed is thin, parts are not
    S = S[np.isin(ls, np.where(sizes >= P_['seed_cluster_frac'] * sizes.max())[0])]
    pc = pcd(P).voxel_down_sample(P_['vox_iso']); Q = np.asarray(pc.points)
    # walls and doors: large vertical planes. The largest planes are examined in turn; a product-sized or non-vertical
    # plane is set aside (kept) and the search goes on in the rest.
    work = np.arange(len(Q)); drop = np.zeros(len(Q), bool)
    for _ in range(P_['max_planes']):
        if len(work) < 200: break
        plane, inl = pcd(Q[work]).segment_plane(P_['plane_dist'], 3, 200)
        if len(inl) < 100: break
        n = np.array(plane[:3]); n /= np.linalg.norm(n); I = Q[work[inl]]
        wall = False
        if abs(n[1]) < 0.3:
            u = np.cross(n, [0, 1, 0]); u /= np.linalg.norm(u)
            # a wall is wider than the product, or rises clearly above the product's top (walls reach the ROI's top)
            wall = (np.ptp(I @ u) > P_['wall_span_ratio'] * G_MAX
                    or (I[:, 1].max() > FLOOR + P_['wall_top_ratio'] * G_SIZE['height'] and np.ptp(I[:, 1]) > 0.5 * G_SIZE['height']))
        elif abs(n[1]) > 0.9 and I[:, 1].mean() < FLOOR + P_['low_plane_h']:
            wall = True                                  # a floor remnant (rug, threshold, slightly raised floor)
        if wall: drop[work[inl]] = True
        work = np.delete(work, inl)
    Q = Q[~drop]
    # the bottom band (floor noise) is left out of the clustering, so it cannot join the product to floor-level clutter;
    # its points come back only under the product's own points just above it (feet)
    low = Q[:, 1] < FLOOR + P_['bottom_band']; B = Q[low]; Q = Q[~low]
    if len(Q) < 50: return None
    lab = np.array(pcd(Q).cluster_dbscan(eps=P_['dbscan_eps'], min_points=P_['dbscan_min']))
    tree = o3d.geometry.KDTreeFlann(pcd(Q)); hits = Counter()
    for s in S[:: max(1, len(S) // 400)]:
        k, idx, _ = tree.search_knn_vector_3d(s, 1)
        if k and lab[idx[0]] >= 0: hits[lab[idx[0]]] += 1
    good = [l for l, c in hits.items() if c >= P_['seed_min']]
    if not good: return None
    Q = Q[np.isin(lab, good)]
    # keep what stands over or under the mask's own footprint (legs under a seat); walls and clutter beside it go
    from scipy.spatial import cKDTree
    dxz, _ = cKDTree(S[:, [0, 2]]).query(Q[:, [0, 2]])
    Q = Q[dxz < P_['seed_xz_dist']]
    if len(Q) < 50: return None
    feet = Q[Q[:, 1] < FLOOR + 3 * P_['bottom_band']]
    if len(B) and len(feet):
        from scipy.spatial import cKDTree
        d, _ = cKDTree(feet[:, [0, 2]]).query(B[:, [0, 2]])
        Q = np.vstack([Q, B[d < P_['dbscan_eps']]])
    return Q


if a.iso_check:
    for i in (20, 120, 250, 300):
        n, stem, j = FS[i]; Q = product_points(stem, j)
        if Q is None: print(n, 'none'); continue
        (_, _), (w_, d_), _ = cv2.minAreaRect(Q[:, [0, 2]].astype(np.float32))
        print(n, len(Q), 'footprint', round(min(w_, d_) * 100, 1), round(max(w_, d_) * 100, 1), 'height', round((Q[:, 1].max() - FLOOR) * 100, 1))
        o3d.io.write_point_cloud(f'{OUT}/iso_{n}.ply', pcd(Q))
    raise SystemExit(0)

# ---------------- 2. tracking (as track3.py) ----------------
def M_of(yaw, tx, tz, piv):
    c, s = np.cos(yaw), np.sin(yaw); M = np.eye(4); M[0, 0], M[0, 2], M[2, 0], M[2, 2] = c, s, -s, c
    T1 = np.eye(4); T1[[0, 2], 3] = -piv[[0, 2]]; T2 = np.eye(4); T2[[0, 2], 3] = piv[[0, 2]] + [tx, tz]
    return T2 @ M @ T1


def proj(M, piv):
    y = np.arctan2(M[0, 2], M[0, 0]); Mp = M_of(y, 0, 0, piv)
    sh = (M[:3, :3] @ piv + M[:3, 3]) - (Mp[:3, :3] @ piv + Mp[:3, 3]); return np.array([y, sh[0], sh[2]])


def apply(M, P): return P @ M[:3, :3].T + M[:3, 3]
def frac_close(A, B, d): return float((np.asarray(pcd(A).compute_point_cloud_distance(B)) < d).mean())


crit = o3d.pipelines.registration.ICPConvergenceCriteria(max_iteration=60)
p2l = o3d.pipelines.registration.TransformationEstimationPointToPlane()
t0 = time.time()
items = []
for n, stem, j in FS:
    P = product_points(stem, j)
    if P is not None and len(P) > P_['min_pts']: items.append((n, j['t'], P, pcd(P).voxel_down_sample(P_['vox_src'])))
piv = np.median(np.vstack([it[2] for it in items[:6]]), 0)
model = pcd(np.vstack([it[2] for it in items[:6]])).voxel_down_sample(P_['vox_model']); model.estimate_normals()
state = np.zeros(3); X = []; ok = []; added = []
for k, (n, t, P, src) in enumerate(items):
    cands = []
    for dy in P_['yaw_cands']:
        r = o3d.pipelines.registration.registration_icp(src, model, P_['icp_dist'], M_of(state[0] + np.radians(dy), state[1], state[2], piv), p2l, crit)
        x = proj(r.transformation, piv); f = frac_close(apply(M_of(*x, piv), np.asarray(src.points)), model, P_['fit_dist'])
        cands.append((round(f, 3), x))
        if dy == 0 and f > 0.8: break
    top = max(c[0] for c in cands)
    f, x = min([c for c in cands if c[0] >= top - P_['fit_tie']], key=lambda c: (abs((np.degrees(c[1][0] - state[0]) + 180) % 360 - 180), -c[0]))
    good = f > P_['accept_fit']; X.append(x if good else state.copy()); ok.append(good)
    if good:
        state = x; added.append(apply(M_of(*x, piv), P))
        if len(added) % 3 == 0:
            model = pcd(np.vstack([np.asarray(model.points), *added[-3:]])).voxel_down_sample(P_['vox_model']); model.estimate_normals()
X = np.array(X); ok = np.array(ok)
nrm = [pcd(np.asarray(it[3].points), normals=True) for it in items]


def edge(i, j):
    Mi, Mj = M_of(*X[i], piv), M_of(*X[j], piv); E0 = np.linalg.inv(Mj) @ Mi
    r = o3d.pipelines.registration.registration_icp(nrm[i], nrm[j], P_['edge_dist'], E0, p2l, crit)
    e = proj(r.transformation, piv); e0 = proj(E0, piv); E = M_of(*e, piv)
    if abs((np.degrees(e[0] - e0[0]) + 180) % 360 - 180) > P_['edge_max_dyaw_deg'] or np.hypot(*(e[1:] - e0[1:])) > P_['edge_max_dshift']: return None, 0.0
    f = frac_close(apply(E, np.asarray(nrm[i].points)), nrm[j], P_['edge_fit_dist'])
    return (E, f) if f > P_['edge_fit'] else (None, f)


idx = [k for k in range(len(items)) if ok[k]]
edges = []
for a_, b_ in zip(idx, idx[1:]):
    E, f = edge(a_, b_)
    if E is not None: edges.append((a_, b_, E, f))
loops = 0; sub = idx[::P_['loop_step']]
for ii, a_ in enumerate(sub):
    Pa = apply(M_of(*X[a_], piv), np.asarray(nrm[a_].points))
    for b_ in sub[ii + 1:]:
        if b_ - a_ < P_['loop_min_gap']: continue
        if frac_close(Pa, pcd(apply(M_of(*X[b_], piv), np.asarray(nrm[b_].points))), 0.02) < P_['loop_overlap']: continue
        E, f = edge(a_, b_)
        if E is not None: edges.append((a_, b_, E, f)); loops += 1
anch = piv + np.array([[0, 0, 0], [0.3, 0, 0], [0, 0, 0.3]]); pos = {k: m for m, k in enumerate(idx)}


def resid(v):
    V = v.reshape(-1, 3); out = []
    for a_, b_, E, f in edges:
        out.append(np.sqrt(f) * (apply(M_of(*V[pos[a_]], piv), anch) - apply(M_of(*V[pos[b_]], piv) @ E, anch)).ravel())
    out.append(10 * (V[0] - X[idx[0]])); return np.concatenate(out)


lb = np.tile([-np.inf, -P_['shift_bound'], -P_['shift_bound']], len(idx)); ub = -lb
sol = least_squares(resid, np.clip(X[idx].ravel(), lb + 1e-9, ub - 1e-9), loss='soft_l1', f_scale=0.01, max_nfev=200, bounds=(lb, ub))
V = sol.x.reshape(-1, 3)

# ---------------- 3. fusion ----------------
clouds = [apply(M_of(*V[pos[k]], piv), items[k][2]) for k in idx]
cnt = Counter()
for C in clouds: cnt.update(set(map(tuple, np.floor(C / P_['support_vox']).astype(np.int64))))
ALL = np.vstack(clouds)
ALL = ALL[np.fromiter((cnt[t] >= P_['support_min'] for t in map(tuple, np.floor(ALL / P_['support_vox']).astype(np.int64))), bool, len(ALL))]
F = pcd(ALL).voxel_down_sample(0.004); F, _ = F.remove_statistical_outlier(20, 2.0); Q = np.asarray(F.points)
o3d.io.write_point_cloud(f'{OUT}/fused.ply', F)

# ---------------- 4. measuring rule ----------------
h = Q[:, 1] - FLOOR
(_, _), _, ang = cv2.minAreaRect(Q[:, [0, 2]].astype(np.float32)); th = np.radians(ang)
axes = np.array([[np.cos(th), np.sin(th)], [-np.sin(th), np.cos(th)]])
U = Q[:, [0, 2]] @ axes.T; lo, hi = P_['trim']
ext = [float(np.percentile(U[:, k], hi) - np.percentile(U[:, k], lo)) for k in (0, 1)]
front = {'source': 'rectangle (no front still)'}
k_depth = int(np.argmax(ext)) if False else None
man = json.load(open(f'{CAP}/manifest.json'))
fr = [f for f in man['frames'] if f.get('face') == 'front']
rec_t = {n: j['t'] for n, _, j in FS}
tracked = [items[k][0] for k in idx]
if fr:
    f0 = max(fr, key=lambda f: f.get('faceConfidence') or 0)
    n0 = min(tracked, key=lambda n: abs(rec_t[n] - f0['timestamp']))
    Tc = np.array(f0['transform']).reshape(4, 4).T
    cam = apply(M_of(*V[pos[next(k for k in idx if items[k][0] == n0)]], piv), Tc[:3, 3][None])[0]
    fd = cam[[0, 2]] - Q[:, [0, 2]].mean(0); fd /= np.linalg.norm(fd)
    cosv = np.abs(axes @ fd); k_depth = int(np.argmax(cosv))
    off = float(np.degrees(np.arccos(min(1.0, cosv[k_depth]))))
    front = {'source': f"still {f0['index']} labelled front", 'offset_to_axis_deg': round(off, 1),
             'snapped': off <= P_['front_snap_deg']}
    if off > P_['front_snap_deg']: k_depth = None
if k_depth is None:
    k_depth = int(np.argmax(ext)); front['fallback'] = 'longer rectangle axis as depth'
res = {'width_cm': ext[1 - k_depth] * 100, 'depth_cm': ext[k_depth] * 100, 'height_cm': float(np.percentile(h, hi)) * 100,
       'front': front, 'frames': len(items), 'tracked': int(ok.sum()), 'edges': len(edges), 'loops': loops,
       'secs': round(time.time() - t0, 1), 'params': {k: v for k, v in P_.items()}, 'overrides': a.set}
json.dump({'result': res, 'yaws': {int(items[k][0]): float(np.degrees(V[pos[k]][0])) for k in idx}}, open(f'{OUT}/result.json', 'w'), indent=1, default=list)
pickle.dump({'piv': piv, 'floor': FLOOR, 'idx': tracked, 'V': V, 'XA': X[idx]}, open(f'{OUT}/poses.pkl', 'wb'))
print(json.dumps({k: (round(v, 2) if isinstance(v, float) else v) for k, v in res.items() if k not in ('params',)}, default=list))
