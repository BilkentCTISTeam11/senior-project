import { URL } from 'node:url';
import { copyFile, mkdir } from 'node:fs/promises';
const output = new URL('../dist/repair/', import.meta.url);
await mkdir(output,{recursive:true});
for (const name of ['analyse.py','repair.py','render.py']) await copyFile(new URL(`../src/repair/${name}`,import.meta.url),new URL(name,output));
// OC-10a part 3b: the photo model's render script, read by src/photo-model-render.ts beside its compiled file.
const photoModel = new URL('../dist/photo-model/', import.meta.url);
await mkdir(photoModel,{recursive:true});
await copyFile(new URL('../src/photo-model/render.py',import.meta.url),new URL('render.py',photoModel));
// The shared Cycles device helper the worker puts in front of its render scripts (src/blender/gpu.ts reads it at run time).
const blender = new URL('../dist/blender/', import.meta.url);
await mkdir(blender,{recursive:true});
await copyFile(new URL('../src/blender/keyif_blender_gpu.py',import.meta.url),new URL('keyif_blender_gpu.py',blender));
