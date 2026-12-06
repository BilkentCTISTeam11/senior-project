import json, numpy as np, torch, torch.nn.functional as F, cv2, sys
from gsplat import rasterization_2dgs
B='out/gpu/v3a'; bun=json.load(open(f'{B}/bundle.json')); v=[x for x in bun['views'] if x['name']=='still0'][0]
gt=torch.tensor(cv2.imread(f"{B}/views/still0.jpg")[...,::-1].copy(),device='cuda').float()/255
tri=torch.tensor(cv2.imread(f"{B}/views/still0_tri.png",0),device='cuda')
P=np.load(f'{B}/init_points.npy')[::3]; N=len(P)
mode=sys.argv[1]
means=torch.nn.Parameter(torch.tensor(P,device='cuda')); sc=torch.nn.Parameter(torch.full((N,3),np.log(0.004),device='cuda'))
qu=torch.nn.Parameter(F.normalize(torch.randn(N,4,device='cuda'),dim=-1)); op=torch.nn.Parameter(torch.zeros(N,device='cuda'))
col=torch.nn.Parameter(torch.zeros((N,16 if 'sh16' in mode else 1,3),device='cuda'))
opt=torch.optim.Adam([{'params':[means],'lr':1.6e-4},{'params':[sc],'lr':5e-3},{'params':[qu],'lr':1e-3},{'params':[op],'lr':5e-2},{'params':[col],'lr':2.5e-3}],eps=1e-15)
VM=torch.tensor(v['w2c'],device='cuda',dtype=torch.float32)[None];K=torch.tensor(v['K'],device='cuda',dtype=torch.float32)[None]
for it in range(401):
    bg=torch.rand(1,3,device='cuda') if 'rbg' in mode else None
    out=rasterization_2dgs(means,F.normalize(qu,dim=-1),torch.exp(sc),torch.sigmoid(op),col,VM,K,v['w'],v['h'],sh_degree=0,
        render_mode='RGB+ED' if 'ed' in mode else 'RGB', distloss='dist' in mode, backgrounds=bg)
    rgb=out[0][0,...,:3]; a=out[1][0,...,0]
    if 'mask' in mode:
        target=torch.where((tri>=1)[...,None],gt,bg[0].expand_as(gt) if bg is not None else torch.zeros_like(gt))
    else: target=gt
    loss=(rgb-target).abs().mean(); loss.backward(); opt.step(); opt.zero_grad()
    if it%200==0: print(mode,it, round(loss.item(),4))
