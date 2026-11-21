import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { homeStairs } from './homeStairs';
import { stairRailings, type RailingPath, type StairRailingsGeometry } from './stairRailings';
import { stairContactWalls, stairWallContact, type StairContactRoom } from './stairWalls';
import { stairLayout, type StairInput } from './stairs';
import evim from './__fixtures__/evimStairHome.json';

/**
 * Explicit wall handrail (owner test 1.4, "Duvar küpeşte" = Sağ showed almost nothing): an explicit side runs the same ranges the
 * auto-wall uses for the winders and the landings (the outer side of the stair), besides the flight parts it always had.
 * The auto-wall output and the explicit output on a side without winders / landings stay byte-identical (golden hashes taken
 * from the code before the fix).
 */
type WH = 'NONE' | 'LEFT' | 'RIGHT' | 'BOTH' | undefined;
const H = 3.2;
const rectPoly = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

const planLen = (p: RailingPath): number => p.points.reduce((s, q, i) => (i === 0 ? 0 : s + Math.hypot(q[0] - p.points[i - 1]![0], q[2] - p.points[i - 1]![2])), 0);
const wallPaths = (g: StairRailingsGeometry | null) => (g ? g.paths.filter((p) => p.kind === 'wall') : []);
const supported = (g: StairRailingsGeometry | null) => wallPaths(g).filter((p) => p.wallSupport?.supported !== false);
const total = (g: StairRailingsGeometry | null) => supported(g).reduce((s, p) => s + planLen(p), 0);
const lengths = (g: StairRailingsGeometry | null) => supported(g).map((p) => planLen(p)).sort((a, b) => a - b);
const round = (_k: string, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v instanceof Float32Array || v instanceof Uint32Array ? Array.from(v, (x) => Math.round(x * 1e6) / 1e6) : v);
const sig = (ps: RailingPath[]) => ps.map((p) => JSON.stringify(p.points, round));
const fingerprint = (g: StairRailingsGeometry | null): string =>
  createHash('sha256')
    .update(JSON.stringify(g && { paths: g.paths, newels: g.newels, brackets: g.brackets, planLines: g.planLines, autoWall: g.autoWall, mesh: g.mesh }, round))
    .digest('hex')
    .slice(0, 16);

// ---- synthetic stairs --------------------------------------------------------------------------------------------------------
const BAL = { kind: 'BALUSTER' as const, height: 0.9, spacing: 0.12 };
const params = (type: 'STRAIGHT' | 'L', wh: WH): StairInput => {
  const base = { version: 2, origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25, railings: { inner: BAL, outer: BAL, ...(wh !== undefined ? { wallHandrail: wh } : {}) } };
  return (type === 'STRAIGHT' ? { ...base, type } : { ...base, type, turn: 'LEFT', flightSplit: 7, landing: { kind: 'LANDING' } }) as unknown as StairInput;
};
const synth = (type: 'STRAIGHT' | 'L', wh: WH, rooms: (p: StairInput) => StairContactRoom[]) => {
  const p = params(type, wh);
  const layout = stairLayout(p, 0, H);
  return { geometry: stairRailings({ layout, params: p, lowerY: 0, upperY: H, wallContact: stairWallContact(layout, p, stairContactWalls(rooms(params(type, undefined)))) }), layout, p };
};
// STRAIGHT walking +X (left edge z = -0.5, right edge z = +0.5): a wall 5 cm outside the right edge only.
const straightRooms = (): StairContactRoom[] => [{ polygon: rectPoly(-1, -3, 6, 0.55) }];
// L with a flat landing (walks +X, turns left, landing x 1.5..2.5, z -0.5..0.5): a room hugging the footprint at 3 cm (the outer side,
// the landing and the far ends against walls) plus two rooms 5 cm from the inner edges of the first flight (z = -0.5) and the second (x = 1.5).
const lRooms = (p: StairInput): StairContactRoom[] => {
  const fp = stairLayout(p, 0, H).footprint;
  const xs = fp.map((q) => q[0]);
  const zs = fp.map((q) => q[1]);
  return [
    { polygon: rectPoly(Math.min(...xs) - 0.03, Math.min(...zs) - 0.03, Math.max(...xs) + 0.03, Math.max(...zs) + 0.03) },
    { polygon: rectPoly(-1, -0.55, 1.45, 3) },
    { polygon: rectPoly(1.45, -3, 3, -0.4) },
  ];
};

// ---- the Evim stair ----------------------------------------------------------------------------------------------------------
const CONN = evim.connections[0]!;
const evimHome = (wh: WH) => {
  const railings: Record<string, unknown> = {
    inner: { kind: 'NONE', height: 1.1, spacing: 0.15, style: 'SQUARE' },
    outer: { kind: 'BALUSTER', height: 1.1, spacing: 0.15, style: 'SQUARE' },
    edgeHeight: 1.1, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'SQUARE' },
  };
  if (wh !== undefined) railings.wallHandrail = wh;
  return { ...evim, connections: [{ ...CONN, params: { ...CONN.params, railings } }] } as never;
};
const evimGeo = (wh: WH) => homeStairs(evimHome(wh))[0]!.railings;

// The three Evim hashes (auto, LEFT, NONE) were re-recorded when `stairwellOpening` began cleaning its outline (stairwell.ts: 7 vertices instead of 17 for
// this rotated stair, started at another vertex). The guard runs are the same except that their order is swapped (guard:2, guard:5) and one run ends up
// to 0.3 mm (one 1 cm sample step of guardRuns) elsewhere (mesh max z 2.05756 -> 2.05727); path and vertex counts, newels and mesh bounds otherwise equal.
describe('auto-wall output is unchanged by the explicit-side fix (golden hashes of the code before the fix)', () => {
  it('Evim U stair, auto', () => expect(fingerprint(evimGeo(undefined))).toBe('67de880a104b8e09'));
  it('STRAIGHT against one wall, auto', () => expect(fingerprint(synth('STRAIGHT', undefined, straightRooms).geometry)).toBe('2c98f0631a99c8b2'));
  it('L with a landing against walls on both sides, auto', () => expect(fingerprint(synth('L', undefined, lRooms).geometry)).toBe('cffc3542039016bd'));
});

describe('explicit sides that have no winder or landing part stay as before (golden hashes)', () => {
  it.each([['NONE', '553434ec95ea1ac9'], ['LEFT', '26019c48bf7b84c9'], ['RIGHT', 'd598a1f821b73f2e'], ['BOTH', 'c2ffd20abd38db8b']] as const)('STRAIGHT %s', (wh, hash) => {
    expect(fingerprint(synth('STRAIGHT', wh, straightRooms).geometry)).toBe(hash);
  });
  it('STRAIGHT: RIGHT is supported (the wall stands on that side), LEFT is not', () => {
    expect(total(synth('STRAIGHT', 'RIGHT', straightRooms).geometry)).toBeGreaterThan(3);
    expect(total(synth('STRAIGHT', 'LEFT', straightRooms).geometry)).toBe(0);
    expect(lengths(synth('STRAIGHT', 'BOTH', straightRooms).geometry)).toEqual(lengths(synth('STRAIGHT', 'RIGHT', straightRooms).geometry));
  });
  it('Evim LEFT (the inner side of a left turn: no winder part)', () => expect(fingerprint(evimGeo('LEFT'))).toBe('5bf33e0277079b27'));
  it('Evim NONE', () => expect(fingerprint(evimGeo('NONE'))).toBe('7a089a3ed22da02a'));
});

describe('Evim U stair (LEFT turn, 4 winders per quarter): an explicit side gives at least what auto gives on it', () => {
  const auto = evimGeo(undefined);
  const right = evimGeo('RIGHT');
  const left = evimGeo('LEFT');
  const bothG = evimGeo('BOTH');
  it('auto stands against a wall on the right only', () => {
    expect(auto!.autoWall.right).toBe(true);
    expect(auto!.autoWall.left).toBe(false);
    expect(total(auto)).toBeGreaterThan(5);
  });
  it('RIGHT: every winder / landing length auto draws is drawn, and the supported total is not below auto (at most the full flight lengths above it)', () => {
    const big = (g: StairRailingsGeometry | null) => lengths(g).filter((l) => l > 1);
    expect(big(right).length).toBe(big(auto).length);
    big(auto).forEach((l, i) => expect(big(right)[i]!).toBeCloseTo(l, 6));
    expect(total(right)).toBeGreaterThanOrEqual(total(auto) - 0.05);
    // the flight parts are the whole 0.45 m flights (as before), auto cuts them to the 0.35 / 0.30 m contact stretches
    expect(total(right) - total(auto)).toBeLessThan(0.3);
    expect(supported(right).every((p) => p.wallSupport!.brackets.length >= 2)).toBe(true);
  });
  it('LEFT gives what auto gives on the left (nothing: no wall there)', () => {
    expect(total(left)).toBe(0);
    expect(total(left)).toBeLessThanOrEqual(total(auto) - total(auto)); // auto has no left part
    expect(wallPaths(left).every((p) => p.wallSupport?.supported === false)).toBe(true);
  });
  it('BOTH is the union of LEFT and RIGHT', () => {
    const sig = (g: StairRailingsGeometry | null) => wallPaths(g).map((p) => JSON.stringify(p.points, round)).sort();
    expect(sig(bothG)).toEqual([...sig(left), ...sig(right)].sort());
    expect(total(bothG)).toBeCloseTo(total(left) + total(right), 6);
    expect(wallPaths(bothG).length).toBe(wallPaths(left).length + wallPaths(right).length);
  });
  it('the winder part is in the plan lines of RIGHT and BOTH, not of LEFT or NONE; unsupported parts are not drawn', () => {
    const planLen2 = (g: StairRailingsGeometry | null) => g!.planLines.wall.lower.reduce((s, l) => s + l.reduce((a, q, i) => (i ? a + Math.hypot(q[0] - l[i - 1]![0], q[1] - l[i - 1]![1]) : 0), 0), 0);
    expect(planLen2(right)).toBeCloseTo(total(right), 6);
    expect(planLen2(bothG)).toBeCloseTo(total(bothG), 6);
    expect(planLen2(left)).toBe(0);
    expect(planLen2(evimGeo('NONE'))).toBe(0);
  });
});

describe('L stair with a flat landing against walls on both sides', () => {
  // A LEFT turn: the right side of the walking direction is the outer side (landing included), the left side is the inner side.
  const contact = (() => {
    const p = params('L', undefined);
    const layout = stairLayout(p, 0, H);
    expect(layout.landings.some((l) => l.kind === 'MID')).toBe(true);
    return stairWallContact(layout, p, stairContactWalls(lRooms(p)));
  })();
  const landingLen = contact.landings.reduce((s, r) => s + r.length, 0);
  const auto = synth('L', undefined, lRooms).geometry;
  const right = synth('L', 'RIGHT', lRooms).geometry;
  const left = synth('L', 'LEFT', lRooms).geometry;
  const bothG = synth('L', 'BOTH', lRooms).geometry;
  it('has landing contact and walls on both flight sides', () => {
    expect(landingLen).toBeGreaterThan(1);
    expect(contact.flights.some((f) => f.left.length > 0)).toBe(true);
    expect(contact.flights.some((f) => f.right.length > 0)).toBe(true);
  });
  it('RIGHT runs along the landing ranges like auto does (the same paths)', () => {
    const matched = wallPaths(auto).filter((a) => sig(wallPaths(right)).includes(JSON.stringify(a.points, round)));
    // the landing range (and the flight sides that stand against a wall over their whole length) are the same paths
    expect(matched.length).toBeGreaterThanOrEqual(contact.landings.length);
    expect(contact.landings.length).toBeGreaterThan(0);
    expect(wallPaths(left).some((p) => matched.some((a) => JSON.stringify(a.points, round) === JSON.stringify(p.points, round)))).toBe(false);
    expect(total(right)).toBeGreaterThan(total(left));
  });
  it('LEFT (inner side): its flight parts only, and BOTH is the union', () => {
    expect(fingerprint(left)).toBe('9dfdab0f46056d27');
    expect(total(left)).toBeGreaterThan(0);
    expect(total(bothG)).toBeCloseTo(total(left) + total(right), 6);
    expect(wallPaths(bothG).length).toBe(wallPaths(left).length + wallPaths(right).length);
  });
  it('a side is not below the auto-wall total of its ranges', () => {
    const flightsOf = (side: 'left' | 'right') => contact.flights.flatMap((f) => f[side]).reduce((s, r) => s + r.length, 0);
    const matched = wallPaths(auto).filter((a) => sig(wallPaths(right)).includes(JSON.stringify(a.points, round))).reduce((s, p) => s + planLen(p), 0);
    expect(total(right)).toBeGreaterThanOrEqual(matched - 0.05);
    expect(total(right)).toBeGreaterThanOrEqual(flightsOf('right') - 0.05);
    expect(total(left)).toBeGreaterThanOrEqual(flightsOf('left') - 0.05);
    // everything auto draws is drawn by BOTH (here every wall range covers its flight side over the whole length)
    expect(total(bothG)).toBeGreaterThanOrEqual(total(auto) - 0.05);
  });
});
