import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {parseGlb,hash,sourceContract,decoderReady,numericEvidence} from './decode-evidence.mjs';
export const VERSION='a05-repack-v1';
const fail=message=>{throw Error(message);};
export function imageBytes(raw,index){
 const image=raw.json.images[index],v=raw.json.bufferViews[image?.bufferView];
 if(!v||v.buffer!==0||!Number.isSafeInteger(v.byteOffset)||!Number.isSafeInteger(v.byteLength)||v.byteOffset<0||v.byteLength<1||v.byteOffset+v.byteLength>raw.json.buffers[0].byteLength||v.byteOffset+v.byteLength>raw.bin.length)fail('IMAGE_RANGE');
 return raw.bin.subarray(v.byteOffset,v.byteOffset+v.byteLength);
}
function protectedRanges(raw,changed){
 const j=raw.json,views=new Set(changed.map(i=>j.images[i].bufferView));
 if(views.size!==changed.length)fail('SHARED_IMAGE_VIEW');
 if(j.accessors?.some(a=>views.has(a.bufferView)||views.has(a.sparse?.indices?.bufferView)||views.has(a.sparse?.values?.bufferView)))fail('IMAGE_ACCESSOR_OVERLAP');
 if(j.images.some((im,i)=>!changed.includes(i)&&views.has(im.bufferView)))fail('SHARED_IMAGE_VIEW');
 const ranges=[];
 for(const [i,v] of j.bufferViews.entries()){
  if(v.buffer===0&&!views.has(i))ranges.push([v.byteOffset??0,(v.byteOffset??0)+v.byteLength]);
  const e=v.extensions?.EXT_meshopt_compression;
  if(e?.buffer===0)ranges.push([e.byteOffset??0,(e.byteOffset??0)+e.byteLength]);
 }
 const slots=changed.map(i=>{imageBytes(raw,i);const v=j.bufferViews[j.images[i].bufferView];return [v.byteOffset,v.byteOffset+v.byteLength];});
 for(let i=0;i<slots.length;i++)for(const [a,b] of [...ranges,...slots.slice(i+1)])if(slots[i][0]<b&&a<slots[i][1])fail('PHYSICAL_IMAGE_OVERLAP');
 return slots;
}
export function pack(json,bin){
 let jb=Buffer.from(JSON.stringify(json));jb=Buffer.concat([jb,Buffer.alloc((4-jb.length%4)%4,32)]);
 const bb=Buffer.concat([bin,Buffer.alloc((4-bin.length%4)%4)]),out=Buffer.alloc(28+jb.length+bb.length);
 out.writeUInt32LE(0x46546c67,0);out.writeUInt32LE(2,4);out.writeUInt32LE(out.length,8);out.writeUInt32LE(jb.length,12);out.writeUInt32LE(0x4e4f534a,16);jb.copy(out,20);
 out.writeUInt32LE(bb.length,20+jb.length);out.writeUInt32LE(0x004e4942,24+jb.length);bb.copy(out,28+jb.length);return out;
}
export function finalize(original,replacements){
 const raw=parseGlb(original),changed=[...replacements.keys()];sourceContract(raw);const slots=protectedRanges(raw,changed);
 const j=structuredClone(raw.json);let bin=Buffer.from(raw.bin);for(const [a,b] of slots)bin.fill(0,a,b);
 for(const [i,data] of replacements){
  const padding=Buffer.alloc((4-bin.length%4)%4);bin=Buffer.concat([bin,padding]);
  const view=j.bufferViews[j.images[i].bufferView];view.byteOffset=bin.length;view.byteLength=data.length;bin=Buffer.concat([bin,data]);
 }
 j.buffers[0].byteLength=bin.length;return pack(j,bin);
}
export function rawCompare(original,output,replacements){
 const a=parseGlb(original),b=parseGlb(output),changed=[...replacements.keys()],slots=protectedRanges(a,changed),normalized=structuredClone(b.json),allowed=[];
 for(const i of changed){
  const vi=a.json.images[i].bufferView,old=a.json.bufferViews[vi],actual=b.json.bufferViews?.[vi];
  if(!actual||!imageBytes(b,i).equals(replacements.get(i)))fail('FINAL_IMAGE_BYTES');
  for(const key of ['byteOffset','byteLength']){allowed.push({path:`/bufferViews/${vi}/${key}`,before:old[key],after:actual[key]});normalized.bufferViews[vi][key]=old[key];}
 }
 allowed.push({path:'/buffers/0/byteLength',before:a.json.buffers[0].byteLength,after:b.json.buffers?.[0]?.byteLength});
 if(!normalized.buffers?.[0])fail('BUFFER_MISSING');normalized.buffers[0].byteLength=a.json.buffers[0].byteLength;
 if(!equal(a.json,normalized))fail('RAW_JSON_MISMATCH');
 // Enforce the exact finalization recipe, not just a broad offset allowlist.
 const expected=finalize(original,replacements),expectedRaw=parseGlb(expected);
 if(!equal(b.json,expectedRaw.json)||!b.bin.equals(expectedRaw.bin))fail('PHYSICAL_BIN_MISMATCH');
 for(let i=0;i<a.json.images.length;i++)if(!changed.includes(i)&&!imageBytes(a,i).equals(imageBytes(b,i)))fail('UNCHANGED_IMAGE_BYTES');
 const prefix=Buffer.from(a.bin);for(const [x,y] of slots)prefix.fill(0,x,y);
 if(!b.bin.subarray(0,prefix.length).equals(prefix))fail('GEOMETRY_BYTES_CHANGED');
 return {pass:true,allowed_json_changes:allowed,original_bin_sha256:hash(a.bin),preserved_prefix_sha256:hash(prefix),zeroed_old_image_slots:slots,all_other_json_identical:true,physical_geometry_identical:true};
}
export function receiptMetadata(config){
 if(config.receipt_metadata===undefined)return {modification:'brand mark removed from texture',licence:'CC BY 4.0',author:'Amazon.com'};
 const m=config.receipt_metadata;
 if(!m||typeof m!=='object'||Array.isArray(m)||['modification','licence','author'].some(k=>typeof m[k]!=='string'||!m[k].trim()))fail('RECEIPT_METADATA');
 if(Object.keys(m).some(k=>!['modification','licence','author','licence_url','source_url','provenance'].includes(k)))fail('RECEIPT_METADATA_FIELDS');
 return structuredClone(m);
}
function accessorEvidence(doc){return doc.getRoot().listAccessors().map(a=>{const data=a.getArray();if(!data)fail('NO_ARRAY');return {name:a.getName(),type:a.getType(),componentType:a.getComponentType(),normalized:a.getNormalized(),count:a.getCount(),arrayType:data.constructor.name,byteLength:data.byteLength,sha256:hash(Buffer.from(data.buffer,data.byteOffset,data.byteLength))};});}
export async function run(configFile,out,moduleFile,pinFile){
 const c=JSON.parse(await fs.readFile(configFile)),pin=JSON.parse(await fs.readFile(pinFile));
 if(pin.imageId!=='sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac'||pin.workerSha256!=='0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9'||hash(await fs.readFile(moduleFile))!==pin.workerSha256)fail('RUNTIME_PIN');
 const w=await import(pathToFileURL(moduleFile));if(!equal(Object.keys(w).sort(),pin.exports.sort()))fail('RUNTIME_EXPORTS');await decoderReady(moduleFile);
 const input=await fs.readFile(c.source_path);if(hash(input)!==c.input_sha256)fail('SOURCE_HASH');const raw=parseGlb(input);sourceContract(raw);
 if(raw.json.images.some(im=>typeof im.name!=='string'||!im.name)||new Set(raw.json.images.map(im=>im.name)).size!==raw.json.images.length)fail('IMAGE_NAMES');
 const edited=await w.readGlb(input),replacements=new Map(),byName=new Map(edited.getRoot().listTextures().map(t=>[t.getName(),t]));
 if(c.images.length!==raw.json.images.length||byName.size!==c.images.length)fail('IMAGE_COUNT');
 for(const im of c.images){
  const data=await fs.readFile(im.file),name=raw.json.images[im.index].name,t=byName.get(name);
  if(hash(data)!==im.output_sha256||hash(imageBytes(raw,im.index))!==im.source_sha256||!t||hash(t.getImage())!==im.source_sha256)fail('IMAGE_IDENTITY');
  if(im.diff.outside_changed_pixels!==0||im.diff.outside_max!==0||im.diff.outside_mean!==0)fail('OUTSIDE_PIXEL_DIFF');
  if(im.regions.length){t.setImage(data);replacements.set(im.index,data);}else if(hash(data)!==im.source_sha256)fail('UNCHANGED_IMAGE_HASH');
 }
 const candidate=Buffer.from(await w.writeGlb(edited)),candidateRaw=parseGlb(candidate),workerPayloads=new Map();
 for(const [i,data] of replacements){const name=raw.json.images[i].name,index=candidateRaw.json.images.findIndex(im=>im.name===name);if(index<0||!imageBytes(candidateRaw,index).equals(data))fail('WORKER_IMAGE_BYTES');workerPayloads.set(i,imageBytes(candidateRaw,index));}
 const final=finalize(input,workerPayloads),rawProof=rawCompare(input,final,replacements);
 // Independent reads, never the mutated document or only in-memory geometry.
 const before=await w.readGlb(input),after=await w.readGlb(final),typed=accessorEvidence(before);
 if(!equal(typed,accessorEvidence(after)))fail('TYPED_DATA_CHANGED');
 const numeric=numericEvidence(before,w);if(!equal(numeric,numericEvidence(after,w)))fail('NUMERIC_CHANGED');
 for(const im of c.images){const t=after.getRoot().listTextures().find(t=>t.getName()===raw.json.images[im.index].name);if(!t||hash(t.getImage())!==im.output_sha256)fail('FRESH_IMAGE_HASH');}
 if(hash(await fs.readFile(c.source_path))!==c.input_sha256)fail('SOURCE_CHANGED');
 await fs.mkdir(out);const file=path.join(out,'primary.glb');await fs.writeFile(file,final,{flag:'wx'});
 const persisted=await fs.readFile(file);if(!persisted.equals(final))fail('PUBLISHED_BYTES');rawCompare(input,persisted,replacements);
 const receipt={schema_version:1,version:VERSION,source_id:c.source_id,source:{path:c.source_path,sha256:c.input_sha256,bytes:input.length},output:{path:file,sha256:hash(persisted),bytes:persisted.length},
  ...receiptMetadata(c),import_ready:false,visual_pass:false,terminal:true,status:'edited_evidence_only',
  method:'pinned worker setImage/writeGlb candidate; image payloads finalized in original raw skeleton with fixed geometry ranges and zeroed superseded image slots',
  worker_candidate_sha256:hash(candidate),runtime:{imageId:pin.imageId,workerSha256:pin.workerSha256},tool_sha256:hash(await fs.readFile(fileURLToPath(import.meta.url))),texture_tool:c.texture_tool,images:c.images,raw_comparison:rawProof,typed_data:{pass:true,accessors:typed},numeric,source_hash_unchanged:true};
 await fs.writeFile(path.join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({id:c.source_id,output:receipt.output,status:receipt.status}));
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const a=process.argv.slice(2);if(a.length!==4)fail('USAGE_CONFIG_OUTPUT_MODULE_PIN');await run(...a);
}
