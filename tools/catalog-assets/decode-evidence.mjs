import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {createRequire} from 'node:module';

export const VERSION='a03-meshopt-evidence-v1';
export const TRANSPORT='EXT_meshopt_compression';
export const MAX_BYTES=128*1024**2;
export const SUPPORTED=new Set([TRANSPORT,'KHR_mesh_quantization','EXT_texture_webp','KHR_texture_transform','KHR_lights_punctual',
 'KHR_materials_unlit','KHR_materials_pbrSpecularGlossiness','KHR_materials_clearcoat','KHR_materials_emissive_strength',
 'KHR_materials_transmission','KHR_materials_specular','KHR_materials_sheen','KHR_materials_ior','KHR_materials_volume',
 'KHR_materials_anisotropy','KHR_materials_iridescence']);
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw Error(code);};
export const stable=value=>JSON.stringify(value,(_key,v)=>v && Object.getPrototypeOf(v)===Object.prototype?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
export const overlap=(a,b)=>a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep);
export function parseGlb(bytes){
 if(bytes.length<20||bytes.length>MAX_BYTES||bytes.readUInt32LE(0)!==0x46546c67||bytes.readUInt32LE(4)!==2||bytes.readUInt32LE(8)!==bytes.length)fail('INVALID_GLB');
 let offset=12,json,bin;
 while(offset<bytes.length){
  if(offset+8>bytes.length)fail('INVALID_GLB_CHUNK');
  const length=bytes.readUInt32LE(offset),type=bytes.readUInt32LE(offset+4);offset+=8;
  if(length%4||offset+length>bytes.length)fail('INVALID_GLB_CHUNK');
  const data=bytes.subarray(offset,offset+length);offset+=length;
  if(!json&&type===0x4e4f534a&&bin===undefined)json=JSON.parse(data.toString());
  else if(json&&bin===undefined&&type===0x004e4942)bin=data;
  else fail('UNSUPPORTED_GLB_CHUNK');
 }
 if(!json||json.asset?.version!=='2.0'||!bin)fail('INVALID_GLB_JSON');
 return {json,bin};
}
export function sourceContract(raw){
 const j=raw.json;
 if(!Array.isArray(j.buffers)||!j.buffers.length||j.buffers.some(b=>b.uri)||j.images?.some(i=>i.uri))fail('EXTERNAL_RESOURCE');
 const extensions=new Set([...(j.extensionsUsed??[]),...(j.extensionsRequired??[])]);
 function visit(v){
  if(!v||typeof v!=='object')return;
  for(const name of Object.keys(v.extensions??{}))extensions.add(name);
  for(const item of Object.values(v))visit(item);
 }
 visit(j);
 if([...extensions].some(e=>!SUPPORTED.has(e)))fail('UNSUPPORTED_EXTENSION');
 for(const e of extensions)if(!(j.extensionsUsed??[]).includes(e))fail('UNDECLARED_EXTENSION');
 if(j.animations?.length||j.skins?.length||j.nodes?.some(n=>n.skin!==undefined))fail('NONSTATIC_MODEL');
 if(j.scenes?.length!==1||j.scene!==0)fail('AMBIGUOUS_SCENES');
 return [...extensions].sort();
}
function retainedExtensionPayloads(json){
 const evidence=[];
 function visit(value,location){
  if(!value||typeof value!=='object')return;
  for(const [name,data] of Object.entries(value.extensions??{}))if(name!==TRANSPORT)evidence.push({location,name,data});
  if(Array.isArray(value))value.forEach((item,i)=>visit(item,location+'/'+i));
  else for(const [key,item] of Object.entries(value))if(key!=='extensions')visit(item,location+'/'+key);
 }
 visit(json,'');return evidence.sort((a,b)=>(a.location+'/'+a.name).localeCompare(b.location+'/'+b.name));
}
function extensions(doc){return doc.getRoot().listExtensionsUsed().map(e=>({name:e.extensionName,required:e.isRequired()})).filter(e=>e.name!==TRANSPORT).sort((a,b)=>a.name.localeCompare(b.name));}
function removeTransport(doc){
 const matches=doc.getRoot().listExtensionsUsed().filter(e=>e.extensionName===TRANSPORT);
 if(matches.length!==1)fail('MESHOPT_EXTENSION_MISSING');
 matches[0].dispose();
}
function bytesEvidence(array){
 if(!array||!ArrayBuffer.isView(array))fail('ARRAY_EVIDENCE_UNAVAILABLE');
 return {type:array.constructor.name,length:array.length,sha256:hash(Buffer.from(array.buffer,array.byteOffset,array.byteLength))};
}
function dataEvidence(doc){
 const root=doc.getRoot();
 return {
  accessors:root.listAccessors().map(a=>({name:a.getName(),componentType:a.getComponentType(),type:a.getType(),normalized:a.getNormalized(),array:bytesEvidence(a.getArray())})),
  images:root.listTextures().map(t=>({name:t.getName(),mime:t.getMimeType(),image:bytesEvidence(t.getImage())})),
  extensions:extensions(doc)
 };
}
export function numericEvidence(doc,w){
 const root=doc.getRoot();let triangles=0,positions=0;
 if(root.listScenes().length!==1||!root.getDefaultScene())fail('AMBIGUOUS_SCENES');
 for(const m of root.listMeshes())for(const p of m.listPrimitives()){
  const a=p.getAttribute('POSITION');if(!a||a.getType()!=='VEC3'||!a.getCount())fail('INVALID_POSITION');
  for(let i=0;i<a.getCount();i++){const v=[];a.getElement(i,v);if(v.length!==3||!v.every(Number.isFinite))fail('NONFINITE_POSITION');positions++;}
  const indices=p.getIndices(),count=indices?.getCount()??a.getCount();
  if(indices)for(let i=0;i<count;i++){const x=indices.getScalar(i);if(!Number.isInteger(x)||x<0||x>=a.getCount())fail('INVALID_INDEX');}
  if(p.getMode()===4)triangles+=Math.floor(count/3);else if([5,6].includes(p.getMode()))triangles+=Math.max(0,count-2);else fail('NON_TRIANGLE_PRIMITIVE');
 }
 const bounds=w.computeBounds(doc);
 if(!triangles||!positions||!bounds||!['min','max'].every(k=>Array.isArray(bounds[k])&&bounds[k].length===3&&bounds[k].every(Number.isFinite))||bounds.min.some((v,i)=>bounds.max[i]<=v))fail('INVALID_GEOMETRY');
 for(const n of root.listNodes())if(![...n.getMatrix()].every(Number.isFinite))fail('NONFINITE_TRANSFORM');
 return {triangles,positions,bounds};
}
export async function decoderReady(moduleFile){
 const dependency=createRequire(path.resolve(moduleFile)).resolve('meshoptimizer');
 const {MeshoptDecoder}=await import(pathToFileURL(dependency));
 if(!MeshoptDecoder?.ready)fail('MESHOPT_DECODER_UNAVAILABLE');
 await MeshoptDecoder.ready;
}
export async function compareFresh(w,original,intermediate){
 // These are independent reads, never the document already mutated for export.
 const a=await w.readGlb(original),b=await w.readGlb(intermediate);
 const source=numericEvidence(a,w),final=numericEvidence(b,w),data=dataEvidence(a);
 if(!isDeepStrictEqual(source,final)||!isDeepStrictEqual(data,dataEvidence(b)))fail('DECODED_DATA_MISMATCH');
 // Public general property equality recursively covers all literal attributes,
 // extension properties, references, scenes, meshes, materials and TextureInfo
 // samplers. Buffer root containers alone are physical storage, not geometry.
 const skip=new Set(['buffers']);
 if(typeof a.getRoot().equals!=='function'||!a.getRoot().equals(b.getRoot(),skip)||!b.getRoot().equals(a.getRoot(),skip))fail('FULL_DOCUMENT_MISMATCH');
 removeTransport(a);
 // Independent deterministic canonical writing also verifies reference identity
 // and retained extension JSON, not merely deep equivalence of equal resources.
 const ca=parseGlb(Buffer.from(await w.writeGlb(a))),cb=parseGlb(Buffer.from(await w.writeGlb(b)));
 if(!isDeepStrictEqual(ca.json,cb.json)||!ca.bin.equals(cb.bin))fail('CANONICAL_DOCUMENT_MISMATCH');
 return {source,intermediate:final,data,canonical_sha256:hash(Buffer.from(stable({json:ca.json,bin_sha256:hash(ca.bin),data}))),retained_extensions:data.extensions};
}
export async function decode(w,bytes){
 const original=parseGlb(bytes),used=sourceContract(original);
 if(!used.includes(TRANSPORT))fail('MESHOPT_NOT_PRESENT');
 const doc=await w.readGlb(bytes);
 const actual=doc.getRoot().listExtensionsUsed().map(e=>e.extensionName).sort();
 if(!isDeepStrictEqual(actual,used))fail('READER_EXTENSION_LOSS');
 removeTransport(doc); // The only source-document mutation in this tool.
 const intermediate=Buffer.from(await w.writeGlb(doc));
 const retained=sourceContract(parseGlb(intermediate));
 if(!isDeepStrictEqual(retained,used.filter(e=>e!==TRANSPORT)))fail('RETAINED_EXTENSION_MISMATCH');
 if(!isDeepStrictEqual(retainedExtensionPayloads(original.json),retainedExtensionPayloads(parseGlb(intermediate).json)))fail('RETAINED_EXTENSION_PAYLOAD_MISMATCH');
 const comparison=await compareFresh(w,bytes,intermediate);
 return {intermediate,comparison,source_extensions:used,removed_extensions:[TRANSPORT]};
}
async function atomic(file,bytes){
 const temp=file+'.'+randomUUID()+'.tmp',f=await fs.open(temp,'wx');
 try{await f.writeFile(bytes);await f.sync();}finally{await f.close();}
 try{await fs.link(temp,file);}finally{await fs.unlink(temp);}
}
export async function run(inputFile,outputDir,moduleFile,pinFile){
 const row=JSON.parse(await fs.readFile(inputFile,'utf8'));
 if(row.schema_version!==1||typeof row.source_id!=='string'||!(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/).test(row.source_id)||!path.isAbsolute(row.source_path??'')||!(/^[a-f0-9]{64}$/).test(row.input_sha256))fail('INPUT_CONTRACT');
 const source=await fs.realpath(row.source_path),parent=await fs.realpath(path.dirname(path.resolve(outputDir))),out=path.join(parent,path.basename(outputDir));
 for(const file of [source,await fs.realpath(inputFile),await fs.realpath(moduleFile),await fs.realpath(pinFile)])if(overlap(out,path.dirname(file)))fail('INPUT_OUTPUT_OVERLAP');
 if((await fs.stat(source)).size>MAX_BYTES)fail('SOURCE_TOO_LARGE');
 const bytes=await fs.readFile(source);if(hash(bytes)!==row.input_sha256)fail('INPUT_HASH_MISMATCH');
 const module=await fs.realpath(moduleFile),pin=JSON.parse(await fs.readFile(pinFile,'utf8'));
 if(!(/^sha256:[a-f0-9]{64}$/).test(pin.imageId)||hash(await fs.readFile(module))!==pin.workerSha256)fail('RUNTIME_PIN_MISMATCH');
 const w=await import(pathToFileURL(module));
 if(!isDeepStrictEqual(Object.keys(w).sort(),[...pin.exports].sort()))fail('RUNTIME_EXPORTS_MISMATCH');
 await decoderReady(module);
 await fs.mkdir(out);
 const result=await decode(w,bytes);
 if(hash(await fs.readFile(source))!==row.input_sha256||hash(await fs.readFile(module))!==pin.workerSha256)fail('SOURCE_OR_RUNTIME_CHANGED');
 const file=path.join(out,'evidence-only.glb');await atomic(file,result.intermediate);
 if(hash(await fs.readFile(file))!==hash(result.intermediate))fail('PUBLISHED_HASH_MISMATCH');
 const receipt={schema_version:1,kind:'meshopt_evidence_bridge',recipe_version:VERSION,source_id:row.source_id,
  source:{path:source,sha256:row.input_sha256,bytes:bytes.length},intermediate:{path:file,sha256:hash(result.intermediate),bytes:result.intermediate.length},
  runtime:pin,tool_sha256:hash(await fs.readFile(fileURLToPath(import.meta.url))),removed_extensions:result.removed_extensions,source_extensions:result.source_extensions,
  comparison:result.comparison,terminal:true,status:'evidence_only',source_hash_unchanged:true,visual_pass:false,import_ready:false};
 await atomic(path.join(out,'receipt.json'),stable(receipt)+'\n');return receipt;
}
async function main(){
 const o={},args=process.argv.slice(2);
 for(let i=0;i<args.length;i+=2){if(!['--input','--output','--worker-module','--runtime-receipt'].includes(args[i])||!args[i+1]||o[args[i]])fail('CLI_ARGUMENTS');o[args[i]]=args[i+1];}
 if(Object.keys(o).length!==4)fail('CLI_ARGUMENTS');
 const receipt=await run(o['--input'],o['--output'],o['--worker-module'],o['--runtime-receipt']);
 console.log(stable({source_id:receipt.source_id,status:receipt.status,intermediate:receipt.intermediate}));
}
if(process.argv[1]===fileURLToPath(import.meta.url))await main();
