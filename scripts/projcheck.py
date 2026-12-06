import os, sys, json, glob, pickle; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np, open3d as o3d, cv2
from common import frames
RUN = os.path.expanduser(sys.argv[1]); CAP = glob.glob(os.path.expanduser('~/work/capture-spike-data/' + os.environ.get('OC_DATA', 'test6') + '/ProductDepth/*/*'))[0]
from texture_lib import M_of
po = pickle.load(open(f'{RUN}/poses.pkl', 'rb')); piv = po['piv']; pose_by = {int(n): v for n, v in zip(po['idx'], po['V'])}
rec = {n: (s, j) for n, s, j in frames()}; tracked = sorted(pose_by)
Q = np.asarray(o3d.io.read_point_cloud(f'{RUN}/fused.ply').points)[::20]
man = json.load(open(f'{CAP}/manifest.json'))
for f in man['frames'][:5]:
    n = min(tracked, key=lambda k: abs(rec[k][1]['t'] - f['timestamp']))
    T = np.array(f['transform']).reshape(4, 4).T; C = M_of(*pose_by[n], piv) @ T
    pc = (Q - C[:3, 3]) @ C[:3, :3]; z = -pc[:, 2]; fx, fy, cx, cy = f['intrinsics']
    u = fx * pc[:, 0] / z + cx; v = -fy * pc[:, 1] / z + cy
    img = cv2.imread(f"{CAP}/{f['image']['file']}")
    for a, b in zip(u.astype(int), v.astype(int)):
        if 0 <= a < img.shape[1] and 0 <= b < img.shape[0]: cv2.circle(img, (a, b), 6, (0, 0, 255), -1)
    inside = ((u >= 0) & (u < img.shape[1]) & (v >= 0) & (v < img.shape[0]) & (z > 0)).mean()
    print(f['index'], 'rec', n, 'dt', round(rec[n][1]['t'] - f['timestamp'], 2), 'inside', round(inside, 2))
    cv2.imwrite(f"{RUN}/proj_{f['index']}.jpg", cv2.resize(img, (806, 605)))
