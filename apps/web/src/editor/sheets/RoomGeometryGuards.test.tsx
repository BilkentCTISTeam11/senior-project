// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import type * as ApiClient from '../../api/client';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { ApiError, api } from '../../api/client';
import { useToastStore } from '../../components/ui/Toast';
import { useEditorStore } from '../editor.store';
import { RoomSheet } from './StyleSheets';
vi.mock('../../api/client', async (original) => ({
  ...(await original<typeof ApiClient>()),
  api: vi.fn(),
}));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  ceilingHeight: 3,
  floorPolygon: [
    [0, 0],
    [5, 0],
    [5, 5],
    [0, 5],
  ],
  openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: 1, height: 2, offset: 1 }],
  structures: [
    {
      id: 'column',
      kind: 'COLUMN',
      shape: 'RECT',
      x: 2,
      z: 2,
      width: 0.2,
      depth: 0.2,
      rotationY: 0,
    },
  ],
});
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let qc: QueryClient;
/** The openings tab also lists door/window products on mount; only the room calls follow the scripted queue. */
const roomCalls = () => vi.mocked(api).mock.calls.filter(([path]) => String(path).startsWith('/rooms/'));
function scriptRoomApi(...queue: (unknown | Error)[]) {
  vi.mocked(api).mockImplementation(async (path: string) => {
    if (!String(path).startsWith('/rooms/')) return { items: [], page: 1, pageSize: 40, total: 0 };
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return next as never;
  });
}
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
beforeEach(() => {
  vi.mocked(api).mockReset();
  useToastStore.setState({ toasts: [] });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  useEditorStore
    .getState()
    .load({
      designId: 'd',
      roomId: 'r',
      name: 'R',
      version: 1,
      room,
      scene: emptyScene('r'),
      products: [],
    });
  qc = new QueryClient();
  qc.setQueryData(['room', 'r'], { id: 'r', document: room, updatedAt: 'old' });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});
it.each(['openings', 'structures'] as const)(
  '%s sends the cached revision and keeps typed values on conflict for retry',
  async (tab) => {
    const fresh = { id: 'r', document: { ...room, ceilingHeight: 2.8 }, updatedAt: 'new' };
    scriptRoomApi(
      new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'raw English conflict' }),
      fresh,
      fresh,
    );
    act(() =>
      root.render(
        <QueryClientProvider client={qc}>
          <RoomSheet tab={tab} onClose={() => {}} />
        </QueryClientProvider>,
      ),
    );
    const input = host.querySelector<HTMLInputElement>('input[type="number"]')!;
    const value = tab === 'openings' ? '110' : '30';
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = () =>
      act(() =>
        host
          .querySelector('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
      );
    submit();
    await flush();
    expect(roomCalls()[0]![1]?.body).toMatchObject({ baseUpdatedAt: 'old' });
    expect(roomCalls()[1]![0]).toBe('/rooms/r');
    expect(host.textContent).toContain('apiErrors.ROOM_CHANGED');
    expect(host.textContent).not.toContain('raw English conflict');
    expect(input.value).toBe(value);
    expect(useEditorStore.getState().room!.ceilingHeight).toBe(2.8);
    submit();
    await flush();
    expect(roomCalls()[2]![1]?.body).toMatchObject({ baseUpdatedAt: 'new' });
  },
);

it.each(['kept', 'shrunk', 'overlap', 'removed'] as const)('draft Confirm 409: %s draft and finish cleanup', async (result) => {
  let id!: string;
  act(() => {
    id = useEditorStore.getState().addOpeningDraft(2, 'WINDOW')!;
    useEditorStore.getState().setOpeningFinish(id, { color: 'charcoal' });
    useEditorStore.getState().setOpeningFinish(id, { color: 'white' });
    useEditorStore.getState().undo();
  });
  const before = useEditorStore.getState();
  const draft = before.room!.openings.find((opening) => opening.id === id)!;
  const freshDocument = result === 'removed' ? { ...room, floorPolygon: [[0, 0], [5, 0], [0, 5]] as [number, number][] }
    : result === 'shrunk' ? { ...room, floorPolygon: [[0, 0], [1, 0], [1, 5], [0, 5]] as [number, number][] }
    : result === 'overlap' ? { ...room, openings: [...room.openings, { ...draft, id: 'other', offset: draft.offset + 0.2 }] } : room;
  scriptRoomApi(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' }), { id: 'r', document: freshDocument, updatedAt: 'new' });
  act(() => root.render(<QueryClientProvider client={qc}><RoomSheet tab="openings" onClose={() => {}} /></QueryClientProvider>));
  act(() => [...host.querySelectorAll('button')].find((button) => button.textContent === 'editor.openingDraftConfirm')!.click());
  await flush();
  const after = useEditorStore.getState();
  const kept = result === 'kept';
  expect(after.draftOpeningId).toBe(kept ? id : null);
  expect(after.room!.openings.some((opening) => opening.id === id)).toBe(kept);
  expect(host.textContent).toContain('apiErrors.ROOM_CHANGED');
  expect(useToastStore.getState().toasts.length > 0).toBe(!kept); // GENEL-08: said in a toast
  if (kept) expect(after.scene!.openings.some((finish) => finish.openingId === id)).toBe(true);
  else for (const scene of [after.scene!, ...after.past, ...after.future]) expect(scene.openings.some((finish) => finish.openingId === id)).toBe(false);
});

it.each(['openings', 'structures'] as const)('%s reload hint on refresh failure preserves entered values', async (tab) => {
  scriptRoomApi(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' }), Error('offline'));
  act(() => root.render(<QueryClientProvider client={qc}><RoomSheet tab={tab} onClose={() => {}} /></QueryClientProvider>));
  const input = host.querySelector<HTMLInputElement>('input[type="number"]')!;
  const value = tab === 'openings' ? '110' : '30';
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await flush();
  expect(input.value).toBe(value);
  expect(host.textContent).toContain('apiErrors.CONFLICT');
  expect(host.textContent).toContain('editor.conflictReloadHint');
  expect(host.textContent).not.toContain('apiErrors.ROOM_CHANGED');
});
it('structure validation details use the specific localized issue', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError({ statusCode: 400, code: 'STRUCTURE_INVALID', message: 'raw', details: [{ code: 'STRUCTURE_OUTSIDE', structureId: 'column' }] }));
  act(() => root.render(<QueryClientProvider client={qc}><RoomSheet tab="structures" onClose={() => {}} /></QueryClientProvider>));
  const input = host.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '30');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await flush();
  expect(host.textContent).toContain('editor.structures.errors.STRUCTURE_OUTSIDE');
  expect(host.textContent).not.toContain('apiErrors.STRUCTURE_INVALID');
});
it('keyboard focus selects an opening card; leaving the tab clears it', () => {
  act(() => root.render(<QueryClientProvider client={qc}><RoomSheet tab="openings" onClose={() => {}} /></QueryClientProvider>));
  act(() => host.querySelector('input')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
  expect(useEditorStore.getState().activeOpeningId).toBe('door');
  act(() => root.render(null));
  expect(useEditorStore.getState().activeOpeningId).toBeNull();
});
