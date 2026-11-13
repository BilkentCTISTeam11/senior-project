import { describe, expect, it } from 'vitest';
import { homeDollhouseRooms, homeDollhouseStairs, WALL_LIFT_MARGIN } from './homeDollhouse';
import { homeStairs, planStairsFor } from './homeStairs';
import { stairContactWalls, stairWallContact } from './stairWalls';
import { stairLayout } from './stairs';
import evim from './__fixtures__/evimStairHome.json';

/** P3-6m: the wall handrail's plan lines, the wall support and the wall lifts. */
const CONN = evim.connections[0]!;
const home = (wallHandrail: string | undefined) => {
  const railings: Record<string, unknown> = {
    inner: { kind: 'NONE', height: 1.1, spacing: 0.15, style: 'SQUARE' },
    outer: { kind: 'BALUSTER', height: 1.1, spacing: 0.15, style: 'SQUARE' },
    edgeHeight: 1.1, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'SQUARE' },
  };
  if (wallHandrail !== undefined) railings.wallHandrail = wallHandrail;
  return { ...evim, connections: [{ ...CONN, params: { ...CONN.params, railings } }] } as never;
};
const lifts = (wh: string) => {
  const input = home(wh);
  return homeDollhouseStairs(input, homeDollhouseRooms(input), { separateWallHandrails: true, supportedWallHandrailsOnly: true });
};

describe('wall handrail plan lines (P3-6m)', () => {
  it('NONE has none; the chosen sides have wall lines apart from the side rails', () => {
    expect(homeStairs(home('NONE'))[0]!.railings!.planLines.wall).toEqual({ lower: [], upper: [] });
    const counts = Object.fromEntries(['LEFT', 'RIGHT', 'BOTH'].map((wh) => [wh, homeStairs(home(wh))[0]!.railings!.planLines.wall.lower.length]));
    expect(counts.RIGHT).toBeGreaterThan(0); // the Evim stair stands against a wall on its right
    expect(counts.BOTH).toBe(counts.LEFT! + counts.RIGHT!);
    for (const wh of ['LEFT', 'RIGHT', 'BOTH']) {
      const s = homeStairs(home(wh))[0]!;
      const plan = planStairsFor([s], s.lowerLevelId!)[0]!;
      expect(plan.wallRails).toEqual(s.railings!.planLines.wall.lower);
      // wall lines are not mixed into the side rails
      const wallPts = new Set(s.railings!.planLines.wall.lower.flat().map((p) => p.join(',')));
      expect(plan.railings.flat().some((p) => wallPts.has(p.join(',')))).toBe(false);
    }
  });
  it('a side without a wall behind it is not supported: no plan line, no mesh', () => {
    const s = homeStairs(home('LEFT'))[0]!;
    const walls = s.railings!.paths.filter((p) => p.kind === 'wall');
    expect(walls.length).toBeGreaterThan(0);
    const supported = walls.filter((p) => p.wallSupport?.supported);
    expect(s.railings!.planLines.wall.lower).toHaveLength(supported.length);
    if (supported.length === 0) expect(lifts('LEFT').stairs[0]!.wallHandrails).toBeUndefined();
  });
});

describe('wall lifts (P3-6m)', () => {
  it('RIGHT: the wall edge, an extent widened by the margin, a rail mesh', () => {
    const d = lifts('RIGHT');
    expect(d.stairs[0]!.wallHandrails).toBeDefined();
    expect(d.wallLifts!.length).toBeGreaterThan(0);
    const rooms = new Map(d.rooms.map((r) => [r.spaceId, r]));
    for (const l of d.wallLifts!) {
      const wall = rooms.get(l.spaceId)!.walls[l.wallIndex]!;
      expect(wall).toBeDefined();
      expect(l.u0).toBeGreaterThanOrEqual(0);
      expect(l.u1).toBeLessThanOrEqual(wall.length + 1e-9);
      expect(l.u1).toBeGreaterThan(l.u0);
    }
    const sp = homeStairs(home('RIGHT'))[0]!.railings!.paths.find((p) => p.kind === 'wall')!.wallSupport!.spans[0]!;
    const own = d.wallLifts!.find((l) => l.spaceId === sp.spaceId && l.wallIndex === sp.wallIndex && l.bodyId === undefined)!;
    expect(own.u0).toBeCloseTo(Math.max(0, sp.u0 - WALL_LIFT_MARGIN), 9);
  });
  it('NONE: no lifts, no wall mesh', () => {
    const d = lifts('NONE');
    expect(d.wallLifts).toBeUndefined();
    expect(d.stairs[0]!.wallHandrails).toBeUndefined();
  });
  it('LEFT and BOTH: lifts only where a wall is', () => {
    const r = lifts('RIGHT').wallLifts!.length;
    expect(lifts('BOTH').wallLifts!.length).toBeGreaterThanOrEqual(r);
    const l = lifts('LEFT');
    expect(l.wallLifts === undefined).toBe(l.stairs[0]!.wallHandrails === undefined);
  });
});

describe('wall lifts on a shared body (P3-6m)', () => {
  it('a shared body that replaces part of the lifted wall is lifted too', () => {
    const input = home('RIGHT');
    const ctx = homeDollhouseRooms(input);
    const base = homeDollhouseStairs(input, ctx, { separateWallHandrails: true });
    const first = base.wallLifts!.find((l) => l.bodyId === undefined)!;
    const rooms = ctx.rooms.map((r) => (r.spaceId === first.spaceId ? { ...r, shared: { intervals: [{ wallIndex: first.wallIndex, u0: first.u0 + 0.1, u1: first.u1 + 5, y0: 0, y1: 2, bodyId: 'B1', openings: [] }], inferred: [] } } : r));
    const d = homeDollhouseStairs(input, { ...ctx, rooms } as never, { separateWallHandrails: true });
    const body = d.wallLifts!.find((l) => l.bodyId === 'B1')!;
    expect(body.spaceId).toBe(first.spaceId);
    expect(body.wallIndex).toBe(first.wallIndex);
    expect(body.u0).toBeCloseTo(first.u0 + 0.1, 9);
    expect(body.u1).toBeCloseTo(first.u1, 9);
  });
});

describe('contact spans (P3-6m)', () => {
  const rect = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  const layout = stairLayout({ version: 2, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 1, riserCount: 14, treadDepth: 0.25 } as never, 0, 3.2);
  const contact = (poly: [number, number][], spaceId?: string) => stairWallContact(layout, { width: 1, nosing: 0 }, stairContactWalls([{ polygon: poly, ...(spaceId ? { spaceId } : {}) }]));
  const spans = (c: ReturnType<typeof contact>) => c.flights.flatMap((f) => [...f.left, ...f.right]).flatMap((r) => r.spans ?? []);
  // The left edge of the stair (z = -0.5) stands 5 cm from the wall z = -0.55.
  const room = rect(-1, -0.55, 5, 2);
  it('names the wall and measures u along the mesh wall, the same for either winding', () => {
    const a = spans(contact(room, 'A'));
    const b = spans(contact([...room].reverse(), 'A'));
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0]!.spaceId).toBe('A');
    expect(b[0]!.wallIndex).toBe(a[0]!.wallIndex);
    expect(b[0]!.u0).toBeCloseTo(a[0]!.u0, 6);
    expect(b[0]!.u1).toBeCloseTo(a[0]!.u1, 6);
    expect(a[0]!.u1 - a[0]!.u0).toBeGreaterThan(3);
  });
  it('rooms without a space id give no spans (legacy)', () => {
    const c = contact(room);
    expect(c.any).toBe(true);
    expect(spans(c)).toHaveLength(0);
  });
});
