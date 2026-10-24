"""A05b fixed public single-item server job, hardcoded reviewed digests, fresh outputs."""
from pathlib import Path
import hashlib,importlib.util,json,struct
BASE=Path('/home/ulas/catalog-assets/a05b-20261024');TOOLS=BASE/'tools-v1';INPUTS=BASE/'inputs-v1';EDIT=BASE/'edit-v1';INSPECT=BASE/'inspection-v1';RENDER=BASE/'render-v1'
A01=Path('/home/ulas/catalog-assets/a01-20261023/tools-reviewed-r5');E3=Path('/home/ulas/catalog-assets/a03-20261023/tools-reviewed-e3')
SOURCE=Path('/home/ulas/catalog-assets/a01-20261023/sam17-results-e1/run-01/fridge-combi/primary.glb')
SID='fridge-combi';SOURCE_SHA='e3021f8254c10e6e8d3b6042105e7da81e57097f09a79881a1ae15c9be1b69b5'
WORKER='sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac';BLENDER='sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163'
MODULE='/app/worker/dist/glb.js';WORKER_SHA='0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9'
TOOL_SHA={'repack-brand-textures.mjs': '2cd403be896b1b121313815f3b2451931a46346c1bdfbe883401bab706b7a49e', 'repack-fridge-magnet.mjs': '5dff9b5500806cc77d97b6281ae81b5444a3d624e9fd85b9861aeccc15489aa8', 'decode-evidence.mjs': 'db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0', 'remove-brand-textures.py': 'df2bac0660335f6197ca89e5227d2b0ff2201f84d82176cc6cc824e21c8a8e6e', 'inpaint-fridge-magnet.py': 'ea4fe5a0254f3497c8a9ad7fdb3ef64d416ec2d4dcb3de5b1248aed7604104c7', 'run-a05.py': '1e167b088eae808a28d444c2f69aec20a475eb28f4b481f75c0f659d0d7c2404'}
INPUT_SHA={'image-0.png': '465c544641ec8dde1c5c0baab1edf94589af079429b04212bb63723b50d9144f', 'object-mask.png': '8d7a334da1e1b0d7555a4869908cae4c6d1a92996f8d62043e97aee5c1239140', 'texture-report.json': '9e43db33c05ac449d7ee7b4ef91f22e2607b1a660049cd3e449356a8b3b58faf', 'licence-v1.json': 'bef953052f57583ed79e68d0f8c31e0726787190edb42e0a66f7b8c001a062de'}

def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def main():
 for name,digest in TOOL_SHA.items():
  if sha(TOOLS/name)!=digest:raise ValueError('Reviewed tool hash '+name)
 for name,digest in INPUT_SHA.items():
  if sha(INPUTS/name)!=digest:raise ValueError('Pinned input hash '+name)
 for p,digest in [(A01/'prepare.mjs','88f293c08503083714cba55730f5f5198be3c936bf8eab990cb6b13b67a71d90'),(E3/'render-evidence.py','2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632')]:
  if sha(p)!=digest:raise ValueError('Reviewed A01/E3 hash')
 if sha(SOURCE)!=SOURCE_SHA:raise ValueError('Source hash')
 raw=SOURCE.read_bytes();n=struct.unpack_from('<I',raw,12)[0];j=json.loads(raw[20:20+n])
 if j.get('extensionsUsed') or len(j.get('images',[]))!=1 or j['images'][0]['mimeType']!='image/png':raise ValueError('Unexpected source contract/meshopt')
 pinfile=E3/'keyif-a01-runtime.json';pin=json.loads(pinfile.read_text())
 if pin['imageId']!=WORKER or pin['workerModule']!=MODULE or pin['workerSha256']!=WORKER_SHA:raise ValueError('Runtime pin')
 provenance=json.loads((INPUTS/'licence-v1.json').read_text())
 if provenance['licence']!='CC BY 2.0' or provenance['author']!='kellinahandbasket' or provenance['input_photo_id']!='47c21befdabb119e':raise ValueError('Explicit SAM input photo provenance')
 spec=importlib.util.spec_from_file_location('a05runner',TOOLS/'run-a05.py');runner=importlib.util.module_from_spec(spec);spec.loader.exec_module(runner)
 command,execute,write=runner.command,runner.execute,runner.write
 for directory in (EDIT,INSPECT,RENDER):directory.mkdir(exist_ok=False)
 texture=json.loads((INPUTS/'texture-report.json').read_text());im=texture['images'][0];im['file']=str(INPUTS/'image-0.png');im['mask_file']=str(INPUTS/'object-mask.png')
 if im['output_sha256']!=INPUT_SHA['image-0.png'] or im['mask_sha256']!=INPUT_SHA['object-mask.png'] or im['diff']['outside_changed_pixels'] or im['outer_rectangle_diff']['outside_changed_pixels']:raise ValueError('Mask evidence chain')
 meta={k:provenance[k] for k in ('licence','licence_url','author','source_url','modification')};meta['provenance']=provenance
 config={'source_id':SID,'source_path':str(SOURCE),'input_sha256':SOURCE_SHA,'images':[im],'receipt_metadata':meta,'texture_tool':{k:v for k,v in texture.items() if k!='images'}}
 cfg=INPUTS/'edit.json';write(cfg,config);name='keyif-a05b-edit'
 print('EDIT_START',flush=True)
 execute(command(name,WORKER,'node',[(TOOLS,True),(INPUTS,True),(SOURCE.parent,True),(E3,True),(EDIT,False)])+['--max-old-space-size=768',str(TOOLS/'repack-fridge-magnet.mjs'),str(cfg),str(EDIT/SID),MODULE,str(pinfile)],name,EDIT/'run.log')
 edit=json.loads((EDIT/SID/'receipt.json').read_text());primary=EDIT/SID/'primary.glb'
 if sha(primary)!=edit['output']['sha256']:raise ValueError('Edited hash')
 print('EDIT_COMPLETE',edit['output']['sha256'],flush=True)
 row={'schema_version':1,'source_id':SID,'source_path':str(primary),'input_sha256':sha(primary)}
 inp=INPUTS/'inspect.jsonl'
 with inp.open('x') as f:f.write(json.dumps(row)+'\n')
 name='keyif-a05b-inspect'
 execute(command(name,WORKER,'node',[(A01,True),(INPUTS,True),(E3,True),(EDIT,True),(INSPECT,False)])+[str(A01/'prepare.mjs'),'--input',str(inp),'--output',str(INSPECT/'run-01'),'--worker-module',MODULE,'--expected-worker-sha256',WORKER_SHA,'--runtime-receipt',str(pinfile),'--concurrency','1','--mode','inspect'],name,INSPECT/'run.log')
 inspection=INSPECT/'run-01'/SID/'receipt.json';numeric=json.loads(inspection.read_text())
 if numeric['status']!='numeric_pass' or numeric['primary']['sha256']!=sha(primary):raise ValueError('A01 gate')
 print('INSPECT_COMPLETE numeric_pass=1',flush=True)
 config={**row,'blender_image_digest':BLENDER,'expected_triangle_count':numeric['primary']['stats']['triangleCount'],'expected_bounds':numeric['primary']['stats']['bounds']}
 inp=INPUTS/'render.json';write(inp,config);name='keyif-a05b-render'
 print('RENDER_START',flush=True)
 execute(command(name,BLENDER,'blender',[(E3,True),(INPUTS,True),(EDIT,True),(RENDER,False)])+['--background','--factory-startup','--python-exit-code','1','--python',str(E3/'render-evidence.py'),'--','--input',str(inp),'--output',str(RENDER/SID)],name,RENDER/'run.log')
 rp=RENDER/SID/'receipt.json';rr=json.loads(rp.read_text())
 if not rr['terminal'] or rr['status']!='evidence_only' or len(rr['views'])!=3 or any(sha(Path(v['path']))!=v['sha256'] for v in rr['views']):raise ValueError('Render evidence')
 if sha(SOURCE)!=SOURCE_SHA or sha(primary)!=edit['output']['sha256']:raise ValueError('Post source hash')
 manifest={'source_id':SID,'source':edit['source'],'output':edit['output'],**meta,'inspection_receipt':{'path':str(inspection),'sha256':sha(inspection)},'render_receipt':{'path':str(rp),'sha256':sha(rp)},'visual_pass':False,'import_ready':False}
 with (RENDER/'final-manifest-v1.jsonl').open('x') as f:f.write(json.dumps(manifest)+'\n')
 summary={'edited':1,'numeric_pass':1,'rendered':1,'views':3,'source_hash_unchanged':True,'visual_pass':0,'import_ready':0}
 write(RENDER/'SUMMARY.json',summary);print('COMPLETE',json.dumps(summary),flush=True)
if __name__=='__main__':main()
