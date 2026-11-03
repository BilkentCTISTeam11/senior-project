import { describe, expect, it } from 'vitest';
import type { KitchenRun, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { customFurnitureBaselineOf, placementCount } from '../customFurniture';
import { runGeometryBaselineOf, validateScene } from '../validation';
import { applyRunPoses } from './layout';
import { dims, faced, item, member, rectRoom, run, sceneOf, templates } from './runs.testkit';

const T = templates();
const RUN_CODES = /^(RUN_|CORNER_|BLIND_|WALL_UNIT_|SLOT_GUEST_IN_RUN|ITEM_OVERLAP|ROOM_BOUNDARY|VERTICAL_BOUNDARY|STEP_STRADDLE|OPENING_FRAME|DOOR_SWING|STRUCTURE_COLLISION|WALL_PENETRATION)/;

function check(room: RoomDocument, scene: SceneDocument, stored?: SceneDocument) {
  return validateScene(room, scene, dims, {
    skipWalkway: true,
    templates: T,
    ...(stored
      ? { previousCustomFurniture: { ...customFurnitureBaselineOf(stored, T), geometry: runGeometryBaselineOf(room, stored, dims, T) } }
      : {}),
  });
}
const codes = (room: RoomDocument, scene: SceneDocument, stored?: SceneDocument) =>
  check(room, scene, stored)
    .issues.filter((i) => RUN_CODES.test(i.code))
    .map((i) => `${i.code}:${i.severity}${i.details?.reason ? `:${i.details.reason}` : ''}${i.details?.kind ? `:${i.details.kind}` : ''}`)
    .sort();

const room = rectRoom(4, 3);
/** A stored-looking scene: members already face their walls. */
const kitchen = (items: PlacedItem[], runs: KitchenRun[], r: RoomDocument = room) => faced(r, sceneOf(items, runs));
const face = (id: string, side: 'A' | 'B' = 'A'): KitchenRun['wall'] => ({ structureId: id, side });
const partition = rectRoom(4, 3, { structures: [{ id: 's', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 }] });

/** The other codes each structural fixture also produces, and why. */
const SIDE_EFFECTS: Record<string, string[]> = {
  // An unplaced member keeps its cached pose at the origin, half outside the room.
  RUN_ITEM_UNPLACED: ['ROOM_BOUNDARY:BLOCK'],
  // A wall unit derived as a base member loses its wall index; it starts 1 m along the run.
  'RUN_KIND_MISMATCH by family': ['RUN_GAP:WARNING', 'WALL_PENETRATION:BLOCK'],
  'RUN_KIND_MISMATCH by anchor': ['WALL_PENETRATION:BLOCK'],
  // A WALL run on a face keeps its cached poses (origin, no wall).
  RUN_WALL_UNSUPPORTED: ['ROOM_BOUNDARY:BLOCK', 'WALL_PENETRATION:BLOCK'],
  // r1's fixed-end corner names a run that is not on the adjacent room wall.
  'CORNER_INVALID on a face': ['RUN_DETACHED:BLOCK:corner-moved'],
  // A conflicting corner is not resolved, so its modules keep ITEM_OVERLAP.
  CORNER_CONFLICT: ['ITEM_OVERLAP:WARNING'],
};

describe('CV3-03 structural run codes (S: scene and catalogue only)', () => {
  it.each<[string, () => SceneDocument, string[], RoomDocument?]>([
    ['RUN_ITEM_UNPLACED', () => kitchen([member('a', 'r0', undefined)], [run('r0', 'w0')]), ['RUN_ITEM_UNPLACED:BLOCK']],
    ['RUN_OFFSET_ORPHAN', () => kitchen([item('x', 'sofa', { runOffset: 0.2 })], []), ['RUN_OFFSET_ORPHAN:BLOCK']],
    ['RUN_KIND_MISMATCH by family', () => kitchen([member('a', 'r0', 0), member('u', 'r0', 1, 'wall')], [run('r0', 'w0')]), ['RUN_KIND_MISMATCH:BLOCK']],
    ['RUN_KIND_MISMATCH by anchor', () => kitchen([member('a', 'r0', 0, 'base', { anchor: 'WALL', wallIndex: 0 })], [run('r0', 'w0')]), ['RUN_KIND_MISMATCH:BLOCK']],
    ['RUN_LINE_MIXED', () => kitchen([member('a', 'r0', 0), member('b', 'r0', 0.6, 'other')], [run('r0', 'w0')]), ['RUN_LINE_MIXED:BLOCK']],
    ['RUN_MODULE_OVERLAP', () => kitchen([member('a', 'r0', 0), member('b', 'r0', 0.5)], [run('r0', 'w0')]), ['RUN_MODULE_OVERLAP:BLOCK']],
    ['RUN_PLINTH_MISMATCH', () => kitchen([member('a', 'r0', 0)], [run('r0', 'w0', { plinth: { height: 0.15, recess: 0.05, finish: 'oak' } })]), ['RUN_PLINTH_MISMATCH:BLOCK']],
    ['RUN_WALL_UNSUPPORTED', () => sceneOf([member('u', 'w', 0, 'wall')], [{ ...run('w', 'x', { kind: 'WALL' }), wall: face('s') }]), ['RUN_WALL_UNSUPPORTED:BLOCK'], partition],
    ['CORNER_INVALID on a face', () => kitchen([member('a', 'r0', 0)], [{ ...run('r0', 'x', { corners: { end: 'r1' } }), wall: face('s') }, run('r1', 'w1', { corners: { start: 'r0' } })], partition), ['CORNER_INVALID:BLOCK:interior-face', 'CORNER_INVALID:BLOCK:interior-face'], partition],
    ['CORNER_INVALID between kinds', () => kitchen([member('a', 'r0', 0)], [run('r0', 'w0', { corners: { end: 'r1' } }), run('r1', 'w1', { kind: 'WALL', corners: { start: 'r0' } })]), ['CORNER_INVALID:BLOCK:kind', 'CORNER_INVALID:BLOCK:kind']],
    ['CORNER_INVALID at an inset fixed end', () => kitchen([member('a', 'r0', 0), member('b', 'r1', 0.6)], [run('r0', 'w0', { inset: 0.1, corners: { start: 'r1' } }), run('r1', 'w3', { fixedEnd: 'END', corners: { end: 'r0' } })]), ['CORNER_INVALID:BLOCK:fixed-inset']],
    ['CORNER_MODULE_MISPLACED without a corner', () => kitchen([member('a', 'r0', 0, 'cornerL')], [run('r0', 'w0')]), ['CORNER_MODULE_MISPLACED:BLOCK']],
    ['CORNER_MODULE_MISPLACED not at the end', () => kitchen([member('a', 'r0', 0), member('l', 'r0', 0.6, 'cornerL')], [run('r0', 'w1', { corners: { start: 'r1' } }), run('r1', 'w0', { fixedEnd: 'END', corners: { end: 'r0' } })]), ['CORNER_MODULE_MISPLACED:BLOCK']],
    ['CORNER_MODULE_MISPLACED blind facing away', () => kitchen([member('b', 'r0', 0, 'blind', { options: { blindSide: 'R' } })], [run('r0', 'w1', { corners: { start: 'r1' } }), run('r1', 'w0', { fixedEnd: 'END', corners: { end: 'r0' } })]), ['CORNER_MODULE_MISPLACED:BLOCK']],
    ['CORNER_CONFLICT', () => kitchen([member('l', 'q', 0, 'cornerL'), member('b', 'p', 0, 'blind', { options: { blindSide: 'R' } })], [run('q', 'w1', { corners: { start: 'p' } }), run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } })]), ['CORNER_CONFLICT:BLOCK']],
    ['SLOT_GUEST_IN_RUN', () => kitchen([member('a', 'r0', 0), item('o', 'oven', { runId: 'r0', slot: { hostItemId: 'a', key: 'oven' } })], [run('r0', 'w0')]), ['RUN_ITEM_UNCONFIGURED:BLOCK', 'RUN_MODULE_NOT_TEMPLATE:BLOCK', 'SLOT_GUEST_IN_RUN:BLOCK']],
  ])('%s is a BLOCK, and a WARNING when the stored scene has it', (_label, make, expected, r = room) => {
    const scene = make();
    // Review m4: the full list, so a wrong geometric issue in these fixtures cannot hide. Every other code is explained in
    // SIDE_EFFECTS; with the stored scene as the baseline, every BLOCK (S or G) is a WARNING.
    const all = [...expected, ...(SIDE_EFFECTS[_label] ?? [])].sort();
    expect(codes(r, scene)).toEqual(all);
    expect(codes(r, scene, scene)).toEqual(all.map((c) => c.replace(':BLOCK', ':WARNING')));
  });

  it('CORNER_NOT_RECIPROCAL is adapted to `corners`', () => {
    const one = kitchen([member('a', 'r0', 0), member('b', 'r1', 0.6)], [run('r0', 'w1', { corners: { start: 'r1' } }), run('r1', 'w0', { fixedEnd: 'END' })]);
    expect(codes(room, one)).toContain('CORNER_NOT_RECIPROCAL:BLOCK');
    const both = kitchen([member('a', 'r0', 0), member('b', 'r1', 0.6)], [run('r0', 'w1', { corners: { start: 'r1' } }), run('r1', 'w0', { fixedEnd: 'END', corners: { end: 'r0' } })]);
    expect(codes(room, both)).not.toContain('CORNER_NOT_RECIPROCAL:BLOCK');
  });

  it('D9 is unchanged: one placement per run, members free', () => {
    expect(placementCount(kitchen([member('a', 'r0', 0), member('b', 'r0', 0.6), item('s', 'sofa')], [run('r0', 'w0')]))).toBe(2);
  });
});

describe('CV3-03 geometric run codes (G) and the geometric baseline (§6.3)', () => {
  const tallAndUnit = () => kitchen(
    [member('t', 'b', 0, 'tall'), member('u', 'w', 0.3, 'wall')],
    [run('b', 'w0'), run('w', 'w0', { kind: 'WALL' })],
  );
  it.each<[string, () => SceneDocument, RoomDocument, string[]]>([
    ['RUN_DETACHED', () => kitchen([member('a', 'r0', 0, 'base', { position: { x: 1, y: 0, z: 1 } })], [run('r0', 'gone')]), room, ['RUN_DETACHED:BLOCK:wall-missing']],
    ['RUN_OVERFLOW', () => kitchen([member('a', 'r0', 3.8)], [run('r0', 'w0')]), room, ['ROOM_BOUNDARY:BLOCK', 'RUN_GAP:WARNING', 'RUN_OVERFLOW:BLOCK']],
    ['RUN_SPAN_OVERLAP', () => kitchen([member('a', 'r0', 1.6), member('b', 'r1', 1.6)], [run('r0', 'w0'), run('r1', 'w0', { fixedEnd: 'END' })]), room, ['ITEM_OVERLAP:WARNING', 'RUN_GAP:WARNING', 'RUN_GAP:WARNING', 'RUN_SPAN_OVERLAP:BLOCK']],
    ['RUN_STACK_CONFLICT', tallAndUnit, room, ['RUN_GAP:WARNING', 'RUN_STACK_CONFLICT:BLOCK']],
    ['RUN_OPENING_CONFLICT (door)', () => kitchen([member('a', 'r0', 0), member('b', 'r0', 0.6)], [run('r0', 'w0')]),
      rectRoom(4, 3, { openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.9, swing: 'INWARD_LEFT' }] }),
      ['DOOR_SWING:BLOCK', 'OPENING_FRAME_COLLISION:BLOCK', 'RUN_OPENING_CONFLICT:BLOCK:door']],
    ['RUN_OPENING_CONFLICT (window over a base)', () => kitchen([member('a', 'r0', 0)], [run('r0', 'w0')]),
      rectRoom(4, 3, { openings: [{ id: 'win', wallIndex: 0, type: 'WINDOW', width: 1, height: 1, sillHeight: 0.8, offset: 0.1, swing: 'NONE' }] }),
      ['OPENING_FRAME_COLLISION:BLOCK', 'RUN_OPENING_CONFLICT:BLOCK:window']],
    ['WALL_UNIT_OVER_WINDOW', () => kitchen([member('u', 'w', 0, 'wall')], [run('w', 'w0', { kind: 'WALL' })]),
      rectRoom(4, 3, { openings: [{ id: 'win', wallIndex: 0, type: 'WINDOW', width: 1, height: 1, sillHeight: 1.2, offset: 0.1, swing: 'NONE' }] }),
      ['OPENING_FRAME_COLLISION:BLOCK', 'WALL_UNIT_OVER_WINDOW:BLOCK']],
    ['CORNER_MISMATCH (not adjacent)', () => kitchen([member('a', 'r0', 0), member('b', 'r1', 0)], [run('r0', 'w0', { corners: { end: 'r1' } }), run('r1', 'w2')]), room,
      ['CORNER_MISMATCH:BLOCK', 'CORNER_NOT_RECIPROCAL:BLOCK']],
  ])('%s is a BLOCK, and a WARNING when the stored scene has it under the current room', (_label, make, r, expected) => {
    const scene = make();
    expect(codes(r, scene)).toEqual(expected);
    const softened = expected.map((c) => (/^(CORNER_NOT_RECIPROCAL|RUN_GAP)/.test(c) ? c : c.replace(':BLOCK', ':WARNING')));
    expect(codes(r, scene, scene).map((c) => c.replace('CORNER_NOT_RECIPROCAL:WARNING', 'CORNER_NOT_RECIPROCAL:BLOCK'))).toEqual(softened);
    expect(check(r, scene, scene).ok).toBe(true);
  });

  it('a room edit on unchanged run content only warns; a new key under it still blocks; free items keep their BLOCK', () => {
    const wide = rectRoom(5, 3);
    const stored = applyRunPoses(wide, kitchen([member('a', 'r0', 3.2), member('b', 'r0', 3.8)], [run('r0', 'w0')], wide), dims, T);
    expect(codes(wide, stored, stored)).toEqual(['RUN_GAP:WARNING']);
    const shrunk = rectRoom(4, 3);
    expect(codes(shrunk, stored, stored)).toEqual(['ROOM_BOUNDARY:WARNING', 'RUN_GAP:WARNING', 'RUN_OVERFLOW:WARNING']);
    expect(codes(shrunk, stored)).toEqual(['ROOM_BOUNDARY:BLOCK', 'RUN_GAP:WARNING', 'RUN_OVERFLOW:BLOCK']);
    // A new member over the end is a new key: BLOCK. A free item outside the room is never softened.
    const more = { ...stored, items: [...stored.items, member('c', 'r0', 4.4)] };
    expect(codes(shrunk, more, stored).filter((c) => c.endsWith('BLOCK'))).toEqual(['ROOM_BOUNDARY:BLOCK', 'RUN_OVERFLOW:BLOCK']);
    const free = { ...stored, items: [...stored.items, item('s', 'sofa', { position: { x: 3.9, y: 0, z: 1 } })] };
    const storedFree = free;
    expect(codes(shrunk, free, storedFree).filter((c) => c.endsWith('BLOCK'))).toEqual(['ROOM_BOUNDARY:BLOCK']);
    // A column added in the span and a lowered ceiling over a tall unit are softened the same way.
    const tall = applyRunPoses(room, kitchen([member('t', 'r0', 0, 'tall'), member('a', 'r0', 1)], [run('r0', 'w0')]), dims, T);
    const column = rectRoom(4, 3, { structures: [{ id: 'c', kind: 'COLUMN', shape: 'RECT', x: 1.3, z: 0.3, width: 0.3, depth: 0.3, rotationY: 0 }], ceilingHeight: 2 });
    expect(codes(column, tall)).toEqual(['RUN_GAP:WARNING', 'STRUCTURE_COLLISION:BLOCK', 'VERTICAL_BOUNDARY:BLOCK']);
    expect(codes(column, tall, tall)).toEqual(['RUN_GAP:WARNING', 'STRUCTURE_COLLISION:WARNING', 'VERTICAL_BOUNDARY:WARNING']);
    // A raised area drawn under a base run.
    const step = rectRoom(4, 3, { raisedAreas: [{ id: 'r', x: 0, z: 0, width: 1.3, depth: 3, elevation: 0.1 }] });
    expect(codes(step, tall, tall)).toContain('STEP_STRADDLE:WARNING');
    expect(codes(step, tall)).toContain('STEP_STRADDLE:BLOCK');
  });

  it('a retired wall id detaches a WALL run: RUN_DETACHED and WALL_PENETRATION are softened together', () => {
    const units = applyRunPoses(room, kitchen([member('u', 'w', 0, 'wall')], [run('w', 'w0', { kind: 'WALL' })]), dims, T);
    const retired = { ...room, walls: [{ id: 'n0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], floorPolygon: [[0, 0.5], [4, 0.5], [4, 3], [0, 3]] as RoomDocument['floorPolygon'] };
    expect(codes(retired, units)).toEqual(['ROOM_BOUNDARY:BLOCK', 'RUN_DETACHED:BLOCK:wall-missing', 'WALL_PENETRATION:BLOCK']);
    expect(codes(retired, units, units)).toEqual(['ROOM_BOUNDARY:WARNING', 'RUN_DETACHED:WARNING:wall-missing', 'WALL_PENETRATION:WARNING']);
  });

  it('validating a scene equals validating its normalised form (server normalisation vs the editor path)', () => {
    const r = rectRoom(4, 3, { openings: [{ id: 'd', wallIndex: 1, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 1, swing: 'NONE' }] });
    const s = kitchen([member('a', 'r0', 0), member('b', 'r0', 1), member('u', 'w', 0, 'wall'), member('c', 'r1', 0)], [run('r0', 'w0'), run('w', 'w0', { kind: 'WALL' }), run('r1', 'w1')], r);
    expect(check(r, applyRunPoses(r, s, dims, T)).issues).toEqual(check(r, s).issues);
  });
});

describe('CV3-03 ITEM_OVERLAP exemptions (§6.3 step 6) and the wall kind (m16)', () => {
  it('derived members of one run, a slot guest in its host: exempt; detached members: not', () => {
    const s = kitchen([member('a', 'r0', 0), member('b', 'r0', 0.5)], [run('r0', 'w0')]);
    expect(codes(room, s)).toEqual(['RUN_MODULE_OVERLAP:BLOCK']);
    const guest = kitchen([member('a', 'r0', 0), member('b', 'r0', 1), item('o', 'oven', { slot: { hostItemId: 'a', key: 'oven' }, position: { x: 0.3, y: 0, z: 0.3 } })], [run('r0', 'w0')]);
    expect(codes(room, guest)).toEqual(['RUN_GAP:WARNING']);
    const lost = kitchen([member('a', 'r0', 0, 'base', { position: { x: 1, y: 0, z: 1 } }), member('b', 'r0', 0.6, 'base', { position: { x: 1.2, y: 0, z: 1 } })], [run('r0', 'gone')]);
    // One RUN_DETACHED per member (review M2).
    expect(codes(room, lost)).toEqual(['ITEM_OVERLAP:WARNING', 'RUN_DETACHED:BLOCK:wall-missing', 'RUN_DETACHED:BLOCK:wall-missing']);
  });

  it('a free shelf against a wall unit is a wall overlap; two free shelves are not checked', () => {
    const shelf = (id: string, x: number) => item(id, 'shelf', { wallIndex: 0, position: { x, y: 1.6, z: 0.125 } });
    const s = kitchen([member('u', 'w', 0, 'wall'), shelf('s1', 0.5)], [run('w', 'w0', { kind: 'WALL' })]);
    expect(codes(room, s)).toEqual(['ITEM_OVERLAP:WARNING:wall']);
    expect(codes(room, sceneOf([shelf('s1', 1), shelf('s2', 1.2)], []))).toEqual([]);
  });
});
