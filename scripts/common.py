"""Test-6 recording reader (OC spike). Data read by path, never copied into the repo."""
import glob, json, os
import numpy as np
REC = glob.glob(os.path.expanduser('~/work/capture-spike-data/' + os.environ.get('OC_DATA', 'test6') + '/ProductDepthRecordings/*/*/frames'))[0]
def frames():
    out = []
    for p in sorted(glob.glob(os.path.join(REC, '*.json'))):
        stem = p[:-5]; j = json.load(open(p))
        if not j.get('depthSize'): continue
        if not os.path.exists(stem + '.depth'): continue
        out.append((int(os.path.basename(stem)), stem, j))
    return out
def load(stem, j):
    w, h = j['depthSize']
    depth = np.fromfile(stem + '.depth', dtype='<f4').reshape(h, w)
    conf = np.fromfile(stem + '.conf', dtype=np.uint8).reshape(h, w) if os.path.exists(stem + '.conf') else None
    mask = None
    if os.path.exists(stem + '.mask'):
        m = np.fromfile(stem + '.mask', dtype=np.uint8); s = int(round(len(m) ** 0.5)); mask = m.reshape(s, s)
    T = np.array(j['transform'], dtype=np.float64).reshape(4, 4).T  # column-major -> row-major camera->world
    return depth, conf, mask, T
def mask_at_depth(mask, dw, dh):
    """Mask (covers the whole image, stretched) resampled to the depth grid (nearest)."""
    mh, mw = mask.shape
    ys = ((np.arange(dh) + 0.5) * mh / dh).astype(int); xs = ((np.arange(dw) + 0.5) * mw / dw).astype(int)
    return mask[ys][:, xs] > 0
def backproject(depth, conf, T, j, keep=None, min_conf=1):
    h, w = depth.shape
    fx, fy, cx, cy = j['depthIntrinsics']
    u, v = np.meshgrid(np.arange(w) + 0.5, np.arange(h) + 0.5)
    ok = (depth > 0.2) & (depth < 4)
    if conf is not None: ok &= conf >= min_conf
    if keep is not None: ok &= keep
    d = depth[ok]; x = (u[ok] - cx) / fx * d; y = -(v[ok] - cy) / fy * d
    P = np.stack([x, y, -d, np.ones_like(d)], 1) @ T.T
    return P[:, :3]
