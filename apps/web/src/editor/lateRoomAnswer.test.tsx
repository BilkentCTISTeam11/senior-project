// @vitest-environment jsdom
/** GENEL-11 review: the answer of a room save that comes after the user opened another room must not touch that other room. */
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene, type RoomDocument } from '@keyif/scene-schema';
import type * as ReactI18next from 'react-i18next';
import type * as ApiClient from '../api/client';
import { ApiError, api } from '../api/client';
import { useToastStore } from '../components/ui/Toast';
import { useEditorStore } from './editor.store';
import { useSetWallThickness } from './designWalls/useWallThickness';
import { DimensionsTab } from './sheets/DimensionsTab';
import { StructuresTab } from './sheets/StructuresTab';
import { allOpeningsOf, useOpeningRemovePersister, useOpeningsPersist } from './useOpeningsPersist';
import { useRetypeCapturedObject } from './useRetypeCapturedObject';
import { useStructureMovePersister } from './useStructureMovePersister';
import { useSetInteriorWallDepth } from './useThickenInteriorWall';

vi.mock('../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roomOf = (size: number, over: object = {}): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'A', ceilingHeight: 2.7, floorPolygon: [[0, 0], [size, 0], [size, 4], [0, 4]], ...over,
  });
const roomA = roomOf(5, {
  walls: ['a0', 'a1', 'a2', 'a3'].map((id) => ({ id })),
  openings: [{ id: 'win-a', wallIndex: 0, type: 'WINDOW', width: 1, height: 1, sillHeight: 0.9, offset: 1 }],
  structures: [{ id: 'iw-a', kind: 'WALL', shape: 'RECT', x: 2, z: 2.5, width: 2, depth: 0.1, rotationY: 0 }],
});
const roomB = roomOf(8);
const state = () => useEditorStore.getState();
const openRoom = (key: 'a' | 'b', room: RoomDocument) =>
  state().load({ designId: `design-${key}`, roomId: `room-${key}`, name: key, version: 1, room, scene: emptyScene(`room-${key}`), products: [] });

type Call = { path: string; method?: string; body?: unknown };
let calls: Call[];
let answer: (reply: 'saved' | 'conflict' | 'offline') => Promise<void>;
let root: Root;
let host: HTMLDivElement;
let qc: QueryClient;
const cached = (room: string) => qc.getQueryData<{ updatedAt: string }>(['room', room])?.updatedAt;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });
const render = (node: React.ReactNode) =>
  act(async () => root.render(<MemoryRouter><QueryClientProvider client={qc}>{node}</QueryClientProvider></MemoryRouter>));
/** Mounts a hook and hands out what it returns now. */
async function hook<T>(use: () => T): Promise<() => T> {
  const box: { value?: T } = {};
  function Probe() {
    const value = use();
    useEffect(() => { box.value = value; });
    return null;
  }
  await render(<Probe />);
  return () => box.value!;
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  calls = [];
  const waiting: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  answer = async (reply) => {
    const { resolve, reject } = waiting.shift()!;
    if (reply === 'saved') resolve({ id: 'room-a', designCount: 1, updatedAt: 'late', document: roomA });
    else reject(reply === 'offline' ? new TypeError('Failed to fetch') : new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' }));
    await settle();
  };
  vi.mocked(api).mockReset().mockImplementation(((path: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ path, method: init?.method, body: init?.body });
    if (init?.method) return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    return Promise.resolve({ id: 'room-a', designCount: 1, updatedAt: 'reloaded', document: roomA });
  }) as never);
  qc = new QueryClient();
  qc.setQueryData(['room', 'room-a'], { id: 'room-a', name: 'A', designCount: 1, document: roomA, updatedAt: 'old' });
  qc.setQueryData(['room', 'room-b'], { id: 'room-b', name: 'B', designCount: 1, document: roomB, updatedAt: 'b' });
  useEditorStore.setState({ structureMove: null, structureMoveError: null });
  useToastStore.setState({ toasts: [] });
  openRoom('a', roomA);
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

/** What the user sees of a room; everything here must be as `load` left it. */
const seen = () => {
  const s = state();
  return {
    roomId: s.roomId, room: s.room, scene: s.scene, dirty: s.dirty, version: s.version, past: s.past, draft: s.draftOpeningId, notice: s.shellNotice,
    error: s.shellActionError, structureError: s.structureMoveError, structureDrafts: s.structureDrafts, active: s.activeStructureId, toasts: useToastStore.getState().toasts,
  };
};
const patches = () => calls.filter((c) => c.method);

const SAVES: [string, () => Promise<void>][] = [
  ['the opening list', async () => {
    const get = await hook(useOpeningsPersist);
    void get().persist(allOpeningsOf(roomA), (message) => useEditorStore.setState({ shellActionError: message }), { draft: 'keep' });
  }],
  ['a removed opening', async () => {
    await hook(useOpeningRemovePersister);
    act(() => state().requestRemoveOpening('win-a'));
  }],
  ['a moved column or interior wall', async () => {
    await hook(useStructureMovePersister);
    act(() => state().requestStructureMove('iw-a', roomA.structures!));
  }],
  ['the depth of an interior wall', async () => {
    const get = await hook(useSetInteriorWallDepth);
    void get().restore('iw-a', 0.12);
  }],
  ['the thickness of a wall', async () => {
    const get = await hook(useSetWallThickness);
    void get().set('a0', 0.2);
  }],
  ['the columns panel', async () => {
    await render(<StructuresTab />);
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="editor.structures.remove"]')!.click());
  }],
  ['the dimensions panel', async () => {
    await render(<DimensionsTab />);
    // Only a changed form sends anything.
    const name = host.querySelector<HTMLInputElement>('form input:not([type="number"])')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'A2');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'editor.applyDimensions')!.click());
  }],
  ['the category of a scanned object', async () => {
    const get = await hook(() => useRetypeCapturedObject('room-a'));
    act(() => get().mutate({ objectId: 'o', category: 'CHAIR' }));
  }],
];

describe.each(SAVES)('%s: the answer comes after another room was opened', (name, start) => {
  it.each(['saved', 'conflict', 'offline'] as const)('%s', async (reply) => {
    await start();
    await settle();
    expect(patches()).toHaveLength(1);
    expect(patches()[0]!.path).toContain('/rooms/room-a');
    act(() => openRoom('b', roomB));
    const before = seen();
    await answer(reply);
    // A scanned object's own message is a toast above every page; it names no room.
    if (name.startsWith('the category')) useToastStore.setState({ toasts: before.toasts });
    expect(seen()).toEqual(before);
    expect(state().room).toBe(roomB);
    // Room A itself is up to date when it is opened again, and nothing was sent anywhere else.
    expect(cached('room-a')).toBe({ saved: 'late', conflict: 'reloaded', offline: 'old' }[reply]);
    expect(cached('room-b')).toBe('b');
    expect(patches()).toHaveLength(1);
  });
});

it('the same room still takes the answer', async () => {
  await SAVES[0]![1]();
  await answer('saved');
  expect(state().room).toMatchObject({ openings: roomA.openings });
  expect(cached('room-a')).toBe('late');
});

it('GENEL-15: a moved column names the room it was moved in, and takes the newer room when that is refused', async () => {
  await hook(useStructureMovePersister);
  act(() => state().requestStructureMove('iw-a', [{ ...roomA.structures![0]!, x: 3 }]));
  await settle();
  expect(patches()[0]!.body).toMatchObject({ baseUpdatedAt: 'old' });
  await answer('conflict');
  expect(cached('room-a')).toBe('reloaded');
  expect(state()).toMatchObject({ structureMove: null, structureDrafts: null, structureMoveError: 'apiErrors.ROOM_CHANGED' });
  expect(state().room!.structures![0]!.x).toBe(2);
});

it('a wall depth saved for a room that was left does not report success, so the picker does not go on to fit the door', async () => {
  const get = await hook(useSetInteriorWallDepth);
  const done = get().restore('iw-a', 0.12);
  await settle();
  act(() => openRoom('b', roomB));
  await answer('saved');
  expect(await done).toEqual({ ok: false, message: '' });
});

describe('the page of the other room mounts while a drop is still being saved', () => {
  const reopen = async (use: () => unknown, key: 'a' | 'b') => {
    act(() => root.unmount());
    if (key === 'b') act(() => openRoom('b', roomB)); // the same design again is shown without a new `load`
    root = createRoot(host);
    await hook(use);
    await settle();
  };
  it.each(['a', 'b'] as const)('a column: nothing is sent again (room %s)', async (key) => {
    await hook(useStructureMovePersister);
    act(() => state().requestStructureMove('iw-a', roomA.structures!));
    await settle();
    await reopen(useStructureMovePersister, key);
    expect(patches().map((c) => c.path)).toEqual(['/rooms/room-a']);
    expect(state()).toMatchObject({ structureMove: null, structureDrafts: null });
  });
  it('a removal: nothing is sent again', async () => {
    await hook(useOpeningRemovePersister);
    act(() => state().requestRemoveOpening('win-a'));
    await settle();
    await reopen(useOpeningRemovePersister, 'a');
    expect(patches()).toHaveLength(1);
    expect(state().openingRemoveRequest).toBeNull();
  });
});
