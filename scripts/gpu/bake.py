"""OC-13 GPU spike, step 3 (Open3D venv): UV texture from the photos instead of per-vertex colour.
xatlas (MIT) unwraps a decimated copy of the mesh; every texel takes the colour of the best views that see it: the original
12 MP stills first (score x4), recorder frames as fallback; visibility from the view's splat depth (renders.npz, refined
poses) and the SAM mask. Texels no view sees keep the mesh's vertex colour (flagged). Output: <run>/chair_tex.glb with a
PBR material (roughness/metallic from --rough/--metal). Usage: bake.py <bundle dir> <run dir> [--tex 2048] [--faces 120000]"""
import os, sys, json, glob
import numpy as np, cv2, trimesh, xatlas, open3d as o3d

B, R = sys.argv[1:3]
arg = lambda k, d: type(d)(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
TEX = arg('--tex', 2048); FACES = arg('--faces', 120000); ROUGH = arg('--rough', 0.45); METAL = arg('--metal', 0.0)
CAP = glob.glob(os.path.expanduser('~/work/capture-spike-data/' + os.environ.get('OC_DATA', 'test6') + '/ProductDepth/*/*'))[0]
bun = json.load(open(f'{B}/bundle.json')); z = np.load(f'{R}/renders.npz')
shift = np.array(json.load(open(f'{R}/export_shift.json'))['shift'])

# ---- mesh (export frame) -> decimated -> UV ----
src = trimesh.load(f'{R}/chair_gs.glb', force='mesh')
om = o3d.geometry.TriangleMesh(o3d.utility.Vector3dVector(src.vertices), o3d.utility.Vector3iVector(src.faces))
om.vertex_colors = o3d.utility.Vector3dVector(np.asarray(src.visual.vertex_colors)[:, :3] / 255.0)
om = om.simplify_quadric_decimation(FACES); om.compute_vertex_normals()
V = np.asarray(om.vertices); Fc = np.asarray(om.triangles); VC = np.asarray(om.vertex_colors)  # VC is linear (glTF COLOR_0)
vmap, Fuv, UV = xatlas.parametrize(V, Fc)
V2, N2, C2 = V[vmap], np.asarray(om.vertex_normals)[vmap], VC[vmap]
print('uv charts done:', len(V2), 'uv vertices', len(Fuv), 'faces')

# ---- texel -> (face, barycentric) ----
px = UV * (TEX - 1); fid = np.full((TEX, TEX), -1, np.int32)
for i, t in enumerate(Fuv):
    cv2.fillConvexPoly(fid, np.round(px[t]).astype(np.int32), int(i))
ty, tx = np.nonzero(fid >= 0); f = fid[ty, tx]
a, b, c = px[Fuv[f, 0]], px[Fuv[f, 1]], px[Fuv[f, 2]]; p = np.stack([tx, ty], 1).astype(np.float64)
v0, v1, v2 = b - a, c - a, p - a; d00 = (v0 * v0).sum(1); d01 = (v0 * v1).sum(1); d11 = (v1 * v1).sum(1); d20 = (v2 * v0).sum(1); d21 = (v2 * v1).sum(1)
den = d00 * d11 - d01 * d01; den[np.abs(den) < 1e-12] = 1e-12
w1 = np.clip((d11 * d20 - d01 * d21) / den, 0, 1); w2 = np.clip((d00 * d21 - d01 * d20) / den, 0, 1); w0 = np.clip(1 - w1 - w2, 0, 1)
W = np.stack([w0, w1, w2], 1)[..., None]
P = (V2[Fuv[f]] * W).sum(1); Nn = (N2[Fuv[f]] * W).sum(1); Nn /= np.linalg.norm(Nn, axis=1, keepdims=True) + 1e-12
fallback = (C2[Fuv[f]] * W).sum(1)  # linear
Pc = P + shift  # export frame -> canonical frame
print('texels', len(P))

# ---- views ----
man = json.load(open(f'{CAP}/manifest.json')); orig = {f"still{f_['index']}": f"{CAP}/{f_['image']['file']}" for f_ in man['frames']}
K3 = 3; best_s = np.zeros((len(P), K3)); best_c = np.zeros((len(P), K3, 3))
for v in bun['views']:
    n = v['name']; still = n.startswith('still')
    if not still and int(n[3:]) % 2: continue  # every second recorder frame is plenty as a fallback
    w2c = z[f'{n}__w2c'].astype(np.float64); dep = z[f'{n}__depth'].astype(np.float32); K = np.array(v['K']); w, h = v['w'], v['h']
    sam = cv2.imread(f'{B}/views/{n}_sam.png', 0) > 0
    pc = Pc @ w2c[:3, :3].T + w2c[:3, 3]; zc = pc[:, 2]
    u = K[0, 0] * pc[:, 0] / np.maximum(zc, 1e-6) + K[0, 2]; vv = K[1, 1] * pc[:, 1] / np.maximum(zc, 1e-6) + K[1, 2]
    ins = (zc > 0.1) & (u >= 1) & (u < w - 2) & (vv >= 1) & (vv < h - 2)
    idx = np.where(ins)[0]; ui, vi = u[idx].astype(int), vv[idx].astype(int)
    vis = (np.abs(dep[vi, ui] - zc[idx]) < 0.012) & sam[vi, ui]
    cam = -w2c[:3, :3].T @ w2c[:3, 3]; dirs = cam - Pc[idx]; dist = np.linalg.norm(dirs, axis=1); cosang = (Nn[idx] * dirs).sum(1) / dist
    vis &= cosang > 0.25
    idx, cosang, dist = idx[vis], cosang[vis], dist[vis]
    if len(idx) == 0: continue
    if still:  # sample the original 12 MP image (sharper than the 1600 px training copy)
        img = cv2.imread(orig[n]); s_ = img.shape[1] / w
        col = img[np.clip((vv[idx] * s_).astype(int), 0, img.shape[0] - 1), np.clip((u[idx] * s_).astype(int), 0, img.shape[1] - 1)][:, ::-1] / 255.0
        res = K[0, 0] * s_ / dist
    else:
        img = cv2.imread(f'{B}/views/{n}.jpg'); col = img[vv[idx].astype(int), u[idx].astype(int)][:, ::-1] / 255.0; res = K[0, 0] / dist
    score = (4.0 if still else 1.0) * cosang ** 2 * res
    for k in range(K3):
        better = score > best_s[idx, k]; j = idx[better]
        if len(j) == 0: continue
        best_s[j, k + 1:] = best_s[j, k:-1]; best_c[j, k + 1:] = best_c[j, k:-1]; best_s[j, k] = score[better]; best_c[j, k] = col[better]
        score = np.where(better, 0, score)
ws = best_s.sum(1, keepdims=True); seen = ws[:, 0] > 0
srgb = (best_c * best_s[..., None]).sum(1) / np.maximum(ws, 1e-9)
fb_srgb = np.where(fallback <= 0.0031308, fallback * 12.92, 1.055 * np.clip(fallback, 0, 1) ** (1 / 2.4) - 0.055)
srgb[~seen] = fb_srgb[~seen]
print(f'texels coloured from a photo or frame: {seen.mean():.1%}')
tex = np.zeros((TEX, TEX, 3), np.uint8); tex[ty, tx] = (np.clip(srgb, 0, 1) * 255).astype(np.uint8)
mask = np.zeros((TEX, TEX), np.uint8); mask[ty, tx] = 255
for _ in range(8):  # pad the UV islands so mip-mapping does not bleed black into the seams
    dil = cv2.dilate(tex, np.ones((3, 3), np.uint8)); m2 = cv2.dilate(mask, np.ones((3, 3), np.uint8))
    tex[(m2 > 0) & (mask == 0)] = dil[(m2 > 0) & (mask == 0)]; mask = m2
cv2.imwrite(f'{R}/texture.png', tex[..., ::-1])
from PIL import Image
mat = trimesh.visual.material.PBRMaterial(baseColorTexture=Image.fromarray(tex), roughnessFactor=ROUGH, metallicFactor=METAL)
uv_gl = UV.copy(); uv_gl[:, 1] = 1 - uv_gl[:, 1]  # trimesh stores OpenGL-style v (flipped again on glTF export)
tm = trimesh.Trimesh(V2, Fuv, visual=trimesh.visual.TextureVisuals(uv=uv_gl, material=mat), process=False)
tm.export(f'{R}/chair_tex.glb')
json.dump({'texels_from_views': float(seen.mean()), 'faces': int(len(Fuv)), 'tex': TEX}, open(f'{R}/bake.json', 'w'))
print('wrote', f'{R}/chair_tex.glb')
