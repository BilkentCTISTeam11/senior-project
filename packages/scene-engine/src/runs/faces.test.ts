/** CV3-03d (§9, §11): base and wall runs on interior-wall faces. */
import { describe, expect, it } from 'vitest';
import type { KitchenRun, RoomDocument, RoomStructure, SceneDocument } from '@keyif/scene-schema';
import { customFurnitureBaselineOf } from '../customFurniture';
import { runGeometryBaselineOf, validateScene } from '../validation';
import { applyRunPoses, layoutRuns } from './layout';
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
