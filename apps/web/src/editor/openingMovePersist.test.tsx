// @vitest-environment jsdom
/** GENEL-11: a dropped door/window and the card's place fields, against a scripted API (as openingDraftLock.test.tsx). */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene, type RoomDocument, type RoomOpening } from '@keyif/scene-schema';
import type * as ReactI18next from 'react-i18next';
import type * as ApiClient from '../api/client';
import { ApiError, api } from '../api/client';
import { useEditorStore } from './editor.store';
import { finishOpeningMove, previewOpeningMove, requestOpeningMove, useOpeningMove } from './openingMove';
import { RoomSheet } from './sheets/StyleSheets';
import { useOpeningRemovePersister } from './useOpeningsPersist';

vi.mock('../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room: RoomDocument = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.7, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  openings: [
    { id: 'win', wallIndex: 0, type: 'WINDOW', width: 1.234, height: 1.2, sillHeight: 0.9, offset: 0.456 },
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, offset: 3.5, swing: 'INWARD_LEFT' },
  ],
  structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 2, z: 2.5, width: 3, depth: 0.1, rotationY: 0 }],
  structureOpenings: [{ id: 'inner', structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, offset: 0.2, swing: 'NONE' }],
});
const draft = { id: 'draft', wallIndex: 2, type: 'WINDOW', width: 1, height: 1, sillHeight: 1, offset: 1, swing: 'NONE' } as RoomOpening;
const state = () => useEditorStore.getState();
const opening = (id: string) => [...state().room!.openings, ...(state().room!.structureOpenings ?? [])].find((o) => o.id === id)!;

let root: Root;
let host: HTMLDivElement;
let failWith: Error | null;
let sent: { openings: RoomOpening[]; structureOpenings: { id: string; offset: number }[] }[];
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });
function Persister() {
  useOpeningRemovePersister();
  return null;
}
const mount = (sheet: boolean) => {
  useEditorStore.setState({ sheet: sheet ? 'openings' : null, sheetSnap: 'half' as never });
  return act(async () =>
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <Persister />
          {sheet && <RoomSheet tab="openings" onClose={() => {}} />}
        </QueryClientProvider>
      </MemoryRouter>,
    ),
  );
};
const drop = async (id: string, offset: number, sillHeight = 0) => {
  act(() => requestOpeningMove({ id, offset, sillHeight }));
  await flush();
};
const card = (n: number) => host.querySelectorAll<HTMLElement>('[data-testid="opening-card"]')[n]!;
const field = (n: number, label: string) => [...card(n).querySelectorAll('label')].find((l) => l.textContent === label)!.control as HTMLInputElement;
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const save = async (n: number) => {
  act(() => card(n).querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await flush();
};

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  finishOpeningMove();
  failWith = null;
  sent = [];
  vi.mocked(api).mockReset().mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (!String(path).startsWith('/rooms/')) return { items: [], page: 1, pageSize: 40, total: 0 } as never;
    const body = init?.body as (typeof sent)[number] | undefined;
    if (init?.method && failWith) throw failWith;
    if (body) sent.push(body);
    return { id: 'r', designCount: 1, updatedAt: 'new', document: { ...room, ...body, baseUpdatedAt: undefined } } as never;
  });
  state().load({ designId: 'd', roomId: 'r', name: 'R', version: 1, room, scene: { ...emptyScene('r'), openings: [{ openingId: 'win', color: 'anthracite' }] } as never, products: [] });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('a drop saves the new place and nothing else, and leaves undo alone', async () => {
  await mount(false);
  const looks = state().scene!.openings;
  await drop('win', 1.5, 1.2);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.openings).toEqual([
    { id: 'win', wallIndex: 0, type: 'WINDOW', width: 1.234, height: 1.2, sillHeight: 1.2, offset: 1.5, swing: 'NONE' },
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 3.5, swing: 'INWARD_LEFT' },
  ]);
  expect(sent[0]!.structureOpenings).toMatchObject([{ id: 'inner', offset: 0.2 }]);
  expect(opening('win')).toMatchObject({ offset: 1.5, sillHeight: 1.2 });
  expect(state().scene!.openings).toEqual(looks);
  expect(state().past).toHaveLength(0);
  expect(useOpeningMove.getState()).toEqual({ live: null, request: null, refusal: null });
});

it('a door in an interior wall is moved the same way', async () => {
  await mount(false);
  await drop('inner', 1.4);
  expect(sent[0]!.structureOpenings).toMatchObject([{ id: 'inner', offset: 1.4 }]);
  expect(opening('inner').offset).toBe(1.4);
});

it('an impossible place is not sent; the opening goes back and the reason shows above the room', async () => {
  await mount(false);
  await drop('win', 3, 0.9);
  expect(sent).toHaveLength(0);
  expect(useOpeningMove.getState().live).toBeNull();
  expect(opening('win').offset).toBe(0.456);
  expect(state().shellActionError).toBe('editor.openingPlaceOverlap');
});

it('with the panel open the reason shows in the card of that opening, until something else is done there', async () => {
  await mount(true);
  await drop('win', 3, 0.9);
  expect(card(0).querySelector('[role="alert"]')!.textContent).toBe('editor.openingPlaceOverlap');
  expect(card(1).querySelector('[role="alert"]')).toBeNull();
  expect(state().shellActionError).toBeNull();
  type(field(0, 'editor.openingOffset'), '60');
  expect(card(0).querySelector('[role="alert"]')).toBeNull();
});

it.each([
  ['a 409', new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' }), /./],
  ['no connection', new TypeError('Failed to fetch'), /^common\.error$/],
])('%s puts it back with the message; an unconfirmed window stays a draft and is never sent', async (_name, error, message) => {
  useEditorStore.setState({ room: { ...room, openings: [...room.openings, draft] }, draftOpeningId: 'draft' });
  await mount(false);
  failWith = error;
  await drop('win', 1.5, 0.9);
  expect(opening('win').offset).toBe(0.456);
  expect(state().shellActionError).toMatch(message);
  expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null });
  expect(state().draftOpeningId).toBe('draft');
  expect(opening('draft')).toEqual(draft);
  // And a move that works does not confirm it either.
  failWith = null;
  await drop('win', 1.5, 0.9);
  expect(sent[0]!.openings.map((o) => o.id)).toEqual(['win', 'door']);
  expect(opening('draft')).toEqual(draft);
  expect(state().draftOpeningId).toBe('draft');
});

it('the fields follow the drag', async () => {
  await mount(true);
  expect(field(0, 'editor.openingOffset').value).toBe('46');
  type(field(0, 'editor.openingOffset'), '99');
  type(field(0, 'editor.openingWidth'), '110');
  act(() => previewOpeningMove({ id: 'win', offset: 1.5, sillHeight: 1.21 }));
  expect(field(0, 'editor.openingOffset').value).toBe('150');
  expect(field(0, 'editor.openingSillHeight').value).toBe('121');
  expect(field(0, 'editor.openingWidth').value).toBe('110'); // a typed size is kept
  act(() => finishOpeningMove());
  expect(field(0, 'editor.openingOffset').value).toBe('46');
});

it('typed places are saved like a size; a door has no height field, and untouched values stay exact', async () => {
  await mount(true);
  expect([...card(1).querySelectorAll('label')].map((l) => l.textContent)).toEqual(['editor.openingWidth', 'editor.openingHeight', 'editor.openingOffset']);
  type(field(0, 'editor.openingOffset'), '120');
  type(field(0, 'editor.openingSillHeight'), '100');
  await save(0);
  expect(sent[0]!.openings[0]).toMatchObject({ offset: 1.2, sillHeight: 1, width: 1.234 });
  expect(card(0).textContent).toContain('editor.openingSizeSaved');
  type(field(0, 'editor.openingOffset'), '470');
  await save(0);
  expect(sent).toHaveLength(1);
  expect(card(0).querySelector('[role="alert"]')!.textContent).toBe('editor.openingPlaceOutside');
  expect(field(0, 'editor.openingOffset').value).toBe('470'); // stays, to be corrected
  type(field(0, 'editor.openingOffset'), '');
  await save(0);
  expect(sent).toHaveLength(1);
  expect(card(0).querySelector('[role="alert"]')!.textContent).toBe('editor.openingSizeInvalid');
});

it('a typed place of an unconfirmed window is applied locally', async () => {
  useEditorStore.setState({ room: { ...room, openings: [...room.openings, draft] }, draftOpeningId: 'draft' });
  await mount(true);
  type(field(0, 'editor.openingOffset'), '200'); // the draft's card comes first
  await save(0);
  expect(sent).toHaveLength(0);
  expect(opening('draft')).toEqual({ ...draft, offset: 2 });
});

it('pressing a card moves none of its buttons away from the pointer: the hint is one fixed line above the cards', async () => {
  await mount(true);
  const lines = () => [...host.querySelectorAll('p')].map((p) => p.textContent!.replace('✓ ', ''));
  const before = lines();
  expect(before.filter((text) => text === 'editor.openingMoveHint')).toHaveLength(1);
  act(() => card(1).dispatchEvent(new Event('pointerdown', { bubbles: true })));
  expect(card(1).getAttribute('aria-current')).toBe('true');
  expect(lines()).toEqual(before);
});
