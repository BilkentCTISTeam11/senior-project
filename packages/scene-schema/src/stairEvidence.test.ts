import { describe, expect, it } from 'vitest';
import {
  STAIR_EVIDENCE_MAX_PATCHES,
  STAIR_EVIDENCE_MAX_PER_ROOM,
  StairEvidencePatchSchema,
  StairEvidenceSchema,
  type StairEvidence,
  type StairEvidencePatch,
} from './index';

const patch = (over: Partial<StairEvidencePatch> = {}): StairEvidencePatch => ({
  elevation: 0.2,
  mad: 0.004,
  area: 0.09,
  samples: 120,
  hull: [[0, 0], [0.3, 0], [0.3, 0.3], [0, 0.3]],
  centre: [0.15, 0.15],
  ...over,
});
const evidence = (over: Partial<StairEvidence> = {}): StairEvidence => ({
  version: 1,
  roi: [[0, 0], [2, 0], [2, 3], [0, 3]],
  patches: [patch()],
  floorY: 0.01,
  cells: 100,
  roiCells: 2400,
  fit: { wallPeak: 0.01, wallMad: 0.005, floorDelta: 0.002 },
  extractor: 'lv6-1',
  ...over,
});
const ring = (n: number): [number, number][] => Array.from({ length: n }, (_, i) => [Math.cos((i / n) * 2 * Math.PI), Math.sin((i / n) * 2 * Math.PI)]);

describe('StairEvidenceSchema', () => {
  it('accepts a valid evidence, with or without floorY', () => {
    expect(StairEvidenceSchema.safeParse(evidence()).success).toBe(true);
    const { floorY: _floorY, ...stored } = evidence();
    expect(StairEvidenceSchema.safeParse(stored).success).toBe(true);
    expect(StairEvidenceSchema.safeParse(evidence({ patches: [] })).success).toBe(true);
  });

  it('exports the limits', () => {
    expect(STAIR_EVIDENCE_MAX_PATCHES).toBe(60);
    expect(STAIR_EVIDENCE_MAX_PER_ROOM).toBe(2);
  });

  it('limits the patch count to 60', () => {
    expect(StairEvidenceSchema.safeParse(evidence({ patches: Array.from({ length: 60 }, () => patch()) })).success).toBe(true);
    expect(StairEvidenceSchema.safeParse(evidence({ patches: Array.from({ length: 61 }, () => patch()) })).success).toBe(false);
  });

  it('hull 3..8 vertices, roi 3..16 vertices', () => {
    expect(StairEvidencePatchSchema.safeParse(patch({ hull: ring(2) })).success).toBe(false);
    expect(StairEvidencePatchSchema.safeParse(patch({ hull: ring(3) })).success).toBe(true);
    expect(StairEvidencePatchSchema.safeParse(patch({ hull: ring(8) })).success).toBe(true);
    expect(StairEvidencePatchSchema.safeParse(patch({ hull: ring(9) })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ roi: ring(2) })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ roi: ring(3) })).success).toBe(true);
    expect(StairEvidenceSchema.safeParse(evidence({ roi: ring(16) })).success).toBe(true);
    expect(StairEvidenceSchema.safeParse(evidence({ roi: ring(17) })).success).toBe(false);
  });

  it('every number is finite', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity]) {
      expect(StairEvidencePatchSchema.safeParse(patch({ elevation: bad })).success).toBe(false);
      expect(StairEvidencePatchSchema.safeParse(patch({ mad: bad })).success).toBe(false);
      expect(StairEvidencePatchSchema.safeParse(patch({ area: bad })).success).toBe(false);
      expect(StairEvidencePatchSchema.safeParse(patch({ centre: [bad, 0] })).success).toBe(false);
      expect(StairEvidencePatchSchema.safeParse(patch({ hull: [[0, 0], [bad, 0], [0, 1]] })).success).toBe(false);
      expect(StairEvidenceSchema.safeParse(evidence({ roi: [[0, 0], [1, bad], [0, 1]] })).success).toBe(false);
      expect(StairEvidenceSchema.safeParse(evidence({ floorY: bad })).success).toBe(false);
      expect(StairEvidenceSchema.safeParse(evidence({ fit: { wallPeak: bad, wallMad: 0, floorDelta: 0 } })).success).toBe(false);
    }
  });

  it('area, mad non-negative; samples, cells, roiCells non-negative integers', () => {
    expect(StairEvidencePatchSchema.safeParse(patch({ area: -0.01 })).success).toBe(false);
    expect(StairEvidencePatchSchema.safeParse(patch({ mad: -0.001 })).success).toBe(false);
    expect(StairEvidencePatchSchema.safeParse(patch({ area: 0, mad: 0 })).success).toBe(true);
    expect(StairEvidencePatchSchema.safeParse(patch({ samples: -1 })).success).toBe(false);
    expect(StairEvidencePatchSchema.safeParse(patch({ samples: 1.5 })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ cells: -1 })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ cells: 2.5 })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ roiCells: -1 })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ roiCells: 0.5 })).success).toBe(false);
  });

  it('is strict: unknown keys on the evidence, a patch and fit are refused', () => {
    expect(StairEvidenceSchema.safeParse({ ...evidence(), extra: 1 }).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ patches: [{ ...patch(), flag: 'tread' } as StairEvidencePatch] })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ fit: { wallPeak: 0, wallMad: 0, floorDelta: 0, extra: 1 } as StairEvidence['fit'] })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ fit: { wallPeak: 0, wallMad: 0 } as StairEvidence['fit'] })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ mixedCells: 1.5 })).success).toBe(false);
  });

  it('fit, floorY and mixedCells are optional; fit.degenerate is an optional boolean', () => {
    const { fit: _fit, ...noFit } = evidence();
    expect(StairEvidenceSchema.safeParse(noFit).success).toBe(true);
    expect(StairEvidenceSchema.safeParse(evidence({ mixedCells: 12 })).success).toBe(true);
    expect(StairEvidenceSchema.safeParse(evidence({ mixedCells: -1 })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ fit: { wallPeak: 0, wallMad: 0, floorDelta: 0, degenerate: true } })).success).toBe(true);
    expect(StairEvidenceSchema.safeParse(evidence({ fit: { wallPeak: 0, wallMad: 0, floorDelta: 0, degenerate: 'yes' as unknown as boolean } })).success).toBe(false);
  });

  it('an unknown version is refused', () => {
    expect(StairEvidenceSchema.safeParse({ ...evidence(), version: 2 }).success).toBe(false);
    expect(StairEvidenceSchema.safeParse({ ...evidence(), version: '1' }).success).toBe(false);
    const { version: _v, ...noVersion } = evidence();
    expect(StairEvidenceSchema.safeParse(noVersion).success).toBe(false);
  });

  it('extractor is 1..32 characters', () => {
    expect(StairEvidenceSchema.safeParse(evidence({ extractor: '' })).success).toBe(false);
    expect(StairEvidenceSchema.safeParse(evidence({ extractor: 'x'.repeat(32) })).success).toBe(true);
    expect(StairEvidenceSchema.safeParse(evidence({ extractor: 'x'.repeat(33) })).success).toBe(false);
  });
});
