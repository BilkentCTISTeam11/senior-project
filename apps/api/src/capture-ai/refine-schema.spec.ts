import { describe, expect, it } from 'vitest';
import { MAX_OPTIONAL_PARAMS, MAX_UNION_PARAMS } from '../ai/provider-schema';
import { REFINE_SCHEMA, REFINE_SCHEMA_T1, refineAnswerOf, refineProvider, refineProviderT1 } from './refine-schema';

const finding = (change: Record<string, unknown> = {}) => ({
  id: 'f1', code: 'SURROUNDINGS_FUSED', severity: 'major', part: 'FLOOR', shape: 'FLAT', material: 'UNKNOWN',
  regions: [{ view: 'bottom', x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 }], frames: [2], action: 'REMOVE_SURROUNDINGS', confidence: 'HIGH', ...change,
});
const answer = (change: Record<string, unknown> = {}) => ({ score: 64, productKind: 'CANTILEVER_CHAIR', findings: [finding()], previous: [], ...change });
const context = { frameCount: 10, ops: [] as string[] };

describe('OC-11 slice 2a: the INSPECT answer (refine-inspect-v1)', () => {
  it('fits the provider: no union, no optional property, closed objects', () => {
    expect(refineProvider.unionParams).toBe(0);
    expect(refineProvider.unionParams).toBeLessThanOrEqual(MAX_UNION_PARAMS);
    expect(refineProvider.optionalParams).toBeLessThanOrEqual(MAX_OPTIONAL_PARAMS);
    const text = JSON.stringify(REFINE_SCHEMA);
    expect(text).toContain('"additionalProperties":false');
    expect(text).not.toMatch(/"minimum"|"maximum"|"maxItems"|"oneOf"/);
  });

  it('parses a good answer as it is', () => {
    expect(refineAnswerOf(answer(), context)).toEqual(answer());
  });

  it.each([
    ['a score above 100', answer({ score: 101 })],
    ['a negative score', answer({ score: -1 })],
    ['an unknown code', answer({ findings: [finding({ code: 'SMUDGE' })] })],
    ['an unknown material (slice 3: a closed list)', answer({ findings: [finding({ material: 'GOLD' })] })],
    ['a finding without its material', answer({ findings: [{ ...finding(), material: undefined }] })],
    ['an unknown key (free text)', answer({ note: 'looks fine' })],
    ['a finding with a note', answer({ findings: [{ ...finding(), note: 'x' }] })],
  ])('refuses %s (the call is then invalid output)', (_name, value) => {
    expect(refineAnswerOf(value, context)).toBeUndefined();
  });

  it('is lenient on ranges: drops bad boxes, frames and findings, renumbers, keeps the rest', () => {
    const parsed = refineAnswerOf(answer({ findings: [
      finding({ id: 'f7', regions: [{ view: 'front', x0: 0.5, y0: 0.5, x1: 0.4, y1: 0.6 }] }), // no valid region: dropped
      finding({ id: 'f9', frames: [0, 2, 2, 11, 3, 4, 5], regions: [
        { view: 'front', x0: -0.1, y0: 0, x1: 0.5, y1: 0.5 }, { view: 'left', x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 },
        { view: 'right', x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 }, { view: 'top', x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 },
        { view: 'back', x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 }] }),
      ...Array.from({ length: 9 }, () => finding()),
    ] }), context)!;
    expect(parsed.findings).toHaveLength(8);
    expect(parsed.findings.map((f) => f.id)).toEqual(['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8']);
    expect(parsed.findings[0]!.frames).toEqual([2, 3, 4]);
    expect(parsed.findings[0]!.regions.map((r) => r.view)).toEqual(['left', 'right', 'top']);
  });

  it('keeps one verdict per listed operation and drops the others', () => {
    const m = { material: 'UNKNOWN' };
    const parsed = refineAnswerOf(answer({ previous: [{ op: 'o1', verdict: 'FIXED', ...m }, { op: 'o1', verdict: 'WORSE', ...m }, { op: 'o7', verdict: 'FIXED', ...m }] }),
      { frameCount: 10, ops: ['o1', 'o2'] })!;
    expect(parsed.previous).toEqual([{ op: 'o1', verdict: 'FIXED', ...m }]);
  });

  it('slice 3 review: with only T1 on the answer is v1 (no material anywhere); v2 requires it on verdicts too', () => {
    const v1Finding = { ...finding() } as Record<string, unknown>;
    delete v1Finding.material;
    const v1 = answer({ findings: [v1Finding], previous: [{ op: 'o1', verdict: 'FIXED' }] });
    expect(refineAnswerOf(v1, { frameCount: 10, ops: ['o1'], t1Only: true })).toEqual(v1);
    expect(refineAnswerOf(answer(), { frameCount: 10, ops: [], t1Only: true })).toBeUndefined();
    expect(refineAnswerOf(answer({ previous: [{ op: 'o1', verdict: 'FIXED' }] }), { frameCount: 10, ops: ['o1'] })).toBeUndefined();
    expect(refineProviderT1.unionParams).toBe(0);
    expect(JSON.stringify(REFINE_SCHEMA_T1)).not.toContain('material');
  });
});
