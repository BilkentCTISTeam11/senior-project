import { describe, expect, it } from 'vitest';
import { checkEvalManifest, type EvalManifest, type EvalObject, leaveOneOutFolds, preregistrationHash } from './eval-manifest';

const prereg = {
  primaryComparison: 'new chain vs today (single-view SAM 3D + box stretch)',
  primaryMetric: 'blind rubric median per object, new >= today',
  minObjectsBetter: 15,
  alignmentModes: ['metric', 'shape'] as const,
  fscoreTausM: [0.02, 0.05],
  secondaryMetrics: ['chamfer', 'dimension MAPE', 'silhouette IoU', 'retrieval top-1/top-5', 'false-match rate'],
  registeredAt: '2026-11-22',
};

function object(i: number, inCatalogue: boolean): EvalObject {
  return {
    id: `obj-${i}`, objectClass: 'chair', tapeCm: { w: 50, h: 80, d: 55 }, inCatalogue, catalogueProductIds: inCatalogue ? [`p-${i}`] : [],
    frames: [
      ...[0, 1, 2].map((k) => ({ id: `gen-${k}`, source: 'GEN' as const, index: k, role: 'condition' as const, posed: true })),
      { id: 'gen-3', source: 'GEN', index: 3, role: 'evaluation', posed: true },
      ...[0, 1].map((k) => ({ id: `match-${k}`, source: 'MATCH' as const, index: k, role: 'selection' as const, posed: false })),
    ],
  };
}
const manifest = (n = 20, inside = 8): EvalManifest => ({
  version: 1, preregistration: { ...prereg, alignmentModes: ['metric', 'shape'] }, objects: Array.from({ length: n }, (_, i) => object(i, i < inside)),
});

describe('RS-01 evaluation manifest', () => {
  it('a 20-object manifest with an 8-object catalogue subset and one role per frame is valid', () => {
    const r = checkEvalManifest(manifest());
    expect(r.issues).toEqual([]);
    expect(r.manifest!.objects).toHaveLength(20);
  });

  it('flags too few objects, a catalogue subset under 8 and a success rule larger than the manifest', () => {
    const codes = checkEvalManifest({ ...manifest(10, 5), preregistration: { ...prereg, minObjectsBetter: 15 } }).issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['too-few-objects', 'catalogue-subset', 'prereg-rule']));
  });

  it('frame roles: one role per frame, posed evaluation frames only, never a MATCH crop, at least one condition and one evaluation', () => {
    const m = manifest();
    const o = m.objects[0]!;
    o.frames.push({ id: 'gen-3-again', source: 'GEN', index: 3, role: 'condition', posed: true }); // same photo with a second role
    o.frames.push({ id: 'match-0', source: 'MATCH', index: 5, role: 'evaluation', posed: false });
    m.objects[1]!.frames = m.objects[1]!.frames.map((f) => ({ ...f, role: 'condition' }));
    m.objects[2]!.frames = m.objects[2]!.frames.filter((f) => f.role !== 'condition');
    const issues = checkEvalManifest(m).issues;
    const codes = issues.map((i) => `${i.objectId}:${i.code}`);
    expect(codes).toEqual(expect.arrayContaining(['obj-0:frame-two-roles', 'obj-0:duplicate-frame', 'obj-0:evaluation-unposed', 'obj-0:evaluation-match',
      'obj-1:no-evaluation', 'obj-2:no-condition']));
  });

  it('catalogue truth must match inCatalogue; the schema rejects unknown roles', () => {
    const m = manifest();
    m.objects[0]!.catalogueProductIds = [];
    m.objects[19]!.catalogueProductIds = ['p'];
    expect(checkEvalManifest(m).issues.map((i) => i.code)).toEqual(['catalogue-truth', 'catalogue-truth']);
    const bad = manifest() as unknown as { objects: Array<{ frames: Array<{ role: string }> }> };
    bad.objects[0]!.frames[0]!.role = 'training';
    expect(checkEvalManifest(bad).issues[0]!.code).toBe('schema');
  });

  it('the pre-registration hash ignores key order and changes with any rule', () => {
    const h = preregistrationHash(manifest().preregistration);
    const reordered = JSON.parse(JSON.stringify({ registeredAt: prereg.registeredAt, ...prereg, alignmentModes: ['metric', 'shape'] }));
    expect(preregistrationHash(reordered)).toBe(h);
    expect(preregistrationHash({ ...manifest().preregistration, minObjectsBetter: 14 })).not.toBe(h);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    // A rule in a field the schema does not know is refused, never silently dropped from the hash.
    expect(() => preregistrationHash({ ...manifest().preregistration, exclusion: 'drop lamps' } as never)).toThrow();
    expect(checkEvalManifest({ ...manifest(), preregistration: { ...prereg, exclusion: 'x' } }).issues[0]!.code).toBe('schema');
  });

  it('leave-one-out: each posed GEN frame is held out once; MATCH frames keep their role', () => {
    const folds = leaveOneOutFolds(object(0, true));
    expect(folds).toHaveLength(4);
    folds.forEach((fold, k) => {
      expect(fold.filter((f) => f.role === 'evaluation').map((f) => f.id)).toEqual([`gen-${k}`]);
      expect(fold.filter((f) => f.source === 'GEN' && f.role === 'condition')).toHaveLength(3);
      expect(fold.filter((f) => f.source === 'MATCH').every((f) => f.role === 'selection')).toBe(true);
    });
  });
});
