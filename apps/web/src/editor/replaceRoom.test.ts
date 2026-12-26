import i18n from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene, type RoomDocument } from '@keyif/scene-schema';
import { useToastStore } from '../components/ui/Toast';
import { useEditorStore } from './editor.store';
import { hasOpeningDraft, replaceRoom } from './replaceRoom';

const wall = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2, z: 2, width: 3, depth: 0.1, rotationY: 0 } as const;
const column = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 0.5, z: 3.5, width: 0.3, depth: 0.3, rotationY: 0 } as const;
const square = [[0, 0], [4, 0], [4, 4], [0, 4]];
const roomOf = (over: object = {}): RoomDocument =>
  RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 3, floorPolygon: square, structures: [wall], ...over });
const state = () => useEditorStore.getState();
const all = () => [...state().room!.openings, ...(state().room!.structureOpenings ?? [])];

beforeEach(() => {
  state().load({ designId: 'd', roomId: 'r', name: 'R', version: 1, room: roomOf(), scene: emptyScene('r'), products: [] });
  useToastStore.setState({ toasts: [] });
});

/** Adds the draft and gives it two looks, one of them undone, so both history directions name it. */
function addDraft(host: 'outer' | 'interior'): string {
  const id = (host === 'outer' ? state().addOpeningDraft(2, 'DOOR') : state().addStructureOpeningDraft('iw', 'DOOR'))!;
  state().setOpeningFinish(id, { color: 'charcoal' });
  state().setOpeningFinish(id, { color: 'white' });
  state().undo();
  return id;
}
const looks = (id: string) => [state().scene!, ...state().past, ...state().future].filter((s) => s.openings.some((o) => o.openingId === id)).length;

describe.each(['outer', 'interior'] as const)('replaceRoom with a draft in an %s wall', (host) => {
  it('keeps the draft, its position and its look, and says nothing', () => {
    const id = addDraft(host);
    state().moveOpeningDraft(0.3);
    const before = looks(id);
    expect(before).toBeGreaterThan(1);
    replaceRoom(roomOf({ structures: [wall, column] }));
    expect(state().draftOpeningId).toBe(id);
    expect(all()).toMatchObject([{ id, offset: 0.3 }]);
    expect(state().room!.structures).toHaveLength(2);
    expect(looks(id)).toBe(before);
    expect(useToastStore.getState().toasts).toEqual([]);
    state().redo();
    expect(state().scene!.openings.find((o) => o.openingId === id)?.color).toBe('white');
  });

  it('removes a draft whose wall is gone everywhere, says so, and a new one can be added', () => {
    const id = addDraft(host);
    replaceRoom(host === 'outer' ? roomOf({ structures: [], floorPolygon: [[0, 0], [4, 0], [0, 4]] }) : roomOf({ structures: [] }));
    expect(state().draftOpeningId).toBeNull();
    expect(all()).toEqual([]);
    expect(looks(id)).toBe(0);
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(hasOpeningDraft(state())).toBe(false);
    expect(state().addOpeningDraft(0, 'DOOR')).not.toBeNull();
  });

  it('removes a draft where the new room has another opening', () => {
    const id = addDraft(host);
    const draft = all().find((o) => o.id === id)!;
    const taken = { ...draft, id: 'other', offset: draft.offset + 0.2 };
    replaceRoom(roomOf(host === 'outer' ? { openings: [taken] } : { structureOpenings: [taken] }));
    expect(state().draftOpeningId).toBeNull();
    expect(all().map((o) => o.id)).toEqual(['other']);
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });

  it('removes a draft that is now taller than the ceiling', () => {
    addDraft(host);
    replaceRoom(roomOf({ ceilingHeight: 1.9 }));
    expect(state().draftOpeningId).toBeNull();
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });
});

it('removes an interior-wall draft where a new wall joins its wall', () => {
  addDraft('interior');
  replaceRoom(roomOf({ structures: [wall, { ...wall, id: 'cross', width: 1, rotationY: Math.PI / 2 }] }));
  expect(state().draftOpeningId).toBeNull();
  expect(useToastStore.getState().toasts).toHaveLength(1);
});

it('keeps a draft that has a column in front of it: it can be dragged away', () => {
  const id = addDraft('outer');
  replaceRoom(roomOf({ structures: [wall, { ...column, x: 2, z: 3.8 }] }));
  expect(state().draftOpeningId).toBe(id);
});

it('moves an outer draft with a rectangle resize, and keeps wall numbers when told the corners are the same', () => {
  addDraft('outer'); // wall 2 runs from (4, 4) to (0, 4)
  state().moveOpeningDraft(1);
  const wider = [[0, 0], [5, 0], [5, 4], [0, 4]] as [number, number][];
  replaceRoom(roomOf({ floorPolygon: wider }), { sameCorners: true, wallSpanRemap: { from: state().room!.floorPolygon, to: wider } });
  expect(all()).toMatchObject([{ wallIndex: 2, offset: 2 }]);
  replaceRoom(roomOf({ floorPolygon: [[0, 0], [5, 0], [5, 3.8], [0, 4]] }), { sameCorners: true });
  expect(all()).toMatchObject([{ wallIndex: 2, offset: 2 }]);
});

it.each(['outer', 'interior'] as const)('takes a saved copy of the draft in an %s wall as the confirmed one, with its look', (host) => {
  const id = addDraft(host);
  const saved = { ...all().find((o) => o.id === id)!, id: 'saved' };
  expect(replaceRoom(roomOf(host === 'outer' ? { openings: [saved] } : { structureOpenings: [saved] }))).toBe('confirmed');
  expect(all().map((o) => o.id)).toEqual(['saved']);
  expect(state().draftOpeningId).toBeNull();
  expect(state().scene!.openings).toMatchObject([{ openingId: 'saved', color: 'charcoal' }]);
  expect(useToastStore.getState().toasts).toEqual([]);
});

/** Changes the draft in place, as its card does before "Onayla". */
function editDraft(id: string, change: object) {
  const room = state().room!;
  useEditorStore.setState({ room: { ...room, openings: room.openings.map((o) => (o.id === id ? { ...o, ...change } : o)) } });
  return state().room!.openings.find((o) => o.id === id)!;
}

it('keeps a high window when another device adds a low one with the same span below it', () => {
  const id = state().addOpeningDraft(2, 'WINDOW')!;
  const draft = editDraft(id, { sillHeight: 2.2, height: 0.5 });
  const low = { ...draft, id: 'low', sillHeight: 0.5, height: 1 };
  expect(replaceRoom(roomOf({ openings: [low] }))).toBe('kept');
  expect(all().map((o) => o.id)).toEqual(['low', id]);
  expect(state().draftOpeningId).toBe(id);
});

it.each([{ height: 2.4 }, { swing: 'OUTWARD_RIGHT' }])('does not silently lose %o given to a draft whose first save lost its answer', (change) => {
  const id = addDraft('outer');
  const saved = { ...all().find((o) => o.id === id)!, id: 'saved' };
  editDraft(id, change);
  expect(replaceRoom(roomOf({ openings: [saved] }))).toBe('dropped');
  expect(all().map((o) => o.id)).toEqual(['saved']);
  expect(useToastStore.getState().toasts).toHaveLength(1);
});

it('one new opening elsewhere is not taken for the draft', () => {
  const id = addDraft('outer');
  const other = { ...state().room!.openings[0]!, id: 'other', wallIndex: 0 };
  expect(replaceRoom(roomOf({ openings: [other] }))).toBe('kept');
  expect(all().map((o) => o.id)).toEqual(['other', id]);
  expect(state().draftOpeningId).toBe(id);
});

it('says nothing while an AI request locks the editor: the draft is still there', () => {
  const id = addDraft('interior');
  useEditorStore.setState({ aiPhase: 'pending' });
  replaceRoom(roomOf({ structures: [] }));
  expect(state().draftOpeningId).toBe(id);
  expect(all().map((o) => o.id)).toEqual([id]);
  expect(useToastStore.getState().toasts).toEqual([]);
  useEditorStore.setState({ aiPhase: 'idle' });
});

it('without a draft it only replaces the room, and forgets an id that names nothing', () => {
  useEditorStore.setState({ draftOpeningId: 'gone' });
  expect(hasOpeningDraft(state())).toBe(false);
  replaceRoom(roomOf({ ceilingHeight: 2.6 }));
  expect(state().draftOpeningId).toBeNull();
  expect(useToastStore.getState().toasts).toEqual([]);
  expect(state().room!.ceilingHeight).toBe(2.6);
});

describe('PRO-V2-12 electrical points on a wall of another length', () => {
  const walls = [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }];
  const wide = [[0, 0], [5, 0], [5, 4], [0, 4]];
  const at = (id: string, on: object, along = 1) => ({ id, kind: 'SOCKET', on, along, height: 0.4 });
  const open = (points: object[], electricalPlanEnabled = true) =>
    state().load({ designId: 'd', roomId: 'r', name: 'R', version: 1, room: roomOf({ walls }), scene: { ...emptyScene('r'), electrical: { points, controls: [] } } as never, products: [], electricalPlanEnabled });
  const toasts = () => useToastStore.getState().toasts.length;

  // No language is loaded here: a message is its key.
  beforeEach(() => { vi.spyOn(i18n, 't').mockImplementation(((key: string) => key) as never); });
  afterEach(() => { vi.restoreAllMocks(); });
  const said = () => useToastStore.getState().toasts.map((t) => /lostNow/.test(t.message) ? 'lost' : /drifted/.test(t.message) ? 'drifted' : t.message);
  it('are counted in one message; they keep their distance', () => {
    open([at('a', { wallId: 'w0' }), at('b', { wallId: 'w2' }), at('c', { wallId: 'w1' }), at('d', { structureId: 'iw', side: 'A' })]);
    const before = state().scene!.electrical;
    replaceRoom(roomOf({ walls, floorPolygon: wide }));
    expect(said()).toEqual(['drifted']);
    expect(state().scene!.electrical).toEqual(before);
  });
  it('are told at once when a shorter wall or a wall that is gone leaves them without a place', () => {
    open([at('a', { wallId: 'w0' }, 3.5), at('b', { structureId: 'iw', side: 'A' }), at('c', { wallId: 'w1' })]);
    replaceRoom(roomOf({ walls, structures: [], floorPolygon: [[0, 0], [3, 0], [3, 4], [0, 4]] }));
    expect(said()).toEqual(['lost']);
  });
  it('are not said to have drifted when the number of walls has changed', () => {
    open([at('a', { wallId: 'w0' })]);
    replaceRoom(roomOf({ walls: [{ id: 'w0' }, { id: 'n1' }, { id: 'n2' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], floorPolygon: [[0, 0], [3, 0], [3, 1], [4, 1], [4, 4], [0, 4]] }));
    expect(said()).toEqual([]);
  });
  it('on an interior wall are not said to have drifted: no product follows it', () => {
    open([at('a', { structureId: 'iw', side: 'A' }), at('b', { structureId: 'iw', side: 'B' }, 2.8)]);
    replaceRoom(roomOf({ walls, structures: [{ ...wall, width: 3.4 }] }));
    expect(said()).toEqual([]);
    replaceRoom(roomOf({ walls, structures: [{ ...wall, width: 2 }] }));
    expect(said()).toEqual(['lost']);
  });
  it('say nothing while the store does not take the room', () => {
    open([at('a', { wallId: 'w0' }), at('b', { wallId: 'w0' }, 3.5)]);
    const before = state().room, smaller = roomOf({ walls, floorPolygon: [[0, 0], [3, 0], [3, 4], [0, 4]] });
    useEditorStore.setState({ aiPhase: 'pending' });
    replaceRoom(smaller);
    expect(state().room).toBe(before);
    expect(said()).toEqual([]);
    useEditorStore.setState({ aiPhase: 'idle' });
    replaceRoom(smaller);
    expect(said()).toEqual(['drifted', 'lost']);
  });
  it('say nothing when no wall with a point has changed, for a point without a place, and with the flag off', () => {
    open([at('c', { wallId: 'w1' }), at('x', { wallId: 'gone' }), at('far', { wallId: 'w0' }, 9)]);
    replaceRoom(roomOf({ walls, floorPolygon: wide }));
    open([at('a', { wallId: 'w0' })]);
    replaceRoom(roomOf({ walls, structures: [wall, column] }));
    open([at('a', { wallId: 'w0' })], false);
    replaceRoom(roomOf({ walls, floorPolygon: wide }));
    expect(toasts()).toBe(0);
  });
});
