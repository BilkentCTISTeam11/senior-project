// @vitest-environment jsdom
/** GENEL-11: a dropped door/window and the card's place fields, against a scripted API (as openingDraftLock.test.tsx). */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { railOverOpening } from '@keyif/scene-engine';
import { RoomDocumentSchema, emptyScene, type RoomDocument, type RoomOpening } from '@keyif/scene-schema';
import type * as ReactI18next from 'react-i18next';
import type * as ApiClient from '../api/client';
import { ApiError, api } from '../api/client';
import { useEditorStore } from './editor.store';
import { previewOpeningMove, requestOpeningMove, resetOpeningMove, useOpeningMove, type OpeningMove } from './openingMove';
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
  resetOpeningMove();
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
  expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null, refusal: null });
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
  act(() => resetOpeningMove());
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
  expect(card(0).querySelector('[role="alert"]')!.textContent).toBe('editor.openingPlaceInvalid');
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

it('without a connection the drop is refused at once instead of waiting for the network', async () => {
  await mount(false);
  onlineManager.setOnline(false);
  try {
    failWith = new TypeError('Failed to fetch');
    await drop('win', 1.5, 0.9);
    expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null });
    expect(state().shellActionError).toBe('common.error');
    expect(opening('win').offset).toBe(0.456);
  } finally {
    onlineManager.setOnline(true);
  }
  failWith = null;
  await flush();
  expect(sent).toHaveLength(0); // and nothing is sent behind the user's back later
  await drop('win', 1.5, 0.9);
  expect(opening('win').offset).toBe(1.5);
});

describe('leaving the page while a move is saved', () => {
  /** Holds back the answers to the PATCHes; `release` lets the next one through. */
  const hold = () => {
    const real = vi.mocked(api).getMockImplementation()!;
    const waiting: (() => void)[] = [];
    vi.mocked(api).mockImplementation((async (path: string, init?: { method?: string }) => {
      if (init?.method) await new Promise<void>((done) => waiting.push(done));
      return real(path as never, init as never);
    }) as never);
    return async () => { waiting.shift()!(); await flush(); };
  };
  const patches = () => vi.mocked(api).mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method);

  it('the same room opened again does not send the move a second time', async () => {
    const release = hold();
    await mount(false);
    await drop('win', 1.5, 0.9);
    act(() => root.unmount());
    expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null, refusal: null });
    root = createRoot(host);
    await mount(false);
    await flush();
    expect(patches()).toHaveLength(1);
    await release();
    expect(opening('win').offset).toBe(1.5);
    expect(state().shellActionError).toBeNull();
  });

  it('the old answer does not end a newer move', async () => {
    const release = hold();
    await mount(false);
    await drop('win', 1.5, 0.9);
    act(() => root.unmount());
    root = createRoot(host);
    await mount(false);
    const newer = { id: 'door', offset: 3, sillHeight: 0 };
    await act(async () => requestOpeningMove(newer));
    await release();
    expect(useOpeningMove.getState()).toMatchObject({ live: newer, request: newer });
    await release();
    expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null });
    expect(opening('door').offset).toBe(3);
  });
});

describe('an old refusal of a drag goes when something else is done in the card', () => {
  const refused = async () => {
    await mount(true);
    type(field(0, 'editor.openingWidth'), '110');
    await drop('win', 3.2, 0.9);
    expect(card(0).querySelector('[role="alert"]')!.textContent).toBe('editor.openingPlaceOverlap');
  };
  it('a saved size', async () => {
    await refused();
    await save(0);
    expect(sent.at(-1)!.openings[0]).toMatchObject({ width: 1.1, offset: 0.456 });
    expect(card(0).querySelector('[role="alert"]')).toBeNull();
    expect(card(0).textContent).toContain('editor.openingSizeSaved');
  });
  it('another action of the panel, such as removing an opening', async () => {
    await refused();
    await act(async () => card(1).querySelector<HTMLButtonElement>('button[aria-label="editor.removeOpening"]')!.click());
    await flush();
    expect(useOpeningMove.getState().refusal).toBeNull();
  });
});

it.each([
  ['an empty distance', 'editor.openingOffset', '', 'editor.openingPlaceInvalid'],
  ['a negative distance', 'editor.openingOffset', '-5', 'editor.openingPlaceInvalid'],
  ['a negative height', 'editor.openingSillHeight', '-5', 'editor.openingPlaceInvalid'],
  ['a height above the ceiling', 'editor.openingSillHeight', '900', 'editor.openingPlaceInvalid'],
  ['an empty height', 'editor.openingSillHeight', '', 'editor.openingPlaceInvalid'],
  ['a distance past the wall', 'editor.openingOffset', '9000', 'editor.openingPlaceOutside'],
  ['an empty width', 'editor.openingWidth', '', 'editor.openingSizeInvalid'],
])('%s has its own message, also next to a new width', async (_name, label, value, message) => {
  await mount(true);
  type(field(0, label), value);
  await save(0);
  expect(card(0).querySelector('[role="alert"]')!.textContent).toBe(message);
  if (label === 'editor.openingWidth' || message === 'editor.openingPlaceOutside') return;
  type(field(0, 'editor.openingWidth'), '110');
  await save(0);
  expect(card(0).querySelector('[role="alert"]')!.textContent).toBe(message);
  expect(sent).toHaveLength(0);
});

it('the distance of an unconfirmed window follows its drag, also after another one was typed', async () => {
  useEditorStore.setState({ room: { ...room, openings: [...room.openings, draft] }, draftOpeningId: 'draft' });
  await mount(true);
  type(field(0, 'editor.openingOffset'), '222');
  type(field(0, 'editor.openingWidth'), '120');
  act(() => state().moveOpeningDraft(1.7));
  expect(field(0, 'editor.openingOffset').value).toBe('170');
  expect(field(0, 'editor.openingWidth').value).toBe('120'); // a typed size is kept
});

describe('a drop of an edge (GENEL-14)', () => {
  const resized = async (move: OpeningMove) => {
    act(() => requestOpeningMove(move));
    await flush();
  };
  const wider: OpeningMove = { id: 'win', edge: 'left', offset: 0.29, sillHeight: 0.9, width: 1.4, height: 1.2 };

  it('saves the size and the place together and nothing else', async () => {
    await mount(false);
    const looks = state().scene!.openings;
    await resized(wider);
    expect(sent[0]!.openings).toEqual([
      { id: 'win', wallIndex: 0, type: 'WINDOW', width: 1.4, height: 1.2, sillHeight: 0.9, offset: 0.29, swing: 'NONE' },
      { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 3.5, swing: 'INWARD_LEFT' },
    ]);
    expect(opening('win')).toMatchObject({ width: 1.4, offset: 0.29 });
    expect(state().scene!.openings).toEqual(looks);
    expect(state().past).toHaveLength(0);
  });
  it('a door in an interior wall is saved the same way', async () => {
    await mount(false);
    await resized({ id: 'inner', edge: 'right', offset: 0.2, sillHeight: 0, width: 1, height: 2 });
    expect(sent[0]!.structureOpenings).toMatchObject([{ id: 'inner', offset: 0.2, width: 1 }]);
  });
  it('the curtain rail stays with its window', async () => {
    useEditorStore.setState({ scene: { ...state().scene!, curtainRails: [] } as never });
    state().addCurtainRail('win', 'CEILING');
    const rail = () => state().scene!.curtainRails![0]!;
    const before = rail();
    await mount(false);
    await resized(wider);
    expect(rail().id).toBe(before.id);
    // As when a size is typed: it grows with the window and stays over its middle.
    expect(rail().length - before.length).toBeCloseTo(1.4 - 1.234, 6);
    expect(rail().offset + rail().length / 2 - (before.offset + before.length / 2)).toBeCloseTo(0.29 + 0.7 - (0.456 + 0.617), 6);
    expect(railOverOpening(state().scene!.curtainRails, opening('win') as RoomOpening, state().room!.openings)?.id).toBe(before.id);
  });
  it('a size on another opening is refused with the text for a size', async () => {
    await mount(false);
    await resized({ id: 'win', edge: 'right', offset: 0.456, sillHeight: 0.9, width: 3.5, height: 1.2 });
    expect(sent).toHaveLength(0);
    expect(opening('win').width).toBe(1.234);
    expect(state().shellActionError).toBe('editor.openingSizeOverlap');
  });
  it('after a failed save the old size is back and an unconfirmed window stays a draft', async () => {
    useEditorStore.setState({ room: { ...room, openings: [...room.openings, draft] }, draftOpeningId: 'draft' });
    await mount(false);
    failWith = new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' });
    await resized(wider);
    expect(opening('win')).toMatchObject({ width: 1.234, offset: 0.456 });
    expect(state().shellActionError).toMatch(/./);
    expect(state().draftOpeningId).toBe('draft');
  });
  it('an unconfirmed window takes the size here and stays unconfirmed', async () => {
    useEditorStore.setState({ room: { ...room, openings: [...room.openings, draft] }, draftOpeningId: 'draft' });
    await mount(false);
    await resized({ id: 'draft', edge: 'bottom', offset: 1, sillHeight: 0.6, width: 1, height: 1.4 });
    expect(sent).toHaveLength(0);
    expect(opening('draft')).toEqual({ ...draft, sillHeight: 0.6, height: 1.4 });
    expect(state().draftOpeningId).toBe('draft');
    expect(useOpeningMove.getState()).toMatchObject({ live: null, request: null });
  });
  it('all four fields follow, and replace what was typed before', async () => {
    await mount(true);
    type(field(0, 'editor.openingWidth'), '110');
    type(field(0, 'editor.openingHeight'), '99');
    act(() => previewOpeningMove({ id: 'win', edge: 'bottom', offset: 0.29, sillHeight: 0.7, width: 1.4, height: 1.4 }));
    const values = ['Width', 'Height', 'Offset', 'SillHeight'].map((name) => field(0, `editor.opening${name}`).value);
    expect(values).toEqual(['140', '140', '29', '70']);
  });
  it.each([['1', true], ['', false]])('the panel names the handles only in a build that has them (%s)', async (flag, shown) => {
    vi.stubEnv('VITE_OPENING_RESIZE_3D', flag);
    await mount(true);
    expect(host.textContent!.includes('editor.openingResizeHint')).toBe(shown);
    vi.unstubAllEnvs();
  });
});
