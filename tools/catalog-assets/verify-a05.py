"""Independent local A05 final GLB JSON/BIN/pixel verification (public assets only)."""
import argparse,copy,hashlib,importlib.util,io,json,struct
from pathlib import Path
import numpy as np
from PIL import Image
spec=importlib.util.spec_from_file_location('textures',Path(__file__).with_name('remove-brand-textures.py'));textures=importlib.util.module_from_spec(spec);spec.loader.exec_module(textures)
def sha(b):return hashlib.sha256(b).hexdigest()
def read_glb(file):
 data=file.read_bytes()
 if data[:4]!=b'glTF' or struct.unpack_from('<II',data,4)!=(2,len(data)):raise ValueError('GLB_HEADER')
 n,kind=struct.unpack_from('<II',data,12)
 if kind!=0x4e4f534a:raise ValueError('JSON_CHUNK')
 j=json.loads(data[20:20+n]);n2,kind2=struct.unpack_from('<II',data,20+n)
 if kind2!=0x004e4942 or 28+n+n2!=len(data):raise ValueError('BIN_CHUNK')
 return data,j,data[28+n:]
def image_bytes(j,b,index):
 v=j['bufferViews'][j['images'][index]['bufferView']]
 if v['buffer']!=0:raise ValueError('IMAGE_BUFFER')
 return b[v['byteOffset']:v['byteOffset']+v['byteLength']]
def run(root,output):
 report=[]
 for sid,item in textures.ITEMS.items():
  original=root/('ac-source.glb' if sid=='abo-B07Y2C57KD' else 'fan-source.glb');final=root/'edit-v1'/sid/'primary.glb'
  a,ja,ba=read_glb(original);b,jb,bb=read_glb(final)
  receipt=json.loads((final.parent/'receipt.json').read_text());normalized=copy.deepcopy(jb)
  if sha(a)!=item['sha256'] or sha(b)!=receipt['output']['sha256']:raise ValueError('GLB_HASH')
  prefix=bytearray(ba)
  for index in item['maps']:
   vi=ja['images'][index]['bufferView'];old=ja['bufferViews'][vi]
   prefix[old['byteOffset']:old['byteOffset']+old['byteLength']]=bytes(old['byteLength'])
   for k in ('byteOffset','byteLength'):normalized['bufferViews'][vi][k]=old[k]
  normalized['buffers'][0]['byteLength']=ja['buffers'][0]['byteLength']
  if ja!=normalized or bytes(prefix)!=bb[:len(prefix)]:raise ValueError('RAW_JSON_OR_BIN_PREFIX')
  images=[]
  for index in range(3):
   before=image_bytes(ja,ba,index);after=image_bytes(jb,bb,index)
   local=(root/'edited-textures-v1'/sid/f'image-{index}.webp').read_bytes()
   if after!=local:raise ValueError('REPACK_IMAGE_MISMATCH')
   rectangles=[r for _,r in item['maps'].get(index,[])]
   diff=textures.masked_diff(np.array(Image.open(io.BytesIO(before))),np.array(Image.open(io.BytesIO(after))),rectangles)
   if diff['outside_changed_pixels'] or (not rectangles and before!=after):raise ValueError('PIXEL_OR_UNTOUCHED_BYTES')
   images.append({'index':index,'source_sha256':sha(before),'output_sha256':sha(after),**diff})
  inspection=json.loads((root/'inspection-v1/run-01'/sid/'receipt.json').read_text())
  if inspection['status']!='numeric_pass' or inspection['primary']['sha256']!=sha(b):raise ValueError('A01_LINK')
  report.append({'source_id':sid,'source_sha256':sha(a),'output_sha256':sha(b),'raw_json_pass':True,'physical_bin_prefix_pass':True,'images':images,'a01_status':inspection['status'],'typed_accessor_count':len(receipt['typed_data']['accessors']),'import_ready':False})
 with output.open('x') as f:json.dump({'independent_local_final_readback':report},f,indent=2)
 print(json.dumps({'assets':len(report),'outside_changed_pixels':0,'raw_json_pass':2,'physical_bin_prefix_pass':2,'output':str(output)}))
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--root',type=Path,required=True);p.add_argument('--output',type=Path,required=True);a=p.parse_args();run(a.root,a.output)
