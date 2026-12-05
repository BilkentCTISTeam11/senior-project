"""Per frame: ROI points; keep the DBSCAN clusters that contain mask seeds (legs join through the seat)."""
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from common import *
import open3d as o3d
fs = frames()
boxes = [j['box'] for _, _, j in fs if j.get('box')]
C = np.median([b['centre'] for b in boxes], 0); FLOOR = float(np.median([b['floorY'] for b in boxes]))
def roi_mask(P, R=0.6):
    d = np.hypot(P[:, 0] - C[0], P[:, 2] - C[2])
    return (d < R) & (P[:, 1] > FLOOR + 0.015) & (P[:, 1] < FLOOR + 1.25)
MARGIN = float(os.environ.get('OC_MARGIN', '0.12'))
def product_points(stem, j, min_conf=1):
    depth, conf, mask, T = load(stem, j)
    P = backproject(depth, conf, T, j, min_conf=min_conf)
    P = P[roi_mask(P)]
    if mask is None or len(P) < 50: return None
    h, w = depth.shape; keep = mask_at_depth(mask, w, h)
    S = backproject(depth, conf, T, j, keep=keep, min_conf=min_conf); S = S[roi_mask(S)]
    if len(S) < 30: return None
    pc = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(P)).voxel_down_sample(0.008)
    lab = np.array(pc.cluster_dbscan(eps=0.035, min_points=4))
    Q = np.asarray(pc.points)
    seedpc = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(Q))
    tree = o3d.geometry.KDTreeFlann(seedpc)
    hits = {}
    for s in S[:: max(1, len(S) // 400)]:
        k, idx, _ = tree.search_knn_vector_3d(s, 1)
        if k and lab[idx[0]] >= 0: hits[lab[idx[0]]] = hits.get(lab[idx[0]], 0) + 1
    good = [l for l, cnt in hits.items() if cnt >= 5]
    if not good: return None
    Q = Q[np.isin(lab, good)]
    b = j.get('box')
    if b:  # the frame's live box, grown by MARGIN on the floor, as a hard gate (walls and doors behind)
        cx, _, cz = b['centre']; yaw = b['yaw']; ca, sa = np.cos(yaw), np.sin(yaw)
        dx, dz = Q[:, 0] - cx, Q[:, 2] - cz
        u = ca * dx - sa * dz; v = sa * dx + ca * dz
        hw = b['size']['width'] / 2 + MARGIN; hd = b['size']['depth'] / 2 + MARGIN
        ok = ((np.abs(u) < hw) & (np.abs(v) < hd)) | ((np.abs(u) < hd) & (np.abs(v) < hw))
        ok &= Q[:, 1] < b['floorY'] + b['size']['height'] + 0.08
        Q = Q[ok]
    return Q
if __name__ == '__main__':
    import cv2
    OUT = os.path.expanduser('~/work/oc-spike/out')
    for i in (20, 120, 250):
        n, stem, j = fs[i]; P = product_points(stem, j)
        if P is None: print(n, 'none'); continue
        xz = P[:, [0, 2]].astype(np.float32); (_, _), (a, b), ang = cv2.minAreaRect(xz)
        print(n, len(P), 'footprint', round(min(a, b) * 100, 1), round(max(a, b) * 100, 1), 'height', round((P[:, 1].max() - FLOOR) * 100, 1))
