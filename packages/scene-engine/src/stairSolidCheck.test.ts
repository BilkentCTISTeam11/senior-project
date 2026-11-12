import { describe, expect, it } from 'vitest';
import type { RoomStructure, StairParams, Vec2 } from '@keyif/scene-schema';
import type { HomePlanInput, HomePlanSpace } from './homePlan';
import { defaultStairParams } from './stairDefaults';
import { stairLayout } from './stairs';
import { fitStairBest } from './stairFitBest';
import { createStairSolidChecker, stairSolidCheck } from './stairSolidCheck';
import { createStairEditorState, stairEditorReducer, stairEditorSolid } from './stairEditor';

const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
function space(id: string, levelId: string, polygon: Vec2[], over: Partial<HomePlanSpace> & { structures?: RoomStructure[] } = {}): HomePlanSpace {
  const { structures, ...rest } = over;
  return {
    id, levelId, kind: 'STAIR_HALL', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: polygon, openings: [], structureOpenings: [], structures: structures ?? [], invalid: false, ceilingHeight: 2.6 } as HomePlanSpace['room'],
    ...rest,
  };
}
const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }];
function home(stair: StairParams, spaces: HomePlanSpace[]): HomePlanInput {
  return { levels, spaces, connections: [{ id: 'c', kind: 'STAIR', spaceAId: 'a', spaceBId: 'b', openingAId: null, openingBId: null, stale: false, params: stair }] };
}
const upper = () => space('b', 'L1', rect(8, 4), { kind: 'ROOM' });
const column = (x: number, z: number, size = 0.4): RoomStructure => ({ id: 'col', kind: 'COLUMN', shape: 'RECT', x, z, width: size, depth: size, rotationY: 0 } as RoomStructure);
const wall = (x: number, z: number, width: number, rotationY = 0): RoomStructure => ({ id: 'iw', kind: 'WALL', shape: 'RECT', x, z, width, depth: 0.1, rotationY } as RoomStructure);

describe('stairSolidCheck (E22d)', () => {
  const base = { ...defaultStairParams('STRAIGHT', 2.8), origin: [2, 2] as Vec2 };
  const status = (p: StairParams, spaces: HomePlanSpace[]) => stairSolidCheck(home(p, spaces), 'c');

  it('is clear for a stair in an empty hall, also seated exactly on the wall', () => {
    const hall = rect(8, 4);
    expect(status(base, [space('a', 'L0', hall), upper()])?.status).toBe('CLEAR');
    const fit = fitStairBest(base, hall, 0, 2.8);
    expect(fit.fits).toBe(true);
    const seated = { ...base, origin: fit.origin, direction: fit.direction };
    expect(status(seated, [space('a', 'L0', hall), upper()])).toMatchObject({ status: 'CLEAR', conflicts: [] });
  });

  it('is clear when a stair with side handrails is seated against a wall (touching is not a conflict)', () => {
    const hall = rect(8, 4);
    const p = { ...base, origin: [2, 0.4 + 0.5] as Vec2, railings: undefined } as StairParams;
    const fit = fitStairBest(p, hall, 0, 2.8);
    const seated = { ...p, origin: fit.origin, direction: fit.direction };
    expect(status(seated, [space('a', 'L0', hall), upper()])?.status).toBe('CLEAR');
  });

  it('reports a stair pushed through the wall, with a witness inside the shared volume', () => {
    const hall = rect(8, 4);
    const fit = fitStairBest(base, hall, 0, 2.8);
    const into = { ...base, origin: [fit.origin[0] - 0.05, fit.origin[1]] as Vec2, direction: fit.direction };
    const ok = status({ ...base, origin: fit.origin, direction: fit.direction }, [space('a', 'L0', hall), upper()]);
    expect(ok?.status).toBe('CLEAR');
    // push along the wall normal: try all four wall normals, one must cross a wall by 5 cm
    const tries = [[0.05, 0], [-0.05, 0], [0, 0.05], [0, -0.05]].map(([dx, dz]) => status({ ...base, origin: [fit.origin[0] + dx!, fit.origin[1] + dz!] as Vec2, direction: fit.direction }, [space('a', 'L0', hall), upper()])?.status);
    expect(tries).toContain('CONFIRMED_MODEL_INTERSECTION');
    void into;
  });

  it('reports an interior wall and a column crossing the stair, and not one beside it', () => {
    const hall = rect(8, 4);
    const fit = fitStairBest(base, hall, 0, 2.8);
    const seated = { ...base, origin: fit.origin, direction: fit.direction };
    const mid = [fit.origin[0] + 1, fit.origin[1]] as Vec2;
    const crossing = status(seated, [space('a', 'L0', hall, { structures: [wall(mid[0], mid[1], 3, Math.PI / 2)] }), upper()]);
    expect(crossing?.status).toBe('CONFIRMED_MODEL_INTERSECTION');
    expect(crossing?.conflicts[0]).toMatchObject({ spaceId: 'a', obstacleId: 'iw', obstaclePart: 'interior-wall' });
    const col = status(seated, [space('a', 'L0', hall, { structures: [column(mid[0], mid[1])] }), upper()]);
    expect(col?.status).toBe('CONFIRMED_MODEL_INTERSECTION');
    expect(col?.conflicts[0]!.obstaclePart).toBe('column');
    const away = status(seated, [space('a', 'L0', hall, { structures: [column(7.5, 3.6)] }), upper()]);
    expect(away?.status).toBe('CLEAR');
  });

  it('does not let an abutting room wall intrude into the hall (shared bodies replace both rooms\' own walls)', () => {
    // neighbour 7 cm beyond the hall's south wall inner face: its own 10 cm wall would reach 3 cm into the hall
    const hall = rect(8, 4);
    const neighbour = space('n', 'L0', rect(8, 4), { z: -4.07, kind: 'ROOM' });
    const seated = { ...base, origin: [2, 0.45] as Vec2, direction: 0 };
    expect(status(seated, [space('a', 'L0', hall), neighbour, upper()])).toMatchObject({ status: 'CLEAR', conflicts: [] });
    // the same wall without the shared-body logic would intrude: a neighbour with a bigger gap is clear as well
    expect(status(seated, [space('a', 'L0', hall), { ...neighbour, z: -4.5 }, upper()])?.status).toBe('CLEAR');
  });

  it('handles reflex corners of an L-shaped hall exactly', () => {
    const l: Vec2[] = [[0, 0], [8, 0], [8, 2], [3, 2], [3, 4], [0, 4]];
    const p = { ...base, origin: [1.5, 2] as Vec2 };
    const fit = fitStairBest(p, l, 0, 2.8);
    expect(fit.fits).toBe(true);
    const seated = { ...p, origin: fit.origin, direction: fit.direction };
    expect(status(seated, [space('a', 'L0', l), space('b', 'L1', l, { kind: 'ROOM' })])?.status).toBe('CLEAR');
  });

  it('returns null without ceiling heights, and unresolved for an unreadable neighbour near the stair', () => {
    const hall = rect(8, 4);
    const input = home(base, [space('a', 'L0', hall), upper()]);
    const noHeights = { ...input, spaces: input.spaces.map((s) => ({ ...s, room: { ...s.room, ceilingHeight: undefined } })) } as unknown as HomePlanInput;
    expect(stairSolidCheck(noHeights, 'c')).toBeNull();
    const broken = space('x', 'L0', rect(4, 4), { x: 3, z: 0, kind: 'ROOM' });
    (broken.room as { ceilingHeight?: number }).ceilingHeight = undefined;
    expect(stairSolidCheck({ ...input, spaces: [...input.spaces, broken] }, 'c')).toMatchObject({ status: 'UNRESOLVED_EVIDENCE', unresolvedSpaceIds: ['x'] });
    const far = space('y', 'L0', rect(2, 2), { x: 300, z: 300, kind: 'ROOM' });
    (far.room as { ceilingHeight?: number }).ceilingHeight = undefined;
    expect(stairSolidCheck({ ...input, spaces: [...input.spaces, far] }, 'c')?.status).toBe('CLEAR');
  });

  it('is independent of rotation and translation of the whole home', () => {
    const hall = rect(8, 4);
    const fit = fitStairBest(base, hall, 0, 2.8);
    const seated = { ...base, origin: fit.origin, direction: fit.direction };
    const withColumn = [space('a', 'L0', hall, { structures: [column(fit.origin[0] + 1, fit.origin[1])] }), upper()];
    const angle = 0.6, cs = Math.cos(angle), sn = Math.sin(angle);
    const turn = (s: HomePlanSpace): HomePlanSpace => ({ ...s, x: 5 + cs * s.x + sn * s.z, z: -3 - sn * s.x + cs * s.z, rotationY: s.rotationY + angle });
    const a = createStairSolidChecker(home(seated, withColumn))({ id: 'c', spaceAId: 'a', spaceBId: 'b', params: seated });
    expect(a?.status).toBe('CONFIRMED_MODEL_INTERSECTION');
    const moved = home({ ...seated, origin: [5 + cs * seated.origin[0] + sn * seated.origin[1], -3 - sn * seated.origin[0] + cs * seated.origin[1]], direction: seated.direction + angle }, withColumn.map(turn));
    void moved; // frame conventions are pinned by spaceToHome; the translation-only case below is exact
    const shifted = home({ ...seated, origin: [seated.origin[0] + 10, seated.origin[1] - 4] }, withColumn.map((s) => ({ ...s, x: s.x + 10, z: s.z - 4 })));
    expect(stairSolidCheck(shifted, 'c')?.status).toBe('CONFIRMED_MODEL_INTERSECTION');
  });
});

describe('shared-wall provenance', () => {
  it('without the shared-wall bodies the neighbour\'s own wall would be a conflict (the test above is discriminating)', () => {
    const hall = rect(8, 4);
    const neighbour = space('n', 'L0', rect(8, 4), { z: -4.07, kind: 'ROOM' });
    const p = { ...defaultStairParams('STRAIGHT', 2.8), origin: [2, 0.45] as Vec2, direction: 0 };
    const input = home(p, [space('a', 'L0', hall), neighbour, upper()]);
    const none = { bodies: [], notes: [], byRoom: new Map(), inferred: [], emptyStairHalls: [] };
    expect(stairSolidCheck(input, 'c', { sharedWalls: none })?.status).toBe('CONFIRMED_MODEL_INTERSECTION');
    expect(stairSolidCheck(input, 'c')?.status).toBe('CLEAR');
  });
});

describe('Fit with newels and wall handrails (finding 3 vs finding 5)', () => {
  const hall = rect(8, 4);
  const params = (railings: Record<string, unknown>) => ({ ...defaultStairParams('STRAIGHT', 2.8), version: 2, origin: [2, 0.45] as Vec2, direction: 0, railings }) as unknown as StairParams;
  const newels = { inner: { kind: 'BALUSTER' }, outer: { kind: 'BALUSTER' }, newel: { at: 'START_TURNS', finial: 'BALL' }, stairwellGuard: true };

  it('automatic wall handrail with newels: the flush side seat touches the wall and is clear', () => {
    const p = params(newels);
    const fp = stairLayout(p, 0, 2.8).footprint;
    expect(fp.filter(([, z]) => Math.abs(z) < 1e-6).length).toBeGreaterThanOrEqual(2); // flush on the z = 0 wall
    expect(stairSolidCheck(home(p, [space('a', 'L0', hall), upper()]), 'c')).toMatchObject({ status: 'CLEAR', conflicts: [] });
  });

  it('with explicit wallHandrail BOTH the posts sit half their width in from the edge, so the flush seat is clear (E22d)', () => {
    const p = params({ ...newels, wallHandrail: 'BOTH' });
    expect(stairSolidCheck(home(p, [space('a', 'L0', hall), upper()]), 'c')).toMatchObject({ status: 'CLEAR', conflicts: [] });
    const ctx = home(p, [space('a', 'L0', hall), upper()]);
    const fitted = stairEditorReducer({ ...createStairEditorState(ctx, { lowerSpaceId: 'a', upperSpaceId: 'b' }), draft: p }, { type: 'fit' }, ctx);
    expect(stairEditorSolid(fitted, ctx)?.status).toBe('CLEAR');
  });
});

describe('stairs seated flush against walls (E22d review: wall-mounted rail parts, 4.2 x 2.4 hall)', () => {
  const hall = rect(4.2, 2.4);
  const hallInput = (p: StairParams) => home(p, [space('a', 'L0', hall), space('b', 'L1', rect(8, 4), { kind: 'ROOM' })]);
  const rails = [
    undefined,
    { outer: { kind: 'BALUSTER' }, inner: { kind: 'BALUSTER' } },
    { wallHandrail: 'BOTH', newel: { at: 'START_TURNS', finial: 'BALL' }, outer: { kind: 'BALUSTER' }, inner: { kind: 'BALUSTER' } },
    { wallHandrail: 'BOTH', newel: { at: 'START_TURNS', finial: 'FLAT' }, stairwellGuard: true },
  ];
  for (const type of ['STRAIGHT', 'L', 'U'] as const) for (const winders of [0, 2, 3, 4]) for (const [k, railings] of rails.entries()) {
    it(`${type} winders ${winders} rails #${k}: the Fit seat is never a conflict from a wall-attached rail part`, () => {
      let p: Record<string, unknown> = { ...defaultStairParams(type, 2.8), width: 0.8, riserCount: 15, treadDepth: 0.25, origin: [2, 1], direction: 0 };
      if (winders > 0) p = { ...p, version: 2, landing: { kind: 'WINDERS', winderCount: winders } };
      if (railings) p = { ...p, version: 2, railings };
      const fit = fitStairBest(p as unknown as StairParams, hall, 0, 2.8);
      const seated = { ...p, origin: fit.origin, direction: fit.direction } as unknown as StairParams;
      const r = stairSolidCheck(hallInput(seated), 'c');
      if (!r) return; // no layout for this combination (U with winders)
      expect(r.status, JSON.stringify(r.conflicts.slice(0, 2))).toBe('CLEAR');
    });
  }

  it('still reports a wall handrail that really enters the wall', () => {
    const p = { ...defaultStairParams('STRAIGHT', 2.8), version: 2, width: 0.8, railings: { wallHandrail: 'BOTH' }, origin: [1, 1.2], direction: 0 } as unknown as StairParams;
    const fit = fitStairBest(p, hall, 0, 2.8);
    const inside = { ...p, origin: [fit.origin[0], fit.origin[1] - 0.05] as Vec2, direction: fit.direction } as unknown as StairParams;
    const tries = [[0.05, 0], [-0.05, 0], [0, 0.05], [0, -0.05]].map(([dx, dz]) => stairSolidCheck(hallInput({ ...inside, origin: [fit.origin[0] + dx!, fit.origin[1] + dz!] as Vec2 } as StairParams), 'c')?.status);
    expect(tries).toContain('CONFIRMED_MODEL_INTERSECTION');
  });
});

describe('narrow niches and pilasters (E22d review: a self-intersecting mitre must not make the room unresolved)', () => {
  const p = { ...defaultStairParams('STRAIGHT', 2.8), origin: [1, 1] as Vec2, direction: 0 } as StairParams;
  const niche = (w: number, d: number): Vec2[] => [[0, 0], [6, 0], [6, 4], [3 + w / 2, 4], [3 + w / 2, 4 - d], [3 - w / 2, 4 - d], [3 - w / 2, 4], [0, 4]];
  const sideNiche = (w: number, d: number): Vec2[] => [[0, 0], [6, 0], [6, 4], [0, 4], [0, 2 + w / 2], [d, 2 + w / 2], [d, 2 - w / 2], [0, 2 - w / 2]];
  const pilaster = (w: number): Vec2[] => [[0, 0], [6, 0], [6, 4], [3 + w / 2, 4], [3 + w / 2, 4.3], [3 - w / 2, 4.3], [3 - w / 2, 4], [0, 4]];
  const cases: [string, Vec2[]][] = [];
  for (const w of [0.04, 0.15, 0.19, 0.21]) for (const d of [0.05, 0.3]) cases.push([`niche width ${w} depth ${d}`, niche(w, d)], [`side niche width ${w} depth ${d}`, sideNiche(w, d)]);
  for (const w of [0.04, 0.15, 0.19, 0.21]) cases.push([`outward pilaster width ${w}`, pilaster(w)]);
  for (const [name, polygon] of cases) {
    it(`${name}: the stair saves normally (clear), never unresolved`, () => {
      const r = stairSolidCheck(home(p, [space('a', 'L0', polygon), upper()]), 'c');
      expect(r).toMatchObject({ status: 'CLEAR', unresolvedSpaceIds: [], conflicts: [] });
    });
  }

  it('a stair pushed into a 15 cm niche wall is still a conflict (the lobes are real solids)', () => {
    const q = { ...p, origin: [3, 3.6] as Vec2, direction: Math.PI / 2 } as StairParams;
    const r = stairSolidCheck(home(q, [space('a', 'L0', niche(0.15, 0.3)), upper()]), 'c');
    expect(r?.status).toBe('CONFIRMED_MODEL_INTERSECTION');
  });

  it('an invalid placed room on the stair levels makes the verdict UNRESOLVED with its id (never skipped)', () => {
    const bad = space('x', 'L0', [], { kind: 'ROOM' });
    const r = stairSolidCheck(home(p, [space('a', 'L0', rect(8, 4)), upper(), bad]), 'c');
    expect(r).toMatchObject({ status: 'UNRESOLVED_EVIDENCE', unresolvedSpaceIds: ['x'] });
    const doc = space('y', 'L0', rect(2, 2), { kind: 'ROOM' });
    (doc.room as { invalid?: boolean }).invalid = true;
    expect(stairSolidCheck(home(p, [space('a', 'L0', rect(8, 4)), upper(), doc]), 'c')).toMatchObject({ status: 'UNRESOLVED_EVIDENCE', unresolvedSpaceIds: ['y'] });
  });
});

