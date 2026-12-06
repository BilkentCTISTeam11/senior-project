"""OC-13 GPU spike: product masks from the images with SAM 2.1 large (Apache-2.0, local). Prompts per view come from the
cloud trimap only as hints: box of the trimap product region, positive points spread over the sure product, negative points
spread over the sure background near the box. Output: <bundle>/views/<name>_sam.png (0/255). Usage: sam_masks.py <bundle dir>"""
import sys, json, numpy as np, torch, cv2
from sam2.build_sam import build_sam2
from sam2.sam2_image_predictor import SAM2ImagePredictor
B = sys.argv[1]; bun = json.load(open(f'{B}/bundle.json'))
EXT = '/home/ulas/work/oc-spike-ext'
pred = SAM2ImagePredictor(build_sam2('configs/sam2.1/sam2.1_hiera_l.yaml', f'{EXT}/ckpt/sam2.1_hiera_large.pt', device='cuda'))


def fps(pts, k, rng):
    if len(pts) <= k: return pts
    out = [pts[rng.integers(len(pts))]]; d = np.full(len(pts), np.inf)
    for _ in range(k - 1):
        d = np.minimum(d, ((pts - out[-1]) ** 2).sum(1)); out.append(pts[np.argmax(d)])
    return np.array(out)


rng = np.random.default_rng(0); stats = []
for v in bun['views']:
    n = v['name']; img = cv2.imread(f'{B}/views/{n}.jpg')[..., ::-1].copy(); tri = cv2.imread(f'{B}/views/{n}_tri.png', 0)
    ys, xs = np.nonzero(tri >= 1)
    if len(xs) == 0: continue
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max(); w, h = x1 - x0, y1 - y0
    box = np.array([max(0, x0 - 0.03 * w), max(0, y0 - 0.03 * h), min(tri.shape[1] - 1, x1 + 0.03 * w), min(tri.shape[0] - 1, y1 + 0.03 * h)])
    sy, sx = np.nonzero(tri == 1); pos = fps(np.stack([sx, sy], 1), 12, rng)
    by, bx = np.nonzero(tri == 0); near = (bx > x0 - 0.15 * w) & (bx < x1 + 0.15 * w) & (by > y0 - 0.15 * h) & (by < y1 + 0.15 * h)
    neg = fps(np.stack([bx[near], by[near]], 1), 8, rng) if near.any() else np.zeros((0, 2))
    pts = np.concatenate([pos, neg]).astype(np.float32); lab = np.concatenate([np.ones(len(pos)), np.zeros(len(neg))]).astype(np.int32)
    with torch.inference_mode(), torch.autocast('cuda', dtype=torch.bfloat16):
        pred.set_image(img)
        m, sc, _ = pred.predict(point_coords=pts, point_labels=lab, box=box[None], multimask_output=False)
    m = (m[0] > 0).astype(np.uint8)
    # keep components that touch the sure product (drops stray blobs such as a foot at the frame edge)
    k, lbl = cv2.connectedComponents(m); keep = np.zeros_like(m)
    for c in range(1, k):
        if ((lbl == c) & (tri == 1)).any(): keep[lbl == c] = 1
    cv2.imwrite(f'{B}/views/{n}_sam.png', keep * 255)
    sil = tri >= 1
    stats.append({'name': n, 'score': float(sc[0]), 'area_vs_cloud_sil': float(keep.sum() / max(1, sil.sum())),
                  'sure_covered': float(keep[tri == 1].mean()), 'in_sure_bg': float(keep[tri == 0].mean())})
json.dump(stats, open(f'{B}/sam_stats.json', 'w'), indent=0)
a = np.array([[s['score'], s['area_vs_cloud_sil'], s['sure_covered'], s['in_sure_bg']] for s in stats])
print(len(stats), 'masks; median score %.3f, area vs cloud silhouette %.2f, sure-product covered %.3f (min %.3f), in sure bg %.4f (max %.4f)' % (
    np.median(a[:, 0]), np.median(a[:, 1]), np.median(a[:, 2]), a[:, 2].min(), np.median(a[:, 3]), a[:, 3].max()))
for s in sorted(stats, key=lambda s: s['sure_covered'])[:5]: print('worst', s)
