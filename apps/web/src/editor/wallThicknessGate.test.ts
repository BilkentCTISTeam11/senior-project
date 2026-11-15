import { describe, expect, it, vi } from 'vitest';
import { profileRoom, shellThicknessesOf, sharedWalls, wallThicknessProfile, type DollhouseInput, type DollhouseSpace } from '@keyif/scene-engine';
import { shellWallThicknesses, wallThicknessEnabled } from './wallThicknessGate';

describe('LV-8k wall thickness gate', () => {
  it('the env flag is off unless "1"', () => {
    expect(wallThicknessEnabled()).toBe(false);
    expect(wallThicknessEnabled('')).toBe(false);
    expect(wallThicknessEnabled('0')).toBe(false);
    expect(wallThicknessEnabled('true')).toBe(false);
    expect(wallThicknessEnabled('1')).toBe(true);
    vi.stubEnv('VITE_WALL_THICKNESS', '1');
    expect(wallThicknessEnabled()).toBe(true);
    vi.unstubAllEnvs();
    expect(wallThicknessEnabled()).toBe(false);
  });

  it('the shell array is absent while no wall stores a thickness, else one value per edge', () => {
    const poly: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
    expect(shellWallThicknesses({ floorPolygon: poly })).toBeUndefined();
    expect(shellWallThicknesses({ floorPolygon: poly, walls: [{ }, { }, { }, { }] })).toBeUndefined();
    expect(shellWallThicknesses({ floorPolygon: poly, walls: [{ }, { thickness: 0.25 }, { }, { }] })).toEqual([0.1, 0.25, 0.1, 0.1]);
    expect(shellWallThicknesses({ floorPolygon: poly, walls: [{ thickness: 0.8 }, { }, { }, { }] })).toBeUndefined();
  });
});

describe('LV-8k-2 shell thicknesses under a wall profile (what RoomShell draws)', () => {
  const poly: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];
  const space = (id: string, x: number, p: [number, number][]): DollhouseSpace => ({
    id, levelId: 'L0', kind: 'ROOM', roomType: null, x, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: `r-${id}`, name: id, floorPolygon: p, ceilingHeight: 2.6, openings: [], structureOpenings: [], structures: [], raisedAreas: [], invalid: false },
  });
  const home = (d: number): DollhouseInput => ({ levels: [{ id: 'L0', sortOrder: 0, elevation: 0 }], spaces: [space('a', 0, poly), space('b', 4 + d, poly)], connections: [] });
  const profileFor = (room: { floorPolygon: [number, number][]; walls: { id: string; thickness?: number }[] }, d: number) =>
    wallThicknessProfile({ spaceId: 'a', room, home: home(d), shared: sharedWalls(home(d)) })!;
  const walls = (typed: Record<number, number>) => poly.map((_, i) => ({ id: `w${i}`, ...(i in typed ? { thickness: typed[i] } : {}) }));

  it('a shared wall keeps the default body, a free wall its typed value', () => {
    const room = { floorPolygon: poly, walls: walls({ 0: 0.3, 1: 0.4 }) };
    expect(shellWallThicknesses(profileRoom(room, profileFor(room, 0.2)))).toEqual([0.3, 0.1, 0.1, 0.1]);
    expect(shellThicknessesOf(profileFor(room, 0.2))).toEqual([0.3, 0.1, 0.1, 0.1]);
  });

  it('only a typed value on a shared wall: the uniform shell (nothing is passed), the same room object', () => {
    const room = { floorPolygon: poly, walls: walls({ 1: 0.4 }) };
    const shellRoom = profileRoom(room, profileFor(room, 0.2));
    expect(shellWallThicknesses(shellRoom)).toBeUndefined();
    expect(shellRoom).not.toBe(room); // a read-only view; the stored room is untouched
    expect(room.walls[1]!.thickness).toBe(0.4);
  });

  it('the neighbour too far away (or no profile): the typed value is drawn as in 8k-1; no typed value anywhere: the same room object', () => {
    const room = { floorPolygon: poly, walls: walls({ 1: 0.4 }) };
    expect(shellWallThicknesses(profileRoom(room, profileFor(room, 0.45)))).toEqual([0.1, 0.4, 0.1, 0.1]);
    expect(shellWallThicknesses(profileRoom(room, null))).toEqual([0.1, 0.4, 0.1, 0.1]);
    const plain = { floorPolygon: poly, walls: walls({}) };
    expect(profileRoom(plain, profileFor(plain, 0.2))).toBe(plain);
  });
});

