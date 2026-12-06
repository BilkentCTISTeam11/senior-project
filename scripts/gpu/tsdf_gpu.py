"""OC-13 GPU spike, step 2: TSDF fusion of the 2DGS median depth (alpha > 0.5) on the GPU (torch), colour from the splat
renders, marching cubes (scikit-image, BSD), largest component, GLB. Usage: tsdf_gpu.py <bundle dir> <run dir> [voxel_mm]"""
import sys, json, numpy as np, torch, trimesh
from skimage.measure import marching_cubes
B, R = sys.argv[1], sys.argv[2]; vox = (float(sys.argv[3]) if len(sys.argv) > 3 else 3.0) / 1000; trunc = 4 * vox
dev = 'cuda'; bun = json.load(open(f'{B}/bundle.json')); FLOOR = bun['floor']; z = np.load(f'{R}/renders.npz')
P = np.load(f'{B}/init_points.npy'); lo = P.min(0) - 0.08; hi = P.max(0) + 0.08; lo[1] = FLOOR
dims = np.ceil((hi - lo) / vox).astype(int); print('grid', dims, dims.prod() / 1e6, 'M voxels')
g = torch.stack(torch.meshgrid(*[torch.arange(n, device=dev) for n in dims], indexing='ij'), -1).reshape(-1, 3).float() * vox + torch.tensor(lo, device=dev).float()
tsdf = torch.ones(len(g), device=dev); wsum = torch.zeros(len(g), device=dev); col = torch.zeros(len(g), 3, device=dev)
carve = torch.zeros(len(g), device=dev); seen = torch.zeros(len(g), device=dev)  # how many views see this voxel as empty space in front of the surface or outside the silhouette
for v in bun['views']:
    n = v['name']; d = torch.tensor(z[f'{n}__depth'], device=dev); a = torch.tensor(z[f'{n}__alpha'].astype(np.float32), device=dev)
    rgb = torch.tensor(z[f'{n}__rgb'], device=dev).float() / 255; w2c = torch.tensor(z[f'{n}__w2c'], device=dev).float(); K = torch.tensor(v['K'], device=dev).float()
    pc = g @ w2c[:3, :3].T + w2c[:3, 3]; zc = pc[:, 2]
    u = (K[0, 0] * pc[:, 0] / zc.clamp(min=1e-3) + K[0, 2]).round().long(); vv = (K[1, 1] * pc[:, 1] / zc.clamp(min=1e-3) + K[1, 2]).round().long()
    ins = (zc > 0.1) & (u >= 0) & (u < v['w']) & (vv >= 0) & (vv < v['h'])
    idx = torch.where(ins)[0]; ui, vi = u[idx], vv[idx]
    dd = d[vi, ui]; aa = a[vi, ui]; sdf = dd - zc[idx]
    seen[idx] += 1; carve[idx[aa < 0.1]] += 1  # outside the rendered silhouette
    ok = (aa > 0.5) & (dd > 0) & (sdf > -trunc)
    j = idx[ok]; s = (sdf[ok] / trunc).clamp(max=1); w = torch.ones_like(s)
    tsdf[j] = (tsdf[j] * wsum[j] + s * w) / (wsum[j] + w); col[j] = (col[j] * wsum[j, None] + rgb[vi[ok], ui[ok]] * w[:, None]) / (wsum[j, None] + w[:, None]); wsum[j] += w
CARVE = float(sys.argv[4]) if len(sys.argv) > 4 else 0.15; MINW = 3
empty = (carve > CARVE * seen.clamp(min=1)) | (wsum < MINW)
tsdf[empty] = 1.0
print('carved voxels', int(((carve > CARVE * seen.clamp(min=1)) & (wsum >= MINW)).sum()), 'low weight', int((wsum < MINW).sum() - (wsum == 0).sum()))
vol = tsdf.reshape(*dims).cpu().numpy(); W = wsum.reshape(*dims).cpu().numpy()
vol[W == 0] = 1.0  # never observed -> treated as empty here (unseen regions are filled in a later step)
verts, faces, _, _ = marching_cubes(vol, 0.0)
verts = verts * vox + lo
gi = np.clip(np.round((verts - lo) / vox).astype(int), 0, dims - 1)
C = col.reshape(*dims, 3).cpu().numpy()[gi[:, 0], gi[:, 1], gi[:, 2]]
tm = trimesh.Trimesh(verts, faces, process=True)
comps = tm.split(only_watertight=False); big = max(comps, key=lambda m: len(m.faces))
print('components', len(comps), 'kept faces', len(big.faces), 'of', len(tm.faces))
# colours for the kept component: nearest grid lookup again
gi = np.clip(np.round((big.vertices - lo) / vox).astype(int), 0, dims - 1); C = col.reshape(*dims, 3).cpu().numpy()[gi[:, 0], gi[:, 1], gi[:, 2]]
lin = np.where(C <= 0.04045, C / 12.92, ((C + 0.055) / 1.055) ** 2.4)
c = np.median(big.vertices, 0); big.vertices = big.vertices - [c[0], FLOOR, c[2]]
big.visual = trimesh.visual.ColorVisuals(big, vertex_colors=(np.clip(lin, 0, 1) * 255).astype(np.uint8))
big.fix_normals(multibody=True); big.export(f'{R}/chair_gs.glb')
ext = big.vertices.max(0) - big.vertices.min(0)
print(f'vertices {len(big.vertices)} faces {len(big.faces)} watertight {big.is_watertight} aabb cm {np.round(ext * 100, 1)}')
