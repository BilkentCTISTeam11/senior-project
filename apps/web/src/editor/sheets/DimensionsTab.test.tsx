// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { ApiError, api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useToastStore } from '../../components/ui/Toast';
import { useEditorStore } from '../editor.store';
import { DimensionsTab } from './DimensionsTab';
import { interiorWallFromAttachment, reanchorStructures, wallAttachmentOf, wallsOf } from '@keyif/scene-engine';
import { type Vec2 } from '@keyif/scene-schema';

vi.mock('../../api/client', async (original) => ({
  ...await original<typeof ApiClient>(), api: vi.fn(),
}));
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const saved: RoomView = {
  designCount: 1,
  id: 'r1', name: 'Old name', source: 'CONFIGURATOR_RECT', area: 12, ceilingHeight: 2.7,
  updatedAt: '2026-10-09T00:00:00Z', document: {
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C',
    floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  },
};
let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
const nameInput = () => container.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
const save = async () => {
  act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === 'editor.applyDimensions')!.click());
  await flush();
};
/** Types into the first (width) or the last (ceiling) size field. */
const typeSize = (which: 'width' | 'ceiling', value: string) => {
  const inputs = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')];
  const input = which === 'width' ? inputs[0]! : inputs.at(-1)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
beforeEach(() => {
  useToastStore.setState({ toasts: [] });
  vi.mocked(api).mockReset().mockResolvedValue({ ...saved, name: 'External name' });
  useEditorStore.setState({ roomId: saved.id, room: saved.document, dirty: false });
  qc = new QueryClient();
  qc.setQueryData(['room', saved.id], saved);
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<QueryClientProvider client={qc}><DimensionsTab /></QueryClientProvider>);
  });
});
afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  document.body.innerHTML = '';
});

it('follows an external cache rename and does not send an untouched name on dimensions save', async () => {
  expect(nameInput().value).toBe(saved.name);
  act(() => qc.setQueryData(['room', saved.id], { ...saved, name: 'External name' }));
  await flush();
  expect(nameInput().value).toBe('External name');
  typeSize('ceiling', '260');
  await save();
  expect(api).toHaveBeenCalledTimes(1);
  const [path, options] = vi.mocked(api).mock.calls[0]!;
  expect(path).toBe('/rooms/r1');
  expect(options?.method).toBe('PATCH');
  // PRO-V2-14: the outline was not changed, so it is not sent (the server takes any outline as an edit of the walls).
  expect(options?.body).toEqual({ baseUpdatedAt: saved.updatedAt, name: undefined, ceilingHeight: 2.6 });
  expect((options?.body as { name?: string }).name).toBeUndefined();
});

it('sends a trimmed new name only after the field is edited, preserving the draft across a cache rename', async () => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput(), '  Edited name  ');
    nameInput().dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => qc.setQueryData(['room', saved.id], { ...saved, name: 'External name' }));
  await flush();
  expect(nameInput().value).toBe('  Edited name  ');
  await save();
  expect(vi.mocked(api).mock.calls[0]![1]?.body).toMatchObject({ name: 'Edited name' });
});

it('clears a saved name draft so a later cache rename survives the next dimensions save', async () => {
  vi.mocked(api).mockResolvedValueOnce({ ...saved, name: 'Edited name' });
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput(), '  Edited name  ');
    nameInput().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await save();
  expect(vi.mocked(api).mock.calls[0]![1]?.body).toMatchObject({ name: 'Edited name' });
  expect(nameInput().value).toBe('Edited name');
  act(() => qc.setQueryData(['room', saved.id], { ...saved, name: 'External name' }));
  await flush();
  expect(nameInput().value).toBe('External name');
  typeSize('ceiling', '280');
  await save();
  expect(api).toHaveBeenCalledTimes(2);
  const body = vi.mocked(api).mock.calls[1]![1]?.body as { name?: string; ceilingHeight?: number };
  expect(body.name).toBeUndefined();
  expect(body.ceilingHeight).toBe(2.8);
  expect(qc.getQueryData<RoomView>(['room', saved.id])!.name).toBe('External name');
});

it('409 refreshes the room and send-time revision while keeping entered values for retry', async () => {
  const changed = { ...saved, updatedAt: '2026-10-18T00:00:00Z', document: { ...saved.document, ceilingHeight: 3 } };
  vi.mocked(api).mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' })).mockResolvedValueOnce(changed).mockResolvedValueOnce(changed);
  const input = container.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '450');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await save();
  expect(container.textContent).toContain('apiErrors.ROOM_CHANGED');
  expect(input.value).toBe('450');
  expect(useEditorStore.getState().room!.ceilingHeight).toBe(3);
  expect(qc.getQueryData<RoomView>(['room', saved.id])!.updatedAt).toBe(changed.updatedAt);
  await save();
  expect(vi.mocked(api).mock.calls[2]![1]?.body).toMatchObject({ baseUpdatedAt: changed.updatedAt });
});

const rectangle = [[0, 0], [4, 0], [4, 3], [0, 3]] as [number, number][];
const freeForm = [[0, 0], [4, 0], [3, 3], [0, 3]] as [number, number][];
it.each([[rectangle, freeForm], [freeForm, rectangle], [freeForm, [...freeForm, [-1, 1]] as [number, number][]]])(
  '409 resets fields when shape type or wall count changes (%j → %j)', async (oldPolygon, newPolygon) => {
    act(() => root.unmount());
    const original = { ...saved, document: { ...saved.document, floorPolygon: oldPolygon } };
    act(() => useEditorStore.setState({ room: original.document }));
    qc.setQueryData(['room', saved.id], original);
    act(() => { root = createRoot(container); root.render(<QueryClientProvider client={qc}><DimensionsTab /></QueryClientProvider>); });
    const numbers = container.querySelectorAll<HTMLInputElement>('input[type="number"]');
    const ceiling = numbers[numbers.length - 1]!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(ceiling, '345');
      ceiling.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput(), 'My draft name');
      nameInput().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const fresh = { ...saved, name: 'Refreshed name', document: { ...saved.document, floorPolygon: newPolygon, ceilingHeight: 2.9 }, updatedAt: 'new' };
    vi.mocked(api).mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' })).mockResolvedValueOnce(fresh).mockResolvedValueOnce(fresh);
    await save();
    expect(container.textContent).toContain('editor.roomFieldsReset');
    expect(nameInput().value).toBe('Refreshed name');
    const refreshedNumbers = container.querySelectorAll<HTMLInputElement>('input[type="number"]');
    expect(refreshedNumbers[refreshedNumbers.length - 1]!.value).toBe('290');
    typeSize('ceiling', '300');
    await save();
    // The fresh outline is the room's own: it is not sent back.
    expect(vi.mocked(api).mock.calls[2]![1]?.body).toEqual({ baseUpdatedAt: 'new', name: undefined, ceilingHeight: 3 });
  },
);
it('a failed conflict refresh keeps drafts but asks for a reload without claiming refresh success', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' })).mockRejectedValueOnce(Error('offline'));
  typeSize('width', '450');
  await save();
  expect(container.textContent).toContain('apiErrors.CONFLICT');
  expect(container.textContent).toContain('editor.conflictReloadHint');
  expect(container.textContent).not.toContain('apiErrors.ROOM_CHANGED');
});

// P3-2f5 (ClickUp z8tj1ht05d): a rectangle resize keeps every wall index, openings stay where they are in the room.
type Poly = [number, number][];
type Opening = RoomView['document']['openings'][number];
type Body = { floorPolygon: Poly; openings?: (Omit<Opening, 'id'> & { id?: string })[] };
const door = (patch: Partial<Opening>): Opening => ({
  id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT', ...patch,
});
const win = (patch: Partial<Opening>): Opening => ({
  id: 'win', wallIndex: 0, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE', ...patch,
});
const setInput = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const numberInputs = () => container.querySelectorAll<HTMLInputElement>('input[type="number"]');
const saveButton = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'editor.applyDimensions')!;
/** Re-mounts the tab on a room, with a fake API that stores what the PATCH sends (openings only when sent). */
const mountRoom = (floorPolygon: Poly, openings: Opening[], scene?: Partial<ReturnType<typeof useEditorStore.getState>>) => {
  act(() => root.unmount());
  const original: RoomView = { ...saved, document: { ...saved.document, floorPolygon, openings } };
  act(() => useEditorStore.setState({ room: original.document, ...(scene ?? {}) }));
  qc.setQueryData(['room', saved.id], original);
  vi.mocked(api).mockReset().mockImplementation(async (_path, options) => {
    const body = options?.body as Body;
    const stored = body.openings
      ? body.openings.map((o) => ({ ...o, id: o.id ?? 'new' }) as Opening)
      : original.document.openings;
    return { ...original, updatedAt: 'next', document: { ...original.document, floorPolygon: body.floorPolygon, openings: stored } };
  });
  act(() => { root = createRoot(container); root.render(<QueryClientProvider client={qc}><DimensionsTab /></QueryClientProvider>); });
};
const sentBody = () => vi.mocked(api).mock.calls[0]![1]!.body as Body;
const along = (polygon: Poly, o: Opening): [number, number] => {
  const a = polygon[o.wallIndex]!;
  const b = polygon[(o.wallIndex + 1) % polygon.length]!;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [a[0] + ((b[0] - a[0]) / length) * o.offset, a[1] + ((b[1] - a[1]) / length) * o.offset];
};
const rotate = (polygon: Poly, by: number): Poly => polygon.map((_, i) => polygon[(i + by) % polygon.length]!);

it.each([0, 1, 2, 3].flatMap((by) => [[by, 5, 3.5], [by, 3.5, 2.5]]))(
  'vertex 0 at corner %i, resized to %s x %s m: every wall index and every opening keeps its side and place',
  async (by, width, depth) => {
  const polygon = rotate(rectangle, by);
  // One door per wall, each 0.5 m from its start corner (still on its wall after the 3.5 x 2.5 m shrink).
  mountRoom(polygon, [0, 1, 2, 3].map((i) => door({ id: `d${i}`, wallIndex: i, offset: 0.5 })));
  setInput(numberInputs()[0]!, String(width * 100));
  setInput(numberInputs()[1]!, String(depth * 100));
  await save();
  const body = sentBody();
  const dir = (p: Poly, i: number) => {
    const [a, b] = [p[i]!, p[(i + 1) % p.length]!];
    return [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
  };
  body.floorPolygon.forEach((_, i) => expect(dir(body.floorPolygon, i)).toEqual(dir(polygon, i)));
  expect(Math.max(...body.floorPolygon.map(([x]) => x))).toBe(width);
  expect(Math.max(...body.floorPolygon.map(([, z]) => z))).toBe(depth);
  // Doors on walls whose start corner moved were re-based; all of them stay in the same place in the room.
  expect(body.openings).toHaveLength(4);
  for (const sent of body.openings!) {
    const wallIndex = Number(sent.id!.slice(1));
    expect(sent.wallIndex).toBe(wallIndex);
    const old = along(polygon, door({ wallIndex, offset: 0.5 }));
    const now = along(body.floorPolygon, door({ wallIndex, offset: sent.offset }));
    const wallDir = dir(polygon, wallIndex);
    // Along the wall the place is kept (the wall itself may have moved outwards).
    expect(now[0] * Math.abs(wallDir[0]!) + now[1] * Math.abs(wallDir[1]!)).toBeCloseTo(old[0] * Math.abs(wallDir[0]!) + old[1] * Math.abs(wallDir[1]!), 9);
  }
  expect(container.textContent).not.toContain('editor.resizeOpenings.moved');
  },
);

it('grow the width: a door on the top wall keeps its room position after the PATCH round-trip, sent with every id and kind', async () => {
  // Wall 2 runs (4, 3) -> (0, 3): its start corner is on the max side and moves when the width grows.
  const top = door({ id: 'top', wallIndex: 2, offset: 1, kind: 'SLIDING_DOOR', captureConfidence: 'low' });
  const bottom = win({ id: 'bottom', wallIndex: 0, offset: 1 });
  mountRoom(rectangle, [top, bottom]);
  const before = along(rectangle, top);
  setInput(numberInputs()[0]!, '500');
  await save();
  const body = sentBody();
  expect(body.floorPolygon).toEqual([[0, 0], [5, 0], [5, 3], [0, 3]]);
  body.openings!.forEach((o) => expect(o).not.toHaveProperty('captureConfidence'));
  expect(body.openings).toEqual([
    { id: 'top', wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 2, swing: 'INWARD_LEFT', kind: 'SLIDING_DOOR' },
    { id: 'bottom', wallIndex: 0, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' },
  ]);
  const room = useEditorStore.getState().room!;
  const stored = room.openings.find((o) => o.id === 'top')!;
  expect(stored.wallIndex).toBe(2);
  expect(along(room.floorPolygon as Poly, stored)).toEqual(before);
  expect(container.textContent).toContain('editor.dimensionsSaved');
  expect(container.textContent).not.toContain('editor.resizeOpenings.moved');
});

it('adopts the open design version the server returned for a resize that sent openings (no VERSION_CONFLICT on the next autosave)', async () => {
  mountRoom(rectangle, [door({ id: 'top', wallIndex: 2, offset: 1 })]);
  act(() => useEditorStore.setState({ designId: 'd1', version: 4 }));
  const answer = vi.mocked(api).getMockImplementation()! as (path: string, options?: unknown) => Promise<object>;
  vi.mocked(api).mockImplementation(async (path, options) => ({
    ...(await answer(path, options)),
    designVersions: [{ id: 'other', version: 99 }, { id: 'd1', version: 5 }],
  }));
  setInput(numberInputs()[0]!, '500');
  await save();
  expect(sentBody()).toHaveProperty('openings');
  expect(useEditorStore.getState().version).toBe(5);
});

it('keeps its version when the answer holds no entry for the open design', async () => {
  mountRoom(rectangle, [door({ id: 'top', wallIndex: 2, offset: 1 })]);
  act(() => useEditorStore.setState({ designId: 'd1', version: 4 }));
  const answer = vi.mocked(api).getMockImplementation()! as (path: string, options?: unknown) => Promise<object>;
  vi.mocked(api).mockImplementation(async (path, options) => ({
    ...(await answer(path, options)),
    designVersions: [{ id: 'other', version: 99 }],
  }));
  setInput(numberInputs()[0]!, '500');
  await save();
  expect(useEditorStore.getState().version).toBe(4);
});

it('sends no openings when no opening offset changes', async () => {
  // Only wall 0 (fixed start) and wall 1 (its length stays) hold openings; the width grows.
  mountRoom(rectangle, [door({ wallIndex: 0, offset: 1 }), win({ wallIndex: 1, offset: 1 })]);
  setInput(numberInputs()[0]!, '500');
  await save();
  expect(sentBody().floorPolygon).toEqual([[0, 0], [5, 0], [5, 3], [0, 3]]);
  expect(sentBody()).not.toHaveProperty('openings');
});

it('moves a door back onto a shorter wall and says so', async () => {
  mountRoom(rectangle, [door({ wallIndex: 0, offset: 3 })]);
  setInput(numberInputs()[0]!, '350');
  await save();
  expect(sentBody().openings).toMatchObject([{ id: 'door', wallIndex: 0, offset: 2.6 }]);
  expect(container.textContent).toContain('editor.resizeOpenings.moved');
});

it('blocks the save when a door is wider than its new wall', async () => {
  mountRoom(rectangle, [door({ wallIndex: 1, offset: 0.5, width: 2 })]);
  setInput(numberInputs()[1]!, '150');
  await flush();
  expect(container.textContent).toContain('editor.resizeOpenings.tooWide');
  expect(saveButton().getAttribute('aria-disabled')).toBe('true');
  await save();
  expect(api).not.toHaveBeenCalled();
});

it('blocks the save when a moved-back door overlaps a window', async () => {
  // The window ends at 3.0, where the door starts; shrinking wall 0 to 3.5 m moves the door back to 2.6.
  mountRoom(rectangle, [win({ wallIndex: 0, offset: 2, width: 1 }), door({ wallIndex: 0, offset: 3 })]);
  setInput(numberInputs()[0]!, '350');
  await flush();
  expect(container.textContent).toContain('editor.resizeOpenings.overlap');
  expect(container.textContent).not.toContain('editor.resizeOpenings.tooWide');
  expect(saveButton().getAttribute('aria-disabled')).toBe('true');
  await save();
  expect(api).not.toHaveBeenCalled();
});

it('keeps a CW input vertex by vertex (defensive: the stored polygon is always CCW)', async () => {
  const cw: Poly = [[0, 3], [4, 3], [4, 0], [0, 0]];
  mountRoom(cw, []);
  setInput(numberInputs()[0]!, '500');
  await save();
  expect(sentBody().floorPolygon).toEqual([[0, 3], [5, 3], [5, 0], [0, 0]]);
});

it('a free-form wall-length edit leaves every curtain rail offset unchanged', async () => {
  const rails = [{ id: 'r', wallIndex: 2, offset: 0.5, length: 1.2, height: 2.3 }];
  const scene = { schemaVersion: 1 as const, roomId: 'r1', items: [], floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [], lighting: { preset: 'DAYLIGHT' as const, fixtureItemId: null }, curtainRails: rails };
  mountRoom(freeForm, [], { scene, past: [], future: [] });
  const wall0 = numberInputs()[0]!;
  setInput(wall0, '500');
  act(() => { wall0.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  await save();
  expect(sentBody().floorPolygon).not.toEqual(freeForm);
  expect(sentBody()).not.toHaveProperty('openings');
  expect(useEditorStore.getState().room!.floorPolygon).toEqual(sentBody().floorPolygon);
  expect(useEditorStore.getState().scene!.curtainRails).toEqual(rails);
});

it('a rectangle resize moves a curtain rail on wall 2 by the width change', async () => {
  const rails = [
    { id: 'top', wallIndex: 2, offset: 0.5, length: 1.2, height: 2.3 },
    { id: 'bottom', wallIndex: 0, offset: 0.5, length: 1.2, height: 2.3 },
  ];
  const scene = { schemaVersion: 1 as const, roomId: 'r1', items: [], floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [], lighting: { preset: 'DAYLIGHT' as const, fixtureItemId: null }, curtainRails: rails };
  mountRoom(rectangle, [], { scene, past: [], future: [] });
  setInput(numberInputs()[0]!, '520');
  await save();
  const [top, bottom] = useEditorStore.getState().scene!.curtainRails!;
  expect(top!.offset).toBeCloseTo(0.5 + 1.2, 9);
  expect(bottom).toEqual(rails[1]);
});

it('a shrink on a wall whose start corner moves clamps a negative offset to 0 and says so, before and after the save', async () => {
  // Wall 2 starts at (4, 3); 3.5 m wide, the door's offset 0.3 becomes -0.2.
  mountRoom(rectangle, [door({ wallIndex: 2, offset: 0.3 })]);
  setInput(numberInputs()[0]!, '350');
  await flush();
  expect(container.textContent).toContain('editor.resizeOpenings.moved');
  expect(container.textContent).not.toContain('editor.dimensionsSaved');
  await save();
  expect(sentBody().openings).toMatchObject([{ id: 'door', wallIndex: 2, offset: 0 }]);
  expect(container.textContent).toContain('editor.dimensionsSaved');
  expect(container.textContent).toContain('editor.resizeOpenings.moved');
});

describe('the unconfirmed draft opening (addOpeningDraft)', () => {
  const draft = win({ id: 'draft', wallIndex: 2, offset: 1, width: 0.9 });
  const withDraft = (opening: Opening) => act(() => {
    const room = useEditorStore.getState().room!;
    useEditorStore.setState({ room: { ...room, openings: [...room.openings, opening] }, draftOpeningId: opening.id });
  });

  it('is left out of the PATCH and carried over a resize on a wall whose start corner moves', async () => {
    mountRoom(rectangle, [door({ wallIndex: 2, offset: 2.5 })]);
    withDraft(draft);
    setInput(numberInputs()[0]!, '500');
    await save();
    expect(sentBody().openings!.map((o) => o.id)).toEqual(['door']);
    const state = useEditorStore.getState();
    expect(state.draftOpeningId).toBe('draft');
    expect(state.room!.openings.find((o) => o.id === 'draft')).toMatchObject({ wallIndex: 2, offset: 2 });
    expect(state.room!.openings.find((o) => o.id === 'door')).toMatchObject({ wallIndex: 2, offset: 3.5 });
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it('keeps a draft in an interior wall too (GENEL-08)', async () => {
    mountRoom(rectangle, []);
    const wall = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
    vi.mocked(api).mockImplementation(async (_path, options) => ({
      ...saved, updatedAt: 'next', document: { ...saved.document, floorPolygon: (options?.body as Body).floorPolygon, structures: [wall] },
    }));
    act(() => {
      const room = useEditorStore.getState().room!;
      const { wallIndex: _wall, ...rest } = draft;
      useEditorStore.setState({ room: { ...room, structures: [wall], structureOpenings: [{ ...rest, structureId: 'iw', offset: 0.5 }] }, draftOpeningId: 'draft' });
    });
    setInput(numberInputs()[0]!, '500');
    await save();
    const state = useEditorStore.getState();
    expect(state.draftOpeningId).toBe('draft');
    expect(state.room!.floorPolygon[1]).toEqual([5, 0]);
    expect(state.room!.structureOpenings!.map((o) => o.id)).toEqual(['draft']);
  });

  it('is cancelled with a message when it no longer fits its wall', async () => {
    mountRoom(rectangle, []);
    withDraft({ ...draft, offset: 0.2 }); // 3.5 m wide: offset 0.2 - 0.5 = -0.3, off the wall
    setInput(numberInputs()[0]!, '350');
    await save();
    expect(sentBody()).not.toHaveProperty('openings');
    const state = useEditorStore.getState();
    expect(state.draftOpeningId).toBeNull();
    expect(state.room!.openings).toEqual([]);
    expect(useToastStore.getState().toasts).toHaveLength(1); // GENEL-08: said in a toast
  });
});

it('sends no wallIds for a room loaded without them (an older API would reject the field)', async () => {
  typeSize('width', '450');
  await save();
  expect(vi.mocked(api).mock.calls[0]![1]?.body).not.toHaveProperty('wallIds');
});

// CV3-01a §3.2: captures start at the lexicographic-minimum corner and may then be reversed, so a
// stored rectangle can start at any corner. A resize must keep that order, or every opening,
// attached interior wall and wall id lands on the neighbouring wall.
it.each([
  ['from (4, 0)', [[4, 0], [4, 3], [0, 3], [0, 0]], [[5, 0], [5, 3], [0, 3], [0, 0]]],
  ['from (4, 3)', [[4, 3], [0, 3], [0, 0], [4, 0]], [[5, 3], [0, 3], [0, 0], [5, 0]]],
] as [string, Vec2[], Vec2[]][])('resizing a captured rectangle stored %s keeps every wall in place', async (_name, stored, resized) => {
  act(() => root.unmount());
  const walls = [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }];
  const east = wallsOf(stored).findIndex((wall) => wall.start[0] === 4 && wall.end[0] === 4);
  const attached = interiorWallFromAttachment(stored, { wallIndex: east, offset: 1.5 }, { length: 1, thickness: 0.1 }, 'iw')!;
  const door = { id: 'door', wallIndex: east, type: 'DOOR' as const, width: 0.9, height: 2, sillHeight: 0, offset: 0.5, swing: 'NONE' as const };
  const document = { ...saved.document, source: 'CAPTURE' as const, originClass: 'A' as const, floorPolygon: stored, walls, openings: [door], structures: [attached] };
  const room = { ...saved, source: 'CAPTURE' as const, document };
  act(() => useEditorStore.setState({ room: document }));
  qc.setQueryData(['room', saved.id], room);
  vi.mocked(api).mockResolvedValue(room);
  act(() => { root = createRoot(container); root.render(<QueryClientProvider client={qc}><DimensionsTab /></QueryClientProvider>); });
  const width = container.querySelector<HTMLInputElement>('input[type="number"]')!;
  expect(width.value).toBe('400');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(width, '500');
    width.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await save();
  const body = vi.mocked(api).mock.calls[0]![1]?.body as { floorPolygon: Vec2[]; wallIds: string[] };
  expect(body.floorPolygon).toEqual(resized);
  expect(body.wallIds).toEqual(['w0', 'w1', 'w2', 'w3']);
  // What the server then does with the stored data (openings keep wallIndex, interior walls re-anchor by index):
  const after = wallsOf(body.floorPolygon)[east]!;
  expect([after.start[0], after.end[0]]).toEqual([5, 5]);
  expect(door.offset + door.width).toBeLessThanOrEqual(after.length);
  const [moved] = reanchorStructures([attached], stored, body.floorPolygon);
  expect(wallAttachmentOf(moved!, body.floorPolygon)?.wallIndex).toBe(east);
  expect(moved!.x).toBeCloseTo(4.5);
});

describe('pending changes against the saved room', () => {
  const list = () => container.querySelector('[data-testid="room-changes"]');
  const widthInput = () => container.querySelector<HTMLInputElement>('input[type="number"]')!;
  const noteOf = (input: HTMLInputElement) =>
    (input.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join('');

  it('marks a changed field with its saved value and lists it; going back to the saved value clears both', () => {
    expect(list()).toBeNull();
    typeSize('ceiling', '280');
    const ceiling = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')].at(-1)!;
    expect(noteOf(ceiling)).toContain('editor.dimensionChanges.changed');
    expect(noteOf(widthInput())).toBe('');
    expect(list()!.textContent).toContain('editor.dimensionChanges.ceiling 2,70 → 2,80 m');
    // Not a live region: the impact preview speaks for the edit.
    expect(list()!.closest('[aria-live]')).toBeNull();
    typeSize('ceiling', '270');
    expect(noteOf(ceiling)).toBe('');
    expect(list()).toBeNull();
  });

  it('undo gives the field back its saved value and keeps the focus on it', () => {
    typeSize('width', '450');
    const undo = container.querySelector<HTMLButtonElement>('button[aria-label="editor.dimensionChanges.undoField"]')!;
    act(() => undo.click());
    expect(widthInput().value).toBe('400');
    expect(document.activeElement).toBe(widthInput());
    expect(list()).toBeNull();
  });

  it('is cleared once the room is saved', async () => {
    vi.mocked(api).mockResolvedValue({ ...saved, ceilingHeight: 2.8, document: { ...saved.document, ceilingHeight: 2.8 } });
    typeSize('ceiling', '280');
    expect(list()).not.toBeNull();
    await save();
    expect(list()).toBeNull();
    expect(container.textContent).not.toContain('editor.dimensionChanges.changed');
  });
});
