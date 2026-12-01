import { describe, expect, it } from 'vitest';
import type { MeshData } from '../extrude';
import type { HandleStyle } from './constants';
import { handleMesh } from './handleMesh';
import { partBounds, partsToMeshSet } from './mesh';
import { carcassLayout, type CarcassInput } from './parts';
import { defaultOptions, loadRenodaLine, type LineTemplate } from './lineData.testkit';

type V3 = [number, number, number];
const MAX_TRIS = 100;

const boundsOf = (m: MeshData) => {
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3]!, m.positions[i]!);
    max[i % 3] = Math.max(max[i % 3]!, m.positions[i]!);
  }
  return { min, max };
};

const expectInside = (m: MeshData, min: V3, max: V3) => {
  const b = boundsOf(m);
  for (const k of [0, 1, 2]) {
    expect(b.min[k]).toBeGreaterThanOrEqual(min[k]! - 1e-6);
    expect(b.max[k]).toBeLessThanOrEqual(max[k]! + 1e-6);
  }
  return b;
};

describe('CV3-09r-5 handleMesh templates', () => {
  it('bar: ≤ 100 triangles, spans the full length and projection of the part box', () => {
    const min: V3 = [-0.08, 0.5, 0.3];
    const max: V3 = [0.08, 0.512, 0.33];
    const m = handleMesh('HANDLE', min, max);
    expect(m.indices.length / 3).toBe(56);
    expect(m.indices.length / 3).toBeLessThanOrEqual(MAX_TRIS);
    const b = expectInside(m, min, max);
    expect(b.min[0]).toBeCloseTo(min[0], 6);
    expect(b.max[0]).toBeCloseTo(max[0], 6);
    expect(b.min[2]).toBeCloseTo(min[2], 6);
    expect(b.max[2]).toBeCloseTo(max[2], 6);
  });

  it('bar: a vertical box runs the bar along y', () => {
    const min: V3 = [0.1, 0.4, 0.3];
    const max: V3 = [0.112, 0.6, 0.33];
    const b = expectInside(handleMesh('HANDLE', min, max), min, max);
    expect(b.min[1]).toBeCloseTo(min[1], 6);
    expect(b.max[1]).toBeCloseTo(max[1], 6);
  });

  it('knob: a cube box gives a knob ≤ 100 triangles filling the cube', () => {
    const min: V3 = [0.2, 0.7, 0.3];
    const max: V3 = [0.23, 0.73, 0.33];
    const m = handleMesh('HANDLE', min, max);
    expect(m.indices.length / 3).toBe(96);
    expect(m.indices.length / 3).toBeLessThanOrEqual(MAX_TRIS);
    const b = expectInside(m, min, max);
    for (const k of [0, 1, 2]) {
      expect(b.min[k]).toBeCloseTo(min[k]!, 3);
      expect(b.max[k]).toBeCloseTo(max[k]!, 3);
    }
  });

  it('gola: a RAIL gives an L section of 24 triangles with the exact bounds, along x or along z', () => {
    for (const [min, max] of [
      [[-0.3, 0.7, 0.26], [0.3, 0.74, 0.28]],
      [[-0.32, 0.7, -0.2], [-0.3, 0.74, 0.28]],
    ] as [V3, V3][]) {
      const m = handleMesh('RAIL', min, max);
      expect(m.indices.length / 3).toBe(24);
      const b = expectInside(m, min, max);
      for (const k of [0, 1, 2]) {
        expect(b.min[k]).toBeCloseTo(min[k]!, 6);
        expect(b.max[k]).toBeCloseTo(max[k]!, 6);
      }
    }
  });

  it('is deterministic', () => {
    const a = handleMesh('HANDLE', [0, 0, 0], [0.16, 0.012, 0.03]);
    const b = handleMesh('HANDLE', [0, 0, 0], [0.16, 0.012, 0.03]);
    expect([...a.positions]).toEqual([...b.positions]);
    expect([...a.indices]).toEqual([...b.indices]);
  });
});

describe('CV3-09r-5 partsToMeshSet({ handles: true })', () => {
  const data = loadRenodaLine();
  const inputOf = (t: LineTemplate, handle: HandleStyle): CarcassInput => {
    const firstSlotKind = t.payload.slots?.[0]?.kind;
    return { moduleType: t.moduleType, ...(firstSlotKind ? { firstSlotKind } : {}), width: t.width, height: t.height, depth: t.depth, options: defaultOptions(t.payload), line: data.line, handle, inRun: false };
  };

  it.each(['bar', 'knob', 'gola'] as const)('%s: across the line, each handle part keeps one range, ≤ 100 triangles, inside its part box', (style) => {
    let checked = 0;
    for (const t of data.templates) {
      const parts = carcassLayout(inputOf(t, style)).parts;
      const handles = parts.filter((p) => p.slot === 'handle');
      if (!handles.length) continue;
      const plain = partsToMeshSet(parts);
      const set = partsToMeshSet(parts, undefined, { handles: true });
      expect(set.partRanges.handle!.map((r) => r.key)).toEqual(plain.partRanges.handle!.map((r) => r.key));
      const mesh = set.meshes.handle!;
      for (const range of set.partRanges.handle!) {
        expect(range.count).toBeLessThanOrEqual(MAX_TRIS);
        const p = handles.find((h) => h.key === range.key)!;
        const { min, max } = partBounds(p.sizeMm, p.positionMm, p.thicknessAxis);
        for (const i of mesh.indices.slice(range.start * 3, (range.start + range.count) * 3))
          for (const k of [0, 1, 2]) {
            expect(mesh.positions[i * 3 + k]!).toBeGreaterThanOrEqual(min[k]! - 1e-6);
            expect(mesh.positions[i * 3 + k]!).toBeLessThanOrEqual(max[k]! + 1e-6);
          }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
