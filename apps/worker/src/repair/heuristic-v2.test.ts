import { describe, expect, it } from 'vitest';
import { analysisReportSchema, analysisReportV2Schema, repairMetricsSchema, repairMetricsV2Schema, type AnalysisReportV2 } from './contracts.js';
import { assertRepairQualityV2, selectStrategy, selectStrategyV2 } from './heuristic.js';

const plane = { score: null, matchedFraction: null, missingSide: null, missingAreaFraction: null };
const loop = (id: string, over: Partial<AnalysisReportV2['loops'][number]> = {}): AnalysisReportV2['loops'][number] => ({
  id, componentId: 0, vertexCount: 37, perimeter: 6.3, area: 2.3, diameter: 2.3, centroid: [0, 0.95, -0.2], planeResidual: 0.26, baseCandidate: false, simple: false, ...over,
});
/** A wardrobe scan of 1.29 x 0.51 x 1.91 m, turned a quarter, with its back open. */
const scan = (over: Partial<AnalysisReportV2> = {}): AnalysisReportV2 => ({
  schemaVersion: 2, inputHash: 'a'.repeat(64), units: 'm',
  bounds: { min: [-0.26, 0, -0.64], max: [0.26, 1.91, 0.64], width: 0.52, depth: 1.28, height: 1.91 },
  meshCount: 1, componentCount: 1, triangleCount: 22000, surfaceArea: 8, boundaryEdgeCount: 51, nonManifoldEdgeCount: 0, branchedBoundaryCount: 0,
  loops: [loop('1')], omittedLoopCount: 0, baseCoverage: null, openBase: false,
  symmetry: { x: plane, z: plane, bestPlane: null }, safetyLimitsHit: false, selector: 'heuristic-v2', strategy: { strategy: 'none' }, operations: [], skipReasons: [],
  declared: { width: 1.29, depth: 0.51, height: 1.91 },
  alignment: { yaw: -Math.PI / 2, fit: 0.97, runnerUpGap: 1, width: 1.28, depth: 0.52, uncertain: false, opening: true, rivalOpening: false },
  openBack: { area: 2.31, projectedArea: 2.31, perimeter: 6.3, maxGap: 0.32, vertexCount: 37 },
  unsupported: [],
  ...over,
});
/** The same scan after the repair: turned to +Z, its back closed. */
const repaired = (over: Partial<AnalysisReportV2> = {}): AnalysisReportV2 => scan({
  bounds: { min: [-0.64, 0, -0.26], max: [0.64, 1.91, 0.26], width: 1.28, depth: 0.52, height: 1.91 },
  triangleCount: 22103, surfaceArea: 10.9, boundaryEdgeCount: 14, loops: [loop('2', { vertexCount: 14, perimeter: 0.75, area: 0.03, diameter: 0.3 })],
  alignment: { yaw: 0, fit: 0.97, runnerUpGap: 0.4, width: 1.28, depth: 0.52, uncertain: false, opening: false, rivalOpening: false }, openBack: null,
  ...over,
});
const selected = () => selectStrategyV2(scan());

describe('OC-07 v2 strategy', () => {
  it('closes the open back of a scan it can turn to the declared footprint', () => {
    expect(selected()).toMatchObject({ operations: ['cap_back'], strategy: { strategy: 'cap_back' }, skipReasons: [] });
  });

  it('adds the v1 rules that do not depend on the turn, in a fixed order', () => {
    const flat = { planeResidual: 0.001, simple: true, vertexCount: 4 };
    const report = scan({ loops: [loop('1'), loop('2', { ...flat, baseCandidate: true, area: 0.2, diameter: 0.6 }), loop('3', { ...flat, area: 0.001, diameter: 0.04 })] });
    expect(selectStrategyV2(report)).toMatchObject({ operations: ['cap_back', 'fill_holes', 'cap_base'], strategy: { strategy: 'combo' } });
  });

  it('does not close a back it cannot place', () => {
    const uncertain = selectStrategyV2(scan({ alignment: { ...scan().alignment!, uncertain: true } }));
    expect(uncertain.operations).toEqual([]);
    expect(uncertain.skipReasons.map((reason) => reason.code)).toEqual(['ALIGNMENT_UNCERTAIN']);
    expect(selectStrategyV2(scan({ openBack: null })).operations).toEqual([]);
    expect(selectStrategyV2(scan({ alignment: null, openBack: null })).operations).toEqual([]);
  });

  it('says which large openings it leaves alone', () => {
    const report = selectStrategyV2(scan({ unsupported: [{ facing: 'top', area: 0.66 }] }));
    expect(report.operations).toEqual(['cap_back']);
    expect(report.skipReasons).toEqual([{ code: 'OPEN_FACE_UNSUPPORTED', message: 'Large openings are left as they are: top 0.66 m².' }]);
  });

  it.each([{ safetyLimitsHit: true }, { omittedLoopCount: 1 }, { nonManifoldEdgeCount: 1 }, { branchedBoundaryCount: 1 }, { triangleCount: 500_001 }])('refuses unsafe topology: %o', (over) => {
    const report = selectStrategyV2(scan(over));
    expect(report.operations).toEqual([]);
    expect(report.skipReasons.map((reason) => reason.code)).toEqual(['UNSAFE_TOPOLOGY']);
  });

  it('keeps the two versions apart', () => {
    expect(() => analysisReportSchema.parse(scan())).toThrow();
    expect(() => selectStrategy(scan() as never)).toThrow();
    const { declared: _declared, alignment: _alignment, openBack: _openBack, unsupported: _unsupported, ...rest } = scan();
    const v1 = { ...rest, schemaVersion: 1, selector: 'heuristic-v1' };
    expect(analysisReportSchema.parse(v1).schemaVersion).toBe(1);
    expect(() => analysisReportV2Schema.parse(v1)).toThrow();
    expect(() => repairMetricsSchema.parse({ schemaVersion: 1, operations: ['cap_back'], newFaceCount: 3, warnings: [] })).toThrow();
    expect(repairMetricsV2Schema.parse({ schemaVersion: 2, operations: ['cap_back'], newFaceCount: 3, yaw: -1.5, warnings: [] }).operations).toEqual(['cap_back']);
  });
});

describe('OC-07 v2 gate', () => {
  const code = (after: AnalysisReportV2, before = selected()) => {
    try { assertRepairQualityV2(before, after); return null; } catch (error) { return (error as { code?: string }).code ?? String(error); }
  };

  it('accepts a model that faces +Z, fits the declared box and has less open boundary', () => {
    expect(code(repaired())).toBeNull();
  });

  it('rejects a model that is still turned, or whose alignment is unknown', () => {
    expect(code(repaired({ alignment: { ...repaired().alignment!, yaw: (5 * Math.PI) / 180 } }))).toBe('REPAIR_BOUNDS_CHANGED');
    expect(code(repaired({ alignment: null }))).toBe('REPAIR_BOUNDS_CHANGED');
    // A half turn of a closed box is the same box.
    expect(code(repaired({ alignment: { ...repaired().alignment!, yaw: Math.PI } }))).toBeNull();
  });

  it('rejects a model larger than the declared box allows, or further from it than the scan was', () => {
    const deep = (depth: number) => repaired({ bounds: { ...repaired().bounds, depth } });
    // The scan was 2 % over the declared depth of 0.51 m: two points more are tolerated, not seven.
    expect(code(deep(0.53))).toBeNull();
    expect(code(deep(0.548))).toBe('REPAIR_BOUNDS_CHANGED');
    // Beyond 1.1 x declared nothing is accepted, whatever the scan was.
    expect(code(deep(0.57), selectStrategyV2(scan({ alignment: { ...scan().alignment!, depth: 0.58 } })))).toBe('REPAIR_BOUNDS_CHANGED');
    // A scan shallower than declared may be completed up to the declared depth.
    const shallow = selectStrategyV2(scan({ alignment: { ...scan().alignment!, depth: 0.3 } }));
    expect(code(deep(0.51), shallow)).toBeNull();
    expect(code(repaired({ bounds: { ...repaired().bounds, height: 1.6 } }))).toBe('REPAIR_BOUNDS_CHANGED');
  });

  it('rejects more new surface than a back panel and its sweep', () => {
    // Allowed: 5 % of 8 m², 1.25 x the 1.29 x 1.91 m back, and 6.3 m of ring swept 0.32 m.
    const allowed = 0.4 + 1.25 * 1.29 * 1.91 + 6.3 * 0.32;
    expect(code(repaired({ surfaceArea: 8 + allowed - 0.01 }))).toBeNull();
    expect(code(repaired({ surfaceArea: 8 + allowed + 0.01 }))).toBe('REPAIR_BOUNDS_CHANGED');
  });

  it('judges a scan it could not align by the v1 rules: it was not turned and got no panel', () => {
    // A square footprint: four turns fit equally. A small hole was filled; nothing else changed.
    const square = selectStrategyV2(scan({ alignment: { ...scan().alignment!, uncertain: true, opening: false }, openBack: null, loops: [loop('3', { planeResidual: 0.001, simple: true, vertexCount: 4, area: 0.001, diameter: 0.04, perimeter: 0.1 })], boundaryEdgeCount: 4 }));
    expect(square.operations).toEqual(['fill_holes']);
    const filled = scan({ alignment: { ...scan().alignment!, uncertain: true, opening: false }, openBack: null, loops: [], boundaryEdgeCount: 0, triangleCount: 22002, surfaceArea: 8.001 });
    expect(code(filled, square)).toBeNull();
    expect(code({ ...filled, bounds: { ...filled.bounds, width: 0.6 } }, square)).toBe('REPAIR_BOUNDS_CHANGED');
    expect(code({ ...filled, boundaryEdgeCount: 4, loops: square.loops }, square)).toBe('NO_IMPROVEMENT');
    const unaligned = selectStrategyV2(scan({ alignment: null, openBack: null, loops: square.loops, boundaryEdgeCount: 4 }));
    expect(code({ ...filled, alignment: null }, unaligned)).toBeNull();
  });

  it('keeps the v1 rules on topology, the source and improvement', () => {
    expect(code(repaired({ nonManifoldEdgeCount: 1 }))).toBe('REPAIR_TOPOLOGY_WORSENED');
    expect(code(repaired({ triangleCount: 21000 }))).toBe('REPAIR_SOURCE_CHANGED');
    expect(code(repaired({ boundaryEdgeCount: 51, loops: scan().loops }))).toBe('NO_IMPROVEMENT');
  });
});
