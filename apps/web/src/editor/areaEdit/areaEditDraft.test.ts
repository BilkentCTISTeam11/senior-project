import { describe, expect, it } from 'vitest';
import type { RaisedArea, RoomOpening } from '@keyif/scene-schema';
import { convertOps, kindOf, liftOpeningsForAreas, planRoomFrom, replaceAreaRow } from './areaEditDraft';
import { listDraftFromRoom, parseLists } from '../sheets/areaListDraft';

const FLOOR: [number, number][] = [[0, 0], [10, 0], [10, 8], [0, 8]];
const door = (id: string, offset: number, sill = 0): RoomOpening => ({ id, type: 'DOOR', wallIndex: 0, offset, width: 0.9, height: 2.1, sillHeight: sill, swing: 'NONE' }) as RoomOpening;
const A: RaisedArea = { id: 'A', x: 0, z: 0, width: 3, depth: 2, elevation: 0.2 };
const B: RaisedArea = { id: 'B', x: 6, z: 0, width: 3, depth: 2, elevation: 0.3 };

describe('per-area door lift (LV-8b §6)', () => {
  const base = { floorPolygon: FLOOR, ceilingHeight: 2.7, openings: [door('d1', 1), door('d2', 7)], raisedAreas: [A, B] };
  it('lifting one area moves only the doors under THAT area, onto its floor', () => {
    const r = liftOpeningsForAreas(base, new Set(['A']));
    expect(r.changed).toBe(true);
    expect(r.openings.find((o) => o.id === 'd1')).toMatchObject({ sillHeight: 0.2, height: 2.1 });
    expect(r.openings.find((o) => o.id === 'd2')).toMatchObject({ sillHeight: 0 });
  });
  it('both lifted: each door takes its own area floor; an opening straddling two areas takes the higher one', () => {
    const both = liftOpeningsForAreas(base, new Set(['A', 'B']));
    expect(both.openings.find((o) => o.id === 'd2')!.sillHeight).toBe(0.3);
    const straddle = liftOpeningsForAreas({ ...base, openings: [{ ...door('s', 2.5), width: 4 }], raisedAreas: [A, { ...B, x: 3, width: 3 }] }, new Set(['A', 'B']));
    expect(straddle.openings[0]!.sillHeight).toBe(0.3);
    const onlyLow = liftOpeningsForAreas({ ...base, openings: [{ ...door('s', 2.5), width: 4 }], raisedAreas: [A, { ...B, x: 3, width: 3 }] }, new Set(['A']));
    expect(onlyLow.openings[0]!.sillHeight).toBe(0.2);
  });
  it('the height is capped by the ceiling above the new sill; an empty set (an unlift before save) changes nothing', () => {
    const r = liftOpeningsForAreas({ ...base, ceilingHeight: 2.2 }, new Set(['A']));
    expect(r.openings.find((o) => o.id === 'd1')!.height).toBeCloseTo(2.0, 9);
    const none = liftOpeningsForAreas(base, new Set());
    expect(none.changed).toBe(false);
    expect(none.openings).toBe(base.openings);
  });
});

describe('draft helpers', () => {
  it('replaceAreaRow swaps one row (key kept) and leaves every other row object alone', () => {
    const d = listDraftFromRoom({ raisedAreas: [A, B], ceilingAreas: [] });
    const next = replaceAreaRow(d, 'raised', 'A', { ...A, width: 2 });
    expect(next.raised[0]!.key).toBe('A');
    expect(next.raised[0]!.base.width).toBe(2);
    expect(next.raised[1]).toBe(d.raised[1]);
    // the new row parses back to the new area itself (texts equal the base)
    const parsed = parseLists(next, FLOOR);
    expect(parsed.ok).toBe(true);
    expect(parsed.raised[0]).toBe(next.raised[0]!.base);
  });
  it('planRoomFrom builds the room of the PARSED rows; kindOf / convertOps', () => {
    const d = listDraftFromRoom({ raisedAreas: [{ ...A, elevation: 0.2 }], ceilingAreas: [] });
    d.raised[0] = { ...d.raised[0]!, elevation: '25' };
    const parsed = parseLists(d, FLOOR);
    const room = planRoomFrom({ floorPolygon: FLOOR, ceilingHeight: 2.7, openings: [], raisedAreas: [A], ceilingAreas: [] } as never, FLOOR, 2.8, parsed);
    expect(room.raisedAreas[0]!.elevation).toBeCloseTo(0.25, 9); // a typed height is not lost
    expect(room.ceilingHeight).toBe(2.8);
    expect(kindOf(room, 'A')).toBe('raised');
    expect(convertOps(A)).toEqual(['toFree', 'toSplit']);
    expect(convertOps({ ...A, polygon: [[0, 0], [3, 0], [3, 2], [0, 2]] })).toEqual(['toRect']);
    expect(convertOps({ ...A, polygon: [[0, 0], [3, 0], [3, 2], [0, 2]], holes: [[[1, 1], [1, 1.5], [1.5, 1.5]]] })).toEqual([]);
  });
});
