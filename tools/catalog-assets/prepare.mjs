import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {fork} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
export const VERSION='a01-v1';
export const hash=b=>createHash('sha256').update(b).digest('hex');
export function validId(s){return typeof s==='string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(s) && s!=='.' && s!=='..';}
export function overlap(a,b){return a===b || a.startsWith(b+path.sep) || b.startsWith(a+path.sep);}
export async function atomic(p,b){const t=p+'.'+randomUUID()+'.tmp';await fs.writeFile(t,b,{flag:'wx'});try{await fs.link(t,p);}finally{await fs.unlink(t);}}
function validateReport(r){
 const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
 const vector=value=>Array.isArray(value) && value.length===3 && value.every(Number.isFinite);
 if(!object(r) || !['triangleCount','meshCount','textureCount'].every(k=>Number.isSafeInteger(r[k]) && r[k]>=0)
  || !Number.isFinite(r.maxTextureSize) || r.maxTextureSize<0
  || !object(r.size) || !['width','depth','height'].every(k=>Number.isFinite(r.size[k]))
  || !object(r.bounds) || !vector(r.bounds.min) || !vector(r.bounds.max)
  || r.bounds.min.some((x,i)=>x>r.bounds.max[i]))throw Error('INVALID_INSPECT_REPORT');
}
export async function measure(w,b,limit,original){
 const d=await w.readGlb(b), root=d.getRoot();
 // Read source evidence before adding an inspection-only scene for baseline
 // bounds. Optional legacy inspector fields are never an authority for this gate.
 const defaultScene=root.getDefaultScene();
 const hasDefaultScene=defaultScene!==null && defaultScene!==undefined;
 let primitivesWithoutNormals=0;
 const errors=[];
 for(const m of root.listMeshes())for(const p of m.listPrimitives()){
  if(!p.getAttribute('NORMAL'))primitivesWithoutNormals++;
  const a=p.getAttribute('POSITION');if(!a || a.getType()!=='VEC3')errors.push('POSITION_MISSING');
  else for(let i=0;i<a.getCount();i++){const v=[];a.getElement(i,v);if(!v.every(Number.isFinite))errors.push('NONFINITE_POSITION');}
 }
 const report=await w.inspectGlb(d);
 validateReport(report);
 const r={...report,hasDefaultScene,primitivesWithoutNormals};
 if(!hasDefaultScene){
  let scene=root.listScenes()[0];
  if(!scene){scene=d.createScene('inspection-only');for(const node of root.listNodes())if(!node.getParentNode())scene.addChild(node);}
  root.setDefaultScene(scene);
  r.bounds=w.computeBounds(d);
  if(!r.bounds || !Array.isArray(r.bounds.min) || !Array.isArray(r.bounds.max))throw Error('INVALID_INSPECT_REPORT');
  r.size={width:r.bounds.max[0]-r.bounds.min[0],height:r.bounds.max[1]-r.bounds.min[1],depth:r.bounds.max[2]-r.bounds.min[2]};
  validateReport(r);
 }
 if(!hasDefaultScene || primitivesWithoutNormals)errors.push('SCENE_NORMALS');
 if(r.triangleCount<1||r.triangleCount>limit)errors.push('TRIANGLES');
 if(r.maxTextureSize>(limit===25000?1024:2048))errors.push('TEXTURE');
 if(b.length>5*1024**2)errors.push('BYTES');
 for(const k of ['width','depth','height'])if(r.size[k]<=0)errors.push('EXTENTS');
 for(const side of ['min','max'])for(let i=0;i<3;i++){
  const x=r.bounds[side][i];
  if(original && Math.abs(x-original[side][i])>Math.max(1e-4,(original.max[i]-original.min[i])*.001))errors.push('BOUNDS_DRIFT');
 }
 return {errors:[...new Set(errors)],stats:r,sha256:hash(b),bytes:b.length};
}
export async function download(relative,destination){
 const base='https://amazon-berkeley-objects.s3.amazonaws.com/';
 if(typeof relative!=='string'||!/^3dmodels\/original\/[A-Za-z0-9_./-]+\.glb$/.test(relative)||relative.split('/').some(x=>!x||x==='.'||x==='..'))throw Error('DOWNLOAD_PATH');
 for(let attempt=1;attempt<=3;attempt++){
  const timer=AbortSignal.timeout(90000);let file;
  try{let url=new URL(relative,base),response;
   for(let redirects=0;redirects<=3;redirects++){
    response=await fetch(url,{redirect:'manual',signal:timer});
    if(response.status<300||response.status>=400)break;
    const location=response.headers.get('location');await response.body?.cancel();
    if(!location||location.startsWith('//')||/^[a-z]+:/i.test(location)||location.includes('..')||location.includes('\\'))throw Error('DOWNLOAD_REDIRECT');
    url=new URL(location,url);if(url.origin!==new URL(base).origin||!url.pathname.startsWith('/3dmodels/original/'))throw Error('DOWNLOAD_REDIRECT');
   }
   if(!response.ok||!response.body)throw Error('DOWNLOAD_HTTP');
   if(Number(response.headers.get('content-length'))>128*1024**2)throw Error('DOWNLOAD_SIZE');
   file=await fs.open(destination,'wx');let bytes=0;
   for await(const chunk of response.body){bytes+=chunk.length;if(bytes>128*1024**2)throw Error('DOWNLOAD_SIZE');await file.write(chunk);}
   await file.close();return;
  }catch(e){await file?.close().catch(()=>{});await fs.unlink(destination).catch(()=>{});if(attempt===3)throw Error(timer.aborted?'download_timeout':'download_failure');}
 }
}
// Resolve once even when spawn fails without an exit event. Wait for process
// termination on normal results; a message alone does not prove completion.
export function runChild(message, {execPath=process.execPath, timeoutMs=180000}={}){
 return new Promise(resolve=>{
  let c, timer, settled=false, response;
  const live=()=>c && c.pid && c.exitCode===null && c.signalCode===null && !c.killed;
  const settle=(result,kill=false)=>{
   if(settled)return;
   settled=true;clearTimeout(timer);
   if(kill && live())c.kill('SIGKILL');
   resolve(result);
  };
  try{
   c=fork(fileURLToPath(import.meta.url),['--child'],{execPath,execArgv:['--max-old-space-size=768'],env:{},stdio:['ignore','ignore','ignore','ipc']});
   timer=setTimeout(()=>settle({status:'decode_timeout'},true),timeoutMs);
   c.on('message',m=>{if(!settled)response=m;});
   c.on('error',()=>settle({status:'child_start_failure'},true));
   const ended=(code,signal)=>settle(code===0 && response?response:{status:signal==='SIGKILL'?'decode_oom_or_killed':'incomplete_child'});
   c.on('exit',ended);c.on('close',ended);
   try{c.send(message,error=>{if(error)settle({status:'child_send_failure'},true);});}
   catch{settle({status:'child_send_failure'},true);}
  }catch{settle({status:'child_start_failure'},true);}
 });
}
async function child(){
 process.on('message',async ({row,module,expected,mode,dir})=>{try{
  if(hash(await fs.readFile(module))!==expected)throw Error('RUNTIME_HASH');
  const w=await import(pathToFileURL(module));const input=await fs.readFile(row.source_path);
  if(input.length>128*1024**2)throw Error('INPUT_SIZE');
  const initial=await measure(w,input,50000);let bytes=input, primary=initial,recipe='preserve';
  if(initial.errors.some(x=>['NONFINITE_POSITION','POSITION_MISSING','EXTENTS','BOUNDS'].includes(x)))throw Error('INVALID_GEOMETRY');
  if(initial.errors.length && mode==='repair'){
   for(const px of [2048,1536,1024]){
    const fresh=await w.readGlb(input);
    const result=await w.buildMobileDerivative(fresh,{maxTriangles:50000,maxTexturePx:px},input.length);
    const check=await measure(w,Buffer.from(result.buffer),50000,initial.stats.bounds);
    if(!check.errors.length){bytes=Buffer.from(result.buffer);primary=check;recipe=`worker-50000-${px}`;break;}
    primary=check;
   }
  }
  if(primary.errors.length){process.send({status:'validation_failure',reasons:primary.errors,source_stats:initial.stats,input_sha256:hash(input)});return;}
  let mobile=null;const warnings=[];
  if(mode==='repair'){
   for(const px of [1024,768,512]){try{
    const result=await w.buildMobileDerivative(await w.readGlb(bytes),{maxTriangles:25000,maxTexturePx:px},bytes.length);
    const mb=Buffer.from(result.buffer),check=await measure(w,mb,25000,primary.stats.bounds);
    if(check.errors.length){warnings.push({code:'MOBILE_VALIDATION',reasons:check.errors});continue;}
    await atomic(path.join(dir,'mobile.glb'),mb);mobile={...check,path:path.join(dir,'mobile.glb')};break;
   }catch{warnings.push({code:'MOBILE_DERIVATIVE_FAILED'});break;}}
  }
  if(hash(await fs.readFile(row.source_path))!==hash(input))throw Error('SOURCE_CHANGED');
  await atomic(path.join(dir,'primary.glb'),bytes);
  process.send({status:'numeric_pass',input_sha256:hash(input),source_stats:initial.stats,recipe,primary:{...primary,path:path.join(dir,'primary.glb')},mobile,warnings});
 }catch(e){process.send({status:/topology|simplif/i.test(e.message)?'topology_quarantine':'decode_failure',reasons:[/topology|simplif/i.test(e.message)?'LOCKED_BORDER_TOPOLOGY':'WORKER_FAILURE']});}
 finally{process.disconnect();}});
}
async function main(){
 const args=process.argv.slice(2),o={};for(let i=0;i<args.length;i+=2){if(!args[i].startsWith('--')||!args[i+1])throw Error('flag/value required');o[args[i].slice(2)]=args[i+1];}
 for(const k of ['input','output','worker-module','expected-worker-sha256','runtime-receipt','mode'])if(!o[k])throw Error('missing '+k);
 if(!['repair','inspect'].includes(o.mode))throw Error('mode');
 const n=Number(o.concurrency??2);if(!Number.isInteger(n)||n<1||n>4)throw Error('concurrency 1..4');
 const module=await fs.realpath(o['worker-module']), expected=o['expected-worker-sha256'];
 const pin=JSON.parse(await fs.readFile(o['runtime-receipt'],'utf8'));
 if(expected!==pin.workerSha256||hash(await fs.readFile(module))!==expected)throw Error('runtime pin mismatch');
 const w=await import(pathToFileURL(module));if(JSON.stringify(Object.keys(w).sort())!==JSON.stringify([...pin.exports].sort()))throw Error('exports mismatch');
 const rows=(await fs.readFile(o.input,'utf8')).split('\n').filter(Boolean).map(JSON.parse),ids=new Set();
 const parent=await fs.realpath(path.dirname(path.resolve(o.output))),out=path.join(parent,path.basename(o.output));
 for(const r of rows){if(r.schema_version!==1||!validId(r.source_id)||ids.has(r.source_id))throw Error('invalid/duplicate id');ids.add(r.source_id);
  if(!r.source_path){if(!r.abo_relative_path)throw Error('source_path or abo_relative_path required');continue;}
  r.source_path=await fs.realpath(r.source_path);if(overlap(out,path.dirname(r.source_path)))throw Error('input/output overlap');
  if((await fs.stat(r.source_path)).size>128*1024**2)throw Error('input too large');
 }
 if(overlap(out,await fs.realpath(o.input)))throw Error('manifest/output overlap');
 await fs.mkdir(out);await atomic(path.join(out,'runtime.json'),JSON.stringify({...pin,recipe_version:VERSION,mode:o.mode,actualExports:Object.keys(w).sort()}));
 let index=0;const results=[];
 const previous=o.previous?(await fs.readFile(o.previous,'utf8')).split('\n').filter(Boolean).map(JSON.parse):[];
 const latest=new Map(previous.filter(r=>r.terminal).map(r=>[r.source_id,r]));
 await Promise.all(Array.from({length:n},async()=>{while(index<rows.length){const row=rows[index++];
 if(o['failures-only']==='true' && latest.get(row.source_id)?.status==='numeric_pass'){const old=latest.get(row.source_id);try{if(old.mode===o.mode && old.recipe_version===VERSION && old.runtime?.workerSha256===expected && old.runtime?.imageId===pin.imageId && old.tool_sha256===hash(await fs.readFile(fileURLToPath(import.meta.url))) && old.input_sha256===hash(await fs.readFile(row.source_path)) && old.primary.sha256===hash(await fs.readFile(old.primary.path)) && (old.mobile===null || old.mobile.sha256===hash(await fs.readFile(old.mobile.path)))){results.push(old);continue;}}catch{}}
 const downloadDir=path.join(out,row.source_id+'-download');
 if(!row.source_path){await fs.mkdir(downloadDir);row.source_path=path.join(downloadDir,'input.glb');try{await download(row.abo_relative_path,row.source_path);}catch(e){results.push({schema_version:1,source_id:row.source_id,terminal:true,status:e.message,metadata:row,import_ready:false});continue;}}
 const inputHash=hash(await fs.readFile(row.source_path));
 const toolHash=hash(await fs.readFile(fileURLToPath(import.meta.url)));
 const identity=hash(JSON.stringify([row.source_id,inputHash,VERSION,o.mode,toolHash,expected,pin.imageId]));const dir=path.join(out,row.source_id);await fs.mkdir(dir);
 const result=await runChild({row,module,expected,mode:o.mode,dir});
 if(result.status==='numeric_pass' && (!result.primary || !Object.hasOwn(result,'mobile') || result.input_sha256!==inputHash)) {result.status='incomplete_child';delete result.primary;delete result.mobile;}
 const receipt={schema_version:1,source_id:row.source_id,identity,input_sha256:inputHash,recipe_version:VERSION,mode:o.mode,tool_sha256:toolHash,runtime:pin,...result,terminal:true,metadata:row,provenance_pass:false,visual_pass:false,import_ready:false};
 await atomic(path.join(dir,'receipt.json'),JSON.stringify(receipt,null,2));results.push(receipt);
 }}));
 results.sort((a,b)=>a.source_id.localeCompare(b.source_id));await atomic(path.join(out,'results.jsonl'),results.map(r=>JSON.stringify(r)).join('\n')+'\n');
 console.log(JSON.stringify({output:out,count:results.length,numeric_pass:results.filter(r=>r.status==='numeric_pass').length}));
}
if(process.argv[2]==='--child')await child();else if(process.argv[1]===fileURLToPath(import.meta.url))await main();
