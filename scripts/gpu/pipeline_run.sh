#!/bin/bash
# train + fuse + measure + clay/colour renders for one config. Usage: pipeline_run.sh <name> <train args...>
N=$1; shift; S=~/work/oc-spike; D=$S/out/gpu/$N; BL=~/work/oc-test-tools/blender-5.2.2/blender
cd $S && timeout 3000 venv-gpu/bin/python scripts/gpu/train2dgs.py out/gpu/v3a $D --sam "$@" 2>&1 | grep -v Warn | grep -E 'psnr|iou' | tr -s ' \n' ' '
timeout 1500 venv-gpu/bin/python scripts/gpu/tsdf_gpu.py out/gpu/v3a $D 3 0.15 --mirror --samcarve 3 --samfrac 0.1 >/dev/null 2>&1
venv-gpu/bin/python scripts/gpu/measure_mesh.py $D/chair_gs.glb
venv-gpu/bin/python -c "
import trimesh;m=trimesh.load('$D/chair_gs.glb',force='mesh');m.visual=trimesh.visual.ColorVisuals(m,vertex_colors=[200,200,200,255]);m.export('$D/clay.glb')"
timeout 900 $BL -b -P scripts/render_glb.py -- $D/clay.glb $D/clay >/dev/null 2>&1; timeout 900 $BL -b -P scripts/render_glb.py -- $D/chair_gs.glb $D/lit >/dev/null 2>&1
venv/bin/python -c "
import cv2,numpy as np
ims=[cv2.imread(f'$D/clay_{i}.png')[60:600,110:530] for i in (1,2,3)];ims+=[cv2.imread(f'$D/lit_{i}.png')[60:600,110:530] for i in (2,)];cv2.imwrite('$D/clay_vs.jpg',np.hstack(ims))"
