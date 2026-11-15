import { describe, expect, it } from 'vitest';
import type { HomeExterior, Vec2 } from '@keyif/scene-schema';
import evim from './__fixtures__/evimStairHome.json';
import { deepFreeze, home, inMulti, movedHome, opening, room, setbackHome } from './__fixtures__/envelopeHomes';
import { balconies } from './envelopeBalconies';
import { solidRects } from './envelopeBuilder';
import { buildEnvelope } from './envelopeFacade';
import { envelopeMeshes, envelopeStats } from './envelopeMeshes';
import { buildRoofs } from './envelopeRoof';
import { ENVELOPE_BUDGET, ENVELOPE_SLOT_MATERIAL, type EnvelopeMeshes, type EnvelopeSlot } from './envelopeTypes';
import type { MeshData } from './extrude';
import type { DollhouseInput } from './homeDollhouse';

const t = { wallThickness: 0.3, stairs: [] as const };
const roofOf = (type: 'FLAT' | 'GABLE' | 'HIP' | 'SHED'): HomeExterior => ({ v: 1, roof: { type, scope: 'TOP' } });

// ---- oracles that do not share code with the implementation ----
const tri = (m: MeshData, i: number) => [0, 1, 2].map((k) => {
  const v = m.indices[i * 3 + k]! * 3;
  return [m.positions[v]!, m.positions[v + 1]!, m.positions[v + 2]!] as [number, number, number];
});
const triCount = (m: MeshData) => m.indices.length / 3;
const triArea = (a: number[], b: number[], c: number[]) => {
  const ux = b[0]! - a[0]!, uy = b[1]! - a[1]!, uz = b[2]! - a[2]!, vx = c[0]! - a[0]!, vy = c[1]! - a[1]!, vz = c[2]! - a[2]!;
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
};
const area = (m: MeshData | undefined, keep: (cy: number) => boolean = () => true): number => {
  if (!m) return 0;
  let s = 0;
  for (let i = 0; i < triCount(m); i++) {
    const [a, b, c] = tri(m, i) as [number[], number[], number[]];
    if (keep((a[1]! + b[1]! + c[1]!) / 3)) s += triArea(a, b, c);
  }
  return s;
};
const key = (p: number[]) => p.map((v) => Math.round(v / 1e-5)).join(',');
/** Welds vertices by position and counts the uses of every directed edge: a closed, consistently wound solid uses each edge once per direction. */
function edgeUses(meshes: MeshData[]) {
  const directed = new Map<string, number>();
  for (const m of meshes) for (let i = 0; i < triCount(m); i++) {
    const [a, b, c] = tri(m, i).map(key) as [string, string, string];
    for (const [p, q] of [[a, b], [b, c], [c, a]] as [string, string][]) if (p !== q) directed.set(`${p}>${q}`, (directed.get(`${p}>${q}`) ?? 0) + 1);
  }
  let bad = 0;
  for (const [k, n] of directed) {
    const [p, q] = k.split('>');
    if (n !== 1 || directed.get(`${q}>${p}`) !== 1) bad++;
  }
  return { edges: directed.size, bad };
}
const volume = (meshes: MeshData[]): number => {
  let v = 0;
  for (const m of meshes) for (let i = 0; i < triCount(m); i++) {
    const [a, b, c] = tri(m, i) as [number[], number[], number[]];
    v += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
  }
  return v;
};
const slotsOf = (m: EnvelopeMeshes, levelId: string) => m.levels.find((l) => l.levelId === levelId)!.slots;
const allMeshes = (m: EnvelopeMeshes): MeshData[] => m.levels.flatMap((l) => Object.values(l.slots) as MeshData[]);

function validMesh(m: MeshData): void {
  expect(m.positions.length % 3).toBe(0);
  expect(m.normals.length).toBe(m.positions.length);
  expect(m.uvs.length).toBe((m.positions.length / 3) * 2);
  expect(m.indices.length % 3).toBe(0);
  const n = m.positions.length / 3;
  for (const v of m.positions) expect(Number.isFinite(v)).toBe(true);
  for (const v of m.uvs) expect(Number.isFinite(v)).toBe(true);
  for (let i = 0; i < m.indices.length; i++) expect(m.indices[i]!).toBeLessThan(n);
  for (let i = 0; i < m.normals.length; i += 3) expect(Math.hypot(m.normals[i]!, m.normals[i + 1]!, m.normals[i + 2]!)).toBeCloseTo(1, 4);
}

describe('solidRects (the rectangle decomposition)', () => {
  it('covers exactly the rectangle minus the holes, stacked and elevated apertures included, without overlap', () => {
    const holes = [
      { u0: 1, u1: 2, y0: 0, y1: 2.2 },
      { u0: 1.2, u1: 1.8, y0: 2.6, y1: 3.4 }, // stacked over the first, with wall between
      { u0: 3, u1: 4.5, y0: 1.1, y1: 2 },
    ];
    const rects = solidRects(0, 6, 0, 4, holes);
    const holeArea = 1 * 2.2 + 0.6 * 0.8 + 1.5 * 0.9;
    expect(rects.reduce((s, r) => s + (r.u1 - r.u0) * (r.y1 - r.y0), 0)).toBeCloseTo(24 - holeArea, 9);
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const ox = Math.min(rects[i]!.u1, rects[j]!.u1) - Math.max(rects[i]!.u0, rects[j]!.u0), oy = Math.min(rects[i]!.y1, rects[j]!.y1) - Math.max(rects[i]!.y0, rects[j]!.y0);
      expect(ox > 1e-9 && oy > 1e-9).toBe(false);
    }
    for (const r of rects) for (const h of holes) expect(Math.min(r.u1, h.u1) - Math.max(r.u0, h.u0) > 1e-9 && Math.min(r.y1, h.y1) - Math.max(r.y0, h.y0) > 1e-9).toBe(false);
    expect(solidRects(0, 2, 0, 2, [{ u0: -1, u1: 5, y0: -1, y1: 5 }])).toEqual([]);
    expect(solidRects(0, 2, 0, 0, [])).toEqual([]);
  });
});

describe('envelopeMeshes: the skin', () => {
  const w = opening('w', { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.1, offset: 1, sillHeight: 0.9 });
  const d = opening('d', { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 1 });
  const h = home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, openings: [w, d] })], 1);
  const env = buildEnvelope(h, t);

  it('HIGH: the skin is the facade minus the openings (exact area), the plinth and band are the same wall in their own slots', () => {
    const m = envelopeMeshes(env, [], [], null, 'HIGH');
    const s = slotsOf(m, 'L0');
    const wall = 2 * (10.6 + 6.6) * 2.7; // base -0.1 up to the flat cap top 2.6
    const holes = 1.2 * 1.1 + 0.9 * 2.1;
    expect(area(s.skin) + area(s.plinth) + area(s.band)).toBeCloseTo(wall - holes, 3); // (positions are snapped to 10 micrometres)
    expect(area(s.plinth)).toBeGreaterThan(0);
    expect(area(s.band)).toBeGreaterThan(0);
    // the band is 0.20 m at the top, the plinth 0.40 m at the ground (less the door gap)
    expect(area(s.band)).toBeCloseTo(2 * (10.6 + 6.6) * 0.2, 3);
    expect(area(s.plinth)).toBeCloseTo(2 * (10.6 + 6.6) * 0.4 - 0.9 * 0.3, 3); // the door starts at the floor, 0.1 above the base slab
  });

  it('HIGH: reveals, recessed glass, frame bars and a mullion; the glass lies 0.25 m behind the outer face', () => {
    const s = slotsOf(envelopeMeshes(env, [], [], null, 'HIGH'), 'L0');
    expect(triCount(s.reveal!)).toBe(16); // two openings x four reveal quads
    const north = env.segments.find((x) => x.openings.some((o) => o.openingId === 'w'))!;
    // glass quads of the window: z = -0.3 + 0.25
    let found = false;
    for (let i = 0; i < triCount(s.glass!); i++) {
      const [a] = tri(s.glass!, i);
      if (Math.abs(a![2] - (-0.3 + 0.25)) < 1e-4 && a![1] >= 0.9 - 1e-6 && a![1] <= 2.0 + 1e-6) found = true;
    }
    expect(north.normal[1]).toBeCloseTo(-1, 9);
    expect(found).toBe(true);
    expect(triCount(s.frame!)).toBeGreaterThan(2); // the bars of the window and the door leaf
    expect(area(s.glass)).toBeCloseTo(1.2 * 1.1, 4);
  });

  it('LOW: the same skin, one flat dark quad per opening 1 cm proud (windows glass, doors frame), no reveals, frames or soffits', () => {
    const m = envelopeMeshes(env, [], [], null, 'LOW');
    const s = slotsOf(m, 'L0');
    expect(s.reveal).toBeUndefined();
    expect(s.soffit).toBeUndefined();
    expect(triCount(s.glass!)).toBe(2);
    expect(triCount(s.frame!)).toBe(2);
    expect(area(s.glass)).toBeCloseTo(1.2 * 1.1, 4);
    expect(area(s.frame)).toBeCloseTo(0.9 * 2.1, 4);
    for (let i = 0; i < 3; i++) expect(tri(s.glass!, 0)[i]![2]).toBeCloseTo(-0.3 - 0.01, 5);
    expect(area(s.skin) + area(s.plinth) + area(s.band)).toBeCloseTo(2 * (10.6 + 6.6) * 2.7 - 1.2 * 1.1 - 0.9 * 2.1, 3);
  });

  it('is valid: finite, indexed, unit normals; HIGH is heavier than LOW', () => {
    for (const detail of ['HIGH', 'LOW'] as const) for (const mesh of allMeshes(envelopeMeshes(env, [], [], null, detail))) validMesh(mesh);
    expect(envelopeStats(envelopeMeshes(env, [], [], null, 'HIGH')).triangles).toBeGreaterThan(envelopeStats(envelopeMeshes(env, [], [], null, 'LOW')).triangles);
  });

  it('a soffit closes the underside of an overhanging upper storey (HIGH only)', () => {
    const o = home([room({ id: 'a', levelId: 'L0', x: 0, z: 0, w: 5, d: 5 }), room({ id: 'b', levelId: 'L1', x: -1.5, z: 0, w: 8, d: 5 })]);
    const e = buildEnvelope(o, t);
    const high = envelopeMeshes(e, [], [], null, 'HIGH');
    expect(area(slotsOf(high, 'L1').soffit)).toBeCloseTo((8.6 - 5.6) * 5.6, 3);
    expect(slotsOf(envelopeMeshes(e, [], [], null, 'LOW'), 'L1').soffit).toBeUndefined();
  });
});

describe('envelopeMeshes: roofs', () => {
  const env = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6 })], 1), t);

  it.each(['FLAT', 'GABLE', 'HIP', 'SHED'] as const)('%s: the roof is a closed, consistently wound solid (every edge shared by exactly two triangles) of the right volume', (type) => {
    const roofs = buildRoofs(env, roofOf(type));
    expect(roofs).toHaveLength(1);
    const m = envelopeMeshes(env, [], roofs, roofOf(type), 'HIGH');
    const s = slotsOf(m, 'L0');
    const solid = [s.roof!, s.soffit!];
    const { edges, bad } = edgeUses(solid);
    expect(edges).toBeGreaterThan(8);
    expect(bad).toBe(0);
    // volume = projected area x vertical thickness (the flat cap edge stands 3 mm outside)
    const r = roofs[0]!;
    const proj = type === 'FLAT' ? (10.6 + 0.006) * (6.6 + 0.006) : 11.6 * 7.6;
    expect(volume(solid)).toBeCloseTo(proj * r.thickness, 2);
    expect(volume(solid)).toBeGreaterThan(0); // outward normals
    for (const mesh of solid) validMesh(mesh);
  });

  it('S1b: a gable on an L shape is a winged roof, closed; a pitched roof of a shape that stays refused (a diagonal wall) is the flat fallback, closed as well', () => {
    const l = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, polygon: [[0, 0], [10, 0], [10, 3], [4, 3], [4, 6], [0, 6]] })], 1), t);
    const roofs = buildRoofs(l, roofOf('GABLE'));
    expect(roofs[0]!.fallback).toBe(false);
    expect(roofs[0]!.wings).toHaveLength(2);
    const w = slotsOf(envelopeMeshes(l, [], roofs, roofOf('GABLE'), 'HIGH'), 'L0');
    expect(edgeUses([w.roof!, w.soffit!]).bad).toBe(0);
    const diag = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, polygon: [[0, 0], [10, 0], [10, 3], [4, 3], [4, 6], [2, 7], [0, 6]] })], 1), t);
    const flat = buildRoofs(diag, roofOf('GABLE'));
    expect(flat[0]!.fallback).toBe(true);
    const s = slotsOf(envelopeMeshes(diag, [], flat, roofOf('GABLE'), 'HIGH'), 'L0');
    expect(edgeUses([s.roof!, s.soffit!]).bad).toBe(0);
  });

  it('a SHED roof on an L shape is closed too (non-convex face, no creases)', () => {
    const l = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 10, d: 6, polygon: [[0, 0], [10, 0], [10, 3], [4, 3], [4, 6], [0, 6]] })], 1), t);
    const roofs = buildRoofs(l, roofOf('SHED'));
    const s = slotsOf(envelopeMeshes(l, [], roofs, roofOf('SHED'), 'HIGH'), 'L0');
    expect(edgeUses([s.roof!, s.soffit!]).bad).toBe(0);
  });

  it('the gable ends rise from the eave to the ridge in the skin slot: two triangles of half span x rise / 2 each', () => {
    const roofs = buildRoofs(env, roofOf('GABLE'));
    const s = slotsOf(envelopeMeshes(env, [], roofs, roofOf('GABLE'), 'HIGH'), 'L0');
    const eave = env.levels[0]!.capTopY;
    const above = area(s.skin, (cy) => cy > eave + 1e-6);
    expect(above).toBeCloseTo(2 * 0.5 * 6.6 * 3.3 * Math.tan((30 * Math.PI) / 180), 4);
    // a hip roof has none
    const hip = envelopeMeshes(env, [], buildRoofs(env, roofOf('HIP')), roofOf('HIP'), 'HIGH');
    expect(area(slotsOf(hip, 'L0').skin, (cy) => cy > eave + 1e-6)).toBeCloseTo(0, 9);
  });

  it('a flat roof carries the parapet (0.5 m) on its free runs, and the setbacks of a stepped home get terraces', () => {
    const roofs = buildRoofs(env, roofOf('FLAT'));
    const s = slotsOf(envelopeMeshes(env, [], roofs, roofOf('FLAT'), 'HIGH'), 'L0');
    const eave = env.levels[0]!.capTopY;
    let top = -Infinity;
    for (const v of s.parapet!.positions.filter((_, i) => i % 3 === 1)) top = Math.max(top, v);
    expect(top).toBeCloseTo(eave + 0.5, 5);
    expect(triCount(s.parapet!)).toBe(4 * 10); // four runs, five quads each
    const stepped = buildEnvelope(setbackHome(), t);
    const m = envelopeMeshes(stepped, [], buildRoofs(stepped, null), null, 'HIGH');
    for (const id of ['L0', 'L1', 'L2']) expect(slotsOf(m, id).roof).toBeDefined();
    expect(slotsOf(m, 'L0').parapet).toBeDefined(); // terrace guard on the free edges
  });

  it('LOW leaves out the roof underside but keeps top and rim', () => {
    const roofs = buildRoofs(env, roofOf('GABLE'));
    const low = slotsOf(envelopeMeshes(env, [], roofs, roofOf('GABLE'), 'LOW'), 'L0');
    expect(low.soffit).toBeUndefined();
    expect(low.roof).toBeDefined();
  });
});

describe('envelopeMeshes: balconies', () => {
  const door = opening('door', { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 3 });
  const outdoor = (over: Partial<Parameters<typeof room>[0]> = {}) => room({ id: 'b', kind: 'OUTDOOR', roomType: 'OUTDOOR', levelId: 'L1', x: 2, z: 6, w: 3.6, d: 1.8, ceiling: 2.4, ...over });
  const base = (extra = [outdoor()]) => home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6 }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 8, d: 6, openings: [door] }), ...extra], 2);
  const run = (h: DollhouseInput, style: 'SOLID' | 'RAILING' = 'SOLID', doorAnswers?: Record<string, 'BALCONY'>) => {
    const env = buildEnvelope(h, { ...t, doorAnswers });
    const b = balconies(h, env, { guardStyle: style });
    return { env, b, m: envelopeMeshes(env, b, [], null, 'HIGH') };
  };
  const inside = (p: Vec2, slab: Vec2[], pad: number) => inMulti(p, [[slab]]) || slab.some((q, i) => { const r = slab[(i + 1) % slab.length]!; const l = Math.hypot(r[0] - q[0], r[1] - q[1]); return Math.abs(((r[0] - q[0]) * (q[1] - p[1]) - (r[1] - q[1]) * (q[0] - p[0])) / l) < pad && Math.min(q[0], r[0]) - pad <= p[0] && p[0] <= Math.max(q[0], r[0]) + pad && Math.min(q[1], r[1]) - pad <= p[1] && p[1] <= Math.max(q[1], r[1]) + pad; });

  it('the slab is a top face at the floor height with a 0.15 m edge on the free sides', () => {
    const { b, m } = run(base());
    const s = slotsOf(m, 'L1');
    expect(b[0]!.slab).not.toBeNull();
    expect(area(s.band, (cy) => Math.abs(cy - 2.8) < 1e-6)).toBeGreaterThan(3.6 * 1.8 - 0.01); // the top face (plus nothing else at that height)
    expect(s.band!.positions.some((_, i) => i % 3 === 1 && Math.abs(s.band!.positions[i]! - (2.8 - 0.15)) < 1e-6)).toBe(true);
  });

  it('a SOLID guard stands inside the slab, 1.10 m high, in the parapet slot', () => {
    const { b, m } = run(base());
    const s = slotsOf(m, 'L1');
    const slab = b[0]!.slab!;
    expect(s.parapet).toBeDefined();
    const pos = s.parapet!.positions;
    let top = -Infinity, bottom = Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      expect(inside([pos[i]!, pos[i + 2]!], slab, 0.02)).toBe(true);
      top = Math.max(top, pos[i + 1]!);
      bottom = Math.min(bottom, pos[i + 1]!);
    }
    expect(top).toBeCloseTo(2.8 + 1.1, 5);
    expect(bottom).toBeCloseTo(2.8, 5);
  });

  it('a RAILING guard is built with rails in the guard slot, inside the slab outline', () => {
    const { b, m } = run(base(), 'RAILING');
    const s = slotsOf(m, 'L1');
    expect(s.guard).toBeDefined();
    expect(s.parapet).toBeUndefined();
    const pos = s.guard!.positions;
    for (let i = 0; i < pos.length; i += 3) {
      expect(inside([pos[i]!, pos[i + 2]!], b[0]!.slab!, 0.12)).toBe(true);
      expect(pos[i + 1]!).toBeGreaterThanOrEqual(2.8 - 0.01);
      expect(pos[i + 1]!).toBeLessThanOrEqual(2.8 + 1.2);
    }
    validMesh(s.guard!);
  });

  it('a glazed balcony has glass from the slab to the ceiling height and a roof slab', () => {
    const ops = [opening('w1', { wallIndex: 1, type: 'WINDOW', width: 1.2, height: 1.4, offset: 0.3, sillHeight: 0.8 })];
    const { b, m } = run(base([outdoor({ openings: ops })]));
    expect(b[0]!.kind).toBe('GLAZED');
    const s = slotsOf(m, 'L1');
    expect(s.glass).toBeDefined();
    let lo = Infinity, hi = -Infinity;
    for (let i = 1; i < s.glass!.positions.length; i += 3) { lo = Math.min(lo, s.glass!.positions[i]!); hi = Math.max(hi, s.glass!.positions[i]!); }
    expect(lo).toBeCloseTo(2.8, 5);
    expect(hi).toBeCloseTo(2.8 + 2.4, 5);
    expect(area(s.band, (cy) => Math.abs(cy - (2.8 + 2.4 + 0.1)) < 1e-6)).toBeGreaterThan(3.6 * 1.8 - 0.01);
  });

  it('a French guard across an unscanned balcony door (answered BALCONY) is a railing at the opening, 1.10 m high, and no slab; unanswered there is none', () => {
    expect(run(base([])).b).toEqual([]); // S1b: asked, not invented
    expect(slotsOf(run(base([])).m, 'L1').guard).toBeUndefined();
    const { b, m } = run(base([]), 'SOLID', { [door.id]: 'BALCONY' });
    expect(b).toHaveLength(1);
    expect(b[0]!.kind).toBe('FRENCH_GUARD');
    const s = slotsOf(m, 'L1');
    expect(s.guard).toBeDefined();
    expect(b[0]!.slab).toBeNull(); // no slab is invented
    expect(s.parapet).toBeUndefined();
    const pos = s.guard!.positions;
    let hi = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      hi = Math.max(hi, pos[i + 1]!);
      expect(pos[i + 2]!).toBeGreaterThan(6.3 - 0.5); // at the south face (z = 6.3)
      expect(pos[i + 2]!).toBeLessThan(6.3 + 0.1);
      expect(pos[i]!).toBeGreaterThan(4.1 - 0.1);
      expect(pos[i]!).toBeLessThan(5.0 + 0.1);
    }
    expect(hi).toBeLessThan(2.8 + 1.25);
    expect(hi).toBeGreaterThan(2.8 + 1.0);
  });
});

describe('envelopeMeshes: budgets, purity, motion', () => {
  const EVIM = evim as unknown as DollhouseInput;

  it('Evim: valid meshes within the budget at both details, at most 6 draw calls per level, every slot has a material group', () => {
    const e = buildEnvelope(EVIM, { wallThickness: 0.3, stairs: [] });
    const b = balconies(EVIM, e);
    const roofs = buildRoofs(e, null);
    const high = envelopeMeshes(e, b, roofs, null, 'HIGH');
    const low = envelopeMeshes(e, b, roofs, null, 'LOW');
    const hs = envelopeStats(high), ls = envelopeStats(low);
    expect(hs.triangles).toBeGreaterThan(ls.triangles);
    expect(hs.triangles).toBeLessThanOrEqual(ENVELOPE_BUDGET.trianglesHigh);
    expect(ls.triangles).toBeLessThanOrEqual(ENVELOPE_BUDGET.trianglesLow);
    expect(hs.maxDrawCallsPerLevel).toBeLessThanOrEqual(ENVELOPE_BUDGET.drawCallsPerLevel);
    expect(ls.maxDrawCallsPerLevel).toBeLessThanOrEqual(ENVELOPE_BUDGET.drawCallsPerLevel);
    for (const m of allMeshes(high)) validMesh(m);
    for (const l of [...high.levels, ...low.levels]) for (const name of Object.keys(l.slots)) expect(ENVELOPE_SLOT_MATERIAL[name as EnvelopeSlot]).toBeDefined();
    expect(high.levels.map((l) => l.levelId)).toEqual(e.levels.map((l) => l.levelId));
  });

  it('a four-level home with 40 openings stays within 25 000 / 8 000 triangles and 6 draw calls per level', () => {
    const wins = (p: string) => Array.from({ length: 10 }, (_, i) => opening(`${p}${i}`, { wallIndex: i % 2 === 0 ? 0 : 2, type: 'WINDOW', width: 1.2, height: 1.2, offset: 1 + Math.floor(i / 2) * 2.2, sillHeight: 0.8 }));
    const spaces = [0, 1, 2, 3].map((i) => room({ id: `r${i}`, levelId: `L${i}`, x: 0, z: 0, w: 14, d: 9, openings: wins(`w${i}-`) }));
    const h = home(spaces, 4);
    const e = buildEnvelope(h, t);
    const roofs = buildRoofs(e, null);
    const high = envelopeStats(envelopeMeshes(e, [], roofs, null, 'HIGH'));
    const low = envelopeStats(envelopeMeshes(e, [], roofs, null, 'LOW'));
    expect(e.segments.flatMap((s) => s.openings)).toHaveLength(40);
    expect(high.triangles).toBeLessThanOrEqual(ENVELOPE_BUDGET.trianglesHigh);
    expect(low.triangles).toBeLessThanOrEqual(ENVELOPE_BUDGET.trianglesLow);
    expect(high.maxDrawCallsPerLevel).toBeLessThanOrEqual(6);
  });

  it('is deterministic and pure: deep-frozen inputs, equal output twice', () => {
    const e = deepFreeze(buildEnvelope(EVIM, { wallThickness: 0.3, stairs: [] }));
    const b = deepFreeze(balconies(EVIM, e));
    const r = deepFreeze(buildRoofs(e, null));
    const a = envelopeMeshes(e, b, r, null, 'HIGH');
    expect(envelopeMeshes(e, b, r, null, 'HIGH')).toEqual(a);
  });

  it('never throws on empty or broken input', () => {
    expect(envelopeMeshes({ thickness: { value: 0.3, source: 'DEFAULT' }, floorAboveGround: 0, levels: [], segments: [], entrance: null, undecidedDoors: [], staleDoorAnswers: [], notes: [] }, [], [], null, 'HIGH')).toEqual({ detail: 'HIGH', levels: [] });
    const e = buildEnvelope(home([room({ id: 'a', x: 0, z: 0, w: 4, d: 4 })], 1), t);
    const roofs = buildRoofs(e, null).map((r) => ({ ...r, cells: [{ ring: [[Number.NaN, 0], [1, 0], [1, 1]] as Vec2[], holes: [], plane: [0, 0, Number.NaN] as [number, number, number] }] }));
    const bad = [{ id: 'x', spaceId: 'x', levelId: 'L0', kind: 'OPEN', support: 'CANTILEVER', slab: [[0, 0], [Number.NaN, 1], [2, 2]], slabY: 1, slabThickness: 0.15, depth: 1, edges: [], segmentIds: [], guard: null, glazedHeight: null, hint: null, french: null, notes: [] }] as never;
    expect(() => envelopeMeshes(e, bad, roofs, null, 'HIGH')).not.toThrow();
    expect(envelopeStats({ detail: 'LOW', levels: [] })).toEqual({ triangles: 0, drawCalls: 0, maxDrawCallsPerLevel: 0 });
  });

  it('a rigid motion of the whole home leaves triangle counts per slot and areas unchanged (16 angles)', () => {
    const w = opening('w', { wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.1, offset: 1, sillHeight: 0.9 });
    const door = opening('door', { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 3 });
    const base = home(
      [
        room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6, openings: [w] }),
        room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 8, d: 6, openings: [door, opening('w2', { wallIndex: 0, type: 'WINDOW', width: 1, height: 1, offset: 2, sillHeight: 0.5 })] }),
        room({ id: 'b', kind: 'OUTDOOR', roomType: 'OUTDOOR', levelId: 'L1', x: 2, z: 6, w: 3.6, d: 1.8, ceiling: 2.4 }),
      ],
      2,
    );
    const stats = (h: DollhouseInput) => {
      const e = buildEnvelope(h, t);
      const m = envelopeMeshes(e, balconies(h, e), buildRoofs(e, null), null, 'HIGH');
      const per: Record<string, [number, number]> = {};
      for (const l of m.levels) for (const [name, mesh] of Object.entries(l.slots) as [string, MeshData][]) per[`${l.levelId}/${name}`] = [triCount(mesh), area(mesh)];
      return per;
    };
    const ref = stats(base);
    expect(Object.keys(ref).length).toBeGreaterThan(8);
    for (let k = 0; k < 16; k++) {
      const m = stats(movedHome(base, (k * Math.PI) / 8, 3.3, -5.1));
      expect(Object.keys(m).sort()).toEqual(Object.keys(ref).sort());
      for (const [name, [n, a]] of Object.entries(ref)) {
        expect(m[name]![0], name).toBe(n);
        expect(m[name]![1], name).toBeCloseTo(a, 2);
      }
    }
  });

  it('the numbers of Evim', () => {
    const e = buildEnvelope(EVIM, { wallThickness: 0.3, stairs: [] });
    const high = envelopeStats(envelopeMeshes(e, balconies(EVIM, e), buildRoofs(e, null), null, 'HIGH'));
    expect(high.triangles).toBeGreaterThan(200);
  });
});
