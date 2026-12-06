"""Independent check of the tracked yaw: camera azimuth in the chair's frame at each still vs the AI's face label."""
import os, sys, json, glob, pickle, numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from common import frames
OUT = os.path.expanduser('~/work/oc-spike/out')
d = pickle.load(open(f'{OUT}/track2.pkl', 'rb')); piv = d['piv']; fl = d['floor']
yaw_by = dict(d['used2'])
rec = [(n, j['t']) for n, _, j in frames()]
# chair front in canonical: from the backrest band centroid to the seat band centroid (horizontal)
Q = np.vstack(d['clouds2']); h = Q[:, 1] - fl
back = Q[(h > 0.7) & (h < 0.95)].mean(0); seat = Q[(h > 0.42) & (h < 0.5)].mean(0)
front = (seat - back)[[0, 2]]; front /= np.linalg.norm(front)
m = json.load(open(glob.glob(os.path.expanduser('~/work/capture-spike-data/' + os.environ.get('OC_DATA', 'test6') + '/ProductDepth/*/*/manifest.json'))[0]))
def canon(p, yaw):
    c, s = np.cos(yaw), np.sin(yaw); x, z = p[0] - piv[0], p[2] - piv[2]
    return np.array([c * x + s * z, -s * x + c * z])
print('still  t      rec  trackedYaw  camAz(vs front, +=chair-left?)  AI face')
for f in m['frames']:
    t = f['timestamp']; n = min((r for r in rec if r[0] in yaw_by), key=lambda r: abs(r[1] - t))
    T = np.array(f['transform']).reshape(4, 4).T; cam = T[:3, 3]
    v = canon(cam, np.radians(yaw_by[n[0]])); v /= np.linalg.norm(v)
    az = np.degrees(np.arctan2(front[0] * v[1] - front[1] * v[0], front @ v))
    el = np.degrees(np.arctan2(cam[1] - (fl + 0.5), np.hypot(*(cam[[0, 2]] - piv[[0, 2]]))))
    print(f"{f['index']:5d} {t - m['frames'][0]['timestamp']:5.0f}s {n[0]:5d} {yaw_by[n[0]]:9.1f}  az {az:7.1f}  elev {el:5.1f}   {f.get('face')}")
