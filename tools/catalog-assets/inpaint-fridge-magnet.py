"""A05b object-mask PNG inpaint and QA, tooling only; public catalogue asset."""
import argparse,hashlib,importlib.util,io,json,platform
from pathlib import Path
import cv2,numpy as np,PIL
from PIL import Image,ImageDraw
VERSION='a05b-object-inpaint-v1'
SOURCE_SHA='42830eb354ee9820162bec75ab033aac0584877e6cf863b7d85b3d28cbea0d73'
GLB_SHA='e3021f8254c10e6e8d3b6042105e7da81e57097f09a79881a1ae15c9be1b69b5'
# Root-confirmed search bounds. Any later amendment must be explicit in this file.
REGIONS=[('MAG-BLUE',[413,62,466,85]),('MAG-RED',[459,67,494,96]),('BLADE',[485,68,542,93])]
spec=importlib.util.spec_from_file_location('a05textures',Path(__file__).with_name('remove-brand-textures.py'));a05=importlib.util.module_from_spec(spec);spec.loader.exec_module(a05)
sha=a05.sha

def bbox(mask):
 y,x=np.where(mask)
 return [int(x.min()),int(y.min()),int(x.max()+1),int(y.max()+1)] if len(x) else None

def object_mask(before,regions,background_rows=(100,108)):
 outer=a05.mask_for(before.shape,[r for _,r in regions]);lum=before.astype(float).mean(2);chroma=np.ptp(before.astype(np.int16),axis=2)
 y1,y2=background_rows
 if not (0<=y1<y2<=before.shape[0]) or outer[y1:y2].any():raise ValueError('BACKGROUND_ROWS')
 reference=np.median(lum[y1:y2],axis=0)[None,:]
 seeds=outer&((reference-lum>20)|((chroma>22)&(lum<reference+10)))
 count,labels,stats,_=cv2.connectedComponentsWithStats(seeds.astype(np.uint8),8)
 core=np.zeros_like(seeds)
 for label in range(1,count):
  if stats[label,cv2.CC_STAT_AREA]>=4:core|=labels==label
 if not core.any():raise ValueError('NO_OBJECT')
 protected=outer&(lum>reference+16)&(chroma<18)
 dilated=cv2.dilate(core.astype(np.uint8),cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(5,5))).astype(bool)
 mask=dilated&outer&~protected
 if not mask.any() or np.any(mask&~outer) or np.any(mask&protected):raise ValueError('MASK_CONTRACT')
 return mask,{'core_pixels':int(core.sum()),'core_bbox':bbox(core),'mask_pixels':int(mask.sum()),'mask_bbox':bbox(mask),
  'outer_pixels':int(outer.sum()),'protected_white_pixels':int(protected.sum()),'protected_from_dilation':int((dilated&protected).sum()),
  'thresholds':{'dark_luma_delta':20,'strong_chroma':22,'chroma_luma_allowance':10,'protected_luma_delta':16,'protected_chroma_max':18,'background_rows':list(background_rows),'minimum_component_pixels':4},
  'dilation':{'radius_px':2,'kernel':'5x5 ellipse','clipped_to_outer':True},'inpaint':{'algorithm':'OpenCV Telea initialization plus edge-guided harmonic residual refinement','radius':3}}

def mask_diff(before,after,mask):
 if before.shape!=after.shape or before.dtype!=after.dtype or mask.shape!=before.shape[:2] or mask.dtype!=bool:raise ValueError('PIXEL_CONTRACT')
 delta=np.abs(before.astype(np.int16)-after.astype(np.int16));changed=np.any(delta!=0,axis=2);outside=delta[~mask]
 return {'changed_pixels':int(changed.sum()),'inside_changed_pixels':int(changed[mask].sum()),'outside_changed_pixels':int(changed[~mask].sum()),'outside_max':int(outside.max()) if outside.size else 0,'outside_mean':float(outside.mean()) if outside.size else 0.0,'allowed_mask_pixels':int(mask.sum()),'outside_source_sha256':sha(before[~mask].tobytes()),'outside_output_sha256':sha(after[~mask].tobytes())}

def inpaint(before,mask):
 candidate=cv2.inpaint(before[:,:,::-1].copy(),mask.astype(np.uint8)*255,3,cv2.INPAINT_TELEA)[:,:,::-1]
 after=before.copy();after[mask]=candidate[mask];return after

def guided_inpaint(before,mask,fit_x=(420,535),fit_y=(58,74),donor_x=(537,541)):
 # Preserve the observed handle gradient, with source pixels fixed outside mask.
 x1,x2=fit_x;y1,y2=fit_y;d1,d2=donor_x
 if not (0<x1<x2<before.shape[1] and 0<y1<y2<before.shape[0] and 0<=d1<d2<=before.shape[1]) or mask[:,d1:d2].any():raise ValueError('EDGE_GUIDE_CONTRACT')
 lum=before.astype(float).mean(2);xs=np.arange(x1,x2);edges=np.argmin(np.diff(lum[y1:y2,xs],axis=0),axis=0)+y1
 slope,intercept=np.polyfit(xs,edges,1)
 profile=np.median(before[:,d1:d2].astype(float),axis=1);xref=(d1+d2-1)/2
 yy,xx=np.indices(mask.shape);sample=yy-slope*(xx-xref)
 guide=np.stack([np.interp(sample.ravel(),np.arange(before.shape[0]),profile[:,c]).reshape(mask.shape) for c in range(3)],axis=2)
 ys,xs=np.where(mask);ty1,ty2=ys.min()-1,ys.max()+2;tx1,tx2=xs.min()-1,xs.max()+2
 if min(ty1,tx1)<0 or ty2>before.shape[0] or tx2>before.shape[1]:raise ValueError('GUIDED_MASK_BORDER')
 m=mask[ty1:ty2,tx1:tx2];g=guide[ty1:ty2,tx1:tx2];original=before[ty1:ty2,tx1:tx2].astype(float)
 seed=inpaint(before,mask)[ty1:ty2,tx1:tx2].astype(float);q=original-g;q[m]=(seed-g)[m];interior=m[1:-1,1:-1]
 for iteration in range(3000):
  average=(q[:-2,1:-1]+q[2:,1:-1]+q[1:-1,:-2]+q[1:-1,2:])/4
  delta=float(np.max(np.abs(q[1:-1,1:-1][interior]-average[interior])))
  q[1:-1,1:-1][interior]=average[interior]
  if delta<0.001:break
 else:raise ValueError('GUIDED_INPAINT_NOT_CONVERGED')
 result=np.clip(np.rint(g+q),0,255).astype(np.uint8);after=before.copy();tile=after[ty1:ty2,tx1:tx2];tile[m]=result[m]
 return after,{'fit_x':list(fit_x),'fit_y':list(fit_y),'donor_x':list(donor_x),'donor_outside_mask':True,'edge_slope':float(slope),'edge_intercept':float(intercept),'profile_sha256':sha(profile.tobytes()),'iterations':iteration+1,'residual_delta':delta,'convergence_tolerance':0.001,'max_iterations':3000}

def run(source,output):
 raw=source.read_bytes();im=Image.open(io.BytesIO(raw))
 if sha(raw)!=SOURCE_SHA or im.format!='PNG' or im.mode!='RGB' or im.size!=(1024,1024) or im.info:raise ValueError('SOURCE_CONTRACT')
 before=np.array(im);mask,details=object_mask(before,REGIONS);after,guide_evidence=guided_inpaint(before,mask);details['edge_guide']=guide_evidence
 output.mkdir(exist_ok=False);file=output/'image-0.png';maskfile=output/'object-mask.png'
 with file.open('xb') as f:Image.fromarray(after).save(f,format='PNG')
 with maskfile.open('xb') as f:Image.fromarray(mask.astype(np.uint8)*255).save(f,format='PNG')
 saved=file.read_bytes();decoded=np.array(Image.open(file));diff=mask_diff(before,decoded,mask);outer=a05.masked_diff(before,decoded,[r for _,r in REGIONS])
 if diff['outside_changed_pixels'] or outer['outside_changed_pixels'] or not diff['changed_pixels']:raise ValueError('SAVED_PIXEL_DIFF')
 mask_read=np.array(Image.open(maskfile))
 if not np.array_equal(mask_read,mask.astype(np.uint8)*255):raise ValueError('SAVED_MASK')
 image={'index':0,'source_sha256':sha(raw),'output_sha256':sha(saved),'source_bytes':len(raw),'output_bytes':len(saved),'dimensions':[1024,1024],'mode':'RGB','format':'PNG','profiles':'none (source has no colour/profile chunks)',
  'regions':[{'id':label,'rect':r} for label,r in REGIONS],'file':str(file),'mask_file':str(maskfile),'mask_sha256':sha(maskfile.read_bytes()),'mask_details':details,'diff':diff,'outer_rectangle_diff':outer,'encoding':'lossless PNG; original RGB and material colour-space binding preserved'}
 report={'version':VERSION,'tool_sha256':sha(Path(__file__).read_bytes()),'versions':{'python':platform.python_version(),'pillow':PIL.__version__,'numpy':np.__version__,'opencv':cv2.__version__},'source_id':'fridge-combi','input_sha256':GLB_SHA,'images':[image],'import_ready':False}
 with (output/'texture-report.json').open('x') as f:json.dump(report,f,indent=2)
 print(json.dumps({'output':str(output),'mask':details,'diff':diff,'image_sha256':image['output_sha256'],'mask_sha256':image['mask_sha256']}))

def qa(root,output,render=None):
 source=root/'extract-v1/image-0.png';edited=root/'edited-texture-v2/image-0.png';maskfile=root/'edited-texture-v2/object-mask.png'
 report=json.loads((edited.parent/'texture-report.json').read_text());e=report['images'][0]
 if sha(source.read_bytes())!=SOURCE_SHA or sha(edited.read_bytes())!=e['output_sha256'] or sha(maskfile.read_bytes())!=e['mask_sha256']:raise ValueError('QA_HASH')
 a=np.array(Image.open(source));b=np.array(Image.open(edited));mask=np.array(Image.open(maskfile));delta=np.minimum(np.abs(a.astype(np.int16)-b.astype(np.int16))*8,255).astype(np.uint8)
 sheet=Image.new('RGB',(1320,870+(470 if render else 0)),'#eeeeee');d=ImageDraw.Draw(sheet);d.text((10,10),'A05b object-only Telea inpaint - ROOT VISUAL REVIEW PENDING - import_ready=false',fill='black')
 box=(390,35,555,125)
 for i,(label,pixels) in enumerate([('BEFORE x4',a),('AFTER x4',b),('OBJECT MASK x4',np.repeat(mask[:,:,None],3,axis=2)),('ABS DIFF x8; crop x4',delta)]):
  x=(i%2)*660;y=45+(i//2)*400;d.text((x+10,y),label,fill='black');sheet.paste(Image.fromarray(pixels).crop(box).resize((660,360),Image.Resampling.NEAREST),(x,y+25))
 views=0
 if render:
  receipt=json.loads((render/'receipt.json').read_text())
  for i,v in enumerate(receipt['views']):
   file=render/Path(v['path']).name
   if sha(file.read_bytes())!=v['sha256']:raise ValueError('RENDER_HASH')
   im=Image.open(file).convert('RGB');im.thumbnail((435,435));sheet.paste(im,(i*440,900));views+=1
  if views!=3:raise ValueError('THREE_VIEWS')
 with output.open('xb') as f:sheet.save(f,format='PNG')
 result={'path':str(output),'sha256':sha(output.read_bytes()),'crop_scale':4,'render_views':views,'visual_pass':False,'import_ready':False}
 with output.with_suffix('.json').open('x') as f:json.dump(result,f,indent=2)
 print(json.dumps(result))
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('mode',choices=['edit','qa']);p.add_argument('--source',type=Path);p.add_argument('--root',type=Path);p.add_argument('--output',type=Path,required=True);p.add_argument('--render',type=Path);a=p.parse_args()
 if a.mode=='edit':run(a.source,a.output)
 else:qa(a.root,a.output,a.render)
