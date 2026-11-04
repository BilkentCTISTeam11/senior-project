/** CV3-03d (§9, §11): base and wall runs on interior-wall faces. */
import { describe, expect, it } from 'vitest';
import type { KitchenRun, RoomDocument, RoomStructure, SceneDocument } from '@keyif/scene-schema';
import { customFurnitureBaselineOf } from '../customFurniture';
import { runGeometryBaselineOf, validateScene } from '../validation';
import { applyRunPoses, layoutRuns } from './layout';
import { runMemoryOf } from './frame';
import { itemWallSegment } from './walls';
import { dims, faced, member, rectRoom, run, sceneOf, templates } from './runs.testkit';

const T = templates();
/** A 2 m partition across a 4 × 3 m room: axis from (1, 1.5) along +x; face A looks to +z, face B to −z. */
const wall = (extra: Partial<RoomStructure> = {}): RoomStructure => ({ id: 's', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0, ...extra });
const roomWith = (s: RoomStructure | null, extra: Partial<RoomDocument> = {}) => rectRoom(4, 3, { structures: s ? [s] : [], ...extra });
const faceRun = (id: string, side: 'A' | 'B', extra: Partial<KitchenRun> = {}): KitchenRun => ({ ...run(id, 'x', extra), wall: { structureId: 's', side } });
const pose = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!;
const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 9);
const codes = (room: RoomDocument, s: SceneDocument, stored?: SceneDocument) =>
  validateScene(room, s, dims, {
    skipWalkway: true, templates: T,
    ...(stored ? { previousCustomFurniture: { ...customFurnitureBaselineOf(stored, T), geometry: runGeometryBaselineOf(room, stored, dims, T) } } : {}),
  }).issues.filter((i) => !i.code.startsWith('CONFIG_')).map((i) => `${i.code}:${i.severity}`).sort();

const kitchen = (room: RoomDocument) =>
  faced(room, sceneOf(
    [member('a1', 'A', 0.2), member('b1', 'B', 0.2), member('wa', 'WA', 0, 'wall'), member('wb', 'WB', 0, 'wall')],
    [faceRun('A', 'A'), faceRun('B', 'B'), faceRun('WA', 'A', { kind: 'WALL' }), faceRun('WB', 'B', { kind: 'WALL' })],
  ));

describe('CV3-03d frames and poses on faces A and B', () => {
  it('base and wall members stand on their face, facing out of it; wall units hang top-aligned with no wall index', () => {
    const room = roomWith(wall());
    const out = applyRunPoses(room, kitchen(room), dims, T);
    // Face A starts at (1, 1.55): a1 is 0.2 + 0.3 m along it and 0.3 m out (+z).
    expect([pose(out, 'a1').position.x, pose(out, 'a1').position.y]).toEqual([1.5, 0]);
    close(pose(out, 'a1').position.z, 1.85);
    close(pose(out, 'a1').rotationY, 0);
    // Face B runs the same way along the axis from (1, 1.45), out toward −z, so it faces −z (its local +X is −dir).
    close(pose(out, 'b1').position.x, 1.5);
    close(pose(out, 'b1').position.z, 1.15);
    close(Math.cos(pose(out, 'b1').rotationY), -1);
    // Wall units: 1.45 m bottom (0.72 m units), 0.175 m out, no wallIndex on a face.
    close(pose(out, 'wa').position.y, 1.45);
    close(pose(out, 'wa').position.z, 1.55 + 0.175);
    close(pose(out, 'wb').position.z, 1.45 - 0.175);
    for (const id of ['a1', 'b1', 'wa', 'wb']) expect(pose(out, id).wallIndex).toBeUndefined();
    // The validator hangs them on their face: no penetration or detachment, and no structure collision when flush.
    expect(codes(room, out)).toEqual(['RUN_GAP:WARNING', 'RUN_GAP:WARNING']);
  });

  it('the wall-unit top clamps to a dropped ceiling over the face', () => {
    const room = roomWith(wall(), { ceilingAreas: [{ id: 'c', x: 1, z: 1.5, width: 1, depth: 0.5, elevation: 0.6 }] });
    const out = applyRunPoses(room, kitchen(room), dims, T);
    close(pose(out, 'wa').position.y, 2.1 - 0.72);
    close(pose(out, 'wb').position.y, 1.45);
  });

  it('itemWallSegment: a member takes its run face; a free wall item its room wall; a detached member its own wall index', () => {
    const room = roomWith(wall());
    const s = kitchen(room);
    const layout = layoutRuns(room, s, dims, T);
    expect(itemWallSegment(pose(s, 'wa'), room, layout)?.start).toEqual([1, 1.55]);
    expect(itemWallSegment({ id: 'free', wallIndex: 2 }, room, layout)?.index).toBe(2);
    expect(itemWallSegment(pose(s, 'wa'), room, null)).toBeNull();
    // A member of a detached (wall-missing) run falls back to its own wall index, or to none.
    const gone = roomWith(null);
    const detached = layoutRuns(gone, s, dims, T);
    expect(detached.runs.get('WA')!.detach).toBe('wall-missing');
    expect(itemWallSegment({ ...pose(s, 'wa'), wallIndex: 1 }, gone, detached)?.index).toBe(1);
    expect(itemWallSegment(pose(s, 'wa'), gone, detached)).toBeNull();
  });
});

describe('CV3-03d structure edits re-derive; a π turn or a deletion detaches (softened)', () => {
  const stored = applyRunPoses(roomWith(wall()), kitchen(roomWith(wall())), dims, T);

  it('move, resize and thickness: the faces follow, offsets and widths are kept', () => {
    const moved = applyRunPoses(roomWith(wall({ x: 2.5 })), stored, dims, T);
    close(pose(moved, 'a1').position.x, 2.0);
    close(pose(moved, 'wb').position.x, 1.8);
    // 3 m long: the axis starts at x = 0.5, where every run's fixed end is.
    const longer = applyRunPoses(roomWith(wall({ width: 3 })), stored, dims, T);
    close(pose(longer, 'a1').position.x, 1.0);
    // 0.2 m thick: face A at z = 1.6, face B at z = 1.4.
    const thicker = applyRunPoses(roomWith(wall({ depth: 0.2 })), stored, dims, T);
    close(pose(thicker, 'a1').position.z, 1.9);
    close(pose(thicker, 'b1').position.z, 1.1);
    expect(moved.items.map((i) => [i.runOffset, i.config!.width])).toEqual(stored.items.map((i) => [i.runOffset, i.config!.width]));
  });

  it('a π rotation is face-swapped and a deleted structure wall-missing: RUN_DETACHED, softened with the stored scene', () => {
    const turned = roomWith(wall({ rotationY: Math.PI }));
    expect(layoutRuns(turned, stored, dims, T).runs.get('A')!.detach).toBe('face-swapped');
    expect(applyRunPoses(turned, stored, dims, T)).toBe(stored);
    const gone = roomWith(null);
    expect(layoutRuns(gone, stored, dims, T).runs.get('WA')!.detach).toBe('wall-missing');
    const blocked = codes(gone, stored).filter((c) => c.endsWith(':BLOCK'));
    expect(blocked).toEqual(expect.arrayContaining(['RUN_DETACHED:BLOCK', 'WALL_PENETRATION:BLOCK']));
    expect(codes(gone, stored, stored).filter((c) => c.endsWith(':BLOCK'))).toEqual([]);
  });
});

describe('03d review: the stored scene decides face-swapped; detached members keep their stored poses', () => {
  const room0 = roomWith(wall());
  const stored = applyRunPoses(room0, kitchen(room0), dims, T);
  const memory = runMemoryOf(stored);
  const baseline = (s: SceneDocument, room: RoomDocument) => ({ ...customFurnitureBaselineOf(s, T), geometry: runGeometryBaselineOf(room, s, dims, T) });
  const validate = (room: RoomDocument, s: SceneDocument, saved?: SceneDocument) =>
    validateScene(room, s, dims, { skipWalkway: true, templates: T, ...(saved ? { previousCustomFurniture: baseline(saved, room) } : {}) })
      .issues.filter((i) => !i.code.startsWith('CONFIG_')).map((i) => `${i.code}:${i.severity}:${i.itemIds.join(',')}`).sort();

  it('m1: a new face run needs no rotation from the client: it attaches and the server derives it', () => {
    const fresh = sceneOf([member('n1', 'N', 0, 'base', { rotationY: 0.4 })], [faceRun('N', 'B')]);
    const out = applyRunPoses(room0, fresh, dims, T, fresh, runMemoryOf(sceneOf([], [])));
    close(Math.cos(pose(out, 'n1').rotationY), -1);
  });

  it('m1: new members cannot outvote stored ones — after a π turn the run stays detached and its stored member stays put', () => {
    const turned = roomWith(wall({ rotationY: Math.PI }));
    // Two new members with the new face's rotation join run A (one stored member, a1).
    const added = { ...stored, items: [...stored.items, member('x1', 'A', 0.8, 'base', { rotationY: 0 }), member('x2', 'A', 1.4, 'base', { rotationY: 0 })] };
    expect(layoutRuns(turned, added, dims, T, memory).runs.get('A')!.detach).toBe('face-swapped');
    expect(pose(applyRunPoses(turned, added, dims, T, added, memory), 'a1').position).toEqual(pose(stored, 'a1').position);
    // m3: the new members of the detached run are new keys: BLOCK, without and with the stored baseline.
    expect(validate(turned, added, stored)).toEqual(expect.arrayContaining(['RUN_DETACHED:BLOCK:x1', 'RUN_DETACHED:BLOCK:x2', 'RUN_DETACHED:WARNING:a1']));
  });

  it('m1: on an attached run, new members with a default rotation do not detach it (the stored members vote)', () => {
    const added = { ...stored, items: [...stored.items, member('x1', 'B', 0.8, 'base', { rotationY: 0 }), member('x2', 'B', 1.4, 'base', { rotationY: 0 })] };
    expect(layoutRuns(room0, added, dims, T, memory).runs.get('B')!.detach).toBeUndefined();
    const out = applyRunPoses(room0, added, dims, T, added, memory);
    close(Math.cos(pose(out, 'x1').rotationY), -1);
    expect(validate(room0, out, stored).filter((c) => c.includes('BLOCK'))).toEqual([]);
  });

  it('m3: a new face-swapped run blocks without a baseline', () => {
    const turned = roomWith(wall({ rotationY: Math.PI }));
    expect(validate(turned, stored)).toEqual(expect.arrayContaining(['RUN_DETACHED:BLOCK:a1', 'RUN_DETACHED:BLOCK:b1']));
  });

  it('m4: a detached member moved by a client goes back to its stored pose', () => {
    const gone = roomWith(null);
    const moved = { ...stored, items: stored.items.map((i) => (i.id === 'wa' ? { ...i, position: { x: 3, y: 1, z: 2 } } : i)) };
    const out = applyRunPoses(gone, moved, dims, T, moved, memory);
    expect(pose(out, 'wa').position).toEqual(pose(stored, 'wa').position);
    expect(validate(gone, moved, stored).filter((c) => c.includes('BLOCK'))).toEqual([]);
  });
});

describe('CV3-03d partition openings conflict on both faces', () => {
  it('a door through the partition crosses the base runs of both faces; a window is behind both faces’ wall units', () => {
    const door = roomWith(wall(), { structureOpenings: [{ id: 'd', structureId: 's', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.4, swing: 'NONE' }] });
    const s1 = applyRunPoses(door, kitchen(door), dims, T);
    const issues = validateScene(door, s1, dims, { skipWalkway: true, templates: T }).issues;
    expect(issues.filter((i) => i.code === 'RUN_OPENING_CONFLICT').map((i) => i.details?.runId).sort()).toEqual(['A', 'B', 'WA', 'WB']);
    const window = roomWith(wall(), { structureOpenings: [{ id: 'w', structureId: 's', type: 'WINDOW', width: 0.8, height: 0.8, sillHeight: 1.3, offset: 0.2, swing: 'NONE' }] });
    const s2 = applyRunPoses(window, kitchen(window), dims, T);
    const over = validateScene(window, s2, dims, { skipWalkway: true, templates: T }).issues.filter((i) => i.code === 'WALL_UNIT_OVER_WINDOW');
    expect(over.map((i) => i.itemIds[0]).sort()).toEqual(['wa', 'wb']);
  });

  it('faces have no corners: a blind module on a face is misplaced; a corners entry is invalid', () => {
    const room = roomWith(wall());
    const s = faced(room, sceneOf([member('x', 'A', 0, 'blind', { options: { blindSide: 'L' } })], [faceRun('A', 'A', { corners: { start: 'B' } }), faceRun('B', 'B')]));
    expect(codes(room, s)).toEqual(expect.arrayContaining(['CORNER_INVALID:BLOCK', 'CORNER_MODULE_MISPLACED:BLOCK']));
  });

  it('no fade for face runs (D10, §9.5)', () => {
    const room = roomWith(wall());
    expect([...layoutRuns(room, kitchen(room), dims, T).fadeWall.keys()]).toEqual([]);
  });
});
