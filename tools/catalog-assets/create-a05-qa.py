"""Local A05 QA sheet of public texture crops and hash-verified E3 views."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
from PIL import Image,ImageDraw

def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def build(root,output,render_root=None):
 report=json.loads((root/'edited-textures-v1/textures.json').read_text());crop_rows=[]
 for item in report['items']:
  sid=item['source_id']
  for im in item['images']:
   if not im['regions']:continue
   beforepath=root/'extract-v1'/sid/f"image-{im['index']}.webp"
   if sha(beforepath)!=im['source_sha256']:raise ValueError('Source texture hash')
   before=Image.open(beforepath).convert('RGB')
   afterpath=root/'edited-textures-v1'/sid/f"image-{im['index']}.webp"
   if sha(afterpath)!=im['output_sha256']:raise ValueError('Edited texture hash')
   after=Image.open(afterpath).convert('RGB')
   for region in im['regions']:
    x1,y1,x2,y2=region['rect'];box=(max(0,x1-12),max(0,y1-12),min(2048,x2+12),min(2048,y2+12))
    a=before.crop(box);b=after.crop(box);delta=Image.fromarray(np.minimum(np.abs(np.array(a).astype(np.int16)-np.array(b).astype(np.int16))*8,255).astype(np.uint8))
    panels=[]
    for image in [a,b,delta]:
     image=image.resize((image.width*3,image.height*3),Image.Resampling.NEAREST);image.thumbnail((370,170),Image.Resampling.NEAREST)
     panels.append(image)
    crop_rows.append((f"{sid} image-{im['index']} {region['id']} {region['rect']}",panels))
 render_rows=[]
 if render_root:
  for item in report['items']:
   sid=item['source_id'];receipt=json.loads((render_root/sid/'receipt.json').read_text());panels=[]
   for view in receipt['views']:
    f=render_root/sid/Path(view['path']).name
    if sha(f)!=view['sha256']:raise ValueError('Render hash')
    image=Image.open(f).convert('RGB');image.thumbnail((390,390));panels.append(image)
   if len(panels)!=3:raise ValueError('Three views required')
   render_rows.append((sid+' E3: pending root visual review',panels))
 width=1200;height=80+len(crop_rows)*210+len(render_rows)*430
 sheet=Image.new('RGB',(width,height),'#eeeeee');d=ImageDraw.Draw(sheet)
 d.text((14,10),'A05 - approved rectangles only; CC BY 4.0 / Amazon.com; import_ready=false',fill='black')
 for col,label in enumerate(['BEFORE / E3 VIEW 1','AFTER / E3 VIEW 2','ABS DIFF x8 / E3 VIEW 3']):d.text((col*400+14,42),label,fill='black')
 y=80
 for label,panels in crop_rows:
  d.text((14,y),label,fill='black')
  for col,image in enumerate(panels):sheet.paste(image,(col*400+14,y+25))
  y+=210
 for label,panels in render_rows:
  d.text((14,y),label,fill='black')
  for col,image in enumerate(panels):sheet.paste(image,(col*400+5,y+25))
  y+=430
 with output.open('xb') as stream:sheet.save(stream,format='PNG')
 evidence={'path':str(output),'sha256':sha(output),'texture_crop_rows':len(crop_rows),'render_views':len(render_rows)*3,'visual_pass':False,'import_ready':False}
 with output.with_suffix('.json').open('x') as f:json.dump(evidence,f,indent=2)
 print(json.dumps(evidence))
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--root',type=Path,required=True);p.add_argument('--output',type=Path,required=True);p.add_argument('--render-root',type=Path);a=p.parse_args();build(a.root,a.output,a.render_root)
