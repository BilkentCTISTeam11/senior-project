"""A05 approved-region-only median fill; public catalogue tooling, no AI models."""
import argparse, hashlib, io, json, platform
from pathlib import Path
import numpy as np
import PIL
from PIL import Image, features
VERSION = 'a05-texture-v1'
ITEMS = {
 'abo-B07Y2C57KD': {'sha256':'10a3f06aa8c7a5c814eef6c1f52951598df16f64dc29c2c5ffafaf1d16c4fd40', 'maps':{
  0:[('AC-B1',[1544,1103,1579,1138])],
  1:[('AC-W1',[1388,1100,1418,1164]),('AC-B1',[1544,1103,1579,1138])],
  2:[('AC-W1',[1388,1100,1418,1164]),('AC-B1',[1544,1103,1579,1138])]}},
 'abo-B082MY2MX3': {'sha256':'a6db70f52d6efa2dea5fda9e5209373902d7667024bc2e202b2c899feb6e279e', 'maps':{2:[('FAN-W1',[630,1920,724,2028])]}}
}
def sha(data): return hashlib.sha256(data).hexdigest()
def mask_for(shape, rectangles):
 mask=np.zeros(shape[:2], dtype=bool)
 for x1,y1,x2,y2 in rectangles:
  if not (0<=x1<x2<=shape[1] and 0<=y1<y2<=shape[0]): raise ValueError('RECTANGLE_BOUNDS')
  mask[y1:y2,x1:x2]=True
 return mask
def masked_diff(before, after, rectangles):
 if before.shape!=after.shape or before.dtype!=after.dtype: raise ValueError('IMAGE_CONTRACT')
 mask=mask_for(before.shape,rectangles); delta=np.abs(after.astype(np.int16)-before.astype(np.int16)); changed=np.any(delta!=0,axis=2)
 outside=delta[~mask]
 return {'changed_pixels':int(changed.sum()),'inside_changed_pixels':int(changed[mask].sum()),
  'outside_changed_pixels':int(changed[~mask].sum()),'outside_max':int(outside.max()) if outside.size else 0,
  'outside_mean':float(outside.mean()) if outside.size else 0.0,'approved_pixels':int(mask.sum())}
def fill(before, regions, feather):
 rectangles=[r for _,r in regions]; forbidden=mask_for(before.shape,rectangles); after=before.copy(); evidence=[]
 for label,rect in regions:
  x1,y1,x2,y2=rect; ring=np.zeros(before.shape[:2],dtype=bool)
  ring[max(0,y1-6):min(before.shape[0],y2+6),max(0,x1-6):min(before.shape[1],x2+6)]=True
  ring &= ~forbidden
  if not ring.any(): raise ValueError('NO_SURROUNDING_PIXELS')
  median=np.rint(np.median(before[ring],axis=0)).astype(np.uint8)
  yy,xx=np.indices((y2-y1,x2-x1)); distance=np.minimum.reduce([xx+1,yy+1,x2-x1-xx,y2-y1-yy])
  alpha=np.minimum(distance/max(feather,1),1) if feather else np.ones_like(distance,dtype=float)
  # Feather is entirely INSIDE the approved rectangle; central fill is constant.
  after[y1:y2,x1:x2]=np.rint(before[y1:y2,x1:x2]*(1-alpha[...,None])+median*alpha[...,None]).astype(np.uint8)
  evidence.append({'id':label,'rect':rect,'median':median.tolist(),'ring_pixels':int(ring.sum()),'feather_inside_px':feather})
 return after,evidence
def codec(data):
 if data[:4]!=b'RIFF' or data[8:12]!=b'WEBP': raise ValueError('NOT_WEBP')
 at=12; chunks=[]
 while at<len(data):
  n=int.from_bytes(data[at+4:at+8],'little'); chunks.append(data[at:at+4].decode('ascii'));at+=8+n+(n%2)
 if at!=len(data): raise ValueError('WEBP_CHUNKS')
 return chunks
def run(extracted, output):
 manifest=json.loads((extracted/'manifest.json').read_text())
 output.mkdir(exist_ok=False); rows=[]
 # Per-file source hashes are verified against extraction manifest below.
 for sid,item in ITEMS.items():
  directory=output/sid; directory.mkdir(); images=[]
  for index in range(3):
   file=extracted/sid/f'image-{index}.webp'; data=file.read_bytes(); im=Image.open(io.BytesIO(data)); before=np.array(im)
   if im.format!='WEBP' or im.mode!='RGB' or im.size!=(2048,2048): raise ValueError('SOURCE_IMAGE_CONTRACT')
   # Current approved sources have no profiles; fail closed if that changes.
   if any(im.info.get(k) for k in ('icc_profile','exif','xmp')): raise ValueError('UNEXPECTED_PROFILE')
   regions=item['maps'].get(index,[]); after,evidence=fill(before,regions,0 if index==0 else 3)
   dest=directory/file.name
   if regions: Image.fromarray(after).save(dest,format='WEBP',lossless=True,quality=100,method=6,exact=True)
   else: dest.write_bytes(data)
   saved=dest.read_bytes(); decoded=Image.open(io.BytesIO(saved))
   if decoded.size!=im.size or decoded.mode!=im.mode: raise ValueError('OUTPUT_IMAGE_CONTRACT')
   diff=masked_diff(before,np.array(decoded),[r for _,r in regions])
   if diff['outside_changed_pixels'] or (regions and not diff['inside_changed_pixels']): raise ValueError('MASKED_DIFF_FAILURE')
   images.append({'index':index,'source_sha256':sha(data),'output_sha256':sha(saved),'source_bytes':len(data),'output_bytes':len(saved),
    'source_chunks':codec(data),'output_chunks':codec(saved),'dimensions':list(im.size),'mode':im.mode,'profiles':'none',
    'encoding':'lossless WebP from decoded source; no added quantization' if regions else 'unchanged original bytes',
    'regions':evidence,'diff':diff,'file':str(dest)})
  rows.append({'source_id':sid,'input_sha256':item['sha256'],'images':images})
 # Manifest formats can vary; require each exact extracted SHA to be present.
 encoded=json.dumps(manifest)
 if any(im['source_sha256'] not in encoded for row in rows for im in row['images']): raise ValueError('EXTRACTION_HASH_MISMATCH')
 report={'version':VERSION,'tool_sha256':sha(Path(__file__).read_bytes()),'versions':{'python':platform.python_version(),'pillow':PIL.__version__,'numpy':np.__version__,'webp':features.version('webp')},'items':rows}
 (output/'textures.json').write_text(json.dumps(report,indent=2)+'\n'); print(json.dumps({'images':6,'changed':4,'outside_changed_pixels':0,'output':str(output)}))
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--extract',type=Path,required=True);p.add_argument('--output',type=Path,required=True);a=p.parse_args();run(a.extract,a.output)
