import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import type { MeshData } from './extrude';

// polygon-clipping with an injectable failure per operation (the clipping can throw on near-coincident edges of rotated rooms).
const inject = vi.hoisted(() => ({ fail: new Set<string>() }));
vi.mock('polygon-clipping', async (importOriginal) => {
  const mod = (await importOriginal()) as { default: Record<string, (...a: unknown[]) => unknown> };
  const real = mod.default;
  const wrap = (name: string) => (...a: unknown[]) => {
    if (inject.fail.has(name)) throw new Error(`injected ${name} failure`);
    return real[name]!(...a);
  };
  return { default: { ...real, union: wrap('union'), difference: wrap('difference'), intersection: wrap('intersection') } };
});

import { homeShellMeshes, levelOutline, upFacingArea } from './homeShell';
import { multiArea } from './offsetRing';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const space = (id: string, over: Partial<Omit<DollhouseSpace, 'room'>> = {}): DollhouseSpace => ({
  id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false },
  ...over,
});
const home = (spaces: DollhouseSpace[]): DollhouseInput => ({
  levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }],
  spaces,
  connections: [],
});
const finiteMesh = (m: MeshData) => {
  expect([...m.positions, ...m.normals, ...m.uvs].every(Number.isFinite)).toBe(true);
  expect(m.indices.every((i) => i < m.positions.length / 3)).toBe(true);
};

describe('homeShell fallbacks when polygon-clipping throws', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    inject.fail.clear();
    vi.restoreAllMocks();
  });

  it('works without injection (control)', () => {
    const o = levelOutline(home([space('a'), space('b', { x: 4.5 })]), 'L0');
    expect(o.fallback).toBe(false);
    expect(o.closed).toHaveLength(1);
  });

  it('falls back to the grow-only outline when the closing (a difference) fails', () => {
    inject.fail.add('difference');
    const input = home([space('a'), space('b', { x: 4.5 })]);
    const o = levelOutline(input, 'L0');
    expect(o.fallback).toBe(true);
    expect(o.outline).toHaveLength(2);
    expect(o.closed).toEqual(o.outline);
    expect(o.gaps).toEqual([]);
    const shell = homeShellMeshes(home([space('a'), space('b', { x: 4.5 }), space('up', { levelId: 'L1' })]));
    expect(shell.levels.every((l) => l.approximate)).toBe(true);
    // The cap keeps the whole outline (no terrace cut), still a valid slab.
    // (the cap mesh is pushed out by 3 mm all round)
    expect(upFacingArea(shell.levels[0]!.cap)).toBeCloseTo(multiArea(shell.levels[0]!.closed), 0);
    for (const l of shell.levels) for (const m of [l.cap, l.gapSides, l.topUps, l.windows, l.doors, l.outdoor]) finiteMesh(m);
    expect(shell.ground).not.toBeNull();
    finiteMesh(shell.ground!);
  });

  it('keeps every room as it is when even the union fails, and still builds finite meshes', () => {
    inject.fail.add('union');
    inject.fail.add('difference');
    const input = home([space('a'), space('b', { x: 3 }), space('up', { levelId: 'L1' })]);
    const o = levelOutline(input, 'L0');
    expect(o.fallback).toBe(true);
    expect(o.outline).toHaveLength(2); // the rooms as they are (they overlap by 1 m) ...
    expect(o.closed).toHaveLength(1); // ... but the closed outline is one room only, never two overlapping polygons
    expect(multiArea(o.closed)).toBeCloseTo(4.2 * 3.2, 6);
    expect(o.gaps).toEqual([]);
    const shell = homeShellMeshes(input);
    expect(shell.levels).toHaveLength(2);
    for (const l of shell.levels) {
      expect(l.approximate).toBe(true);
      for (const m of [l.cap, l.gapSides, l.topUps, l.windows, l.doors, l.outdoor]) finiteMesh(m);
      expect(l.cap.indices.length).toBeGreaterThan(0);
    }
    expect(shell.ground).not.toBeNull();
    finiteMesh(shell.ground!);
  });
});
