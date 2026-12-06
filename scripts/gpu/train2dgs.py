"""OC-13 GPU spike, step 1: our own small 2DGS trainer on gsplat (Apache-2.0) in the canonical object frame.
Losses per trimap: sure product -> RGB over a random background + alpha -> 1; sure background -> alpha -> 0;
band -> RGB over a random background only (no alpha term, LiDAR does not set the edge). 2DGS normal-consistency and
distortion terms after warm-up. Learnable per-view pose delta (yaw about the object centre, floor shift) for train views.
Usage: train2dgs.py <bundle dir> <out dir> [--iters 7000] [--no-pose] [--band obs]"""
import os, sys, json, math, time
import numpy as np, torch, torch.nn.functional as F, cv2
from scipy.spatial import cKDTree
from gsplat import rasterization_2dgs
from gsplat.strategy import DefaultStrategy

B, OUT = sys.argv[1], sys.argv[2]; os.makedirs(OUT, exist_ok=True)
arg = lambda k, d: type(d)(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
ITERS = arg('--iters', 7000); SAM = '--sam' in sys.argv; DEPTH_W = arg('--depth', 0.0); POSE = '--no-pose' not in sys.argv; BAND = arg('--band', 'rand'); SEED = arg('--seed', 0); DIST = arg('--dist', 0.0); NCW = arg('--nc', 0.05); POSE6 = '--pose6' in sys.argv
DBG = os.environ.get('DBG', '').split(','); torch.manual_seed(SEED); np.random.seed(SEED)
dev = 'cuda'
bun = json.load(open(f'{B}/bundle.json')); views = bun['views']; FLOOR = bun['floor']
imgs, tris, lids = [], [], []
for v in views:
    imgs.append(torch.tensor(cv2.imread(f"{B}/views/{v['name']}.jpg")[..., ::-1].copy(), device=dev).float() / 255)
    t = cv2.imread(f"{B}/views/{v['name']}_tri.png", 0)
    if SAM:
        m = cv2.imread(f"{B}/views/{v['name']}_sam.png", 0) > 0
        ring = cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((5, 5), np.uint8)) > 0
        t = np.where(m, 1, np.where(t == 1, 3, 0)).astype(np.uint8); t[ring] = 3
    tris.append(torch.tensor(t, device=dev))
    lp = f"{B}/views/{v['name']}_lidar.npy"
    if DEPTH_W > 0 and os.path.exists(lp):
        core = cv2.erode((t == 1).astype(np.uint8), np.ones((9, 9), np.uint8)) > 0  # away from edges: thin parts stay image-driven
        lids.append(torch.tensor(np.where(core, np.load(lp).astype(np.float32), 0), device=dev))
    else: lids.append(None)
W2C = torch.tensor([v['w2c'] for v in views], device=dev, dtype=torch.float32)
KS = torch.tensor([v['K'] for v in views], device=dev, dtype=torch.float32)
BAD = set()
if SAM:
    st = {r['name']: r for r in json.load(open(f'{B}/sam_stats.json'))}
    BAD = {n for n, r in st.items() if r['score'] < 0.6 or r['in_sure_bg'] > 0.01}
    print('views dropped for bad masks:', sorted(BAD))
train = [i for i, v in enumerate(views) if v['split'] == 'train' and v['name'] not in BAD]; test = [i for i, v in enumerate(views) if v['split'] == 'test' and v['name'] not in BAD]
wts = np.array([4.0 if views[i]['name'].startswith('still') else 1.0 for i in train]); wts /= wts.sum()

# ---- init from the fused cloud ----
P = np.load(f'{B}/init_points.npy'); P = P[np.random.permutation(len(P))[:150000]]
d, _ = cKDTree(P).query(P, k=4); s0 = np.log(np.clip(d[:, 1:].mean(1), 1e-4, 0.02))
CTR = torch.tensor(np.median(P, 0), device=dev, dtype=torch.float32)
N = len(P)
params = torch.nn.ParameterDict({
    'means': torch.nn.Parameter(torch.tensor(P, device=dev)),
    'scales': torch.nn.Parameter(torch.tensor(np.repeat(s0[:, None], 3, 1), device=dev, dtype=torch.float32)),
    'quats': torch.nn.Parameter(F.normalize(torch.randn(N, 4, device=dev), dim=-1)),
    'opacities': torch.nn.Parameter(torch.logit(torch.full((N,), 0.5, device=dev))),
    'sh0': torch.nn.Parameter(torch.zeros(N, 1, 3, device=dev)),
    'shN': torch.nn.Parameter(torch.zeros(N, 15, 3, device=dev))})
lrs = {'means': 1.6e-4, 'scales': 5e-3, 'quats': 1e-3, 'opacities': 5e-2, 'sh0': 2.5e-3, 'shN': 2.5e-3 / 20}
opts = {k: torch.optim.Adam([{'params': params[k], 'lr': lrs[k], 'name': k}], eps=1e-15) for k in params}
sched = torch.optim.lr_scheduler.ExponentialLR(opts['means'], gamma=0.01 ** (1 / ITERS))
strategy = DefaultStrategy(key_for_gradient='gradient_2dgs', refine_stop_iter=int(ITERS * 0.7), reset_every=3000, prune_scale3d=0.05)
state = strategy.initialize_state(scene_scale=1.0)
dpose = torch.nn.Parameter(torch.zeros(len(views), 6 if POSE6 else 3, device=dev))  # yaw, tx, tz (+ pitch, roll, ty with --pose6)
popt = torch.optim.Adam([dpose], lr=2e-4)


def viewmat(i):
    if not POSE: return W2C[i]
    y, tx, tz = dpose[i, 0], dpose[i, 1], dpose[i, 2]
    z, o = torch.zeros((), device=dev), torch.ones((), device=dev)
    if POSE6:  # small rotation as axis-angle (x = pitch, y = yaw, z = roll) about the object centre, plus a full shift
        w = torch.stack([dpose[i, 3], y, dpose[i, 4]]); th = w.norm() + 1e-12; k = w / th
        Kx = torch.stack([torch.stack([z, -k[2], k[1]]), torch.stack([k[2], z, -k[0]]), torch.stack([-k[1], k[0], z])])
        R = torch.eye(3, device=dev) + torch.sin(th) * Kx + (1 - torch.cos(th)) * (Kx @ Kx); t = torch.stack([tx, dpose[i, 5], tz])
    else:
        c, s = torch.cos(y), torch.sin(y)
        R = torch.stack([torch.stack([c, z, s]), torch.stack([z, o, z]), torch.stack([-s, z, c])]); t = torch.stack([tx, z, tz])
    M = torch.eye(4, device=dev); M = M.clone(); M[:3, :3] = R; M[:3, 3] = CTR - R @ CTR + t
    return W2C[i] @ M  # object correction applied in the canonical frame


def render(i, bg=None):
    v = views[i]
    out = rasterization_2dgs(params['means'], F.normalize(params['quats'], dim=-1), torch.exp(params['scales']), torch.sigmoid(params['opacities']),
                             torch.cat([params['sh0'], params['shN']], 1), viewmat(i)[None], KS[i][None], v['w'], v['h'], sh_degree=sh_deg,
                             render_mode='RGB+ED', distloss=True, backgrounds=bg)
    return out


def ssim(a, b):
    a, b = a.permute(2, 0, 1)[None], b.permute(2, 0, 1)[None]
    mu_a, mu_b = F.avg_pool2d(a, 11, 1, 5), F.avg_pool2d(b, 11, 1, 5)
    sa = F.avg_pool2d(a * a, 11, 1, 5) - mu_a ** 2; sb = F.avg_pool2d(b * b, 11, 1, 5) - mu_b ** 2; sab = F.avg_pool2d(a * b, 11, 1, 5) - mu_a * mu_b
    return (((2 * mu_a * mu_b + 1e-4) * (2 * sab + 9e-4)) / ((mu_a ** 2 + mu_b ** 2 + 1e-4) * (sa + sb + 9e-4))).mean(1)[0]


t0 = time.time(); sh_deg = 0
for it in range(ITERS):
    sh_deg = min(3, it // 1000)
    i = int(np.random.choice(train, p=wts)); gt = imgs[i]; tri = tris[i]
    bg = torch.rand(1, 3, device=dev)
    rc, ra, rn, sn, rd, rm, info = render(i, bg)
    rgb, alpha = rc[0, ..., :3], ra[0, ..., 0]
    strategy.step_pre_backward(params, opts, state, it, info)
    prod, back, band = tri == 1, tri == 0, tri == 2
    gt_bg = gt * 1.0
    if BAND == 'obs':  # band: observed pixel as background (colour consistency only)
        rgb_band = rgb + (1 - alpha[..., None]) * (gt - bg[0])
    else:
        rgb_band = rgb
    target = torch.where(prod[..., None] | band[..., None], gt, bg[0].expand_as(gt))
    pred = torch.where(band[..., None], rgb_band, rgb)
    l1 = (pred - target).abs().mean(-1)
    m_rgb = (prod | band | back).float()  # label 3 (ignore) is in none of them
    loss = (l1 * m_rgb).sum() / m_rgb.sum()
    if 'ssim' in DBG: loss = 0.8 * loss + 0.2 * ((1 - ssim(pred, target)) * m_rgb).sum() / m_rgb.sum()
    if 'noalpha' not in DBG: loss = loss + 0.5 * (1 - alpha[prod]).mean() + 0.5 * alpha[back].mean()
    if it > 2000:
        nc = (1 - (rn[0] * sn[0]).sum(-1)) * alpha.detach()
        loss = loss + NCW * nc[prod | band].mean()
    if it > 3000 and DIST > 0: loss = loss + DIST * rd[0, ..., 0][prod | band].mean()
    if DEPTH_W > 0 and lids[i] is not None:
        ld = lids[i]; ed = rc[0, ..., 3]; ok = (ld > 0) & ((ed - ld).abs() < 0.08)
        if ok.any(): loss = loss + DEPTH_W * (ed[ok] - ld[ok]).abs().mean()
    loss.backward()
    if POSE and it > 1000: popt.step()
    popt.zero_grad()
    for o in opts.values(): o.step(); o.zero_grad(set_to_none=True)
    sched.step()
    if 'nostrat' not in DBG: strategy.step_post_backward(params, opts, state, it, info, packed=False)
    with torch.no_grad():  # nothing below the floor
        if 'noclamp' not in DBG: params['means'][:, 1].clamp_(min=FLOOR)
    if it % 500 == 0 or it == ITERS - 1:
        print(f'it {it} loss {loss.item():.4f} n {len(params["means"])} {time.time() - t0:.0f}s', flush=True)

# ---- evaluation on held-out views (no pose delta: they were never trained) ----
@torch.no_grad()
def evaluate(ids):
    res = []
    for i in ids:
        dp = dpose[i].clone(); dpose.data[i] = 0
        rc, ra, *_ = render(i, torch.zeros(1, 3, device=dev)); dpose.data[i] = dp
        rgb, a = rc[0, ..., :3], ra[0, ..., 0]; tri = tris[i]; gt = imgs[i]
        m = tri == 1
        mse = ((rgb[m] - gt[m]) ** 2).mean().item(); psnr = -10 * math.log10(max(mse, 1e-10))
        sil = (tri == 1) if SAM else (tri >= 1); pa = a > 0.5
        res.append({'name': views[i]['name'], 'psnr_sure_product': psnr, 'alpha_in_sure_bg': a[tri == 0].mean().item(),
                    'iou_vs_cloud_silhouette': (pa & sil).sum().item() / max(1, (pa | sil).sum().item()), 'band_alpha_gt_half': (a[tri == 2] > 0.5).float().mean().item()})
        if views[i]['name'] in ('still4', 'rec100', 'rec404') or len(res) <= 3:
            comp = (rgb + (1 - a[..., None]) * 0.6).clamp(0, 1)
            cv2.imwrite(f"{OUT}/heldout_{views[i]['name']}.jpg", cv2.rotate((torch.cat([gt, comp], 1).cpu().numpy()[..., ::-1] * 255).astype(np.uint8), cv2.ROTATE_90_CLOCKWISE))
    return res
ev = evaluate(test)
summ = {k: float(np.mean([r[k] for r in ev])) for k in ('psnr_sure_product', 'alpha_in_sure_bg', 'iou_vs_cloud_silhouette', 'band_alpha_gt_half')}
dp = dpose.detach().cpu().numpy()[train]
summ['pose_delta_deg_median'] = float(np.median(np.abs(np.degrees(dp[:, 0])))); summ['pose_delta_deg_max'] = float(np.abs(np.degrees(dp[:, 0])).max())
summ['pose_shift_cm_median'] = float(np.median(np.hypot(dp[:, 1], dp[:, 2])) * 100); summ['pose_shift_cm_max'] = float(np.hypot(dp[:, 1], dp[:, 2]).max() * 100)
summ['gaussians'] = len(params['means']); summ['seconds'] = time.time() - t0; summ['iters'] = ITERS; summ['pose_opt'] = POSE; summ['band'] = BAND
print(json.dumps(summ, indent=1))
json.dump({'summary': summ, 'heldout': ev}, open(f'{OUT}/eval.json', 'w'), indent=1)

# ---- depth + alpha for every view (refined poses for train views) for TSDF fusion in the Open3D venv ----
with torch.no_grad():
    dump = {}
    for i, v in enumerate(views):
        rc, ra, rn, sn, rd, rm, _ = render(i, torch.zeros(1, 3, device=dev))
        dump[v['name']] = (rm[0, ..., 0].cpu().numpy().astype(np.float32), ra[0, ..., 0].cpu().numpy().astype(np.float16),
                           (rc[0, ..., :3].clamp(0, 1).cpu().numpy() * 255).astype(np.uint8), viewmat(i).cpu().numpy())
    np.savez_compressed(f'{OUT}/renders.npz', **{f'{k}__{j}': x for k, t in dump.items() for j, x in zip(('depth', 'alpha', 'rgb', 'w2c'), t)})
    torch.save({k: p.detach().cpu() for k, p in params.items()}, f'{OUT}/gaussians.pt')
print('wrote', OUT)
