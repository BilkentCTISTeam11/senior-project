import { describe, expect, it } from 'vitest';
import { deepFreeze, home, opening, room } from './__fixtures__/envelopeHomes';
import { balconies } from './envelopeBalconies';
import { buildEnvelope } from './envelopeFacade';
import { areaGroupOf, areaTableToCsv, homeAreaTable, roomKindLabel } from './homeAreaTable';
import { homePlan } from './homePlan';
import { GARDEN_PLATE_LIFT, homeShellMeshes } from './homeShell';
import { buildHomeWalk } from './homeWalk';
import { isGardenSpace, isOutdoorSpace } from './outdoorSpaces';
import { sharedWalls } from './sharedWalls';
import { space } from './roomStairTestKit';
import type { DollhouseInput } from './homeDollhouse';
import type { HomePlanInput } from './homePlan';

/** P3-2m: a garden is an outdoor yard piece on the ground, not a balcony. One test per place where it differs from a balcony. */
const t = { wallThickness: 0.3, stairs: [] as const };
const garden = (over: Partial<Parameters<typeof room>[0]> & { id: string }) =>
  room({ kind: 'OUTDOOR', roomType: 'GARDEN', ceiling: 2.4, ...({ levelId: 'L0', x: 0, z: 6, w: 8, d: 5 } as const), ...over });
/** An 8 x 6 ground-floor house; its south wall (wall 2, from (8,6) to (0,6)) carries a door at x 4.1..5. */
const door = () => opening('door', { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 3, sillHeight: 0 });
const house = (extra: ReturnType<typeof room>[] = []): DollhouseInput =>
  home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6, openings: [door()] }), ...extra], 1);

describe('predicates', () => {
  it('outdoor is the kind or the OUTDOOR / TERRACE / GARDEN type; a garden is the GARDEN type', () => {
    expect(isOutdoorSpace({ kind: 'OUTDOOR', roomType: null })).toBe(true);
    for (const roomType of ['OUTDOOR', 'TERRACE', 'GARDEN']) expect(isOutdoorSpace({ kind: 'ROOM', roomType })).toBe(true);
    expect(isOutdoorSpace({ kind: 'ROOM', roomType: 'ENTRANCE' })).toBe(false);
    expect(isGardenSpace({ roomType: 'GARDEN' })).toBe(true);
    expect(isGardenSpace({ roomType: 'TERRACE' })).toBe(false);
    expect(isGardenSpace({ roomType: null })).toBe(false);
  });
});

describe('a garden is not a balcony', () => {
  it('balconies(): a garden gives no balcony model, the same space as OUTDOOR does', () => {
    const run = (roomType: string) => {
      const input = house([garden({ id: 'x', roomType })]);
      return balconies(input, buildEnvelope(input, t));
    };
    expect(run('OUTDOOR').map((b) => b.spaceId)).toEqual(['x']);
    expect(run('GARDEN')).toEqual([]);
  });

  it('facade: a door next to a garden is a plain door (no BALCONY_DOOR, opens onto nothing); next to a balcony space it is a balcony door', () => {
    const doorOf = (roomType: string) => buildEnvelope(house([garden({ id: 'x', roomType })]), t).segments.flatMap((s) => s.openings).find((o) => o.openingId === 'door')!;
    expect(doorOf('OUTDOOR')).toMatchObject({ kind: 'BALCONY_DOOR', opensOnto: 'OUTDOOR' });
    const g = doorOf('GARDEN');
    expect(g.kind).not.toBe('BALCONY_DOOR');
    expect(g.opensOnto).toBeNull();
  });
});

describe('shell: a garden is a ground plate', () => {
  const outdoorMesh = (roomType: string) => homeShellMeshes(house([garden({ id: 'x', roomType })])).levels[0]!.outdoor;

  it('only upward faces, all at the ground (a hair above the ground plate), no slab edge and no parapet', () => {
    const shell = homeShellMeshes(house([garden({ id: 'x' })]));
    const m = shell.levels[0]!.outdoor;
    expect(m.indices.length).toBeGreaterThan(0);
    for (let i = 0; i < m.normals.length; i += 3) expect(m.normals[i + 1]).toBeCloseTo(1, 9);
    const ys = new Set<number>();
    for (let i = 1; i < m.positions.length; i += 3) ys.add(Math.round(m.positions[i]! * 1e6) / 1e6);
    expect(ys.size).toBe(1);
    const groundY = shell.ground!.positions[1]!;
    expect([...ys][0]!).toBeCloseTo(groundY + GARDEN_PLATE_LIFT, 6);
    // a balcony of the same footprint has slab edges and a parapet: more triangles and sideways faces
    const b = outdoorMesh('OUTDOOR');
    expect(b.indices.length).toBeGreaterThan(m.indices.length);
    expect([...Array(b.normals.length / 3).keys()].some((i) => Math.abs(b.normals[i * 3 + 1]!) < 0.5)).toBe(true);
  });

  it('a garden on an upper level still lies on the ground', () => {
    const input = home([room({ id: 'g', levelId: 'L0', x: 0, z: 0, w: 8, d: 6 }), room({ id: 'u', levelId: 'L1', x: 0, z: 0, w: 8, d: 6 }), garden({ id: 'x', levelId: 'L1' })], 2);
    const shell = homeShellMeshes(input);
    const m = shell.levels.find((l) => l.levelId === 'L1')!.outdoor;
    expect(m.positions[1]).toBeCloseTo(shell.ground!.positions[1]! + GARDEN_PLATE_LIFT, 6);
  });
});

describe('garden is out of the building, the walls and the walking', () => {
  it('walk: a garden has no walk room; a balcony still has one', () => {
    const rooms = (roomType: string) => buildHomeWalk(house([garden({ id: 'x', roomType })])).rooms.map((r) => r.spaceId).sort();
    expect(rooms('OUTDOOR')).toEqual(['g', 'x']);
    expect(rooms('GARDEN')).toEqual(['g']);
  });

  it('sharedWalls and the outline ignore a space typed GARDEN even when its kind is ROOM', () => {
    const input = deepFreeze(house([garden({ id: 'x', kind: 'ROOM', x: 8, z: 0, w: 4, d: 6 })]));
    expect(sharedWalls(input).bodies).toEqual([]);
    const shell = homeShellMeshes(input);
    const outlinePoints = shell.levels[0]!.outline.flat(2);
    expect(Math.max(...outlinePoints.map((p) => p[0]))).toBeLessThan(8.5);
  });
});

const tableHome = (spaces: ReturnType<typeof space>[]): HomePlanInput =>
  ({ levels: [{ id: 'L0', sortOrder: 0, elevation: 0, name: 'Zemin' }], spaces, connections: [] }) as unknown as HomePlanInput;
const at = (id: string, w: number, d: number, x: number, z: number, over: Parameters<typeof space>[2] = {}) =>
  space(id, 'L0', { x, z, ...over, room: { name: id, floorPolygon: [[0, 0], [w, 0], [w, d], [0, d]], ...(over.room ?? {}) } });

describe('area table', () => {
  const spaces = () => [
    at('Salon', 5, 4, 0, 0, { roomType: 'LIVING' }),
    at('Giris', 2, 2, 5, 0, { roomType: 'ENTRANCE' }),
    at('Teras', 3, 2, 0, 4, { kind: 'OUTDOOR', roomType: 'TERRACE' }),
    at('Bahce', 10, 6, 0, 8, { kind: 'OUTDOOR', roomType: 'GARDEN' }),
  ];

  it('labels and groups', () => {
    expect(areaGroupOf('ROOM', 'ENTRANCE')).toBe('INDOOR');
    expect(areaGroupOf('OUTDOOR', 'TERRACE')).toBe('OUTDOOR');
    expect(areaGroupOf('OUTDOOR', 'GARDEN')).toBe('GARDEN');
    expect(roomKindLabel('ROOM', 'ENTRANCE')).toBe('Giriş');
    expect(roomKindLabel('OUTDOOR', 'TERRACE')).toBe('Teras');
    expect(roomKindLabel('OUTDOOR', 'GARDEN')).toBe('Bahçe');
    expect(roomKindLabel('OUTDOOR', 'OUTDOOR')).toBe('Açık alan');
  });

  it('entrance counts indoors, the terrace is an open area, the garden has its own row outside every total', () => {
    const table = homeAreaTable(tableHome(spaces()));
    const group = (k: string) => table.groups.find((g) => g.key === k)!;
    expect(table.groups.map((g) => g.key)).toEqual(['INDOOR', 'OUTDOOR', 'GARDEN', 'CIRCULATION']);
    expect(group('INDOOR').rows.map((r) => r.name).sort()).toEqual(['Giris', 'Salon']);
    expect(group('INDOOR').subtotal).toBe(24);
    expect(group('OUTDOOR').rows.map((r) => r.name)).toEqual(['Teras']);
    expect(group('OUTDOOR').subtotal).toBe(6);
    expect(group('GARDEN')).toMatchObject({ title: 'Bahçe', subtotal: 60 });
    expect(group('GARDEN').rows[0]!.typeLabel).toBe('Bahçe');
    expect(table.total).toBe(24);
    expect(table.notes).toContain('Bahçe toplama dahil değildir.');
    expect(areaTableToCsv(table)).toContain('Bahçe ara toplam');
  });

  it('a home without a garden keeps its three groups and notes', () => {
    const table = homeAreaTable(tableHome(spaces().slice(0, 3)));
    expect(table.groups.map((g) => g.key)).toEqual(['INDOOR', 'OUTDOOR', 'CIRCULATION']);
    expect(table.notes.some((n) => n.startsWith('Bahçe'))).toBe(false);
  });
});

describe('plan bounds', () => {
  it('a garden does not set the bounds unless it is the only placed space', () => {
    const input = tableHome([at('Salon', 5, 4, 0, 0), at('Bahce', 30, 20, 0, 10, { kind: 'OUTDOOR', roomType: 'GARDEN' })]);
    const plan = homePlan(input, 'L0');
    expect(plan.bounds).toMatchObject({ minX: 0, maxX: 5, minZ: 0, maxZ: 4 });
    expect(plan.rooms.find((r) => r.name === 'Bahce')!.polygon).toHaveLength(4);
    const only = homePlan(tableHome([at('Bahce', 30, 20, 0, 10, { kind: 'OUTDOOR', roomType: 'GARDEN' })]), 'L0');
    expect(only.bounds).toMatchObject({ maxX: 30 });
  });
});
