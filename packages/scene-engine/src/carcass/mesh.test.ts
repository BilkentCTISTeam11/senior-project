import { describe, expect, it } from 'vitest';
import { mergeMeshData, type MeshData } from '../extrude';
import { MATERIAL_SLOTS, type HandleStyle, type MaterialSlot } from './constants';
import { boxMesh, grainShiftOf, meshTriangles, partAtFace, partsToMeshData, partsToMeshSet } from './mesh';
import { carcassLayout, type CarcassInput, type Part } from './parts';
import { defaultOptions, loadRenodaLine, optionCombos, sizesOf, type LineTemplate } from './lineData.testkit';

const data = loadRenodaLine();
const inputOf = (t: LineTemplate, c: Partial<CarcassInput>): CarcassInput => {
  const firstSlotKind = t.payload.slots?.[0]?.kind;
  return { moduleType: t.moduleType, ...(firstSlotKind ? { firstSlotKind } : {}), width: t.width, height: t.height, depth: t.depth, options: defaultOptions(t.payload), line: data.line, handle: 'bar', inRun: false, ...c };
};

describe('CV3-02a boxMesh (§6)', () => {
  const mesh = boxMesh([7200, 5800, 180], [-2910, 4600, -100], 'x', true);

  it('is 6 outward quads, 24 vertices, 12 triangles, in metres', () => {
    expect(mesh.positions.length).toBe(24 * 3);
    expect(mesh.indices.length).toBe(36);
    const xs = [...mesh.positions].filter((_, i) => i % 3 === 0);
    const ys = [...mesh.positions].filter((_, i) => i % 3 === 1);
    const zs = [...mesh.positions].filter((_, i) => i % 3 === 2);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([expect.closeTo(-0.3, 6), expect.closeTo(-0.282, 6)]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([expect.closeTo(0.1, 6), expect.closeTo(0.82, 6)]);
    expect([Math.min(...zs), Math.max(...zs)]).toEqual([expect.closeTo(-0.3, 6), expect.closeTo(0.28, 6)]);
    // Every triangle winds towards its declared normal, and that normal points away from the box centre.
    const centre = [-0.291, 0.46, -0.01];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, b, c] = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!].map((i) => [0, 1, 2].map((k) => mesh.positions[i * 3 + k]!));
      const u = [0, 1, 2].map((k) => b![k]! - a![k]!);
      const v = [0, 1, 2].map((k) => c![k]! - a![k]!);
      const cross = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
      const n = [0, 1, 2].map((k) => mesh.normals[mesh.indices[t]! * 3 + k]!);
      expect(cross.reduce((s, x, k) => s + x * n[k]!, 0)).toBeGreaterThan(0);
      expect([0, 1, 2].reduce((s, k) => s + (a![k]! - centre[k]!) * n[k]!, 0)).toBeGreaterThan(0);
    }
  });

  it('UVs are metres with U along the grain: the length when it runs along it, the width when across', () => {
    const uvExtent = (m: MeshData, face: number) => {
      const us = [0, 1, 2, 3].map((i) => m.uvs[(face * 4 + i) * 2]!);
      const vs = [0, 1, 2, 3].map((i) => m.uvs[(face * 4 + i) * 2 + 1]!);
      return [Math.max(...us) - Math.min(...us), Math.max(...vs) - Math.min(...vs)].map((x) => Math.round(x * 1000) / 1000);
    };
    // Faces are emitted −X, +X, −Y, +Y, −Z, +Z; face 1 is the side panel's broad +X face (Y × Z = 0.72 × 0.58).
    expect(uvExtent(mesh, 1)).toEqual([0.72, 0.58]);
    expect(uvExtent(boxMesh([7200, 5800, 180], [0, 0, 0], 'x', false), 1)).toEqual([0.58, 0.72]);
    // A door (thickness Z): grain along its height on the front face.
    expect(uvExtent(boxMesh([7170, 5970, 180], [0, 0, 0], 'z', true), 5)).toEqual([0.717, 0.597]);
  });
});

describe('CV3-02a partsToMeshData and budgets (§6)', () => {
  it('merges per slot, skips invisible parts and never returns an empty mesh; mergeMeshData is exported', () => {
    const parts = carcassLayout(inputOf(data.templates.find((t) => t.seedKey === 'ust-dolap')!, { options: { glass: true, hinge: 'L', shelves: 1 } })).parts;
    const meshes = partsToMeshData(parts);
    expect(Object.keys(meshes).sort()).toEqual(['carcass', 'front', 'glass', 'handle']);
    expect(meshTriangles(meshes)).toBe(parts.length * 12);
    const hidden = parts.map((p): Part => (p.slot === 'glass' ? { ...p, visible: false } : p));
    expect(Object.keys(partsToMeshData(hidden)).sort()).toEqual(['carcass', 'front', 'handle']);
    expect(partsToMeshData([])).toEqual({});
    expect(mergeMeshData([]).indices.length).toBe(0);
  });

  const BUDGET = 600;
  it.each(data.templates.map((t) => [t.seedKey, t] as const))('%s: every size × declared value × run × handle ≤ 600 triangles in ≤ 4 slot meshes', (key, t) => {
    let max = 0;
    for (const width of sizesOf(t.payload.params.width))
      for (const height of sizesOf(t.payload.params.height))
        for (const depth of sizesOf(t.payload.params.depth))
          for (const options of optionCombos(t.payload))
            for (const inRun of [false, true])
              for (const handle of ['bar', 'knob', 'gola'] as HandleStyle[]) {
                const meshes = partsToMeshData(carcassLayout(inputOf(t, { width, height, depth, options: { ...defaultOptions(t.payload), ...options }, inRun, handle })).parts);
                const slots = Object.entries(meshes) as [MaterialSlot, MeshData][];
                expect(slots.length).toBeLessThanOrEqual(4);
                for (const [slot, m] of slots) {
                  expect(MATERIAL_SLOTS).toContain(slot);
                  expect(m.indices.length).toBeGreaterThan(0);
                }
                max = Math.max(max, meshTriangles(meshes));
              }
    expect(max).toBeLessThanOrEqual(BUDGET);
    // Pinned per template (a change is a reviewed geometry change); independent of the order tests run in (review 15).
    expect({ [key]: max }).toMatchSnapshot();
  });

  it('a 25-module U kitchen stays ≤ 15 000 triangles and ≤ 100 slot meshes (worst options: glass, bar handles, in a run)', () => {
    const t = (key: string) => data.templates.find((x) => x.seedKey === key)!;
    const modules: [string, Partial<CarcassInput>][] = [
      // Wall A (base run, corner start): 0.9 corner + 3 × base + dishwasher + sink.
      ['l-kose-alt', {}], ['alt-dolap', { width: 0.6 }], ['cekmeceli-alt', { width: 0.6 }], ['bulasik-makinesi-kapagi', {}], ['evye-alti', { width: 0.8 }],
      // Wall B: oven under, drawers, base, blind corner, filler.
      ['firin-alti', {}], ['cekmeceli-alt', { width: 0.8, options: { drawers: 4, drawerSplit: 'top-small' } }], ['alt-dolap', { width: 0.9 }], ['kor-kose-alt', { width: 1.2 }], ['alt-dolgu', {}],
      // Wall C: tall bank and its end panel.
      ['firin-boy', { height: 2.2 }], ['buzdolabi-boy', { height: 2.2 }], ['boy-dolap', { height: 2.2, options: { shelves: 5, hinge: 'L' } }], ['yan-panel', { height: 2.2 }],
      // Wall units.
      ['kose-ust', { height: 0.72 }], ['ust-dolap', { width: 0.6, options: { glass: true } }], ['ust-dolap', { width: 0.8, options: { glass: true } }], ['ust-dolap', { width: 0.9, options: { glass: true } }],
      ['ust-dolap', { width: 1.2, options: { glass: true } }], ['ust-dolap', { width: 0.45 }], ['ust-dolap', { width: 0.6 }], ['acik-raf', { width: 0.9 }], ['ust-dolgu', {}], ['ust-dolap-kisa', { width: 0.6 }], ['ust-dolap', { width: 1.0 }],
    ];
    expect(modules).toHaveLength(25);
    let triangles = 0;
    let meshes = 0;
    for (const [key, c] of modules) {
      const tpl = t(key);
      const out = partsToMeshData(carcassLayout(inputOf(tpl, { ...c, options: { ...defaultOptions(tpl.payload), ...c.options }, inRun: true })).parts);
      triangles += meshTriangles(out);
      meshes += Object.keys(out).length;
    }
    expect(triangles).toBeLessThanOrEqual(15_000);
    expect(meshes).toBeLessThanOrEqual(100);
    expect({ triangles, meshes }).toMatchSnapshot();
  });
});

describe('CV3-09b1 mesh filter and part ranges (§4.4, reviews R6, R12)', () => {
  const part = (key: string, slot: MaterialSlot, extra: Partial<Part> = {}): Part => ({
    key,
    role: 'SIDE',
    kind: 'PANEL',
    visible: true,
    sizeMm: [7200, 5800, 180],
    thicknessAxis: 'x',
    positionMm: [0, 4600, 0],
    slot,
    grainAlongLength: true,
    ...extra,
  });
  const list = [part('a', 'carcass'), part('drawer', 'carcass', { role: 'DRAWER_BOX', visible: false, group: 'g1', zone: 'b1z1' }), part('b', 'front'), part('c', 'carcass'), part('rail', 'metal', { role: 'HANGING_RAIL' })];

  it('the default filter is the visible flag: a hidden drawer box is in no mesh and no range', () => {
    const set = partsToMeshSet(list);
    expect(Object.keys(set.meshes).sort()).toEqual(['carcass', 'front', 'metal']);
    expect(set.partRanges.carcass!.map((r) => r.key)).toEqual(['a', 'c']);
    expect(partsToMeshData(list)).toEqual(set.meshes);
  });

  it('a predicate replaces the visibility test: hidden parts can be drawn, visible ones left out (per-group meshes)', () => {
    const open = partsToMeshSet(list, (p) => p.group === 'g1');
    expect(Object.keys(open.meshes)).toEqual(['carcass']);
    expect(open.partRanges.carcass).toEqual([{ key: 'drawer', start: 0, count: 12 }]);
    const everything = partsToMeshSet(list, () => true);
    expect(everything.partRanges.carcass!.map((r) => r.key)).toEqual(['a', 'drawer', 'c']);
    const staticOnly = partsToMeshSet(list, (p) => p.visible && p.group === undefined);
    expect(staticOnly.partRanges.carcass!.map((r) => r.key)).toEqual(['a', 'c']);
    expect(partsToMeshSet(list, () => false).meshes).toEqual({});
  });

  it('keeps the new part fields (zone, group) on the Part and the metal slot last in MATERIAL_SLOTS', () => {
    expect(list[1]).toMatchObject({ zone: 'b1z1', group: 'g1' });
    expect(MATERIAL_SLOTS).toEqual(['carcass', 'front', 'handle', 'glass', 'metal']);
  });

  it('ranges are sorted, contiguous and cover each slot index buffer exactly, for every kitchen template and size', () => {
    for (const t of data.templates)
      for (const width of sizesOf(t.payload.params.width))
        for (const inRun of [false, true]) {
          const parts = carcassLayout(inputOf(t, { width, inRun, options: { ...defaultOptions(t.payload) } })).parts;
          const { meshes, partRanges } = partsToMeshSet(parts);
          expect(Object.keys(partRanges).sort()).toEqual(Object.keys(meshes).sort());
          for (const [slot, ranges] of Object.entries(partRanges) as [MaterialSlot, { key: string; start: number; count: number }[]][]) {
            let next = 0;
            for (const r of ranges) {
              expect(r.start).toBe(next);
              expect(r.count).toBe(12);
              next += r.count;
            }
            expect(next * 3).toBe(meshes[slot]!.indices.length);
            expect(ranges.map((r) => r.key)).toEqual(parts.filter((p) => p.slot === slot).map((p) => p.key));
          }
        }
  });

  it('a triangle index resolves to the part that drew it (face → part key, for tap-to-toggle)', () => {
    const { meshes, partRanges } = partsToMeshSet(list, () => true);
    const ranges = partRanges.carcass!;
    expect(partAtFace(ranges, 0)?.key).toBe('a');
    expect(partAtFace(ranges, 11)?.key).toBe('a');
    expect(partAtFace(ranges, 12)?.key).toBe('drawer');
    expect(partAtFace(ranges, 35)?.key).toBe('c');
    expect(partAtFace(ranges, 36)).toBeUndefined();
    expect(partAtFace(ranges, -1)).toBeUndefined();
    expect(meshes.carcass!.indices.length / 3).toBe(36);
  });

  it('the ranges follow the part boxes: a face index lands on a triangle whose vertices lie inside that part', () => {
    const parts = [part('left', 'carcass', { positionMm: [-20000, 0, 0] }), part('right', 'carcass', { positionMm: [20000, 0, 0] })];
    const { meshes, partRanges } = partsToMeshSet(parts);
    const m = meshes.carcass!;
    for (let tri = 0; tri < m.indices.length / 3; tri++) {
      const x = m.positions[m.indices[tri * 3]! * 3]!;
      expect(partAtFace(partRanges.carcass!, tri)?.key).toBe(x < 0 ? 'left' : 'right');
    }
  });
});

describe('CV3-09r-2 edge data for the shader edge band', () => {
  const sizeMm: [number, number, number] = [7200, 5800, 180];
  const position: [number, number, number] = [-2910, 4600, -100];

  it('a plain box carries no edge data, so default meshes are unchanged', () => {
    expect(boxMesh(sizeMm, position, 'x', true).edge).toBeUndefined();
  });

  it('with edge, every vertex holds its in-face position and the face extent in metres, one quad per face', () => {
    const mesh = boxMesh(sizeMm, position, 'x', true, undefined, true);
    expect(mesh.edge!.length).toBe(24 * 4);
    for (let i = 0; i < 24; i++) {
      const [u, v, du, dv] = [0, 1, 2, 3].map((k) => mesh.edge![i * 4 + k]!);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(du! + 1e-9);
      expect(v).toBeLessThanOrEqual(dv! + 1e-9);
      // The position equals the UV, which is in metres from the face corner.
      expect(u).toBeCloseTo(mesh.uvs[i * 2]!, 9);
      expect(v).toBeCloseTo(mesh.uvs[i * 2 + 1]!, 9);
    }
    // The 18 mm thick faces are the narrow ones.
    const narrow = new Set<number>();
    for (let i = 0; i < 24; i++) narrow.add(Math.round(Math.min(mesh.edge![i * 4 + 2]!, mesh.edge![i * 4 + 3]!) * 1000));
    expect(narrow.has(18)).toBe(true);
  });

  it('edge data survives a merge; a mesh without it merges as zeros (no band)', () => {
    const banded = boxMesh(sizeMm, position, 'x', true, undefined, true);
    const plain = boxMesh(sizeMm, position, 'x', true);
    const merged = mergeMeshData([plain, banded]);
    expect(merged.edge!.length).toBe(48 * 4);
    expect(Array.from(merged.edge!.slice(0, 96)).every((x) => x === 0)).toBe(true);
    expect(Array.from(merged.edge!.slice(96))).toEqual(Array.from(banded.edge!));
    expect(mergeMeshData([plain, plain]).edge).toBeUndefined();
  });

  it('partsToMeshSet with edge banded only the carcass and front slots; geometry and ranges equal the plain build', () => {
    const t = data.templates.find((x) => x.moduleType === 'BASE_DOOR') ?? data.templates[0]!;
    const layout = carcassLayout(inputOf(t, {}));
    const plain = partsToMeshSet(layout.parts);
    const banded = partsToMeshSet(layout.parts, undefined, { edge: true });
    for (const slot of MATERIAL_SLOTS) {
      const a = plain.meshes[slot];
      const b = banded.meshes[slot];
      expect(!!a).toBe(!!b);
      if (!a || !b) continue;
      expect(Array.from(b.positions)).toEqual(Array.from(a.positions));
      expect(Array.from(b.indices)).toEqual(Array.from(a.indices));
      expect(!!b.edge).toBe(slot === 'carcass' || slot === 'front');
    }
    expect(banded.partRanges).toEqual(plain.partRanges);
  });
});

describe('CV3-09r-4 per-part wood texture offset', () => {
  const t = data.templates.find((x) => x.moduleType === 'BASE_DOOR') ?? data.templates[0]!;
  const layout = carcassLayout(inputOf(t, {}));

  it('grainShiftOf is deterministic and differs between parts and between seeds', () => {
    expect(grainShiftOf('item-a', 'door-1')).toEqual(grainShiftOf('item-a', 'door-1'));
    expect(grainShiftOf('item-a', 'door-1')).not.toEqual(grainShiftOf('item-a', 'door-2'));
    expect(grainShiftOf('item-a', 'door-1')).not.toEqual(grainShiftOf('item-b', 'door-1'));
    for (const key of ['a', 'b', 'c', 'd', 'e']) {
      const { u, v } = grainShiftOf('x', key);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThan(6.4);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(6.4);
    }
  });

  it('without a seed the meshes are unchanged; with one only the carcass and front UVs move (positions, indices, ranges, edge data stay)', () => {
    const plain = partsToMeshSet(layout.parts, undefined, { edge: true });
    const seeded = partsToMeshSet(layout.parts, undefined, { edge: true, grainSeed: 'item-a' });
    expect(partsToMeshSet(layout.parts, undefined, { edge: true, grainSeed: undefined })).toEqual(plain);
    for (const slot of MATERIAL_SLOTS) {
      const a = plain.meshes[slot];
      const b = seeded.meshes[slot];
      if (!a || !b) continue;
      expect(Array.from(b.positions)).toEqual(Array.from(a.positions));
      expect(Array.from(b.indices)).toEqual(Array.from(a.indices));
      expect(b.edge ? Array.from(b.edge) : null).toEqual(a.edge ? Array.from(a.edge) : null);
      const moved = Array.from(b.uvs).some((x, i) => Math.abs(x - a.uvs[i]!) > 1e-6);
      expect(moved).toBe(slot === 'carcass' || slot === 'front');
    }
    expect(seeded.partRanges).toEqual(plain.partRanges);
  });

  it('two parts of one module start at different places on the texture', () => {
    const doors = layout.parts.filter((p) => p.slot === 'front' && p.visible);
    if (doors.length < 2) return;
    const [a, b] = doors.slice(0, 2).map((p) => boxMesh(p.sizeMm, p.positionMm, p.thicknessAxis, p.grainAlongLength, undefined, false, grainShiftOf('i', p.key)));
    const [a0, b0] = doors.slice(0, 2).map((p) => boxMesh(p.sizeMm, p.positionMm, p.thicknessAxis, p.grainAlongLength));
    // Same size doors have equal plain UVs (the copy-paste look) but not shifted ones.
    if (Array.from(a0!.uvs).join() === Array.from(b0!.uvs).join()) expect(Array.from(a!.uvs).join()).not.toBe(Array.from(b!.uvs).join());
  });
});
