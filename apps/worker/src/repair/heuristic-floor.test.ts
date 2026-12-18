/** OC-11 floor removal: the decision on measured evidence, the exclusive selection and the child's gate (no Blender). */
import { describe, expect, it } from 'vitest';
import { analysisReportV2Schema, repairMetricsV2Schema, type AnalysisReportV2, type FusedFloor } from './contracts.js';
import { assertFloorRemoval, assertRepairQualityV2, detectFusedFloor, RepairQualityError, selectStrategyV2 } from './heuristic.js';

const plane = { score: null, matchedFraction: null, missingSide: null, missingAreaFraction: null };
type Layer = NonNullable<FusedFloor['layer']>;
/** The layer measured under the owner's cantilever chair of 2026-11-16 (rounded). */
const chairLayer = (over: Partial<Layer> = {}): Layer => ({
  top: 0.0234, cut: 0.0258, cells: 10998, area: 0.275, coreArea: 0.2068, topSpread: 0.0023, tilt: 0.2,
  underside: { p10: 0.0081, p50: 0.0129, p90: 0.0179 }, thickness: 0.0106, supportCells: 515, supportArea: 0.0129, strayLowCells: 0,
  colour: { layer: [0.277, 0.238, 0.212], rest: [0.195, 0.019, 0.023], contrast: 0.3 },
  supportBottom: { p10: 0.0132, p50: 0.0197 }, supportHeight: 0.0221, cutSection: 0.033, ...over,
});
/** A projection profile whose every level holds these areas (the gate reads one level). */
const profile = (top: number, front: number, side: number): NonNullable<FusedFloor['profile']> =>
  ({ step: 0.001, top: Array(70).fill(top), front: Array(70).fill(front), side: Array(70).fill(side) });
const chairFloor = (layer: Partial<Layer> | null = {}, over: Partial<FusedFloor> = {}): FusedFloor => ({
  measured: true, reason: null, cell: 0.005, lowest: 0, footprintArea: 0.4156,
  layer: layer === null ? null : chairLayer(layer),
  above: layer === null ? null : { level: 0.036, top: 0.3423, front: 0.2819, side: 0.1272, width: 0.614, depth: 0.6752 },
  profile: profile(0.3502, 0.2955, 0.143), flatBottom: { area: 0.0861, width: 0.195 }, ...over,
});
/** The chair's root: closed, 25 000 triangles, 0.615 × 0.884 × 0.676 m, declared 0.60 × 0.87 × 0.75 m; v2 found no opening. */
/** `null`: the analysis was not asked to measure the floor (no key). */
const root = (floor: FusedFloor | null = chairFloor(), over: Partial<AnalysisReportV2> = {}): AnalysisReportV2 => ({
  schemaVersion: 2, inputHash: 'a'.repeat(64), units: 'm',
  bounds: { min: [-0.3076, 0, -0.3378], max: [0.3076, 0.8836, 0.3378], width: 0.6151, height: 0.8836, depth: 0.6756 },
  meshCount: 1, componentCount: 1, triangleCount: 25000, surfaceArea: 1.9211, boundaryEdgeCount: 0, nonManifoldEdgeCount: 0, branchedBoundaryCount: 0,
  loops: [], omittedLoopCount: 0, baseCoverage: null, openBase: false, symmetry: { x: plane, z: plane, bestPlane: null },
  safetyLimitsHit: false, selector: 'heuristic-v2', strategy: { strategy: 'none' }, operations: [], skipReasons: [],
  declared: { width: 0.6, depth: 0.75, height: 0.87 },
  alignment: { yaw: 0, fit: 0.9, runnerUpGap: 0.1, width: 0.6151, depth: 0.6756, uncertain: false, opening: false, rivalOpening: false },
  openBack: null, unsupported: [], ...(floor ? { fusedFloor: floor } : {}), ...over,
});
/**
 * The child as measured after the removal with the rounded closure: the runners' rounded undersides 13.0 mm above the
 * root's lowest point (their own undersides were seen at 13.2 / 19.7 mm), 3 cm² of level faces left, none wider than 15 mm.
 */
const child = (over: Partial<AnalysisReportV2> = {}, floor: Partial<FusedFloor> = {}): AnalysisReportV2 => root(chairFloor({
  top: 0.0185, cut: 0.0195, cells: 327, area: 0.0082, coreArea: 0, supportCells: 5, supportArea: 0.0001,
}, { profile: profile(0.3423, 0.2819, 0.1272), flatBottom: { area: 0.0031, width: 0.015 }, ...floor }), {
  bounds: { min: [-0.3076, 0, -0.3378], max: [0.3076, 0.8706, 0.3378], width: 0.6151, height: 0.8706, depth: 0.6756 },
  triangleCount: 30442, surfaceArea: 1.3767, ...over,
});
const selectedRoot = () => selectStrategyV2(root());

describe('OC-11 fused floor decision', () => {
  it('takes the owner\'s chair layer for a fused floor', () => {
    expect(detectFusedFloor(root())).toEqual({ detected: true, reasons: [] });
  });
  // 2026-11-26, the owner's partial scan: the capture box cut the floor at its front edge, two loops 1 cm up, 30 open edges.
  it('takes an open model whose open edges all lie below the cut (the capture box\'s slit in the floor)', () => {
    expect(detectFusedFloor(root(chairFloor({}, { openEdges: 30, openTop: 0.011 }), { boundaryEdgeCount: 30 }))).toEqual({ detected: true, reasons: [] });
  });
  it.each([
    ['an open edge above the cut', chairFloor({}, { openEdges: 30, openTop: 0.04 })],
    ['an open edge at the cut', chairFloor({}, { openEdges: 30, openTop: 0.0258 })],
    ['a report made before the open edges were measured', chairFloor({})],
  ])('keeps an open model with %s', (_name, floor) => {
    expect(detectFusedFloor(root(floor, { boundaryEdgeCount: 30 })).reasons).toContain('FLOOR_OPEN_MESH');
  });
  it('never takes a non-manifold model', () => {
    expect(detectFusedFloor(root(chairFloor({}, { openEdges: 0, openTop: null }), { nonManifoldEdgeCount: 2 })).reasons).toContain('FLOOR_OPEN_MESH');
  });
  it.each([
    ['nothing measured (flag off)', root(null), 'FLOOR_NOT_MEASURED'],
    ['an open mesh', root(chairFloor(null, { measured: false, reason: 'FLOOR_OPEN_MESH', profile: null, flatBottom: null })), 'FLOOR_OPEN_MESH'],
    // A plinth cabinet or a sofa: the first solid interval runs on up, so no column is a thin layer with air above.
    ['a plinth or a flat-bottomed sofa: no layer', root(chairFloor(null, { reason: 'FLOOR_NO_LAYER' })), 'FLOOR_NO_LAYER'],
    // A rug is the product: the layer is everything there is.
    ['a rug', root(chairFloor({ top: 0.012, cut: 0.013, area: 1.9, coreArea: 1.7, underside: { p10: 0, p50: 0.001, p90: 0.003 } }, { footprintArea: 2 }),
      { bounds: { min: [-1, 0, -0.5], max: [1, 0.013, 0.5], width: 2, height: 0.013, depth: 1 } }), 'FLOOR_NOTHING_ABOVE'],
    // A table's base plate: made, so it stands flat on the floor.
    ['a base plate standing flat', root(chairFloor({ underside: { p10: 0, p50: 0.0005, p90: 0.002 } })), 'FLOOR_FLAT_UNDERSIDE'],
    ['strips only (the runners of a sled)', root(chairFloor({ area: 0.035, coreArea: 0 })), 'FLOOR_SMALL'],
    ['a strip-shaped layer of enough area', root(chairFloor({ coreArea: 0.004 })), 'FLOOR_NOT_A_SHEET'],
    ['a layer too high', root(chairFloor({ top: 0.08, cut: 0.082 })), 'FLOOR_NOT_LOW'],
    ['a rough top', root(chairFloor({ topSpread: 0.009 })), 'FLOOR_NOT_FLAT'],
    ['a tilted top', root(chairFloor({ tilt: 3 })), 'FLOOR_NOT_FLAT'],
    ['no supports in it', root(chairFloor({ supportCells: 0, supportArea: 0 })), 'FLOOR_NO_SUPPORTS'],
    ['another contact the cut would trim', root(chairFloor({ strayLowCells: 14 })), 'FLOOR_OTHER_CONTACT'],
  ])('keeps %s', (_name, report, reason) => {
    const decision = detectFusedFloor(report);
    expect(decision.detected).toBe(false);
    expect(decision.reasons).toContain(reason);
  });
  it('colour contrast is recorded but never decides', () => {
    expect(detectFusedFloor(root(chairFloor({ colour: null }))).detected).toBe(true);
    expect(detectFusedFloor(root(chairFloor({ colour: { layer: [0.5, 0.5, 0.5], rest: [0.5, 0.5, 0.5], contrast: 0 } }))).detected).toBe(true);
  });
});

describe('OC-11 selection', () => {
  it('a detected floor selects remove_floor alone', () => {
    expect(selectedRoot()).toMatchObject({ operations: ['remove_floor'], strategy: { strategy: 'remove_floor' } });
  });
  it('remove_floor is exclusive even where another operation would apply', () => {
    const flat = { id: '1', componentId: 0, vertexCount: 4, perimeter: 0.1, area: 0.0005, diameter: 0.03, centroid: [0, 0.5, 0] as [number, number, number], planeResidual: 0.0005, baseCandidate: false, simple: true };
    expect(selectStrategyV2(root(chairFloor(), { loops: [flat] })).operations).toEqual(['remove_floor']);
  });
  it('without the measurement (the flag off) the v2 selection is unchanged', () => {
    const report = root(null);
    expect(report).not.toHaveProperty('fusedFloor');
    expect(selectStrategyV2(report)).toMatchObject({ operations: [], strategy: { strategy: 'none' }, skipReasons: [] });
  });
  it('a kept layer is named in the skip reasons', () => {
    expect(selectStrategyV2(root(chairFloor({ strayLowCells: 3 }))).skipReasons).toEqual([
      { code: 'FLOOR_KEPT', message: 'The bottom layer is not taken for a fused floor: FLOOR_OTHER_CONTACT.' }]);
  });
  it('unsafe topology still stops before the floor', () => {
    expect(selectStrategyV2(root(chairFloor(), { nonManifoldEdgeCount: 2 })).operations).toEqual([]);
  });
  it('old v2 reports without the key still parse, and the metrics carry the floor only when it ran', () => {
    expect(() => analysisReportV2Schema.parse(root(null))).not.toThrow();
    expect(() => analysisReportV2Schema.parse({ ...root(), fusedFloor: { ...chairFloor(), extra: 1 } })).toThrow();
    expect(repairMetricsV2Schema.parse({ schemaVersion: 2, operations: ['remove_floor'], newFaceCount: 647, yaw: 0, warnings: [],
      floor: { cut: 0.0258, lowest: 0.013, removedFaceCount: 2474, debrisComponents: 3, capLoops: 2, roundLoops: 1, flatLoops: 1,
        fittedPoints: 1888, medianRadius: 0.0127 } }).floor?.roundLoops).toBe(1);
  });
});

describe('OC-11 gate of a remove_floor child', () => {
  it('accepts the measured chair, through the v2 entry point', () => {
    expect(() => assertRepairQualityV2(selectedRoot(), child())).not.toThrow();
  });
  const rejects = (after: AnalysisReportV2, code: string, before = selectedRoot()) => {
    try { assertFloorRemoval(before, after); } catch (err) {
      expect(err).toBeInstanceOf(RepairQualityError);
      expect((err as RepairQualityError).code).toBe(code);
      return;
    }
    throw new Error('the gate accepted the child');
  };
  it('the root must hold a detected floor', () => rejects(child(), 'REPAIR_SOURCE_CHANGED', { ...selectedRoot(), fusedFloor: chairFloor({ strayLowCells: 2 }) }));
  it('the child must be measured', () => {
    const { fusedFloor: _measured, ...unmeasured } = child();
    rejects(unmeasured, 'FLOOR_NOT_REMOVED');
  });
  it('no floor may be found in the child', () => rejects(child({}, { layer: chairLayer() }), 'FLOOR_NOT_REMOVED'));
  it('watertight if the root was', () => rejects(child({ boundaryEdgeCount: 12 }), 'REPAIR_TOPOLOGY_WORSENED'));
  it('an open root whose open edges lay below the cut: the child is closed, or rejected', () => {
    const open = { ...selectStrategyV2(root(chairFloor({}, { openEdges: 30, openTop: 0.011 }), { boundaryEdgeCount: 30 })) };
    expect(open.operations).toEqual(['remove_floor']);
    expect(() => assertFloorRemoval(open, child())).not.toThrow();
    rejects(child({ boundaryEdgeCount: 6 }), 'FLOOR_NOT_REMOVED', open);
  });
  it('no new non-manifold edge', () => rejects(child({ nonManifoldEdgeCount: 1 }), 'REPAIR_TOPOLOGY_WORSENED'));
  it('no more pieces', () => rejects(child({ componentCount: 2 }), 'REPAIR_TOPOLOGY_WORSENED'));
  it('nothing added', () => rejects(child({ surfaceArea: 1.95 }), 'REPAIR_SOURCE_CHANGED'));
  it('no more taken than the layer holds', () => rejects(child({ surfaceArea: 1.1 }), 'REPAIR_SOURCE_CHANGED'));
  it('a closure left at the cut (flat, the tubes trimmed) is refused', () => {
    // Root height less the cut: the model would stand on the cut at 25.8 mm, not on the tubes' undersides.
    rejects(child({ bounds: { ...child().bounds, height: 0.8836 - 0.0258 } }), 'FLOOR_NOT_REMOVED');
  });
  it('the closure stops at the supports\' own undersides', () => {
    rejects(child({ bounds: { ...child().bounds, height: 0.8836 - 0.005 } }), 'REPAIR_BOUNDS_CHANGED');
  });
  it('no level strip wider than a tube, and little level surface at all', () => {
    rejects(child({}, { flatBottom: { area: 0.0031, width: 0.025 } }), 'FLOOR_NOT_REMOVED');
    rejects(child({}, { flatBottom: { area: 0.012, width: 0.015 } }), 'FLOOR_NOT_REMOVED');
  });
  it('a root whose supports were not measured is not a removal the gate can check', () => {
    rejects(child(), 'REPAIR_SOURCE_CHANGED', { ...selectedRoot(), fusedFloor: chairFloor({ supportBottom: null }) });
  });
  it('the footprint does not grow', () => rejects(child({ bounds: { ...child().bounds, width: 0.63 } }), 'REPAIR_BOUNDS_CHANGED'));
  it('the footprint keeps what stands above the floor', () => rejects(child({ bounds: { ...child().bounds, depth: 0.6 } }), 'REPAIR_PART_LOST'));
  it.each(['top', 'front', 'side'] as const)('the %s projection above the floor is kept', (view) => {
    const now = child().fusedFloor!.profile!;
    const scaled = (factor: number) => ({ ...now, [view]: now[view].map((area) => area * factor) });
    rejects(child({}, { profile: scaled(0.95) }), 'REPAIR_PART_LOST');
    rejects(child({}, { profile: scaled(1.05) }), 'REPAIR_PART_LOST');
  });
  it('a dimension over 1.10 × declared passes when the root was already over (the removal made it no worse)', () => {
    const tallRoot = { ...selectedRoot(), bounds: { ...selectedRoot().bounds, height: 1.0058 } };
    expect(() => assertFloorRemoval(tallRoot, child({ bounds: { ...child().bounds, height: 1.0058 - 0.013 } }))).not.toThrow();
  });
  it('the v2 rules of the other operations are untouched by the branch', () => {
    const before = selectStrategyV2(root(null));
    expect(() => assertRepairQualityV2(before, before)).toThrow('NO_IMPROVEMENT');
  });
});
