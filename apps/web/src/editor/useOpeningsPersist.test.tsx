// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument, type RoomOpening } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { ApiError } from '../api/client';
import { useOpeningMove } from './openingMove';
import { allOpeningsOf, useApplyOpeningProduct, useOpeningRemovePersister, useOpeningsPersist } from './useOpeningsPersist';
import type { EditorProduct } from './editor.api';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string, options?: { name?: string }) => (options?.name ? `${key}:${options.name}` : key) }),
}));
const apiGet = vi.fn();
vi.mock('../api/client', async (original) => ({ ...(await original<Record<string, unknown>>()), api: (...args: unknown[]) => apiGet(...args) }));
const mutateAsync = vi.fn();
vi.mock('../rooms/rooms.api', () => ({ useUpdateRoom: () => ({ mutateAsync, isPending: false }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const door: RoomOpening = { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' };
const window1: RoomOpening = { id: 'win', wallIndex: 1, type: 'WINDOW', width: 1, height: 1, sillHeight: 1, offset: 1, swing: 'NONE' };
const draft: RoomOpening = { id: 'draft', wallIndex: 2, type: 'WINDOW', width: 1, height: 1, sillHeight: 1, offset: 1, swing: 'NONE' };
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: [door, window1, draft],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};

/** The hook's result, handed out of the probe component (a ref-like holder, not a reassigned global). */
const holder: { api: ReturnType<typeof useOpeningsPersist> | null } = { api: null };
function Probe() {
  const api = useOpeningsPersist();
  useEffect(() => {
    holder.api = api;
  });
  return null;
}
function Remover() {
  useOpeningRemovePersister();
  return null;
}
async function mount(node: React.ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  return root;
}

beforeEach(() => {
  mutateAsync.mockReset();
  apiGet.mockReset();
  // The server answers with what it was sent, as the room PATCH does.
  mutateAsync.mockImplementation(async ({ input }: { input: { openings: RoomOpening[] } }) => ({
    updatedAt: 'now',
    document: { ...room, openings: input.openings },
  }));
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: emptyScene('r'), products: [] });
  useEditorStore.setState({ draftOpeningId: 'draft' });
});
afterEach(() => {
  holder.api = null;
  document.body.innerHTML = '';
});

it("a toolbar save ('keep') never sends the unconfirmed draft and keeps it as a local draft", async () => {
  await mount(<Probe />);
  const all = allOpeningsOf(useEditorStore.getState().room);
  await act(async () => {
    await holder.api!.persist(all.map((o) => (o.id === 'door' ? { ...o, swing: 'OUTWARD_LEFT' as const } : o)), vi.fn(), { draft: 'keep' });
  });
  const sent = mutateAsync.mock.calls[0]![0].input.openings as RoomOpening[];
  expect(sent.map((o) => o.id)).toEqual(['door', 'win']);
  const state = useEditorStore.getState();
  // The swing reached the store (setRoom), and the draft is still there and still a draft.
  expect(state.room!.openings.find((o) => o.id === 'door')!.swing).toBe('OUTWARD_LEFT');
  expect(state.room!.openings.map((o) => o.id)).toContain('draft');
  expect(state.draftOpeningId).toBe('draft');
});

it('the cards still send and confirm the draft', async () => {
  await mount(<Probe />);
  const confirm = vi.spyOn(useEditorStore.getState(), 'confirmOpeningDraft');
  await act(async () => {
    await holder.api!.persist(allOpeningsOf(useEditorStore.getState().room), vi.fn());
  });
  expect((mutateAsync.mock.calls[0]![0].input.openings as RoomOpening[]).map((o) => o.id)).toContain('draft');
  expect(confirm).toHaveBeenCalled();
});

it('takes the saved room when the draft went away while it was being saved (GENEL-08)', async () => {
  await mount(<Probe />);
  mutateAsync.mockImplementation(async ({ input }: { input: { openings: RoomOpening[] } }) => {
    useEditorStore.getState().cancelOpeningDraft(); // e.g. another room save took its wall
    return { updatedAt: 'now', document: { ...room, openings: input.openings.map((o) => (o.id === 'draft' ? { ...o, id: 'saved' } : o)) } };
  });
  await act(async () => {
    await holder.api!.persist(allOpeningsOf(useEditorStore.getState().room), vi.fn());
  });
  // Left out, the next door/window save would send the list without it and delete it on the server.
  expect(useEditorStore.getState().room!.openings.map((o) => o.id)).toEqual(['door', 'win', 'saved']);
});

it('without a room id it reports an error instead of success', async () => {
  await mount(<Probe />);
  useEditorStore.setState({ roomId: null });
  const onError = vi.fn();
  let ok = true;
  await act(async () => {
    ok = await holder.api!.persist([door], onError, { draft: 'keep' });
  });
  expect(ok).toBe(false);
  expect(onError).toHaveBeenCalledWith('common.error');
  expect(mutateAsync).not.toHaveBeenCalled();
});

it('a confirmed removal saves the room without the opening or the draft, announces it and focuses the menu', async () => {
  const menu = document.createElement('button');
  menu.setAttribute('data-editor-menu-trigger', '');
  document.body.append(menu);
  await mount(<Remover />);
  useEditorStore.getState().selectShell({ kind: 'opening', id: 'door' });
  useEditorStore.getState().askRemoveOpening('draft'); // the draft is never removed this way
  expect(useEditorStore.getState().openingDeleteTarget).toBeNull();
  useEditorStore.getState().askRemoveOpening('door');
  expect(useEditorStore.getState().openingDeleteTarget).toBe('door');
  expect(mutateAsync).not.toHaveBeenCalled(); // nothing happens before the confirmation
  await act(async () => {
    useEditorStore.getState().confirmRemoveOpening();
  });
  await act(async () => {});
  expect((mutateAsync.mock.calls[0]![0].input.openings as RoomOpening[]).map((o) => o.id)).toEqual(['win']);
  const state = useEditorStore.getState();
  expect(state.room!.openings.map((o) => o.id)).toEqual(['win', 'draft']);
  expect(state).toMatchObject({ selectedShell: null, openingRemoveRequest: null, shellActionError: null });
  expect(state.shellNotice).toMatchObject({ key: 'editor.shell.removed', name: 'editor.openingTypes.DOOR 1' });
  expect(document.activeElement).toBe(menu);
});

const answerWith = (designVersions: { id: string; version: number }[]) =>
  mutateAsync.mockImplementation(async ({ input }: { input: { openings: RoomOpening[] } }) => ({
    updatedAt: 'now',
    document: { ...room, openings: input.openings },
    designVersions,
  }));
const keepAll = () => allOpeningsOf(useEditorStore.getState().room).filter((o) => o.id !== 'draft');

it('adopts only the returned version when the design was clean and untouched (CV2-16d0b)', async () => {
  await mount(<Probe />);
  answerWith([{ id: 'd', version: 2 }]);
  const scene = useEditorStore.getState().scene;
  await act(async () => {
    await holder.api!.persist(keepAll(), vi.fn(), { draft: 'keep' });
  });
  expect(useEditorStore.getState().version).toBe(2);
  expect(useEditorStore.getState().scene).not.toBeNull();
  expect(scene).not.toBeNull();
});

it('GENEL-15: a version further on means another device saved in between: it is not adopted, so the next save is a conflict', async () => {
  await mount(<Probe />);
  answerWith([{ id: 'd', version: 3 }]);
  await act(async () => {
    await holder.api!.persist(keepAll(), vi.fn(), { draft: 'keep' });
  });
  expect(useEditorStore.getState()).toMatchObject({ version: 1, dirty: true });
});

it('an edit made while the PATCH is in flight survives on the new version', async () => {
  await mount(<Probe />);
  let edited: ReturnType<typeof useEditorStore.getState>['scene'] = null;
  mutateAsync.mockImplementation(async ({ input }: { input: { openings: RoomOpening[] } }) => {
    useEditorStore.setState((s) => ({ scene: { ...s.scene!, name: undefined, floor: { key: 'floor/in-flight' } }, dirty: true }));
    edited = useEditorStore.getState().scene;
    return { updatedAt: 'now', document: { ...room, openings: input.openings }, designVersions: [{ id: 'd', version: 2 }] };
  });
  await act(async () => {
    await holder.api!.persist(keepAll(), vi.fn(), { draft: 'keep' });
  });
  const state = useEditorStore.getState();
  expect(state).toMatchObject({ version: 2, dirty: true });
  expect(state.scene!.floor).toEqual(edited!.floor);
  expect(state.scene!.floor).toEqual({ key: 'floor/in-flight' });
});

it('GENEL-15: unsaved work takes the version too and stays unsaved: a window moved here is no conflict with oneself', async () => {
  await mount(<Probe />);
  useEditorStore.setState((s) => ({ scene: { ...s.scene!, floor: { key: 'floor/unsaved' } }, dirty: true }));
  answerWith([{ id: 'd', version: 2 }]);
  await act(async () => {
    await holder.api!.persist(keepAll(), vi.fn(), { draft: 'keep' });
  });
  expect(useEditorStore.getState()).toMatchObject({ version: 2, dirty: true, scene: { floor: { key: 'floor/unsaved' } } });
});

it('ignores a PATCH that did not rewrite the open design', async () => {
  await mount(<Probe />);
  answerWith([{ id: 'someone-else', version: 2 }]);
  await act(async () => {
    await holder.api!.persist(keepAll(), vi.fn(), { draft: 'keep' });
  });
  expect(useEditorStore.getState().version).toBe(1);
});

it('ROOM_DESIGNS_CHANGED keeps the draft door and does not reload the room', async () => {
  await mount(<Probe />);
  mutateAsync.mockRejectedValue(new ApiError({ statusCode: 409, code: 'ROOM_DESIGNS_CHANGED', message: 'x' }));
  const onError = vi.fn();
  let ok = true;
  await act(async () => {
    ok = await holder.api!.persist(allOpeningsOf(useEditorStore.getState().room), onError);
  });
  expect(ok).toBe(false);
  expect(onError).toHaveBeenCalledWith('apiErrors.ROOM_DESIGNS_CHANGED');
  expect(apiGet).not.toHaveBeenCalled();
  expect(useEditorStore.getState().draftOpeningId).toBe('draft');
  expect(useEditorStore.getState().room!.openings.map((o) => o.id)).toContain('draft');
});

// ───────────── CV2-19 C: useApplyOpeningProduct ─────────────
const applyHolder: { apply: ReturnType<typeof useApplyOpeningProduct> | null } = { apply: null };
function ApplyProbe() {
  const apply = useApplyOpeningProduct();
  useEffect(() => {
    applyHolder.apply = apply;
  });
  return null;
}
const DOOR_PRODUCT = { id: '00000000-0000-4000-8000-0000000000d1' } as EditorProduct;
const serverAnswer = (version = 2) => ({ design: { version, scene: emptyScene('r') }, room: { id: 'r', updatedAt: 'later', document: room } });

it('a default door (history: false) adds no undo entry and stays clean', async () => {
  await mount(<ApplyProbe />);
  apiGet.mockResolvedValue(serverAnswer());
  const steps = useEditorStore.getState().past.length;
  await act(async () => {
    await applyHolder.apply!({ openingId: 'door', product: DOOR_PRODUCT, patch: null, history: false });
  });
  const state = useEditorStore.getState();
  expect(state.past).toHaveLength(steps);
  expect(state.dirty).toBe(false);
  expect(state.version).toBe(2);
  expect(state.scene!.openings?.[0]?.productId).toBe(DOOR_PRODUCT.id);
});

it('writes nothing to the store when the editor moved to another design while the call ran (switch or unmount)', async () => {
  await mount(<ApplyProbe />);
  let answer!: (value: unknown) => void;
  apiGet.mockReturnValue(new Promise((done) => { answer = done; }));
  const pending = applyHolder.apply!({ openingId: 'door', product: DOOR_PRODUCT, patch: null, history: false });
  useEditorStore.getState().load({ designId: 'other', roomId: 'r2', name: 'O', version: 5, room, scene: emptyScene('r2'), products: [] });
  const before = useEditorStore.getState();
  await act(async () => {
    answer(serverAnswer(9));
    await pending;
  });
  const after = useEditorStore.getState();
  expect(after.designId).toBe('other');
  expect(after.version).toBe(5);
  expect(after.scene).toBe(before.scene);
  expect(after.room).toBe(before.room);
});

it.each(['saved', 'refused'] as const)('no door/window is picked up while an opening save or a product pick runs (%s)', async (answer) => {
  await mount(<><Probe /><ApplyProbe /></>);
  const saving = () => useOpeningMove.getState().saving;
  for (const [mock, start] of [
    [mutateAsync, () => holder.api!.persist(keepAll(), vi.fn(), { draft: 'keep' })],
    [apiGet, () => applyHolder.apply!({ openingId: 'door', product: null })],
  ] as const) {
    let done!: { resolve: (v: unknown) => void; reject: (e: unknown) => void };
    mock.mockReturnValue(new Promise((resolve, reject) => { done = { resolve, reject }; }));
    const running = Promise.resolve(start()).catch(() => {});
    expect(saving()).toBe(1);
    await act(async () => {
      if (answer === 'saved') done.resolve({ ...serverAnswer(), document: room, updatedAt: 'x' });
      else done.reject(new TypeError('Failed to fetch'));
      await running;
    });
    expect(saving()).toBe(0);
  }
});
