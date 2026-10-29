import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import * as worker from '../../apps/worker/dist/glb.js';
import {normalize,compareRestored,parseGlb,residual,hash,run,publishResult,verifyStage,VERSION,PIN,WRITER_GENERATOR,decoderReady,PRESERVE_TOLERANCE,compareRawNodes,SDK_IDENTITY_TOLERANCE,FLOAT32_IDENTITY_SCALES} from './normalize-origin.mjs';
const moduleFile=path.resolve('apps/worker/dist/glb.js'),require=createRequire(moduleFile);
const sharp=require('sharp');
const {KHRMaterialsClearcoat}=await import(pathToFileURL(require.resolve('@gltf-transform/extensions').replace(/\.cjs$/,'.js')));
await decoderReady(moduleFile);
const size=b=>({width:b.max[0]-b.min[0],height:b.max[1]-b.min[1],depth:b.max[2]-b.min[2]});
const close=(a,b,t=1e-6)=>assert(Math.abs(a-b)<=t,`${a} != ${b}`);
async function fixture(anchor='FLOOR',position=[2,-3,4],options={}){
 const source=await worker.buildParametricBox({width:1,depth:2,height:3});
 const doc=await worker.readGlb(source),root=doc.getRoot();
 root.listNodes()[0].setTranslation(position);
 root.getDefaultScene().setExtras({sourceScene:'preserve'});
 if(options.texture){
  const png=await sharp(Buffer.from(Array.from({length:8*8*3},(_,i)=>(i*37)%256)),{raw:{width:8,height:8,channels:3}}).png().toBuffer();
  const texture=doc.createTexture('source image').setImage(new Uint8Array(png)).setMimeType('image/png');
  root.listMaterials()[0].setBaseColorTexture(texture);
  const ext=doc.createExtension(KHRMaterialsClearcoat).setRequired(true);
  root.listMaterials()[0].setExtension('KHR_materials_clearcoat',ext.createClearcoat().setClearcoatFactor(.25));
 }
 if(options.nested){
  const node=root.listNodes()[0],parent=doc.createNode('authored rotated scaled parent').setTranslation([5,0,7]).setScale([1.5,1.5,1.5]).setRotation([0,Math.SQRT1_2,0,Math.SQRT1_2]);
  root.getDefaultScene().removeChild(node);parent.addChild(node);root.getDefaultScene().addChild(parent);
  root.getDefaultScene().addChild(doc.createNode('independent root').setTranslation([9,8,7]));
 }
 let bytes=await worker.writeGlb(doc);
 if(options.compressed)bytes=(await worker.buildMobileDerivative(await worker.readGlb(bytes),{maxTriangles:25000,maxTexturePx:1024},bytes.length)).buffer;
 const actual=await worker.readGlb(bytes),bounds=worker.computeBounds(actual);
 const e={approved:true,source_sha256:hash(bytes),reviewer:'synthetic-reviewer',view_receipt_sha256:'a'.repeat(64),rationale:'Explicit synthetic placement/front evidence'};
 const row={schema_version:1,source_id:'synthetic',input_sha256:hash(bytes),anchor,binding_class:'ordinary_product',origin_policy:'editor_bbox_bottom_center',
  expected_bounds:bounds,expected_dimensions:size(bounds),placement_evidence:{...e,anchor},front_evidence:{...e,front_basis:'+Z'},prior_visual_hold:true};
 if(anchor==='SURFACE'){row.support_parent_reference='approved-support';row.placement_evidence.support_parent_reference=row.support_parent_reference;}
 return {bytes,row};
}
function rehash(row,bytes){
 const copy=structuredClone(row),value=hash(bytes);copy.input_sha256=value;
 copy.placement_evidence.source_sha256=value;copy.front_evidence.source_sha256=value;return copy;
}
function repack(raw,jsonText=JSON.stringify(raw.json)){
 const text=Buffer.from(jsonText),j=Buffer.alloc(Math.ceil(text.length/4)*4,32);text.copy(j);
 const b=raw.bin,out=Buffer.alloc(28+j.length+b.length);
 out.writeUInt32LE(0x46546c67,0);out.writeUInt32LE(2,4);out.writeUInt32LE(out.length,8);
 out.writeUInt32LE(j.length,12);out.writeUInt32LE(0x4e4f534a,16);j.copy(out,20);
 out.writeUInt32LE(b.length,20+j.length);out.writeUInt32LE(0x004e4942,24+j.length);b.copy(out,28+j.length);return out;
}
async function sourceRef(dir,bytes){
 const file=dir+'/'+hash(bytes)+'.source.glb';await fs.writeFile(file,bytes);return {path:file,sha256:hash(bytes)};
}
test('A04 off-centre ordinary FLOOR/WALL/CEILING/SURFACE normalize only origin',async()=>{
 for(const [anchor,position] of [['FLOOR',[2,0,-3]],['WALL',[0,-1.5,1]],['CEILING',[0,-3,0]],['SURFACE',[3,4,5]]]){
  const {bytes,row}=await fixture(anchor,position),original=hash(bytes),r=await normalize(worker,bytes,row);
  assert.equal(r.status,'staged');assert.equal(r.action,'translate_parent');assert.equal(hash(bytes),original);
  assert.deepEqual(r.translation,residual(row.expected_bounds).map(v=>v===0?0:-v));
  assert(residual(r.proof.final.bounds).every(v=>Math.abs(v)<=1e-6));assert.deepEqual(r.proof.source_dimensions,r.proof.final_dimensions);
  const before=parseGlb(bytes).json,after=parseGlb(r.output).json;
  assert.deepEqual(after.nodes.slice(0,-1),before.nodes);assert.deepEqual(after.nodes.at(-1).children,before.scenes[0].nodes);
  assert.deepEqual(after.nodes.at(-1).translation,r.translation);
  assert.equal(row.front_evidence.front_basis,'+Z');assert.equal(row.prior_visual_hold,true);
 }
});
test('A04 already-valid input preserves exact bytes and creates no wrapper',async()=>{
 for(const position of [[0,0,0],[.0000004,.0000004,-.0000004]]){
  const {bytes,row}=await fixture('FLOOR',position),r=await normalize(worker,bytes,row);
  assert.equal(r.action,'preserve_bytes');assert.deepEqual(r.output,bytes);assert.deepEqual(r.removed_transport_extensions,[]);
  assert.equal(parseGlb(r.output).json.nodes.length,parseGlb(bytes).json.nodes.length);
 }
});
test('A04 nested/scaled/rotated graph and multiple ordered roots survive verified-wrapper undo',async()=>{
 const {bytes,row}=await fixture('FLOOR',[2,-3,4],{nested:true}),r=await normalize(worker,bytes,row);
 assert.equal(r.status,'staged');
 assert.deepEqual(parseGlb(r.output).json.nodes.slice(0,-1),parseGlb(bytes).json.nodes);
 assert.deepEqual(parseGlb(r.output).json.nodes.at(-1).children,parseGlb(bytes).json.scenes[0].nodes);
 assert.deepEqual((await compareRestored(worker,bytes,r.output,r.translation,true)).data,r.proof.data);
});
test('A04 compressed WebP/quantized/material input removes meshopt only and retains exact content',async()=>{
 const {bytes,row}=await fixture('WALL',[2,-1,4],{texture:true,compressed:true}),r=await normalize(worker,bytes,row);
 assert.deepEqual(r.removed_transport_extensions,['EXT_meshopt_compression']);
 for(const name of ['KHR_mesh_quantization','EXT_texture_webp','KHR_materials_clearcoat'])assert(r.proof.output_extensions.includes(name));
 assert(r.proof.data.accessors.some(a=>a.normalized&&a.componentType===5122));assert.equal(r.proof.data.images.length,1);
 assert.equal(r.proof.data.images[0].mime,'image/webp');assert(!r.proof.output_extensions.includes('EXT_meshopt_compression'));
});
test('A04 raw unsupported extension/property is rejected before any decoder entry',async()=>{
 const f=await fixture();
 for(const mutate of [j=>j.extensionsUsed=['EXT_unknown'],j=>{j.materials[0].extensions={EXT_unknown:{data:1}};},j=>{j.nodes[0].opaqueUnknown=42;},j=>{j.bufferViews[0].extras={opaque:'no skip'};}]){
  const raw=parseGlb(f.bytes);mutate(raw.json);const bytes=repack(raw),row=rehash(f.row,bytes);
  await assert.rejects(normalize({readGlb:()=>assert.fail('must reject before decoding')},bytes,row),/UNSUPPORTED_EXTENSION|UNSUPPORTED_RAW_PROPERTY/);
 }
});
test('A04 reader loss of a raw retained extension payload cannot pass double decoding',async()=>{
 const f=await fixture('WALL',[0,0,1],{texture:true}),raw=parseGlb(f.bytes);
 raw.json.materials[0].extensions.KHR_materials_clearcoat.unknownField=.8;
 const bytes=repack(raw),row=rehash(f.row,bytes);
 await assert.rejects(normalize(worker,bytes,row),/RAW_RETAINED_EXTENSION_MISMATCH/);
});
test('A04 unsupported bindings or missing hash-linked front/placement evidence quarantine without decode',async()=>{
 const f=await fixture('SURFACE');
 for(const mutate of [r=>r.binding_class='opening',r=>r.binding_class='builtin_unresolved',r=>r.anchor='unknown',r=>delete r.front_evidence,r=>r.front_evidence.front_basis='-Z',r=>r.front_evidence.source_sha256='f'.repeat(64),r=>r.placement_evidence.approved=false,r=>delete r.support_parent_reference,r=>r.placement_evidence.support_parent_reference='wrong-parent',r=>delete r.expected_dimensions]){
  const row=structuredClone(f.row);mutate(row);
  const result=await normalize({readGlb:()=>assert.fail('excluded contracts must not decode')},f.bytes,row);
  assert.equal(result.status,'quarantined');assert.equal(result.output,null);
 }
});
test('A04 material, sampler, images and typed accessor corruption cannot hide behind correct bounds',async()=>{
 const f=await fixture('WALL',[2,-1,3],{texture:true});
 for(const mutate of [
  d=>d.getRoot().listMaterials()[0].setRoughnessFactor(.13),
  d=>d.getRoot().listMaterials()[0].getBaseColorTextureInfo().setWrapS(33071),
  d=>{const t=d.getRoot().listTextures()[0],a=new Uint8Array(t.getImage());a[a.length-1]^=1;t.setImage(a);},
  d=>{const a=d.getRoot().listAccessors().find(a=>a.getType()==='VEC3'&&!a.getName());a.getArray()[0]+=.1;},
 ]){
  const corrupt={...worker,writeGlb:async d=>{mutate(d);return worker.writeGlb(d);}};
  await assert.rejects(normalize(corrupt,f.bytes,f.row),/FULL_DOCUMENT_MISMATCH|TYPED_DATA_IMAGE_OR_EXTENSION_MISMATCH|TRANSLATED_BOUNDS_MISMATCH|BOTTOM_CENTER_RESIDUAL/);
 }
});
test('A04 unauthorized wrapper properties, child transforms and extra roots fail proof',async()=>{
 const f=await fixture(),r=await normalize(worker,f.bytes,f.row);
 for(const mutate of [j=>j.nodes.at(-1).scale=[2,2,2],j=>j.nodes.at(-1).extras={opaque:1},j=>j.scenes[0].nodes.push(0),j=>j.nodes.at(-1).translation[0]+=.1,j=>j.nodes[0].name='changed original node']){
  const raw=parseGlb(r.output);mutate(raw.json);
  await assert.rejects(compareRestored(worker,f.bytes,repack(raw),r.translation,true),/WRAPPER|BOUNDS_MISMATCH|BOTTOM_CENTER_RESIDUAL|AMBIGUOUS_NODE_PARENTS|RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH|FULL_DOCUMENT_MISMATCH/);
 }
});
test('A04 source bounds/dimensions and all float/accessor data must be finite and match',async()=>{
 const f=await fixture();
 await assert.rejects(normalize(worker,f.bytes,{...f.row,expected_bounds:{min:[0,0,0],max:[1,3,2]}}),/SOURCE_BOUNDS_MISMATCH/);
 await assert.rejects(normalize(worker,f.bytes,{...f.row,expected_dimensions:{width:2,depth:2,height:3}}),/SOURCE_DIMENSIONS_MISMATCH/);
 const raw=parseGlb(f.bytes),a=raw.json.accessors[raw.json.meshes[0].primitives[0].attributes.NORMAL],view=raw.json.bufferViews[a.bufferView];
 raw.bin=Buffer.from(raw.bin);raw.bin.writeFloatLE(NaN,(view.byteOffset??0)+(a.byteOffset??0));const bytes=repack(raw);
 await assert.rejects(normalize(worker,bytes,rehash(f.row,bytes)),/NONFINITE_ACCESSOR/);
 await assert.rejects(normalize(worker,f.bytes,{...f.row,input_sha256:'f'.repeat(64)}),/INPUT_HASH_MISMATCH/);
});
test('A04 atomic new-output receipts, downstream pending lineage and partial/tamper refusal',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-publish-'));
 try{
  const f=await fixture('SURFACE'),r=await normalize(worker,f.bytes,f.row),{output,...evidence}=r;
  const receipt={schema_version:1,recipe_version:VERSION,metadata:f.row,...evidence,import_ready:false,visual_pass:false,provenance_pass:false};
  const final=await publishResult(dir+'/run',{...receipt,source:await sourceRef(dir,f.bytes)},output);assert.equal((await verifyStage(dir+'/run')).terminal,true);
  assert.equal(final.metadata.support_parent_reference,'approved-support');assert.equal(final.metadata.prior_visual_hold,true);
  for(const item of Object.values(final.downstream)){assert.equal(item.source_sha256,hash(output));assert.equal(item.path,null);}
  assert.equal(final.downstream.mobile.reuse_pretranslation,false);assert.equal(final.downstream.height_map.reuse_pretranslation,false);
  await assert.rejects(publishResult(dir+'/run',{...receipt,source:await sourceRef(dir,f.bytes)},output),/EEXIST/);
  await fs.mkdir(dir+'/partial');await fs.writeFile(dir+'/partial/staged.glb',output);
  await assert.rejects(verifyStage(dir+'/partial'),/ENOENT/);await assert.rejects(publishResult(dir+'/partial',receipt,output),/EEXIST/);
  await fs.appendFile(dir+'/run/staged.glb','corrupt');await assert.rejects(verifyStage(dir+'/run'),/OUTPUT_HASH_MISMATCH/);
  await publishResult(dir+'/excluded',{schema_version:1,recipe_version:VERSION,status:'quarantined',reason:'UNRESOLVED_OR_EXCLUDED_BINDING',import_ready:false,visual_pass:false,provenance_pass:false},null);
  assert.equal((await verifyStage(dir+'/excluded')).output,null);await assert.rejects(fs.stat(dir+'/excluded/staged.glb'),/ENOENT/);
 }finally{await fs.rm(dir,{recursive:true});}
});
test('A04 CLI safety refuses wrong source/runtime hash and canonical overlapping paths before publication',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-safety-'));
 try{
  await fs.mkdir(dir+'/inputs');await fs.mkdir(dir+'/outputs');const f=await fixture();
  const row={...f.row,source_path:dir+'/inputs/source.glb'};await fs.writeFile(row.source_path,f.bytes);await fs.writeFile(dir+'/inputs/pin.json',JSON.stringify(PIN));
  const input=dir+'/inputs/input.json';await fs.writeFile(input,JSON.stringify(row));
  await assert.rejects(run(input,dir+'/outputs/run',moduleFile,dir+'/inputs/pin.json'),/RUNTIME_PIN_MISMATCH/);
  await assert.rejects(fs.stat(dir+'/outputs/run'),/ENOENT/);
  await assert.rejects(run(input,dir+'/inputs/nested',moduleFile,dir+'/inputs/pin.json'),/INPUT_OUTPUT_OVERLAP/);
  await fs.symlink(dir+'/inputs',dir+'/alias');await assert.rejects(run(input,dir+'/alias/nested',moduleFile,dir+'/inputs/pin.json'),/INPUT_OUTPUT_OVERLAP/);
  await assert.rejects(run(input,dir,moduleFile,dir+'/inputs/pin.json'),/INPUT_OUTPUT_OVERLAP/);
  await fs.writeFile(input,JSON.stringify({...row,input_sha256:'f'.repeat(64)}));await assert.rejects(run(input,dir+'/outputs/hash',moduleFile,dir+'/inputs/pin.json'),/INPUT_HASH_OR_SIZE_MISMATCH/);
  assert.equal(hash(await fs.readFile(row.source_path)),f.row.input_sha256);
  const cli=spawnSync(process.execPath,['tools/catalog-assets/normalize-origin.mjs','--input',input,'--output',dir+'/outputs/cli','--worker-module',moduleFile,'--runtime-receipt',dir+'/inputs/pin.json'],{encoding:'utf8',timeout:5000});
  assert.notEqual(cli.status,0);await assert.rejects(fs.stat(dir+'/outputs/cli'),/ENOENT/);
 }finally{await fs.rm(dir,{recursive:true});}
});
test('A04 actual editor placement math: floor, wall back plane, ceiling reach, SURFACE top and parent reference',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-placement-'));
 try{
  // Transpile existing source to temporary ESM with installed TypeScript; no app
  // edits/build. Only module paths are rewritten. Math is actual app code.
  const ts=createRequire(path.resolve('package.json'))('typescript');
  const engineUrl=pathToFileURL(path.resolve('packages/scene-engine/dist/index.js')).href;
  for(const name of ['buildPlacedItem','heightRules']){
   const original=await fs.readFile(`apps/web/src/editor/${name}.ts`,'utf8');
   const js=ts.transpileModule(original,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,verbatimModuleSyntax:false}}).outputText
    .replaceAll("'@keyif/scene-engine'",JSON.stringify(engineUrl)).replace("'./heightRules'","'./heightRules.mjs'");
   await fs.writeFile(`${dir}/${name}.mjs`,js);
  }
  const {buildPlacedItem}=await import(pathToFileURL(dir+'/buildPlacedItem.mjs'));
  const {validateScene}=await import(engineUrl);
  const room={schemaVersion:1,source:'CONFIGURATOR_RECT',originClass:'C',floorPolygon:[[0,0],[8,0],[8,8],[0,8]],ceilingHeight:4,openings:[],capturedObjects:[],raisedAreas:[],ceilingAreas:[]};
  const scene={schemaVersion:1,items:[]};
  const results={};
  for(const anchor of ['FLOOR','WALL','CEILING','SURFACE']){
   const f=await fixture(anchor,anchor==='CEILING'?[0,-3,0]:[2,-1,4]),normalized=await normalize(worker,f.bytes,f.row);
   const dims=normalized.proof.final_dimensions;
   const product={id:'candidate',...dims,anchorType:anchor,fixtureType:'NONE',asset:{version:1}};
   const pose={position:{x:4,y:0.5,z:anchor==='WALL'?.01:4},rotationY:0};
   const item=buildPlacedItem(room,scene,product,pose),bounds=normalized.proof.final.bounds;
   if(anchor==='FLOOR')close(item.position.y+bounds.min[1],0);
   if(anchor==='CEILING')close(item.position.y+bounds.max[1],room.ceilingHeight);
   if(anchor==='WALL'){
    close(item.rotationY,0);assert.equal(item.wallIndex,0);
    close(item.position.z+bounds.min[2],0);close(item.position.z,dims.depth/2);
   }
   results[anchor]={item,normalized,product};
  }
  const surface=results.SURFACE;
  const support={id:'approved-support',productId:'support-product',position:{x:4,y:0.2,z:4},rotationY:0,anchor:'FLOOR',variantId:null,assetVersion:1,origin:'MANUAL'};
  const supportDims={productId:'support-product',width:4,depth:4,height:.8,anchorType:'FLOOR'};
  // SURFACE host selection is an explicit placement decision; buildPlacedItem
  // alone does not assign it. Preserve the approved reference, then use actual
  // scene-engine validation plus normalized geometry to check support contact.
  const child={...surface.item,id:'supported-child',parentItemId:'approved-support',position:{x:4,y:support.position.y+supportDims.height,z:4}};
  close(child.position.y+surface.normalized.proof.final.bounds.min[1],1);
  assert.equal(child.parentItemId,'approved-support');
  const products=new Map([['support-product',supportDims],['candidate',{productId:'candidate',...surface.normalized.proof.final_dimensions,anchorType:'SURFACE'}]]);
  const hosted={...scene,items:[support,child]};
  const accepted=validateScene(room,hosted,products,{skipWalkway:true});
  assert(!accepted.issues.some(i=>i.code==='ANCHOR_SURFACE'));
  const wrong=validateScene(room,{...hosted,items:[support,{...child,parentItemId:'wrong-support'}]},products,{skipWalkway:true});
  assert(wrong.issues.some(i=>i.code==='ANCHOR_SURFACE'));
  // This is math-only synthetic evidence, not interactive/phone QA.
 }finally{await fs.rm(dir,{recursive:true});}
});
test('A04 publication interruption or late source-hash failure never publishes terminal completion',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-interrupted-'));
 try{
  const f=await fixture(),r=await normalize(worker,f.bytes,f.row),{output,...evidence}=r;
  const receipt={schema_version:1,recipe_version:VERSION,...evidence,import_ready:false,visual_pass:false,provenance_pass:false};
  await assert.rejects(publishResult(dir+'/run',{...receipt,source:await sourceRef(dir,f.bytes)},output,async()=>{throw Error('SOURCE_RUNTIME_OR_TOOL_CHANGED');}),/SOURCE_RUNTIME_OR_TOOL_CHANGED/);
  assert.equal(hash(await fs.readFile(dir+'/run/staged.glb')),hash(output));
  await assert.rejects(fs.stat(dir+'/run/receipt.json'),/ENOENT/);
  await assert.rejects(verifyStage(dir+'/run'),/ENOENT/);
  await assert.rejects(publishResult(dir+'/run',{...receipt,source:await sourceRef(dir,f.bytes)},output),/EEXIST/);
 }finally{await fs.rm(dir,{recursive:true});}
});
test('A04 raw matrix/range metadata loss cannot be hidden by identical SDK-decoded documents',async()=>{
 const f=await fixture();
 const matrix=parseGlb(f.bytes);
 matrix.json.nodes[0]={name:'authored-matrix',mesh:0,matrix:[1,0,0,0,.2,1,0,0,0,0,1,0,2,-3,4,1]};
 const bytes=repack(matrix),doc=await worker.readGlb(bytes),bounds=worker.computeBounds(doc);
 const row={...rehash(f.row,bytes),expected_bounds:bounds,expected_dimensions:size(bounds)};
 await assert.rejects(normalize(worker,bytes,row),/RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH/);
 const ranges=parseGlb(f.bytes);
 const accessor=ranges.json.accessors[ranges.json.meshes[0].primitives[0].attributes.NORMAL];accessor.min=[-1,-1,-1];accessor.max=[1,1,1];
 const withRanges=repack(ranges);
 await assert.rejects(normalize(worker,withRanges,rehash(f.row,withRanges)),/RAW_ACCESSOR_RANGE_MISMATCH/);
});
test('A04 R1 PBR/texture extras and invalid texture names reject before decoding, even for empty authored values',async()=>{
 const f=await fixture('FLOOR',[2,-3,4],{texture:true});
 for(const value of [{source:'must not disappear'},{},[],null,'',false,0]){
  for(const target of ['pbr-extras','texture-name','texture-extras']){
   const raw=parseGlb(f.bytes);
   if(target==='pbr-extras')raw.json.materials[0].pbrMetallicRoughness.extras=value;
   else raw.json.textures[0][target==='texture-name'?'name':'extras']=value;
   const bytes=repack(raw);let calls=0;
   await assert.rejects(normalize({readGlb:()=>{calls++;assert.fail('raw rejection must precede decoder');}},bytes,rehash(f.row,bytes)),/UNSUPPORTED_RAW_PROPERTY/,target);
   assert.equal(calls,0);assert.deepEqual(parseGlb(bytes).json,raw.json);
  }
 }
});
test('A04 R1 audit rejects other ownerless metadata/declarations before decoding',async()=>{
 const f=await fixture('FLOOR',[2,-3,4],{texture:true});
 const changes=[
  j=>{j.materials[0].pbrMetallicRoughness.extensions={};},
  j=>{j.samplers[0].extensions={};},
  j=>{j.asset.minVersion='2.0';},
  j=>{j.asset.extensions={};},
  j=>{j.cameras=[{type:'perspective',perspective:{yfov:1,znear:.1,extras:{}}}];},
  j=>{j.cameras=[{type:'perspective',perspective:{yfov:1,znear:.1,extensions:{}}}];},
  j=>{j.cameras=[{type:'orthographic',orthographic:{xmag:1,ymag:1,znear:.1,zfar:10,extras:{probe:1}}}];},
  j=>{j.cameras=[{type:'orthographic',orthographic:{xmag:1,ymag:1,znear:.1,zfar:10,extensions:{}}}];},
 ];
 for(const change of changes){
  const raw=parseGlb(f.bytes);change(raw.json);const bytes=repack(raw);let calls=0;
  await assert.rejects(normalize({readGlb:()=>{calls++;assert.fail('ownerless field reached decoder');}},bytes,rehash(f.row,bytes)),/UNSUPPORTED_RAW_PROPERTY/);
  assert.equal(calls,0);
 }
});
test('A04 R2 empty or non-object owned extras/names reject before decoding',async()=>{
 const f=await fixture('FLOOR',[2,-3,4],{texture:true});
 const sites=[
  [j=>j,'extras'],[j=>j.asset,'extras'],[j=>j.materials[0],'extras'],[j=>j.materials[0],'name'],
  [j=>j.accessors[0],'extras'],[j=>j.accessors[0],'name'],[j=>j.meshes[0],'extras'],[j=>j.meshes[0],'name'],
  [j=>j.meshes[0].primitives[0],'extras'],[j=>j.nodes[0],'extras'],[j=>j.nodes[0],'name'],[j=>j.scenes[0],'extras'],
  [j=>j.images[0],'extras'],[j=>j.images[0],'name'],[j=>j.materials[0].pbrMetallicRoughness.baseColorTexture,'extras'],
 ];
 for(const [site,key] of sites){
  for(const value of key==='name'?['',0,null,{}]:[{},[],'abc',0,false,null]){
   const raw=parseGlb(f.bytes);site(raw.json)[key]=value;const bytes=repack(raw);let calls=0;
   await assert.rejects(normalize({readGlb:()=>{calls++;assert.fail('falsy owned metadata reached decoder');}},bytes,rehash(f.row,bytes)),/UNSUPPORTED_RAW_PROPERTY/,`${key}=${JSON.stringify(value)}`);
   assert.equal(calls,0);
  }
 }
});
test('A04 R2 morph targets reject before decoding (writer would add mesh.extras.targetNames)',async()=>{
 const f=await fixture('FLOOR',[2,-3,4],{texture:true});
 const raw=parseGlb(f.bytes);raw.json.meshes[0].primitives[0].targets=[{}];const bytes=repack(raw);let calls=0;
 await assert.rejects(normalize({readGlb:()=>{calls++;}},bytes,rehash(f.row,bytes)),/UNSUPPORTED_RAW_PROPERTY/);
 assert.equal(calls,0);
});
test('A04 R3 declares the old R1 generator replacement and retains source provenance',async()=>{
 const f=await fixture(),raw=parseGlb(f.bytes);
 raw.json.asset.generator='source-authored generator provenance';
 const bytes=repack(raw);
 const result=await normalize(worker,bytes,rehash(f.row,bytes));
 assert.equal(result.action,'translate_parent');
 assert.equal(result.source_asset_generator,'source-authored generator provenance');
 assert.equal(result.proof.source_asset_generator,result.source_asset_generator);
 assert.equal(result.output_asset_generator,WRITER_GENERATOR);
 assert.equal(parseGlb(bytes).json.asset.generator,'source-authored generator provenance');
});
test('A04 R1 metadata with actual Material/Image/TextureInfo SDK owners still survives exactly',async()=>{
 const f=await fixture('FLOOR',[2,-3,4],{texture:true}),raw=parseGlb(f.bytes);
 raw.json.materials[0].extras={materialAudit:{author:'synthetic',edition:3}};
 raw.json.images[0].extras={imageAudit:['licensed','synthetic']};
 raw.json.materials[0].pbrMetallicRoughness.baseColorTexture.extras={textureInfoAudit:{texCoord:0}};
 const bytes=repack(raw),row=rehash(f.row,bytes),r=await normalize(worker,bytes,row),out=parseGlb(r.output).json;
 assert.equal(r.status,'staged');
 assert.deepEqual(out.materials[0].extras,raw.json.materials[0].extras);
 assert.deepEqual(out.images[0].extras,raw.json.images[0].extras);
 assert.deepEqual(out.materials[0].pbrMetallicRoughness.baseColorTexture.extras,raw.json.materials[0].pbrMetallicRoughness.baseColorTexture.extras);
 const corrupt={...worker,writeGlb:async d=>{d.getRoot().listMaterials()[0].setExtras({changed:'not preserved'});return worker.writeGlb(d);}};
 await assert.rejects(normalize(corrupt,bytes,row),/FULL_DOCUMENT_MISMATCH/);
});


test('A04 R3 writer constant is independent and matches resolved core 4.5.0 (local worker only)',async()=>{
 assert.equal(WRITER_GENERATOR,'glTF-Transform v4.5.0');
 const corePackage=JSON.parse(await fs.readFile(path.resolve(path.dirname(require.resolve('@gltf-transform/core')),'../package.json'),'utf8'));
 assert.equal(corePackage.version,'4.5.0');
 const bytes=await worker.buildParametricBox({width:1,depth:2,height:3});
 assert.equal(parseGlb(bytes).json.asset.generator,WRITER_GENERATOR);
 assert.equal((await worker.readGlb(bytes)).getRoot().getAsset().generator,WRITER_GENERATOR);
});

test('A04 R3 MI2glTF, Blender and absent generators translate with proof and receipt provenance',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-r3-generator-'));
 try{
  for(const [i,generator]of ['MI2glTF','Khronos glTF Blender I/O v4.2.70',null].entries()){
   const f=await fixture('FLOOR',[2,-3,4],{texture:true}),raw=parseGlb(f.bytes);
   if(generator===null)delete raw.json.asset.generator;else raw.json.asset.generator=generator;
   raw.json.asset.copyright='© Synthetic licence retained';raw.json.asset.extras={owner:'synthetic',revision:3};
   const bytes=repack(raw),original=Buffer.from(bytes),result=await normalize(worker,bytes,rehash(f.row,bytes));
   assert.equal(result.status,'staged');assert.equal(result.action,'translate_parent');
   assert.equal(result.source_asset_generator,generator);assert.equal(result.output_asset_generator,WRITER_GENERATOR);
   assert.equal(result.proof.source_asset_generator,generator);assert.equal(result.proof.output_asset_generator,WRITER_GENERATOR);
   const output=parseGlb(result.output).json.asset,source={...raw.json.asset};
   delete source.generator;const rest={...output};delete rest.generator;
   assert.deepEqual(rest,source);assert.deepEqual(bytes,original);
   assert.deepEqual(parseGlb(result.output).json.nodes.slice(0,-1),raw.json.nodes);
   const {output:staged,...evidence}=result;
   const receipt={schema_version:1,recipe_version:VERSION,...evidence,import_ready:false,visual_pass:false,provenance_pass:false};
   await publishResult(dir+'/'+i,{...receipt,source:await sourceRef(dir,bytes),metadata:{input_sha256:hash(bytes)}},staged);
   const verified=await verifyStage(dir+'/'+i);
   assert.equal(verified.recipe_version,'a04-editor-origin-v5');
   assert.equal(verified.source_asset_generator,generator);assert.equal(verified.output_asset_generator,WRITER_GENERATOR);
  }
 }finally{await fs.rm(dir,{recursive:true});}
});

test('A04 R3 preserve_bytes retains arbitrary or absent generator exactly',async()=>{
 for(const generator of ['MI2glTF','Khronos glTF Blender I/O v4.2.70',null]){
  const f=await fixture('FLOOR',[0,0,0]),raw=parseGlb(f.bytes);
  if(generator===null)delete raw.json.asset.generator;else raw.json.asset.generator=generator;
  const bytes=repack(raw),r=await normalize(worker,bytes,rehash(f.row,bytes));
  assert.equal(r.action,'preserve_bytes');assert.deepEqual(r.output,bytes);
  assert.equal(r.source_asset_generator,generator);assert.equal(r.output_asset_generator,generator);
  const changed=parseGlb(bytes);changed.json.asset.generator='different output writer';
  await assert.rejects(compareRestored(worker,bytes,repack(changed),[0,0,0],false),/RAW_ASSET_METADATA_MISMATCH/);
 }
});

test('A04 R3 unexpected writer generator and raw copyright/extras mutations fail exact asset check',async()=>{
 const f=await fixture(),raw=parseGlb(f.bytes);
 raw.json.asset.generator='MI2glTF';raw.json.asset.copyright='Synthetic licence';raw.json.asset.extras={revision:3};
 const bytes=repack(raw),row=rehash(f.row,bytes);
 for(const mutate of [asset=>asset.generator='unapproved writer',asset=>delete asset.generator,
  asset=>asset.copyright='different licence',asset=>delete asset.copyright,asset=>asset.extras={revision:4}]){
  const corrupt={...worker,writeGlb:async doc=>{const written=parseGlb(Buffer.from(await worker.writeGlb(doc)));mutate(written.json.asset);return repack(written);}};
  await assert.rejects(normalize(corrupt,bytes,row),/RAW_ASSET_METADATA_MISMATCH/);
 }
 const extra={...worker,writeGlb:async doc=>{const written=parseGlb(Buffer.from(await worker.writeGlb(doc)));written.json.asset.unknownKey='must reject';return repack(written);}};
 await assert.rejects(normalize(extra,bytes,row),/UNSUPPORTED_RAW_PROPERTY/);
});

test('A04 R3 empty/non-string generator and copyright reject before any decode on both paths',async()=>{
 for(const position of [[0,0,0],[2,-3,4]]){
  const f=await fixture('FLOOR',position);
  for(const key of ['generator','copyright'])for(const value of ['',null,0,false,[],{}]){
   const raw=parseGlb(f.bytes);raw.json.asset[key]=value;const bytes=repack(raw);let reads=0;
   await assert.rejects(normalize({readGlb:()=>{reads++;assert.fail('invalid asset metadata reached decoder');}},bytes,rehash(f.row,bytes)),/UNSUPPORTED_RAW_PROPERTY/);
   assert.equal(reads,0);
  }
 }
});

test('A04 R3 runtime decoded generator mismatch aborts without writing',async()=>{
 for(const position of [[0,0,0],[2,-3,4]]){
  const f=await fixture('FLOOR',position);let writes=0;
  const wrongRuntime={...worker,readGlb:async bytes=>{const doc=await worker.readGlb(bytes);doc.getRoot().getAsset().generator='another runtime';return doc;},writeGlb:()=>{writes++;assert.fail('runtime mismatch reached writer');}};
  await assert.rejects(normalize(wrongRuntime,f.bytes,f.row),/RUNTIME_GENERATOR_MISMATCH/);assert.equal(writes,0);
 }
});

test('A04 R3 R1 common-mode reader copyright loss remains rejected by raw proof',async()=>{
 const f=await fixture(),raw=parseGlb(f.bytes);raw.json.asset.generator='MI2glTF';raw.json.asset.copyright='Synthetic immutable licence';
 const bytes=repack(raw);let reads=0;
 const lossy={...worker,readGlb:async bytes=>{reads++;const doc=await worker.readGlb(bytes);delete doc.getRoot().getAsset().copyright;return doc;}};
 await assert.rejects(normalize(lossy,bytes,rehash(f.row,bytes)),/RAW_ASSET_METADATA_MISMATCH/);
 assert.equal(reads,3);assert.equal(parseGlb(bytes).json.asset.copyright,'Synthetic immutable licence');
});

test('A04 R3 verifyStage rejects v1 and malformed or action-inconsistent generator provenance',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-r3-receipt-'));
 try{
  for(const [index,position]of [[0,0,0],[2,-3,4]].entries()){
   const f=await fixture('FLOOR',position),raw=parseGlb(f.bytes);delete raw.json.asset.generator;
   const bytes=repack(raw),r=await normalize(worker,bytes,rehash(f.row,bytes)),{output,...evidence}=r;
   const destination=dir+'/'+index;
   await publishResult(destination,{source:await sourceRef(dir,bytes),metadata:{input_sha256:hash(bytes)},schema_version:1,recipe_version:VERSION,...evidence,import_ready:false,visual_pass:false,provenance_pass:false},output);
   const good=await verifyStage(destination),file=destination+'/receipt.json';
   for(const mutate of [r=>r.recipe_version='a04-editor-origin-v1',r=>r.recipe_version='a04-editor-origin-v2',r=>delete r.source_asset_generator,
    r=>r.source_asset_generator='',r=>r.source_asset_generator=false,r=>delete r.output_asset_generator,
    r=>r.output_asset_generator='unapproved writer',r=>r.action='unknown']){
    const bad=structuredClone(good);mutate(bad);await fs.writeFile(file,JSON.stringify(bad));
    await assert.rejects(verifyStage(destination),/INCOMPLETE_RECEIPT/);
   }
   await fs.writeFile(file,JSON.stringify(good));assert.equal((await verifyStage(destination)).action,r.action);
  }
 }finally{await fs.rm(dir,{recursive:true});}
});

async function blenderLikeFixture(shared=false){
 const f=await fixture(),doc=await worker.readGlb(f.bytes),mesh=doc.getRoot().listMeshes()[0],first=mesh.listPrimitives()[0];
 for(let i=1;i<4;i++){
  const primitive=first.clone();
  if(!shared){
   for(const semantic of first.listSemantics())primitive.setAttribute(semantic,first.getAttribute(semantic).clone().setName(`${i}-${semantic}`));
   // Distinct geometry stays inside primitive 0's original bbox, so no contract metrics change.
   const position=primitive.getAttribute('POSITION');
   position.setArray(new Float32Array(position.getArray().map(v=>v*(1-i*.15))));
   primitive.setIndices(first.getIndices().clone().setName(`${i}-indices`));
  }
  mesh.addPrimitive(primitive);
 }
 const raw=parseGlb(Buffer.from(await worker.writeGlb(doc))),order=[];
 // Reproduce Blender's per-primitive P/N/UV/I raw order rather than SDK bucket order.
 for(const p of raw.json.meshes[0].primitives){
  for(const semantic of ['POSITION','NORMAL','TEXCOORD_0'])if(p.attributes[semantic]!==undefined)order.push(p.attributes[semantic]);
  order.push(p.indices);
 }
 const unique=[...new Set(order)],mapping=new Map(unique.map((old,index)=>[old,index]));
 assert.equal(unique.length,raw.json.accessors.length);
 raw.json.accessors=unique.map(index=>raw.json.accessors[index]);
 for(const a of raw.json.accessors)delete a.normalized; // Blender omits the false default.
 for(const p of raw.json.meshes[0].primitives){for(const semantic of Object.keys(p.attributes))p.attributes[semantic]=mapping.get(p.attributes[semantic]);p.indices=mapping.get(p.indices);}
 raw.json.asset.generator='Khronos glTF Blender I/O v4.2.70';
 const bytes=repack(raw);return {...f,bytes,row:rehash(f.row,bytes)};
}
async function namedTextureFixture(position=[2,-3,4],compressed=false){
 const f=await fixture('FLOOR',position,{texture:true,compressed}),raw=parseGlb(f.bytes);raw.json.asset.generator='MI2glTF';
 const definition={...raw.json.textures[0]};raw.json.samplers=[{}];
 raw.json.textures=[0,1,2].map(i=>({...definition,sampler:0,name:`MI2 texture ${i}`}));
 const m=raw.json.materials[0];m.pbrMetallicRoughness.baseColorTexture.index=1;
 m.pbrMetallicRoughness.metallicRoughnessTexture={index:2};m.extensions.KHR_materials_clearcoat.clearcoatTexture={index:0};
 const bytes=repack(raw);return {...f,bytes,row:rehash(f.row,bytes)};
}
function corruptWritten(mutate){return {...worker,writeGlb:async doc=>{const raw=parseGlb(Buffer.from(await worker.writeGlb(doc)));mutate(raw.json);return repack(raw);}};}

test('A04 R4 Blender four-primitive accessor order stages with reference-ordered typed evidence',async()=>{
 const f=await blenderLikeFixture(),before=parseGlb(f.bytes).json,result=await normalize(worker,f.bytes,f.row),after=parseGlb(result.output).json;
 assert.equal(VERSION,'a04-editor-origin-v5');assert.equal(result.status,'staged');
 assert.equal(before.accessors.length,16);assert.equal(result.proof.accessor_mapping.length,16);
 assert.notEqual(before.meshes[0].primitives[1].attributes.POSITION,after.meshes[0].primitives[1].attributes.POSITION);
 assert(result.proof.accessor_mapping.some(p=>p.source_index!==p.output_index));
 assert.equal(result.proof.data.accessors.length,16);assert.equal(result.proof.source.triangles,48);
 assert.equal(new Set(result.proof.data.accessors.filter(a=>a.slot==='POSITION').map(a=>a.array.sha256)).size,4);
 assert.deepEqual(result.proof.source.bounds,f.row.expected_bounds);
 assert.deepEqual(result.dropped_texture_names,[]);
 for(const key of ['min','max'])for(let p=0;p<4;p++)assert.deepEqual(before.accessors[before.meshes[0].primitives[p].attributes.POSITION][key],after.accessors[after.meshes[0].primitives[p].attributes.POSITION][key]);
});
test('A04 R4 reference-paired range/type/count/component mutations still fail',async()=>{
 const f=await blenderLikeFixture();
 for(const key of ['min','max'])await assert.rejects(normalize(corruptWritten(j=>{j.accessors[j.meshes[0].primitives[2].attributes.POSITION][key][0]+=.25;}),f.bytes,f.row),/RAW_ACCESSOR_RANGE_MISMATCH/);
 await assert.rejects(normalize(corruptWritten(j=>{
  const p=j.meshes[0].primitives[1],a=j.accessors[p.attributes.POSITION],b=j.accessors[p.indices];
  [a.count,b.count]=[b.count,a.count];[a.componentType,b.componentType]=[b.componentType,a.componentType];
 }),f.bytes,f.row),/RAW_ACCESSOR_METADATA_MISMATCH/);
 for(const mutate of [a=>a.count++,a=>a.componentType=5122,a=>a.type='VEC4',a=>a.normalized=true]){
  await assert.rejects(normalize(corruptWritten(j=>mutate(j.accessors[j.meshes[0].primitives[2].attributes.POSITION])),f.bytes,f.row),/RAW_ACCESSOR_METADATA_MISMATCH/);
 }
});
test('A04 R4 shared accessor references remain legal, but split/merged aliases fail',async()=>{
 const shared=await blenderLikeFixture(true),result=await normalize(worker,shared.bytes,shared.row);
 assert.equal(result.status,'staged');assert.equal(result.proof.accessor_mapping.length,4);assert.equal(result.proof.data.accessors.length,16);
 await assert.rejects(normalize(corruptWritten(j=>{const p=j.meshes[0].primitives[1];j.accessors.push(structuredClone(j.accessors[p.indices]));p.indices=j.accessors.length-1;}),shared.bytes,shared.row),/RAW_ACCESSOR_REFERENCE_MISMATCH/);
 const distinct=await blenderLikeFixture();
 await assert.rejects(normalize(corruptWritten(j=>{
  const a=j.meshes[0].primitives[0].indices,b=j.meshes[0].primitives[1].indices;
  j.meshes[0].primitives[1].indices=a;
  // Keep every output accessor referenced while merging one alias relation.
  j.meshes[0].primitives[2].indices=b;
  j.meshes[0].primitives[3].attributes.NORMAL=j.meshes[0].primitives[2].attributes.NORMAL;
 }),distinct.bytes,distinct.row),/UNREFERENCED_RAW_ACCESSOR|RAW_ACCESSOR_REFERENCE_MISMATCH/);
});
test('A04 R4 unused accessors and unsupported range sites reject before decoding on both paths',async()=>{
 for(const position of [[0,0,0],[2,-3,4]]){
  const f=await fixture('FLOOR',position);
  for(const [mutate,error] of [
   [j=>j.accessors.push(structuredClone(j.accessors[0])),/UNREFERENCED_RAW_ACCESSOR/],
   [j=>delete j.accessors[j.meshes[0].primitives[0].attributes.POSITION].min,/RAW_ACCESSOR_RANGE_MISMATCH/],
   [j=>{j.accessors[j.meshes[0].primitives[0].attributes.NORMAL].min=[-1,-1,-1];},/RAW_ACCESSOR_RANGE_MISMATCH/],
  ]){
   const raw=parseGlb(f.bytes);mutate(raw.json);const bytes=repack(raw);let reads=0;
   await assert.rejects(normalize({readGlb:()=>{reads++;assert.fail('invalid reference/range reached decoder');}},bytes,rehash(f.row,bytes)),error);assert.equal(reads,0);
  }
 }
});
test('A04 R4 texture reorder/dedup and extension slots retain source binding and record all names',async()=>{
 const f=await namedTextureFixture(),result=await normalize(worker,f.bytes,f.row),out=parseGlb(result.output).json;
 assert.equal(out.textures.length,1);assert.equal(Object.hasOwn(out.textures[0],'name'),false);
 const expected=[
  {source_index:0,slot_refs:['/materials/0/extensions/KHR_materials_clearcoat/clearcoatTexture'],name:'MI2 texture 0'},
  {source_index:1,slot_refs:['/materials/0/pbrMetallicRoughness/baseColorTexture'],name:'MI2 texture 1'},
  {source_index:2,slot_refs:['/materials/0/pbrMetallicRoughness/metallicRoughnessTexture'],name:'MI2 texture 2'},
 ];
 assert.deepEqual(result.dropped_texture_names,expected);assert.deepEqual(result.proof.dropped_texture_names,expected);
 assert.deepEqual(out.samplers,[{wrapS:10497,wrapT:10497}]); // Legitimate SDK defaults, not a raw-field equality.
});
test('A04 R4 named preserve_bytes stays exact and records no name loss',async()=>{
 const f=await namedTextureFixture([0,0,0]),r=await normalize(worker,f.bytes,f.row);
 assert.equal(r.action,'preserve_bytes');assert.deepEqual(r.output,f.bytes);assert.deepEqual(r.dropped_texture_names,[]);assert.deepEqual(r.proof.dropped_texture_names,[]);
 assert.equal(parseGlb(r.output).json.textures[0].name,'MI2 texture 0');
});
test('A04 R4 unnamed/named unused textures, invalid names and extra texture keys reject before decoder',async()=>{
 const f=await namedTextureFixture();
 const mutations=[
  [j=>j.textures.push({...j.textures[0]}),/UNREFERENCED_RAW_TEXTURE/],
  [j=>{const t={...j.textures[0]};delete t.name;j.textures.push(t);},/UNREFERENCED_RAW_TEXTURE/],
  ...['',0,false,null,{},[]].map(name=>[j=>j.textures[0].name=name,/UNSUPPORTED_RAW_PROPERTY/]),
  [j=>j.textures[0].extras={ownerless:1},/UNSUPPORTED_RAW_PROPERTY/],
  [j=>j.textures[0].unknown=1,/UNSUPPORTED_RAW_PROPERTY/],
 ];
 for(const [mutate,error] of mutations){const raw=parseGlb(f.bytes);mutate(raw.json);const bytes=repack(raw);let reads=0;
  await assert.rejects(normalize({readGlb:()=>{reads++;assert.fail('invalid texture reached decoder');}},bytes,rehash(f.row,bytes)),error);assert.equal(reads,0);}
});
test('A04 R4 writer cannot keep/change any texture name or swap bound sources',async()=>{
 const f=await namedTextureFixture();
 for(const name of ['MI2 texture 0','changed name'])await assert.rejects(normalize(corruptWritten(j=>j.textures[0].name=name),f.bytes,f.row),/RAW_TEXTURE_NAME_MISMATCH/);
 const doc=await worker.readGlb((await fixture('FLOOR',[2,-3,4],{texture:true})).bytes);
 const png=await sharp({create:{width:8,height:8,channels:3,background:'#aa2233'}}).png().toBuffer();
 const second=doc.createTexture('second image').setImage(new Uint8Array(png)).setMimeType('image/png');doc.getRoot().listMaterials()[0].setNormalTexture(second);
 const bytes=Buffer.from(await worker.writeGlb(doc)),base=await fixture(),row=rehash(base.row,bytes);
 await assert.rejects(normalize(corruptWritten(j=>{const i=j.materials[0].pbrMetallicRoughness.baseColorTexture.index;j.textures[i].source=1-j.textures[i].source;}),bytes,row),/RAW_TEXTURE_SOURCE_MISMATCH/);
});
test('A04 R4 extension TextureInfo transform stays exact across texture dedup; common-mode field loss fails',async()=>{
 const f=await namedTextureFixture(),raw=parseGlb(f.bytes);raw.json.extensionsUsed.push('KHR_texture_transform');
 raw.json.materials[0].extensions.KHR_materials_clearcoat.clearcoatTexture.extensions={KHR_texture_transform:{offset:[.2,.3],rotation:.1,scale:[.8,.9]}};
 const bytes=repack(raw),row=rehash(f.row,bytes),r=await normalize(worker,bytes,row);
 assert.equal(r.status,'staged');assert.deepEqual(parseGlb(r.output).json.materials[0].extensions.KHR_materials_clearcoat.clearcoatTexture.extensions,raw.json.materials[0].extensions.KHR_materials_clearcoat.clearcoatTexture.extensions);
 const unknown=parseGlb(bytes);unknown.json.materials[0].extensions.KHR_materials_clearcoat.clearcoatTexture.extensions.KHR_texture_transform.unknownField='must survive or reject';
 const bad=repack(unknown);await assert.rejects(normalize(worker,bad,rehash(f.row,bad)),/RAW_RETAINED_EXTENSION_MISMATCH/);
});
test('A04 R4 dropped-name receipts require v3, valid pointers/indices/names and correct action',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-r4-receipt-'));
 try{
  const f=await namedTextureFixture(),r=await normalize(worker,f.bytes,f.row),{output,...evidence}=r;
  await publishResult(dir+'/translated',{source:await sourceRef(dir,f.bytes),metadata:{input_sha256:hash(f.bytes)},schema_version:1,recipe_version:VERSION,...evidence,import_ready:false,visual_pass:false,provenance_pass:false},output);
  const good=await verifyStage(dir+'/translated'),file=dir+'/translated/receipt.json';assert.deepEqual(good.dropped_texture_names,r.dropped_texture_names);
  for(const mutate of [r=>delete r.proof.dropped_texture_names,r=>r.proof.dropped_texture_names=[],r=>r.proof.dropped_texture_names[0].name='different proof name',r=>r.dropped_texture_names=[],r=>r.dropped_texture_names[0].name='different receipt name',r=>delete r.dropped_texture_names,r=>r.dropped_texture_names=null,r=>r.dropped_texture_names=[{}],r=>r.dropped_texture_names[0].source_index=-1,r=>r.dropped_texture_names[0].source_index=.5,r=>r.dropped_texture_names[0].slot_refs=[],r=>r.dropped_texture_names[0].slot_refs=['not/a/pointer'],r=>r.dropped_texture_names[0].slot_refs=['/materials/0/bad~2Texture'],r=>r.dropped_texture_names[0].name='',r=>r.dropped_texture_names[0].name=7,r=>r.recipe_version='a04-editor-origin-v2']){
   const bad=structuredClone(good);mutate(bad);await fs.writeFile(file,JSON.stringify(bad));await assert.rejects(verifyStage(dir+'/translated'),/INCOMPLETE_RECEIPT/);
  }
  const preserved=await namedTextureFixture([0,0,0]),pr=await normalize(worker,preserved.bytes,preserved.row),{output:pb,...pe}=pr;
  await publishResult(dir+'/preserved',{source:await sourceRef(dir,preserved.bytes),metadata:{input_sha256:hash(preserved.bytes)},schema_version:1,recipe_version:VERSION,...pe,import_ready:false,visual_pass:false,provenance_pass:false},pb);
  const pgood=await verifyStage(dir+'/preserved');pgood.dropped_texture_names=good.dropped_texture_names;await fs.writeFile(dir+'/preserved/receipt.json',JSON.stringify(pgood));await assert.rejects(verifyStage(dir+'/preserved'),/INCOMPLETE_RECEIPT/);
 }finally{await fs.rm(dir,{recursive:true});}
});

test('A04 R4 WebP extension sources survive named texture dedup; absent source/unknown payload loss fails',async()=>{
 const f=await namedTextureFixture([2,-3,4],true),raw=parseGlb(f.bytes);
 assert.equal(raw.json.textures[0].source,undefined);assert.equal(raw.json.textures[0].extensions.EXT_texture_webp.source,0);
 const r=await normalize(worker,f.bytes,f.row),out=parseGlb(r.output).json;
 assert.equal(r.status,'staged');assert.equal(out.textures.length,1);assert.equal(out.textures[0].extensions.EXT_texture_webp.source,0);assert.equal(r.dropped_texture_names.length,3);
 await assert.rejects(normalize(corruptWritten(j=>delete j.textures[0].extensions.EXT_texture_webp.source),f.bytes,f.row),/RAW_TEXTURE_SOURCE_MISMATCH/);
 raw.json.textures[0].extensions.EXT_texture_webp.unknownField='must not silently disappear';
 const bad=repack(raw);await assert.rejects(normalize(worker,bad,rehash(f.row,bad)),/RAW_RETAINED_EXTENSION_MISMATCH/);
});

test('A04 R4 review extras cannot supply texture references at any nesting depth',async()=>{
 const f=await namedTextureFixture();
 for(const setExtras of [
  (m,index)=>m.extras={hiddenTexture:{index}},
  (m,index)=>m.extras={nested:[{deeper:{hiddenTexture:{index}}}]},
  (m,index)=>m.extensions.KHR_materials_clearcoat.extras={hiddenTexture:{index}},
 ]){
  const raw=parseGlb(f.bytes);raw.json.textures.push({...raw.json.textures[0],name:'orphan'});setExtras(raw.json.materials[0],3);
  const bytes=repack(raw);let reads=0;
  await assert.rejects(normalize({readGlb:()=>{reads++;assert.fail('orphan hidden in extras reached decoder');}},bytes,rehash(f.row,bytes)),/UNREFERENCED_RAW_TEXTURE/);assert.equal(reads,0);
 }
 // Valid material extras remain exact metadata and are not rejected or rewritten.
 const raw=parseGlb(f.bytes);raw.json.materials[0].extras={hiddenTexture:{index:99}};
 const bytes=repack(raw),r=await normalize(worker,bytes,rehash(f.row,bytes));
 assert.deepEqual(parseGlb(r.output).json.materials[0].extras,raw.json.materials[0].extras);
});
test('A04 R4 review distinct primitive POSITION-reference swap is rejected with unchanged bounds',async()=>{
 const f=await blenderLikeFixture();
 await assert.rejects(normalize(corruptWritten(j=>{
  const [a,b]=j.meshes[0].primitives.slice(1,3);
  [a.attributes.POSITION,b.attributes.POSITION]=[b.attributes.POSITION,a.attributes.POSITION];
 }),f.bytes,f.row),/RAW_ACCESSOR_RANGE_MISMATCH/);
});
test('A04 R4 review texture order changes with two distinct images and preserves each slot source',async()=>{
 const f=await fixture('FLOOR',[2,-3,4],{texture:true}),doc=await worker.readGlb(f.bytes);
 const png=await sharp({create:{width:8,height:8,channels:3,background:'#2244bb'}}).png().toBuffer();
 doc.getRoot().listMaterials()[0].setNormalTexture(doc.createTexture('distinct normal image').setImage(new Uint8Array(png)).setMimeType('image/png'));
 const raw=parseGlb(Buffer.from(await worker.writeGlb(doc)));assert.equal(raw.json.textures.length,2);
 raw.json.textures.reverse();raw.json.textures.forEach((t,i)=>t.name=`named distinct ${i}`);
 const material=raw.json.materials[0];material.pbrMetallicRoughness.baseColorTexture.index=1;material.normalTexture.index=0;
 const bytes=repack(raw),r=await normalize(worker,bytes,rehash(f.row,bytes)),out=parseGlb(r.output).json;
 assert.equal(r.status,'staged');assert.equal(new Set(r.proof.data.images.map(i=>i.image.sha256)).size,2);
 assert.equal(material.pbrMetallicRoughness.baseColorTexture.index,1);assert.equal(out.materials[0].pbrMetallicRoughness.baseColorTexture.index,0);
 for(const [sourceInfo,outputInfo] of [[material.pbrMetallicRoughness.baseColorTexture,out.materials[0].pbrMetallicRoughness.baseColorTexture],[material.normalTexture,out.materials[0].normalTexture]])assert.equal(raw.json.textures[sourceInfo.index].source,out.textures[outputInfo.index].source);
 assert.deepEqual(r.dropped_texture_names,[{source_index:0,slot_refs:['/materials/0/normalTexture'],name:'named distinct 0'},{source_index:1,slot_refs:['/materials/0/pbrMetallicRoughness/baseColorTexture'],name:'named distinct 1'}]);
});

test('A04 R5 translation float32 ranges count accessors; stale finite ranges fail',async()=>{
 const f=await fixture(),doc=await worker.readGlb(f.bytes),position=doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION');
 position.setArray(position.getArray().map(v=>v*.8123248815536499));
 const raw=parseGlb(Buffer.from(await worker.writeGlb(doc))),p=raw.json.accessors[raw.json.meshes[0].primitives[0].attributes.POSITION];
 for(const key of ['min','max'])p[key]=p[key].map(v=>Number(v.toPrecision(15)));
 const bytes=repack(raw),bounds=worker.computeBounds(await worker.readGlb(bytes)),row={...rehash(f.row,bytes),expected_bounds:bounds,expected_dimensions:size(bounds)};
 const result=await normalize(worker,bytes,row);assert.equal(result.position_range_float32_normalized,1);assert.equal(result.proof.position_range_float32_normalized,1);
 p.min[0]+=.001;const stale=repack(raw);await assert.rejects(normalize(worker,stale,rehash(row,stale)),/RAW_ACCESSOR_RANGE_MISMATCH/);
});
test('A04 R5 only missing top-level clearcoat spec defaults are allowed and recorded',async()=>{
 const f=await fixture('FLOOR',[2,-3,4],{texture:true}),raw=parseGlb(f.bytes),ext=raw.json.materials[0].extensions.KHR_materials_clearcoat;
 delete ext.clearcoatFactor;delete ext.clearcoatRoughnessFactor;
 const bytes=repack(raw),row=rehash(f.row,bytes),result=await normalize(worker,bytes,row);
 assert.deepEqual(result.spec_default_fields_added.map(x=>x.key).sort(),['clearcoatFactor','clearcoatRoughnessFactor']);assert(result.spec_default_fields_added.every(x=>x.location==='/materials/0'&&x.extension==='KHR_materials_clearcoat'));
 for(const mutate of [j=>j.materials[0].extensions.KHR_materials_clearcoat.clearcoatFactor=.3,j=>j.materials[0].extensions.KHR_materials_clearcoat.unknown=0,j=>delete j.materials[0].extensions.KHR_materials_clearcoat])await assert.rejects(normalize(corruptWritten(mutate),bytes,row),/RETAINED_EXTENSION_MISMATCH/);
 const original=await fixture('FLOOR',[2,-3,4],{texture:true});await assert.rejects(normalize(corruptWritten(j=>j.materials[0].extensions.KHR_materials_clearcoat.clearcoatFactor=.5),original.bytes,original.row),/RAW_RETAINED_EXTENSION_MISMATCH/);
 ext.clearcoatNormalTexture={index:0};const nested=repack(raw);await assert.rejects(normalize(corruptWritten(j=>j.materials[0].extensions.KHR_materials_clearcoat.clearcoatNormalTexture.scale=1),nested,rehash(f.row,nested)),/RAW_RETAINED_EXTENSION_MISMATCH/); // Writer adds nested scale:1, intentionally still refused.
});
test('A04 R5 buffer zero names retained raw; fallback/other/invalid names fail before decode',async()=>{
 for(const compressed of [false,true]){
  const f=await fixture('FLOOR',[2,-3,4],{compressed}),raw=parseGlb(f.bytes);raw.json.buffers[0].name='buffer';const bytes=repack(raw),row=rehash(f.row,bytes),result=await normalize(worker,bytes,row);
  assert.equal(parseGlb(result.output).json.buffers.length,1);assert.equal(parseGlb(result.output).json.buffers[0].name,'buffer');assert.equal(Object.hasOwn(result,'dropped_buffer_names'),false);
  for(const mutate of [j=>delete j.buffers[0].name,j=>j.buffers[0].name='wrong'])await assert.rejects(normalize(corruptWritten(mutate),bytes,row),/RAW_BUFFER_NAME_MISMATCH/);
  for(const name of ['',null,false,1,[]]){raw.json.buffers[0].name=name;const bad=repack(raw);await assert.rejects(normalize({readGlb:()=>assert.fail('invalid name decoded')},bad,rehash(f.row,bad)),/UNSUPPORTED_RAW_PROPERTY/);}
  if(compressed){delete raw.json.buffers[0].name;raw.json.buffers[1].name='fallback';const bad=repack(raw);await assert.rejects(normalize({readGlb:()=>assert.fail('fallback name decoded')},bad,rehash(f.row,bad)),/UNSUPPORTED_RAW_PROPERTY/);}
 }
});
test('A04 R5 action-specific tolerance preserves 5um and translates 0.2mm',async()=>{
 assert.equal(PRESERVE_TOLERANCE,1e-4);
 for(const [y,action] of [[5e-6,'preserve_bytes'],[1e-4,'preserve_bytes'],[2e-4,'translate_parent']]){
  const f=await fixture('FLOOR',[0,y,0]),r=await normalize(worker,f.bytes,f.row);assert.equal(r.action,action);
  if(action==='preserve_bytes'){assert.deepEqual(r.output,f.bytes);assert.deepEqual(r.preserved_residual,r.proof.original_residual);assert.deepEqual(r.spec_default_fields_added,[]);assert.equal(r.position_range_float32_normalized,0);}
  else{assert.equal(r.preserved_residual,null);assert(r.proof.final_residual.every(v=>Math.abs(v)<=1e-6));}
 }
});
test('A04 R5 v4 receipt fields must match proof and action',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-r5-'));
 try{for(const [i,y] of [5e-6,2e-4].entries()){
  const f=await fixture('FLOOR',[0,y,0]),r=await normalize(worker,f.bytes,f.row),{output,...evidence}=r,dest=dir+'/'+i;
  await publishResult(dest,{source:await sourceRef(dir,f.bytes),metadata:{input_sha256:hash(f.bytes)},schema_version:1,recipe_version:VERSION,...evidence,import_ready:false,visual_pass:false,provenance_pass:false},output);const good=await verifyStage(dest);
  for(const mutate of [r=>r.recipe_version='a04-editor-origin-v3',r=>delete r.position_range_float32_normalized,r=>r.position_range_float32_normalized=true,r=>r.proof.position_range_float32_normalized=2,r=>r.spec_default_fields_added=[{location:'/materials/0',extension:'unknown',key:'x'}],r=>{r.spec_default_fields_added=[{location:'/materials/0',extension:['KHR_materials_clearcoat'],key:'clearcoatFactor'}];r.proof.spec_default_fields_added=structuredClone(r.spec_default_fields_added);},r=>{r.spec_default_fields_added=[{location:'/materials/0',extension:'KHR_materials_clearcoat',key:['clearcoatFactor']}];r.proof.spec_default_fields_added=structuredClone(r.spec_default_fields_added);},r=>delete r.preserved_residual,r=>r.proof.original_residual=[0,r.action==='translate_parent'?0:.001,0],r=>r.preserved_residual=[0,.001,0]]){
   const bad=structuredClone(good);mutate(bad);await fs.writeFile(dest+'/receipt.json',JSON.stringify(bad));await assert.rejects(verifyStage(dest),/INCOMPLETE_RECEIPT/);
  }
 }}finally{await fs.rm(dir,{recursive:true});}
});

async function rawNodeFixture(node,extra=false){
 const f=await fixture(),raw=parseGlb(f.bytes);
 if(extra){raw.json.nodes.push({name:'audit empty node',...node});raw.json.scenes[0].nodes.push(raw.json.nodes.length-1);}
 else Object.assign(raw.json.nodes[0],node);
 const bytes=repack(raw),bounds=worker.computeBounds(await worker.readGlb(bytes));
 return {...f,bytes,row:{...rehash(f.row,bytes),expected_bounds:bounds,expected_dimensions:size(bounds)}};
}
test('A04 R6 SDK epsilon is prediction-only; signed-zero identities count by numeric equality',async()=>{
 const core=await import(pathToFileURL(require.resolve('@gltf-transform/core').replace(/\.cjs$/,'.js')));
 assert.equal(SDK_IDENTITY_TOLERANCE,1e-5);assert.match(core.MathUtils.eq.toString(),/tolerance\s*=\s*1e-5/);assert(core.MathUtils.eq([1+1e-6],[1]));
 assert.deepEqual(FLOAT32_IDENTITY_SCALES,[1-2**-24,1,1+2**-23]);
 assert.deepEqual(compareRawNodes([{translation:[0,-0,0],rotation:[-0,0,0,1],scale:[1,1,1]}],[{}],true),{dropped_identity_trs:3,dropped_near_identity_trs:[]});
 for(const [key,value] of Object.entries({translation:[0,0,0],rotation:[0,0,0,1],scale:[1,1,1]})){
  const f=await rawNodeFixture({[key]:value},true),result=await normalize(worker,f.bytes,f.row);assert.equal(result.dropped_identity_trs,1);assert.deepEqual(result.dropped_near_identity_trs,[]);
 }
});
test('A04 R6 only one-float32-step scale drops pass and are recorded',async()=>{
 const value=[1,1,1+2**-23],f=await rawNodeFixture({scale:value}),result=await normalize(worker,f.bytes,f.row);
 assert.deepEqual(result.dropped_near_identity_trs,[{node:0,key:'scale',value}]);assert.equal(result.dropped_identity_trs,0);
 for(const node of [{scale:[Math.fround(1+2*2**-23),1,1]},{scale:[Math.fround(1-2*2**-24),1,1]},{scale:[1,1,1+1e-6]},{scale:[1,1,1+2e-5]},{translation:[0,1e-6,0]},{rotation:[1e-6,0,0,1]}])assert.throws(()=>compareRawNodes([node],[{}],true),/RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH/);
 const near=await rawNodeFixture({scale:[1,1,1+1e-6]},true);await assert.rejects(normalize(worker,near.bytes,near.row),/RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH/);
 const base=await fixture();await assert.rejects(normalize(corruptWritten(j=>j.nodes[0].rotation=[0,0,0,1]),base.bytes,base.row),/RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH/);
});
test('A04 R6 identity matrix rewrites reject; bounds still reject accepted near-scale drift',async()=>{
 const matrix=await rawNodeFixture({matrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]},true);
 await assert.rejects(normalize(worker,matrix.bytes,matrix.row),/RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH/);
 const f=await fixture(),doc=await worker.readGlb(f.bytes),positions=doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION');
 const values=positions.getArray().slice();for(let i=0;i<values.length;i+=3)values[i]+=100;positions.setArray(values);
 const raw=parseGlb(Buffer.from(await worker.writeGlb(doc)));raw.json.nodes[0].scale=[1+2**-23,1,1];
 const bytes=repack(raw),bounds=worker.computeBounds(await worker.readGlb(bytes)),row={...rehash(f.row,bytes),expected_bounds:bounds,expected_dimensions:size(bounds)};
 await assert.rejects(normalize(worker,bytes,row),/TRANSLATED_BOUNDS_MISMATCH/);
});
test('A04 R6 unrecorded near-scale document drift still fails exact Root.equals',async()=>{
 const f=await rawNodeFixture({},true);let reads=0;
 const changed={...worker,readGlb:async bytes=>{const doc=await worker.readGlb(bytes);if(++reads===2)doc.getRoot().listNodes().at(-1).setScale([1,1,1+2**-23]);return doc;}};
 await assert.rejects(normalize(changed,f.bytes,f.row),/FULL_DOCUMENT_MISMATCH/);
});
test('A04 R6 verifiers recompute raw drops, rejecting proof-consistent forged counts/records',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-r6-'));
 try{
  const f=await rawNodeFixture({scale:[1,1,1+2**-23]}),r=await normalize(worker,f.bytes,f.row),{output,...evidence}=r;
  await publishResult(dir+'/run',{source:await sourceRef(dir,f.bytes),metadata:{input_sha256:hash(f.bytes)},schema_version:1,recipe_version:VERSION,...evidence,import_ready:false,visual_pass:false,provenance_pass:false},output);
  const good=await verifyStage(dir+'/run');
  for(const mutate of [r=>{r.dropped_identity_trs=1;r.proof.dropped_identity_trs=1;},r=>{r.dropped_near_identity_trs=[];r.proof.dropped_near_identity_trs=[];},r=>{r.dropped_near_identity_trs[0].value=[1,1,1-2**-23];r.proof.dropped_near_identity_trs=structuredClone(r.dropped_near_identity_trs);},r=>delete r.dropped_identity_trs,r=>r.recipe_version='a04-editor-origin-v4']){
   const bad=structuredClone(good);mutate(bad);await fs.writeFile(dir+'/run/receipt.json',JSON.stringify(bad));await assert.rejects(verifyStage(dir+'/run'),/INCOMPLETE_RECEIPT/);
  }
 }finally{await fs.rm(dir,{recursive:true});}
});

test('A04 R6 root float32 decision accepts decimal neighbours and rejects two-step scales',async()=>{
 const value=[1.00000011920929,0.999999940395355,1];
 const f=await rawNodeFixture({scale:value}),r=await normalize(worker,f.bytes,f.row);
 assert.deepEqual(r.dropped_near_identity_trs,[{node:0,key:'scale',value}]);
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-r6-f32-'));
 try{const {output,...evidence}=r;
  await publishResult(dir+'/run',{source:await sourceRef(dir,f.bytes),metadata:{input_sha256:hash(f.bytes)},schema_version:1,recipe_version:VERSION,...evidence,import_ready:false,visual_pass:false,provenance_pass:false},output);
  assert.deepEqual((await verifyStage(dir+'/run')).dropped_near_identity_trs,r.dropped_near_identity_trs);
 }finally{await fs.rm(dir,{recursive:true});}
 for(const v of [Math.fround(1+2*2**-23),Math.fround(1-2*2**-24)])assert.throws(()=>compareRawNodes([{scale:[1,v,1]}],[{}],true),/RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH/);
});

test('A04 R6 root re-sweep retained nonidentity TRS treats signed zero numerically, other data stays strict',async()=>{
 const source={translation:[-0,10.001,-0],rotation:[0,.7071,-0,.7071],scale:[1,2,-0]},output={translation:[0,10.001,0],rotation:[0,.7071,0,.7071],scale:[1,2,0]};
 assert.deepEqual(compareRawNodes([source],[output],true),{dropped_identity_trs:0,dropped_near_identity_trs:[]});
 for(const key of ['translation','rotation','scale']){const bad=structuredClone(output);bad[key][1]+=1e-9;assert.throws(()=>compareRawNodes([source],[bad],true),/RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH/);}
 assert.throws(()=>compareRawNodes([{extras:{value:-0}}],[{extras:{value:0}}],true),/RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH/);
 const f=await fixture(),raw=parseGlb(f.bytes);raw.json.nodes[0].translation=[0,10.001,0];raw.json.nodes[0].rotation=[0,.7071,0,.7071];
 const text=JSON.stringify(raw.json).replace('"translation":[0,10.001,0]','"translation":[-0,10.001,-0]').replace('"rotation":[0,0.7071,0,0.7071]','"rotation":[0,0.7071,-0,0.7071]');
 const bytes=repack(raw,text);assert(Object.is(parseGlb(bytes).json.nodes[0].translation[0],-0));assert(Object.is(parseGlb(bytes).json.nodes[0].rotation[2],-0));
 const bounds=worker.computeBounds(await worker.readGlb(bytes)),row={...rehash(f.row,bytes),expected_bounds:bounds,expected_dimensions:size(bounds)},result=await normalize(worker,bytes,row);
 assert.equal(result.status,'staged');assert.deepEqual(parseGlb(result.output).json.nodes[0].translation,[0,10.001,0]);assert.equal(result.dropped_identity_trs,0);
 await assert.rejects(normalize(corruptWritten(j=>j.nodes[0].translation[1]+=1e-9),bytes,row),/RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH/);
});

test('A04 R7 zero buffers fail explicitly before schema/decoder access',async()=>{
 const f=await fixture(),raw=parseGlb(f.bytes);raw.json.buffers=[];
 const bytes=repack(raw);let reads=0;
 await assert.rejects(normalize({readGlb:()=>{reads++;assert.fail('zero buffers reached decoder');}},bytes,rehash(f.row,bytes)),/^Error: MISSING_GLB_BUFFER$/);
 assert.equal(reads,0);
});
test('A04 R7 stage verification recomputes R5 fields even when both copies are forged',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a04-r7-'));
 try{
  const f=await fixture('FLOOR',[2,-3,4],{texture:true}),doc=await worker.readGlb(f.bytes),position=doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION');
  position.setArray(position.getArray().map(v=>v*.8123248815536499));
  const raw=parseGlb(Buffer.from(await worker.writeGlb(doc))),p=raw.json.accessors[raw.json.meshes[0].primitives[0].attributes.POSITION];
  for(const key of ['min','max'])p[key]=p[key].map(v=>Number(v.toPrecision(15)));
  const ext=raw.json.materials[0].extensions.KHR_materials_clearcoat;delete ext.clearcoatFactor;delete ext.clearcoatRoughnessFactor;
  const bytes=repack(raw),bounds=worker.computeBounds(await worker.readGlb(bytes)),row={...rehash(f.row,bytes),expected_bounds:bounds,expected_dimensions:size(bounds)};
  const {output,...evidence}=await normalize(worker,bytes,row);
  assert.equal(evidence.position_range_float32_normalized,1);assert.equal(evidence.spec_default_fields_added.length,2);
  const dest=dir+'/run';await publishResult(dest,{source:await sourceRef(dir,bytes),metadata:row,schema_version:1,recipe_version:VERSION,...evidence,import_ready:false,visual_pass:false,provenance_pass:false},output);
  const good=await verifyStage(dest),file=dest+'/receipt.json';
  for(const [key,value]of [['position_range_float32_normalized',0],['spec_default_fields_added',[]]]){
   const bad=structuredClone(good);bad[key]=value;bad.proof[key]=structuredClone(value);await fs.writeFile(file,JSON.stringify(bad));
   await assert.rejects(verifyStage(dest),/R5_EVIDENCE_MISMATCH/);
  }
  for(const input of ['f'.repeat(64),undefined]){
   const bad=structuredClone(good);bad.metadata.input_sha256=input;bad.source.path=dir+'/does-not-exist.glb';await fs.writeFile(file,JSON.stringify(bad));
   await assert.rejects(verifyStage(dest),/SOURCE_CONTRACT_MISMATCH/);
  }
 }finally{await fs.rm(dir,{recursive:true});}
});
