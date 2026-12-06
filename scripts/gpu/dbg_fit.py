import json, numpy as np, torch, torch.nn.functional as F, cv2, sys
from gsplat import rasterization_2dgs, rasterization
B='out/gpu/v3a'; bun=json.load(open(f'{B}/bundle.json')); v=[x for x in bun['views'] if x['name']=='still0'][0]
gt=torch.tensor(cv2.imread(f"{B}/views/still0.jpg")[...,::-1].copy(),device='cuda').float()/255
P=np.load(f'{B}/init_points.npy')[::3]; N=len(P)
use2d = sys.argv[1]=='2d'
means=torch.nn.Parameter(torch.tensor(P,device='cuda')); sc=torch.nn.Parameter(torch.full((N,3),np.log(0.004),device='cuda'))
qu=torch.nn.Parameter(F.normalize(torch.randn(N,4,device='cuda'),dim=-1)); op=torch.nn.Parameter(torch.zeros(N,device='cuda')); col=torch.nn.Parameter(torch.zeros((N,1,3),device='cuda'))
opt=torch.optim.Adam([{'params':[means],'lr':1e-4},{'params':[sc],'lr':5e-3},{'params':[qu],'lr':1e-3},{'params':[op],'lr':5e-2},{'params':[col],'lr':1e-2}])
VM=torch.tensor(v['w2c'],device='cuda',dtype=torch.float32)[None];K=torch.tensor(v['K'],device='cuda',dtype=torch.float32)[None]
for it in range(301):
    f = rasterization_2dgs if use2d else rasterization
    out=f(means,F.normalize(qu,dim=-1),torch.exp(sc),torch.sigmoid(op),col,VM,K,v['w'],v['h'],sh_degree=0)
    rgb=out[0][0,...,:3]; loss=(rgb-gt).abs().mean(); loss.backward(); opt.step(); opt.zero_grad()
    if it%100==0: print(it, loss.item(), out[1][0].mean().item())
cv2.imwrite(f'out/gpu/dbg_{sys.argv[1]}.jpg',(rgb.detach().clamp(0,1).cpu().numpy()[...,::-1]*255).astype(np.uint8))
