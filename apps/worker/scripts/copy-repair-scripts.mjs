import { URL } from 'node:url';
import { copyFile, mkdir } from 'node:fs/promises';
const output = new URL('../dist/repair/', import.meta.url);
await mkdir(output,{recursive:true});
for (const name of ['analyse.py','repair.py','render.py']) await copyFile(new URL(`../src/repair/${name}`,import.meta.url),new URL(name,output));
