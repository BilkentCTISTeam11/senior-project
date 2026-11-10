import { rectangularRoomPolygon, type RoomDocument, type RoomOpening, type RoomStructure } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { CompactCandidate } from '../candidate-query.types';
import { MAX_RESIZE_HEIGHT_M, MAX_RESIZE_WIDTH_M, nearestOpeningProduct, resizedOpeningFor } from './opening-resize';

// x: 0..5, z: 0..4. Wall 0 runs along z = 0 (+x), so an offset on it is an x coordinate.
const window1: RoomOpening = { id: 'w1', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' };
const roomWith = (openings: RoomOpening[] = [window1], over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(5, 4), ceilingHeight: 2.6,
  openings, capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...over,
});
const option = (id: string, width: number, height: number, price = 10_000, type: 'DOOR' | 'WINDOW' = 'WINDOW'): CompactCandidate => ({
  id, name: id, price, currency: 'TRY', style: [], colour: [], material: [], variants: [], variantsTruncated: false,
  kind: 'OBJECT', dimsM: [width, 0.1, height], anchorType: 'WALL', allowedAnchors: ['WALL'], assetVersion: 1,
  opening: { type, frameSizeM: [width, height] },
});
const column = (x: number, z: number): RoomStructure => ({ id: 'col', kind: 'COLUMN', shape: 'RECT', x, z, width: 0.4, depth: 0.4, rotationY: 0 });

describe('AI-07 E6f nearestOpeningProduct', () => {
  it('ranks by |Δw| + |Δh|, then the price nearest to the unit budget, then id; never past the caps', () => {
    const room = roomWith();
    const best = nearestOpeningProduct([option('wide', 1.6, 1.2), option('near', 1.4, 1.25), option('huge', 2.4, 1.35)], window1, room, 10_000);
    expect(best).toMatchObject({ candidate: { id: 'near' }, from: { width: 1.2, height: 1.2, offset: 1 }, to: { width: 1.4, height: 1.25, offset: 0.9 } });
    // Same distance: the price nearer the budget wins, then the id (deterministic).
    const tie = [option('b', 1.4, 1.2, 12_000), option('a', 1.4, 1.2, 9_000), option('c', 1.0, 1.2, 9_500)];
    expect(nearestOpeningProduct(tie, window1, room, 9_400)?.candidate.id).toBe('c');
    expect(nearestOpeningProduct(tie.slice(0, 2), window1, room, 10_500)?.candidate.id).toBe('a');
    expect(nearestOpeningProduct([option('y', 1.4, 1.2, 10_000), option('x', 1.4, 1.2, 10_000)], window1, room, 10_000)?.candidate.id).toBe('x');
    expect(nearestOpeningProduct([option('x', 1.4, 1.2), option('y', 1.4, 1.2)].reverse(), window1, room, 10_000)?.candidate.id).toBe('x');
  });

  it('re-centres the wider opening on the old one and keeps it on the wall', () => {
    expect(resizedOpeningFor({ width: 1.4, height: 1.25 }, window1, roomWith())).toEqual({ width: 1.4, height: 1.25, offset: 0.9 });
    const atStart = { ...window1, offset: 0.05 };
    expect(resizedOpeningFor({ width: 1.6, height: 1.2 }, atStart, roomWith([atStart]))).toEqual({ width: 1.6, height: 1.2, offset: 0 });
    const atEnd = { ...window1, offset: 3.75 };
    expect(resizedOpeningFor({ width: 1.6, height: 1.2 }, atEnd, roomWith([atEnd]))).toEqual({ width: 1.6, height: 1.2, offset: 3.4 });
  });

  it('rejects TOO_WIDE, TOO_TALL and OVERLAP with a sibling', () => {
    const narrow = roomWith([{ ...window1, offset: 0.15 }], { floorPolygon: rectangularRoomPolygon(1.5, 4) });
    expect(nearestOpeningProduct([option('w', 1.8, 1.2)], { ...window1, offset: 0.15 }, narrow, 10_000)).toBeNull();
    const low = roomWith([window1], { ceilingHeight: 2.4 });
    expect(nearestOpeningProduct([option('t', 1.2, 1.6)], window1, low, 10_000)).toBeNull();
    const door: RoomOpening = { id: 'd1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 2.3, swing: 'NONE' };
    const withDoor = roomWith([window1, door]);
    expect(nearestOpeningProduct([option('o', 1.8, 1.2)], window1, withDoor, 10_000)).toBeNull();
    // Touching the door edge to edge is fine.
    expect(nearestOpeningProduct([option('ok', 1.4, 1.2)], window1, withDoor, 10_000)?.to).toEqual({ width: 1.4, height: 1.2, offset: 0.9 });
  });

  it('applies the delta caps (0.8 m wider or narrower, 0.4 m in height)', () => {
    expect(MAX_RESIZE_WIDTH_M).toBe(0.8);
    expect(MAX_RESIZE_HEIGHT_M).toBe(0.4);
    const room = roomWith();
    expect(nearestOpeningProduct([option('w', 2.0, 1.2)], window1, room, 0)?.candidate.id).toBe('w');
    expect(nearestOpeningProduct([option('w', 2.01, 1.2)], window1, room, 0)).toBeNull();
    expect(nearestOpeningProduct([option('h', 1.2, 1.6)], window1, room, 0)?.candidate.id).toBe('h');
    expect(nearestOpeningProduct([option('h', 1.2, 1.61)], window1, room, 0)).toBeNull();
  });

  it('never suggests a change the room PATCH would refuse: the window behind a column', () => {
    // The column covers x 2.3..2.7 against wall 0: the 1.2 m window (x 1.0..2.2) is clear, a 1.8 m one (x 0.7..2.5) is not.
    const room = roomWith([window1], { structures: [column(2.5, 0.2)] });
    expect(resizedOpeningFor({ width: 1.2, height: 1.2 }, window1, room)).not.toBeNull();
    expect(nearestOpeningProduct([option('wide', 1.8, 1.2)], window1, room, 10_000)).toBeNull();
    expect(nearestOpeningProduct([option('wide', 1.8, 1.2), option('fits', 1.0, 1.2)], window1, room, 10_000)?.candidate.id).toBe('fits');
  });

  it('an L-room: an opening on a later wall uses that wall; a narrower frame re-centres too; the price filter runs before ranking', () => {
    // L: (0,0) (6,0) (6,3) (3,3) (3,5) (0,5). Wall 3 runs from (3,3) to (3,5), 2 m long, so offsets on it are z - 3.
    const lRoom: RoomDocument = { ...roomWith([]), floorPolygon: [[0, 0], [6, 0], [6, 3], [3, 3], [3, 5], [0, 5]] };
    const w3: RoomOpening = { ...window1, id: 'w3', wallIndex: 3, offset: 0.4, width: 1.2 };
    const room = { ...lRoom, openings: [w3] };
    expect(resizedOpeningFor({ width: 1.0, height: 1.2 }, w3, room)).toEqual({ width: 1, height: 1.2, offset: 0.5 });
    expect(resizedOpeningFor({ width: 1.8, height: 1.2 }, w3, room)).toEqual({ width: 1.8, height: 1.2, offset: 0.1 });
    // 2.0 m only fits a 2 m wall at offset 0 exactly; 2.01 does not fit at all.
    expect(resizedOpeningFor({ width: 2.01, height: 1.2 }, w3, room)).toBeNull();
    const opts = [option('near', 1.3, 1.2, 9_000), option('cheap', 1.6, 1.2, 3_000)];
    expect(nearestOpeningProduct(opts, w3, room, 0)?.candidate.id).toBe('near');
    expect(nearestOpeningProduct(opts, w3, room, 0, 5_000)?.candidate.id).toBe('cheap');
    expect(nearestOpeningProduct(opts, w3, room, 0, 2_000)).toBeNull();
  });

  it('only matches products of the opening type', () => {
    expect(nearestOpeningProduct([option('door', 1.4, 1.2, 10_000, 'DOOR')], window1, roomWith(), 10_000)).toBeNull();
  });
});
