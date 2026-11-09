import { describe, expect, it } from 'vitest';
import { homeDollhouse, type DollhouseInput, type DollhouseSpace } from '@keyif/scene-engine';
import { spaceToHome } from '@keyif/scene-schema';
import { frameOf, isometricPosition, roomWallVisibility, visibleRooms } from './dollhouseView';

const rect: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, over: Partial<Omit<DollhouseSpace, 'room'>> = {}): DollhouseSpace => ({
  id, levelId: 'L0', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `r-${id}`, name: id, floorPolygon: rect, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false },
  ...over,
});
const levels = [{ id: 'L0', sortOrder: 0, elevation: 0 }, { id: 'L1', sortOrder: 1, elevation: 2.8 }, { id: 'L2', sortOrder: 2, elevation: 5.6 }];
const input = (spaces: DollhouseSpace[]): DollhouseInput => ({ levels, spaces, connections: [] });

describe('visibleRooms', () => {
  const rooms = [{ levelId: 'L0' }, { levelId: 'L1' }, { levelId: 'L2' }];
  it('keeps the selected level and the lower ones by sortOrder', () => {
    expect(visibleRooms(rooms, levels, 'L0')).toHaveLength(1);
    expect(visibleRooms(rooms, levels, 'L1').map((r) => r.levelId)).toEqual(['L0', 'L1']);
    expect(visibleRooms(rooms, levels, 'L2')).toHaveLength(3);
  });
  it('orders by sortOrder, not by list position, and shows nothing for an unknown level', () => {
    const shuffled = [{ id: 'a', sortOrder: 5 }, { id: 'b', sortOrder: 1 }];
    expect(visibleRooms([{ levelId: 'a' }, { levelId: 'b' }], shuffled, 'b').map((r) => r.levelId)).toEqual(['b']);
    expect(visibleRooms(rooms, levels, 'nope')).toEqual([]);
  });
});

describe('roomWallVisibility', () => {
  // The wall on the local x = 0 side has the inward normal +x.
  const westWall = (room: ReturnType<typeof homeDollhouse>['rooms'][number]) => room.walls.findIndex((w) => w.inwardNormal[0] > 0.9);

  it('hides the wall between the camera and the room, unrotated', () => {
    const [room] = homeDollhouse(input([space('a', { x: 10, z: 20 })])).rooms;
    const vis = roomWallVisibility(room!, { x: 10 - 6, z: 20 + 1.5 }, []);
    expect(vis[westWall(room!)]).toBe(false);
    expect(vis.filter(Boolean)).toHaveLength(3);
  });

  it('uses the room frame for a rotated room: same local camera, same wall hidden', () => {
    const s = space('a', { x: 10, z: 20, rotationY: Math.PI / 2 });
    const [room] = homeDollhouse(input([s])).rooms;
    const local: [number, number] = [-6, 1.5];
    const cam = spaceToHome(s, 0, local);
    const vis = roomWallVisibility(room!, { x: cam.x, z: cam.z }, []);
    expect(vis[westWall(room!)]).toBe(false);
    expect(vis.filter(Boolean)).toHaveLength(3);
    // The unrotated reading of the same home-frame point would be wrong: it lands on another side.
    const naive = roomWallVisibility({ ...room!, transform: { ...room!.transform, rotationY: 0 } }, { x: cam.x, z: cam.z }, []);
    expect(naive).not.toEqual(vis);
  });

  it('shows all walls from inside and keeps the previous state inside the hysteresis band', () => {
    const [room] = homeDollhouse(input([space('a')])).rooms;
    expect(roomWallVisibility(room!, { x: 2, z: 1.5 }, []).every(Boolean)).toBe(true);
    const w = westWall(room!);
    const prev = room!.walls.map(() => true);
    prev[w] = false;
    expect(roomWallVisibility(room!, { x: 0.01, z: 1.5 }, prev)[w]).toBe(false);
    prev[w] = true;
    expect(roomWallVisibility(room!, { x: 0.01, z: 1.5 }, prev)[w]).toBe(true);
  });
});

describe('frame', () => {
  it('centres on the home x/z and the shown heights; the camera sits at azimuth 45, elevation 35', () => {
    const d = homeDollhouse(input([space('a'), space('b', { levelId: 'L1', x: 0 })]));
    const ground = visibleRooms(d.rooms, levels, 'L0');
    const both = visibleRooms(d.rooms, levels, 'L1');
    const f0 = frameOf(d.bounds, ground);
    const f1 = frameOf(d.bounds, both);
    expect(f1.target[1]).toBeGreaterThan(f0.target[1]);
    expect(f1.radius).toBeGreaterThan(f0.radius);
    const [x, y, z] = isometricPosition(f0);
    const [tx, ty, tz] = f0.target;
    expect(x - tx).toBeCloseTo(z - tz, 9);
    expect(Math.atan2(y - ty, Math.hypot(x - tx, z - tz)) * 180 / Math.PI).toBeCloseTo(35, 6);
  });
  it('falls back to a default frame without rooms', () => {
    expect(frameOf(null, [])).toEqual({ target: [0, 0, 0], radius: 5 });
  });
});
