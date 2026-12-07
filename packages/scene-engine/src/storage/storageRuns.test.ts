/**
 * CV3-09d §4.6 — storage modules as members of wall runs: a storage run (by its line's kind, R10) derives a plinth and
 * end returns but never a worktop or a cornice; corners with `legDepth`; openings along the run.
 */
import { describe, expect, it } from 'vitest';
import { emptyScene, type KitchenRun, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { deriveRuns } from '../runs/layout';
import { runStructuralIssues } from '../runs/structural';
import { runParts } from '../runs/parts';
import { door, window } from '../runs/plan.testkit';
import { rectRoom, run as runOf } from '../runs/runs.testkit';
import { validateScene } from '../validation';
import { STORAGE_CATALOG, storageDims, storageMember } from './storageRuns.testkit';

const sceneOf = (items: PlacedItem[], runs: KitchenRun[]): SceneDocument => ({ ...emptyScene('room'), items, kitchenRuns: runs });

function derive(room: RoomDocument, scene: SceneDocument) {
  const derived = deriveRuns(room, scene, storageDims, STORAGE_CATALOG);
  const parts = runParts(room, derived.scene, derived.layout, STORAGE_CATALOG, storageDims);
  return { ...derived, parts };
}
const issuesOf = (room: RoomDocument, scene: SceneDocument) =>
  validateScene(room, scene, storageDims, { skipWalkway: true, templates: STORAGE_CATALOG }).issues;
const codes = (issues: { code: string; severity: string }[]) => issues.map((i) => `${i.code}:${i.severity}`);
const blocks = (issues: { code: string; severity: string }[]) => issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code);

describe('a storage run: members, plinth, no worktop', () => {
  const room = rectRoom(4.4, 3);
  const scene = sceneOf(
    [storageMember('a', 'r', 0, 'wardrobe'), storageMember('b', 'r', 1.2, 'wardrobe'), storageMember('f', 'r', 2.4, 'filler', { width: 0.05 }), storageMember('e', 'r', 2.45, 'endPanel')],
    [runOf('r', 'w0', { plinth: { height: 0.1, recess: 0.05 } })],
  );

  it('the run is a storage run by its line kind, and its members get derived poses on the wall', () => {
    const { layout, scene: derived } = derive(room, scene);
    const l = layout.runs.get('r')!;
    expect(l.lineKind).toBe('STORAGE');
    expect(l.members.every((m) => m.derived)).toBe(true);
    const a = derived.items.find((i) => i.id === 'a')!;
    expect(a.position.x).toBeCloseTo(0.6);
    expect(a.position.z).toBeCloseTo(0.3);
  });

  it('derives a plinth over the members and no worktop and no cornice; the members render with inRun', () => {
    const { parts } = derive(room, scene);
    const roles = parts.runs.get('r')!.parts.map((p) => p.role);
    expect(roles).toContain('PLINTH');
    expect(roles).not.toContain('WORKTOP');
    expect(roles).not.toContain('CORNICE');
    expect(roles).not.toContain('CORNICE_RETURN');
    // The end panel covers the plinth zone itself (floor to top), so the run draws no plinth cell for it.
    expect([...parts.inRun].sort()).toEqual(['a', 'b', 'f']);
    // The plinth is the line's height (0.1 m); it spans the wardrobes and the filler, the panel caps the end.
    const plinth = parts.runs.get('r')!.parts.filter((p) => p.role === 'PLINTH');
    expect(plinth.every((p) => Math.abs(p.y[1] - p.y[0] - 0.1) < 1e-6)).toBe(true);
  });

  it('the plinth turns back to the wall at an open end; an end panel caps it (no return, no open end)', () => {
    const open = derive(room, sceneOf(scene.items.slice(0, 2), [runOf('r', 'w0', { plinth: { height: 0.1, recess: 0.05 } })])).parts.runs.get('r')!;
    expect(open.parts.map((p) => p.role)).toEqual(['PLINTH', 'PLINTH_RETURN']);
    expect(open.openEnds).toEqual([{ side: 'end', u: 2.4 }]);
    const capped = derive(room, scene).parts.runs.get('r')!;
    expect(capped.parts.map((p) => p.role)).toEqual(['PLINTH']);
    expect(capped.openEnds).toEqual([]);
  });

  it('test feedback 1: the plinth return of an open end runs on to the front of the carcass, so the toe recess leaves no slit under the exposed side', () => {
    const open = derive(room, sceneOf(scene.items.slice(0, 2), [runOf('r', 'w0', { plinth: { height: 0.1, recess: 0.05 } })])).parts.runs.get('r')!;
    const ret = open.parts.find((p) => p.role === 'PLINTH_RETURN')!;
    const plinth = open.parts.find((p) => p.role === 'PLINTH')!;
    const ws = ret.quad.map((q) => q[1]);
    const depth = derive(room, sceneOf(scene.items.slice(0, 2), [runOf('r', 'w0', {})])).layout.runs.get('r')!.members[0]!.depth;
    // From the wall to the front of the module, flush with the outer end, as high as the plinth.
    expect(Math.min(...ws)).toBeCloseTo(0);
    expect(Math.max(...ws)).toBeCloseTo(depth);
    expect(Math.max(...ws)).toBeGreaterThan(Math.max(...plinth.quad.map((q) => q[1])));
    expect(ret.y).toEqual(plinth.y);
  });

  it('a worktop or cornice set on a storage run is RUN_PART_INVALID (not-applicable), the plinth stays valid', () => {
    const bad = sceneOf(scene.items, [runOf('r', 'w0', { plinth: { height: 0.1, recess: 0.05 }, worktop: { finish: 'white-quartz' }, cornice: { height: 0.1, finish: 'white-matt' } })]);
    const issues = runStructuralIssues(bad, STORAGE_CATALOG).filter((i) => i.code === 'RUN_PART_INVALID');
    expect(issues.map((i) => [i.details?.field, i.details?.reason]).sort()).toEqual([['cornice', 'not-applicable'], ['worktop', 'not-applicable']]);
  });

  it('an empty storage run derives nothing (R10)', () => {
    const empty = sceneOf([], [runOf('r', 'w0')]);
    const { parts } = derive(room, empty);
    expect(parts.runs.get('r')?.parts ?? []).toEqual([]);
    expect(parts.inRun.size).toBe(0);
  });

  it('a clean storage run validates without a BLOCK', () => {
    expect(blocks(issuesOf(room, scene))).toEqual([]);
  });

  it('kitchen and storage templates in one run are RUN_LINE_MIXED', () => {
    const mixed = sceneOf([storageMember('a', 'r', 0, 'wardrobe'), { ...storageMember('k', 'r', 1.2, 'wardrobe'), productId: 'wardrobe2' }], [runOf('r', 'w0')]);
    const other = new Map(STORAGE_CATALOG);
    other.set('wardrobe2', { ...STORAGE_CATALOG.get('wardrobe')!, lineId: 'kitchen', lineKind: 'KITCHEN', moduleType: 'BASE' });
    expect(runStructuralIssues(mixed, other).map((i) => i.code)).toContain('RUN_LINE_MIXED');
  });

  it('a storage template in a WALL run is RUN_KIND_MISMATCH', () => {
    const wall = sceneOf([storageMember('a', 'r', 0, 'wardrobe')], [runOf('r', 'w0', { kind: 'WALL' })]);
    expect(runStructuralIssues(wall, STORAGE_CATALOG).map((i) => i.code)).toContain('RUN_KIND_MISMATCH');
  });

  it('the line kind decides, not the member types: a STORAGE line template with a kitchen module type is still a storage run', () => {
    const cat = new Map(STORAGE_CATALOG);
    cat.set('wardrobe', { ...STORAGE_CATALOG.get('wardrobe')!, lineKind: 'STORAGE', moduleType: 'BASE' });
    const layout = deriveRuns(room, sceneOf([storageMember('a', 'r', 0, 'wardrobe')], [runOf('r', 'w0')]), storageDims, cat).layout;
    expect(layout.runs.get('r')!.lineKind).toBe('STORAGE');
  });
});

describe('corners with legDepth (an L at the run start, leg B on the corner wall)', () => {
  const room = rectRoom(4, 3);
  const corner = (legDepth: number, joinerOffset = 1.0) =>
    sceneOf(
      [
        storageMember('c', 'q', 0, 'corner', { width: 1.0, depth: 1.0 }, { options: { legDepth } }),
        storageMember('q1', 'q', 1.0, 'wardrobe'),
        storageMember('p1', 'p', joinerOffset, 'wardrobe'),
      ],
      [runOf('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), runOf('q', 'w1', { corners: { start: 'p' } })],
    );

  it('resolves as an L corner owned by the run it starts: the joiner reserve is the member envelope depth, whatever legDepth is', () => {
    for (const legDepth of [450, 580, 700]) {
      const { layout } = derive(room, corner(legDepth));
      expect(layout.corners).toHaveLength(1);
      expect(layout.corners[0]).toMatchObject({ type: 'L', status: 'ok', owner: 'q', joiner: 'p', ownerOffsetMin: 0, joinerReserve: 1, checked: true });
      expect(blocks(issuesOf(room, corner(legDepth)))).toEqual([]);
    }
  });

  it('a joiner closer to the corner than the corner module is deep is CORNER_COLLISION', () => {
    expect(codes(issuesOf(room, corner(580, 0.95)))).toContain('CORNER_COLLISION:BLOCK');
  });

  it('the run plinth follows the member leg depth (BASE_LEG_DEPTH is read by the kitchen L only)', () => {
    const front = (legDepth: number) => {
      const plinth = derive(room, corner(legDepth)).parts.runs.get('q')!.parts.find((p) => p.role === 'PLINTH')!;
      return Math.min(...plinth.quad.map(([x]) => x));
    };
    // Wall x = 4, leg depth L, toe recess 0.05: the leg's front plinth stands at x = 4 - (L - 0.05) - nothing at 0.6.
    expect(front(450)).toBeCloseTo(4 - 0.4, 4);
    expect(front(580)).toBeCloseTo(4 - 0.53, 4);
    expect(front(700)).toBeCloseTo(4 - 0.65, 4);
  });

  it('a storage corner anywhere but at its run start is CORNER_MODULE_MISPLACED', () => {
    const misplaced = sceneOf(
      [storageMember('q1', 'q', 0, 'wardrobe'), storageMember('c', 'q', 1.2, 'corner', { width: 1.0, depth: 1.0 })],
      [runOf('q', 'w1', { corners: { start: 'p' } }), runOf('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } })],
    );
    expect(runStructuralIssues(misplaced, STORAGE_CATALOG).map((i) => i.code)).toContain('CORNER_MODULE_MISPLACED');
  });

  it('two corner modules at one linked vertex are CORNER_CONFLICT', () => {
    const both = sceneOf(
      [storageMember('c', 'q', 0, 'corner', { width: 1.0, depth: 1.0 }), storageMember('d', 'p', 0, 'corner', { width: 1.0, depth: 1.0 })],
      [runOf('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), runOf('q', 'w1', { corners: { start: 'p' } })],
    );
    expect(runStructuralIssues(both, STORAGE_CATALOG).map((i) => i.code)).toContain('CORNER_CONFLICT');
  });
});

describe('straight, L and U storage runs', () => {
  const room = rectRoom(4, 3);
  it('a straight run, an L (corner module) and a U (two corner modules) validate with no BLOCK and no worktop', () => {
    const straight = sceneOf([storageMember('a', 'r', 0, 'wardrobe'), storageMember('b', 'r', 1.2, 'wardrobe')], [runOf('r', 'w0')]);
    const corner = (id: string, run: string) => storageMember(id, run, 0, 'corner', { width: 1.0, depth: 1.0 });
    const L = sceneOf(
      [corner('c', 'q'), storageMember('q1', 'q', 1.0, 'wardrobe'), storageMember('p1', 'p', 1.0, 'wardrobe'), storageMember('p2', 'p', 2.2, 'wardrobe', { width: 0.8 })],
      [runOf('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), runOf('q', 'w1', { corners: { start: 'p' } })],
    );
    // U on walls 3 -> 0 -> 1: corner modules at the start of wall 0 and of wall 1; wall 3 is the joiner at vertex 0.
    const U = sceneOf(
      [
        storageMember('l1', 'r3', 1.0, 'wardrobe'), storageMember('l2', 'r3', 2.2, 'wardrobe', { width: 0.8 }),
        corner('c0', 'r0'), storageMember('m1', 'r0', 1.0, 'wardrobe', { width: 1.0 }),
        corner('c1', 'r1'), storageMember('n1', 'r1', 1.0, 'wardrobe'),
      ],
      [
        runOf('r3', 'w3', { fixedEnd: 'END', corners: { end: 'r0' } }),
        runOf('r0', 'w0', { corners: { start: 'r3', end: 'r1' } }),
        runOf('r1', 'w1', { corners: { start: 'r0' } }),
      ],
    );
    for (const scene of [straight, L, U]) {
      const issues = issuesOf(room, scene);
      expect(blocks(issues)).toEqual([]);
      const roles = [...derive(room, scene).parts.runs.values()].flatMap((r) => r.parts.map((p) => p.role));
      expect(roles).toContain('PLINTH');
      expect(roles).not.toContain('WORKTOP');
    }
    expect(derive(room, U).layout.corners.map((c) => c.type)).toEqual(['L', 'L']);
  });
});

describe('openings along the run', () => {
  const base = (items: PlacedItem[], room: RoomDocument) => issuesOf(room, sceneOf(items, [runOf('r', 'w0')]));

  it('a door crossing a member is RUN_OPENING_CONFLICT; a member clear of the door is fine', () => {
    const room = rectRoom(4.4, 3, { openings: [door('d', 0, 2.0, 0.8)] });
    expect(codes(base([storageMember('a', 'r', 1.5, 'wardrobe')], room))).toContain('RUN_OPENING_CONFLICT:BLOCK');
    // A run never crosses a door, even over a gap: wardrobes either side are two runs on the wall.
    expect(codes(base([storageMember('a', 'r', 0, 'wardrobe'), storageMember('b', 'r', 3.0, 'wardrobe')], room))).toContain('RUN_OPENING_CONFLICT:BLOCK');
    const split = sceneOf([storageMember('a', 'r', 0, 'wardrobe'), storageMember('b', 's', 0, 'wardrobe')], [runOf('r', 'w0'), runOf('s', 'w0', { inset: 3.0 })]);
    expect(blocks(issuesOf(room, split))).toEqual([]);
  });

  it('a window over a tall storage module is RUN_OPENING_CONFLICT, never WALL_UNIT_OVER_WINDOW', () => {
    const room = rectRoom(4.4, 3, { openings: [window('w', 0, 0.2, 0.8, 0.9)] });
    const issues = base([storageMember('a', 'r', 0, 'wardrobe')], room);
    expect(codes(issues)).toContain('RUN_OPENING_CONFLICT:BLOCK');
    expect(issues.map((i) => i.code)).not.toContain('WALL_UNIT_OVER_WINDOW');
    expect(issues.find((i) => i.code === 'RUN_OPENING_CONFLICT')!.details).toMatchObject({ openingId: 'w', kind: 'window' });
  });

  it('a window is judged against the module top: a low TV unit under the sill is fine, a taller bookcase is not', () => {
    const room = rectRoom(4.4, 3, { openings: [window('w', 0, 0.2, 1.4, 0.9)] });
    expect(blocks(base([storageMember('t', 'r', 0, 'tv', { width: 1.6, height: 0.5 })], room))).toEqual([]);
    // 1.0 m high, sill 0.9 m: the module top is above the sill.
    expect(codes(base([storageMember('b', 'r', 0, 'bookcase', { width: 0.9, height: 1.0 })], room))).toContain('RUN_OPENING_CONFLICT:BLOCK');
    // A sill at 0.45 m is below a 0.5 m TV unit's top.
    const low = rectRoom(4.4, 3, { openings: [window('w', 0, 0.2, 1.4, 0.45)] });
    expect(codes(base([storageMember('t', 'r', 0, 'tv', { width: 1.6, height: 0.5 })], low))).toContain('RUN_OPENING_CONFLICT:BLOCK');
  });

  it('the run obstacles carry the window with its sill (blocksAbove): runObstacleHit judges each member by its own height', async () => {
    const { runObstacleIndex, runObstaclesIn, runObstacleHit } = await import('../runs');
    const room = rectRoom(4.4, 3, { openings: [window('w', 0, 0.2, 1.0, 0.9)] });
    const scene = sceneOf([storageMember('a', 'r', 2, 'wardrobe')], [runOf('r', 'w0')]);
    const { layout } = derive(room, scene);
    const obstacles = runObstaclesIn(layout.runs.get('r')!, runObstacleIndex(layout, scene, storageDims, room), { room });
    const win = obstacles.filter((o) => o.id === 'w');
    expect(win.every((o) => o.kind === 'window' && o.blocks && o.blocksAbove !== undefined && o.blocksAbove <= 0.9)).toBe(true);
    expect(win.some((o) => o.blocksAbove === 0.9)).toBe(true);
    expect(runObstacleHit(obstacles, { moduleType: 'STORAGE', height: 2.4 }, 0.2, 1.2)?.id).toBe('w');
    expect(runObstacleHit(obstacles, { moduleType: 'STORAGE', height: 1.0 }, 0.2, 1.2)?.id).toBe('w');
    expect(runObstacleHit(obstacles, { moduleType: 'STORAGE', height: 0.6 }, 0.2, 1.2)).toBeUndefined();
  });

  it('a run gap beside a window under a low module is still reported only as the usual RUN_GAP warning', () => {
    const room = rectRoom(4.4, 3, { openings: [window('w', 0, 1.0, 1.0, 1.0)] });
    const issues = base([storageMember('t', 'r', 0, 'tv', { width: 0.8 }), storageMember('u', 'r', 2.0, 'tv', { width: 0.8 })], room);
    expect(blocks(issues)).toEqual([]);
  });
});
