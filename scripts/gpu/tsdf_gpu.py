"""OC-13 GPU spike, step 2: TSDF fusion of the 2DGS median depth (alpha > 0.5) on the GPU (torch), colour from the splat
renders, marching cubes (scikit-image, BSD), largest component, GLB. Usage: tsdf_gpu.py <bundle dir> <run dir> [voxel_mm]"""
import sys, os, json, numpy as np, torch, trimesh, cv2
from skimage.measure import marching_cubes
B, R = sys.argv[1], sys.argv[2]; vox = (float(sys.argv[3]) if len(sys.argv) > 3 else 3.0) / 1000; trunc = 4 * vox
SAMCARVE = int(sys.argv[sys.argv.index('--samcarve') + 1]) if '--samcarve' in sys.argv else 0
WEIGHTED = '--weighted' in sys.argv; HULLUNION = '--hullunion' in sys.argv
SAMFRAC = float(sys.argv[sys.argv.index('--samfrac') + 1]) if '--samfrac' in sys.argv else 0.0
dev = 'cuda'; bun = json.load(open(f'{B}/bundle.json')); FLOOR = bun['floor']; z = np.load(f'{R}/renders.npz')
P = np.load(f'{B}/init_points.npy'); lo = P.min(0) - 0.08; hi = P.max(0) + 0.08; lo[1] = FLOOR
YMAX = float(sys.argv[sys.argv.index('--ymax') + 1]) if '--ymax' in sys.argv else None  # metres above the floor: a local band (thin parts)
if YMAX is not None: hi[1] = FLOOR + YMAX
dims = np.ceil((hi - lo) / vox).astype(int); print('grid', dims, dims.prod() / 1e6, 'M voxels')
g = torch.stack(torch.meshgrid(*[torch.arange(n, device=dev) for n in dims], indexing='ij'), -1).reshape(-1, 3).float() * vox + torch.tensor(lo, device=dev).float()
tsdf = torch.ones(len(g), device=dev); wsum = torch.zeros(len(g), device=dev); col = torch.zeros(len(g), 3, device=dev)
BADV = set()
if SAMCARVE and os.path.exists(f'{B}/sam_stats.json'):
    BADV = {r['name'] for r in json.load(open(f'{B}/sam_stats.json')) if r['score'] < 0.6 or r['in_sure_bg'] > 0.01}
csam = torch.zeros(len(g), device=dev); near = torch.zeros(len(g), device=dev); behind = torch.zeros(len(g), device=dev); carve = torch.zeros(len(g), device=dev); seen = torch.zeros(len(g), device=dev)  # how many views see this voxel as empty space in front of the surface or outside the silhouette
for v in bun['views']:
    n = v['name']; d = torch.tensor(z[f'{n}__depth'], device=dev); a = torch.tensor(z[f'{n}__alpha'].astype(np.float32), device=dev)
    rgb = torch.tensor(z[f'{n}__rgb'], device=dev).float() / 255; w2c = torch.tensor(z[f'{n}__w2c'], device=dev).float(); K = torch.tensor(v['K'], device=dev).float()
    pc = g @ w2c[:3, :3].T + w2c[:3, 3]; zc = pc[:, 2]
    u = (K[0, 0] * pc[:, 0] / zc.clamp(min=1e-3) + K[0, 2]).round().long(); vv = (K[1, 1] * pc[:, 1] / zc.clamp(min=1e-3) + K[1, 2]).round().long()
    ins = (zc > 0.1) & (u >= 0) & (u < v['w']) & (vv >= 0) & (vv < v['h'])
    idx = torch.where(ins)[0]; ui, vi = u[idx], vv[idx]
    dd = d[vi, ui]; aa = a[vi, ui]; sdf = dd - zc[idx]
    if WEIGHTED:
        H_, W_ = d.shape; yy, xx = torch.meshgrid(torch.arange(H_, device=dev).float(), torch.arange(W_, device=dev).float(), indexing='ij')
        Pm = torch.stack([(xx - K[0, 2]) / K[0, 0] * d, (yy - K[1, 2]) / K[1, 1] * d, d], -1)
        dx = torch.zeros_like(Pm); dy = torch.zeros_like(Pm); dx[:, 1:-1] = Pm[:, 2:] - Pm[:, :-2]; dy[1:-1] = Pm[2:] - Pm[:-2]
        nm = torch.nn.functional.normalize(torch.cross(dx, dy, dim=-1), dim=-1); ray = torch.nn.functional.normalize(Pm, dim=-1)
        cosm = (nm * ray).sum(-1).abs(); cosm[(dx.norm(dim=-1) > 0.05) | (dy.norm(dim=-1) > 0.05)] = 0  # depth jumps
        inner = torch.tensor(cv2.erode((z[f'{n}__alpha'].astype(np.float32) > 0.5).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0, device=dev)
        wmap = torch.where(inner & (cosm > 0.3), cosm ** 2, torch.zeros_like(cosm)); wpx = wmap[vi, ui]
    seen[idx] += 1
    if HULLUNION and n not in BADV and os.path.exists(f'{B}/views/{n}_sam.png'):  # image-mask background (eroded 2 px) for the thin-part hull
        smh = cv2.imread(f'{B}/views/{n}_sam.png', 0) > 0
        bgh = torch.tensor(cv2.erode((~smh).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0, device=dev); csam[idx[bgh[vi, ui]]] += 1
    if SAMCARVE and '--alphacarve' not in sys.argv:  # outside the product by both the image mask and the cloud, away from the mask edge
        sm = cv2.imread(f'{B}/views/{n}_sam.png', 0) > 0; tr = cv2.imread(f'{B}/views/{n}_tri.png', 0)
        bgm = torch.tensor(cv2.erode((~sm & (tr != 1)).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0, device=dev)
        if n not in BADV: carve[idx[bgm[vi, ui]]] += 1
    else: carve[idx[aa < 0.1]] += 1  # outside the rendered silhouette
    behind[idx[(aa > 0.5) & (dd > 0) & (sdf <= -trunc)]] += 1  # hidden behind the surface in this view
    ok = (aa > 0.5) & (dd > 0) & (sdf > -trunc)
    if WEIGHTED: ok = ok & ((wpx > 0) | (sdf > trunc))  # free space still counts from every view; surfaces only from good pixels
    near[idx[ok & (sdf <= trunc)]] += 1  # a surface vote (within the truncation band), not just free space
    j = idx[ok]; s = (sdf[ok] / trunc).clamp(max=1); w = torch.where(sdf[ok] > trunc, torch.ones_like(s), wpx[ok]) if WEIGHTED else torch.ones_like(s)
    tsdf[j] = (tsdf[j] * wsum[j] + s * w) / (wsum[j] + w); col[j] = (col[j] * wsum[j, None] + rgb[vi[ok], ui[ok]] * w[:, None]) / (wsum[j, None] + w[:, None]); wsum[j] += w
CARVE = float(sys.argv[4]) if len(sys.argv) > 4 else 0.15; MINW = 3
empty = ((carve >= torch.clamp(SAMFRAC * seen, min=SAMCARVE)) if SAMCARVE else (carve > CARVE * seen.clamp(min=1))) | (wsum < MINW)
tsdf[empty] = 1.0; wsum[empty] = 0
print('carved voxels', int((empty & (wsum >= MINW)).sum()), 'low weight', int((wsum < MINW).sum() - (wsum == 0).sum()))
rel = (wsum >= torch.clamp(0.3 * behind, min=3)) if '--norel' not in sys.argv else (wsum > 0)
wsum = torch.where(rel, wsum, torch.zeros_like(wsum))
MIRROR = '--mirror' in sys.argv; sym = None
if MIRROR:
    # vertical symmetry plane from the observed surface: voxels near the zero level with good weight
    surf = g[(tsdf.abs() < 0.5) & (wsum >= 5)]; S = surf[torch.randperm(len(surf), device=dev)[:6000]]
    c0 = S.mean(0); best = (1e9, 0, 0)
    for th in torch.arange(0, 180, 0.5, device=dev):
        n = torch.stack([torch.cos(torch.deg2rad(th)), torch.zeros((), device=dev), torch.sin(torch.deg2rad(th))])
        for off in torch.arange(-0.06, 0.0601, 0.01, device=dev):
            d = (S - c0) @ n - off; M = S - 2 * d[:, None] * n
            e = torch.cdist(M, S).min(1).values; e = e.clamp(max=0.03).mean().item()
            if e < best[0]: best = (e, th.item(), off.item())
    th = best[1]; n = torch.tensor([np.cos(np.radians(th)), 0, np.sin(np.radians(th))], device=dev).float(); off = best[2]
    for off2 in torch.arange(off - 0.01, off + 0.0101, 0.002, device=dev):  # refine the offset
        d = (S - c0) @ n - off2; e = torch.cdist(S - 2 * d[:, None] * n, S).min(1).values.clamp(max=0.03).mean().item()
        if e < best[0]: best = (e, th, off2.item())
    off = best[2]; sym = {'normal': n.tolist(), 'point': (c0 + off * n).tolist(), 'mean_mirror_error_cm': best[0] * 100}
    print('symmetry plane', sym)
    d = (g - c0) @ n - off; gm = g - 2 * d[:, None] * n
    gi = torch.round((gm - torch.tensor(lo, device=dev).float()) / vox).long()
    inside = ((gi >= 0) & (gi < torch.tensor(dims, device=dev))).all(1)
    flat = (gi[:, 0] * dims[1] + gi[:, 1]) * dims[2] + gi[:, 2]
    wm = torch.zeros_like(wsum); wm[inside] = wsum[flat[inside]]
    take = inside & (wm > 1.5 * wsum) & (not SAMCARVE)  # the mirror side was seen clearly better
    filled_vox = take.clone()
    tsdf[take] = tsdf[flat[take]]; col[take] = col[flat[take]]; wsum[take] = wm[take]
    print('voxels filled from the mirror side', int(take.sum()))
W = wsum.reshape(*dims).cpu().numpy()
if SAMCARVE:
    # solid fill (rule 19): observed near-surface voxels keep the TSDF; everything else comes from the image-mask hull
    hull = (carve < torch.clamp(SAMFRAC * seen, min=SAMCARVE)) & (seen >= 20)
    NEARRULE = '--nearrule' in sys.argv
    NEAR = (near >= 2) if NEARRULE else (wsum > 0)  # observed surface: the depth TSDF decides; hull and mirror only where there are no surface votes
    F = torch.where(NEAR, tsdf, torch.where(hull, -torch.ones_like(tsdf), torch.ones_like(tsdf)))
    if MIRROR:  # rule 19 fill: where the mirror side has much more evidence (surface or free-space votes), use it
        nm_ = torch.zeros_like(near); nm_[inside] = near[flat[inside]]
        if NEARRULE: tk = inside & ~NEAR & (nm_ >= 2)  # only unobserved voxels whose mirror image is an observed surface
        else:
            E = wsum + carve; Em = torch.zeros_like(E); Em[inside] = E[flat[inside]]; tk = inside & (Em > 1.5 * E + 3)
        F = torch.where(tk, F[flat.clamp(0, len(F) - 1)], F); col[tk] = col[flat[tk]]
        print('voxels taken from the mirror side (field)', int(tk.sum()))
        filled_vox = tk
    if HULLUNION:  # thin parts (legs, tubes) the TSDF cannot hold: voxels every good image mask calls product, seen by >= 30 views
        shull = (csam < torch.clamp(0.02 * seen, min=1)) & (seen >= 30)
        F = torch.where(shull & (F > 0), -0.5 * torch.ones_like(F), F)
        print('mask-hull voxels added', int((shull).sum()))
    occ = (F < 0).reshape(*dims).float()[None, None]
    # opening (radius 2 voxels = 6 mm) only decides which crumbs to drop; the surface keeps the continuous field (no terracing)
    k = int(sys.argv[sys.argv.index('--open') + 1]) if '--open' in sys.argv else 5  # opening window in voxels (5 = drops parts thinner than about 15 mm at 3 mm voxels)
    er = 1 - torch.nn.functional.max_pool3d(1 - occ, k, 1, k // 2) if k > 1 else occ; op = torch.nn.functional.max_pool3d(er, k, 1, k // 2) if k > 1 else occ
    Fv = F.reshape(*dims).clone(); Fv[(occ[0, 0] > 0) & (op[0, 0] == 0)] = 1.0
    f = Fv[None, None]
    x = torch.arange(-2, 3, device=dev).float(); gk = torch.exp(-x ** 2 / (2 * 0.8 ** 2)); gk /= gk.sum()
    for ax in range(3):
        shp = [1, 1, 1, 1, 1]; shp[2 + ax] = 5
        f = torch.nn.functional.conv3d(torch.nn.functional.pad(f, [2 if (2 - a_) == ax else 0 for a_ in range(3) for _ in (0, 1)], mode='replicate'), gk.reshape(shp))
    vol = f[0, 0].cpu().numpy()
    print('hull voxels', int(hull.sum()), 'occupied after opening', int(op.sum()))
else:
    vol = tsdf.reshape(*dims).cpu().numpy()
    vol[W == 0] = 1.0
verts, faces, _, _ = marching_cubes(vol, 0.0)
verts = verts * vox + lo
gi = np.clip(np.round((verts - lo) / vox).astype(int), 0, dims - 1)
C = col.reshape(*dims, 3).cpu().numpy()[gi[:, 0], gi[:, 1], gi[:, 2]]
tm = trimesh.Trimesh(verts, faces, process=True)
comps = tm.split(only_watertight=False)
MINF = int(sys.argv[sys.argv.index('--allcomp') + 1]) if '--allcomp' in sys.argv else 0
big = trimesh.util.concatenate([c for c in comps if len(c.faces) >= MINF]) if MINF else max(comps, key=lambda m: len(m.faces))
print('components', len(comps), 'kept faces', len(big.faces), 'of', len(tm.faces))
# colours for the kept component: nearest grid lookup again
gi = np.clip(np.round((big.vertices - lo) / vox).astype(int), 0, dims - 1); C = col.reshape(*dims, 3).cpu().numpy()[gi[:, 0], gi[:, 1], gi[:, 2]]
lin = np.where(C <= 0.04045, C / 12.92, ((C + 0.055) / 1.055) ** 2.4)
c = np.median(big.vertices, 0); big.vertices = big.vertices - [c[0], FLOOR, c[2]]
json.dump({'shift': [float(c[0]), float(FLOOR), float(c[2])]}, open(f'{R}/export_shift.json', 'w'))
big.visual = trimesh.visual.ColorVisuals(big, vertex_colors=(np.clip(lin, 0, 1) * 255).astype(np.uint8))
big.fix_normals(multibody=True); big.export(f'{R}/chair_gs.glb')
if sym: json.dump(sym, open(f'{R}/symmetry.json', 'w'))
ext = big.vertices.max(0) - big.vertices.min(0)
print(f'vertices {len(big.vertices)} faces {len(big.faces)} watertight {big.is_watertight} aabb cm {np.round(ext * 100, 1)}')
