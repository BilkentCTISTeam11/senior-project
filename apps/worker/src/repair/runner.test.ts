import { execFile } from 'node:child_process';
import { readFile,writeFile,access,truncate } from 'node:fs/promises';
import { basename,join } from 'node:path';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
vi.mock('node:child_process',()=>({execFile:vi.fn()}));
vi.mock('../config.js',()=>({config:{BLENDER_MODE:'local',WORKER_TMP_DIR:'/tmp',BLENDER_DOCKER_IMAGE:'test-blender'}}));
import { config } from '../config.js';
import { blenderWorkspace,validateBlenderOutput } from '../convert.js';
import { analyseScan } from './analyse.js';
import { renderScan } from './render.js';
import { sha256,VIEWS } from './contracts.js';
let directory='';
let emit: (dir:string,output:string,args:string[])=>Promise<void>;
const png=()=>{const b=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(b);b.write('IHDR',12);b.writeUInt32BE(256,16);b.writeUInt32BE(256,20);return b;};
const glb=()=>{const b=Buffer.alloc(20);b.write('glTF');b.writeUInt32LE(2,4);b.writeUInt32LE(20,8);return b;};
beforeEach(()=>{
 config.BLENDER_MODE='local';vi.clearAllMocks();
 emit=async(dir,out)=>{await writeFile(join(dir,out),out.endsWith('.glb')?glb():out.endsWith('.png')?png():Buffer.from('{}'));};
 vi.mocked(execFile).mockImplementation(((command:string,args:string[],_options:object,callback:(err:Error|null,stdout:string,stderr:string)=>void)=>{
  if(command==='docker' && args[0]==='rm'){callback(null,'','');return;}
  const mount=command==='docker'?args[args.indexOf('-v')+1]!.split(':/work')[0]!:undefined;
  const src=args[args.indexOf('--')+1]!;
  directory=mount??src.slice(0,src.lastIndexOf('/'));
  const output=basename(args[args.indexOf('--')+2]!);
  void emit(directory,output,args).then(()=>callback(null,'',''),(e:Error)=>callback(e,'',''));
 }) as never);
});
afterEach(async()=>{if(directory)await expect(access(directory)).rejects.toThrow();directory='';});
describe('bounded isolated Blender workspace',()=>{
 it('reads outputs before cleaning and preserves local argument arrays/time limits',async()=>{expect((await blenderWorkspace(glb(),'glb','print(1)',['model.glb']))['model.glb']).toEqual(glb());expect(execFile).toHaveBeenCalledWith('blender',expect.arrayContaining(['--background','--python','--']),{timeout:120000,maxBuffer:16*1024*1024},expect.any(Function));});
 it('isolates Docker networking and mounts workspace',async()=>{config.BLENDER_MODE='docker';await blenderWorkspace(glb(),'glb','print(1)',['model.glb']);expect(execFile).toHaveBeenCalledWith('docker',expect.arrayContaining(['--network','none','/work/convert.py','/work/model.glb']),{timeout:180000,maxBuffer:16*1024*1024},expect.any(Function));expect(execFile).toHaveBeenCalledWith('docker',['rm','-f',expect.stringMatching(/^keyif-blender-/)],{timeout:5000,maxBuffer:16*1024*1024},expect.any(Function));});
 it('does not spawn disabled Blender',async()=>{config.BLENDER_MODE='off';await expect(blenderWorkspace(glb(),'glb','',['model.glb'])).rejects.toMatchObject({code:'BLENDER_UNAVAILABLE'});expect(execFile).not.toHaveBeenCalled();});
 it('rejects unknown and duplicate paths before spawning',async()=>{await expect(blenderWorkspace(glb(),'glb','',['../secret' as never])).rejects.toThrow();await expect(blenderWorkspace(glb(),'glb','',['model.glb','model.glb'])).rejects.toThrow();expect(execFile).not.toHaveBeenCalled();});
 it('cleans missing-output failures',async()=>{emit=async()=>{};await expect(blenderWorkspace(glb(),'glb','',['analysis.json'])).rejects.toThrow();});
 it('rejects oversized output using stat before parsing',async()=>{emit=async(dir,out)=>{await writeFile(join(dir,out),'{}');await truncate(join(dir,out),2*1024*1024+1);};await expect(blenderWorkspace(glb(),'glb','',['analysis.json'])).rejects.toThrow('oversized');});
 it('rejects malformed JSON, GLB and PNG',async()=>{for(const name of ['analysis.json','model.glb','front.png'] as const){emit=async(dir,out)=>{await writeFile(join(dir,out),'garbage');};await expect(blenderWorkspace(glb(),'glb','',[name])).rejects.toThrow();}});
 it('cancels before executing queued work',async()=>{const c=new AbortController();c.abort();await expect(blenderWorkspace(glb(),'glb','',['model.glb'],[],c.signal)).rejects.toThrow();expect(execFile).not.toHaveBeenCalled();});
 it('rejects flipped PNG sizes',()=>{const b=png();b.writeUInt32BE(255,16);expect(()=>validateBlenderOutput('front.png',b)).toThrow();});
 it('strictly validates mocked analysis and source hash',async()=>{emit=async(dir,out)=>{await writeFile(join(dir,out),JSON.stringify({inputHash:sha256(glb())}));};await expect(analyseScan(glb())).rejects.toThrow();});
 it('renders six views in canonical order with fixed framing JSON arguments',async()=>{emit=async(dir,_out,args)=>{const python=await readFile(join(dir,'convert.py'),'utf8');expect(python).toContain("('front',(0,1,0))");expect(python).toContain("('top',(0,0,1))");expect(python).toContain("scene.render.film_transparent = False");expect(args.at(-1)).toBe(JSON.stringify({min:[0,0,0],max:[1,1,1],width:1,depth:1,height:1}));for(const view of VIEWS)await writeFile(join(dir,`${view}.png`),png());};expect(Object.keys(await renderScan(glb(),{min:[0,0,0],max:[1,1,1],width:1,depth:1,height:1}))).toEqual(VIEWS);});
});
