"""OC-13 spike: mesh the fused cloud (canonical frame) and colour it from the 12 MP stills and the recorder frames,
with occlusion by ray casting. Output: GLB with vertex colours (first textured look; a UV bake comes later).
Usage: texture.py <run dir with fused.ply + poses.pkl>"""
import os, sys, json, glob, pickle
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, open3d as o3d, cv2, trimesh
from common import frames

RUN = os.path.expanduser(sys.argv[1])
CAP = glob.glob(os.path.expanduser('~/work/capture-spike-data/' + os.environ.get('OC_DATA', 'test6') + '/ProductDepth/*/*'))[0]


def M_of(yaw, tx, tz, piv):
    c, s = np.cos(yaw), np.sin(yaw); M = np.eye(4); M[0, 0], M[0, 2], M[2, 0], M[2, 2] = c, s, -s, c
    T1 = np.eye(4); T1[[0, 2], 3] = -piv[[0, 2]]; T2 = np.eye(4); T2[[0, 2], 3] = piv[[0, 2]] + [tx, tz]
    return T2 @ M @ T1


po = pickle.load(open(f'{RUN}/poses.pkl', 'rb')); piv, FLOOR = po['piv'], po['floor']
pose_by = {int(n): v for n, v in zip(po['idx'], po['V'])}
rec = {n: (stem, j) for n, stem, j in frames()}
tracked = sorted(pose_by)

# ---- mesh ----
pc = o3d.io.read_point_cloud(f'{RUN}/fused.ply')
pc.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=0.02, max_nn=30))
P = np.asarray(pc.points); N = np.asarray(pc.normals); c = np.median(P, 0)
out = P - c; out[:, 1] = 0; N[(N * out).sum(1) < 0] *= -1; pc.normals = o3d.utility.Vector3dVector(N)
mesh, dens = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(pc, depth=9)
dens = np.asarray(dens); mesh.remove_vertices_by_mask(dens < np.quantile(dens, 0.04))
bb = pc.get_axis_aligned_bounding_box(); mesh = mesh.crop(bb.scale(1.02, bb.get_center()))
mesh = mesh.simplify_quadric_decimation(150000)
mesh.compute_vertex_normals()
V = np.asarray(mesh.vertices); VN = np.asarray(mesh.vertex_normals)
scene = o3d.t.geometry.RaycastingScene(); scene.add_triangles(o3d.t.geometry.TriangleMesh.from_legacy(mesh))
print('mesh vertices', len(V), 'triangles', len(mesh.triangles))

# ---- views: (camera->canonical 4x4, intrinsics for the image, image, mask or None, weight, name) ----
views = []
man = json.load(open(f'{CAP}/manifest.json'))
for f in man['frames']:
    t = f['timestamp']; n = min(tracked, key=lambda k: abs(rec[k][1]['t'] - t))
    T = np.array(f['transform']).reshape(4, 4).T
    img = cv2.imread(f"{CAP}/{f['image']['file']}")
    msk = None
    if f.get('mask'):
        m = np.fromfile(f"{CAP}/{f['mask']['file']}", np.uint8).reshape(f['mask']['height'], f['mask']['width'])
        msk = cv2.dilate(cv2.resize(m, (img.shape[1], img.shape[0]), interpolation=cv2.INTER_NEAREST), np.ones((41, 41), np.uint8)) > 0
    views.append((M_of(*pose_by[n], piv) @ T, f['intrinsics'], img, msk, 4.0, f"still{f['index']}"))
for n in tracked[::3]:
    stem, j = rec[n]
    if not os.path.exists(stem + '.jpg'): continue
    T = np.array(j['transform']).reshape(4, 4).T
    views.append((M_of(*pose_by[n], piv) @ T, j['intrinsics'], cv2.imread(stem + '.jpg'), None, 1.0, f'rec{n}'))
print('views', len(views))

# ---- per vertex: colour = score-weighted mean of the top 3 visible views ----
K = 3
best_s = np.zeros((len(V), K)); best_c = np.zeros((len(V), K, 3))
for C, intr, img, msk, wgt, name in views:
    R, t = C[:3, :3], C[:3, 3]
    pc_ = (V - t) @ R            # canonical -> camera (x right, y up, looking along -z)
    z = -pc_[:, 2]; fx, fy, cx, cy = intr; h, w = img.shape[:2]
    u = fx * pc_[:, 0] / np.maximum(z, 1e-6) + cx; v = -fy * pc_[:, 1] / np.maximum(z, 1e-6) + cy
    inside = (z > 0.2) & (u >= 0) & (u < w - 1) & (v >= 0) & (v < h - 1)
    dirs = t - V; dist = np.linalg.norm(dirs, axis=1); dirs /= dist[:, None]
    cosang = np.abs((VN * dirs).sum(1))  # normal sign is unreliable on a Poisson surface; occlusion comes from ray casting
    cand = np.where(inside & (cosang > 0.2))[0]
    if len(cand) == 0: continue
    rays = np.hstack([V[cand] + dirs[cand] * 0.004, dirs[cand]]).astype(np.float32)
    hit = scene.cast_rays(o3d.core.Tensor(rays))['t_hit'].numpy()
    vis = cand[hit >= dist[cand] - 0.012]
    ui, vi = u[vis].astype(int), v[vis].astype(int)
    if msk is not None:
        keep = msk[vi, ui]; vis, ui, vi = vis[keep], ui[keep], vi[keep]
    col = img[vi, ui][:, ::-1] / 255.0
    score = wgt * cosang[vis] * (fx / w) / dist[vis]
    for k in range(K):  # insert into the top-K
        better = score > best_s[vis, k]
        idx = vis[better]
        if len(idx) == 0: continue
        best_s[idx, k + 1:] = best_s[idx, k:-1]; best_c[idx, k + 1:] = best_c[idx, k:-1]
        best_s[idx, k] = score[better]; best_c[idx, k] = col[better]
        score = np.where(better, 0, score)
wsum = best_s.sum(1, keepdims=True)
colors = np.where(wsum > 0, (best_c * best_s[..., None]).sum(1) / np.maximum(wsum, 1e-9), 0.5)
seen_mask = wsum[:, 0] > 0; seen = float(seen_mask.mean())
# vertices no view coloured: filled from the nearest coloured vertex; the flag is saved (filled.npy). NOTE: on test6 this
# is mostly low visibility (ray-cast / score gates), not unshot regions, so it is not yet the rule-40-b 'filled' label
if (~seen_mask).any() and seen_mask.any():
    from scipy.spatial import cKDTree
    _, nn = cKDTree(V[seen_mask]).query(V[~seen_mask]); colors[~seen_mask] = colors[seen_mask][nn]
print(f'vertices coloured from a view: {seen:.1%}')
# ---- export (glTF metres, y up, product on y = 0, centred) ----
Vout = V - [c[0], FLOOR, c[2]]
lin = np.where(colors <= 0.04045, colors / 12.92, ((colors + 0.055) / 1.055) ** 2.4)  # glTF COLOR_0 is linear
tm = trimesh.Trimesh(Vout, np.asarray(mesh.triangles), vertex_colors=(np.clip(lin, 0, 1) * 255).astype(np.uint8), process=False)
tm.fix_normals(multibody=True)  # consistent, outward winding (Poisson output is mixed)
tm.export(f'{RUN}/chair_vertexcolour.glb')
np.save(f'{RUN}/filled.npy', ~seen_mask)
json.dump({'vertices': len(V), 'coloured_share': seen, 'filled_share': 1 - seen, 'views': len(views)}, open(f'{RUN}/texture.json', 'w'))
print('wrote', f'{RUN}/chair_vertexcolour.glb')
