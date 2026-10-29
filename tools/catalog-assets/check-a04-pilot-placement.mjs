/** Local post-copy math only. Never normalizes, rewrites receipts, invokes Docker or SSH. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import * as worker from '../../apps/worker/dist/glb.js';
import {VERSION,PIN,WRITER_GENERATOR,hash,MAX_BYTES,parseGlb,PRESERVE_TOLERANCE} from './normalize-origin.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const require=createRequire(path.join(root,'package.json'));
const fail=code=>{throw Error(code);};
const close=(a,b,code,tolerance=1e-6)=>{if(!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a-b)>tolerance)fail(code);};
async function localFile(directory,name){
 const file=path.join(directory,name),info=await fs.lstat(file),resolved=await fs.realpath(file);
 if(info.isSymbolicLink()||!info.isFile()||info.size>MAX_BYTES||!resolved.startsWith(directory+path.sep))fail('UNSAFE_LOCAL_COPY');
 return fs.readFile(file);
}
async function placementMath(){
 const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'a04-pilot-math-'));
 try{
  const ts=require('typescript');
  const engineUrl=pathToFileURL(path.join(root,'packages/scene-engine/dist/index.js')).href;
  for(const name of ['buildPlacedItem','heightRules']){
   const source=await fs.readFile(path.join(root,'apps/web/src/editor',name+'.ts'),'utf8');
   const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,verbatimModuleSyntax:false}}).outputText
    .replaceAll("'@keyif/scene-engine'",JSON.stringify(engineUrl)).replace("'./heightRules'","'./heightRules.mjs'");
   await fs.writeFile(path.join(temporary,name+'.mjs'),js,{flag:'wx'});
  }
  const {buildPlacedItem}=await import(pathToFileURL(path.join(temporary,'buildPlacedItem.mjs')));
  const {validateScene}=await import(engineUrl);
  return {buildPlacedItem,validateScene};
 }finally{await fs.rm(temporary,{recursive:true});}
}
export async function checkPilotPlacement(directory,contracts,{cohort=false}={}){
 const base=await fs.realpath(directory),rows=contracts.filter(r=>r.pilot_expected_status==='staged');
 if(cohort){if(contracts.length<1||contracts.length>300||!rows.length||new Set(contracts.map(r=>r.source_id)).size!==contracts.length)fail('COHORT_SET_MISMATCH');}
 else if(contracts.length!==7||rows.length!==6||new Set(contracts.map(r=>r.source_id)).size!==7)fail('PILOT_SET_MISMATCH');
 const {buildPlacedItem,validateScene}=await placementMath();
 const toolSha=hash(await fs.readFile(path.join(root,'tools/catalog-assets/normalize-origin.mjs')));
 const results=[];
 for(const row of rows){
  // Cohort mode records each row's failure instead of stopping; pilot mode stays fail-fast.
  try{results.push(await checkRow(row));}catch(error){if(!cohort)throw error;results.push({source_id:row.source_id,anchor:row.anchor,placement_ok:false,reason:error.message,math_only:true,import_ready:false});}
 }
 const passed=results.filter(r=>r.placement_ok).length;
 return {results,summary:{mode:cohort?'cohort':'pilot',staged_checked:results.length,placement_passed:passed,placement_failed:results.length-passed,import_ready:0,math_only:true}};
 async function checkRow(row){
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(row.source_id)||!['FLOOR','WALL','CEILING'].includes(row.anchor))fail('UNSUPPORTED_PILOT_CONTRACT');
  const candidate=path.join(base,row.source_id),info=await fs.lstat(candidate),local=await fs.realpath(candidate);
  if(info.isSymbolicLink()||!info.isDirectory()||!local.startsWith(base+path.sep))fail('UNSAFE_LOCAL_COPY');
  const receiptBytes=await localFile(local,'receipt.json'),receipt=JSON.parse(receiptBytes),bytes=await localFile(local,'staged.glb');
  if(receipt.schema_version!==1||receipt.recipe_version!==VERSION||receipt.status!=='staged'||receipt.terminal!==true
   ||receipt.source_id!==row.source_id||receipt.action!==row.pilot_expected_action||receipt.tool_sha256!==toolSha
   ||receipt.import_ready!==false||receipt.visual_pass!==false||receipt.provenance_pass!==false||receipt.source_hash_unchanged!==true
   ||receipt.metadata?.root_approval!=='approved'||receipt.metadata.anchor!==row.anchor
   ||receipt.metadata.placement_evidence?.approved!==true||receipt.metadata.front_evidence?.approved!==true
   ||receipt.source?.sha256!==row.input_sha256||receipt.metadata.input_sha256!==row.input_sha256
   ||receipt.source_asset_generator!==row.source_asset_generator
   ||receipt.output_asset_generator!==(receipt.action==='preserve_bytes'?row.source_asset_generator:WRITER_GENERATOR))fail('LOCAL_RECEIPT_MISMATCH');
  const runtime=receipt.runtime;
  if(runtime?.imageId!==PIN.imageId||runtime?.workerModule!==PIN.workerModule||runtime?.workerSha256!==PIN.workerSha256
   ||!isDeepStrictEqual([...(runtime?.exports??[])].sort(),[...PIN.exports].sort()))fail('LOCAL_RUNTIME_PIN_MISMATCH');
  // receipt.output.path is the original remote path: never resolve, follow or rewrite it.
  if(bytes.length!==receipt.output?.bytes||hash(bytes)!==receipt.output?.sha256)fail('LOCAL_OUTPUT_HASH_MISMATCH');
  if(receipt.action==='preserve_bytes'&&hash(bytes)!==row.input_sha256)fail('PRESERVED_BYTES_CHANGED');
  if((parseGlb(bytes).json.asset.generator??null)!==receipt.output_asset_generator)fail('LOCAL_GENERATOR_MISMATCH');
  const bounds=worker.computeBounds(await worker.readGlb(bytes));
  if(!bounds)fail('LOCAL_BOUNDS_MISSING');
  for(let i=0;i<3;i++)for(const side of ['min','max'])close(bounds[side][i],receipt.proof?.final?.bounds?.[side]?.[i],'LOCAL_PROOF_BOUNDS_MISMATCH');
  const originTolerance=receipt.action==='preserve_bytes'?PRESERVE_TOLERANCE:1e-6;
  close((bounds.min[0]+bounds.max[0])/2,0,'LOCAL_ORIGIN_MISMATCH',originTolerance);
  close(bounds.min[1],0,'LOCAL_ORIGIN_MISMATCH',originTolerance);close((bounds.min[2]+bounds.max[2])/2,0,'LOCAL_ORIGIN_MISMATCH',originTolerance);
  const dims={width:bounds.max[0]-bounds.min[0],depth:bounds.max[2]-bounds.min[2],height:bounds.max[1]-bounds.min[1]};
  if(!Object.values(dims).every(v=>Number.isFinite(v)&&v>0))fail('LOCAL_DIMENSIONS_INVALID');
  for(const key of ['width','depth','height'])close(dims[key],row.expected_dimensions[key],'LOCAL_EXTENTS_CHANGED',Math.max(1e-6,row.expected_dimensions[key]*1e-6));
  const width=Math.max(8,dims.width+4),depth=Math.max(8,dims.depth+4),ceilingHeight=Math.max(4,dims.height+2);
  const room={schemaVersion:1,source:'CONFIGURATOR_RECT',originClass:'C',floorPolygon:[[0,0],[width,0],[width,depth],[0,depth]],ceilingHeight,openings:[],capturedObjects:[],raisedAreas:[],ceilingAreas:[]};
  const scene={schemaVersion:1,roomId:'synthetic-placement-room',items:[]};
  const product={id:row.source_id,...dims,anchorType:row.anchor,fixtureType:'NONE',asset:{version:1}};
  const item=buildPlacedItem(room,scene,product,{position:{x:width/2,y:0.5,z:row.anchor==='WALL'?.01:depth/2},rotationY:0});
  let contact;
  if(row.anchor==='FLOOR'){contact=item.position.y+bounds.min[1];close(contact,0,'FLOOR_CONTACT_MISMATCH',originTolerance);}
  else if(row.anchor==='CEILING'){contact=item.position.y+bounds.max[1]-ceilingHeight;close(contact,0,'CEILING_REACH_MISMATCH');}
  else{close(item.rotationY,0,'WALL_ROTATION_MISMATCH');if(item.wallIndex!==0)fail('WALL_INDEX_MISMATCH');contact=item.position.z+bounds.min[2];close(contact,0,'WALL_BACK_PLANE_MISMATCH');}
  const validation=validateScene(room,{...scene,items:[item]},new Map([[row.source_id,{productId:row.source_id,...dims,anchorType:row.anchor}]]),{skipWalkway:true});
  if(!validation.ok)fail('PLACEMENT_VALIDATION_BLOCKED');
  if(hash(await fs.readFile(path.join(local,'receipt.json')))!==hash(receiptBytes)||hash(await fs.readFile(path.join(local,'staged.glb')))!==hash(bytes))fail('LOCAL_COPY_CHANGED');
  return {source_id:row.source_id,anchor:row.anchor,action:receipt.action,contact_residual_metres:contact,placement_ok:true,math_only:true,import_ready:false};
 }
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 try{
  const args=process.argv.slice(2),options={};
  for(let i=0;i<args.length;i+=2){if(!['--directory','--contracts','--mode'].includes(args[i])||!args[i+1]||options[args[i]])fail('CLI_ARGUMENTS');options[args[i]]=args[i+1];}
  if(!options['--directory']||!options['--contracts']||!['pilot','cohort',undefined].includes(options['--mode']))fail('CLI_ARGUMENTS');
  const contracts=(await fs.readFile(options['--contracts'],'utf8')).split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
  const checked=await checkPilotPlacement(options['--directory'],contracts,{cohort:options['--mode']==='cohort'});
  for(const row of checked.results)console.log(JSON.stringify(row));console.log(JSON.stringify(checked.summary));
  if(checked.summary.placement_failed)process.exitCode=1;
 }catch(error){console.error(JSON.stringify({status:'failed',reason:error.message}));process.exitCode=1;}
}
