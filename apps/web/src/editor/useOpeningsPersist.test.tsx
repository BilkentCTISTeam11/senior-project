// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument, type RoomOpening } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { allOpeningsOf, useOpeningRemovePersister, useOpeningsPersist } from './useOpeningsPersist';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string, options?: { name?: string }) => (options?.name ? `${key}:${options.name}` : key) }),
}));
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
