import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {createRequire} from 'node:module';

export const VERSION='a04-editor-origin-v5';
export const SDK_IDENTITY_TOLERANCE=1e-5;
export const FLOAT32_IDENTITY_SCALES=Object.freeze([1-2**-24,1,1+2**-23]);
export const PRESERVE_TOLERANCE=1e-4;
export const SPEC_DEFAULT_FIELDS=Object.freeze({KHR_materials_clearcoat:Object.freeze({clearcoatFactor:0,clearcoatRoughnessFactor:0})});
export const TRANSPORT='EXT_meshopt_compression';
export const MAX_BYTES=128*1024**2;
export const SUPPORTED=new Set([TRANSPORT,'KHR_mesh_quantization','EXT_texture_webp','KHR_texture_transform','KHR_lights_punctual',
 'KHR_materials_unlit','KHR_materials_pbrSpecularGlossiness','KHR_materials_clearcoat','KHR_materials_emissive_strength',
 'KHR_materials_transmission','KHR_materials_specular','KHR_materials_sheen','KHR_materials_ior','KHR_materials_volume',
 'KHR_materials_anisotropy','KHR_materials_iridescence']);
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw Error(code);};
export const stable=value=>JSON.stringify(value,(_key,v)=>{if(typeof v==='number'&&!Number.isFinite(v))fail('NONFINITE_JSON');return v && Object.getPrototypeOf(v)===Object.prototype?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v;});
export const overlap=(a,b)=>a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep);
export function parseGlb(bytes){
 if(bytes.length<20||bytes.length>MAX_BYTES||bytes.readUInt32LE(0)!==0x46546c67||bytes.readUInt32LE(4)!==2||bytes.readUInt32LE(8)!==bytes.length)fail('INVALID_GLB');
 let offset=12,json,bin;
 while(offset<bytes.length){
  if(offset+8>bytes.length)fail('INVALID_GLB_CHUNK');
  const length=bytes.readUInt32LE(offset),type=bytes.readUInt32LE(offset+4);offset+=8;
  if(length%4||offset+length>bytes.length)fail('INVALID_GLB_CHUNK');
  const data=bytes.subarray(offset,offset+length);offset+=length;
  if(!json&&type===0x4e4f534a&&bin===undefined)json=strictJSON(data);
  else if(json&&bin===undefined&&type===0x004e4942)bin=data;
  else fail('UNSUPPORTED_GLB_CHUNK');
 }
 if(!json||json.asset?.version!=='2.0'||!bin)fail('INVALID_GLB_JSON');
 return {json,bin};
}
export function sourceContract(raw){
 const j=raw.json;
 if(!Array.isArray(j.buffers)||!j.buffers.length)fail('MISSING_GLB_BUFFER');
 assertRawSchema(j);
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
 if(j.scenes?.length!==1||j.scene!==0||!j.scenes[0].nodes?.length)fail('AMBIGUOUS_SCENES');
 const seen=new Set();
 function visitNode(id){if(!Number.isInteger(id)||!j.nodes?.[id]||seen.has(id))fail('AMBIGUOUS_NODE_PARENTS');seen.add(id);for(const child of j.nodes[id].children??[])visitNode(child);}
 for(const id of j.scenes[0].nodes)visitNode(id);
 if(seen.size!==j.nodes?.length)fail('UNREACHABLE_NODES');
 rawAccessorUses(j);rawTextureSlots(j);
 return [...extensions].sort();
}
function retainedExtensionPayloads(json){
 const evidence=[],projected=structuredClone(json),slots=rawTextureSlots(projected);
 // Only reference ordinals are projected. Retained payload keys/values stay exact.
 for(const slot of slots){
  const texture=projected.textures[slot.index];slot.info.index=textureSource(projected,slot.index);
  for(const [name,data] of Object.entries(texture.extensions??{}))if(name!==TRANSPORT)evidence.push({location:slot.pointer+'/texture',name,data});
 }
 delete projected.textures; // Texture-definition payloads are now attached to their material uses.

 function visit(value,location){
  if(!value||typeof value!=='object')return;
  for(const [name,data] of Object.entries(value.extensions??{}))if(name!==TRANSPORT)evidence.push({location,name,data});
  if(Array.isArray(value))value.forEach((item,i)=>visit(item,location+'/'+i));
  else for(const [key,item] of Object.entries(value))if(key!=='extensions')visit(item,location+'/'+key);
 }
 visit(projected,'');return evidence.sort((a,b)=>(a.location+'/'+a.name).localeCompare(b.location+'/'+b.name));
}
function compareExtensionPayloads(a,b,changed){
 const entries=value=>{const map=new Map();for(const entry of retainedExtensionPayloads(value)){const key=JSON.stringify([entry.location,entry.name]);if(map.has(key))fail('RAW_RETAINED_EXTENSION_MISMATCH');map.set(key,entry);}return map;};
 const source=entries(a),output=entries(b),added=[];
 if(source.size!==output.size)fail('RAW_RETAINED_EXTENSION_MISMATCH');
 for(const [id,entry] of source){
  const result=output.get(id);if(!result)fail('RAW_RETAINED_EXTENSION_MISMATCH');
  const data=structuredClone(result.data);
  if(data&&entry.data&&typeof data==='object'&&!Array.isArray(data)&&typeof entry.data==='object'&&!Array.isArray(entry.data))for(const key of Object.keys(data))if(!Object.hasOwn(entry.data,key)){
   const defaults=SPEC_DEFAULT_FIELDS[entry.name];
   if(!changed||!defaults||!Object.hasOwn(defaults,key)||!isDeepStrictEqual(data[key],defaults[key]))fail('RAW_RETAINED_EXTENSION_MISMATCH');
   delete data[key];added.push({location:entry.location,extension:entry.name,key});
  }
  if(!isDeepStrictEqual(entry.data,data))fail('RAW_RETAINED_EXTENSION_MISMATCH');
 }
 return added;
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
  accessors:root.listMeshes().flatMap((m,mi)=>m.listPrimitives().flatMap((p,pi)=>[...p.listSemantics().sort().map(semantic=>[semantic,p.getAttribute(semantic)]),...(p.getIndices()?[['indices',p.getIndices()]]:[])].map(([slot,a])=>({mesh:mi,primitive:pi,slot,name:a.getName(),componentType:a.getComponentType(),type:a.getType(),normalized:a.getNormalized(),array:bytesEvidence(a.getArray())})))),
  images:root.listTextures().map(t=>({name:t.getName(),mime:t.getMimeType(),image:bytesEvidence(t.getImage())})),
  extensions:extensions(doc)
 };
}
export function numericEvidence(doc,w){
 const root=doc.getRoot();let triangles=0,positions=0;
 for(const a of root.listAccessors()){const values=a.getArray();if(!values||!ArrayBuffer.isView(values))fail('MISSING_ACCESSOR_ARRAY');for(const value of values)if(!Number.isFinite(value))fail('NONFINITE_ACCESSOR');}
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
 for(const n of root.listNodes())if(![...n.getMatrix(),...n.getWorldMatrix()].every(Number.isFinite))fail('NONFINITE_TRANSFORM');
 return {triangles,positions,bounds};
}
export async function decoderReady(moduleFile){
 const dependency=createRequire(path.resolve(moduleFile)).resolve('meshoptimizer');
 const {MeshoptDecoder}=await import(pathToFileURL(dependency));
 if(!MeshoptDecoder?.ready)fail('MESHOPT_DECODER_UNAVAILABLE');
 await MeshoptDecoder.ready;
}

export const PIN=Object.freeze({imageId:'sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac',
 workerModule:'/app/worker/dist/glb.js',workerSha256:'0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9',
 exports:Object.freeze(['buildMobileDerivative','buildParametricBox','computeBounds','computeHeightMap','inspectGlb','normalizeGlb','readGlb','validateGlb','writeGlb'])});
// Pinned worker uses glTF-Transform core 4.5.0. Never infer this from output/getAsset().
export const WRITER_GENERATOR='glTF-Transform v4.5.0';
const WRAPPER='a04-editor-bbox-bottom-center';
const AXES=['width','depth','height'];
const validId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const validHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const text=value=>typeof value==='string'&&value.trim().length>0;
const vector=value=>Array.isArray(value)&&value.length===3&&value.every(Number.isFinite);
const boundsValid=b=>b&&vector(b.min)&&vector(b.max)&&b.min.every((v,i)=>b.max[i]>v);
const sizeOf=b=>({width:b.max[0]-b.min[0],height:b.max[1]-b.min[1],depth:b.max[2]-b.min[2]});
export const residual=b=>[(b.min[0]+b.max[0])/2,b.min[1],(b.min[2]+b.max[2])/2];
function strictJSON(bytes){return JSON.parse(bytes.toString(),(_key,v)=>{if(typeof v==='number'&&!Number.isFinite(v))fail('NONFINITE_JSON');return v;});}

function assertRawSchema(j){
 const keys=(v,allowed)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!allowed.split(' ').includes(k)))fail('UNSUPPORTED_RAW_PROPERTY');};
 keys(j,'asset accessors bufferViews buffers images samplers textures materials meshes nodes scenes scene extensionsUsed extensionsRequired extensions extras cameras skins animations');
 keys(j.asset,'version generator copyright extras');
 // R3 also tightens preserve_bytes: present provenance strings cannot be empty/non-string.
 for(const key of ['generator','copyright'])if(Object.hasOwn(j.asset,key)&&(typeof j.asset[key]!=='string'||j.asset[key].length===0))fail('UNSUPPORTED_RAW_PROPERTY');
 for(const [i,b] of (j.buffers??[]).entries()){keys(b,'name byteLength extensions');if(Object.hasOwn(b,'name')&&(i!==0||b.extensions?.EXT_meshopt_compression?.fallback||typeof b.name!=='string'||b.name.length===0))fail('UNSUPPORTED_RAW_PROPERTY');} // Referenced buffer names have SDK owners; fallback names do not.
 for(const b of j.bufferViews??[])keys(b,'buffer byteOffset byteLength byteStride target extensions');
 for(const a of j.accessors??[]){keys(a,'name bufferView byteOffset componentType normalized count type max min extras extensions');}
 for(const a of j.scenes??[])keys(a,'name nodes extras extensions');
 for(const a of j.nodes??[])keys(a,'name children mesh camera matrix rotation scale translation weights extras extensions');
 for(const a of j.images??[])keys(a,'name mimeType bufferView uri extras extensions');
 for(const a of j.samplers??[])keys(a,'magFilter minFilter wrapS wrapT'); // Sampler metadata has no independent Document owner.
 for(const a of j.textures??[]){keys(a,'name sampler source extensions');if(Object.hasOwn(a,'name')&&(typeof a.name!=='string'||a.name.length===0))fail('UNSUPPORTED_RAW_PROPERTY');} // Names have no SDK owner; R4 records their declared drop.
 for(const m of j.meshes??[]){keys(m,'name primitives weights extras extensions');for(const p of m.primitives??[])keys(p,'attributes indices material mode targets extras extensions');}
 for(const m of j.materials??[]){
  keys(m,'name pbrMetallicRoughness normalTexture occlusionTexture emissiveTexture emissiveFactor alphaMode alphaCutoff doubleSided extras extensions');
  const p=m.pbrMetallicRoughness;
  if(p)keys(p,'baseColorFactor baseColorTexture metallicFactor roughnessFactor metallicRoughnessTexture'); // PBR is a value group, not a Property.
  for(const t of [p?.baseColorTexture,p?.metallicRoughnessTexture,m.emissiveTexture])if(t)keys(t,'index texCoord extras extensions');
  if(m.normalTexture)keys(m.normalTexture,'index texCoord scale extras extensions');
  if(m.occlusionTexture)keys(m.occlusionTexture,'index texCoord strength extras extensions');
 }
 for(const c of j.cameras??[]){keys(c,'name type perspective orthographic extras extensions');if(c.perspective)keys(c.perspective,'aspectRatio yfov zfar znear');if(c.orthographic)keys(c.orthographic,'xmag ymag zfar znear');}
 // R2: the SDK skips falsy extras on read, drops empty extras/names on write and spreads non-object
 // extras, identically for both decodes. Owned metadata must therefore be a non-empty plain object
 // (extras) or a non-empty string (name), otherwise refuse before decoding.
 const owned=o=>{if(!o)return;
  if('extras' in o&&(!o.extras||typeof o.extras!=='object'||Array.isArray(o.extras)||!Object.keys(o.extras).length))fail('UNSUPPORTED_RAW_PROPERTY');
  if('name' in o&&(typeof o.name!=='string'||o.name===''))fail('UNSUPPORTED_RAW_PROPERTY');};
 owned(j);owned(j.asset);
 for(const list of [j.accessors,j.scenes,j.nodes,j.images,j.meshes,j.materials,j.cameras])for(const o of list??[])owned(o);
 for(const m of j.meshes??[])for(const p of m.primitives??[]){owned(p);if('targets' in p)fail('UNSUPPORTED_RAW_PROPERTY');} // writer adds mesh.extras.targetNames
 for(const m of j.materials??[]){const p=m.pbrMetallicRoughness;for(const t of [p?.baseColorTexture,p?.metallicRoughnessTexture,m.emissiveTexture,m.normalTexture,m.occlusionTexture])owned(t);}
}

// A2: only primitive attributes/indices are accessor sites under the existing raw gates.
function rawAccessorUses(j){
 const uses=[],referenced=new Set(),positions=new Set();
 const add=(pointer,index,position=false)=>{
  if(!Number.isSafeInteger(index)||index<0||!j.accessors?.[index])fail('RAW_ACCESSOR_REFERENCE_MISMATCH');
  uses.push({pointer,index});referenced.add(index);if(position)positions.add(index);
 };
 for(const [mi,m] of (j.meshes??[]).entries())for(const [pi,p] of (m.primitives??[]).entries()){
  const prefix=`/meshes/${mi}/primitives/${pi}`;
  for(const semantic of Object.keys(p.attributes??{}).sort())add(prefix+'/attributes/'+pointerToken(semantic),p.attributes[semantic],semantic==='POSITION');
  if(Object.hasOwn(p,'indices'))add(prefix+'/indices',p.indices);
 }
 if(referenced.size!==(j.accessors??[]).length)fail('UNREFERENCED_RAW_ACCESSOR');
 for(const [index,a] of (j.accessors??[]).entries()){
  const min=Object.hasOwn(a,'min'),max=Object.hasOwn(a,'max');
  if(positions.has(index)?!min||!max:min||max)fail('RAW_ACCESSOR_RANGE_MISMATCH');
 }
 return uses;
}
function compareAccessorUses(a,b,changed){
 const source=rawAccessorUses(a),output=rawAccessorUses(b),forward=new Map(),reverse=new Map(),normalized=new Set();
 const positions=new Set(source.filter(u=>u.pointer.endsWith('/attributes/POSITION')).map(u=>u.index));
 if(source.length!==output.length)fail('RAW_ACCESSOR_REFERENCE_MISMATCH');
 for(let i=0;i<source.length;i++){
  const x=source[i],y=output[i];
  if(x.pointer!==y.pointer||(forward.has(x.index)&&forward.get(x.index)!==y.index)||(reverse.has(y.index)&&reverse.get(y.index)!==x.index))fail('RAW_ACCESSOR_REFERENCE_MISMATCH');
  forward.set(x.index,y.index);reverse.set(y.index,x.index);
  const aa=a.accessors[x.index],bb=b.accessors[y.index];
  for(const key of ['min','max']){
   if(Object.hasOwn(aa,key)!==Object.hasOwn(bb,key))fail('RAW_ACCESSOR_RANGE_MISMATCH');
   if(!isDeepStrictEqual(aa[key],bb[key])){
    const x=aa[key],y=bb[key];
    if(!changed||!positions.has(source[i].index)||!Array.isArray(x)||!Array.isArray(y)||x.length!==y.length||!x.every((v,k)=>Number.isFinite(v)&&Number.isFinite(y[k])&&Math.fround(v)===y[k]))fail('RAW_ACCESSOR_RANGE_MISMATCH');
    normalized.add(source[i].index);
   }
  }
  for(const key of ['type','componentType','count','normalized'])if(!isDeepStrictEqual(key==='normalized'?(aa[key]??false):aa[key],key==='normalized'?(bb[key]??false):bb[key]))fail('RAW_ACCESSOR_METADATA_MISMATCH');
 }
 if(forward.size!==a.accessors.length||reverse.size!==b.accessors.length)fail('RAW_ACCESSOR_REFERENCE_MISMATCH');
 return {accessor_mapping:[...forward].map(([source_index,output_index])=>({source_index,output_index})),position_range_float32_normalized:normalized.size};
}
const pointerToken=key=>key.replaceAll('~','~0').replaceAll('/','~1');
function textureSource(j,index){
 const t=j.textures?.[index];if(!Number.isSafeInteger(index)||index<0||!t)fail('RAW_TEXTURE_REFERENCE_MISMATCH');
 const source=t.source??t.extensions?.EXT_texture_webp?.source;
 if(!Number.isSafeInteger(source)||source<0||!j.images?.[source])fail('RAW_TEXTURE_SOURCE_MISMATCH');
 return source;
}
function rawTextureSlots(j){
 const slots=[],referenced=new Set();
 function visit(value,pointer){
  if(!value||typeof value!=='object')return;
  for(const [key,child] of Object.entries(value)){
   if(key==='extras')continue; // Authored metadata is never a glTF texture-reference site.
   const location=pointer+'/'+pointerToken(key);
   if(key.endsWith('Texture')&&child&&typeof child==='object'&&Number.isInteger(child.index)){
    textureSource(j,child.index);slots.push({pointer:location,index:child.index,info:child});referenced.add(child.index);
   }
   visit(child,location);
  }
 }
 for(const [i,m] of (j.materials??[]).entries())visit(m,`/materials/${i}`);
 if(referenced.size!==(j.textures??[]).length)fail('UNREFERENCED_RAW_TEXTURE');
 return slots.sort((a,b)=>a.pointer.localeCompare(b.pointer));
}
function compareTextureUses(a,b,changed){
 const source=rawTextureSlots(a),output=rawTextureSlots(b);
 if(changed&&(b.textures??[]).some(t=>Object.hasOwn(t,'name')))fail('RAW_TEXTURE_NAME_MISMATCH');
 if(source.length!==output.length||source.some((s,i)=>s.pointer!==output[i].pointer||textureSource(a,s.index)!==textureSource(b,output[i].index)))fail('RAW_TEXTURE_SOURCE_MISMATCH');
 if(!changed)return [];
 return (a.textures??[]).flatMap((t,source_index)=>Object.hasOwn(t,'name')?[{source_index,slot_refs:source.filter(s=>s.index===source_index).map(s=>s.pointer),name:t.name}]:[]);
}
function accessorCoverage(root){
 const referenced=new Set();
 for(const m of root.listMeshes())for(const p of m.listPrimitives()){
  for(const semantic of p.listSemantics())referenced.add(p.getAttribute(semantic));
  if(p.getIndices())referenced.add(p.getIndices());
 }
 const accessors=root.listAccessors();
 if(referenced.size!==accessors.length||accessors.some(a=>!referenced.has(a)))fail('DOCUMENT_ACCESSOR_COVERAGE_MISMATCH');
 return accessors.length;
}

export function contractReason(row){
 if(row.binding_class!=='ordinary_product')return 'UNRESOLVED_OR_EXCLUDED_BINDING';
 if(!['FLOOR','WALL','CEILING','SURFACE'].includes(row.anchor)||row.origin_policy!=='editor_bbox_bottom_center')return 'UNSUPPORTED_PLACEMENT_CONTRACT';
 if(!boundsValid(row.expected_bounds)||!row.expected_dimensions||!AXES.every(k=>Number.isFinite(row.expected_dimensions[k])&&row.expected_dimensions[k]>0))return 'MISSING_EXPECTED_METRICS';
 for(const e of [row.placement_evidence,row.front_evidence]){
  if(!e||e.approved!==true||e.source_sha256!==row.input_sha256||!text(e.reviewer)||!validHash(e.view_receipt_sha256)||!text(e.rationale))return 'UNRESOLVED_HASH_LINKED_EVIDENCE';
 }
 if(row.placement_evidence.anchor!==row.anchor||row.front_evidence.front_basis!=='+Z')return 'UNRESOLVED_ANCHOR_OR_FRONT';
 if(row.anchor==='SURFACE'&&(!validId(row.support_parent_reference)||row.placement_evidence.support_parent_reference!==row.support_parent_reference))return 'UNRESOLVED_SURFACE_PARENT';
 return null;
}
function checkBounds(actual,expected,code){
 if(!boundsValid(actual)||!boundsValid(expected))fail(code);
 for(let i=0;i<3;i++)for(const side of ['min','max'])if(Math.abs(actual[side][i]-expected[side][i])>Math.max(1e-6,(expected.max[i]-expected.min[i])*1e-6))fail(code);
}
function stripTransport(doc){for(const e of [...doc.getRoot().listExtensionsUsed()])if(e.extensionName===TRANSPORT)e.dispose();}
function verifyRawWrapper(original,output,translation){
 const nodes=output.json.nodes,originalRoots=original.json.scenes[0].nodes,index=original.json.nodes.length;
 if(nodes?.length!==index+1||!isDeepStrictEqual(output.json.scenes[0].nodes,[index]))fail('WRAPPER_ROOT_MISMATCH');
 const wrapper=nodes[index];
 if(wrapper.name!==WRAPPER||!isDeepStrictEqual(wrapper.children,originalRoots)||!isDeepStrictEqual(wrapper.translation,translation)
  ||(Object.hasOwn(wrapper,'rotation')&&!isDeepStrictEqual(wrapper.rotation,[0,0,0,1]))||(Object.hasOwn(wrapper,'scale')&&!isDeepStrictEqual(wrapper.scale,[1,1,1]))
  ||Object.keys(wrapper).some(k=>!['name','children','translation','rotation','scale'].includes(k)))fail('WRAPPER_CONTENT_MISMATCH');
}
export function compareRawNodes(source,output,changed){
 if(!Array.isArray(source)||!Array.isArray(output)||source.length!==output.length)fail('RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH');
 const identity={translation:[0,0,0],rotation:[0,0,0,1],scale:[1,1,1]},near=[];let exact=0;
 for(let node=0;node<source.length;node++){
  const a=structuredClone(source[node]),b=structuredClone(output[node]);
  if(changed)for(const [key,unit] of Object.entries(identity))if(Object.hasOwn(a,key)&&!Object.hasOwn(b,key)){
   const value=a[key];
   if(!Array.isArray(value)||value.length!==unit.length||!value.every((v,i)=>Number.isFinite(v)&&Math.abs(v-unit[i])<=SDK_IDENTITY_TOLERANCE))fail('RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH');
   if(value.every((v,i)=>v===unit[i]))exact++;
   else if(key==='scale'&&value.every(v=>FLOAT32_IDENTITY_SCALES.includes(Math.fround(v))))near.push({node,key,value:[...value]});
   else fail('RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH');
   delete a[key];
  }
  for(const [key,unit] of Object.entries(identity))if(Object.hasOwn(a,key)&&Object.hasOwn(b,key)){
   const x=a[key],y=b[key];
   if(!Array.isArray(x)||!Array.isArray(y)||x.length!==unit.length||y.length!==unit.length||!x.every((v,i)=>Number.isFinite(v)&&Number.isFinite(y[i])&&v===y[i]))fail('RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH');
   delete a[key];delete b[key]; // Retained numeric TRS considers -0 and 0 equal; all other keys stay strict.
  }
  if(!isDeepStrictEqual(a,b))fail('RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH');
 }
 return {dropped_identity_trs:exact,dropped_near_identity_trs:near};
}
export async function compareRestored(w,sourceBytes,outputBytes,translation,changed){
 const rawA=parseGlb(sourceBytes),rawB=parseGlb(outputBytes);
 const usedA=sourceContract(rawA),usedB=sourceContract(rawB);
 const {accessor_mapping,position_range_float32_normalized}=compareAccessorUses(rawA.json,rawB.json,changed),dropped_texture_names=compareTextureUses(rawA.json,rawB.json,changed);
 const a=await w.readGlb(sourceBytes),b=await w.readGlb(outputBytes);
 const before=numericEvidence(a,w),after=numericEvidence(b,w),expected={min:before.bounds.min.map((v,i)=>v+translation[i]),max:before.bounds.max.map((v,i)=>v+translation[i])};
 try{checkBounds(after.bounds,expected,'TRANSLATED_BOUNDS_MISMATCH');}catch(error){error.translated_bounds_error={expected,actual:after.bounds,absolute_error:Object.fromEntries(['min','max'].map(side=>[side,after.bounds[side].map((v,i)=>Math.abs(v-expected[side][i]))]))};throw error;}
 const sourceSize=sizeOf(before.bounds),finalSize=sizeOf(after.bounds);
 for(const k of AXES)if(Math.abs(sourceSize[k]-finalSize[k])>Math.max(1e-6,sourceSize[k]*1e-6))fail('EXTENTS_CHANGED');
 if(residual(after.bounds).some(v=>Math.abs(v)>(changed?1e-6:PRESERVE_TOLERANCE)))fail('BOTTOM_CENTER_RESIDUAL');
 // The pinned SDK never reads source generator. Permit only its truthful writer
 // identity on translation; raw licence/other metadata remains exact. No SDK masks.
 const sourceGenerator=rawA.json.asset.generator??null,outputGenerator=rawB.json.asset.generator??null;
 if(changed){
  if(rawB.json.buffers.length!==1||Object.hasOwn(rawA.json.buffers[0],'name')!==Object.hasOwn(rawB.json.buffers[0],'name')||rawA.json.buffers[0].name!==rawB.json.buffers[0].name)fail('RAW_BUFFER_NAME_MISMATCH');
  const assetA={...rawA.json.asset},assetB={...rawB.json.asset};
  if(!Object.hasOwn(assetB,'generator')||assetB.generator!==WRITER_GENERATOR)fail('RAW_ASSET_METADATA_MISMATCH');
  delete assetA.generator;delete assetB.generator;
  if(!isDeepStrictEqual(assetA,assetB))fail('RAW_ASSET_METADATA_MISMATCH');
 }else if(!isDeepStrictEqual(rawA.json.asset,rawB.json.asset))fail('RAW_ASSET_METADATA_MISMATCH');
 if(!isDeepStrictEqual(usedA.filter(e=>e!==TRANSPORT),usedB.filter(e=>e!==TRANSPORT)))fail('RETAINED_EXTENSION_MISMATCH');
 const trs=compareRawNodes(rawA.json.nodes,changed?rawB.json.nodes?.slice(0,-1):rawB.json.nodes,changed);
 const sceneA=structuredClone(rawA.json.scenes),sceneB=structuredClone(rawB.json.scenes);
 sceneB[0].nodes=sceneA[0].nodes;
 if(!isDeepStrictEqual(sceneA,sceneB))fail('RAW_SCENE_METADATA_MISMATCH');
 if(changed){
  verifyRawWrapper(rawA,rawB,translation);
  const root=b.getRoot(),scene=root.getDefaultScene(),wrapper=root.listNodes()[rawA.json.nodes.length];
  if(!wrapper||scene.listChildren().length!==1||scene.listChildren()[0]!==wrapper||wrapper.getParentNode()
   ||wrapper.getName()!==WRAPPER||!isDeepStrictEqual(wrapper.getTranslation(),translation)||!isDeepStrictEqual(wrapper.getRotation(),[0,0,0,1])
   ||!isDeepStrictEqual(wrapper.getScale(),[1,1,1])||Object.keys(wrapper.getExtras()).length||wrapper.listExtensions().length)fail('WRAPPER_DOCUMENT_MISMATCH');
  const children=[...wrapper.listChildren()];scene.removeChild(wrapper);
  for(const child of children){wrapper.removeChild(child);scene.addChild(child);}wrapper.dispose();
 }
 const data=dataEvidence(a);
 if(!isDeepStrictEqual(data,dataEvidence(b)))fail('TYPED_DATA_IMAGE_OR_EXTENSION_MISMATCH');
 const spec_default_fields_added=compareExtensionPayloads(rawA.json,rawB.json,changed);
 // Only recorded scale omissions are normalized, after source metrics were measured.
 for(const entry of trs.dropped_near_identity_trs)a.getRoot().listNodes()[entry.node].setScale([1,1,1]);
 // Accessor root-list order is storage ordering; each use is still deeply compared through meshes.
 if(accessorCoverage(a.getRoot())!==accessorCoverage(b.getRoot()))fail('DOCUMENT_ACCESSOR_COVERAGE_MISMATCH');
 if(!a.getRoot().equals(b.getRoot(),new Set(['buffers','accessors']))||!b.getRoot().equals(a.getRoot(),new Set(['buffers','accessors'])))fail('FULL_DOCUMENT_MISMATCH');
 stripTransport(a);stripTransport(b);
 const ca=parseGlb(Buffer.from(await w.writeGlb(a))),cb=parseGlb(Buffer.from(await w.writeGlb(b)));
 if(!isDeepStrictEqual(ca.json,cb.json)||!ca.bin.equals(cb.bin))fail('CANONICAL_DOCUMENT_MISMATCH');
 return {source:before,final:after,source_dimensions:sourceSize,final_dimensions:finalSize,original_residual:residual(before.bounds),final_residual:residual(after.bounds),
  source_asset_generator:sourceGenerator,output_asset_generator:outputGenerator,...trs,accessor_mapping,dropped_texture_names,position_range_float32_normalized,spec_default_fields_added,preserved_residual:changed?null:residual(before.bounds),
  data,canonical_sha256:hash(Buffer.from(stable({json:ca.json,bin_sha256:hash(ca.bin),data}))),source_extensions:usedA,output_extensions:usedB};
}
export async function normalize(w,bytes,row){
 if(hash(bytes)!==row.input_sha256)fail('INPUT_HASH_MISMATCH');
 const reason=contractReason(row);if(reason)return {status:'quarantined',reason,output:null};
 const raw=parseGlb(bytes),used=sourceContract(raw); // Must precede every decoder call.
 const doc=await w.readGlb(bytes);
 if(doc.getRoot().getAsset().generator!==WRITER_GENERATOR)fail('RUNTIME_GENERATOR_MISMATCH');
 if(!isDeepStrictEqual(doc.getRoot().listExtensionsUsed().map(e=>e.extensionName).sort(),used))fail('READER_EXTENSION_LOSS');
 const before=numericEvidence(doc,w);checkBounds(before.bounds,row.expected_bounds,'SOURCE_BOUNDS_MISMATCH');
 for(const k of AXES)if(Math.abs(sizeOf(before.bounds)[k]-row.expected_dimensions[k])>Math.max(1e-6,row.expected_dimensions[k]*1e-6))fail('SOURCE_DIMENSIONS_MISMATCH');
 const r=residual(before.bounds),changed=r.some(v=>Math.abs(v)>PRESERVE_TOLERANCE),translation=changed?r.map(v=>v===0?0:-v):[0,0,0];
 let output=bytes,removed=[];
 if(changed){
  const scene=doc.getRoot().getDefaultScene(),children=[...scene.listChildren()];
  const wrapper=doc.createNode(WRAPPER).setTranslation(translation);
  for(const child of children){scene.removeChild(child);wrapper.addChild(child);}scene.addChild(wrapper);
  if(used.includes(TRANSPORT)){stripTransport(doc);removed=[TRANSPORT];}
  output=Buffer.from(await w.writeGlb(doc));
 }
 let proof;
 try{proof=await compareRestored(w,bytes,output,translation,changed);}catch(error){error.evidence={source_metrics:before,original_residual:r,attempted_translation:translation,removed_transport_extensions:removed,...(error.translated_bounds_error?{translated_bounds_error:error.translated_bounds_error}:{})};throw error;}
 return {status:'staged',action:changed?'translate_parent':'preserve_bytes',translation,removed_transport_extensions:removed,source_asset_generator:proof.source_asset_generator,output_asset_generator:proof.output_asset_generator,dropped_texture_names:proof.dropped_texture_names,dropped_identity_trs:proof.dropped_identity_trs,dropped_near_identity_trs:proof.dropped_near_identity_trs,position_range_float32_normalized:proof.position_range_float32_normalized,spec_default_fields_added:proof.spec_default_fields_added,preserved_residual:proof.preserved_residual,proof,output};
}

async function atomic(file,bytes){
 const temp=file+'.'+randomUUID()+'.tmp',f=await fs.open(temp,'wx');
 try{await f.writeFile(bytes);await f.sync();}finally{await f.close();}
 try{await fs.link(temp,file);}finally{await fs.unlink(temp);}
}
export async function publishResult(out,receipt,bytes,beforeTerminal=async()=>{}){
 if(receipt.import_ready!==false||receipt.visual_pass!==false||receipt.provenance_pass!==false||!['staged','quarantined'].includes(receipt.status))fail('INVALID_TERMINAL_RECEIPT');
 await fs.mkdir(out); // Never overwrite or resume any partial attempt.
 if(receipt.status==='staged'){
  if(!Buffer.isBuffer(bytes))fail('STAGED_BYTES_MISSING');
  const file=path.join(out,'staged.glb');await atomic(file,bytes);
  const actual=await fs.readFile(file);if(!actual.equals(bytes))fail('PUBLISHED_BYTES_MISMATCH');
  receipt.output={path:file,sha256:hash(actual),bytes:actual.length};
  receipt.downstream={mobile:{status:'pending_A01_rebuild',source_sha256:hash(actual),path:null,reuse_pretranslation:false},height_map:{status:'pending_recompute',source_sha256:hash(actual),path:null,reuse_pretranslation:false},visual_evidence:{status:'pending_A03',source_sha256:hash(actual),path:null}};
 }else{if(bytes)fail('QUARANTINE_WITH_OUTPUT');receipt.output=null;receipt.downstream={status:'blocked'};}
 await beforeTerminal();
 receipt.terminal=true;
 await atomic(path.join(out,'receipt.json'),stable(receipt)+'\n');return receipt;
}
export async function verifyStage(directory){
 const receiptFile=path.join(directory,'receipt.json');
 if((await fs.lstat(receiptFile)).isSymbolicLink())fail('INVALID_RECEIPT_PATH');
 const receipt=strictJSON(await fs.readFile(receiptFile));
 if(receipt.schema_version!==1||receipt.recipe_version!==VERSION||receipt.terminal!==true||receipt.import_ready!==false||receipt.visual_pass!==false||receipt.provenance_pass!==false)fail('INCOMPLETE_RECEIPT');
 if(receipt.status==='staged'){
  if(!(receipt.source_asset_generator===null||(typeof receipt.source_asset_generator==='string'&&receipt.source_asset_generator.length>0))
   ||(receipt.action==='translate_parent'?receipt.output_asset_generator!==WRITER_GENERATOR
    :receipt.action==='preserve_bytes'?receipt.output_asset_generator!==receipt.source_asset_generator:true))fail('INCOMPLETE_RECEIPT');
  const dropped=receipt.dropped_texture_names;
  const pointer=value=>typeof value==='string'&&/^\/materials\/(0|[1-9][0-9]*)\/(?:[^~]|~[01])*Texture$/.test(value);
  if(!Array.isArray(dropped)||dropped.some(d=>!d||Object.keys(d).sort().join(',')!=='name,slot_refs,source_index'||!Number.isSafeInteger(d.source_index)||d.source_index<0||typeof d.name!=='string'||!d.name.length||!Array.isArray(d.slot_refs)||!d.slot_refs.length||d.slot_refs.some(p=>!pointer(p)))
   ||!isDeepStrictEqual(dropped,receipt.proof?.dropped_texture_names)
   ||(receipt.action==='preserve_bytes'&&dropped.length))fail('INCOMPLETE_RECEIPT');
  const proof=receipt.proof,count=receipt.position_range_float32_normalized,added=receipt.spec_default_fields_added,preserved=receipt.preserved_residual;
  if(!Number.isSafeInteger(count)||count<0||count!==proof?.position_range_float32_normalized||!Array.isArray(added)||!isDeepStrictEqual(added,proof?.spec_default_fields_added)
   ||added.some(e=>!e||Object.keys(e).sort().join(',')!=='extension,key,location'||typeof e.location!=='string'||(e.location!==''&&!/^\/(?:[^~]|~[01])*$/.test(e.location))||typeof e.extension!=='string'||typeof e.key!=='string'||!Object.hasOwn(SPEC_DEFAULT_FIELDS,e.extension)||!Object.hasOwn(SPEC_DEFAULT_FIELDS[e.extension],e.key))
   ||!Object.hasOwn(receipt,'preserved_residual')||!Object.hasOwn(proof??{},'preserved_residual')||!isDeepStrictEqual(preserved,proof.preserved_residual)||!vector(proof.original_residual)
   ||(receipt.action==='preserve_bytes'?(count!==0||added.length||!vector(preserved)||!isDeepStrictEqual(preserved,proof.original_residual)||preserved.some(v=>Math.abs(v)>PRESERVE_TOLERANCE)):(preserved!==null||!proof.original_residual.some(v=>Math.abs(v)>PRESERVE_TOLERANCE))))fail('INCOMPLETE_RECEIPT');
  const file=path.join(directory,'staged.glb');
  if((await fs.lstat(file)).isSymbolicLink()||await fs.realpath(receipt.output.path)!==await fs.realpath(file))fail('OUTPUT_PATH_MISMATCH');
  const bytes=await fs.readFile(file);if(bytes.length!==receipt.output.bytes||hash(bytes)!==receipt.output.sha256)fail('OUTPUT_HASH_MISMATCH');
  if(!receipt.source||!path.isAbsolute(receipt.source.path??'')||!validHash(receipt.source.sha256))fail('INCOMPLETE_RECEIPT');
  if(receipt.source.sha256!==receipt.metadata?.input_sha256)fail('SOURCE_CONTRACT_MISMATCH');
  const source=await fs.readFile(receipt.source.path);if(hash(source)!==receipt.source.sha256)fail('SOURCE_HASH_MISMATCH');
  const original=parseGlb(source).json,final=parseGlb(bytes).json,changed=receipt.action==='translate_parent';
  const actualCount=compareAccessorUses(original,final,changed).position_range_float32_normalized;
  const actualAdded=compareExtensionPayloads(original,final,changed);
  if(count!==actualCount||!isDeepStrictEqual(added,actualAdded))fail('R5_EVIDENCE_MISMATCH');
  const trs=compareRawNodes(original.nodes,changed?final.nodes?.slice(0,-1):final.nodes,changed);
  if(!Number.isSafeInteger(receipt.dropped_identity_trs)||receipt.dropped_identity_trs<0||!Array.isArray(receipt.dropped_near_identity_trs)
   ||receipt.dropped_identity_trs!==proof.dropped_identity_trs||!isDeepStrictEqual(receipt.dropped_near_identity_trs,proof.dropped_near_identity_trs)
   ||receipt.dropped_identity_trs!==trs.dropped_identity_trs||!isDeepStrictEqual(receipt.dropped_near_identity_trs,trs.dropped_near_identity_trs)
   ||(!changed&&(receipt.dropped_identity_trs!==0||receipt.dropped_near_identity_trs.length||!source.equals(bytes))))fail('INCOMPLETE_RECEIPT');
 }else if(receipt.status!=='quarantined'||receipt.output!==null)fail('INVALID_QUARANTINE');
 return receipt;
}
export async function run(inputFile,outputDir,moduleFile,pinFile){
 const row=strictJSON(await fs.readFile(inputFile));
 if(row?.schema_version!==1||!validId(row.source_id)||!path.isAbsolute(row.source_path??'')||!validHash(row.input_sha256))fail('INPUT_CONTRACT');
 const source=await fs.realpath(row.source_path),parent=await fs.realpath(path.dirname(path.resolve(outputDir)));
 let out=path.join(parent,path.basename(outputDir));
 try{out=await fs.realpath(out);}catch(error){if(error.code!=='ENOENT')throw error;}
 for(const file of [source,await fs.realpath(inputFile),await fs.realpath(moduleFile),await fs.realpath(pinFile)])if(overlap(out,path.dirname(file)))fail('INPUT_OUTPUT_OVERLAP');
 if((await fs.stat(source)).size>MAX_BYTES)fail('SOURCE_TOO_LARGE');
 const bytes=await fs.readFile(source);if(bytes.length>MAX_BYTES||hash(bytes)!==row.input_sha256)fail('INPUT_HASH_OR_SIZE_MISMATCH');
 const module=await fs.realpath(moduleFile),pin=strictJSON(await fs.readFile(pinFile));
 if(pin.imageId!==PIN.imageId||pin.workerModule!==PIN.workerModule||pin.workerSha256!==PIN.workerSha256||!isDeepStrictEqual([...(pin.exports??[])].sort(),[...PIN.exports].sort())||hash(await fs.readFile(module))!==PIN.workerSha256)fail('RUNTIME_PIN_MISMATCH');
 const w=await import(pathToFileURL(module));if(!isDeepStrictEqual(Object.keys(w).sort(),[...PIN.exports].sort()))fail('RUNTIME_EXPORTS_MISMATCH');
 await decoderReady(module);
 const tool=hash(await fs.readFile(fileURLToPath(import.meta.url)));
 let result;
 try{result=await normalize(w,bytes,row);}catch(error){result={...error.evidence,status:'quarantined',reason:error.message,output:null};}
 if(hash(await fs.readFile(source))!==row.input_sha256||hash(await fs.readFile(module))!==PIN.workerSha256||hash(await fs.readFile(fileURLToPath(import.meta.url)))!==tool)fail('SOURCE_RUNTIME_OR_TOOL_CHANGED');
 const {output,...evidence}=result;
 const receipt={schema_version:1,recipe_version:VERSION,source_id:row.source_id,metadata:row,source:{path:source,sha256:row.input_sha256,bytes:bytes.length},runtime:pin,tool_sha256:tool,
  identity:hash(Buffer.from(stable({input:row,recipe:VERSION,tool,runtime:pin}))),...evidence,source_hash_unchanged:true,units:'metres',numeric_pass:false,provenance_pass:false,visual_pass:false,import_ready:false};
 const written=await publishResult(out,receipt,output,async()=>{
  if(hash(await fs.readFile(source))!==row.input_sha256||hash(await fs.readFile(module))!==PIN.workerSha256||hash(await fs.readFile(fileURLToPath(import.meta.url)))!==tool)fail('SOURCE_RUNTIME_OR_TOOL_CHANGED');
 });await verifyStage(out);return written;
}
async function main(){
 const args=process.argv.slice(2),o={};
 for(let i=0;i<args.length;i+=2){if(!['--input','--output','--worker-module','--runtime-receipt'].includes(args[i])||!args[i+1]||o[args[i]])fail('CLI_ARGUMENTS');o[args[i]]=args[i+1];}
 if(Object.keys(o).length!==4)fail('CLI_ARGUMENTS');
 const receipt=await run(o['--input'],o['--output'],o['--worker-module'],o['--runtime-receipt']);console.log(stable({source_id:receipt.source_id,status:receipt.status,reason:receipt.reason??null,output:receipt.output}));
}
if(process.argv[1]===fileURLToPath(import.meta.url))await main();
