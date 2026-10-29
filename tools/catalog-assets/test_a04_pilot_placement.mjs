import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as worker from '../../apps/worker/dist/glb.js';
import {normalize,hash,VERSION,PIN,PRESERVE_TOLERANCE} from './normalize-origin.mjs';
import {checkPilotPlacement} from './check-a04-pilot-placement.mjs';
async function fixture(preservedOffset=0){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'a04-copy-test-')),contracts=[];
 const tool=hash(await fs.readFile('tools/catalog-assets/normalize-origin.mjs'));
 for(const [i,anchor]of ['CEILING','WALL','FLOOR','FLOOR','WALL','FLOOR'].entries()){
  const doc=await worker.readGlb(await worker.buildParametricBox({width:1,depth:1,height:1}));
  doc.getRoot().listNodes()[0].setTranslation(i===3?[0,preservedOffset,0]:[2,-1,3]);
  const bytes=Buffer.from(await worker.writeGlb(doc)),bounds=worker.computeBounds(await worker.readGlb(bytes));
  const row={schema_version:1,source_id:'synthetic-'+i,input_sha256:hash(bytes),source_asset_generator:'glTF-Transform v4.5.0',anchor,binding_class:'ordinary_product',origin_policy:'editor_bbox_bottom_center',root_approval:'approved',pilot_expected_status:'staged',pilot_expected_action:i===3?'preserve_bytes':'translate_parent',expected_bounds:bounds,expected_dimensions:{width:1,depth:1,height:1}};
  const e={approved:true,source_sha256:row.input_sha256,reviewer:'synthetic',view_receipt_sha256:'a'.repeat(64),rationale:'synthetic only'};
  row.placement_evidence={...e,anchor};row.front_evidence={...e,front_basis:'+Z'};contracts.push(row);
  const result=await normalize(worker,bytes,row),{output,...evidence}=result;
  const local=path.join(directory,row.source_id);await fs.mkdir(local);
  await fs.writeFile(path.join(local,'staged.glb'),output);
  await fs.writeFile(path.join(local,'receipt.json'),JSON.stringify({schema_version:1,recipe_version:VERSION,source_id:row.source_id,metadata:row,source:{sha256:row.input_sha256},runtime:PIN,tool_sha256:tool,...evidence,output:{path:'/remote-only/'+row.source_id+'/staged.glb',sha256:hash(output),bytes:output.length},terminal:true,import_ready:false,visual_pass:false,provenance_pass:false,source_hash_unchanged:true}));
 }
 contracts.push({source_id:'excluded',pilot_expected_status:'quarantined'});return {directory,contracts};
}
test('A04 pilot local copies use actual placement math without following remote paths or changing bytes',async()=>{
 const f=await fixture();try{
  const before=await fs.readFile(path.join(f.directory,'synthetic-0/receipt.json'));
  const result=await checkPilotPlacement(f.directory,f.contracts);
  assert.equal(result.summary.placement_passed,6);assert.equal(result.summary.import_ready,0);
  assert.deepEqual(await fs.readFile(path.join(f.directory,'synthetic-0/receipt.json')),before);
  assert(result.results.every(r=>r.math_only&&r.placement_ok));
 }finally{await fs.rm(f.directory,{recursive:true});}
});
test('A04 pilot local checker refuses copied GLB or receipt tampering and incomplete sets',async()=>{
 const f=await fixture();try{
  await assert.rejects(checkPilotPlacement(f.directory,f.contracts.slice(1)),/PILOT_SET_MISMATCH/);
  const file=path.join(f.directory,'synthetic-0/staged.glb'),original=await fs.readFile(file);
  await fs.appendFile(file,'tampered');await assert.rejects(checkPilotPlacement(f.directory,f.contracts),/LOCAL_OUTPUT_HASH_MISMATCH/);await fs.writeFile(file,original);
  const receiptFile=path.join(f.directory,'synthetic-0/receipt.json'),receipt=JSON.parse(await fs.readFile(receiptFile));
  receipt.metadata.root_approval='pending';await fs.writeFile(receiptFile,JSON.stringify(receipt));
  await assert.rejects(checkPilotPlacement(f.directory,f.contracts),/LOCAL_RECEIPT_MISMATCH/);
 }finally{await fs.rm(f.directory,{recursive:true});}
});

test('A04 R7 preserved placement shares tool tolerance; translation keeps 1um',async()=>{
 assert.equal(PRESERVE_TOLERANCE,1e-4);
 const f=await fixture(PRESERVE_TOLERANCE/2);try{
  assert.equal((await checkPilotPlacement(f.directory,f.contracts)).summary.placement_passed,6);
  const local=path.join(f.directory,'synthetic-0'),file=path.join(local,'staged.glb'),receiptFile=path.join(local,'receipt.json');
  const doc=await worker.readGlb(await fs.readFile(file)),node=doc.getRoot().getDefaultScene().listChildren()[0];
  // Corrupt a translated result while keeping its copied hash/proof self-consistent.
  assert(node);const translation=node.getTranslation();node.setTranslation([translation[0],translation[1]+5e-6,translation[2]]);
  const bytes=Buffer.from(await worker.writeGlb(doc)),receipt=JSON.parse(await fs.readFile(receiptFile));
  receipt.output.sha256=hash(bytes);receipt.output.bytes=bytes.length;receipt.proof.final.bounds=worker.computeBounds(await worker.readGlb(bytes));
  await fs.writeFile(file,bytes);await fs.writeFile(receiptFile,JSON.stringify(receipt));
  await assert.rejects(checkPilotPlacement(f.directory,f.contracts),/LOCAL_ORIGIN_MISMATCH/);
 }finally{await fs.rm(f.directory,{recursive:true});}
});

test('A04 cohort mode checks any staged subset, records per-row failures and keeps pilot fail-fast',async()=>{
 const f=await fixture();try{
  const subset=f.contracts.slice(1);
  await assert.rejects(checkPilotPlacement(f.directory,subset),/PILOT_SET_MISMATCH/);
  const ok=await checkPilotPlacement(f.directory,subset,{cohort:true});
  assert.equal(ok.summary.placement_passed,5);assert.equal(ok.summary.placement_failed,0);
  await assert.rejects(checkPilotPlacement(f.directory,[...subset,subset[0]],{cohort:true}),/COHORT_SET_MISMATCH/);
  const file=path.join(f.directory,'synthetic-1/staged.glb');await fs.appendFile(file,'tampered');
  const bad=await checkPilotPlacement(f.directory,subset,{cohort:true});
  assert.equal(bad.summary.placement_failed,1);assert.equal(bad.summary.placement_passed,4);
  assert.equal(bad.results.find(r=>r.source_id==='synthetic-1').reason,'LOCAL_OUTPUT_HASH_MISMATCH');
  await assert.rejects(checkPilotPlacement(f.directory,f.contracts),/LOCAL_OUTPUT_HASH_MISMATCH/);
 }finally{await fs.rm(f.directory,{recursive:true});}
});
