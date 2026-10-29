import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {validId,overlap,atomic,measure} from './prepare.mjs';
test('ids and canonical ancestor guard',()=>{for(const id of ['../x','a/b','a\\b','x\n','..'])assert.equal(validId(id),false);assert(validId('abo-1'));assert(overlap('/a','/a/b'));assert(overlap('/a/b','/a'));assert(!overlap('/a','/ab'));});
test('exclusive publication refuses partial overwrite',async()=>{const d=await fs.mkdtemp(path.join(os.tmpdir(),'a01-'));try{await atomic(d+'/x','first');await assert.rejects(atomic(d+'/x','second'));assert.equal(await fs.readFile(d+'/x','utf8'),'first');}finally{await fs.rm(d,{recursive:true});}});
function worker(value=1){return {readGlb:async()=>({getRoot:()=>({getDefaultScene:()=>({}),listMeshes:()=>[{listPrimitives:()=>[{getAttribute:()=>({getType:()=> 'VEC3',getCount:()=>1,getElement:(_,v)=>v.push(value,1,1)})}]}]})}),inspectGlb:async()=>({hasDefaultScene:true,primitivesWithoutNormals:0,triangleCount:1,meshCount:1,textureCount:0,maxTextureSize:0,size:{width:1,depth:1,height:1},bounds:{min:[0,0,0],max:[1,1,1]}})};}
test('exact byte boundary and explicit NaN scan',async()=>{assert.deepEqual((await measure(worker(),Buffer.alloc(5*1024**2),50000)).errors,[]);assert((await measure(worker(),Buffer.alloc(5*1024**2+1),50000)).errors.includes('BYTES'));assert((await measure(worker(NaN),Buffer.alloc(1),25000)).errors.includes('NONFINITE_POSITION'));});
test('R1 actual failed spawn settles without exit and clears timeout', {timeout:3000}, async()=>{
 const {runChild}=await import('./prepare.mjs');
 const result=await runChild({}, {execPath:'/nonexistent/a01-node-executable',timeoutMs:60000});
 assert.equal(result.status,'child_start_failure');
});
test('R1 timeout terminates a live child without waiting for exit', {timeout:3000}, async()=>{
 const {runChild}=await import('./prepare.mjs');
 // The real child waits for work; a module with an unresolved top-level await
 // keeps this attempt alive until the parent deadline.
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'a01-timeout-'));
 try{
 const module=d+'/wait.mjs';await fs.writeFile(module,'await new Promise(()=>{setInterval(()=>{},1000)});');
 const {hash}=await import('./prepare.mjs');
 const result=await runChild({module,expected:hash(await fs.readFile(module))},{timeoutMs:100});
 assert.equal(result.status,'decode_timeout');
 }finally{await fs.rm(d,{recursive:true});}
});
test('R1 synchronous IPC send error settles and kills the waiting child', {timeout:3000}, async()=>{
 const {runChild}=await import('./prepare.mjs');
 const circular={};circular.self=circular;
 const result=await runChild(circular,{timeoutMs:60000});
 assert.equal(result.status,'child_send_failure');
});
