"""A05 server wrapper: fixed public assets, immutable sources, fresh dirs, bounded containers."""
from pathlib import Path
import hashlib,json,os,subprocess
BASE=Path('/home/ulas/catalog-assets/a05-20261024')
TOOLS=BASE/'tools-v2'; INPUTS=BASE/'inputs-v1'; EDIT=BASE/'edit-v1'; INSPECT=BASE/'inspection-v1'; DECODE=BASE/'decode-v1'; RENDER=BASE/'render-v1'
A01=Path('/home/ulas/catalog-assets/a01-20261023/tools-reviewed-r5'); E3=Path('/home/ulas/catalog-assets/a03-20261023/tools-reviewed-e3')
WORKER='sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac'; BLENDER='sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163'
MODULE='/app/worker/dist/glb.js'; WORKER_SHA='0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9'
ORIGINAL=Path('/home/ulas/catalog-assets/a01-20261023/curated-inspection-results-v1/run-01')
IDS={'abo-B07Y2C57KD':'10a3f06aa8c7a5c814eef6c1f52951598df16f64dc29c2c5ffafaf1d16c4fd40','abo-B082MY2MX3':'a6db70f52d6efa2dea5fda9e5209373902d7667024bc2e202b2c899feb6e279e'}
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def write(p,value):
 with p.open('x') as f:json.dump(value,f,indent=2);f.write('\n')
def execute(args,name,logfile):
 with logfile.open('x') as log:
  try:r=subprocess.run(args,stdout=log,stderr=subprocess.STDOUT,timeout=180)
  except subprocess.TimeoutExpired:
   subprocess.run(['docker','stop','--time','1',name],capture_output=True,timeout=15);raise
 if r.returncode:raise RuntimeError(name+' exit '+str(r.returncode)+'; '+str(logfile))
def command(name,image,entry,mounts):
 a=['docker','run','--rm','--name',name,'--user',f'{os.getuid()}:{os.getgid()}','--cpus=2','--memory=2g','--pids-limit=128','--network=none','--read-only','--tmpfs','/tmp:rw,size=256m','--entrypoint',entry]
 for p,ro in mounts:a+=['--mount',f'type=bind,src={p},dst={p}'+(',readonly' if ro else '')]
 return a+[image]
def main():
 expected=json.loads((TOOLS/'tool-hashes.json').read_text())
 for filename,digest in expected.items():
  if sha(TOOLS/filename)!=digest:raise ValueError('Tool hash mismatch '+filename)
 for filename,digest in {'decode-evidence.mjs':'db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0','render-evidence.py':'2000ff641369e6cddadaefb16741ccfedcf908a51c5dfe4e85e2f28122f64632'}.items():
  if sha(E3/filename)!=digest:raise ValueError('E3 reviewed tool mismatch')
 if sha(A01/'prepare.mjs')!=expected['prepare.mjs']:raise ValueError('A01 reviewed tool mismatch')
 pinfile=E3/'keyif-a01-runtime.json';pin=json.loads(pinfile.read_text())
 if pin['imageId']!=WORKER or pin['workerSha256']!=WORKER_SHA or pin['workerModule']!=MODULE:raise ValueError('Worker pin')
 for sid,digest in IDS.items():
  if sha(ORIGINAL/sid/'primary.glb')!=digest:raise ValueError('Original hash')
 for directory in [EDIT,INSPECT,DECODE,RENDER]:directory.mkdir(exist_ok=False)
 report=json.loads((INPUTS/'textures.json').read_text())
 if {r['source_id']:r['input_sha256'] for r in report['items']}!=IDS:raise ValueError('Exact cohort')
 common=[(TOOLS,True),(INPUTS,True),(E3,True),(ORIGINAL,True)]
 for row in report['items']:
  sid=row['source_id'];config=dict(row);config['source_path']=str(ORIGINAL/sid/'primary.glb');config['texture_tool']={k:v for k,v in report.items() if k!='items'}
  for im in config['images']:im['file']=str(INPUTS/sid/Path(im['file']).name)
  f=INPUTS/(sid+'-edit.json');write(f,config);name='keyif-a05-edit-'+sid
  print('EDIT_START',sid,flush=True)
  execute(command(name,WORKER,'node',common+[(EDIT,False)])+['--max-old-space-size=768',str(TOOLS/'repack-brand-textures.mjs'),str(f),str(EDIT/sid),MODULE,str(pinfile)],name,EDIT/(sid+'.log'))
  print('EDIT_COMPLETE',sid,flush=True)
 rows=[]
 for sid in IDS:
  receipt=json.loads((EDIT/sid/'receipt.json').read_text());rows.append({'schema_version':1,'source_id':sid,'source_path':receipt['output']['path'],'input_sha256':receipt['output']['sha256']})
 f=INPUTS/'inspect.jsonl'
 with f.open('x') as stream:stream.write(''.join(json.dumps(r)+'\n' for r in rows))
 name='keyif-a05-inspect'
 print('INSPECT_START',flush=True)
 execute(command(name,WORKER,'node',[(A01,True),(INPUTS,True),(E3,True),(EDIT,True),(INSPECT,False)])+[str(A01/'prepare.mjs'),'--input',str(f),'--output',str(INSPECT/'run-01'),'--worker-module',MODULE,'--expected-worker-sha256',WORKER_SHA,'--runtime-receipt',str(pinfile),'--concurrency','1','--mode','inspect'],name,INSPECT/'run.log')
 numeric=[json.loads(l) for l in (INSPECT/'run-01/results.jsonl').read_text().splitlines() if l]
 if len(numeric)!=2 or any(r['status']!='numeric_pass' or r['primary']['sha256']!=next(x['input_sha256'] for x in rows if x['source_id']==r['source_id']) for r in numeric):raise ValueError('A01 numeric gate')
 print('INSPECT_COMPLETE numeric_pass=2',flush=True)
 manifest=[]
 for r in numeric:
  sid=r['source_id'];source=EDIT/sid/'primary.glb';config={'schema_version':1,'source_id':sid,'source_path':str(source),'input_sha256':sha(source),'blender_image_digest':BLENDER,'expected_triangle_count':r['primary']['stats']['triangleCount'],'expected_bounds':r['primary']['stats']['bounds']}
  decodeconfig=INPUTS/(sid+'-decode.json');write(decodeconfig,config);name='keyif-a05-decode-'+sid
  execute(command(name,WORKER,'node',[(TOOLS,True),(E3,True),(INPUTS,True),(EDIT,True),(DECODE,False)])+['--max-old-space-size=768',str(E3/'decode-evidence.mjs'),'--input',str(decodeconfig),'--output',str(DECODE/sid),'--worker-module',MODULE,'--runtime-receipt',str(pinfile)],name,DECODE/(sid+'.log'))
  dr=DECODE/sid/'receipt.json';config['decoder_receipt']={'path':str(dr),'sha256':sha(dr)}
  renderconfig=INPUTS/(sid+'-render.json');write(renderconfig,config);name='keyif-a05-render-'+sid
  print('RENDER_START',sid,flush=True)
  execute(command(name,BLENDER,'blender',[(E3,True),(INPUTS,True),(EDIT,True),(DECODE,True),(RENDER,False)])+['--background','--factory-startup','--python-exit-code','1','--python',str(E3/'render-evidence.py'),'--','--input',str(renderconfig),'--output',str(RENDER/sid)],name,RENDER/(sid+'.log'))
  rr=RENDER/sid/'receipt.json';render=json.loads(rr.read_text());edit=json.loads((EDIT/sid/'receipt.json').read_text())
  if not render['terminal'] or render['status']!='evidence_only' or len(render['views'])!=3 or any(sha(Path(v['path']))!=v['sha256'] for v in render['views']):raise ValueError('E3 evidence')
  if sha(source)!=edit['output']['sha256'] or sha(ORIGINAL/sid/'primary.glb')!=IDS[sid]:raise ValueError('Post source/output hash')
  manifest.append({'source_id':sid,'source':edit['source'],'output':edit['output'],'licence':'CC BY 4.0','licence_url':'https://creativecommons.org/licenses/by/4.0/','author':'Amazon.com','modification':'brand mark removed from texture','inspection_receipt':str(INSPECT/'run-01'/sid/'receipt.json'),'render_receipt':{'path':str(rr),'sha256':sha(rr)},'visual_pass':False,'import_ready':False})
  print('RENDER_COMPLETE',sid,'views=3',flush=True)
 with (RENDER/'final-manifest-v1.jsonl').open('x') as f:f.write(''.join(json.dumps(r)+'\n' for r in manifest))
 summary={'edited':2,'numeric_pass':2,'rendered':2,'views':6,'originals_unchanged':all(sha(ORIGINAL/sid/'primary.glb')==digest for sid,digest in IDS.items()),'visual_pass':0,'import_ready':0}
 write(RENDER/'SUMMARY.json',summary);print('COMPLETE',json.dumps(summary),flush=True)
if __name__=='__main__':main()
