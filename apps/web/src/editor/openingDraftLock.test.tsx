// @vitest-environment jsdom
/**
 * GENEL-08: every place that puts a server room into the editor keeps an unconfirmed door/window, or removes it with a
 * message. The server's rooms never contain it. Each case here runs the real caller against a scripted API.
 */
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene, type CapturedObject, type RoomDocument } from '@keyif/scene-schema';
import type * as ReactI18next from 'react-i18next';
import type * as ApiClient from '../api/client';
import { ApiError, api } from '../api/client';
import i18n from '../i18n';
import { CapturedRetypeSheet } from './CapturedRetypeSheet';
import { DesignWallsPanel } from './designWalls/DesignWallsPanel';
import { resetDesignWallEditForTests, useDesignWallEdit } from './designWalls/designWalls.store';
import { useSetWallThickness } from './designWalls/useWallThickness';
import { useToastStore } from '../components/ui/Toast';
import { useEditorStore } from './editor.store';
import { RoomSheet } from './sheets/StyleSheets';
import { useStructureMovePersister } from './useStructureMovePersister';
import { useSetInteriorWallDepth } from './useThickenInteriorWall';

vi.mock('../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const wall = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2, z: 2, width: 3, depth: 0.1, rotationY: 0 } as const;
const column = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 0.5, z: 0.5, width: 0.3, depth: 0.3, rotationY: 0 } as const;
const sofa = { id: 'obj', category: 'storage', x: 3, z: 1, width: 0.5, depth: 0.5, height: 1, rotationY: 0 } as unknown as CapturedObject;
const wallIds = [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }];
const roomOf = (over: object = {}): RoomDocument => ({
  ...RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 3, floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]],
    openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: 1, height: 2, offset: 1 }],
    structures: [wall, column], walls: wallIds,
  }),
  ...over,
});
const state = () => useEditorStore.getState();
const said = () => useToastStore.getState().toasts.some((toast) => toast.message === i18n.t('editor.draftOpeningCancelled'));
const all = (room = state().room!) => [...room.openings, ...(room.structureOpenings ?? [])];

let root: Root;
let host: HTMLDivElement;
let qc: QueryClient;
let serverRoom: RoomDocument;
let conflictNext = false;
const roomWrites = () => vi.mocked(api).mock.calls.filter(([path, init]) => String(path).startsWith('/rooms/') && (init as { method?: string } | undefined)?.method);
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });
const render = (node: React.ReactNode) =>
  act(async () => root.render(<MemoryRouter><QueryClientProvider client={qc}>{node}</QueryClientProvider></MemoryRouter>));
const buttons = (text: string) => [...document.querySelectorAll('button')].filter((b) => b.textContent === text || b.getAttribute('aria-label') === text);

/** Loads `room`; the server then holds `serverRoom`: a PATCH is applied to it, a GET returns it. */
function open(room: RoomDocument) {
  serverRoom = room;
  conflictNext = false;
  vi.mocked(api).mockReset().mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (!String(path).startsWith('/rooms/')) return { items: [], page: 1, pageSize: 40, total: 0 } as never;
    if (init?.method && conflictNext) {
      conflictNext = false;
      throw new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' });
    }
    const body = init?.body as Partial<RoomDocument> | undefined;
    if (body?.structures) serverRoom = { ...serverRoom, structures: body.structures };
    if (body?.openings) serverRoom = { ...serverRoom, openings: body.openings };
    if (body?.structureOpenings) serverRoom = { ...serverRoom, structureOpenings: body.structureOpenings };
    return { id: 'r', designCount: 1, updatedAt: 'new', document: serverRoom } as never;
  });
  state().load({ designId: 'd', roomId: 'r', name: 'R', version: 1, room, scene: emptyScene('r'), products: [], designZonesEnabled: true, designWallsEnabled: true });
  useEditorStore.setState({ sheet: null });
  useToastStore.setState({ toasts: [] });
  qc.setQueryData(['room', 'r'], { id: 'r', designCount: 1, document: room, updatedAt: 'old' });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  resetDesignWallEditForTests();
  qc = new QueryClient();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

/** Runs a hook's callback once it is mounted. */
function RunHook({ use }: { use: () => () => unknown }) {
  const run = use();
  useEffect(() => { void run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
const saveColumnCard = async () => {
  await render(<RoomSheet tab="structures" onClose={() => {}} />);
  const input = host.querySelectorAll('section')[1]!.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '40');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
};
const retype = async () => {
  await render(<CapturedRetypeSheet object={sofa} onClose={() => {}} trigger={{ current: null }} />);
  act(() => document.querySelector<HTMLButtonElement>('[data-capture-key][aria-pressed="false"]')!.click());
  act(() => buttons('editor.retype.change')[0]!.click());
  await act(async () => buttons('editor.retype.change')[0]!.click());
};

const callers: { name: string; act: () => Promise<unknown>; room?: () => RoomDocument; conflict?: boolean }[] = [
  { name: 'the "Kolon & duvar" card', act: saveColumnCard },
  { name: 'the "Kolon & duvar" card on a 409', act: saveColumnCard, conflict: true },
  {
    name: 'a column dragged in 3D',
    act: async () => {
      state().requestStructureMove('col', [wall, { ...column, x: 1 }]);
      await render(<RunHook use={() => { useStructureMovePersister(); return () => {}; }} />);
    },
  },
  { name: 'the interior wall depth', act: () => render(<RunHook use={() => { const d = useSetInteriorWallDepth(); return () => d.thicken('iw', 0.15); }} />) },
  { name: 'the interior wall depth on a 409', conflict: true, act: () => render(<RunHook use={() => { const d = useSetInteriorWallDepth(); return () => d.thicken('iw', 0.15); }} />) },
  { name: 'the outer wall thickness', act: () => render(<RunHook use={() => { const w = useSetWallThickness(); return () => w.set('w1', 0.3); }} />) },
  { name: 'the outer wall thickness on a 409', conflict: true, act: () => render(<RunHook use={() => { const w = useSetWallThickness(); return () => w.set('w1', 0.3); }} />) },
  {
    name: 'the "Duvar" panel giving the walls their ids',
    room: () => roomOf({ walls: undefined }),
    act: async () => {
      serverRoom = { ...serverRoom, walls: wallIds };
      useDesignWallEdit.getState().openPanel();
      await render(<DesignWallsPanel />);
    },
  },
  { name: 'a captured object retype', act: retype },
  { name: 'a captured object retype on a 409', act: retype, conflict: true },
];

describe.each(callers)('$name', ({ act: run, room, conflict }) => {
  it.each(['outer', 'interior'] as const)('keeps the draft in an %s wall', async (where) => {
    open(room?.() ?? roomOf());
    const id = (where === 'outer' ? state().addOpeningDraft(2, 'WINDOW') : state().addStructureOpeningDraft('iw', 'DOOR'))!;
    conflictNext = conflict ?? false;
    const before = state().room;
    await run();
    await flush();
    expect(roomWrites()).toHaveLength(1);
    expect(state().room).not.toBe(before); // the server's room did arrive
    expect(all().map((o) => o.id)).toEqual(['door', id]);
    expect(state().draftOpeningId).toBe(id);
    expect(said()).toBe(false);
    expect(all(serverRoom).map((o) => o.id)).toEqual(['door']); // never saved
  });

  it('removes a draft whose wall is gone, says so, and unlocks "+ Ekle"', async () => {
    open(room?.() ?? roomOf());
    state().addOpeningDraft(2, 'WINDOW');
    // Another device cut the corner off: the wall of the draft is gone.
    serverRoom = { ...serverRoom, floorPolygon: [[0, 0], [4, 0], [4, 4]], walls: wallIds.slice(0, 3) };
    conflictNext = conflict ?? false;
    await run();
    await flush();
    expect(all().map((o) => o.id)).toEqual(['door']);
    expect(state().draftOpeningId).toBeNull();
    expect(said()).toBe(true);
    await render(<RoomSheet tab="openings" onClose={() => {}} />);
    expect(buttons('editor.addOpening')[0]!.disabled).toBe(false);
  });
});

it('removing the interior wall that holds the draft removes the draft with a message', async () => {
  open(roomOf());
  state().addStructureOpeningDraft('iw', 'DOOR');
  await render(<RoomSheet tab="structures" onClose={() => {}} />);
  act(() => buttons('editor.structures.remove')[0]!.click());
  await flush();
  expect(state().room!.structures!.map((s) => s.id)).toEqual(['col']);
  expect(state()).toMatchObject({ draftOpeningId: null });
  expect(said()).toBe(true);
});

it('"Duvar seç" in a form opened before the draft leads to the draft, not to a second one', async () => {
  open(roomOf());
  await render(<RoomSheet tab="openings" onClose={() => {}} />);
  act(() => buttons('editor.addOpening')[0]!.click());
  let id!: string;
  act(() => { id = state().addOpeningDraft(2, 'WINDOW')!; }); // the wall toolbar, with the panel still open
  act(() => buttons('editor.pickWall')[0]!.click());
  expect(state()).toMatchObject({ wallPick: false, draftOpeningId: id, activeOpeningId: id });
  expect(buttons('editor.pickWall')).toHaveLength(0);
});

it('"Onayla" pressed again after a lost answer takes the saved door, with its look and without an error', async () => {
  open(roomOf());
  const id = state().addOpeningDraft(2, 'WINDOW')!;
  state().setOpeningFinish(id, { color: 'charcoal' });
  await render(<RoomSheet tab="openings" onClose={() => {}} />);
  // The first press was saved (the server gives its own id) but its answer never came; the second one is a 409.
  serverRoom = { ...serverRoom, openings: [...serverRoom.openings, { ...state().room!.openings.find((o) => o.id === id)!, id: 'saved' }] };
  conflictNext = true;
  act(() => buttons('editor.openingDraftConfirm')[0]!.click());
  await flush();
  expect(all().map((o) => o.id)).toEqual(['door', 'saved']);
  expect(state().draftOpeningId).toBeNull();
  expect(state().scene!.openings.find((o) => o.openingId === 'saved')?.color).toBe('charcoal');
  expect(said()).toBe(false);
  expect(host.textContent).not.toContain('apiErrors.ROOM_CHANGED');
});

describe('the door/window cards never save the draft with another door', () => {
  const card = (n: number) => host.querySelectorAll<HTMLElement>('[data-testid="opening-card"]')[n]!;
  const setup = async () => {
    open(roomOf());
    const id = state().addOpeningDraft(2, 'WINDOW')!;
    await render(<RoomSheet tab="openings" onClose={() => {}} />);
    return id; // the draft's card comes first
  };

  it('a new size of another door', async () => {
    const id = await setup();
    const input = card(1).querySelector<HTMLInputElement>('input[type="number"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '110');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await flush();
    expect(serverRoom.openings).toMatchObject([{ id: 'door', width: 1.1 }]);
    expect(serverRoom.openings).toHaveLength(1);
    expect(state().draftOpeningId).toBe(id);
    expect(all()).toHaveLength(2);
  });

  it('removing another door', async () => {
    const id = await setup();
    act(() => [...card(1).querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'editor.removeOpening')!.click());
    await flush();
    expect(serverRoom.openings).toEqual([]);
    expect(all().map((o) => o.id)).toEqual([id]);
    expect(state().draftOpeningId).toBe(id);
  });

  it('"Onayla" still saves it', async () => {
    const id = await setup();
    act(() => buttons('editor.openingDraftConfirm')[0]!.click());
    await flush();
    expect(serverRoom.openings.map((o) => o.id)).toContain(id);
    expect(state().draftOpeningId).toBeNull();
    expect(buttons('editor.addOpening')[0]!.disabled).toBe(false);
  });
});
