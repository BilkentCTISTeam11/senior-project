import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { footprintCorners, footprintOf, placedItemRotationY, pointInPolygon, polygonDistance } from '@keyif/scene-engine';
import { RelationsOutput } from '../../src/ai/propose/stages/relations';
import type { AiRequest } from '../../src/ai/ai.types';
import { loadScenes, REPO } from './scenes';
import { runScene, type BenchResult } from './run';
import { svg } from './render';
type Intent = 'tv' | 'conversation';
type Row = { alias: string; category: string; sizeM: number[] };
export function answer(request: AiRequest<unknown>, intent: Intent) {
  const block = request.messages[0]!.content[0]!;
  if (block.type !== 'text') throw new Error('missing trusted input');
  const items = (JSON.parse(block.text) as { items: Row[] }).items;
  const category = (name: string) => items.find(i => i.category === name)?.alias;
  const sofas = items.filter(i => i.category === 'kanepe').sort((a,b) => b.sizeM[0]! * b.sizeM[1]! - a.sizeM[0]! * a.sizeM[1]!);
  const main = sofas[0]?.alias, other = sofas[1]?.alias, arm = category('berjer'), tv = category('tv-unitesi'), coffee = category('sehpa');
  const seats = [main, other, arm].filter((x): x is string => !!x);
  const relations = items.map(i => {
    if (i.alias === tv) return {item:i.alias, against:{wallIndex:0}};
    if (i.category === 'televizyon' && tv) return {item:i.alias,onSurface:tv};
    if (i.alias === main && tv) return {item:i.alias, facing: intent === 'conversation' && (other ?? arm) ? (other ?? arm) : tv};
    if (i.alias === other && main) return intent === 'conversation' ? {item:i.alias,facing:main} : {item:i.alias,beside:{itemId:main,side:'right',gapM:0.3},...(tv?{facing:tv}:{})};
    if (i.alias === arm && coffee) return {item:i.alias,facing:coffee};
    if (i.alias === coffee && main) return {item:i.alias,facing:main};
    if (i.category === 'hali' && seats.length) return {item:i.alias,under:[...seats,...(coffee?[coffee]:[])]};
    return {item:i.alias};
  });
  return RelationsOutput.parse({relations});
}
const angle = (a:number) => Math.abs(Math.atan2(Math.sin(a),Math.cos(a))) * 180 / Math.PI;
export function metrics(r: BenchResult) {
  const products = new Map(r.products), items = r.finalScene.items, polygon = r.room.floorPolygon;
  const category = (id:string) => products.get(id)?.categorySlug;
  const seats = items.filter(i => ['kanepe','koltuk','berjer'].includes(category(i.productId) ?? ''));
  const main = seats.filter(i => category(i.productId)==='kanepe').sort((a,b)=>{const x=products.get(a.productId)!,y=products.get(b.productId)!;return y.width*y.depth-x.width*x.depth})[0];
  const tv=items.find(i=>category(i.productId)==='tv-unitesi'), coffee=items.find(i=>category(i.productId)==='sehpa'), rug=items.find(i=>category(i.productId)==='hali');
  const shape=(i:typeof items[number])=>footprintCorners(footprintOf(i,products.get(i.productId)!,polygon));
  const toward=(a:typeof items[number],b:typeof items[number])=>angle(Math.atan2(b.position.x-a.position.x,b.position.z-a.position.z)-placedItemRotationY(a,polygon));
  const centre=seats.length ? {x:seats.reduce((s,i)=>s+i.position.x,0)/seats.length,z:seats.reduce((s,i)=>s+i.position.z,0)/seats.length}:null;
  const rugPolygon=rug?shape(rug):null;
  return {mainTv:main&&tv?{seatId:main.id,tvId:tv.id,gapM:polygonDistance(shape(main),shape(tv)),angleDeg:toward(main,tv)}:null,
    seatPairs:seats.flatMap((a,n)=>seats.slice(n+1).map(b=>({a:a.id,b:b.id,aAngleDeg:toward(a,b),bAngleDeg:toward(b,a)}))),
    coffeeGaps:coffee?seats.map(s=>({seatId:s.id,gapM:polygonDistance(shape(s),shape(coffee))})):[],
    coffeeGroupOffsetM:coffee&&centre?Math.hypot(coffee.position.x-centre.x,coffee.position.z-centre.z):null,
    frontLegCoverage:rugPolygon?seats.map(s=>{const d=products.get(s.productId)!,rot=placedItemRotationY(s,polygon);const points=[-1,1].map(sign=>[s.position.x+Math.sin(rot)*d.depth*.45+Math.cos(rot)*d.width*.4*sign,s.position.z+Math.cos(rot)*d.depth*.45-Math.sin(rot)*d.width*.4*sign] as [number,number]);return {seatId:s.id,covered:points.filter(p=>pointInPolygon(p,rugPolygon)).length,total:2};}):null,
    pathWidthM:r.measurements.metrics.walkwayWidthM, rotations:items.map(i=>({itemId:i.id,rotation:i.rotationY,orthogonal:angle(i.rotationY-Math.round(i.rotationY/(Math.PI/2))*Math.PI/2)<.01})),unplaced:r.unplaced,movement:r.measurements.metrics.movement};
}
async function main(){
  const base=loadScenes().filter(s=>['a-owner','a-wide','a-narrow'].includes(s.id));
  const rows: {room:string;intent:Intent;result:BenchResult;metrics:ReturnType<typeof metrics>}[]=[];
  for(const scene of base) for(const intent of ['tv','conversation'] as const){
    const s={...scene,id:`${scene.id}-${intent}`,script:`D2 designer scripted ${intent}`};
    const result=await runScene(s,true,(request)=>answer(request,intent));
    rows.push({room:scene.id,intent,result,metrics:metrics(result)});
    process.stdout.write(`${s.id}: ${result.completed?'complete':result.failure}, unplaced=${result.unplaced.length}\n`);
  }
  const dir=resolve(REPO,'out/placement-bench/d2-paired-intent');mkdirSync(dir,{recursive:true});
  writeFileSync(resolve(dir,'results.json'),JSON.stringify({mode:'offline scripted A5; PLACE_ONLY',rooms:rows},null,2));
  writeFileSync(resolve(dir,'fixtures.json'),JSON.stringify(rows.map(r=>({room:r.room,intent:r.intent,roomGeometry:r.result.room,inventory:r.result.inputScene.items,scriptedA5:r.result.trace.stages.filter(s=>s.feature==='relations')})),null,2));
  const escape=(s:string)=>s.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!));
  const html=`<!doctype html><html><meta charset="utf-8"><title>D2 paired intent</title><style>body{font:14px system-ui;background:#f5f5ef;margin:2em}section{display:flex;gap:1em}article{flex:1;background:white;padding:1em}svg{width:100%;height:480px}pre{white-space:pre-wrap}</style><h1>Paired intent: real pipeline, scripted relations</h1>${base.map(scene=>`<h2>${scene.id}</h2><section>${rows.filter(r=>r.room===scene.id).map((r,n)=>`<article><h3>${r.intent}</h3>${svg(r.result,r.result.finalScene,`${scene.id}-${n}`)}<details><summary>Scripted A5, metrics and trace</summary><pre>${escape(JSON.stringify({stages:r.result.trace.stages,metrics:r.metrics,unplaced:r.result.unplaced},null,2))}</pre></details></article>`).join('')}</section>`).join('')}</html>`;
  writeFileSync(resolve(dir,'index.html'),html);
}
if (require.main === module) main().catch(e=>{console.error(e);process.exitCode=1});
