import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import * as worker from '../../apps/worker/dist/glb.js';
import {normalize,compareRestored,parseGlb,residual,hash,run,publishResult,verifyStage,VERSION,PIN,WRITER_GENERATOR,decoderReady} from './normalize-origin.mjs';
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
function repack(raw){
 const text=Buffer.from(JSON.stringify(raw.json)),j=Buffer.alloc(Math.ceil(text.length/4)*4,32);text.copy(j);
 const b=raw.bin,out=Buffer.alloc(28+j.length+b.length);
 out.writeUInt32LE(0x46546c67,0);out.writeUInt32LE(2,4);out.writeUInt32LE(out.length,8);
 out.writeUInt32LE(j.length,12);out.writeUInt32LE(0x4e4f534a,16);j.copy(out,20);
 out.writeUInt32LE(b.length,20+j.length);out.writeUInt32LE(0x004e4942,24+j.length);b.copy(out,28+j.length);return out;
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
  const final=await publishResult(dir+'/run',receipt,output);assert.equal((await verifyStage(dir+'/run')).terminal,true);
  assert.equal(final.metadata.support_parent_reference,'approved-support');assert.equal(final.metadata.prior_visual_hold,true);
  for(const item of Object.values(final.downstream)){assert.equal(item.source_sha256,hash(output));assert.equal(item.path,null);}
  assert.equal(final.downstream.mobile.reuse_pretranslation,false);assert.equal(final.downstream.height_map.reuse_pretranslation,false);
  await assert.rejects(publishResult(dir+'/run',receipt,output),/EEXIST/);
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
  await assert.rejects(publishResult(dir+'/run',receipt,output,async()=>{throw Error('SOURCE_RUNTIME_OR_TOOL_CHANGED');}),/SOURCE_RUNTIME_OR_TOOL_CHANGED/);
  assert.equal(hash(await fs.readFile(dir+'/run/staged.glb')),hash(output));
  await assert.rejects(fs.stat(dir+'/run/receipt.json'),/ENOENT/);
  await assert.rejects(verifyStage(dir+'/run'),/ENOENT/);
  await assert.rejects(publishResult(dir+'/run',receipt,output),/EEXIST/);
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
test('A04 R1 PBR extras and texture name/extras reject before decoding, even for empty authored values',async()=>{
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
   await publishResult(dir+'/'+i,receipt,staged);
   const verified=await verifyStage(dir+'/'+i);
   assert.equal(verified.recipe_version,'a04-editor-origin-v2');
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
   await publishResult(destination,{schema_version:1,recipe_version:VERSION,...evidence,import_ready:false,visual_pass:false,provenance_pass:false},output);
   const good=await verifyStage(destination),file=destination+'/receipt.json';
   for(const mutate of [r=>r.recipe_version='a04-editor-origin-v1',r=>delete r.source_asset_generator,
    r=>r.source_asset_generator='',r=>r.source_asset_generator=false,r=>delete r.output_asset_generator,
    r=>r.output_asset_generator='unapproved writer',r=>r.action='unknown']){
    const bad=structuredClone(good);mutate(bad);await fs.writeFile(file,JSON.stringify(bad));
    await assert.rejects(verifyStage(destination),/INCOMPLETE_RECEIPT/);
   }
   await fs.writeFile(file,JSON.stringify(good));assert.equal((await verifyStage(destination)).action,r.action);
  }
 }finally{await fs.rm(dir,{recursive:true});}
});
