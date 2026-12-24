import { afterEach, describe, expect, it } from 'vitest';
import { RoomDocumentSchema, type RoomDocument, type RoomOpening, type StructureOpening } from '@keyif/scene-schema';
import { openingFitContext } from './newRoomDefaults';
import { cancelOpeningMove, finishOpeningMove, resetOpeningMove, openingProblem, openingProblemKey, openingResize3dEnabled, previewOpeningMove, requestOpeningMove, useOpeningMove, withOpeningMove } from './openingMove';

const room: RoomDocument = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.7, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  openings: [
    { id: 'win', wallIndex: 0, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 0.5 },
    { id: 'high', wallIndex: 0, type: 'WINDOW', width: 1, height: 0.4, sillHeight: 2.2, offset: 3.5 },
    { id: 'door', wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.2, swing: 'INWARD_LEFT' },
  ],
  structures: [
    { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2, z: 2, width: 3, depth: 0.1, rotationY: 0 },
    { id: 'cross', kind: 'WALL', shape: 'RECT', x: 2, z: 2.5, width: 1, depth: 0.1, rotationY: Math.PI / 2 },
    { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 2.5, z: 0.15, width: 0.3, depth: 0.3, rotationY: 0 },
  ],
  structureOpenings: [{ id: 'inner', structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.2, swing: 'NONE' }],
});
const outer = (id: string, patch: Partial<RoomOpening>) => ({ ...room.openings.find((o) => o.id === id)!, ...patch });
const inner = (patch: Partial<StructureOpening>) => ({ ...room.structureOpenings![0]!, ...patch });
const problem = (o: RoomOpening | StructureOpening) => openingProblem(room, o, openingFitContext(room, o));

afterEach(() => resetOpeningMove());

describe('withOpeningMove', () => {
  it('moves only the named opening and only its place', () => {
    const moved = withOpeningMove(room, { id: 'win', offset: 1.5, sillHeight: 1 });
    expect(moved.openings[0]).toEqual({ ...room.openings[0], offset: 1.5, sillHeight: 1 });
    expect(moved.openings.slice(1)).toEqual(room.openings.slice(1));
    expect({ ...moved, openings: [] }).toEqual({ ...room, openings: [] });
    const within = withOpeningMove(room, { id: 'inner', offset: 0.6, sillHeight: 0 });
    expect(within.structureOpenings).toEqual([{ ...room.structureOpenings![0], offset: 0.6 }]);
    expect(within.openings).toBe(room.openings);
  });
  it('draws a new size too (GENEL-14)', () => {
    const sized = withOpeningMove(room, { id: 'win', edge: 'left', offset: 0.3, sillHeight: 0.9, width: 1.2, height: 1.2 });
    expect(sized.openings[0]).toEqual({ ...room.openings[0], offset: 0.3, width: 1.2 });
  });
  it('returns the same room without a move, or for an opening that is gone', () => {
    expect(withOpeningMove(room, null)).toBe(room);
    expect(withOpeningMove(room, { id: 'gone', offset: 1, sillHeight: 0 })).toBe(room);
  });
});

describe('openingProblem', () => {
  it('accepts a free place, and a window above or below another one', () => {
    expect(problem(outer('win', { offset: 1.2 }))).toBeNull();
    expect(problem(outer('win', { offset: 3.6, sillHeight: 0.8 }))).toBeNull(); // 2.0 m at the top, under the one at 2.2 m
    expect(problem(inner({ offset: 0.6 }))).toBeNull();
  });
  it('refuses the wall’s end, the ceiling, another opening and a column', () => {
    expect(problem(outer('win', { offset: 4.2 }))).toBe('TOO_WIDE');
    expect(problem(outer('win', { sillHeight: 1.6 }))).toBe('TOO_TALL');
    expect(problem(outer('win', { offset: 3.6, sillHeight: 1.3 }))).toBe('OVERLAP');
    expect(problem(outer('win', { offset: 2 }))).toBe('STRUCTURE');
    expect(problem(outer('win', { offset: Number.NaN }))).toBe('RANGE');
  });
  it('refuses a junction in an interior wall', () => {
    expect(problem(inner({ offset: 1.1 }))).toBe('INTERIOR');
  });
  it('does not hold an old fault of the room against the move', () => {
    const broken = { ...room, structures: [...room.structures!, { ...room.structures![2]!, id: 'out', x: 9 }] };
    const next = outer('win', { offset: 1.2 });
    expect(openingProblem(broken, next, openingFitContext(broken, next))).toBeNull();
  });
});

it('says it in terms of the place unless the size was changed', () => {
  expect(openingProblemKey('TOO_WIDE', false)).toBe('editor.openingPlaceOutside');
  expect(openingProblemKey('TOO_WIDE', true)).toBe('editor.openingSizeTooWide');
  expect(openingProblemKey('OVERLAP', false)).toBe('editor.openingPlaceOverlap');
  expect(openingProblemKey('STRUCTURE', false)).toBe('editor.structures.blocksOpening');
});

it('keeps the live place until the save has answered, and drops an old refusal with a new drag', () => {
  const move = { id: 'win', offset: 1.2, sillHeight: 0.9 };
  previewOpeningMove(move);
  expect(useOpeningMove.getState()).toMatchObject({ live: move, request: null, refusal: null });
  requestOpeningMove(move);
  expect(useOpeningMove.getState()).toMatchObject({ live: move, request: move, refusal: null });
  expect(finishOpeningMove({ ...move }, { id: 'win', message: 'old' })).toBe(false); // another move with the same place
  expect(useOpeningMove.getState()).toMatchObject({ live: move, request: move, refusal: null });
  expect(finishOpeningMove(move, { id: 'win', message: 'no' })).toBe(true);
  expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null, refusal: { id: 'win', message: 'no' } });
  previewOpeningMove(move);
  expect(useOpeningMove.getState().refusal).toBeNull();
  cancelOpeningMove();
  expect(useOpeningMove.getState().live).toBeNull();
});

it('the edge handles are there only in a build with VITE_OPENING_RESIZE_3D=1', () => {
  expect(openingResize3dEnabled(undefined)).toBe(false);
  expect(openingResize3dEnabled('')).toBe(false);
  expect(openingResize3dEnabled('0')).toBe(false);
  expect(openingResize3dEnabled('1')).toBe(true);
});
