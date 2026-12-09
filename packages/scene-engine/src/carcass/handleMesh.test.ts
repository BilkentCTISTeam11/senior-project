import { describe, expect, it } from 'vitest';
import type { MeshData } from '../extrude';
import type { HandleStyle } from './constants';
import { HANDLE_LOOK, handleMesh } from './handleMesh';
import { partBounds, partsToMeshSet } from './mesh';
import { carcassLayout, type CarcassInput } from './parts';
import { defaultOptions, loadRenodaLine, type LineTemplate } from './lineData.testkit';
import { CORNER_PRESET, storageLayout } from '../storage/storageLine.testkit';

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

describe('CV3-09r-5 review: a handle on a front turned a quarter turn (storage corner leaf B) stands out along +x', () => {
  /** Mean position of the vertices whose normal points along +axis (the knob's top cap, the bar's outer side). */
  const outward = (m: MeshData, axis: 0 | 2) => {
    let sum = 0;
    let n = 0;
    for (let i = 0; i < m.normals.length / 3; i++)
      if (m.normals[i * 3 + axis]! > 0.99) {
        sum += m.positions[i * 3 + axis]!;
        n++;
      }
    return n ? sum / n : NaN;
  };

  it.each(['bar', 'knob'] as const)('%s: leaf B handle fills its box, its far face is at max x, its posts or stem start at the door (min x)', (handle) => {
    const parts = storageLayout('STORAGE_CORNER', CORNER_PRESET.door, { size: CORNER_PRESET.size, options: CORNER_PRESET.options, handle }).parts;
    const leafB = parts.find((p) => p.key === 'handle-b2-1')!;
    expect(leafB.thicknessAxis).toBe('x');
    const set = partsToMeshSet(parts, (p) => p.key === leafB.key, { handles: true });
    const mesh = set.meshes.handle!;
    const { min, max } = partBounds(leafB.sizeMm, leafB.positionMm, leafB.thicknessAxis);
    const b = expectInside(mesh, min, max);
    // It reaches the door face and stands out the full projection along x.
    expect(b.min[0]).toBeCloseTo(min[0], 6);
    expect(b.max[0]).toBeCloseTo(max[0], 6);
    // The outward-facing surface sits at the far x end (a knob cap or the bar's outer side), not halfway along z.
    expect(outward(mesh, 0)).toBeGreaterThan((min[0] + max[0]) / 2);
    // A knob's thin stem is at the door: near min x, every vertex lies within the stem radius of the box's centre line.
    if (handle === 'knob')
      for (let i = 0; i < mesh.positions.length / 3; i++)
        if (mesh.positions[i * 3]! < min[0] + (max[0] - min[0]) * 0.2) {
          expect(Math.abs(mesh.positions[i * 3 + 1]! - (min[1] + max[1]) / 2)).toBeLessThanOrEqual(HANDLE_LOOK.stemRadius + 1e-6);
          expect(Math.abs(mesh.positions[i * 3 + 2]! - (min[2] + max[2]) / 2)).toBeLessThanOrEqual(HANDLE_LOOK.stemRadius + 1e-6);
        }
    // Every triangle still winds outwards: its geometric normal agrees with its vertex normals.
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, c, d] = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!].map((i) => [0, 1, 2].map((k) => mesh.positions[i * 3 + k]!));
      const u = [0, 1, 2].map((k) => c![k]! - a![k]!);
      const v = [0, 1, 2].map((k) => d![k]! - a![k]!);
      const g = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
      const i0 = mesh.indices[t]!;
      const dot = g[0]! * mesh.normals[i0 * 3]! + g[1]! * mesh.normals[i0 * 3 + 1]! + g[2]! * mesh.normals[i0 * 3 + 2]!;
      expect(dot).toBeGreaterThanOrEqual(-1e-12);
    }
  });

  it('a front on the Z plane is unchanged by the out axis (z is the default)', () => {
    const min: V3 = [0.2, 0.7, 0.3];
    const max: V3 = [0.23, 0.73, 0.33];
    expect([...handleMesh('HANDLE', min, max, 'z').positions]).toEqual([...handleMesh('HANDLE', min, max).positions]);
  });
});
