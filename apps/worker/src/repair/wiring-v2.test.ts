/** OC-07: analyseScanV2 / repairScanV2 through the worker's Blender workspace (mocked here; no Blender). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256, type AnalysisReportV2 } from './contracts.js';
const workspace = vi.hoisted(() => vi.fn());
vi.mock('../convert.js', () => ({
  blenderWorkspace: workspace,
  ConversionError: class extends Error { constructor(message: string, readonly code = 'CONVERSION_FAILED', readonly userFacing = true) { super(message); } },
}));
import { analyseScanV2, ANALYSE_V2_PRELUDE } from './analyse.js';
import { repairScanV2 } from './repair.js';

const glb = Buffer.from('scan');
const nullPlane = { score: null, matchedFraction: null, missingSide: null, missingAreaFraction: null };
const report = (change: Partial<AnalysisReportV2> = {}): AnalysisReportV2 => ({
  schemaVersion: 2, inputHash: sha256(glb), units: 'm', bounds: { min: [-.5, 0, -.2], max: [.5, 1, .2], width: 1, depth: 0.4, height: 1 },
  meshCount: 1, componentCount: 1, triangleCount: 10, surfaceArea: 3, boundaryEdgeCount: 40, nonManifoldEdgeCount: 0, branchedBoundaryCount: 0,
  loops: [], omittedLoopCount: 0, baseCoverage: 0, openBase: false, symmetry: { x: nullPlane, z: nullPlane, bestPlane: null },
  safetyLimitsHit: false, selector: 'heuristic-v2', strategy: { strategy: 'cap_back' }, operations: ['cap_back'], skipReasons: [],
  declared: { width: 1, depth: 1, height: 1 },
  alignment: { yaw: 0.3, fit: 0.05, runnerUpGap: 0.2, width: 1, depth: 0.4, uncertain: false, opening: true, rivalOpening: false },
  openBack: { area: 0.9, projectedArea: 0.9, perimeter: 3.6, maxGap: 0.01, vertexCount: 40 }, unsupported: [], ...change,
});
beforeEach(() => { workspace.mockReset(); });

describe('analyseScanV2', () => {
  it('runs analyse.py behind a fixed prelude and passes the declared size as one JSON argument', async () => {
    workspace.mockResolvedValue({ 'analysis.json': Buffer.from(JSON.stringify({ ...report(), strategy: { strategy: 'none' }, operations: [] })) });
    const result = await analyseScanV2(glb, { width: 1, depth: 1, height: 1 });
    const [input, from, python, outputs, args] = workspace.mock.calls[0]!;
    expect([input, from, outputs, args]).toEqual([glb, 'glb', ['analysis.json'], ['{"width":1,"depth":1,"height":1}']]);
    expect(python.startsWith(ANALYSE_V2_PRELUDE)).toBe(true);
    expect(python).toContain("== 'analyse-v2'");
    // The strategy is re-derived here, never taken from the script.
    expect(result.strategy.strategy).toBe('cap_back');
  });
  it('the prelude inserts the mode word and nothing else', () => {
    expect(ANALYSE_V2_PRELUDE).toBe("import sys\n_keyif_args_at = sys.argv.index('--') + 1\nsys.argv = sys.argv[:_keyif_args_at] + ['analyse-v2'] + sys.argv[_keyif_args_at:]\n");
  });
  it.each([
    [{ width: 0, depth: 1, height: 1 }], [{ width: Number.NaN, depth: 1, height: 1 }], [{ width: 1, depth: -1, height: 1 }],
  ])('refuses a declared size %j before Blender', async size => {
    await expect(analyseScanV2(glb, size)).rejects.toThrow();
    expect(workspace).not.toHaveBeenCalled();
  });
  it('passes only the three numbers, whatever else the object carries', async () => {
    workspace.mockResolvedValue({ 'analysis.json': Buffer.from(JSON.stringify(report())) });
    await analyseScanV2(glb, { width: 1, depth: 1, height: 1, note: "'); import os #" } as never);
    expect(workspace.mock.calls[0]![4]).toEqual(['{"width":1,"depth":1,"height":1}']);
  });
  it('refuses a report of other bytes', async () => {
    workspace.mockResolvedValue({ 'analysis.json': Buffer.from(JSON.stringify(report({ inputHash: 'b'.repeat(64) }))) });
    await expect(analyseScanV2(glb, { width: 1, depth: 1, height: 1 })).rejects.toThrow('hash mismatch');
  });
  it('OC-11: the floor option is one more JSON argument of fixed keys; without it the arguments are today\'s', async () => {
    workspace.mockResolvedValue({ 'analysis.json': Buffer.from(JSON.stringify(report())) });
    await analyseScanV2(glb, { width: 1, depth: 1, height: 1 }, undefined, { floor: true });
    await analyseScanV2(glb, { width: 1, depth: 1, height: 1 }, undefined, { floor: false });
    await analyseScanV2(glb, { width: 1, depth: 1, height: 1 }, undefined, { floor: 'yes' } as never);
    expect(workspace.mock.calls.map(call => call[4])).toEqual([
      ['{"width":1,"depth":1,"height":1}', '{"floor":true}'], ['{"width":1,"depth":1,"height":1}'], ['{"width":1,"depth":1,"height":1}']]);
    expect(workspace.mock.calls[0]![2]).toContain("== 5 and sys.argv[sys.argv.index('--')+1] == 'analyse-v2'");
  });
});

describe('repairScanV2', () => {
  it('runs analyse.py + repair.py with the report as the one extra argument and parses v2 metrics', async () => {
    workspace.mockResolvedValue({ 'model.glb': Buffer.from('out'), 'metrics.json': Buffer.from(JSON.stringify({ schemaVersion: 2, operations: ['cap_back'], newFaceCount: 4, yaw: 0.3, warnings: [] })) });
    const result = await repairScanV2(glb, report());
    const [, , python, outputs, args] = workspace.mock.calls[0]!;
    expect(outputs).toEqual(['model.glb', 'metrics.json']);
    expect(args).toEqual([JSON.stringify(report())]);
    expect(python.startsWith(ANALYSE_V2_PRELUDE)).toBe(false);
    expect(result.metrics.yaw).toBe(0.3);
    // OC-11: analyse.py, then floor.py (definitions only), then repair.py, which runs.
    const at = (text: string) => python.indexOf(text);
    expect(at('def fused_floor(')).toBeGreaterThan(-1);
    expect(at('def fused_floor(')).toBeLessThan(at('def remove_floor('));
    expect(at('def remove_floor(')).toBeLessThan(at('src, dst, encoded_report = sys.argv'));
  });
  it('a stored strategy the guards no longer give is a deterministic refusal, before Blender', async () => {
    const stale = report({ operations: ['fill_holes'], strategy: { strategy: 'fill_holes' } });
    await expect(repairScanV2(glb, stale)).rejects.toMatchObject({ code: 'REPAIR_STRATEGY_MISMATCH' });
    expect(workspace).not.toHaveBeenCalled();
  });
  it('no new face is NO_SAFE_REPAIR', async () => {
    workspace.mockResolvedValue({ 'model.glb': Buffer.from('out'), 'metrics.json': Buffer.from(JSON.stringify({ schemaVersion: 2, operations: [], newFaceCount: 0, yaw: 0.3, warnings: [] })) });
    await expect(repairScanV2(glb, report())).rejects.toMatchObject({ code: 'NO_SAFE_REPAIR' });
  });
  it('refuses v1 metrics for a v2 report', async () => {
    workspace.mockResolvedValue({ 'model.glb': Buffer.from('out'), 'metrics.json': Buffer.from(JSON.stringify({ schemaVersion: 1, operations: ['cap_base'], newFaceCount: 4, warnings: [] })) });
    await expect(repairScanV2(glb, report())).rejects.toThrow();
  });
});
