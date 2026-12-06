"""Rasterize the fused cloud through gsplat with the bundle cameras and overlay it on the images (pose/flip/intrinsics check)."""
import sys, json, numpy as np, torch, cv2
from gsplat import rasterization
B = sys.argv[1]; bun = json.load(open(f'{B}/bundle.json')); names = sys.argv[2:]
P = torch.tensor(np.load(f'{B}/init_points.npy'), device='cuda')
N = len(P); q = torch.zeros(N, 4, device='cuda'); q[:, 0] = 1
for v in bun['views']:
    if v['name'] not in names: continue
    img = cv2.imread(f"{B}/views/{v['name']}.jpg")
    s = torch.full((N, 3), 0.003 * (1 if v['w'] < 1000 else 0.6), device='cuda')
    r, a, _ = rasterization(P, q, s, torch.ones(N, device='cuda'), torch.tensor([[1., 0, 0]], device='cuda').expand(N, 3),
                            torch.tensor(v['w2c'], device='cuda', dtype=torch.float32)[None], torch.tensor(v['K'], device='cuda', dtype=torch.float32)[None], v['w'], v['h'])
    al = a[0, ..., 0].cpu().numpy()[..., None]
    ov = (img * (1 - 0.55 * al) + np.array([0, 0, 255]) * 0.55 * al).astype(np.uint8)
    tri = cv2.imread(f"{B}/views/{v['name']}_tri.png", 0)
    ov[cv2.morphologyEx((tri == 1).astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((3, 3))) > 0] = (0, 255, 0)
    cv2.imwrite(f"{B}/../check_{v['name']}.jpg", cv2.rotate(ov, cv2.ROTATE_90_CLOCKWISE))
print('ok')
