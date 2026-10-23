import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import * as worker from '../../apps/worker/dist/glb.js';
import {hash,measure} from './prepare.mjs';
test('synthetic GLB readback and isolated child runner',async()=>{
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'a01-integration-'));
 try{
 const source=d+'/source';await fs.mkdir(source);
 const bytes=await worker.buildParametricBox({width:1,depth:2,height:3});
 await fs.writeFile(source+'/box.glb',bytes);
 const checked=await measure(worker,bytes,50000);assert.deepEqual(checked.errors,[]);assert.deepEqual(checked.stats.size,{width:1,height:3,depth:2});
 const module=path.resolve('apps/worker/dist/glb.js'),sha=hash(await fs.readFile(module));
 await fs.writeFile(d+'/pin.json',JSON.stringify({imageId:'synthetic-local-only',workerSha256:sha,exports:Object.keys(worker)}));
 await fs.writeFile(d+'/input.jsonl',JSON.stringify({schema_version:1,source_id:'box',source_path:source+'/box.glb'})+'\n');
 const run=spawnSync(process.execPath,['tools/catalog-assets/prepare.mjs','--input',d+'/input.jsonl','--output',d+'/out','--worker-module',module,'--expected-worker-sha256',sha,'--runtime-receipt',d+'/pin.json','--mode','repair'],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);const receipt=JSON.parse((await fs.readFile(d+'/out/results.jsonl','utf8')).trim());
 assert.equal(receipt.status,'numeric_pass');assert.equal(receipt.import_ready,false);assert(receipt.mobile);assert.equal(hash(await fs.readFile(source+'/box.glb')),hash(bytes));
 assert.deepEqual((await measure(worker,await fs.readFile(receipt.mobile.path),25000)).errors,[]);
 }finally{await fs.rm(d,{recursive:true});}
});
test('optional mobile failure preserves serialized primary',async()=>{
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'a01-mobile-'));
 try{
 const source=d+'/source';await fs.mkdir(source);
 const bytes=await worker.buildParametricBox({width:1,depth:2,height:3});await fs.writeFile(source+'/box.glb',bytes);
 const actual=new URL('../../apps/worker/dist/glb.js',import.meta.url).href;
 const module=d+'/mock.mjs';await fs.writeFile(module,`export * from ${JSON.stringify(actual)}; export async function buildMobileDerivative(){throw Error('topology');}`);
 const w=await import(module),sha=hash(await fs.readFile(module));
 await fs.writeFile(d+'/pin.json',JSON.stringify({imageId:'synthetic',workerSha256:sha,exports:Object.keys(w)}));
 await fs.writeFile(d+'/input.jsonl',JSON.stringify({schema_version:1,source_id:'box',source_path:source+'/box.glb'})+'\n');
 const run=spawnSync(process.execPath,['tools/catalog-assets/prepare.mjs','--input',d+'/input.jsonl','--output',d+'/out','--worker-module',module,'--expected-worker-sha256',sha,'--runtime-receipt',d+'/pin.json','--mode','repair'],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);const r=JSON.parse((await fs.readFile(d+'/out/results.jsonl','utf8')).trim());assert.equal(r.status,'numeric_pass');assert.equal(r.mobile,null);assert.equal(r.warnings[0].code,'MOBILE_DERIVATIVE_FAILED');assert.equal(r.primary.sha256,hash(bytes));
 }finally{await fs.rm(d,{recursive:true});}
});
test('R2 inspect then repair failures-only generates mobile with a distinct identity',async()=>{
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'a01-mode-'));
 try{
 await fs.mkdir(d+'/source');
 await fs.writeFile(d+'/source/box.glb',await worker.buildParametricBox({width:1,depth:2,height:3}));
 const module=path.resolve('apps/worker/dist/glb.js'),sha=hash(await fs.readFile(module));
 await fs.writeFile(d+'/pin.json',JSON.stringify({imageId:'synthetic',workerSha256:sha,exports:Object.keys(worker)}));
 await fs.writeFile(d+'/input.jsonl',JSON.stringify({schema_version:1,source_id:'box',source_path:d+'/source/box.glb'})+'\n');
 const run=(mode,out,extra=[])=>{
 const result=spawnSync(process.execPath,['tools/catalog-assets/prepare.mjs','--input',d+'/input.jsonl','--output',d+'/'+out,'--worker-module',module,'--expected-worker-sha256',sha,'--runtime-receipt',d+'/pin.json','--mode',mode,...extra],{encoding:'utf8',timeout:5000});
 assert.equal(result.status,0,result.stderr);
 return fs.readFile(d+'/'+out+'/results.jsonl','utf8').then(text=>JSON.parse(text.trim()));
 };
 const inspect=await run('inspect','inspect');assert.equal(inspect.mode,'inspect');assert.equal(inspect.mobile,null);
 const repair=await run('repair','repair',['--previous',d+'/inspect/results.jsonl','--failures-only','true']);
 assert.equal(repair.mode,'repair');assert(repair.mobile);assert.notEqual(repair.identity,inspect.identity);
 assert.equal(repair.primary.path,await fs.realpath(d+'/repair/box/primary.glb'));
 const reused=await run('repair','reuse',['--previous',d+'/repair/results.jsonl','--failures-only','true']);
 assert.equal(reused.identity,repair.identity);assert.equal(reused.primary.path,repair.primary.path);
 }finally{await fs.rm(d,{recursive:true});}
});
