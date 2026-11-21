import { describe, expect, it } from 'vitest';
import type { PlacedItem, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { deleteVertex, splitWall } from '../wallIds';
import { CARCASS_DEFAULTS } from '../carcass/constants';
import { applyRunPoses, layoutRuns } from './layout';
import { runFrame } from './frame';
import { insertIntoRun, moveInRun, removeFromRun, resizeInRun, snapAlongRun, suggestReattach } from './ops';
import { FILLER_RANGE, RUN_DRAG_SNAP } from './constants';
import { dims, faced, item, member, rectRoom, rng, roomOf, run, sceneOf, templates } from './runs.testkit';

const T = templates();
const pose = (s: SceneDocument, id: string) => {
  const i = s.items.find((x) => x.id === id)!;
  return { x: i.position.x, y: i.position.y, z: i.position.z, r: i.rotationY, w: i.wallIndex };
};
const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 9);
const rotated = (polygon: Vec2[], deg: number, about: Vec2 = [0, 0]): Vec2[] => {
  const t = (deg * Math.PI) / 180;
  return polygon.map(([x, z]) => [
    about[0] + (x - about[0]) * Math.cos(t) - (z - about[1]) * Math.sin(t),
    about[1] + (x - about[0]) * Math.sin(t) + (z - about[1]) * Math.cos(t),
  ]);
};

describe('CV3-03 runFrame (§5.1)', () => {
  const room = rectRoom(4, 3);
  const s = (r = run('r0', 'w0'), items: PlacedItem[] = [member('a', 'r0', 0)]) => sceneOf(items, [r]);

  it('frames a room wall from either end', () => {
    expect(runFrame(room, run('r0', 'w0', { inset: 0.2 }), s())).toMatchObject({ roomWallIndex: 0, sigma: 1, fixedAlong: 0.2, wallLength: 4 });
    expect(runFrame(room, run('r0', 'w1', { inset: 0.2, fixedEnd: 'END' }), faced(room, s(run('r0', 'w1')))))
      .toMatchObject({ roomWallIndex: 1, sigma: -1, wallLength: 3, fixedAlong: 2.8 });
  });

  it('detaches: no wall ids, a missing wall, a degenerate wall, a swapped face', () => {
    expect(runFrame({ ...room, walls: undefined }, run('r0', 'w0'), s())).toEqual({ detached: 'no-wall-ids' });
    expect(runFrame(room, run('r0', 'gone'), s())).toEqual({ detached: 'wall-missing' });
    expect(runFrame(room, { ...run('r0', 'x'), wall: { structureId: 'none', side: 'A' } }, s())).toEqual({ detached: 'wall-missing' });
    const sliver = roomOf([[0, 0], [4, 0], [4, 0.0005], [4, 3], [0, 3]]);
    expect(runFrame(sliver, run('r0', 'w1'), s(run('r0', 'w1')))).toEqual({ detached: 'degenerate' });
    // Review m1: a room wall cannot swap faces, so a stale cached facing there never detaches the run.
    expect(runFrame(room, run('r0', 'w0'), s(run('r0', 'w0'), [member('a', 'r0', 0, 'base', { rotationY: Math.PI })]))).toMatchObject({ roomWallIndex: 0 });
    const faceRun = { ...run('r0', 'x'), wall: { structureId: 's', side: 'A' as const } };
    expect(runFrame(partition(0), faceRun, s(faceRun, [member('a', 'r0', 0, 'base', { rotationY: Math.PI })]))).toEqual({ detached: 'face-swapped' });
  });

  /** A 3 m interior wall centred in the room, turned by `deg`. */
  const partition = (deg: number) =>
    rectRoom(4, 3, { structures: [{ id: 's', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 3, depth: 0.1, rotationY: (deg * Math.PI) / 180 }] });

  it('face-swapped is path dependent (m4): one 120° turn of a partition detaches, two 60° turns with a derivation between do not', () => {
    const faceRun = { ...run('r0', 'x'), wall: { structureId: 's', side: 'A' as const } };
    const start = applyRunPoses(partition(0), s(faceRun, [member('a', 'r0', 0.5)]), dims, T);
    // Face A of the unturned partition starts at (0.5, 1.55): the member is 0.8 m along it and 0.3 m out.
    expect(pose(start, 'a')).toMatchObject({ y: 0, r: 0 });
    close(pose(start, 'a').x, 1.3);
    close(pose(start, 'a').z, 1.85);
    expect(layoutRuns(partition(120), start, dims, T).runs.get('r0')!.detach).toBe('face-swapped');
    expect(applyRunPoses(partition(120), start, dims, T)).toBe(start);
    const mid = applyRunPoses(partition(60), start, dims, T);
    expect(layoutRuns(partition(60), start, dims, T).runs.get('r0')!.detach).toBeUndefined();
    expect(layoutRuns(partition(120), mid, dims, T).runs.get('r0')!.detach).toBeUndefined();
    const end = applyRunPoses(partition(120), mid, dims, T);
    // Hand-computed: axis dir (cos r, −sin r), normal (sin r, cos r), face A start = centre − dir·1.5 + normal·0.05.
    const r = (120 * Math.PI) / 180;
    const dir: Vec2 = [Math.cos(r), -Math.sin(r)];
    const n: Vec2 = [Math.sin(r), Math.cos(r)];
    close(pose(end, 'a').x, 2 - dir[0] * 1.5 + n[0] * 0.05 + dir[0] * 0.8 + n[0] * 0.3);
    close(pose(end, 'a').z, 1.5 - dir[1] * 1.5 + n[1] * 0.05 + dir[1] * 0.8 + n[1] * 0.3);
    close(pose(end, 'a').r, r);
  });

  it('corner-moved: a wall split or a deleted vertex never moves a run fixed at its corner (concrete poses kept)', () => {
    // r0 is END-fixed at vertex 1 (linked to r1, which is START-fixed there).
    const runs = [run('r0', 'w0', { fixedEnd: 'END', corners: { end: 'r1' } }), run('r1', 'w1', { corners: { start: 'r0' } })];
    const stored = applyRunPoses(room, faced(room, sceneOf([member('a', 'r0', 0.6), member('b', 'r1', 0.6)], runs)), dims, T);
    expect(pose(stored, 'a')).toEqual({ x: 4 - 0.9, y: 0, z: 0.3, r: 0, w: undefined });
    close(pose(stored, 'b').x, 3.7);
    close(pose(stored, 'b').z, 0.9);
    const split = splitWall(room.floorPolygon, room.walls!, 0, [2, 0], () => 'new');
    const afterSplit = { ...room, floorPolygon: split.polygon, walls: split.walls };
    const layout = layoutRuns(afterSplit, stored, dims, T);
    expect(layout.runs.get('r0')!.detach).toBe('corner-moved');
    expect(layout.runs.get('r1')!.detach).toBe('corner-moved');
    expect(applyRunPoses(afterSplit, stored, dims, T)).toBe(stored);
    // Deleting vertex 1 merges w0 and w1 (w1 is retired): r1 has no wall, r0's fixed corner partner is gone from the
    // adjacent wall.
    const merged = deleteVertex(room.floorPolygon, room.walls!, 1);
    const afterDelete = { ...room, floorPolygon: merged.polygon, walls: merged.walls };
    const deleted = layoutRuns(afterDelete, stored, dims, T);
    expect(deleted.runs.get('r1')!.detach).toBe('wall-missing');
    expect(deleted.runs.get('r0')!.detach).toBe('corner-moved');
    expect(pose(applyRunPoses(afterDelete, stored, dims, T), 'a')).toEqual(pose(stored, 'a'));
  });
});

describe('CV3-03 derived poses (I5, I6, I9)', () => {
  it('axis walls from either end, and a 30° wall', () => {
    const room = rectRoom(4, 3);
    const s = faced(room, sceneOf(
      [member('a', 'r0', 0.3), member('b', 'r1', 0.3), member('c', 'r2', 0)],
      [run('r0', 'w0', { inset: 0.2 }), run('r1', 'w0', { inset: 0.2, fixedEnd: 'END' }), run('r2', 'w1')],
    ));
    const out = applyRunPoses(room, s, dims, T);
    expect(pose(out, 'a')).toMatchObject({ x: 0.8, y: 0, z: 0.3, r: 0, w: undefined });
    expect(pose(out, 'b').x).toBeCloseTo(3.2, 12);
    expect(pose(out, 'c')).toMatchObject({ x: 4 - 0.3, z: 0.3, r: -Math.PI / 2 });
    const tilted = { ...room, floorPolygon: rotated(room.floorPolygon, 30) };
    const t = applyRunPoses(tilted, faced(tilted, s), dims, T);
    const c = Math.cos(Math.PI / 6), sn = Math.sin(Math.PI / 6);
    close(pose(t, 'a').x, 0.8 * c - 0.3 * sn);
    close(pose(t, 'a').z, 0.8 * sn + 0.3 * c);
    close(pose(t, 'a').r, -Math.PI / 6);
  });

  it('wall units are top-aligned at the line wall-unit bottom plus the tallest unit, clamped to the lowest ceiling (O1)', () => {
    const units = (room: RoomDocument) => faced(room, sceneOf(
      [member('u1', 'w', 0, 'wall'), member('u2', 'w', 0.6, 'wall', { size: { height: 0.9 } })],
      [run('w', 'w0', { kind: 'WALL' })],
    ));
    const room = rectRoom(4, 3);
    const out = applyRunPoses(room, units(room), dims, T);
    close(pose(out, 'u1').y, CARCASS_DEFAULTS.wallUnitBottom + 0.9 - 0.72);
    close(pose(out, 'u2').y, CARCASS_DEFAULTS.wallUnitBottom);
    expect(pose(out, 'u1')).toMatchObject({ w: 0, z: 0.175 });
    // A dropped ceiling area over one unit lowers the whole run's top.
    const low = rectRoom(4, 3, { ceilingAreas: [{ id: 'c', x: 0.7, z: 0, width: 0.3, depth: 0.5, elevation: 0.5 }] });
    const clamped = applyRunPoses(low, units(low), dims, T);
    close(pose(clamped, 'u1').y, 2.2 - 0.72);
    close(pose(clamped, 'u2').y, 2.2 - 0.9);
  });

  it('base members stand on a raised floor; an unknown template keeps its cached pose (m6)', () => {
    const room = rectRoom(4, 3, { raisedAreas: [{ id: 'r', x: 0, z: 0, width: 1, depth: 1, elevation: 0.15 }] });
    const s = faced(room, sceneOf(
      [member('a', 'r0', 0), member('x', 'r0', 1, 'unknown', { position: { x: 9, y: 9, z: 9 } })],
      [run('r0', 'w0')],
    ));
    const out = applyRunPoses(room, s, dims, T);
    expect(pose(out, 'a').y).toBe(0.15);
    expect(pose(out, 'x')).toMatchObject({ x: 9, y: 9, z: 9 });
    // Without a catalogue nothing is derived.
    expect(applyRunPoses(room, s, dims, null)).toBe(s);
  });

  it('a wall run without the line carcass keeps its cached poses', () => {
    const room = rectRoom(4, 3);
    const s = faced(room, sceneOf([member('u1', 'w', 0, 'wall')], [run('w', 'w0', { kind: 'WALL' })]));
    expect(applyRunPoses(room, s, dims, templates({ lineCarcassKnown: false }))).toBe(s);
  });

  it('identity and idempotence; only poses change, never runOffset, inset, widths or other fields', () => {
    const room = rectRoom(4, 3);
    const s = faced(room, sceneOf([member('a', 'r0', 0.25, 'base', { wallIndex: 3 })], [run('r0', 'w0', { inset: 0.1 })]));
    const once = applyRunPoses(room, s, dims, T);
    expect(once).not.toBe(s);
    expect(once.items[0]).not.toHaveProperty('wallIndex');
    expect(applyRunPoses(room, once, dims, T)).toBe(once);
    expect(once.kitchenRuns).toBe(s.kitchenRuns);
    const { position: _p, wallIndex: _w, ...rest } = s.items[0]!;
    const { position: _q, ...after } = once.items[0]!;
    expect(after).toEqual(rest);
  });

  it('I6: a slot guest moves rigidly with its host exactly once, keeping its height inside the host', () => {
    const room = rectRoom(4, 3);
    const tall = member('t', 'r1', 0.4, 'tall');
    const oven = item('o', 'oven', { slot: { hostItemId: 't', key: 'oven' }, position: { x: 0, y: 0, z: 0 } });
    const s = applyRunPoses(room, faced(room, sceneOf([tall, oven], [run('r1', 'w1')])), dims, T);
    const host0 = pose(s, 't');
    const placed = { ...s, items: s.items.map((i) => (i.id === 'o' ? { ...i, position: { x: host0.x - 0.02, y: 0.9, z: host0.z }, rotationY: host0.r } : i)) };
    const wider = { ...room, floorPolygon: [[0, 0], [5, 0], [5, 3], [0, 3]] as Vec2[] };
    const moved = applyRunPoses(wider, placed, dims, T, placed);
    expect(pose(moved, 't').x).toBeCloseTo(host0.x + 1, 12);
    expect(pose(moved, 'o')).toMatchObject({ y: 0.9, r: host0.r });
    expect(pose(moved, 'o').x).toBeCloseTo(host0.x + 1 - 0.02, 12);
    expect(applyRunPoses(wider, moved, dims, T)).toBe(moved);
  });

  it('I9: a non-finite derived pose is never written; the run is detached as degenerate', () => {
    const room = rectRoom(4, 3, { raisedAreas: [{ id: 'r', x: 0, z: 0, width: 1, depth: 1, elevation: Number.NaN }] });
    const s = faced(room, sceneOf([member('a', 'r0', 0)], [run('r0', 'w0')]));
    expect(layoutRuns(room, s, dims, T).runs.get('r0')!.detach).toBe('degenerate');
    expect(applyRunPoses(room, s, dims, T)).toBe(s);
  });

  it('property: random rooms and offsets always give finite poses', () => {
    const r = rng(11);
    for (let k = 0; k < 200; k++) {
      const w = 0.002 + r() * 8, d = 0.002 + r() * 8;
      const room = { ...rectRoom(w, d), floorPolygon: rotated(rectRoom(w, d).floorPolygon, r() * 360, [r() * 10, r() * 10]) };
      const runs = [run('a', `w${k % 4}`, { inset: r() * 30, fixedEnd: r() < 0.5 ? 'START' : 'END' }), run('b', `w${(k + 1) % 4}`, { kind: 'WALL' })];
      const items = [
        member('a1', 'a', r() * 30), member('a2', 'a', r() * 30, 'tall'), member('b1', 'b', r() * 30, 'wall'),
      ];
      const out = applyRunPoses(room, faced(room, sceneOf(items, runs)), dims, T);
      for (const i of out.items) expect([i.position.x, i.position.y, i.position.z, i.rotationY].every(Number.isFinite)).toBe(true);
    }
  });

  it('property: random room edits change no run or member field, delete nothing, and equal a fresh derivation', () => {
    const r = rng(23);
    for (let k = 0; k < 150; k++) {
      const room = rectRoom(3 + r() * 3, 2.5 + r() * 2);
      const runs = [run('a', 'w0', { inset: r() * 0.5, corners: { end: 'b' } }), run('b', 'w1', { corners: { start: 'a' } }), run('u', 'w2', { kind: 'WALL', fixedEnd: 'END' })];
      const s = applyRunPoses(room, faced(room, sceneOf(
        [member('a1', 'a', r()), member('a2', 'a', 1 + r()), member('b1', 'b', r()), member('u1', 'u', r(), 'wall')], runs,
      )), dims, T);
      const edited: RoomDocument = {
        ...room,
        floorPolygon: rotated(room.floorPolygon.map(([x, z]) => [x * (0.8 + r() * 0.5), z * (0.8 + r() * 0.5)] as Vec2), (r() - 0.5) * 120, [r() * 5, r() * 5]),
        ceilingHeight: 2.3 + r(),
      };
      const out = applyRunPoses(edited, s, dims, T);
      expect(out.kitchenRuns).toEqual(s.kitchenRuns);
      expect(out.items.map((i) => i.id)).toEqual(s.items.map((i) => i.id));
      out.items.forEach((i, n) => {
        const { position: _a, rotationY: _b, wallIndex: _c, ...fields } = i;
        const { position: _d, rotationY: _e, wallIndex: _f, ...before } = s.items[n]!;
        expect(fields).toEqual(before);
      });
      const fresh = applyRunPoses(edited, faced(edited, s), dims, T);
      out.items.forEach((i, n) => {
        close(i.position.x, fresh.items[n]!.position.x);
        close(i.position.y, fresh.items[n]!.position.y);
        close(i.position.z, fresh.items[n]!.position.z);
      });
    }
  });
});

describe('CV3-03 layout and editing operations (§5.2, §5.5)', () => {
  const room = rectRoom(4, 3, { openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 3.0, swing: 'NONE' }] });
  const s = faced(room, sceneOf([member('a', 'r0', 0), member('b', 'r0', 0.6), member('c', 'r0', 2)], [run('r0', 'w0')]));
  const layout = layoutRuns(room, s, dims, T).runs.get('r0')!;

  it('lays out members by t0 with the extent, gaps and the door span', () => {
    expect(layout.members.map((m) => [m.item.id, m.t0, m.t1])).toEqual([['a', 0, 0.6], ['b', 0.6, 1.2], ['c', 2, 2.6]]);
    expect(layout.extent).toEqual([0, 2.6]);
    expect(layout.gaps).toEqual([{ t0: 1.2, width: expect.closeTo(0.8, 9), suggestion: 'module' }]);
    expect(layout.openings).toEqual([expect.objectContaining({ openingId: 'd', t0: expect.closeTo(2.95, 9), t1: expect.closeTo(3.85, 9) })]);
  });

  it('a gap at a free fixed end and between members; none before a member at a corner fixed end', () => {
    const gapped = faced(room, sceneOf([member('a', 'r0', 0.1), member('b', 'r0', 0.72)], [run('r0', 'w1')]));
    expect(layoutRuns(room, gapped, dims, T).runs.get('r0')!.gaps.map((g) => g.suggestion)).toEqual(['filler', 'shift']);
  });

  it('ripple, refuse, overflow, door, close, remove-last, resize, move and snap', () => {
    expect(insertIntoRun(layout, { id: 'x', width: 0.6 }, 0.6, 'ripple')).toEqual({ ok: true, offsets: new Map([['x', 0.6], ['b', 1.2]]) });
    expect(insertIntoRun(layout, { id: 'x', width: 0.6 }, 0.6, 'refuse')).toEqual({ ok: false, reason: 'occupied' });
    expect(insertIntoRun(layout, { id: 'x', width: 0.6 }, 0.3, 'ripple')).toEqual({ ok: false, reason: 'occupied' });
    expect(insertIntoRun(layout, { id: 'x', width: 0.6 }, 3.6, 'refuse')).toEqual({ ok: false, reason: 'overflow' });
    expect(insertIntoRun(layout, { id: 'x', width: 0.6 }, 2.6, 'refuse')).toEqual({ ok: false, reason: 'opening' });
    // Rippling c over the door is refused too.
    expect(insertIntoRun(layout, { id: 'x', width: 1.4 }, 1.2, 'ripple')).toEqual({ ok: false, reason: 'opening' });
    const removed = removeFromRun(layout, 'b', true);
    expect(removed.removeRun).toBe(false);
    expect(removed.offsets.get('c')).toBeCloseTo(1.4, 12);
    expect(removeFromRun(layout, 'b', false).offsets.size).toBe(0);
    const single = layoutRuns(room, faced(room, sceneOf([member('a', 'r0', 0)], [run('r0', 'w0')])), dims, T).runs.get('r0')!;
    expect(removeFromRun(single, 'a', true).removeRun).toBe(true);
    expect(resizeInRun(layout, 'a', 0.9)).toEqual({ ok: true, offsets: new Map([['a', 0], ['b', 0.9]]) });
    expect(moveInRun(layout, 'c', 1)).toEqual({ ok: false, reason: 'occupied' });
    expect(moveInRun(layout, 'c', 1.3)).toEqual({ ok: true, offsets: new Map([['c', 1.3]]) });
    expect(snapAlongRun(layout, 0.6, 1.23)).toEqual({ runOffset: 1.2, snappedTo: 'neighbour' });
    expect(snapAlongRun(layout, 0.6, 0.03)).toEqual({ runOffset: 0, snappedTo: 'fixed-end' });
    expect(snapAlongRun(layout, 0.6, 1.6)).toEqual({ runOffset: 1.6, snappedTo: null });
  });

  it('the free wall end is a snap target; a drag snaps within RUN_DRAG_SNAP only and lands exactly flush', () => {
    // Wall 4.00 m, run inset 0: a 0.6 module's farthest offset is 3.4 (the wall end).
    expect(snapAlongRun(layout, 0.6, 3.38, RUN_DRAG_SNAP)).toEqual({ runOffset: 3.4, snappedTo: 'wall-end' });
    // Closer to a neighbour's edge than to the wall end: the nearest wins; exact, not rounded.
    expect(snapAlongRun(layout, 0.6, 1.21, RUN_DRAG_SNAP)).toEqual({ runOffset: 1.2, snappedTo: 'neighbour' });
    // 3 cm is the range; 4 cm away keeps the gap (a filler-sized gap stays possible), 0.04 is still within the 5 cm default.
    expect(snapAlongRun(layout, 0.6, 1.24, RUN_DRAG_SNAP)).toEqual({ runOffset: 1.24, snappedTo: null });
    expect(snapAlongRun(layout, 0.6, 1.24)).toEqual({ runOffset: 1.2, snappedTo: 'neighbour' });
    // Inclusive: a gap of exactly 3 cm snaps (float noise on the 0.1 mm grid cannot flip it).
    expect(snapAlongRun(layout, 0.6, 1.23, RUN_DRAG_SNAP)).toEqual({ runOffset: 1.2, snappedTo: 'neighbour' });
    expect(snapAlongRun(layout, 0.6, 1.2 + RUN_DRAG_SNAP + 1e-9, RUN_DRAG_SNAP)).toEqual({ runOffset: 1.2, snappedTo: 'neighbour' });
    expect(RUN_DRAG_SNAP).toBe(FILLER_RANGE[0]);
  });

  it('a corner reservation limits insertion and is a snap target', () => {
    const corner = rectRoom(4, 3);
    const runs = [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })];
    const lay = layoutRuns(corner, faced(corner, sceneOf([member('p1', 'p', 0.6), member('q1', 'q', 0)], runs)), dims, T);
    const p = lay.runs.get('p')!;
    expect(p.cornerLimits.fixed).toBeCloseTo(0.6, 9);
    expect(insertIntoRun(p, { id: 'x', width: 0.3 }, 0.2, 'refuse')).toEqual({ ok: false, reason: 'corner' });
    expect(snapAlongRun(p, 0.6, 0.62)).toEqual({ runOffset: expect.closeTo(0.6, 9), snappedTo: 'corner' });
  });

  it('suggestReattach finds the wall behind a detached run, or the swapped face; never applies it', () => {
    const stored = applyRunPoses(room, s, dims, T);
    const lost = { ...stored, kitchenRuns: [run('r0', 'gone')] };
    expect(suggestReattach(room, lost.kitchenRuns[0]!, lost)).toEqual({ wallId: 'w0' });
    const withWall = rectRoom(4, 3, { structures: [{ id: 's', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 3, depth: 0.1, rotationY: 0 }] });
    const onFace = { ...stored, items: stored.items.map((i) => ({ ...i, position: { ...i.position, z: 1.55 + 0.3 } })) };
    expect(suggestReattach(withWall, lost.kitchenRuns[0]!, onFace)).toEqual({ structureId: 's', side: 'A' });
    const flipped = { ...onFace, items: onFace.items.map((i) => ({ ...i, rotationY: Math.PI, position: { ...i.position, z: 1.45 - 0.3 } })) };
    expect(suggestReattach(withWall, lost.kitchenRuns[0]!, flipped)).toEqual({ structureId: 's', side: 'B' });
    expect(suggestReattach(rectRoom(1, 1), lost.kitchenRuns[0]!, stored)).toBeNull();
  });
});
