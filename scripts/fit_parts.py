"""OC-13 part-based spike, step 1: measure a chair's parts from the fused cloud (no AI). Output: chair-frame measurements
(metres; x = width, y = up from the floor, z = depth with +z = front) and the transform from the canonical cloud frame.
Usage: fit_parts.py <run dir with fused.ply + poses.pkl> <out json>"""
import os, sys, json, pickle
import numpy as np, open3d as o3d, cv2

RUN = os.path.expanduser(sys.argv[1]); OUTF = os.path.expanduser(sys.argv[2])
po = pickle.load(open(f'{RUN}/poses.pkl', 'rb')); FLOOR = po['floor']
Q = np.asarray(o3d.io.read_point_cloud(f'{RUN}/fused.ply').points).copy()
Q[:, 1] -= FLOOR
H = np.percentile(Q[:, 1], 99.5)
# chair frame: front axis from the backrest band centroid to the seat band centroid (horizontal)
back_c = Q[(Q[:, 1] > 0.7 * H) & (Q[:, 1] < 0.95 * H)].mean(0)
seat_c = Q[(Q[:, 1] > 0.40 * H) & (Q[:, 1] < 0.50 * H)].mean(0)
f = (seat_c - back_c)[[0, 2]]; f /= np.linalg.norm(f)
# snap the axes to the footprint rectangle closest to that front
(_, _), _, ang = cv2.minAreaRect(Q[:, [0, 2]].astype(np.float32)); t = np.radians(ang)
axes = np.array([[np.cos(t), np.sin(t)], [-np.sin(t), np.cos(t)]])
k = int(np.argmax(np.abs(axes @ f))); fz = axes[k] * np.sign(axes[k] @ f); fx = np.array([fz[1], -fz[0]])
ctr = Q[:, [0, 2]].mean(0)
C = np.stack([(Q[:, [0, 2]] - ctr) @ fx, Q[:, 1], (Q[:, [0, 2]] - ctr) @ fz], 1)  # chair frame
lo, hi = 0.5, 99.5
pct = lambda a, p: float(np.percentile(a, p))
ext = lambda a: (pct(a, lo), pct(a, hi))
# centre the chair frame on its footprint
C[:, 0] -= np.mean(ext(C[:, 0])); C[:, 2] -= np.mean(ext(C[:, 2]))
W = ext(C[:, 0]); D = ext(C[:, 2])
# seat top: the height band (1 cm bins) with the most points in the front 60 % of the depth (horizontal surface)
front = C[:, 2] > D[0] + 0.4 * (D[1] - D[0])
bins = np.arange(0.25, 0.7, 0.01); cnt = np.histogram(C[front, 1], bins)[0]
seat_top = float(bins[np.argmax(cnt)] + 0.01)
seat_pts = C[front & (C[:, 1] > seat_top - 0.12) & (C[:, 1] < seat_top + 0.02)]
seat_w = ext(seat_pts[:, 0]); seat_front = pct(seat_pts[:, 2], hi)
# seat bottom: below the top, where the cross-section width drops (legs only) - scan down in 1 cm steps
def width_at(y0, y1, mask=None):
    m = (C[:, 1] > y0) & (C[:, 1] < y1)
    if mask is not None: m &= mask
    return (pct(C[m, 0], 98) - pct(C[m, 0], 2)) if m.sum() > 50 else 0.0, int(m.sum())
seat_bottom = seat_top - 0.04
full_w = seat_w[1] - seat_w[0]
for y in np.arange(seat_top - 0.04, seat_top - 0.25, -0.01):
    # fraction of the footprint covered in this slice (a slab covers it; four legs do not)
    m = (C[:, 1] > y - 0.01) & (C[:, 1] < y)
    if m.sum() < 30: break
    occ = np.histogram2d(C[m, 0], C[m, 2], bins=[np.arange(W[0], W[1], 0.03), np.arange(D[0], D[1], 0.03)])[0] > 0
    if occ.mean() < 0.35: seat_bottom = float(y); break
# backrest: points above the seat top + 4 cm
B = C[C[:, 1] > seat_top + 0.04]
back = {}
if len(B) > 200:
    yb = np.linspace(seat_top + 0.04, pct(B[:, 1], hi), 6)
    rows = []
    for a, b in zip(yb, yb[1:]):
        s = B[(B[:, 1] >= a) & (B[:, 1] < b)]
        if len(s) < 40: continue
        rows.append({'y': float((a + b) / 2), 'x0': pct(s[:, 0], 1), 'x1': pct(s[:, 0], 99), 'z_back': pct(s[:, 2], 1), 'z_front': pct(s[:, 2], 99)})
    ys = np.array([r['y'] for r in rows]); zc = np.array([(r['z_back'] + r['z_front']) / 2 for r in rows])
    lean = float(np.degrees(np.arctan(np.polyfit(ys, zc, 1)[0]))) if len(rows) > 2 else 0.0
    back = {'rows': rows, 'top': pct(B[:, 1], hi), 'lean_deg_toward_front_positive': lean,
            'thickness_median': float(np.median([r['z_front'] - r['z_back'] for r in rows]))}
# legs: points below the seat bottom - 2 cm, clustered on the floor plane into 4
L = C[(C[:, 1] > 0.02) & (C[:, 1] < seat_bottom - 0.02)]
legs = []
if len(L) > 100:
    # quadrant split around the footprint centre (robust for four-legged chairs; a stool or a pedestal shows up as one blob)
    for sx in (-1, 1):
        for sz in (-1, 1):
            s = L[(np.sign(L[:, 0]) == sx) & (np.sign(L[:, 2]) == sz)]
            if len(s) < 30: continue
            prof = []
            for y in np.arange(0.02, seat_bottom - 0.02, 0.03):
                t_ = s[(s[:, 1] >= y) & (s[:, 1] < y + 0.03)]
                if len(t_) < 8: prof.append({'y': float(y + 0.015), 'cx': None, 'cz': None, 'r': None}); continue
                cx, cz = np.median(t_[:, 0]), np.median(t_[:, 2])
                r = float(np.percentile(np.hypot(t_[:, 0] - cx, t_[:, 2] - cz), 80))
                prof.append({'y': float(y + 0.015), 'cx': float(cx), 'cz': float(cz), 'r': r})
            legs.append({'quadrant': {'x': sx, 'z': sz}, 'name': ('front' if sz > 0 else 'rear') + '_' + ('right' if sx > 0 else 'left'),
                         'points': int(len(s)), 'profile': prof})
out = {'units': 'm', 'frame': 'x width, y up from floor, z depth (+z front), centred on the footprint',
       'overall': {'width': W[1] - W[0], 'depth': D[1] - D[0], 'height': pct(C[:, 1], hi)},
       'seat': {'top': seat_top, 'bottom_estimate': seat_bottom, 'x0': seat_w[0], 'x1': seat_w[1], 'z_front': seat_front},
       'backrest': back, 'legs': legs, 'point_count': int(len(C))}
json.dump(out, open(OUTF, 'w'), indent=1)
np.save(OUTF.replace('.json', '_cloud.npy'), C.astype(np.float32))
print(json.dumps({'overall': out['overall'], 'seat': out['seat'], 'back_top': back.get('top'), 'lean': back.get('lean_deg_toward_front_positive'),
                  'back_thick': back.get('thickness_median'), 'legs': [(l['name'], l['points']) for l in legs]}, indent=0))
