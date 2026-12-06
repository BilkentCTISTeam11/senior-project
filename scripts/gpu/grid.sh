#!/bin/bash
# render a run's mesh from 4 sides in Blender and stack it over the held-out splat renders
R=$1; BL=~/work/oc-test-tools/blender-5.2.2/blender
timeout 900 $BL -b -P ~/work/oc-spike/scripts/render_glb.py -- $R/chair_gs.glb $R/lit >/dev/null 2>&1
cd $R && ~/work/oc-spike/venv/bin/python -c "
import cv2,numpy as np,glob
ims=[cv2.imread(f'lit_{i}.png') for i in range(4)];h=420;ims=[cv2.resize(i,(int(i.shape[1]*h/i.shape[0]),h)) for i in ims]
fs=sorted(glob.glob('heldout_*.jpg'));H=[cv2.imread(f) for f in fs];H=[cv2.resize(i,(int(i.shape[1]*h/i.shape[0]),h)) for i in H]
a=np.hstack(ims);b=np.hstack(H);w=max(a.shape[1],b.shape[1]);pad=lambda x:np.pad(x,((0,0),(0,w-x.shape[1]),(0,0)),constant_values=255)
cv2.imwrite('grid.jpg',np.vstack([pad(a),pad(b)]))"
