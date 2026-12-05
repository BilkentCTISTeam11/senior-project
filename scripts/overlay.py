import sys, cv2, numpy as np
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from common import *
fs = frames(); print('frames with depth', len(fs), 'with mask', sum(os.path.exists(s+'.mask') for _,s,_ in fs))
for i in [20, 120, 250]:
    n, stem, j = fs[i]; img = cv2.imread(stem + '.jpg'); depth, conf, mask, T = load(stem, j)
    if mask is None: continue
    m = cv2.resize(mask, (img.shape[1], img.shape[0]), interpolation=cv2.INTER_NEAREST) > 0
    img[m] = (0.5 * img[m] + [0, 0, 127]).astype(np.uint8)
    cv2.imwrite(os.path.expanduser(f'~/work/oc-spike/out/overlay_{n:05d}.jpg'), img); print('wrote', n, img.shape)
