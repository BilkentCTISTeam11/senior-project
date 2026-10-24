import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import * as worker from '../../apps/worker/dist/glb.js';
import {decode,compareFresh,decoderReady,parseGlb,sourceContract,run,hash,TRANSPORT} from './decode-evidence.mjs';
const moduleFile=path.resolve('apps/worker/dist/glb.js');
const require=createRequire(moduleFile);
const sharp=require('sharp');
const {KHRMaterialsClearcoat}=await import(pathToFileURL(require.resolve('@gltf-transform/extensions').replace(/\.cjs$/,'.js')));
await decoderReady(moduleFile);
let compressed;
async function fixture(){
 if(compressed)return compressed;
 const pixels=Buffer.from(Array.from({length:8*8*3},(_,i)=>(i*37+Math.floor(i/3)*13)%256));
 const photo=await sharp(pixels,{raw:{width:8,height:8,channels:3}}).png().toBuffer();
 const bytes=await worker.buildParametricBox({width:1,depth:2,height:3},photo);
 const doc=await worker.readGlb(bytes);
 const clearcoat=doc.createExtension(KHRMaterialsClearcoat).setRequired(true);
 doc.getRoot().listMaterials()[0].setExtension('KHR_materials_clearcoat',clearcoat.createClearcoat().setClearcoatFactor(.25).setClearcoatRoughnessFactor(.6));
 compressed=(await worker.buildMobileDerivative(doc,{maxTriangles:25000,maxTexturePx:1024},bytes.length)).buffer;
 return compressed;
}
function repack(raw){
 const text=Buffer.from(JSON.stringify(raw.json)),j=Buffer.alloc(Math.ceil(text.length/4)*4,32);text.copy(j);
 const b=raw.bin,bytes=Buffer.alloc(28+j.length+b.length);
 bytes.writeUInt32LE(0x46546c67,0);bytes.writeUInt32LE(2,4);bytes.writeUInt32LE(bytes.length,8);
 bytes.writeUInt32LE(j.length,12);bytes.writeUInt32LE(0x4e4f534a,16);j.copy(bytes,20);
 bytes.writeUInt32LE(b.length,20+j.length);bytes.writeUInt32LE(0x004e4942,24+j.length);b.copy(bytes,28+j.length);return bytes;
}
test('A03 real compressed/WebP/quantized/material worker GLB loses only meshopt transport',async()=>{
 const original=await fixture(),before=hash(original),r=await decode(worker,original);
 assert.deepEqual(r.removed_extensions,[TRANSPORT]);
 assert(sourceContract(parseGlb(original)).includes('EXT_texture_webp'));
 assert(sourceContract(parseGlb(original)).includes('KHR_mesh_quantization'));
 const retained=sourceContract(parseGlb(r.intermediate));
 for(const name of ['KHR_mesh_quantization','EXT_texture_webp','KHR_materials_clearcoat'])assert(retained.includes(name));
 assert(!retained.includes(TRANSPORT));assert.equal(r.comparison.source.triangles,12);
 assert.deepEqual(r.comparison.source,r.comparison.intermediate);
 assert.equal(r.comparison.data.images.length,1);
 assert.equal(r.comparison.data.images[0].mime,'image/webp');
 assert(r.comparison.data.accessors.some(a=>a.componentType===5122 && a.normalized));
 assert.equal(r.comparison.canonical_sha256.length,64);assert.equal(hash(original),before);
 assert.deepEqual(await compareFresh(worker,original,r.intermediate),r.comparison);
});
test('A03 fresh comparison rejects sampler/material/retained-extension/node mutations with unchanged geometry',async()=>{
 const original=await fixture(),r=await decode(worker,original);
 for(const [label,mutate] of [
  ['material',d=>d.getRoot().listMaterials()[0].setRoughnessFactor(.12)],
  ['sampler',d=>d.getRoot().listMaterials()[0].getBaseColorTextureInfo().setWrapS(33071)],
  ['extension',d=>d.getRoot().listMaterials()[0].getExtension('KHR_materials_clearcoat').setClearcoatFactor(.9)],
  ['node metadata',d=>d.getRoot().listNodes()[0].setExtras({lost:'source'})],
  ['scene',d=>d.getRoot().getDefaultScene().setName('changed')],
 ]){
  const d=await worker.readGlb(r.intermediate);mutate(d);
  await assert.rejects(compareFresh(worker,original,Buffer.from(await worker.writeGlb(d))),/FULL_DOCUMENT_MISMATCH/,label);
 }
});
test('A03 accessor bytes, normalization/component and image mutations fail independent fresh comparison',async()=>{
 const original=await fixture(),r=await decode(worker,original);
 for(const mutate of [
  d=>{const a=d.getRoot().listAccessors().find(a=>a.getType()==='VEC3');const array=a.getArray();array[0]+=1;},
  d=>{const a=d.getRoot().listAccessors().find(a=>a.getNormalized());a.setNormalized(false);},
  d=>{const a=d.getRoot().listAccessors().find(a=>a.getNormalized());a.setArray(new Float32Array(a.getArray()));},
  d=>{const t=d.getRoot().listTextures()[0],image=new Uint8Array(t.getImage());image[image.length-1]^=1;t.setImage(image);},
 ]){
  const d=await worker.readGlb(r.intermediate);mutate(d);
  await assert.rejects(compareFresh(worker,original,Buffer.from(await worker.writeGlb(d))),/DECODED_DATA_MISMATCH|FULL_DOCUMENT_MISMATCH/);
 }
});
test('A03 decoder rejects loss of quantization rather than dropping another extension',async()=>{
 const original=await fixture();
 const lossy={...worker,writeGlb:async d=>{
  d.getRoot().listExtensionsUsed().find(e=>e.extensionName==='KHR_mesh_quantization')?.dispose();
  return worker.writeGlb(d);
 }};
 await assert.rejects(decode(lossy,original),/RETAINED_EXTENSION_MISMATCH/);
});
test('A03 unsupported declarations/external resources rejected before decoding',async()=>{
 const original=await fixture();
 for(const [mutate,expected] of [
  [j=>j.extensionsUsed.push('EXT_unknown'),/UNSUPPORTED_EXTENSION/],
  [j=>{j.materials[0].extensions.EXT_unknown={};},/UNSUPPORTED_EXTENSION/],
  [j=>{j.images[0].uri='https://example.invalid/pixel';},/EXTERNAL_RESOURCE/],
  [j=>{j.buffers[0].uri='file:///private/model';},/EXTERNAL_RESOURCE/],
 ]){
  const raw=parseGlb(original);mutate(raw.json);
  await assert.rejects(decode({readGlb:()=>assert.fail('must not decode')},repack(raw)),expected);
 }
 await assert.rejects(decode(worker,await worker.buildParametricBox({width:1,depth:2,height:3})),/MESHOPT_NOT_PRESENT/);
});
async function context(){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'a03-'));
 await fs.mkdir(dir+'/inputs');await fs.mkdir(dir+'/outputs');
 const original=await fixture();await fs.writeFile(dir+'/inputs/source.glb',original);
 const row={schema_version:1,source_id:'synthetic',source_path:dir+'/inputs/source.glb',input_sha256:hash(original)};
 await fs.writeFile(dir+'/inputs/input.json',JSON.stringify(row));
 await fs.writeFile(dir+'/inputs/pin.json',JSON.stringify({imageId:'sha256:'+'0'.repeat(64),workerSha256:hash(await fs.readFile(moduleFile)),exports:Object.keys(worker)}));
 return {dir,original,row,execute:(out=dir+'/outputs/run')=>run(dir+'/inputs/input.json',out,moduleFile,dir+'/inputs/pin.json')};
}
test('A03 exclusive receipt chain, unchanged source and partial directory refusal',async()=>{
 const c=await context();try{
 const r=await c.execute();
 assert.equal(r.source.sha256,hash(c.original));assert.equal(r.visual_pass,false);assert.equal(r.import_ready,false);
 assert.equal(r.intermediate.sha256,hash(await fs.readFile(r.intermediate.path)));
 assert.equal(hash(await fs.readFile(c.row.source_path)),c.row.input_sha256);
 assert.deepEqual(JSON.parse(await fs.readFile(c.dir+'/outputs/run/receipt.json','utf8')),r);
 await assert.rejects(c.execute(),/EEXIST/);
 await fs.mkdir(c.dir+'/outputs/partial');await fs.writeFile(c.dir+'/outputs/partial/evidence-only.glb',c.original);
 await assert.rejects(c.execute(c.dir+'/outputs/partial'),/EEXIST/);
 await assert.rejects(fs.stat(c.dir+'/outputs/partial/receipt.json'),/ENOENT/);
 await assert.rejects(c.execute(c.dir+'/inputs/new'),/INPUT_OUTPUT_OVERLAP/);
 c.row.input_sha256='f'.repeat(64);await fs.writeFile(c.dir+'/inputs/input.json',JSON.stringify(c.row));
 await assert.rejects(c.execute(c.dir+'/outputs/hash'),/INPUT_HASH_MISMATCH/);
 await assert.rejects(fs.stat(c.dir+'/outputs/hash'),/ENOENT/);
 }finally{await fs.rm(c.dir,{recursive:true});}
});
test('A03 one-candidate CLI decodes synthetic compressed fixture with fresh runtime initialization',async()=>{
 const c=await context();try{
 const result=spawnSync(process.execPath,['tools/catalog-assets/decode-evidence.mjs','--input',c.dir+'/inputs/input.json','--output',c.dir+'/outputs/cli','--worker-module',moduleFile,'--runtime-receipt',c.dir+'/inputs/pin.json'],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).status,'evidence_only');
 }finally{await fs.rm(c.dir,{recursive:true});}
});
test('A03 raw retained extension payload lost by reader/writer is quarantined',async()=>{
 const raw=parseGlb(await fixture());
 raw.json.materials[0].extensions.KHR_materials_clearcoat.unknownFutureProperty=.45;
 await assert.rejects(decode(worker,repack(raw)),/RETAINED_EXTENSION_PAYLOAD_MISMATCH/);
});
test('A03 decoder rejects writer corruption before returning decoded evidence',async()=>{
 const original=await fixture();
 const lossy={...worker,writeGlb:async d=>{
  d.getRoot().listMaterials()[0].setRoughnessFactor(.13);return worker.writeGlb(d);
 }};
 await assert.rejects(decode(lossy,original),/FULL_DOCUMENT_MISMATCH/);
});
test('A03 renderer bridge verifies original, receipt, intermediate hashes and expected numeric chain',async()=>{
 const c=await context();try{
 await c.execute();
 // Exercise only the shared file/receipt bridge using stdlib Python. Override
 // expected runtime constants in this test process for the synthetic local pin;
 // the installed tool and production Blender/worker pins are never changed.
 const script=`import importlib.util, json, pathlib, sys
spec=importlib.util.spec_from_file_location('a03render','tools/catalog-assets/render-evidence.py')
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
p=pathlib.Path(sys.argv[1]); receipt_file=p/'outputs/run/receipt.json'
bridge=json.loads(receipt_file.read_text());r.WORKER_IMAGE=bridge['runtime']['imageId'];r.WORKER_SHA=bridge['runtime']['workerSha256']
row=json.loads((p/'inputs/input.json').read_text())
row.update(blender_image_digest=r.BLENDER_IMAGE,expected_triangle_count=bridge['comparison']['source']['triangles'],expected_bounds=bridge['comparison']['source']['bounds'],decoder_receipt={'path':str(receipt_file),'sha256':r.digest(receipt_file.read_bytes())})
result=r.verify_inputs(row,p/'inputs/input.json',p/'outputs/render')
assert result[2].name=='evidence-only.glb'
def rejects(reason):
    try:r.verify_inputs(row,p/'inputs/input.json',p/'outputs/render')
    except ValueError as error:assert reason in str(error),str(error)
    else:raise AssertionError('tampered bridge accepted')
image=p/'outputs/run/evidence-only.glb';saved=image.read_bytes();image.write_bytes(saved+b'x');rejects('DECODER_INTERMEDIATE_HASH');image.write_bytes(saved)
row['decoder_receipt']['sha256']='f'*64;rejects('DECODER_RECEIPT_HASH');row['decoder_receipt']['sha256']=r.digest(receipt_file.read_bytes())
row['expected_triangle_count']+=1;rejects('DECODER_TRIANGLE_CHAIN');row['expected_triangle_count']-=1
row['input_sha256']='f'*64;rejects('SOURCE_HASH')
print('bridge chain checks passed')`;
 const result=spawnSync('python3',['-B','-c',script,c.dir],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/bridge chain checks passed/);
 }finally{await fs.rm(c.dir,{recursive:true});}
});

// E2 unit behavior uses explicit test doubles for bpy RNA classes. Actual pinned
// RNA/importer behavior is reserved for root's Blender 4.2.3 pilot.
const E2_PYTHON=`import copy, importlib.util, json
from types import SimpleNamespace as NS
spec=importlib.util.spec_from_file_location('a03render','tools/catalog-assets/render-evidence.py')
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
class Material:
    bl_rna=NS(identifier='Material')
class ShaderNodeTree:
    bl_rna=NS(identifier='ShaderNodeTree')
types=NS(Material=Material,ShaderNodeTree=ShaderNodeTree)
def fixture():
    document={'materials':[{'extensions':{
      'KHR_materials_transmission':{'transmissionFactor':0.4,'transmissionTexture':{'index':2,'texCoord':1}},
      'KHR_materials_volume':{'thicknessFactor':0.2,'attenuationColor':[0.1,0.2,0.3]}
    }},{}]}
    parsed=[NS(extensions=copy.deepcopy(document['materials'][0]['extensions'])),NS(extensions=None)]
    return document,parsed
def reject(fn,reason='MATERIAL_EXTENSION_DATA_LOSS'):
    try:fn()
    except ValueError as error:assert reason in str(error),str(error)
    else:raise AssertionError('invalid material payload accepted')
`;
function e2Python(code){
 const result=spawnSync('python3',['-B','-c',E2_PYTHON+'\n'+code],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stderr);
}
test('E2 new typed caches are boundary-only JSON-safe evidence; frozen source remains exact',()=>{
 e2Python(`document,parsed=fixture(); original=copy.deepcopy(document)
frozen=r.freeze_material_extensions(document,parsed)
payload=parsed[0].extensions['KHR_materials_transmission']
payload['blender_mat']=Material();payload['blender_nodetree']=ShaderNodeTree()
evidence=r.compare_material_extensions(frozen,parsed,types)
assert evidence==[[{'extension':'KHR_materials_transmission','key':'blender_mat','rna_type':'Material'}, {'extension':'KHR_materials_transmission','key':'blender_nodetree','rna_type':'ShaderNodeTree'}],[]]
json.dumps(evidence,allow_nan=False)
assert document==original
assert frozen[0]==original['materials'][0]['extensions']
assert r.VERSION=='a03-render-evidence-e2-v1'
# No caches, or only one cache, is valid too; neither cache is required.
document,parsed=fixture();frozen=r.freeze_material_extensions(document,parsed)
assert r.compare_material_extensions(frozen,parsed,types)==[[],[]]
parsed[0].extensions['KHR_materials_volume']['blender_nodetree']=ShaderNodeTree()
assert len(r.compare_material_extensions(frozen,parsed,types)[0])==1
# Protect against shared dictionaries: after freeze a mutation can never redefine
# what the source was, even if a parser and raw input happened to share objects.
document,parsed=fixture();parsed[0].extensions=document['materials'][0]['extensions']
frozen=r.freeze_material_extensions(document,parsed)
parsed[0].extensions['KHR_materials_transmission']['transmissionFactor']=0.9
assert frozen[0]['KHR_materials_transmission']['transmissionFactor']==0.4
reject(lambda:r.compare_material_extensions(frozen,parsed,types))`);
});
test('E2 pre-create parsed mismatches and reserved source cache keys reject',()=>{
 e2Python(`for key in ('blender_mat','blender_nodetree'):
    for nested in (False,True):
        document,parsed=fixture()
        location=document['materials'][0]['extensions']['KHR_materials_transmission']
        if nested:location=location['transmissionTexture']
        location[key]='source-authored-reserved-key'
        parsed[0].extensions=copy.deepcopy(document['materials'][0]['extensions'])
        reject(lambda:r.freeze_material_extensions(document,parsed),'RESERVED_SOURCE_MATERIAL_CACHE_KEY')
for mutate in (
    lambda p:p[0].extensions['KHR_materials_transmission'].__setitem__('transmissionFactor',0.8),
    lambda p:p[0].extensions.pop('KHR_materials_transmission'),
    lambda p:p[0].extensions['KHR_materials_transmission'].__setitem__('extra',1),
    lambda p:p[0].extensions['KHR_materials_transmission'].__setitem__('blender_mat',Material()),
):
    document,parsed=fixture();mutate(parsed)
    reject(lambda:r.freeze_material_extensions(document,parsed))`);
});
test('E2 post-create source loss, unexpected extras, texture mutation and nested masking reject',()=>{
 e2Python(`mutations=[
    lambda p:p[0].extensions['KHR_materials_transmission'].__setitem__('transmissionFactor',0.8),
    lambda p:p[0].extensions['KHR_materials_transmission'].pop('transmissionFactor'),
    lambda p:p[0].extensions.pop('KHR_materials_transmission'),
    lambda p:p[0].extensions.__setitem__('KHR_materials_ior',{'ior':1.5}),
    lambda p:p[0].extensions['KHR_materials_transmission'].__setitem__('blender_other_cache',{}),
    lambda p:p[0].extensions['KHR_materials_transmission']['transmissionTexture'].__setitem__('index',3),
    lambda p:p[0].extensions['KHR_materials_transmission']['transmissionTexture'].__setitem__('blender_mat',Material()),
    lambda p:p[0].extensions['KHR_materials_transmission']['transmissionTexture'].__setitem__('blender_nodetree',ShaderNodeTree()),
    lambda p:p[0].extensions['KHR_materials_volume']['attenuationColor'].__setitem__(0,0.9),
    lambda p:p[0].extensions.__setitem__('blender_mat',Material()),
]
for mutate in mutations:
    document,parsed=fixture();frozen=r.freeze_material_extensions(document,parsed)
    # Presence of otherwise valid caches must never mask changed source values.
    parsed[0].extensions['KHR_materials_transmission']['blender_mat']=Material()
    mutate(parsed)
    reject(lambda:r.compare_material_extensions(frozen,parsed,types))`);
});
test('E2 wrong RNA class, null/string caches and identifier-only spoofing reject',()=>{
 e2Python(`class WrongMaterial(Material):
    bl_rna=NS(identifier='NotMaterial')
for key in ('blender_mat','blender_nodetree'):
    wrong=ShaderNodeTree() if key=='blender_mat' else Material()
    for value in (None,{},'Material',42,wrong,WrongMaterial(),NS(bl_rna=NS(identifier='Material'))):
        document,parsed=fixture();frozen=r.freeze_material_extensions(document,parsed)
        parsed[0].extensions['KHR_materials_transmission'][key]=value
        reject(lambda:r.compare_material_extensions(frozen,parsed,types),'MATERIAL_CACHE_TYPE_MISMATCH')`);
});
