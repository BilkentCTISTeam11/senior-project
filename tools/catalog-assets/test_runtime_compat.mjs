import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as worker from '../../apps/worker/dist/glb.js';
import {measure,hash,runChild} from './prepare.mjs';

const legacy={...worker,inspectGlb:async doc=>{
 const {hasDefaultScene,primitivesWithoutNormals,...report}=await worker.inspectGlb(doc);
 return report;
}};
const box=()=>worker.buildParametricBox({width:1,depth:2,height:3});

test('R5 legacy report omission passes from actual Document evidence and child readback',async()=>{
 const bytes=await box(),doc=await worker.readGlb(bytes);
 const old=await legacy.inspectGlb(doc);
 assert.equal(Object.hasOwn(old,'hasDefaultScene'),false);
 assert.equal(Object.hasOwn(old,'primitivesWithoutNormals'),false);
 for(const limit of [50000,25000]){
  const result=await measure(legacy,bytes,limit);
  assert.deepEqual(result.errors,[]);
  assert.equal(result.stats.hasDefaultScene,true);
  assert.equal(result.stats.primitivesWithoutNormals,0);
 }
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'a01-legacy-'));
 try{
  const module=path.join(d,'legacy.mjs');
  const actual=new URL('../../apps/worker/dist/glb.js',import.meta.url).href;
  await fs.writeFile(module,`export * from ${JSON.stringify(actual)};
import * as w from ${JSON.stringify(actual)};
export async function inspectGlb(doc){const {hasDefaultScene,primitivesWithoutNormals,...r}=await w.inspectGlb(doc);return r;}`);
  await fs.writeFile(d+'/input.glb',bytes);await fs.mkdir(d+'/out');
  const result=await runChild({row:{source_path:d+'/input.glb'},module,expected:hash(await fs.readFile(module)),mode:'repair',dir:d+'/out'});
  assert.equal(result.status,'numeric_pass');assert.equal(result.recipe,'preserve');
  assert.equal(result.source_stats.hasDefaultScene,true);assert.equal(result.source_stats.primitivesWithoutNormals,0);
  assert(result.mobile);assert.equal(result.primary.sha256,hash(bytes));
  for(const asset of [result.primary,result.mobile]){
   const measured=await measure(legacy,await fs.readFile(asset.path),asset===result.mobile?25000:50000);
   assert.deepEqual(measured.errors,[]);assert.equal(measured.stats.hasDefaultScene,true);assert.equal(measured.stats.primitivesWithoutNormals,0);
  }
  assert.equal(hash(await fs.readFile(d+'/input.glb')),hash(bytes));
 }finally{await fs.rm(d,{recursive:true});}
});

test('R5 real missing default scene and missing normals fail with legacy report',async()=>{
 for(const missing of ['scene','normals','both']){
  const doc=await worker.readGlb(await box());
  if(missing!=='normals')doc.getRoot().setDefaultScene(null);
  if(missing!=='scene')for(const mesh of doc.getRoot().listMeshes())for(const primitive of mesh.listPrimitives())primitive.setAttribute('NORMAL',null);
  const bytes=await worker.writeGlb(doc);
  // Confirm the serialized input really lacks these, independent of measure().
  const actual=await worker.inspectGlb(await worker.readGlb(bytes));
  assert.equal(actual.hasDefaultScene,missing==='normals');
  assert.equal(actual.primitivesWithoutNormals,missing==='scene'?0:1);
  for(const limit of [50000,25000]){
   const result=await measure(legacy,bytes,limit);
   assert(result.errors.includes('SCENE_NORMALS'),missing);
   assert.equal(result.stats.hasDefaultScene,actual.hasDefaultScene);
   assert.equal(result.stats.primitivesWithoutNormals,actual.primitivesWithoutNormals);
  }
 }
});

test('R5 Document evidence overrides incorrect optional inspector flags in both directions',async()=>{
 const bytes=await box();
 const pessimistic={...worker,inspectGlb:async doc=>({...await worker.inspectGlb(doc),hasDefaultScene:false,primitivesWithoutNormals:99})};
 assert.deepEqual((await measure(pessimistic,bytes,50000)).errors,[]);
 const doc=await worker.readGlb(bytes);doc.getRoot().setDefaultScene(null);
 for(const mesh of doc.getRoot().listMeshes())for(const p of mesh.listPrimitives())p.setAttribute('NORMAL',null);
 const optimistic={...worker,inspectGlb:async doc=>({...await worker.inspectGlb(doc),hasDefaultScene:true,primitivesWithoutNormals:0})};
 const result=await measure(optimistic,await worker.writeGlb(doc),50000);
 assert(result.errors.includes('SCENE_NORMALS'));assert.equal(result.stats.hasDefaultScene,false);assert.equal(result.stats.primitivesWithoutNormals,1);
});

test('R5 malformed mandatory numeric fields fail explicitly before dereference or fallback',async()=>{
 const bytes=await box();
 const mutations=[
  r=>delete r.size, r=>{r.size=null;},r=>delete r.size.height,
  r=>{r.size.width='1';},r=>{r.size.depth=NaN;},r=>delete r.bounds,
  r=>{r.bounds.min=null;},r=>{r.bounds.max=[1,2];},r=>{r.bounds.max[0]=Infinity;},
  r=>{r.bounds.min[0]=999;},r=>delete r.triangleCount,r=>{r.triangleCount='12';},
  r=>{r.triangleCount=1.5;},r=>delete r.meshCount,r=>{r.textureCount=-1;},
  r=>delete r.maxTextureSize,r=>{r.maxTextureSize=Infinity;},r=>{r.maxTextureSize=-1;},
 ];
 for(const mutate of mutations){
  const malformed={...legacy,inspectGlb:async doc=>{const r=await legacy.inspectGlb(doc);mutate(r);return r;}};
  await assert.rejects(measure(malformed,bytes,50000),/^Error: INVALID_INSPECT_REPORT$/);
 }
 for(const report of [null,undefined,[],{}])await assert.rejects(measure({...legacy,inspectGlb:async()=>report},bytes,50000),/^Error: INVALID_INSPECT_REPORT$/);
});

test('R5 repaired output records missing source evidence separately from repaired stats',async()=>{
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'a01-source-evidence-'));
 try{
  const doc=await worker.readGlb(await box());doc.getRoot().setDefaultScene(null);
  for(const mesh of doc.getRoot().listMeshes())for(const p of mesh.listPrimitives())p.setAttribute('NORMAL',null);
  const bytes=await worker.writeGlb(doc);await fs.writeFile(d+'/input.glb',bytes);await fs.mkdir(d+'/out');
  const module=path.resolve('apps/worker/dist/glb.js');
  const result=await runChild({row:{source_path:d+'/input.glb'},module,expected:hash(await fs.readFile(module)),mode:'repair',dir:d+'/out'});
  assert.equal(result.status,'numeric_pass');
  assert.equal(result.source_stats.hasDefaultScene,false);assert.equal(result.source_stats.primitivesWithoutNormals,1);
  assert.equal(result.primary.stats.hasDefaultScene,true);assert.equal(result.primary.stats.primitivesWithoutNormals,0);
  assert.deepEqual(result.source_stats.bounds,{min:[-.5,0,-1],max:[.5,3,1]});
  for(const side of ['min','max'])for(let i=0;i<3;i++)assert(Math.abs(result.primary.stats.bounds[side][i]-result.source_stats.bounds[side][i])<1e-4);
  assert.deepEqual((await measure(legacy,await fs.readFile(result.primary.path),50000,result.source_stats.bounds)).errors,[]);
  assert.equal(hash(await fs.readFile(d+'/input.glb')),hash(bytes));
 }finally{await fs.rm(d,{recursive:true});}
});
