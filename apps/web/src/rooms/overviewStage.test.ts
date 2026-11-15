import { describe, expect, it } from 'vitest';
import { homeDollhouse, type DollhouseInput, type DollhouseSpace } from '@keyif/scene-engine';
import { isometricPosition, lerpFrame } from './dollhouseView';
import {
  contextBand, defaultLevelId, groundLift, initialStage, initialState, LEVEL_ELEVATION, lerpStageTarget, levelBox, levelsByElevation, lowWallHeight, mergeStageParams, moveDuration,
  normalizeState, orbitPose, overviewHomeFrom, parseStageParams, ROOM_TO_ROOM_MS, roomBoxOf, stageParams, stageTarget, stageUp, STAGE_MS,
  type OverviewBox, type OverviewHome, type OverviewState,
} from './overviewStage';

const box = (minX: number, minZ: number, maxX: number, maxZ: number, y: number, h = 2.6): OverviewBox => ({ minX, minZ, maxX, maxZ, minY: y - 0.1, maxY: y + h });

// Three levels at 0, 2.8 and 5.6 m; two rooms each. Home y range: -0.1 .. 8.2 (height 8.3).
const levels = [{ id: 'L0', elevation: 0 }, { id: 'L1', elevation: 2.8 }, { id: 'L2', elevation: 5.6 }];
const rooms = [
  { spaceId: 'a0', levelId: 'L0', box: box(0, 0, 4, 3, 0) },
  { spaceId: 'b0', levelId: 'L0', box: box(4, 0, 9, 3, 0) },
  { spaceId: 'a1', levelId: 'L1', box: box(0, 0, 4, 3, 2.8) },
  { spaceId: 'b1', levelId: 'L1', box: box(4, 0, 9, 3, 2.8) },
  { spaceId: 'a2', levelId: 'L2', box: box(0, 0, 4, 3, 5.6) },
  { spaceId: 'b2', levelId: 'L2', box: box(4, 0, 9, 3, 5.6) },
];
const stairs = [
  { connectionId: 's01', lowerLevelId: 'L0', upperLevelId: 'L1', lowerSpaceId: 'a0', upperSpaceId: 'a1' },
  { connectionId: 's12', lowerLevelId: 'L1', upperLevelId: 'L2', lowerSpaceId: 'a1', upperSpaceId: 'a2' },
];
const home: OverviewHome = { levels, rooms, stairs };
const HOME_H = 8.3;

describe('stageTarget out', () => {
  const t = stageTarget('out', home);
  it('shows every level in place, caps on, all walls, free orbit with polar 20-85 degrees', () => {
    expect(t.state).toEqual({ stage: 'out', levelId: null, spaceId: null });
    // Every level carries the same full-height band (the whole home plus 1 m), so a move to a cross-section interpolates it.
    for (const id of ['L0', 'L1', 'L2']) expect(t.levels[id]).toEqual({ offsetY: 0, dim: 0, alpha: 1, visible: true, clipBand: [-1.1, 9.2], bandFull: true });
    expect(t.capsOn).toBe(true);
    expect(t.wallMode).toBe('all');
    // Full walls: every room's cut is its top.
    for (const r of rooms) expect(t.wallCut[r.spaceId]).toBeCloseTo(r.box.maxY);
    expect(t.pickable).toEqual(['levels']);
    expect(t.orbit.minPolar).toBeCloseTo((20 * Math.PI) / 180);
    expect(t.orbit.maxPolar).toBeCloseTo((85 * Math.PI) / 180);
    expect('azimuthRange' in t.orbit).toBe(false);
    expect(Object.values(t.roomDim).every((d) => d === 0)).toBe(true);
  });
  it('frames the whole home isometrically, like the dollhouse', () => {
    expect(t.frame.target[0]).toBeCloseTo(4.5);
    expect(t.frame.target[1]).toBeCloseTo((-0.1 + 8.2) / 2);
    expect(t.frame.target[2]).toBeCloseTo(1.5);
    const radius = Math.hypot(9, HOME_H, 3) / 2;
    const iso = isometricPosition({ target: t.frame.target, radius }, 0);
    t.frame.position.forEach((v, i) => expect(v).toBeCloseTo(iso[i]!));
    // Zoom limits bracket the fit distance.
    const d = Math.hypot(...t.frame.position.map((v, i) => v - t.frame.target[i]!) as [number, number, number]);
    expect(t.orbit.minDistance).toBeLessThan(d);
    expect(t.orbit.maxDistance).toBeGreaterThan(d);
  });
  it('draws every stair without ghosts', () => {
    expect(t.stairs).toEqual([
      { connectionId: 's01', drawn: true, alpha: 1, ghostLevelId: null, ghostSpaceId: null },
      { connectionId: 's12', drawn: true, alpha: 1, ghostLevelId: null, ghostSpaceId: null },
    ]);
  });
});

describe('stageTarget level', () => {
  const t = stageTarget('level', home, 'L1');
  it('keeps the chosen level in place, dims the one below and slides the one above out of sight', () => {
    expect(t.state).toEqual({ stage: 'level', levelId: 'L1', spaceId: null });
    expect(t.levels.L1).toEqual({ offsetY: 0, dim: 0, alpha: 1, visible: true, clipBand: [-1.1, 9.2], bandFull: true });
    expect(t.levels.L0!.dim).toBeCloseTo(0.35);
    expect(t.levels.L0!.alpha).toBe(1);
    expect(t.levels.L0!.visible).toBe(true);
    expect(t.levels.L0!.offsetY).toBe(0);
    // E22b isolation: the storey below is only its cross-section at the chosen floor (2.8 m) up to the low-wall cut (+0.65 m); its
    // own floors, short walls and roof lie outside that band.
    expect(t.levels.L0!.clipBand![0]).toBeCloseTo(2.8);
    expect(t.levels.L0!.clipBand![1]).toBeCloseTo(2.8 + lowWallHeight(2.6));
    expect(t.levels.L2!.offsetY).toBeCloseTo(1.2 * HOME_H);
    expect(t.levels.L2).toMatchObject({ alpha: 0, visible: false, dim: 0 });
  });
  it('contextBand starts at the lowest chosen floor, ends at the highest low cut and ignores other levels', () => {
    const stepped: OverviewHome = { levels, rooms: [...rooms, { spaceId: 'step', levelId: 'L1', box: box(9, 0, 12, 3, 3.0) }], stairs };
    const [lo, hi] = contextBand(stepped, 'L1');
    expect(lo).toBeCloseTo(2.8);
    expect(hi).toBeCloseTo(3.0 + lowWallHeight(2.6));
    expect(contextBand({ levels, rooms: [] }, 'L2')[0]).toBeCloseTo(5.6);
  });
  it('shows a stair only while it touches the chosen level (incoming and outgoing); the others fade out', () => {
    expect(stageTarget('level', home, 'L2').stairs.map((s) => [s.connectionId, s.alpha])).toEqual([['s01', 0], ['s12', 1]]);
    expect(stageTarget('room', home, null, 'a0').stairs.map((s) => [s.connectionId, s.alpha])).toEqual([['s01', 1], ['s12', 0]]);
  });
  it('E31: a stair is drawn on BOTH of its levels (the flight too, on the level it arrives on); no stage hides the flight', () => {
    for (const [stage, level, room] of [['level', 'L2', null], ['level', 'L1', null], ['level', 'L0', null], ['room', null, 'a2'], ['room', null, 'a1'], ['out', null, null]] as const) {
      for (const s of stageTarget(stage, home, level, room).stairs) expect('mainHidden' in s).toBe(false);
    }
    // Floor L2: the stair arriving from L1 is drawn (its flight shows through the stairwell); the one between L0 and L1 is not.
    expect(stageTarget('level', home, 'L2').stairs.map((s) => [s.connectionId, s.drawn])).toEqual([['s01', false], ['s12', true]]);
    // Floor L1: both the arriving stair (from L0) and the leaving one (to L2).
    expect(stageTarget('level', home, 'L1').stairs.map((s) => [s.connectionId, s.drawn])).toEqual([['s01', true], ['s12', true]]);
  });
  it('E31: the ground plate rises to the chosen level (it stands on the ground, not in the air); outside and on the lowest level it stays', () => {
    expect(stageTarget('out', home).groundLift).toBe(0);
    expect(stageTarget('level', home, 'L0').groundLift).toBe(0);
    expect(stageTarget('level', home, 'L1').groundLift).toBeCloseTo(2.8);
    expect(stageTarget('level', home, 'L2').groundLift).toBeCloseTo(5.6);
    expect(stageTarget('room', home, null, 'a2').groundLift).toBeCloseTo(5.6);
    expect(stageTarget('room', home, null, 'b0').groundLift).toBe(0);
    // The level's own lowest floor counts (a stepped room does not lift the plate above the others), never below the base.
    const stepped: OverviewHome = { levels, rooms: [...rooms, { spaceId: 'step', levelId: 'L1', box: box(9, 0, 12, 3, 3.0) }, { spaceId: 'cellar', levelId: 'L0', box: box(9, 0, 12, 3, -0.5) }], stairs };
    expect(groundLift(stepped, 'L1')).toBeCloseTo(2.8 + 0.5);
    expect(groundLift(stepped, 'L0')).toBe(0);
    // A level without rooms uses its elevation; no level, no rooms: 0.
    expect(groundLift({ levels, rooms: rooms.filter((r) => r.levelId !== 'L2') }, 'L2')).toBeCloseTo(5.6);
    expect(groundLift(home, null)).toBe(0);
    expect(groundLift(home, 'nope')).toBe(0);
    expect(groundLift({ levels, rooms: [] }, 'L1')).toBe(0);
    // The plate lies under the lowest INDOOR floor: a garden below the ground floor, or a low terrace on the level, changes nothing.
    const garden: OverviewHome = { levels, rooms: [...rooms, { spaceId: 'garden', levelId: 'L0', box: box(9, 0, 15, 6, -0.4), outdoor: true }, { spaceId: 'terrace', levelId: 'L1', box: box(9, 0, 12, 3, 2.5), outdoor: true }], stairs };
    expect(groundLift(garden, 'L1')).toBeCloseTo(2.8);
    expect(groundLift(garden, 'L0')).toBe(0);
  });
  it('E31: overviewHomeFrom marks outdoor spaces (kind or room type OUTDOOR), nothing else', () => {
    const geo = (spaceId: string, kind: string, roomType: string | null) => ({
      spaceId, levelId: 'L0', kind, roomType, transform: { x: 0, y: 0, z: 0, rotationY: 0 }, height: 2.6,
      walls: [[0, 0], [4, 0], [4, 3], [0, 3]].map((p2, i, all) => ({ index: i, start: p2 as [number, number], end: all[(i + 1) % 4] as [number, number], length: 1, dir: [1, 0] as [number, number], inwardNormal: [0, 1] as [number, number] })),
    });
    const made = overviewHomeFrom([geo('in', 'ROOM', 'LIVING'), geo('out1', 'OUTDOOR', null), geo('out2', 'ROOM', 'OUTDOOR')], levels);
    expect(made.rooms.map((r) => [r.spaceId, r.outdoor ?? false])).toEqual([['in', false], ['out1', true], ['out2', true]]);
  });
  it('E31: the ground lift interpolates with the stage move', () => {
    const out = stageTarget('out', home), up = stageTarget('level', home, 'L2');
    expect(lerpStageTarget(out, up, 0.25).groundLift).toBeCloseTo(1.4);
    expect(lerpStageTarget(up, stageTarget('level', home, 'L1'), 0.5).groundLift).toBeCloseTo(4.2);
    expect(lerpStageTarget(out, up, 1).groundLift).toBeCloseTo(5.6);
  });
  it('turns caps off, shows every wall (no cut-away by camera angle) and picks rooms', () => {
    expect(t.capsOn).toBe(false);
    expect(t.wallMode).toBe('all');
    expect(t.pickable).toEqual(['rooms']);
  });
  it('cuts the walls of the chosen level low (a quarter of the height, 0.5 to 0.8 m) and leaves every other level at full height', () => {
    // 2.6 m rooms: 0.25 x 2.6 = 0.65 m above the floor (y 2.8 on level L1).
    expect(t.wallCut.a1).toBeCloseTo(2.8 + 0.65);
    expect(t.wallCut.b1).toBeCloseTo(2.8 + 0.65);
    for (const id of ['a0', 'b0', 'a2', 'b2']) expect(t.wallCut[id]).toBeCloseTo(rooms.find((r) => r.spaceId === id)!.box.maxY);
  });
  it('clamps the low wall height: 0.5 m for low rooms, 0.8 m for tall ones, never above the room top', () => {
    expect(lowWallHeight(2.0)).toBe(0.5);
    expect(lowWallHeight(2.6)).toBeCloseTo(0.65);
    expect(lowWallHeight(4)).toBe(0.8);
    expect(lowWallHeight(6)).toBe(0.8);
    expect(lowWallHeight(0.3)).toBeCloseTo(0.3);
    const tall: OverviewHome = { levels: [levels[0]!], rooms: [{ spaceId: 't', levelId: 'L0', box: box(0, 0, 4, 3, 0, 4.5) }, { spaceId: 'u', levelId: 'L0', box: box(4, 0, 8, 3, 0, 2.0) }] };
    const x = stageTarget('level', tall, 'L0');
    expect(x.wallCut.t).toBeCloseTo(0.8);
    expect(x.wallCut.u).toBeCloseTo(0.5);
  });
  it('orbits freely around the vertical axis (no azimuth limit) within polar 25-70 degrees', () => {
    expect('azimuthRange' in t.orbit).toBe(false);
  });
  it('looks down at 55 degrees at the level box from its isometric side', () => {
    const [tx, ty, tz] = t.frame.target;
    expect([tx, ty, tz].map((v) => +v.toFixed(3))).toEqual([4.5, +((2.7 + 5.4) / 2).toFixed(3), 1.5]);
    const dx = t.frame.position[0] - tx, dy = t.frame.position[1] - ty, dz = t.frame.position[2] - tz;
    const elevation = Math.atan2(dy, Math.hypot(dx, dz));
    expect(elevation).toBeCloseTo(LEVEL_ELEVATION);
    expect((elevation * 180) / Math.PI).toBeCloseTo(55);
    expect(dx).toBeGreaterThan(0);
    expect(dz).toBeGreaterThan(0);
  });
  it('looks from polar 25-70 degrees around the frame azimuth', () => {
    expect(t.orbit.minPolar).toBeCloseTo((25 * Math.PI) / 180);
    expect(t.orbit.maxPolar).toBeCloseTo((70 * Math.PI) / 180);
    expect(t.orbit.baseAzimuth).toBeCloseTo(Math.PI / 4);
    // The 55 degree camera sits at polar 35 degrees, inside the polar limits.
    const polar = Math.PI / 2 - LEVEL_ELEVATION;
    expect(polar).toBeGreaterThan(t.orbit.minPolar);
    expect(polar).toBeLessThan(t.orbit.maxPolar);
  });
  it('draws stairs of the shown levels and ghosts the hall of the hidden level', () => {
    expect(t.stairs).toEqual([
      { connectionId: 's01', drawn: true, alpha: 1, ghostLevelId: null, ghostSpaceId: null }, // E31: the arriving flight is drawn too (seen through the stairwell)
      { connectionId: 's12', drawn: true, alpha: 1, ghostLevelId: 'L2', ghostSpaceId: 'a2' },
    ]);
    const ground = stageTarget('level', home, 'L0');
    expect(ground.stairs[0]).toEqual({ connectionId: 's01', drawn: true, alpha: 1, ghostLevelId: 'L1', ghostSpaceId: 'a1' });
    expect(ground.stairs[1]).toEqual({ connectionId: 's12', drawn: false, alpha: 0, ghostLevelId: null, ghostSpaceId: null });
    expect(ground.levels.L1).toMatchObject({ visible: false, alpha: 0 });
    expect(ground.levels.L2).toMatchObject({ visible: false, alpha: 0 });
    const top = stageTarget('level', home, 'L2');
    expect(top.stairs.map((s) => s.drawn)).toEqual([false, true]); // the stair between the two storeys below is not part of this view
    expect(top.levels.L0!.dim).toBeCloseTo(0.35);
    expect(top.levels.L1!.dim).toBeCloseTo(0.35);
  });
  it('orders levels by elevation, not by array position', () => {
    const shuffled: OverviewHome = { ...home, levels: [levels[2]!, levels[0]!, levels[1]!] };
    const s = stageTarget('level', shuffled, 'L1');
    expect(s.levelOrder).toEqual(['L0', 'L1', 'L2']);
    expect(s.levels.L2).toMatchObject({ visible: false, alpha: 0 });
    expect(s.levels.L0).toMatchObject({ visible: true, dim: expect.closeTo(0.35) });
    expect(levelsByElevation(shuffled).map((l) => l.id)).toEqual(['L0', 'L1', 'L2']);
    expect(defaultLevelId({ ...shuffled, rooms: rooms.filter((r) => r.levelId !== 'L0') })).toBe('L1');
  });
});

describe('stageTarget room', () => {
  const t = stageTarget('room', home, null, 'b1');
  it('takes the level from the room and keeps the level state of the level stage', () => {
    const lvl = stageTarget('level', home, 'L1');
    expect(t.state).toEqual({ stage: 'room', levelId: 'L1', spaceId: 'b1' });
    expect(t.levels).toEqual(lvl.levels);
    expect(t.capsOn).toBe(false);
    expect(t.wallMode).toBe('all');
    expect(t.wallCut).toEqual(lvl.wallCut);
    expect(t.pickable).toEqual(['rooms']);
  });
  it('dims the other rooms of the level only', () => {
    expect(t.roomDim.b1).toBe(0);
    expect(t.roomDim.a1).toBeCloseTo(0.45);
    for (const id of ['a0', 'b0', 'a2', 'b2']) expect(t.roomDim[id]).toBe(0);
  });
  it('frames the room box and limits zoom to 1.5 times its fit distance', () => {
    expect(t.frame.target[0]).toBeCloseTo(6.5);
    expect(t.frame.target[1]).toBeCloseTo((2.7 + 5.4) / 2);
    expect(t.frame.target[2]).toBeCloseTo(1.5);
    const radius = Math.hypot(5, 2.7, 3) / 2;
    const pose = orbitPose({ target: t.frame.target, radius }, (50 * Math.PI) / 180);
    t.frame.position.forEach((v, i) => expect(v).toBeCloseTo(pose.position[i]!));
    const d = Math.hypot(...t.frame.position.map((v, i) => v - t.frame.target[i]!) as [number, number, number]);
    expect(t.orbit.maxDistance).toBeCloseTo(d * 1.5);
    expect(t.orbit.minDistance).toBeLessThan(d);
    expect('azimuthRange' in t.orbit).toBe(false);
    expect(t.orbit.minPolar).toBeLessThan(Math.PI / 2 - (50 * Math.PI) / 180);
    expect(t.orbit.maxPolar).toBeGreaterThan(Math.PI / 2 - (50 * Math.PI) / 180);
  });
  it('repairs stale ids', () => {
    expect(stageTarget('room', home, 'L2', 'gone').state).toEqual({ stage: 'level', levelId: 'L2', spaceId: null });
    expect(stageTarget('level', home, 'gone').state).toEqual({ stage: 'level', levelId: 'L0', spaceId: null });
    expect(stageTarget('level', { levels: [], rooms: [] }).state.stage).toBe('out');
    expect(stageTarget('out', { levels: [], rooms: [] }).frame.target).toEqual([0, 0, 0]);
  });
  it('uses the home view angle for the camera azimuth', () => {
    const turned = stageTarget('level', { ...home, viewAngle: Math.PI / 6 }, 'L1');
    expect(turned.orbit.baseAzimuth).not.toBeCloseTo(stageTarget('level', home, 'L1').orbit.baseAzimuth);
    const iso = isometricPosition({ target: [0, 0, 0], radius: 5 }, Math.PI / 6);
    const pose = orbitPose({ target: [0, 0, 0], radius: 5 }, (35 * Math.PI) / 180, Math.PI / 6);
    pose.position.forEach((v, i) => expect(v).toBeCloseTo(iso[i]!));
  });
});

describe('lerpStageTarget', () => {
  const out = stageTarget('out', home);
  const level = stageTarget('level', home, 'L1');
  const room = stageTarget('room', home, null, 'b1');

  it('returns the endpoints themselves', () => {
    expect(lerpStageTarget(out, level, 0)).toBe(out);
    expect(lerpStageTarget(out, level, 1)).toBe(level);
    expect(lerpStageTarget(out, level, -3)).toBe(out);
    expect(lerpStageTarget(out, level, 7)).toBe(level);
  });
  it('blends camera, offsets, dim and alpha at the midpoint, with the same maths as lerpFrame', () => {
    const m = lerpStageTarget(out, level, 0.5);
    const cam = lerpFrame(out.frame, level.frame, 0.5);
    expect(m.frame).toEqual(cam);
    expect(m.levels.L2!.offsetY).toBeCloseTo(0.6 * HOME_H);
    expect(m.levels.L2!.alpha).toBeCloseTo(0.5);
    expect(m.levels.L2!.visible).toBe(true);
    expect(m.levels.L0!.dim).toBeCloseTo(0.175);
    // The band interpolates from the full-height one to the cross-section: halfway between the two, never a jump.
    expect(m.levels.L0!.clipBand![0]).toBeCloseTo((out.levels.L0!.clipBand![0] + level.levels.L0!.clipBand![0]) / 2);
    expect(m.levels.L0!.clipBand![1]).toBeCloseTo((out.levels.L0!.clipBand![1] + level.levels.L0!.clipBand![1]) / 2);
    expect(m.state).toEqual(level.state);
  });
  it('keeps a hiding level visible until the end and a level that appears visible from the start', () => {
    expect(lerpStageTarget(out, level, 0.999).levels.L2!.visible).toBe(true);
    expect(lerpStageTarget(level, out, 0.001).levels.L2!.visible).toBe(true);
    expect(lerpStageTarget(level, out, 1).levels.L2!.visible).toBe(true);
    expect(lerpStageTarget(out, level, 1).levels.L2!.visible).toBe(false);
  });
  it('takes the orbit limits of the start until the end, picks nothing while moving and blends the discrete flags conservatively', () => {
    const m = lerpStageTarget(out, level, 0.5);
    expect(m.orbit).toBe(out.orbit);
    expect(lerpStageTarget(out, level, 1).orbit).toBe(level.orbit);
    expect(m.pickable).toEqual([]);
    expect(m.capsOn).toBe(false);
    expect(m.wallMode).toBe('all');
    expect(lerpStageTarget(out, out, 0.5)).toMatchObject({ capsOn: true, wallMode: 'all' });
  });
  it('interpolates the wall cut per room: full height outside, low on the chosen level, halfway at the midpoint', () => {
    expect(lerpStageTarget(out, level, 0.5).wallCut.a1).toBeCloseTo((out.wallCut.a1! + level.wallCut.a1!) / 2);
    expect(lerpStageTarget(out, level, 0.5).wallCut.a1).toBeLessThan(out.wallCut.a1!);
    expect(lerpStageTarget(level, out, 0.25).wallCut.a1).toBeGreaterThan(level.wallCut.a1!);
    expect(lerpStageTarget(out, level, 0.5).wallCut.a0).toBeCloseTo(out.wallCut.a0!); // other levels stay full
    const other = stageTarget('level', home, 'L0');
    expect(lerpStageTarget(level, other, 0.5).wallCut.a0).toBeCloseTo((level.wallCut.a0! + other.wallCut.a0!) / 2);
    expect(Object.keys(lerpStageTarget(out, level, 0.5).wallCut).sort()).toEqual(rooms.map((r) => r.spaceId).sort());
  });
  it('interpolates the room dims and the stair ghost', () => {
    const m = lerpStageTarget(level, room, 0.5);
    expect(m.roomDim.a1).toBeCloseTo(0.225);
    expect(m.roomDim.b1).toBe(0);
    const g = stageTarget('level', home, 'L0');
    const up = lerpStageTarget(g, level, 0.25);
    expect(up.stairs.find((s) => s.connectionId === 's01')).toEqual({ connectionId: 's01', drawn: true, alpha: 1, ghostLevelId: 'L1', ghostSpaceId: 'a1' });
    expect(lerpStageTarget(g, level, 0.75).stairs.find((s) => s.connectionId === 's12')!.drawn).toBe(true);
  });
  it('moves the clip band continuously in either direction (no jump at either end) and fades a stair that leaves the view', () => {
    const a = lerpStageTarget(level, out, 0.5).levels.L0!.clipBand!, b = lerpStageTarget(out, level, 0.5).levels.L0!.clipBand!;
    expect(a[0]).toBeCloseTo(b[0]);
    expect(a[1]).toBeCloseTo(b[1]);
    expect(lerpStageTarget(level, out, 1).levels.L0!.clipBand).toEqual(out.levels.L0!.clipBand);
    const top = stageTarget('level', home, 'L2');
    expect(lerpStageTarget(level, top, 0.5).stairs.find((s) => s.connectionId === 's01')!.alpha).toBeCloseTo(0.5);
  });
});

describe('moveDuration', () => {
  const s = (stage: OverviewState['stage'], levelId: string | null, spaceId: string | null): OverviewState => ({ stage, levelId, spaceId });
  it('is 450 ms room to room, 700 ms for every other change, 0 for no change or reduced motion', () => {
    expect(moveDuration(s('room', 'L1', 'a1'), s('room', 'L1', 'b1'))).toBe(ROOM_TO_ROOM_MS);
    expect(ROOM_TO_ROOM_MS).toBe(450);
    expect(moveDuration(s('out', null, null), s('level', 'L1', null))).toBe(STAGE_MS);
    expect(STAGE_MS).toBe(700);
    expect(moveDuration(s('level', 'L1', null), s('room', 'L1', 'a1'))).toBe(700);
    expect(moveDuration(s('level', 'L1', null), s('level', 'L2', null))).toBe(700);
    expect(moveDuration(s('room', 'L1', 'a1'), s('room', 'L1', 'a1'))).toBe(0);
    expect(moveDuration(s('out', null, null), s('level', 'L1', null), true)).toBe(0);
  });
});

describe('initialStage and stageUp', () => {
  const oneLevel: OverviewHome = { levels: [levels[0]!], rooms: rooms.slice(0, 2) };
  const oneRoom: OverviewHome = { levels: [levels[0]!], rooms: [rooms[0]!] };
  const oneRoomInTall: OverviewHome = { levels, rooms: [rooms[2]!] };
  it('picks out, level or room from the home', () => {
    expect(initialStage(home)).toBe('out');
    expect(initialStage(oneLevel)).toBe('level');
    expect(initialStage(oneRoom)).toBe('room');
    expect(initialStage(oneRoomInTall)).toBe('room');
    expect(initialStage({ levels, rooms: rooms.slice(0, 2) })).toBe('level');
    expect(initialStage({ levels: [], rooms: [] })).toBe('out');
    expect(initialState(home)).toEqual({ stage: 'out', levelId: null, spaceId: null });
    expect(initialState(oneLevel)).toEqual({ stage: 'level', levelId: 'L0', spaceId: null });
    expect(initialState(oneRoomInTall)).toEqual({ stage: 'room', levelId: 'L1', spaceId: 'a1' });
  });
  it('steps room -> level -> out and then null', () => {
    const r: OverviewState = { stage: 'room', levelId: 'L1', spaceId: 'b1' };
    const l = stageUp(r, home);
    expect(l).toEqual({ stage: 'level', levelId: 'L1', spaceId: null });
    expect(stageUp(l!, home)).toEqual({ stage: 'out', levelId: null, spaceId: null });
    expect(stageUp({ stage: 'out', levelId: null, spaceId: null }, home)).toBeNull();
  });
  it('never goes above the initial stage', () => {
    expect(stageUp({ stage: 'room', levelId: 'L0', spaceId: 'a0' }, oneRoom)).toBeNull();
    expect(stageUp({ stage: 'level', levelId: 'L0', spaceId: null }, oneLevel)).toBeNull();
    expect(stageUp({ stage: 'room', levelId: 'L0', spaceId: 'a0' }, oneLevel)).toEqual({ stage: 'level', levelId: 'L0', spaceId: null });
    expect(stageUp({ stage: 'room', levelId: 'L0', spaceId: 'a0' }, { levels, rooms: rooms.slice(0, 2) })).toEqual({ stage: 'level', levelId: 'L0', spaceId: null });
    expect(stageUp({ stage: 'level', levelId: 'L0', spaceId: null }, { levels, rooms: rooms.slice(0, 2) })).toBeNull();
  });
  it('repairs a stale state before stepping', () => {
    expect(stageUp({ stage: 'room', levelId: 'L1', spaceId: 'gone' }, home)).toEqual({ stage: 'out', levelId: null, spaceId: null });
    expect(normalizeState(home, { stage: 'room', levelId: 'gone', spaceId: 'a2' })).toEqual({ stage: 'room', levelId: 'L2', spaceId: 'a2' });
  });
});

describe('URL params', () => {
  const states: OverviewState[] = [
    { stage: 'out', levelId: null, spaceId: null },
    { stage: 'level', levelId: 'L2', spaceId: null },
    { stage: 'room', levelId: 'L1', spaceId: 'b1' },
  ];
  it('round-trips every stage', () => {
    for (const s of states) {
      expect(parseStageParams(mergeStageParams(new URLSearchParams(), s), home)).toEqual(s);
    }
    expect(stageParams(states[0]!)).toEqual({ stage: 'out', level: undefined, room: undefined });
    expect(stageParams(states[2]!)).toEqual({ stage: 'room', level: 'L1', room: 'b1' });
    expect(mergeStageParams(new URLSearchParams(), states[2]!).toString()).toBe('stage=room&level=L1&room=b1');
  });
  it('replaces its own params and leaves every other param alone', () => {
    const current = new URLSearchParams('v=7&tab=3d&stage=level&level=L0&room=zz&q=a%20b');
    const next = mergeStageParams(current, states[1]!);
    expect(next.get('v')).toBe('7');
    expect(next.get('tab')).toBe('3d');
    expect(next.get('q')).toBe('a b');
    expect(next.get('stage')).toBe('level');
    expect(next.get('level')).toBe('L2');
    expect(next.has('room')).toBe(false);
    expect(current.get('level')).toBe('L0');
    expect(mergeStageParams(next, states[0]!).toString()).toBe('v=7&tab=3d&q=a+b&stage=out');
  });
  it('parsing ignores other params and falls back to the initial stage for junk', () => {
    expect(parseStageParams(new URLSearchParams('v=1&tab=3d'), home)).toEqual(initialState(home));
    expect(parseStageParams(new URLSearchParams('stage=roof'), home)).toEqual(initialState(home));
    expect(parseStageParams(new URLSearchParams('stage=level&level=gone'), home)).toEqual(initialState(home));
    expect(parseStageParams(new URLSearchParams('stage=level'), home)).toEqual(initialState(home));
    expect(parseStageParams(new URLSearchParams('stage=room&room=gone&level=L1'), home)).toEqual(initialState(home));
    expect(parseStageParams(new URLSearchParams('stage=room&level=L1'), home)).toEqual(initialState(home));
  });
  it('lets the room name its level and clamps a stage above the initial one', () => {
    expect(parseStageParams(new URLSearchParams('stage=room&level=L0&room=a2'), home)).toEqual({ stage: 'room', levelId: 'L2', spaceId: 'a2' });
    const oneRoom: OverviewHome = { levels: [levels[0]!], rooms: [rooms[0]!] };
    expect(parseStageParams(new URLSearchParams('stage=out'), oneRoom)).toEqual({ stage: 'room', levelId: 'L0', spaceId: 'a0' });
    expect(parseStageParams(new URLSearchParams('stage=level&level=L0'), oneRoom)).toEqual({ stage: 'room', levelId: 'L0', spaceId: 'a0' });
    const oneLevel: OverviewHome = { levels: [levels[0]!], rooms: rooms.slice(0, 2) };
    expect(parseStageParams(new URLSearchParams('stage=out'), oneLevel)).toEqual({ stage: 'level', levelId: 'L0', spaceId: null });
  });
});

describe('boxes from dollhouse rooms', () => {
  const rect: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const space = (id: string, over: Partial<Omit<DollhouseSpace, 'room'>> = {}): DollhouseSpace => ({
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: rect, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false },
    ...over,
  });
  const input = (spaces: DollhouseSpace[]): DollhouseInput => ({ levels: levels.map((l, i) => ({ ...l, sortOrder: i })), spaces, connections: [] });

  it('puts the wall corners through the room transform, with the dollhouse y range', () => {
    const [r] = homeDollhouse(input([space('a', { x: 10, z: 20 })])).rooms;
    const b = roomBoxOf(r!)!;
    expect([b.minX, b.maxX, b.minZ, b.maxZ]).toEqual([10, 14, 20, 23]);
    expect(b.minY).toBeCloseTo(-0.1);
    expect(b.maxY).toBeCloseTo(2.6);
  });
  it('turns a rotated room', () => {
    const [r] = homeDollhouse(input([space('a', { x: 10, z: 20, rotationY: Math.PI / 2 })])).rooms;
    const b = roomBoxOf(r!)!;
    expect(b.maxX - b.minX).toBeCloseTo(3);
    expect(b.maxZ - b.minZ).toBeCloseTo(4);
  });
  it('builds an overview home that stages like the hand-written one', () => {
    const d = homeDollhouse(input([space('a'), space('b', { levelId: 'L1', elevation: 0 })]));
    const h = overviewHomeFrom(d.rooms, levels, [], 0);
    expect(h.rooms.map((r) => r.spaceId)).toEqual(['a', 'b']);
    const lb = levelBox(h, 'L1')!;
    expect(lb.minY).toBeCloseTo(2.7);
    expect(lb.maxY).toBeCloseTo(5.4);
    expect(stageTarget('level', h, 'L1').levels.L0!.clipBand![0]).toBeCloseTo(2.8);
  });
  it('gives a level without rooms a default band and the home extent', () => {
    const empty: OverviewHome = { levels, rooms: [rooms[0]!] };
    const lb = levelBox(empty, 'L2')!;
    expect(lb.minX).toBe(0);
    expect(lb.maxX).toBe(4);
    expect(lb.minY).toBeCloseTo(5.5);
    expect(lb.maxY).toBeCloseTo(8.2);
    expect(levelBox(empty, 'nope')).toBeNull();
    expect(stageTarget('level', empty, 'L2').state.levelId).toBe('L2');
  });
});

describe('bandFull (E22b review): only a band that is the whole home\'s range is flagged, and only while both ends of a move are', () => {
  it('the outside and the chosen level are full; the context band of a lower storey is not', () => {
    const out = stageTarget('out', home);
    for (const id of ['L0', 'L1', 'L2']) expect(out.levels[id]!.bandFull).toBe(true);
    const lvl = stageTarget('level', home, 'L1');
    expect(lvl.levels.L1!.bandFull).toBe(true);
    expect(lvl.levels.L0!.bandFull).toBeUndefined();
  });
  it('a move between them keeps the flag only for a level that is full at both ends', () => {
    const out = stageTarget('out', home), lvl = stageTarget('level', home, 'L1');
    const mid = lerpStageTarget(out, lvl, 0.5);
    expect(mid.levels.L1!.bandFull).toBe(true);
    expect(mid.levels.L0!.bandFull).toBeUndefined();
  });
});

describe('P3-3e-3 S3: the `contents` fraction (furniture boxes)', () => {
  it('is 0 outside and 1 in the level and room stages', () => {
    expect(stageTarget('out', home).contents).toBe(0);
    expect(stageTarget('level', home, 'L1').contents).toBe(1);
    expect(stageTarget('room', home, null, 'a1').contents).toBe(1);
  });
  it('interpolates with the stage move and returns the endpoints exactly', () => {
    const out = stageTarget('out', home), lvl = stageTarget('level', home, 'L1'), room = stageTarget('room', home, null, 'a1');
    expect(lerpStageTarget(out, lvl, 0.25).contents).toBeCloseTo(0.25);
    expect(lerpStageTarget(lvl, out, 0.25).contents).toBeCloseTo(0.75);
    expect(lerpStageTarget(out, lvl, 1).contents).toBe(1);
    expect(lerpStageTarget(out, lvl, 0).contents).toBe(0);
    // Level to room (and room to room) keeps the boxes fully shown the whole way.
    expect(lerpStageTarget(lvl, room, 0.5).contents).toBe(1);
  });
});
