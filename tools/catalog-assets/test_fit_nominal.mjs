import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as worker from '../../apps/worker/dist/glb.js';
import {fitScale,axisErrors,transform,parseGlb,supported,contentSnapshot,run,sha256,verifyReceipt} from './fit-nominal.mjs';
const target={width:1,depth:1,height:1};
const input={mount:'floor',target_dimensions:target};
const box=(size={width:1.3,depth:1.2,height:1.2})=>worker.buildParametricBox(size);
function repack(raw){
 const text=Buffer.from(JSON.stringify(raw.json)),j=Buffer.alloc(Math.ceil(text.length/4)*4,32);text.copy(j);
 const b=raw.bin,bytes=Buffer.alloc(12+8+j.length+8+b.length);
 bytes.writeUInt32LE(0x46546c67,0);bytes.writeUInt32LE(2,4);bytes.writeUInt32LE(bytes.length,8);
 bytes.writeUInt32LE(j.length,12);bytes.writeUInt32LE(0x4e4f534a,16);j.copy(bytes,20);
 bytes.writeUInt32LE(b.length,20+j.length);bytes.writeUInt32LE(0x004e4942,24+j.length);b.copy(bytes,28+j.length);return bytes;
}
test('A02 minimax uses all axes, preserves valid, and quarantines infeasible',()=>{
 assert.equal(fitScale(target,target).action,'preserve');
 const fit=fitScale({width:1.3,depth:1.2,height:1.2},target);
 assert.equal(fit.action,'uniform_fit');assert.equal(fit.scale,.8);
 assert(Math.abs(Math.max(...Object.values(fit.errors))-.04)<1e-14);
 assert.equal(fitScale({width:2,depth:1,height:1},target).action,'quarantine');
 assert.equal(fitScale({width:1,depth:1,height:2},target).action,'quarantine');
 assert.equal(fitScale({width:1.099999999,depth:1,height:1},target).action,'preserve');
 assert.equal(fitScale({width:1.100000001,depth:1,height:1},target).action,'uniform_fit');
 assert.equal(fitScale({width:1.22222222,depth:1,height:1},target).action,'uniform_fit');
 assert.equal(fitScale({width:1.22222223,depth:1,height:1},target).action,'quarantine');
 for(const bad of [0,-1,NaN,Infinity,'1',null])for(const axis of ['width','depth','height']){
  assert.throws(()=>fitScale({...target,[axis]:bad},target),/INVALID_DIMENSIONS/);
  assert.throws(()=>fitScale(target,{...target,[axis]:bad}),/INVALID_DIMENSIONS/);
 }
});
test('A02 synthetic GLB named axes, immutable bytes for already-valid input',async()=>{
 const bytes=await box({width:1,depth:2,height:3});
 const result=await transform(bytes,{mount:'floor',target_dimensions:{width:1,depth:2,height:3}},worker);
 assert.equal(result.status,'staged');assert.equal(result.action,'preserve');assert.deepEqual(result.output,bytes);
 assert.deepEqual(result.source.dimensions,{width:1,depth:2,height:3});
});
test('A02 real serialized uniform parent preserves accessor, material and hierarchy',async()=>{
 const bytes=await box(),result=await transform(bytes,input,worker);
 assert.equal(result.status,'staged');assert.equal(result.fit.scale,.8);
 assert(result.preservation.accessors_mesh_materials_images);
 assert.equal(result.preservation.source_content_sha256,result.preservation.output_content_sha256);
 assert(Object.values(axisErrors(result.final.dimensions,target)).every(n=>n<=.1));
 assert.deepEqual(result.final.nodes.at(-1).scale,[.8,.8,.8]);
 assert.deepEqual(result.final.nodes.at(-1).translation,[0,0,0]);
 assert.equal(result.final.nodes[0].parent,result.source.nodes.length);
});
test('A02 non-centred wall anchor/front, multiple roots and texture bytes survive',async()=>{
 const doc=await worker.readGlb(await box()),root=doc.getRoot(),node=root.listNodes()[0];
 // Back plane Z=0; X is deliberately off-centre, Y also off origin.
 node.setTranslation([2,4,.6]);node.setName('wall offset');
 const texture=doc.createTexture('pixel').setImage(new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6foAAAAASUVORK5CYII=','base64'))).setMimeType('image/png');
 root.listMaterials()[0].setBaseColorTexture(texture).setBaseColorFactor([.1,.2,.3,1]).setMetallicFactor(.23).setRoughnessFactor(.67);
 root.getDefaultScene().addChild(doc.createNode('second root').setTranslation([7,8,9]));
 const bytes=await worker.writeGlb(doc),before=parseGlb(bytes),result=await transform(bytes,{...input,mount:'wall'},worker);
 assert.equal(result.status,'staged');assert.equal(result.anchor.axis,'Z');assert(Math.abs(result.final_anchor.coordinate)<1e-7);
 assert(result.final.bounds.min[0]>1);assert(result.final.bounds.min[1]>3);
 assert.deepEqual(result.final.nodes[0].translation,[2,4,.6]);
 assert.deepEqual(parseGlb(result.output).json.nodes.at(-1).children,before.json.scenes[0].nodes);
 assert.equal(contentSnapshot(before).images[0].image_sha256,contentSnapshot(parseGlb(result.output)).images[0].image_sha256);
 assert.deepEqual(contentSnapshot(before).materials,contentSnapshot(parseGlb(result.output)).materials);
});
test('A02 unsupported scenes, sharing, extensions, skin and animation reject before reader',async()=>{
 const bytes=await box();
 for(const [change,reason] of [
  [j=>{j.scenes.push(structuredClone(j.scenes[0]));},'AMBIGUOUS_SCENES'],
  [j=>{delete j.scene;},'AMBIGUOUS_SCENES'],
  [j=>{j.scenes[0].nodes.push(j.scenes[0].nodes[0]);},'AMBIGUOUS_NODE_PARENTS'],
  [j=>{j.nodes[0].children=[0];},'AMBIGUOUS_NODE_PARENTS'],
  [j=>{j.nodes.push({});},'UNREACHABLE_NODES'],
  [j=>{j.skins=[{}];},'SKIN_UNSUPPORTED'],
  [j=>{j.animations=[{}];},'ANIMATION_UNSUPPORTED'],
  [j=>{j.extensionsUsed=['EXT_unknown'];},'UNSUPPORTED_EXTENSION'],
  [j=>{j.materials[0].extensions={EXT_unknown:{}};},'UNSUPPORTED_EXTENSION'],
 ]){
  const raw=parseGlb(bytes);change(raw.json);
  await assert.rejects(transform(repack(raw),input,{readGlb:()=>assert.fail('must not decode unsupported input')}),new RegExp(reason));
 }
});
test('A02 finite positions, unresolved anchor and fresh readback gates remain enforced',async()=>{
 const raw=parseGlb(await box()),a=raw.json.accessors[raw.json.meshes[0].primitives[0].attributes.POSITION],view=raw.json.bufferViews[a.bufferView];
 raw.bin=Buffer.from(raw.bin);raw.bin.writeFloatLE(NaN,(view.byteOffset??0)+(a.byteOffset??0));
 await assert.rejects(transform(repack(raw),input,worker),/NONFINITE_POSITION/);
 const doc=await worker.readGlb(await box());doc.getRoot().listNodes()[0].setTranslation([0,1,0]);
 await assert.rejects(transform(await worker.writeGlb(doc),input,worker),/UNRESOLVED_ATTACHMENT_PLANE/);
 const bytes=await box();
 const corruptWriter={...worker,writeGlb:async d=>{
  d.getRoot().listMaterials()[0].setMetallicFactor(.9);return worker.writeGlb(d);
 }};
 await assert.rejects(transform(bytes,input,corruptWriter),/CONTENT_PRESERVATION_FAILURE/);
 const corruptAccessor={...worker,writeGlb:async d=>{
  d.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION').setScalar(0,99);return worker.writeGlb(d);
 }};
 await assert.rejects(transform(bytes,input,corruptAccessor),/CONTENT_PRESERVATION_FAILURE/);
});
async function context(){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a02-'));await fs.mkdir(dir+'/source');
 const bytes=await box();await fs.writeFile(dir+'/source/model.glb',bytes);
 const module=path.resolve('apps/worker/dist/glb.js');
 const pin={imageId:'sha256:'+'0'.repeat(64),workerSha256:sha256(await fs.readFile(module)),exports:Object.keys(worker)};
 await fs.writeFile(dir+'/pin.json',JSON.stringify(pin));
 const row={schema_version:1,source_id:'sam-test',source_path:dir+'/source/model.glb',input_sha256:sha256(bytes),target_dimensions:target,mount:'floor',prior_visual_hold:true};
 await fs.writeFile(dir+'/input.json',JSON.stringify(row));
 return {dir,module,row,bytes,execute:(out=dir+'/out')=>run(dir+'/input.json',out,module,dir+'/pin.json')};
}
test('A02 exclusive outputs, holds, hashes, receipt lineage and partial refusal',async()=>{
 const c=await context();try{
 const r=await c.execute();assert.equal(r.status,'staged');assert.equal(r.import_ready,false);assert.equal(r.prior_visual_hold,true);
 assert.equal(r.output.sha256,sha256(await fs.readFile(r.output.path)));assert.equal(r.input_sha256,sha256(await fs.readFile(c.dir+'/source/model.glb')));
 assert.equal(r.source_hash_unchanged,true);assert.deepEqual(r.target_dimensions,target);assert.equal(r.dimension_kind,'generated_nominal_not_manufacturer_measurement');
 assert.equal((await verifyReceipt(c.dir+'/out')).terminal,true);
 const published=await fs.readFile(r.output.path);await fs.writeFile(r.output.path,Buffer.concat([published,Buffer.from('tampered')]));
 await assert.rejects(verifyReceipt(c.dir+'/out'),/OUTPUT_HASH_MISMATCH/);await fs.writeFile(r.output.path,published);
 await assert.rejects(c.execute(),/EEXIST/);
 await fs.mkdir(c.dir+'/partial');await fs.writeFile(c.dir+'/partial/staged.glb',c.bytes);
 await assert.rejects(c.execute(c.dir+'/partial'),/EEXIST/);await assert.rejects(fs.stat(c.dir+'/partial/receipt.json'),/ENOENT/);await assert.rejects(verifyReceipt(c.dir+'/partial'),/ENOENT/);
 await assert.rejects(c.execute(c.dir+'/source/nested'),/INPUT_OUTPUT_OVERLAP/);
 c.row.input_sha256='f'.repeat(64);await fs.writeFile(c.dir+'/input.json',JSON.stringify(c.row));
 await assert.rejects(c.execute(c.dir+'/hash'),/INPUT_HASH_MISMATCH/);await assert.rejects(fs.stat(c.dir+'/hash'),/ENOENT/);
 }finally{await fs.rm(c.dir,{recursive:true});}
});
test('A02 infeasible input publishes quarantine without a GLB or acceptance',async()=>{
 const c=await context();try{
 c.row.target_dimensions={width:1,depth:10,height:1};await fs.writeFile(c.dir+'/input.json',JSON.stringify(c.row));
 const r=await c.execute();assert.equal(r.status,'quarantined');assert.equal(r.reason,'NOMINAL_UNIFORM_FIT_INFEASIBLE');assert.equal(r.output,null);assert.equal(r.terminal,true);
 await assert.rejects(fs.stat(c.dir+'/out/staged.glb'),/ENOENT/);
 }finally{await fs.rm(c.dir,{recursive:true});}
});
test('A02 serialized image loss and independent readback dimensional mismatch quarantine',async()=>{
 const doc=await worker.readGlb(await box());
 const texture=doc.createTexture('image').setImage(new Uint8Array([1,2,3])).setMimeType('image/png');
 doc.getRoot().listMaterials()[0].setBaseColorTexture(texture);
 const bytes=await worker.writeGlb(doc);
 const imageLoss={...worker,writeGlb:async d=>{
  d.getRoot().listTextures()[0].setImage(new Uint8Array([4,5,6]));return worker.writeGlb(d);
 }};
 await assert.rejects(transform(bytes,input,imageLoss),/CONTENT_PRESERVATION_FAILURE/);
 let calls=0;
 const wrongBounds={...worker,computeBounds:d=>{
  const b=worker.computeBounds(d);if(++calls===2)b.max[1]*=2;return b;
 }};
 await assert.rejects(transform(await box(),input,wrongBounds),/OUTPUT_NOMINAL_MISMATCH/);
});
test('A02 original nominal targets and actual source hash are mandatory; runtime mismatch refuses output',async()=>{
 const c=await context();try{
 const original=structuredClone(c.row);
 for(const mutation of [r=>delete r.prior_visual_hold,r=>{r.mount='unknown';},r=>delete r.target_dimensions.height]){
  const row=structuredClone(original);mutation(row);await fs.writeFile(c.dir+'/input.json',JSON.stringify(row));
  await assert.rejects(c.execute(),/UNRESOLVED_METADATA|INVALID_DIMENSIONS/);
 }
 await fs.writeFile(c.dir+'/input.json',JSON.stringify(original));
 const pin=JSON.parse(await fs.readFile(c.dir+'/pin.json','utf8'));pin.workerSha256='f'.repeat(64);await fs.writeFile(c.dir+'/pin.json',JSON.stringify(pin));
 await assert.rejects(c.execute(),/RUNTIME_PIN_MISMATCH/);await assert.rejects(fs.stat(c.dir+'/out'),/ENOENT/);
 }finally{await fs.rm(c.dir,{recursive:true});}
});
test('A02 canonical output overlap includes symlinks and existing output ancestors',async()=>{
 const c=await context();try{
 await fs.symlink(c.dir+'/source',c.dir+'/alias');
 await assert.rejects(c.execute(c.dir+'/alias/new'),/INPUT_OUTPUT_OVERLAP/);
 await assert.rejects(c.execute(c.dir),/INPUT_OUTPUT_OVERLAP/);
 }finally{await fs.rm(c.dir,{recursive:true});}
});
test('A02 nested rotated node transforms and parents remain byte/semantically unchanged',async()=>{
 const doc=await worker.readGlb(await box()),root=doc.getRoot(),scene=root.getDefaultScene(),node=root.listNodes()[0];
 scene.removeChild(node);
 const parent=doc.createNode('authored parent').setTranslation([2,0,3]);
 parent.setRotation([0,Math.SQRT1_2,0,Math.SQRT1_2]);parent.addChild(node);scene.addChild(parent);
 const result=await transform(await worker.writeGlb(doc),input,worker);
 assert.equal(result.status,'staged');
 assert.equal(result.final.nodes[0].parent,1);
 assert.deepEqual(result.final.nodes[1].rotation,result.source.nodes[1].rotation);
 assert.deepEqual(result.final.nodes[1].translation,[2,0,3]);
 assert.equal(result.final.nodes[1].parent,2);
});
test('A02 one-candidate CLI produces verifiable local-synthetic terminal output',async()=>{
 const {spawnSync}=await import('node:child_process');
 const c=await context();try{
 const result=spawnSync(process.execPath,['tools/catalog-assets/fit-nominal.mjs','--input',c.dir+'/input.json','--output',c.dir+'/out','--worker-module',c.module,'--runtime-receipt',c.dir+'/pin.json'],{encoding:'utf8',timeout:5000});
 assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).status,'staged');
 const receipt=await verifyReceipt(c.dir+'/out');assert.equal(receipt.fit.max_relative_error,Math.max(...Object.values(receipt.fit.errors)));
 assert.equal(receipt.prior_visual_hold,true);
 }finally{await fs.rm(c.dir,{recursive:true});}
});

async function blenderLikeSource(){
 const doc=await worker.readGlb(await box());
 const texture=doc.createTexture('Blender-like embedded PNG').setImage(new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6foAAAAASUVORK5CYII=','base64'))).setMimeType('image/png');
 doc.getRoot().listMaterials()[0].setBaseColorTexture(texture);
 const raw=parseGlb(await worker.writeGlb(doc));
 delete raw.json.meshes[0].primitives[0].mode;
 delete raw.json.samplers[0].wrapS;
 delete raw.json.samplers[0].wrapT;
 return repack(raw);
}

test('E1 Blender-like omitted mode and wrap defaults survive real worker uniform-fit roundtrip',async()=>{
 const bytes=await blenderLikeSource(),sourceHash=sha256(bytes),raw=parseGlb(bytes);
 assert.equal(Object.hasOwn(raw.json.meshes[0].primitives[0],'mode'),false);
 for(const key of ['wrapS','wrapT'])assert.equal(Object.hasOwn(raw.json.samplers[0],key),false);
 const result=await transform(bytes,input,worker);
 assert.equal(result.status,'staged');assert.equal(result.action,'uniform_fit');
 const final=parseGlb(result.output);
 assert.equal(final.json.meshes[0].primitives[0].mode,4);
 assert.equal(final.json.samplers[0].wrapS,10497);assert.equal(final.json.samplers[0].wrapT,10497);
 assert.equal(sha256(bytes),sourceHash);
 assert.equal(result.preservation.source_content_sha256,result.preservation.output_content_sha256);
 assert(Object.values(axisErrors(result.final.dimensions,target)).every(n=>n<=.1));
 // Snapshot normalization never mutates either actual raw input or output JSON.
 contentSnapshot(raw);assert.equal(Object.hasOwn(raw.json.meshes[0].primitives[0],'mode'),false);
 for(const key of ['wrapS','wrapT'])assert.equal(Object.hasOwn(raw.json.samplers[0],key),false);
 const valid=await transform(bytes,{...input,target_dimensions:result.source.dimensions},worker);
 assert.equal(valid.action,'preserve');assert.deepEqual(valid.output,bytes);
});

test('E1 explicit CLAMP/MIRROR sampler wrap changes still fail preservation',async()=>{
 const source=await blenderLikeSource();
 for(const key of ['wrapS','wrapT'])for(const [before,after] of [[33071,10497],[33648,10497],[33071,33648],[10497,33071],[undefined,33648]]){
  const raw=parseGlb(source);
  if(before!==undefined)raw.json.samplers[0][key]=before;
  const writer={...worker,writeGlb:async doc=>{
   const out=parseGlb(await worker.writeGlb(doc));out.json.samplers[0][key]=after;return repack(out);
  }};
  await assert.rejects(transform(repack(raw),input,writer),/CONTENT_PRESERVATION_FAILURE/,`${key}: ${before} -> ${after}`);
 }
 // An explicitly authored non-default is allowed only when preserved exactly.
 const raw=parseGlb(source);raw.json.samplers[0].wrapS=33071;raw.json.samplers[0].wrapT=33648;
 const preserved=await transform(repack(raw),input,worker);
 assert.equal(preserved.status,'staged');
 assert.equal(parseGlb(preserved.output).json.samplers[0].wrapS,33071);
 assert.equal(parseGlb(preserved.output).json.samplers[0].wrapT,33648);
});

test('E1 explicit primitive topology changes still fail preservation',async()=>{
 const source=await blenderLikeSource();
 for(const [before,after] of [[5,4],[6,4],[4,5],[undefined,6]]){
  const raw=parseGlb(source);
  if(before!==undefined)raw.json.meshes[0].primitives[0].mode=before;
  const writer={...worker,writeGlb:async doc=>{
   const out=parseGlb(await worker.writeGlb(doc));out.json.meshes[0].primitives[0].mode=after;return repack(out);
  }};
  await assert.rejects(transform(repack(raw),input,writer),/CONTENT_PRESERVATION_FAILURE/,`${before} -> ${after}`);
 }
});

test('E1 equivalence is symmetric and only omitted fields are defaulted',async()=>{
 const raw=parseGlb(await blenderLikeSource()),clone=()=>({json:structuredClone(raw.json),bin:raw.bin}),explicit=clone();
 explicit.json.meshes[0].primitives[0].mode=4;
 explicit.json.samplers[0].wrapS=10497;explicit.json.samplers[0].wrapT=10497;
 assert.deepEqual(contentSnapshot(raw),contentSnapshot(explicit));
 for(const value of [null,0,false,'10497',33071,33648])for(const key of ['wrapS','wrapT']){
  const changed=clone();changed.json.samplers[0][key]=value;
  assert.notDeepEqual(contentSnapshot(raw),contentSnapshot(changed));
 }
 for(const value of [null,0,false,'4',5,6]){
  const changed=clone();changed.json.meshes[0].primitives[0].mode=value;
  assert.notDeepEqual(contentSnapshot(raw),contentSnapshot(changed));
 }
 const unrelated=clone();delete unrelated.json.samplers[0].minFilter;
 const defaultAdded={json:structuredClone(unrelated.json),bin:unrelated.bin};defaultAdded.json.samplers[0].minFilter=9729;
 assert.notDeepEqual(contentSnapshot(unrelated),contentSnapshot(defaultAdded));
 const changedBounds=clone();changedBounds.json.accessors[0].min=[999,999,999];
 assert.notDeepEqual(contentSnapshot(raw),contentSnapshot(changedBounds));
});
