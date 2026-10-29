import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

export const RECIPE='a02-uniform-minimax-v1';
const MAX_BYTES=128*1024**2;
const AXES=['width','depth','height'];
const HOLDS=new Set(['toaster-2-slot','fan-pedestal','sink-kitchen-steel']);
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw Error(code);};
const finite=n=>typeof n==='number' && Number.isFinite(n);
const overlaps=(a,b)=>a===b || a.startsWith(b+path.sep) || b.startsWith(a+path.sep);
function dimensions(value){
 if(!value || !AXES.every(k=>finite(value[k]) && value[k]>0))fail('INVALID_DIMENSIONS');
}
export function axisErrors(actual,target){
 dimensions(actual);dimensions(target);
 return Object.fromEntries(AXES.map(k=>[k,Math.abs(actual[k]/target[k]-1)]));
}
export function fitScale(actual,target){
 const before=axisErrors(actual,target);
 if(Object.values(before).every(n=>n<=.1))return {scale:1,action:'preserve',errors:before,max_relative_error:Math.max(...Object.values(before))};
 const q=AXES.map(k=>actual[k]/target[k]);
 if(!q.every(n=>finite(n) && n>0))fail('INVALID_RATIO');
 const low=Math.min(...q),high=Math.max(...q);
 // Dividing before summing avoids overflowing two otherwise finite ratios.
 const scale=1/(low/2+high/2);
 if(!finite(scale) || scale<=0)fail('INVALID_SCALE');
 const errors=axisErrors(Object.fromEntries(AXES.map(k=>[k,actual[k]*scale])),target);
 return {scale,action:Object.values(errors).every(n=>n<=.1)?'uniform_fit':'quarantine',errors,max_relative_error:Math.max(...Object.values(errors))};
}

export function parseGlb(bytes){
 if(bytes.length<20 || bytes.length>MAX_BYTES || bytes.readUInt32LE(0)!==0x46546c67 || bytes.readUInt32LE(4)!==2 || bytes.readUInt32LE(8)!==bytes.length)fail('INVALID_GLB');
 let json,bin=Buffer.alloc(0),offset=12;
 while(offset<bytes.length){
  if(offset+8>bytes.length)fail('INVALID_GLB_CHUNK');
  const length=bytes.readUInt32LE(offset),type=bytes.readUInt32LE(offset+4);offset+=8;
  if(length%4 || offset+length>bytes.length)fail('INVALID_GLB_CHUNK');
  const data=bytes.subarray(offset,offset+length);offset+=length;
  if(type===0x4e4f534a && !json)json=JSON.parse(data.toString('utf8'));
  else if(type===0x004e4942 && !bin.length)bin=data;
  else fail('UNSUPPORTED_GLB_CHUNK');
 }
 if(!json || json.asset?.version!=='2.0')fail('INVALID_GLB_JSON');
 return {json,bin};
}
function scanExtensions(value){
 if(!value || typeof value!=='object')return;
 if(value.extensions && Object.keys(value.extensions).length)fail('UNSUPPORTED_EXTENSION');
 for(const child of Object.values(value))scanExtensions(child);
}
export function supported(raw){
 const j=raw.json;
 if((j.extensionsUsed?.length??0) || (j.extensionsRequired?.length??0))fail('UNSUPPORTED_EXTENSION');
 scanExtensions(j);
 if(j.skins?.length || j.nodes?.some(n=>n.skin!==undefined))fail('SKIN_UNSUPPORTED');
 if(j.animations?.length)fail('ANIMATION_UNSUPPORTED');
 if(j.scenes?.length!==1 || j.scene!==0 || !Array.isArray(j.scenes[0].nodes) || !j.scenes[0].nodes.length)fail('AMBIGUOUS_SCENES');
 if(!Array.isArray(j.nodes) || !j.nodes.length)fail('NO_NODES');
 if(j.buffers?.length!==1 || j.buffers[0].uri || !Number.isSafeInteger(j.buffers[0].byteLength) || j.buffers[0].byteLength>raw.bin.length)fail('EXTERNAL_OR_INVALID_BUFFER');
 if(j.images?.some(i=>i.uri || !Number.isInteger(i.bufferView)))fail('EXTERNAL_IMAGE');
 const usedViews=new Set([...(j.accessors??[]).map(a=>a.bufferView),...(j.images??[]).map(i=>i.bufferView)]);
 if((j.bufferViews??[]).some((_,i)=>!usedViews.has(i)))fail('UNREFERENCED_BUFFER_VIEW');
 const seen=new Set();
 function visit(id){
  if(!Number.isInteger(id) || !j.nodes[id] || seen.has(id))fail('AMBIGUOUS_NODE_PARENTS');
  seen.add(id);
  for(const child of j.nodes[id].children??[])visit(child);
 }
 for(const id of j.scenes[0].nodes)visit(id);
 if(seen.size!==j.nodes.length)fail('UNREACHABLE_NODES');
 // Sparse or padded matrix accessors are deliberately outside this small tool.
 for(const a of j.accessors??[])if(a.sparse || !['SCALAR','VEC2','VEC3','VEC4','MAT4'].includes(a.type))fail('UNSUPPORTED_ACCESSOR');
}
function viewBytes(raw,id){
 const v=raw.json.bufferViews?.[id];
 if(!v || (v.buffer??0)!==0 || !Number.isSafeInteger(v.byteLength) || v.byteLength<0 || !Number.isSafeInteger(v.byteOffset??0) || (v.byteOffset??0)<0 || (v.byteOffset??0)+v.byteLength>raw.bin.length)fail('INVALID_BUFFER_VIEW');
 return raw.bin.subarray(v.byteOffset??0,(v.byteOffset??0)+v.byteLength);
}
function accessorBytes(raw,a){
 const component={5120:1,5121:1,5122:2,5123:2,5125:4,5126:4}[a.componentType];
 const components={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16}[a.type];
 if(!component || !components || !Number.isSafeInteger(a.count) || a.count<0)fail('INVALID_ACCESSOR');
 const view=raw.json.bufferViews?.[a.bufferView],bytes=viewBytes(raw,a.bufferView);
 const width=component*components,stride=view.byteStride??width,start=a.byteOffset??0;
 if(!Number.isSafeInteger(stride) || stride<width || !Number.isSafeInteger(start) || start<0 || (a.count && start+(a.count-1)*stride+width>bytes.length) || a.count*width>MAX_BYTES)fail('INVALID_ACCESSOR_LAYOUT');
 const packed=Buffer.alloc(a.count*width);
 for(let i=0;i<a.count;i++)bytes.copy(packed,i*width,start+i*stride,start+i*stride+width);
 return packed;
}
export function contentSnapshot(raw){
 // Normalize physical packing and only the three specified omitted glTF defaults.
 // All scene/node/mesh/material properties,
 // accessor metadata and logical bytes, and embedded image bytes remain checked.
 const j=structuredClone(raw.json);
 // Omission alone is equivalent to the normative default. Explicit values,
 // including null/invalid values, are retained for exact comparison. Reinsert
 // only these keys in fixed order so equivalent snapshots also hash identically.
 for(const mesh of j.meshes??[])for(const primitive of mesh.primitives??[]){
  const mode=Object.hasOwn(primitive,'mode')?primitive.mode:4;
  delete primitive.mode;primitive.mode=mode;
 }
 for(const sampler of j.samplers??[]){
  const wrapS=Object.hasOwn(sampler,'wrapS')?sampler.wrapS:10497;
  const wrapT=Object.hasOwn(sampler,'wrapT')?sampler.wrapT:10497;
  delete sampler.wrapS;delete sampler.wrapT;
  sampler.wrapS=wrapS;sampler.wrapT=wrapT;
 }
 if(j.asset)delete j.asset.generator;
 j.buffers=j.buffers?.map(({byteLength,...rest})=>rest);
 j.accessors=j.accessors?.map((a,i)=>{
  const {bufferView,byteOffset,...rest}=a;
  return {...rest,data_sha256:sha256(accessorBytes(raw,raw.json.accessors[i]))};
 });
 j.images=j.images?.map((image,i)=>{
  const {bufferView,...rest}=image;
  return {...rest,image_sha256:sha256(viewBytes(raw,raw.json.images[i].bufferView))};
 });
 // Reject opaque metadata on views rather than silently ignoring it in comparison.
 for(const v of j.bufferViews??[])if(Object.keys(v).some(k=>!['buffer','byteOffset','byteLength','byteStride','target'].includes(k)))fail('UNSUPPORTED_BUFFER_VIEW_METADATA');
 delete j.bufferViews;
 return j;
}
function nodeEvidence(doc){
 const root=doc.getRoot(),nodes=root.listNodes();
 return nodes.map(n=>({name:n.getName(),translation:n.getTranslation(),rotation:n.getRotation(),scale:n.getScale(),matrix:n.getMatrix(),children:n.listChildren().map(c=>nodes.indexOf(c)),parent:n.getParentNode()?nodes.indexOf(n.getParentNode()):null}));
}
export function geometry(doc,w){
 const root=doc.getRoot();
 if(root.listScenes().length!==1 || !root.getDefaultScene())fail('AMBIGUOUS_SCENES');
 let positions=0,triangles=0;
 for(const m of root.listMeshes())for(const p of m.listPrimitives()){
  const a=p.getAttribute('POSITION');
  if(!a || a.getType()!=='VEC3' || !a.getCount())fail('INVALID_POSITION');
  for(let i=0;i<a.getCount();i++){const xyz=[];a.getElement(i,xyz);if(xyz.length!==3 || !xyz.every(finite))fail('NONFINITE_POSITION');positions++;}
  const indices=p.getIndices(),count=indices?.getCount()??a.getCount();
  if(indices)for(let i=0;i<count;i++)if(!Number.isInteger(indices.getScalar(i)) || indices.getScalar(i)<0 || indices.getScalar(i)>=a.getCount())fail('INVALID_INDEX');
  if(p.getMode()===4)triangles+=Math.floor(count/3);
  else if([5,6].includes(p.getMode()))triangles+=Math.max(0,count-2);
  else fail('NON_TRIANGLE_PRIMITIVE');
 }
 if(!positions || !triangles)fail('NO_GEOMETRY');
 for(const n of root.listNodes())if(![...n.getTranslation(),...n.getRotation(),...n.getScale(),...n.getMatrix()].every(finite))fail('NONFINITE_NODE_TRANSFORM');
 const bounds=w.computeBounds(doc);
 if(!bounds || !['min','max'].every(k=>Array.isArray(bounds[k]) && bounds[k].length===3 && bounds[k].every(finite)))fail('INVALID_BOUNDS');
 const size={width:bounds.max[0]-bounds.min[0],height:bounds.max[1]-bounds.min[1],depth:bounds.max[2]-bounds.min[2]};
 dimensions(size);
 return {bounds,dimensions:size,positions,triangles,nodes:nodeEvidence(doc)};
}
function near(a,b){return finite(a) && finite(b) && Math.abs(a-b)<=Math.max(1e-7,Math.abs(b)*1e-6);}
function attachment(bounds,mount){
 const axis=mount==='floor'?1:2;
 const sides=mount==='floor'?['min']:['min','max'];
 const matching=sides.filter(side=>Math.abs(bounds[side][axis])<=1e-4);
 if(matching.length!==1)fail('UNRESOLVED_ATTACHMENT_PLANE');
 const side=matching[0];
 return {axis:mount==='floor'?'Y':'Z',side,coordinate:bounds[side][axis],origin:[0,0,0],
  front_evidence:'source orientation retained; semantic front not inferred',positive_Z_basis:[0,0,1]};
}
export async function transform(bytes,input,w){
 const raw=parseGlb(bytes);supported(raw);
 const beforeSnapshot=contentSnapshot(raw),doc=await w.readGlb(bytes),source=geometry(doc,w);
 try{
 source.nominal_axis_errors=axisErrors(source.dimensions,input.target_dimensions);
 const anchor=attachment(source.bounds,input.mount),fit=fitScale(source.dimensions,input.target_dimensions);
 if(fit.action==='quarantine')return {status:'quarantined',reason:'NOMINAL_UNIFORM_FIT_INFEASIBLE',source,anchor,fit};
 let output=bytes;
 if(fit.action==='uniform_fit'){
  const scene=doc.getRoot().getDefaultScene(),children=[...scene.listChildren()];
  const wrapper=doc.createNode('a02-uniform-origin').setScale([fit.scale,fit.scale,fit.scale]);
  for(const child of children){scene.removeChild(child);wrapper.addChild(child);}
  scene.addChild(wrapper);output=Buffer.from(await w.writeGlb(doc));
 }
 const finalRaw=parseGlb(output);supported(finalRaw);
 const compareRaw={...finalRaw,json:structuredClone(finalRaw.json)};
 if(fit.action==='uniform_fit'){
  const nodes=compareRaw.json.nodes,wrapper=nodes.pop();
  const expectedRoots=raw.json.scenes[0].nodes;
  if(!wrapper || !isDeepStrictEqual(compareRaw.json.scenes[0].nodes,[nodes.length]) || !isDeepStrictEqual(wrapper.children,expectedRoots)
   || !isDeepStrictEqual(wrapper.scale,[fit.scale,fit.scale,fit.scale])
   || Object.keys(wrapper).some(k=>!['name','scale','children'].includes(k)))fail('WRAPPER_PRESERVATION_FAILURE');
  compareRaw.json.scenes[0].nodes=expectedRoots;
 }
 if(!isDeepStrictEqual(beforeSnapshot,contentSnapshot(compareRaw)))fail('CONTENT_PRESERVATION_FAILURE');
 const finalDoc=await w.readGlb(output),final=geometry(finalDoc,w);
 const errors=axisErrors(final.dimensions,input.target_dimensions);
 if(Object.values(errors).some(n=>n>.1))fail('OUTPUT_NOMINAL_MISMATCH');
 for(const side of ['min','max'])for(let i=0;i<3;i++)if(!near(final.bounds[side][i],source.bounds[side][i]*fit.scale))fail('OUTPUT_BOUNDS_MISMATCH');
 const finalAnchor=attachment(final.bounds,input.mount);
 if(finalAnchor.side!==anchor.side || !near(finalAnchor.coordinate,anchor.coordinate*fit.scale))fail('ATTACHMENT_CHANGED');
 // Raw snapshot verifies serialized properties; Document evidence verifies the
 // actual reader's transforms and parent mapping, including all original nodes.
 const oldNodes=source.nodes,newNodes=final.nodes;
 for(let i=0;i<oldNodes.length;i++){
  const expected={...oldNodes[i],parent:oldNodes[i].parent??(fit.action==='uniform_fit'?oldNodes.length:null)};
  if(!isDeepStrictEqual(newNodes[i],expected))fail('NODE_TRANSFORM_OR_PARENT_CHANGED');
 }
 return {status:'staged',action:fit.action,source,final,anchor,final_anchor:finalAnchor,fit:{...fit,errors,max_relative_error:Math.max(...Object.values(errors))},output,
  preservation:{accessors_mesh_materials_images:true,source_content_sha256:sha256(Buffer.from(JSON.stringify(beforeSnapshot))),output_content_sha256:sha256(Buffer.from(JSON.stringify(contentSnapshot(compareRaw))))}};
 }catch(error){error.evidence={source};throw error;}
}
function inputContract(row){
 if(row.schema_version!==1 || typeof row.source_id!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(row.source_id))fail('INVALID_INPUT_ID');
 if(typeof row.source_path!=='string' || !path.isAbsolute(row.source_path) || !/^[a-f0-9]{64}$/.test(row.input_sha256))fail('INVALID_SOURCE_CONTRACT');
 if(!['floor','wall'].includes(row.mount) || typeof row.prior_visual_hold!=='boolean')fail('UNRESOLVED_METADATA');
 dimensions(row.target_dimensions);
}
async function exclusive(file,bytes){
 const temporary=file+'.'+randomUUID()+'.tmp';
 const handle=await fs.open(temporary,'wx');
 try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
 try{await fs.link(temporary,file);}finally{await fs.unlink(temporary);}
}
export async function verifyReceipt(directory){
 const receiptPath=path.join(directory,'receipt.json');
 if((await fs.lstat(receiptPath)).isSymbolicLink())fail('INVALID_RECEIPT');
 const receipt=JSON.parse(await fs.readFile(receiptPath,'utf8'));
 if(receipt.schema_version!==1 || receipt.recipe_version!==RECIPE || receipt.terminal!==true || !['staged','quarantined'].includes(receipt.status))fail('INCOMPLETE_RECEIPT');
 if(receipt.status==='staged'){
  const file=path.join(directory,'staged.glb');
  if(!receipt.output || (await fs.lstat(file)).isSymbolicLink() || await fs.realpath(receipt.output.path)!==await fs.realpath(file))fail('INVALID_OUTPUT_PATH');
  const bytes=await fs.readFile(file);
  if(bytes.length!==receipt.output.bytes || sha256(bytes)!==receipt.output.sha256)fail('OUTPUT_HASH_MISMATCH');
 }else if(receipt.output!==null)fail('INVALID_QUARANTINE_OUTPUT');
 return receipt;
}
export async function run(inputFile,outDir,moduleFile,pinFile){
 const row=JSON.parse(await fs.readFile(inputFile,'utf8'));inputContract(row);
 const source=await fs.realpath(row.source_path),parent=await fs.realpath(path.dirname(path.resolve(outDir))),out=path.join(parent,path.basename(outDir));
 if(overlaps(out,path.dirname(source)) || overlaps(out,await fs.realpath(inputFile)) || overlaps(out,await fs.realpath(moduleFile)) || overlaps(out,await fs.realpath(pinFile)))fail('INPUT_OUTPUT_OVERLAP');
 const size=(await fs.stat(source)).size;if(size>MAX_BYTES)fail('SOURCE_TOO_LARGE');
 const bytes=await fs.readFile(source);if(sha256(bytes)!==row.input_sha256)fail('INPUT_HASH_MISMATCH');
 const pin=JSON.parse(await fs.readFile(pinFile,'utf8')),module=await fs.realpath(moduleFile),moduleBytes=await fs.readFile(module);
 if(sha256(moduleBytes)!==pin.workerSha256 || !/^sha256:[a-f0-9]{64}$/.test(pin.imageId))fail('RUNTIME_PIN_MISMATCH');
 const w=await import(pathToFileURL(module));
 if(!isDeepStrictEqual(Object.keys(w).sort(),[...pin.exports].sort()))fail('RUNTIME_EXPORT_MISMATCH');
 await fs.mkdir(out);
 const toolHash=sha256(await fs.readFile(fileURLToPath(import.meta.url)));
 const receipt={schema_version:1,recipe_version:RECIPE,tool_sha256:toolHash,source_id:row.source_id,input_sha256:row.input_sha256,source_path:source,metadata:row,runtime:pin,units:'metres',dimension_kind:'generated_nominal_not_manufacturer_measurement',target_dimensions:row.target_dimensions,
  prior_visual_hold:row.prior_visual_hold || HOLDS.has(row.source_id),needs_visual_review:true,numeric_pass:false,provenance_pass:false,visual_pass:false,import_ready:false};
 receipt.identity=sha256(Buffer.from(JSON.stringify([row.source_id,row.input_sha256,RECIPE,toolHash,pin, row.target_dimensions,row.mount])));
 let result;
 try{result=await transform(bytes,row,w);}catch(e){result={...e.evidence,status:'quarantined',reason:e.message};}
 if(sha256(await fs.readFile(source))!==row.input_sha256)fail('SOURCE_CHANGED');
 if(sha256(await fs.readFile(module))!==pin.workerSha256)fail('RUNTIME_CHANGED');
 const {output,...evidence}=result;
 Object.assign(receipt,evidence,{terminal:true,source_hash_unchanged:true});
 if(output){
  await exclusive(path.join(out,'staged.glb'),output);
  // Published bytes are verified too; a file alone never grants completion.
  if(sha256(await fs.readFile(path.join(out,'staged.glb')))!==sha256(output))fail('PUBLISHED_HASH_MISMATCH');
  receipt.output={path:path.join(out,'staged.glb'),sha256:sha256(output),bytes:output.length};
 }else receipt.output=null;
 await exclusive(path.join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');
 return receipt;
}
async function main(){
 const options={},args=process.argv.slice(2);
 for(let i=0;i<args.length;i+=2){if(!['--input','--output','--worker-module','--runtime-receipt'].includes(args[i]) || !args[i+1] || options[args[i]])fail('CLI_ARGUMENTS');options[args[i]]=args[i+1];}
 if(Object.keys(options).length!==4)fail('CLI_ARGUMENTS');
 const receipt=await run(options['--input'],options['--output'],options['--worker-module'],options['--runtime-receipt']);
 console.log(JSON.stringify({source_id:receipt.source_id,status:receipt.status,reason:receipt.reason??null,output:receipt.output}));
}
if(process.argv[1]===fileURLToPath(import.meta.url))await main();
