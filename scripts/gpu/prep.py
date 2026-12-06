"""OC-13 GPU spike, step 0 (Open3D venv): training bundle for a splat trainer in the canonical (object) frame.
Per view: OpenCV world-to-camera 4x4, K for the image actually saved, the image, and a trimap from projecting the fused
cloud (1 = sure product: eroded silhouette, 0 = sure background: outside a wide dilation, 2 = band: photometric only).
The trimap only gates the losses; LiDAR does not set the edges. Usage: prep.py <run dir> <out dir>"""
import os, sys, json, glob, pickle
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import numpy as np, open3d as o3d, cv2
from common import frames, load
from texture_lib import M_of

RUN, OUT = (os.path.expanduser(a) for a in sys.argv[1:3]); os.makedirs(f'{OUT}/views', exist_ok=True)
CAP = glob.glob(os.path.expanduser('~/work/capture-spike-data/' + os.environ.get('OC_DATA', 'test6') + '/ProductDepth/*/*'))[0]
po = pickle.load(open(f'{RUN}/poses.pkl', 'rb')); piv, FLOOR = po['piv'], po['floor']
pose_by = {int(n): v for n, v in zip(po['idx'], po['V'])}
rec = {n: (stem, j) for n, stem, j in frames()}; tracked = sorted(pose_by)
P = np.asarray(o3d.io.read_point_cloud(f'{RUN}/fused.ply').points)
FLIP = np.diag([1., -1., -1., 1.])  # ARKit camera (y up, looks -z) -> OpenCV camera (y down, looks +z)
STILL_PX = 1600


def trimap(w2c, K, w, h, px):
    pc = P @ w2c[:3, :3].T + w2c[:3, 3]; z = pc[:, 2]; ok = z > 0.1
    u = K[0, 0] * pc[ok, 0] / z[ok] + K[0, 2]; v = K[1, 1] * pc[ok, 1] / z[ok] + K[1, 2]
    m = np.zeros((h, w), np.uint8); ii = (u >= 0) & (u < w) & (v >= 0) & (v < h)
    m[v[ii].astype(int), u[ii].astype(int)] = 255
    k = lambda r: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    sil = cv2.morphologyEx(m, cv2.MORPH_CLOSE, k(max(2, px)))
    sure = cv2.erode(sil, k(max(2, 2 * px))) > 0; maybe = cv2.dilate(sil, k(6 * px)) > 0
    t = np.where(sure, 1, np.where(maybe, 2, 0)).astype(np.uint8)
    return t


views = []
def add(name, C, intr, img, scale, px, split, dep=None):
    w2c = np.linalg.inv(C @ FLIP)
    K = np.array([[intr[0] * scale, 0, intr[2] * scale], [0, intr[1] * scale, intr[3] * scale], [0, 0, 1]])
    if scale != 1: img = cv2.resize(img, (round(img.shape[1] * scale), round(img.shape[0] * scale)), interpolation=cv2.INTER_AREA)
    h, w = img.shape[:2]; tm = trimap(w2c, K, w, h, px)
    cv2.imwrite(f'{OUT}/views/{name}.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, 95]); cv2.imwrite(f'{OUT}/views/{name}_tri.png', tm)
    if dep is not None:  # LiDAR depth (confidence 2 only) resampled to the saved image, 0 = none
        d, cf = dep; d = np.where(cf >= 2, d, 0).astype(np.float32)
        np.save(f'{OUT}/views/{name}_lidar.npy', cv2.resize(d, (w, h), interpolation=cv2.INTER_NEAREST).astype(np.float16))
    views.append({'name': name, 'w2c': w2c.tolist(), 'K': K.tolist(), 'w': w, 'h': h, 'split': split, 'lidar': dep is not None})

man = json.load(open(f'{CAP}/manifest.json'))
for f in man['frames']:
    t = f['timestamp']; n = min(tracked, key=lambda k: abs(rec[k][1]['t'] - t))
    # a still borrows the object pose of a tracked frame only from the same ARKit session (segment) and within 2 s;
    # otherwise its pose is unknown and it is left out (test 7: stills of a segment with no recorder frames)
    seg_ok = rec[n][1].get('signals', {}).get('segment', f.get('segment')) == f.get('segment')
    if abs(rec[n][1]['t'] - t) > 2.0 or not seg_ok:
        print(f"still{f['index']}: no tracked frame of its segment within 2 s (nearest {rec[n][1]['t'] - t:+.1f} s), left out"); continue
    T = np.array(f['transform']).reshape(4, 4).T; img = cv2.imread(f"{CAP}/{f['image']['file']}")
    dw, dh = f['depth']['width'], f['depth']['height']
    dep = (np.fromfile(f"{CAP}/{f['depth']['file']}", '<f4').reshape(dh, dw), np.fromfile(f"{CAP}/{f['confidence']['file']}", np.uint8).reshape(dh, dw))
    add(f"still{f['index']}", M_of(*pose_by[n], piv) @ T, f['intrinsics'], img, STILL_PX / img.shape[1], 6, 'test' if f['index'] == 4 else 'train', dep)
for i, n in enumerate(tracked):
    stem, j = rec[n]
    if not os.path.exists(stem + '.jpg'): continue
    T = np.array(j['transform']).reshape(4, 4).T
    dep, conf, _, _ = load(stem, j)
    add(f'rec{n}', M_of(*pose_by[n], piv) @ T, j['intrinsics'], cv2.imread(stem + '.jpg'), 1.0, 2, 'test' if i % 8 == 4 else 'train', (dep, conf) if conf is not None else None)
# init cloud: the fused product cloud (canonical frame, floor y = FLOOR) with colours left grey
np.save(f'{OUT}/init_points.npy', P.astype(np.float32))
json.dump({'run': RUN, 'floor': float(FLOOR), 'views': views}, open(f'{OUT}/bundle.json', 'w'))
print(len(views), 'views,', sum(v['split'] == 'test' for v in views), 'held out; init points', len(P))
