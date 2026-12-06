"""Cross-view consistency: each view's splat depth (SAM core) back-projected with its (refined) pose, distance to the fused
mesh. Usage: consistency.py <bundle dir> <run dir>"""
import sys, json, numpy as np, cv2, trimesh, torch
B, R = sys.argv[1:3]; bun = json.load(open(f'{B}/bundle.json')); z = np.load(f'{R}/renders.npz')
m = trimesh.load(f'{R}/chair_gs.glb', force='mesh')
# undo the export shift: the mesh is centred on xz and floored; recover it from the TSDF ply-free route by matching medians
P_all = []; res = []
from scipy.spatial import cKDTree
V = np.asarray(m.vertices)
pts_by = {}
for v in bun['views']:
    n = v['name']; d = z[f'{n}__depth'].astype(np.float32); w2c = z[f'{n}__w2c'].astype(np.float64); K = np.array(v['K'])
    core = cv2.erode((cv2.imread(f'{B}/views/{n}_sam.png', 0) > 0).astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    ys, xs = np.nonzero(core & (d > 0)); sel = np.random.default_rng(0).permutation(len(xs))[:3000]; ys, xs = ys[sel], xs[sel]
    zc = d[ys, xs]; pc = np.stack([(xs - K[0, 2]) / K[0, 0] * zc, (ys - K[1, 2]) / K[1, 1] * zc, zc, np.ones_like(zc)], 1)
    pts_by[n] = (pc @ np.linalg.inv(w2c).T)[:, :3]
allp = np.concatenate(list(pts_by.values())); off = np.median(allp, 0) - np.median(V, 0)  # mesh = canonical - shift
for _ in range(15):  # refine the translation between the export frame and the canonical frame
    t0 = cKDTree(V + off); sub = allp[::20]; _, j = t0.query(sub); off = off + np.median(sub - (V[j] + off), 0)
tree = cKDTree(V + off)
per = {n: float(np.median(tree.query(p)[0]) * 1000) for n, p in pts_by.items()}
a = np.array(list(per.values()))
print(f'per-view median distance to the fused surface: median {np.median(a):.1f} mm, p90 {np.percentile(a, 90):.1f} mm, worst {a.max():.1f} mm')
