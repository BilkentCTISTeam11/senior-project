import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { homeDollhouse, type DollhouseInput } from './homeDollhouse';
import { homePlan, type HomePlanConnection, type HomePlanInput } from './homePlan';
import { signedArea } from './polygon';
import { stairLayout, stairMesh, stairWarnings, type StairInput, type StairStepInput } from './stairs';

const base: StairInput = { version: 1, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 };
const near = (p: readonly number[], q: readonly number[]) => p.forEach((v, i) => expect(v).toBeCloseTo(q[i]!, 9));
const area = (p: Vec2[]) => Math.abs(signedArea(p));
const codes = (w: { code: string }[]) => w.map((x) => x.code);
const bbox = (ps: Vec2[]) => ({
  minX: Math.min(...ps.map((p) => p[0])), maxX: Math.max(...ps.map((p) => p[0])),
  minZ: Math.min(...ps.map((p) => p[1])), maxZ: Math.max(...ps.map((p) => p[1])),
});

describe('stairLayout: straight', () => {
  const p: StairInput = { ...base, width: 0.9 };
  const l = stairLayout(p, 0, 2.8);
  it('gives 14 risers of 0.20 m and 13 treads', () => {
    expect(l.flights).toHaveLength(1);
    expect(l.flights[0]!.risers).toHaveLength(14);
    expect(l.flights[0]!.treads).toHaveLength(13);
    expect(l.rises).toHaveLength(14);
    l.rises.forEach((r) => expect(r).toBeCloseTo(0.2, 9));
    expect(l.flights[0]!.risers[0]!.y0).toBeCloseTo(0, 9);
    expect(l.flights[0]!.risers[13]!.y1).toBeCloseTo(2.8, 9);
    expect(l.flights[0]!.treads[0]!.y).toBeCloseTo(0.2, 9);
    expect(l.landings).toHaveLength(0);
  });
  it('is 13 x 0.25 long and walks toward +X for direction 0', () => {
    expect(area(l.footprint)).toBeCloseTo(13 * 0.25 * 0.9, 9);
    near(l.flights[0]!.risers[0]!.at, [0, 0]);
    near(l.flights[0]!.risers[13]!.at, [3.25, 0]);
    near(l.arrow[0]!, [0, 0]);
    near(l.arrow[l.arrow.length - 1]!, [3.25, 0]);
    const [a, b] = l.topEdge;
    near([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], [3.25, 0]);
    expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeCloseTo(0.9, 9);
  });
  it('walks toward -Z for direction pi/2 (rotateY([1,0], pi/2) = [0,-1])', () => {
    const r = stairLayout({ ...p, direction: Math.PI / 2, origin: [1, 2] }, 0, 2.8);
    near(r.arrow[0]!, [1, 2]);
    near(r.arrow[r.arrow.length - 1]!, [1, 2 - 3.25]);
    near(r.flights[0]!.dir, [0, -1]);
    expect(area(r.footprint)).toBeCloseTo(13 * 0.25 * 0.9, 9);
  });
  it('adds bottom and top landings to the footprint and the landing list', () => {
    const r = stairLayout({ ...p, bottomLanding: 1, topLanding: 0.5 }, 0, 2.8);
    expect(r.landings.map((x) => x.kind)).toEqual(['BOTTOM', 'TOP']);
    expect(r.landings[0]!.y).toBe(0);
    expect(r.landings[1]!.y).toBeCloseTo(2.8, 9);
    expect(area(r.footprint)).toBeCloseTo((1 + 3.25 + 0.5) * 0.9, 9);
    near(r.arrow[0]!, [-1, 0]);
    near(r.flights[0]!.risers[0]!.at, [0, 0]);
  });
  it('shifts tread fronts forward by the nosing', () => {
    const r = stairLayout({ ...p, nosing: 0.03 }, 0, 2.8);
    const b = bbox(r.flights[0]!.treads[1]!.polygon);
    expect(b.minX).toBeCloseTo(0.25 - 0.03, 9);
    expect(b.maxX).toBeCloseTo(0.5, 9);
    // the footprint includes the first tread's nosing
    expect(bbox(r.footprint).minX).toBeCloseTo(-0.03, 9);
    expect(area(r.footprint)).toBeCloseTo((13 * 0.25 + 0.03) * 0.9, 9);
  });
});

describe('stairLayout: L', () => {
  const p: StairInput = { ...base, type: 'L', riserCount: 10, flightSplit: 5, width: 1, treadDepth: 0.25 };
  it('turns left: landing at 5 x 0.2, flight 2 walks toward the left of +X (-Z)', () => {
    const l = stairLayout(p, 0, 2);
    expect(l.flights).toHaveLength(2);
    expect(l.flights[0]!.risers).toHaveLength(5);
    expect(l.flights[1]!.risers).toHaveLength(5);
    expect(l.landings).toHaveLength(1);
    expect(l.landings[0]!.kind).toBe('MID');
    expect(l.landings[0]!.y).toBeCloseTo(1, 9);
    expect(area(l.landings[0]!.polygon)).toBeCloseTo(1, 9);
    expect(l.flights[1]!.risers[0]!.y0).toBeCloseTo(1, 9);
    expect(l.flights[1]!.risers[4]!.y1).toBeCloseTo(2, 9);
    near(l.flights[1]!.dir, [0, -1]);
    // flight 1 ends at u=1; landing centre u=1.5; flight 2 starts at the left edge z=-0.5
    near(l.flights[1]!.start, [1.5, -0.5]);
    near(l.flights[1]!.risers[4]!.at, [1.5, -0.5 - 1]);
    expect(area(l.footprint)).toBeCloseTo(2 + 1, 9);
    near(l.arrow[l.arrow.length - 1]!, [1.5, -1.5]);
    near(l.topEdge[0], [1, -1.5]);
  });
  it('turns right: mirrored toward +Z', () => {
    const l = stairLayout({ ...p, turn: 'RIGHT' }, 0, 2);
    near(l.flights[1]!.dir, [0, 1]);
    near(l.flights[1]!.start, [1.5, 0.5]);
    near(l.flights[1]!.risers[4]!.at, [1.5, 1.5]);
    expect(area(l.footprint)).toBeCloseTo(3, 9);
  });
  it('clamps landingDepth below the width up to the width', () => {
    const l = stairLayout({ ...p, landingDepth: 0.5 }, 0, 2);
    expect(area(l.landings[0]!.polygon)).toBeCloseTo(1, 9);
    expect(area(l.footprint)).toBeCloseTo(3, 9);
  });
  it('honours landingDepth and a non-default split', () => {
    const l = stairLayout({ ...p, flightSplit: 3, landingDepth: 1.4 }, 0, 2);
    expect(l.flights[0]!.risers).toHaveLength(3);
    expect(l.flights[1]!.risers).toHaveLength(7);
    expect(l.landings[0]!.y).toBeCloseTo(0.6, 9);
    expect(area(l.landings[0]!.polygon)).toBeCloseTo(1.4, 9);
  });
});

describe('stairLayout: U', () => {
  const p: StairInput = { ...base, type: 'U', riserCount: 10, flightSplit: 5, width: 1, treadDepth: 0.25, flightGap: 0.1, landingDepth: 1 };
  it('offsets flight 2 by width + gap and walks back parallel', () => {
    const l = stairLayout(p, 0, 2);
    expect(l.landings[0]!.y).toBeCloseTo(1, 9);
    expect(area(l.landings[0]!.polygon)).toBeCloseTo(2.1 * 1, 9);
    near(l.flights[1]!.dir, [-1, 0]);
    near(l.flights[1]!.start, [1, -1.1]); // left of +X is -Z
    near(l.flights[1]!.risers[4]!.at, [0, -1.1]);
    expect(l.flights[1]!.risers[4]!.y1).toBeCloseTo(2, 9);
    expect(area(l.footprint)).toBeCloseTo(2.1 + 1 + 1, 9);
    near(l.arrow[l.arrow.length - 1]!, [0, -1.1]);
    expect(l.arrow).toHaveLength(4);
  });
  it('turns right and defaults the gap to 0.10 m', () => {
    const { flightGap: _g, ...rest } = p;
    const l = stairLayout({ ...rest, turn: 'RIGHT' }, 0, 2);
    near(l.flights[1]!.start, [1, 1.1]);
    expect(area(l.footprint)).toBeCloseTo(4.1, 9);
  });
  it('closes the well when the gap is 0 and keeps the footprint a simple rectangle-union', () => {
    const l = stairLayout({ ...p, flightGap: 0 }, 0, 2);
    expect(area(l.footprint)).toBeCloseTo(2 + 1 + 1, 9);
  });
  it('includes bottom and top landings in the footprint', () => {
    const l = stairLayout({ ...p, bottomLanding: 0.5, topLanding: 0.6 }, 0, 2);
    expect(l.landings.map((x) => x.kind).sort()).toEqual(['BOTTOM', 'MID', 'TOP']);
    expect(area(l.footprint)).toBeCloseTo(2.1 + 1.5 + 1.6, 9);
  });
});

describe('open vs closed risers, mesh', () => {
  const p: StairInput = { ...base, type: 'L', riserCount: 10, flightSplit: 5, width: 1, bottomLanding: 0.5, topLanding: 0.5 };
  const check = (mesh: ReturnType<typeof stairMesh>) => {
    const vc = mesh.positions.length / 3;
    expect(vc).toBeGreaterThan(0);
    expect(mesh.normals.length).toBe(mesh.positions.length);
    expect(mesh.uvs.length).toBe(vc * 2);
    expect(mesh.indices.length).toBe((vc / 4) * 6);
    for (const arr of [mesh.positions, mesh.normals, mesh.uvs]) arr.forEach((v) => expect(Number.isFinite(v)).toBe(true));
    mesh.indices.forEach((i) => expect(i).toBeLessThan(vc));
    for (let i = 0; i < mesh.normals.length; i += 3) expect(Math.hypot(mesh.normals[i]!, mesh.normals[i + 1]!, mesh.normals[i + 2]!)).toBeCloseTo(1, 5);
  };
  it('builds a finite, consistent mesh', () => {
    const l = stairLayout(p, 0, 2);
    check(stairMesh(l, p));
    check(stairMesh(stairLayout({ ...p, type: 'U' }, 0, 2), { ...p, type: 'U' }));
    check(stairMesh(stairLayout({ ...p, type: 'STRAIGHT', nosing: 0.02 }, 0, 2), p));
  });
  it('drops the riser faces (and thickens the treads) when openRisers', () => {
    const l = stairLayout({ ...p, type: 'STRAIGHT', riserCount: 5 }, 0, 1);
    const closed = stairMesh(l, { width: 1 });
    const open = stairMesh(l, { width: 1, openRisers: true });
    // closed: 4 treads + 5 risers + stringer quads (2 per tread-profile segment) + 2 landings(top only)
    const faces = (m: ReturnType<typeof stairMesh>) => m.positions.length / 12;
    const noLand = { ...p, type: 'STRAIGHT' as const, riserCount: 5, bottomLanding: 0, topLanding: 0 };
    const l2 = stairLayout(noLand, 0, 1);
    const c2 = stairMesh(l2, { width: 1 });
    const o2 = stairMesh(l2, { width: 1, openRisers: true });
    expect(faces(c2)).toBe(4 + 5 + 8);
    expect(faces(o2)).toBe(4 * 6 + 8);
    expect(faces(closed)).toBeGreaterThan(0);
    expect(faces(open)).toBeGreaterThan(0);
    // No face of the closed mesh with a horizontal-facing normal along -X other than risers: the open mesh has none.
    const backFaces = (m: ReturnType<typeof stairMesh>) => {
      let n = 0;
      for (let i = 0; i < m.normals.length; i += 12) if (m.normals[i]! < -0.5) n++;
      return n;
    };
    expect(backFaces(c2)).toBe(5);
    expect(backFaces(o2)).toBe(4); // the tread slabs' own front faces
  });
});

describe('invalid rise', () => {
  it.each([[0, 0.05], [0, 0], [1, 0.5], [0, Number.NaN], [0, Infinity]])('empty layout and mesh, RISE_INVALID for %s..%s', (lo, up) => {
    const l = stairLayout(base, lo, up);
    expect(l).toMatchObject({ flights: [], landings: [], footprint: [], arrow: [], topEdge: null, rises: [] });
    expect(stairMesh(l, base).positions.length).toBe(0);
    expect(codes(stairWarnings(base, lo, up))).toEqual(['RISE_INVALID']);
  });
  it('accepts exactly 0.10 m', () => {
    expect(stairLayout({ ...base, riserCount: 2 }, 0, 0.1).flights).toHaveLength(1);
  });
});

describe('stringers of later flights', () => {
  it('reach down to the lower floor so flight 2 does not float', () => {
    const p: StairInput = { ...base, type: 'L', riserCount: 10, flightSplit: 5 };
    const l = stairLayout(p, 0.3, 2.3);
    expect(l.flights[0]!.baseY).toBeCloseTo(0.3, 9);
    expect(l.flights[1]!.baseY).toBeCloseTo(0.3, 9);
    const m = stairMesh(l, p);
    let minY = Infinity;
    for (let i = 1; i < m.positions.length; i += 3) minY = Math.min(minY, m.positions[i]!);
    expect(minY).toBeCloseTo(0.3, 6);
    // a side face of flight 2 spans from the lower floor to its tread line
    const ys = [] as number[];
    for (let i = 0; i < m.positions.length; i += 12) if (Math.abs(m.normals[i]!) < 1e-6 && Math.abs(m.normals[i + 1]!) < 1e-6) ys.push(Math.max(m.positions[i + 1]!, m.positions[i + 4]!, m.positions[i + 7]!, m.positions[i + 10]!));
    expect(Math.max(...ys)).toBeGreaterThan(1.5);
  });
});

describe('stairWarnings', () => {
  it('is clean for a comfortable straight stair (14 x 0.20, going 0.26: 2R+T = 0.66)', () => {
    expect(stairWarnings({ ...base, width: 0.9, treadDepth: 0.26 }, 0, 2.8)).toEqual([]);
  });
  it('flags each uniform-mode code with its value', () => {
    const w = stairWarnings({ ...base, width: 0.7, riserCount: 12, treadDepth: 0.2 }, 0, 2.88); // rise 0.24
    expect(codes(w).sort()).toEqual(['BLONDEL', 'RISER_HIGH', 'TREAD_SHORT', 'WIDTH_NARROW'].sort());
    expect(w.find((x) => x.code === 'RISER_HIGH')!.value).toBeCloseTo(0.24, 9);
    expect(w.find((x) => x.code === 'TREAD_SHORT')!.value).toBeCloseTo(0.2, 9);
    expect(w.find((x) => x.code === 'WIDTH_NARROW')!.value).toBeCloseTo(0.7, 9);
    expect(w.find((x) => x.code === 'BLONDEL')!.value).toBeCloseTo(0.68, 9);
    const low = stairWarnings({ ...base, width: 1, riserCount: 20, treadDepth: 0.3 }, 0, 2.4); // rise 0.12
    expect(codes(low)).toContain('RISER_LOW');
    expect(stairWarnings({ ...base, width: 0.8, treadDepth: 0.26 }, 0, 2.8)).toEqual([]); // 0.80 is not narrow
  });
  it('flags a mismatched total rise in steps mode (RISER_COUNT) and not in uniform mode', () => {
    const steps: StairStepInput[] = Array.from({ length: 10 }, () => ({ rise: 0.18, going: 0.28 }));
    expect(codes(stairWarnings({ ...base, steps }, 0, 2.0))).toContain('RISER_COUNT'); // 1.8 vs 2.0
    expect(codes(stairWarnings({ ...base, steps }, 0, 1.8))).not.toContain('RISER_COUNT');
    expect(codes(stairWarnings(base, 0, 2.8))).not.toContain('RISER_COUNT');
  });
  it('evaluates RISER_UNEVEN per flight and Blondel per run between flats', () => {
    // flight 1 even at 0.18 / flight 2 even at 0.20 would be fine per flight even if the two differ:
    const steps: StairStepInput[] = [
      { rise: 0.17, going: 0.29 }, { rise: 0.17, going: 0.29, flatAfter: 1 }, { rise: 0.17, going: 0.29 }, { rise: 0.17, going: 0.29 },
    ];
    const w = stairWarnings({ ...base, steps }, 0, 0.68);
    expect(codes(w)).not.toContain('RISER_UNEVEN');
    expect(codes(w)).not.toContain('BLONDEL'); // 2*0.17 + 0.29 = 0.63 in both runs
    const bad = stairWarnings({ ...base, steps: [{ rise: 0.17, going: 0.29, flatAfter: 1 }, { rise: 0.17, going: 0.5 }, { rise: 0.17, going: 0.5 }] }, 0, 0.51);
    // run 2 = risers 1..2 with one going 0.5: 2*0.17 + 0.5 = 0.84
    expect(bad.find((x) => x.code === 'BLONDEL')!.value).toBeCloseTo(0.84, 9);
    // the step before a flat is left out of the run, rise and going alike: only the 0.5 going counts, not 0.29
    const pair = stairWarnings({ ...base, steps: [{ rise: 0.3, going: 0.3, flatAfter: 1 }, { rise: 0.17, going: 0.29 }, { rise: 0.17 }] }, 0, 0.64);
    expect(pair.find((x) => x.code === 'BLONDEL')).toBeUndefined(); // 2*0.17 + 0.29 = 0.63
  });
  it('treats L/U flights separately (no HEADROOM code exists)', () => {
    const w = stairWarnings({ ...base, type: 'U', riserCount: 12, treadDepth: 0.26, width: 1 }, 0, 2.4);
    expect(w).toEqual([]);
  });
});

describe('the owner\'s measured outdoor stair (P3-6 section 1 and 5 R1)', () => {
  // Tape list 2026-11-08 (cm): 265 60 120 119 120 120 120 126 63 60 52 61 30 182, total 14.98 m.
  // Interpretation: 265 is the bottom flat (bottomLanding). The other 13 numbers are the horizontal run after riser
  // 1..13 (the last riser lands on the upper floor, so there are 13 treads). A schema going is at most 0.60 m, so a
  // longer run is modelled as a 0.60 m going plus a flat (flatAfter) for the rest: 120 = 60 + 60 flat, 182 = 60 + 122.
  const rises = [30, 19, 21, 19, 18, 18, 18, 18, 18, 19, 19, 21.5, 25, 17].map((c) => c / 100);
  const runs = [60, 120, 119, 120, 120, 120, 126, 63, 60, 52, 61, 30, 182].map((c) => c / 100);
  const steps: StairStepInput[] = rises.map((rise, i) => {
    const run = runs[i];
    if (run === undefined) return { rise }; // the last riser has no tread after it
    const going = Math.min(run, 0.6);
    return { rise, going, ...(run - going > 1e-9 ? { flatAfter: run - going } : {}) };
  });
  const p: StairInput = { ...base, width: 0.8, bottomLanding: 2.65, riserCount: 14, treadDepth: 0.25, steps };
  const upper = 2.805;

  it('warns RISER_HIGH and RISER_UNEVEN, no RISER_COUNT, WIDTH_NARROW only below 0.80 m', () => {
    expect(rises.reduce((a, b) => a + b, 0)).toBeCloseTo(upper, 9);
    const w = stairWarnings(p, 0, upper);
    expect(codes(w)).toContain('RISER_HIGH');
    expect(codes(w)).toContain('RISER_UNEVEN');
    expect(codes(w)).not.toContain('RISER_COUNT');
    expect(w.find((x) => x.code === 'RISER_HIGH')!.value).toBeCloseTo(0.3, 9);
    expect(w.find((x) => x.code === 'RISER_UNEVEN')!.value).toBeCloseTo(0.13, 9);
    // The spec text says WIDTH_NARROW < 0.80, and the owner's stair is exactly 0.80 m: not narrow at 0.80, narrow at 0.79.
    expect(codes(w)).not.toContain('WIDTH_NARROW');
    expect(codes(stairWarnings({ ...p, width: 0.79 }, 0, upper))).toContain('WIDTH_NARROW');
  });
  it('lays out 14 risers, 13 treads, flats and the 2.65 m bottom flat; total run 14.98 m', () => {
    const l = stairLayout(p, 0, upper);
    expect(l.flights[0]!.risers).toHaveLength(14);
    expect(l.flights[0]!.treads).toHaveLength(13);
    expect(l.rises).toEqual(rises);
    expect(l.landings[0]!.kind).toBe('BOTTOM');
    expect(area(l.landings[0]!.polygon)).toBeCloseTo(2.65 * 0.8, 9);
    const b = bbox(l.footprint);
    expect(b.maxX - b.minX).toBeCloseTo(14.98, 9);
    expect(l.flights[0]!.risers[13]!.y1).toBeCloseTo(upper, 9);
    // The 182 cm run is a 0.60 going plus a 1.22 flat.
    const flats = l.landings.filter((x) => x.kind === 'FLAT');
    const longest = Math.max(...flats.map((f) => bbox(f.polygon).maxX - bbox(f.polygon).minX));
    expect(longest).toBeCloseTo(1.22, 9);
    near(l.flights[0]!.risers[13]!.at, [12.33, 0]);
  });
});

describe('homePlan and homeDollhouse ignore STAIR links (until P3-6b)', () => {
  const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
  const room = (id: string) => ({
    id: `r-${id}`, name: id, floorPolygon: rect(4, 3), ceilingHeight: 2.6, openings: [], structureOpenings: [],
    structures: [], raisedAreas: [], invalid: false,
  });
  const sp = (id: string, levelId: string) => ({
    id, levelId, kind: 'STAIR_HALL', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: room(id),
  });
  const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
  const spaces = [sp('a', 'L0'), sp('b', 'L1')];
  const stair = {
    id: 'c1', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false,
    params: { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 },
  } as unknown as HomePlanConnection;
  it('homePlan output is unchanged', () => {
    const without: HomePlanInput = { levels, spaces, connections: [] };
    const withStair: HomePlanInput = { levels, spaces, connections: [stair] };
    for (const id of ['L0', 'L1']) expect(homePlan(withStair, id)).toEqual(homePlan(without, id));
  });
  it('homeDollhouse output is unchanged', () => {
    const without: DollhouseInput = { levels, spaces, connections: [] };
    const withStair: DollhouseInput = { levels, spaces, connections: [stair] };
    expect(homeDollhouse(withStair)).toEqual(homeDollhouse(without));
  });
});
