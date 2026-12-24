import type { RoomOpening, RoomStructure, RoomZone, StructureOpening, Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from '../homeDollhouse';
import { LEVELS, STRAIGHT, rect, space, stairConn } from '../roomStairTestKit';

/** The homes of the plan export tests (test-only; not exported from the package index). */
const ID = (n: string) => `3f6a9c1e-77b2-4d0a-9e51-${n.padEnd(12, '0')}`;
export const SALON = ID('a1'), KITCHEN = ID('b2'), NISH = ID('c3'), LOOSE = ID('d4'), BAD = ID('e5'), UPPER = ID('f6');
export const op = (o: Partial<RoomOpening> & { id: string }): RoomOpening =>
  ({ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE', ...o }) as RoomOpening;
export const column = { id: 'col-1', kind: 'COLUMN', shape: 'RECT', x: 2.5, z: 2, width: 0.4, depth: 0.4, rotationY: 0 } as RoomStructure;
export const wall = { id: 'wall-1', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 } as RoomStructure;

/** The plan test home: two levels, a connected door pair, an unplaced and an invalid room, a room inside another one, a stair. */
export function planTestHome(): DollhouseInput {
  const spaces: DollhouseSpace[] = [
    space(SALON, 'L0', { room: { name: 'Salon', floorPolygon: rect(5, 4), structures: [column], openings: [
      op({ id: 'door-s', wallIndex: 1, offset: 1 }),
      op({ id: 'slide-s', wallIndex: 0, offset: 1, kind: 'SLIDING_DOOR', width: 1.8 }),
      op({ id: 'win-s', wallIndex: 2, offset: 1, type: 'WINDOW', kind: 'WINDOW', width: 1.2, height: 1.35, sillHeight: 0.9 }),
    ] } }),
    space(KITCHEN, 'L0', { x: 5.2, roomType: 'KITCHEN', room: { name: 'Mutfak', floorPolygon: rect(3, 4), openings: [op({ id: 'door-k', wallIndex: 3, offset: 2.1, swing: 'INWARD_RIGHT' })] } }),
    space(NISH, 'L0', { x: 0.5, z: 0.5, room: { name: 'Niş', floorPolygon: rect(1.5, 1.5) } }),
    space(LOOSE, 'L0', { placed: false, room: { name: 'Depo', floorPolygon: rect(2, 2) } }),
    space(BAD, 'L0', { room: { name: 'Bozuk', floorPolygon: rect(2, 2), invalid: true } }),
    space(UPPER, 'L1', { room: { name: 'Çalışma Odası', floorPolygon: rect(5, 4), structures: [wall] } }),
  ];
  return {
    levels: [{ ...LEVELS[0]!, name: 'Zemin' }, { ...LEVELS[1]!, name: 'Birinci kat' }],
    spaces,
    connections: [
      { id: 'c-door', spaceAId: SALON, spaceBId: KITCHEN, openingAId: 'door-s', openingBId: 'door-k', stale: false },
      { id: 'c-ent', spaceAId: SALON, spaceBId: null, openingAId: 'slide-s', openingBId: null, stale: false },
      stairConn(STRAIGHT, { id: 'c-stair', spaceAId: SALON, spaceBId: UPPER }),
    ],
  } as DollhouseInput;
}

/**
 * What the plan test home does not have, in one turned home, so that every branch of the drawing is in the golden hashes: raised floors,
 * a zone, a room off its level's height, every opening kind and swing (in outer walls of both windings and in an interior wall), two doors at
 * one spot without a connection, a hanging wall, an outdoor space and a gallery void.
 */
export function planFeatureHome(): DollhouseInput {
  const turned = { rotationY: 0.3 };
  const place = (x: number, z: number) => ({ ...turned, x: x * Math.cos(0.3) + z * Math.sin(0.3), z: -x * Math.sin(0.3) + z * Math.cos(0.3) });
  const clockwise = (w: number, d: number): Vec2[] => [...rect(w, d)].reverse();
  const interior = (o: Partial<StructureOpening> & { id: string }): StructureOpening =>
    ({ structureId: 'part', type: 'DOOR', width: 0.8, height: 2.05, sillHeight: 0, offset: 0.3, swing: 'OUTWARD_LEFT', ...o }) as StructureOpening;
  const spaces: DollhouseSpace[] = [
    space('hall', 'L0', { ...place(0, 0), room: {
      name: 'Yaşam alanı', floorPolygon: rect(7, 5), ceilingHeight: 5.6,
      raisedAreas: [
        { id: 'podium', x: 0, z: 3.5, width: 2, depth: 1.5, elevation: 0.15 },
        { id: 'step', x: 5, z: 0, width: 2, depth: 1, elevation: 0.3 },
      ],
      zones: [{ id: 'z1', name: 'Yemek köşesi', roomType: 'DINING', polygon: [[0, 0], [2.5, 0], [2.5, 2], [0, 2]], source: 'USER' }] as RoomZone[],
      structures: [
        { id: 'part', kind: 'WALL', shape: 'RECT', x: 3.5, z: 2.5, width: 4, depth: 0.12, rotationY: 0 },
        { id: 'beam', kind: 'WALL', shape: 'RECT', x: 5.5, z: 3.5, width: 2, depth: 0.2, rotationY: Math.PI / 2, drop: 0.4 },
        { id: 'round', kind: 'COLUMN', shape: 'ROUND', x: 1, z: 2.6, width: 0.3, depth: 0.3, rotationY: 0 },
      ] as RoomStructure[],
      structureOpenings: [
        interior({ id: 'i-door' }),
        interior({ id: 'i-slide', kind: 'SLIDING_DOOR', width: 1, offset: 1.4, swing: 'NONE' }),
        interior({ id: 'i-win', type: 'WINDOW', kind: 'WINDOW', width: 0.8, height: 1, sillHeight: 1, offset: 2.8, swing: 'NONE' }),
      ],
      openings: [
        op({ id: 'h-in-left', wallIndex: 0, offset: 0.4, swing: 'INWARD_LEFT' }),
        op({ id: 'h-out-right', wallIndex: 0, offset: 2, swing: 'OUTWARD_RIGHT' }),
        op({ id: 'h-pass', wallIndex: 0, offset: 3.4, type: 'OPENING', kind: 'PASSAGE', width: 1.1 }),
        op({ id: 'h-fixed', wallIndex: 2, offset: 0.5, type: 'WINDOW', kind: 'FIXED_GLAZING', width: 1.6, height: 2.2 }),
        op({ id: 'h-fold', wallIndex: 2, offset: 3, type: 'DOOR', kind: 'FOLDING_GLAZING', width: 2.4, height: 2.2 }),
        op({ id: 'h-twin', wallIndex: 1, offset: 1.5, swing: 'INWARD_RIGHT' }),
      ],
    } }),
    space('bath', 'L0', { ...place(7.1, 0), elevation: -0.12, roomType: 'BATHROOM', room: { name: 'Islak hacim', floorPolygon: clockwise(2.6, 3.2), ceilingHeight: 2.4, openings: [
      op({ id: 'b-twin', wallIndex: 2, offset: 0.8, swing: 'OUTWARD_LEFT' }),
      op({ id: 'b-win', wallIndex: 0, offset: 0.6, type: 'WINDOW', kind: 'WINDOW', width: 0.7, height: 0.6, sillHeight: 1.5 }),
      op({ id: 'b-none', wallIndex: 3, offset: 1.2 }),
    ] } }),
    space('store', 'L0', { ...place(7.1, 3.3), room: { name: 'Kiler', floorPolygon: rect(2, 1.6), ceilingHeight: 2.4 } }),
    space('terrace', 'L0', { ...place(0, -2.2), kind: 'OUTDOOR', roomType: 'TERRACE', room: { name: 'Teras', floorPolygon: rect(7, 2) } }),
    space('gallery', 'L1', { ...place(-0.5, -0.4), room: { name: 'Asma kat', floorPolygon: rect(8, 6) } }),
  ];
  return {
    levels: [{ ...LEVELS[0]!, name: 'Zemin' }, { ...LEVELS[1]!, name: 'Asma kat' }],
    spaces,
    connections: [{ id: 'c-ent', spaceAId: 'hall', spaceBId: null, openingAId: 'h-in-left', openingBId: null, stale: false }],
  } as DollhouseInput;
}
