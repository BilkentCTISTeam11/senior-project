import { describe,it,expect } from 'vitest';
import { analysisReportSchema, parseReport, renderManifestSchema, VIEWS } from './contracts.js';
import { selectStrategy, assertRepairQuality } from './heuristic.js';
import { gltfToBlender, VIEW_DIRECTIONS } from './render.js';
import type { AnalysisReport } from './contracts.js';
import { vi } from 'vitest';
vi.mock('../config.js',()=>({config:{BLENDER_MODE:'off'}}));
const report = ():AnalysisReport => ({schemaVersion:1,inputHash:'a'.repeat(64),units:'m',bounds:{min:[-0.5,0,-0.5],max:[0.5,1,0.5],width:1,depth:1,height:1},meshCount:1,componentCount:1,triangleCount:12,surfaceArea:6,boundaryEdgeCount:4,nonManifoldEdgeCount:0,branchedBoundaryCount:0,loops:[],omittedLoopCount:0,baseCoverage:null,openBase:false,symmetry:{x:{score:null,matchedFraction:null,missingSide:null,missingAreaFraction:null},z:{score:null,matchedFraction:null,missingSide:null,missingAreaFraction:null},bestPlane:null},safetyLimitsHit:false,selector:'heuristic-v1',strategy:{strategy:'none'},operations:[],skipReasons:[]});
const loop = (base=true) => ({id:'1',componentId:0,vertexCount:4,perimeter:4,area:base?1:0.001,diameter:base?1:0.05,centroid:[0,0,0] as [number,number,number],planeResidual:0.002,baseCandidate:base,simple:true});
describe('conservative deterministic selector',()=>{
 it('keeps no-op objects unchanged',()=>expect(selectStrategy(report()).strategy.strategy).toBe('none'));
 it('caps independent foot loops without joining components',()=>{const r=report();r.loops=[loop(),{...loop(),id:'2',componentId:1}];r.componentCount=2;expect(selectStrategy(r).operations).toEqual(['cap_base']);});
 it('accepts exact base residual and rejects beyond it',()=>{const r=report();r.loops=[loop()];expect(selectStrategy(r).strategy.strategy).toBe('cap_base');r.loops[0]!.planeResidual=0.002001;expect(selectStrategy(r).strategy.strategy).toBe('none');});
 it('fills only small holes within area and diameter budgets',()=>{const r=report();r.loops=[loop(false)];expect(selectStrategy(r).strategy.strategy).toBe('fill_holes');r.loops[0]!.diameter=0.050001;expect(selectStrategy(r).strategy.strategy).toBe('none');r.loops[0]= {...loop(false),area:0.300001};expect(selectStrategy(r).strategy.strategy).toBe('none');});
 it.each(['x','z'] as const)('selects reliable missing %s patch at exact thresholds',plane=>{const r=report();r.symmetry[plane]={score:0.95,matchedFraction:0.9,missingSide:'positive',missingAreaFraction:0.15};expect(selectStrategy(r).operations).toEqual([`mirror_${plane}`]);r.symmetry[plane].score=0.94999;expect(selectStrategy(r).strategy.strategy).toBe('none');});
 it('ties on X, then orders mirror/hole/base',()=>{const r=report();r.symmetry.x=r.symmetry.z={score:0.95,matchedFraction:0.9,missingSide:'positive',missingAreaFraction:0.15};r.loops=[loop(),{...loop(false),id:'2'}];expect(selectStrategy(r).operations).toEqual(['mirror_x','fill_holes','cap_base']);expect(selectStrategy(r).strategy.strategy).toBe('combo');});
 it('complete symmetry does not imply missing geometry',()=>{const r=report();r.symmetry.x={score:1,matchedFraction:1,missingSide:null,missingAreaFraction:0};expect(selectStrategy(r).strategy.strategy).toBe('none');});
 it.each(['safetyLimitsHit','omittedLoopCount','nonManifoldEdgeCount','branchedBoundaryCount'] as const)('rejects %s',key=>{const r=report();r.loops=[loop()];Object.assign(r,{[key]:key==='safetyLimitsHit'?true:1});expect(selectStrategy(r).strategy.strategy).toBe('none');});
 it('rejects non-simple loops and oversized analysis',()=>{const r=report();r.loops=[{...loop(),simple:false}];expect(selectStrategy(r).strategy.strategy).toBe('none');r.triangleCount=500001;expect(selectStrategy(r).strategy.strategy).toBe('none');});
 it('rejects worsening topology and excessive changed bounds',()=>{const r=report();expect(()=>assertRepairQuality(r,{...r,boundaryEdgeCount:5})).toThrow('TOPOLOGY');expect(()=>assertRepairQuality(r,{...r,bounds:{...r.bounds,width:1.021}})).toThrow('BOUNDS');});
});
describe('post-repair quality gate',()=>{
 const before=():AnalysisReport=>({...report(),loops:[loop()],boundaryEdgeCount:4});
 const repaired=(over:Partial<AnalysisReport>={}):AnalysisReport=>({...before(),boundaryEdgeCount:0,loops:[],triangleCount:14,surfaceArea:6.2,...over});
 it('accepts a measurable improvement that keeps the source surface',()=>{expect(()=>assertRepairQuality(before(),repaired())).not.toThrow();});
 it.each([
  ['an identical re-analysis',()=>({...before()})],
  ['no change in boundary edges, loops or length',()=>repaired({boundaryEdgeCount:4,loops:[loop()]})],
 ])('rejects %s as NO_IMPROVEMENT',(_n,after)=>{expect(()=>assertRepairQuality(before(),after())).toThrow(expect.objectContaining({code:'NO_IMPROVEMENT'}));});
 it('accepts a shorter boundary even when the edge count is unchanged',()=>{expect(()=>assertRepairQuality(before(),repaired({boundaryEdgeCount:4,loops:[{...loop(),perimeter:3}]}))).not.toThrow();});
 it('accepts fewer loops',()=>{const b=before();b.loops=[loop(),{...loop(),id:'2',componentId:1}];expect(()=>assertRepairQuality(b,repaired({boundaryEdgeCount:4,loops:[loop()]}))).not.toThrow();});
 it('rejects dropped triangles, shrunk surface, extra components and new non-manifold edges',()=>{
  expect(()=>assertRepairQuality(before(),repaired({triangleCount:11}))).toThrow(expect.objectContaining({code:'REPAIR_SOURCE_CHANGED'}));
  expect(()=>assertRepairQuality(before(),repaired({surfaceArea:5.9}))).toThrow(expect.objectContaining({code:'REPAIR_SOURCE_CHANGED'}));
  expect(()=>assertRepairQuality(before(),repaired({componentCount:2}))).toThrow(expect.objectContaining({code:'REPAIR_TOPOLOGY_WORSENED'}));
  expect(()=>assertRepairQuality(before(),repaired({nonManifoldEdgeCount:1}))).toThrow(expect.objectContaining({code:'REPAIR_TOPOLOGY_WORSENED'}));
 });
});
describe('strict external contracts',()=>{
 it('rejects unknown fields, strategies, non-finite geometry and oversized JSON',()=>{expect(()=>analysisReportSchema.parse({...report(),unknown:1})).toThrow();expect(()=>analysisReportSchema.parse({...report(),surfaceArea:Infinity})).toThrow();expect(()=>analysisReportSchema.parse({...report(),strategy:{strategy:'execute'}})).toThrow();expect(()=>parseReport(Buffer.alloc(2*1024*1024+1),analysisReportSchema)).toThrow('2 MiB');});
 it('maps base and mirror planes and distinguishes all six views',()=>{expect(gltfToBlender([1,2,3])).toEqual([1,-3,2]);expect(gltfToBlender(VIEW_DIRECTIONS.front)).toEqual([0,1,0]);expect(gltfToBlender(VIEW_DIRECTIONS.top)).toEqual([0,-0,1]);expect(new Set(Object.values(VIEW_DIRECTIONS).map(v=>v.join(','))).size).toBe(6);});
 it('rejects flipped manifest ordering',()=>{const r=report();const manifest={schemaVersion:1,assetId:'a',inputHash:r.inputHash,phase:'before',cameraRevision:'gltf-six-v1',bounds:r.bounds,entries:VIEWS.map(view=>({view,objectKey:view,sha256:r.inputHash,width:256,height:256,contentType:'image/png'}))};expect(renderManifestSchema.safeParse(manifest).success).toBe(true);manifest.entries.reverse();expect(renderManifestSchema.safeParse(manifest).success).toBe(false);});
});
