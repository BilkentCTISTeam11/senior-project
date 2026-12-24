// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, RoomDocumentSchema, SceneDocumentSchema, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type * as ReactI18next from 'react-i18next';
import type * as ApiClient from '../api/client';
import { api, ApiError } from '../api/client';
import { useAuthStore } from '../auth/auth.store';
import { useToastStore } from '../components/ui/Toast';
import { checkDesignVersion } from './conflict/versionCheck';
import { useEditorStore } from './editor.store';
import { EditorPage } from './EditorPage';
import { LeaveGuard } from './LeaveGuard';

/** GENEL-15: the editor against a small server with real version rules; "the other device" writes to it directly. */
vi.mock('../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('react-i18next', async (original) => {
  const t = (key: string, options?: Record<string, unknown>) => (options?.defaultValue === '' ? '' : [key, options?.name, options?.reason, options?.n].filter((v) => v !== undefined).join('|'));
  return { ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t, i18n: { language: 'tr' } }) };
});
vi.mock('./EditorShell', () => ({ EditorShell: ({ conflictNotice, saveError }: { conflictNotice?: ReactNode; saveError?: string }) => <main>{conflictNotice}<p id="save-error">{saveError}</p></main> }));
vi.mock('./useEditorDeepLink', () => ({ useEditorDeepLink: () => undefined }));
vi.mock('./usePlaceProduct', () => ({ useEditorIntents: () => ({ spotsAdded: 0, dismissSpots: () => undefined }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roomOf = (over: object = {}): RoomDocument =>
  RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.7, ...over });
const sceneOf = (floor: string): SceneDocument => ({ ...emptyScene('r'), floor: { key: floor } });
interface Design { id: string; roomId: string; name: string; version: number; scene: SceneDocument; itemCount: number; updatedAt: string }
let designs: Map<string, Design>;
let room: { id: string; document: RoomDocument; updatedAt: string };
let calls: { method: string; path: string; body?: { scene: SceneDocument; baseVersion: number; name?: string } }[];
/** Runs before the request is handled: throws a failure, or returns one to throw after the write (a lost answer). */
let intercept: (method: string, path: string) => Promise<unknown> | unknown;

const design = (id: string, over: Partial<Design> = {}): Design =>
  ({ id, roomId: 'r', name: 'Salon', version: 3, scene: sceneOf('floor/oak-light'), itemCount: 0, updatedAt: '2026-12-01T10:00:00.000Z', ...over });
/** The other device saves. */
const elsewhere = (id: string, floor: string) => {
  const d = designs.get(id)!;
  designs.set(id, { ...d, scene: sceneOf(floor), version: d.version + 1 });
};
const conflictError = (version: number) => new ApiError({ statusCode: 409, code: 'VERSION_CONFLICT', message: 'x', details: { currentVersion: version } });
const quota = () => new ApiError({ statusCode: 403, code: 'QUOTA_EXCEEDED', message: 'x' });
async function handle(path: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> {
  const method = init.method ?? 'GET';
  const body = init.body as { scene: SceneDocument; baseVersion: number; name?: string } | undefined;
  calls.push({ method, path, body });
  const lost = await intercept(method, path);
  const [, id, action] = /^\/designs\/([^/?]+)(?:\/(.*))?$/.exec(path) ?? [];
  if (path.startsWith('/designs?roomId=')) return [...designs.values()].map(({ scene: _scene, ...head }) => head);
  if (path === '/rooms/r') return room;
  if (path.endsWith('/bakes')) return { bakes: [], limits: null };
  const found = id ? designs.get(id) : undefined;
  if (!found) throw new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: path });
  if (method === 'POST' && action === 'duplicate') {
    const copy = { ...found, id: `${id}-copy`, name: `${found.name} (kopya)`, version: 1 };
    designs.set(copy.id, copy);
    return copy;
  }
  if (method === 'DELETE') return void designs.delete(found.id);
  if (method === 'PUT') {
    if (body!.baseVersion !== found.version) throw conflictError(found.version);
    const next = { ...found, scene: SceneDocumentSchema.parse(body!.scene), version: found.version + 1, name: body!.name ?? found.name };
    designs.set(found.id, next);
    if (lost) throw lost;
    return next;
  }
  if (!action) return found;
  throw new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: path });
}

const s = () => useEditorStore.getState();
let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;
let router: ReturnType<typeof createMemoryRouter>;
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const edit = (floor: string) => act(() => s().commit((scene) => ({ ...scene, floor: { key: floor } })));
const button = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const press = async (id: string) => {
  act(() => button(id)!.click());
  await settle();
};
const notice = () => host.querySelector('[data-testid="design-conflict"]');
const comeBack = async () => {
  await settle(1100);
  act(() => void window.dispatchEvent(new Event('focus')));
  await settle();
};
const sent = (method: string) => calls.filter((c) => c.method === method);
const toasts = () => useToastStore.getState().toasts.map((x) => x.message);
const open = async (path = '/editor/a') => {
  router = createMemoryRouter([
    { path: '/editor/:designId', element: <><EditorPage /><LeaveGuard /></> },
    { path: '*', element: <p>elsewhere</p> },
  ], { initialEntries: [path] });
  act(() => root.render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>));
  await settle(10);
  calls.length = 0;
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime('2026-12-24T09:00:00Z');
  designs = new Map([['a', design('a')], ['b', design('b', { name: 'Mutfak', version: 7, scene: sceneOf('floor/b') })]]);
  room = { id: 'r', document: roomOf(), updatedAt: '2026-12-01T09:00:00.000Z' };
  calls = [];
  intercept = () => undefined;
  vi.mocked(api).mockReset().mockImplementation(handle as never);
  useAuthStore.setState({ principal: { id: 'u', email: 'u@test.local', role: 'END_USER' } });
  useToastStore.setState({ toasts: [] });
  useEditorStore.setState({ designId: null, scene: null, sheet: null, dirty: false, aiPhase: 'idle', roomSavePending: false });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await open();
  expect(s()).toMatchObject({ designId: 'a', version: 3, dirty: false });
});
afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  host.remove();
  vi.useRealTimers();
});

describe('a save that meets a newer version', () => {
  beforeEach(async () => {
    edit('floor/mine');
    act(() => s().setName('Benim salon'));
    elsewhere('a', 'floor/theirs');
    await settle(10_000);
    expect(notice()).not.toBeNull();
  });

  it('shows the choice, and neither autosave nor a flush sends anything until it is made', async () => {
    expect(sent('PUT')).toHaveLength(1);
    expect(button('conflict-replace')).toBeNull();
    edit('floor/mine-2');
    await settle(60_000);
    let answer: string | null = null;
    await act(async () => { answer = await s().flushDesignSave!(); });
    expect(answer).toBe('editor.conflict');
    expect(sent('PUT')).toHaveLength(1);
    expect(s().scene!.floor.key).toBe('floor/mine-2');
    expect(designs.get('a')!.scene.floor.key).toBe('floor/theirs');
  });

  it('the copy holds the scene and name of this device, the other design stays, and the editor moves to the copy', async () => {
    await press('conflict-copy');
    await settle(10);
    expect(router.state.location.pathname).toBe('/editor/a-copy');
    expect(s()).toMatchObject({ designId: 'a-copy', dirty: false });
    expect(s().scene!.floor.key).toBe('floor/mine');
    expect(designs.get('a-copy')!.name).toContain('Benim salon');
    expect(designs.get('a')).toMatchObject({ version: 4, name: 'Salon', scene: { floor: { key: 'floor/theirs' } } });
    expect(notice()).toBeNull();
  });

  it('an edit made while the copy is being saved is on the copy too', async () => {
    let edited = false;
    intercept = (method, path) => {
      if (method !== 'PUT' || path !== '/designs/a-copy' || edited) return;
      edited = true;
      s().commit((scene) => ({ ...scene, floor: { key: 'floor/late' } }));
    };
    await press('conflict-copy');
    await settle(10);
    expect(designs.get('a-copy')!.scene.floor.key).toBe('floor/late');
    expect(s().scene!.floor.key).toBe('floor/late');
  });

  it('a copy that cannot be saved is deleted, the work stays and the reason is shown', async () => {
    intercept = (method, path) => {
      if (method === 'PUT' && path === '/designs/a-copy') throw new ApiError({ statusCode: 400, code: 'PLACEMENT_BLOCKED', message: 'x' });
    };
    await press('conflict-copy');
    expect(designs.has('a-copy')).toBe(false);
    expect(s()).toMatchObject({ designId: 'a', dirty: true, name: 'Benim salon' });
    expect(notice()!.textContent).toContain('editor.conflictNotice.copyFailed');
    expect(button('conflict-replace')).toBeNull();
    expect(button('conflict-copy')!.disabled).toBe(false);
  });

  it('a copy that can be neither saved nor deleted is named', async () => {
    intercept = (method, path) => {
      if (path === '/designs/a-copy' && method !== 'GET') throw new TypeError('Failed to fetch');
    };
    await press('conflict-copy');
    expect(notice()!.textContent).toContain('editor.conflictNotice.copyLeft|Salon (kopya)');
  });

  it('the other version is opened only after a second question, and then the work here is gone', async () => {
    await press('conflict-open');
    expect(notice()!.textContent).toContain('editor.conflictNotice.openAsk');
    expect(s().scene!.floor.key).toBe('floor/mine');
    await press('conflict-open-yes');
    expect(s()).toMatchObject({ version: 4, dirty: false, name: 'Salon', past: [] });
    expect(s().scene!.floor.key).toBe('floor/theirs');
    expect(notice()).toBeNull();
    // The design is an ordinary one again.
    edit('floor/next');
    await settle(10_000);
    expect(designs.get('a')).toMatchObject({ version: 5, scene: { floor: { key: 'floor/next' } } });
  });

  it('opening the other version keeps the work when it cannot be read', async () => {
    intercept = () => { throw new TypeError('Failed to fetch'); };
    await press('conflict-open');
    await press('conflict-open-yes');
    expect(s()).toMatchObject({ version: 3, dirty: true });
    expect(notice()!.textContent).toContain('common.error');
  });

  describe('the plan refuses the copy', () => {
    beforeEach(async () => {
      intercept = (method, path) => {
        if (method === 'POST' && path === '/designs/a/duplicate') throw quota();
      };
      await press('conflict-copy');
    });
    it('offers the replace, and asks with what is lost', async () => {
      expect(notice()!.textContent).toContain('editor.conflictNotice.copyRefused');
      await press('conflict-replace');
      expect(notice()!.textContent).toContain('editor.conflictNotice.replaceAsk');
      expect(designs.get('a')!.version).toBe(4);
      await press('conflict-replace-yes');
      expect(designs.get('a')).toMatchObject({ version: 5, name: 'Benim salon', scene: { floor: { key: 'floor/mine' } } });
      expect(s()).toMatchObject({ version: 5, dirty: false });
      expect(notice()).toBeNull();
    });
    it('a third save between the question and the answer is not overwritten', async () => {
      await press('conflict-replace');
      elsewhere('a', 'floor/third');
      await press('conflict-replace-yes');
      expect(designs.get('a')).toMatchObject({ version: 5, scene: { floor: { key: 'floor/third' } } });
      expect(button('conflict-copy')).not.toBeNull();
      expect(button('conflict-replace-yes')).toBeNull();
      expect(s().dirty).toBe(true);
    });
  });

  it('is about this design only: another design opens without it', async () => {
    await act(async () => void router.navigate('/editor/b'));
    await settle(10);
    act(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'editor.leaveGuard.leave')!.click());
    await settle(10);
    expect(s().designId).toBe('b');
    expect(notice()).toBeNull();
  });
});

describe('coming back to the tab', () => {
  it('nothing unsaved: the newer version is there, with a notice and no save', async () => {
    elsewhere('a', 'floor/theirs');
    await comeBack();
    expect(s()).toMatchObject({ version: 4, dirty: false });
    expect(s().scene!.floor.key).toBe('floor/theirs');
    expect(toasts()).toEqual(['editor.conflictNotice.designTaken']);
    await settle(30_000);
    expect(sent('PUT')).toHaveLength(0);
  });
  it('nothing new: two small reads, no scene, nothing changes', async () => {
    const { scene } = s();
    await comeBack();
    expect(calls.map((c) => c.path).sort()).toEqual(['/designs?roomId=r', '/rooms/r']);
    expect(s().scene).toBe(scene);
    expect(toasts()).toEqual([]);
  });
  it('focus, visibility and online together ask once', async () => {
    await settle(1100);
    act(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    await settle();
    expect(calls).toHaveLength(2);
  });
  it('unsaved work: the conflict shows at once and nothing is loaded', async () => {
    edit('floor/mine');
    elsewhere('a', 'floor/theirs');
    await comeBack();
    expect(notice()).not.toBeNull();
    expect(s().scene!.floor.key).toBe('floor/mine');
  });
  it.each([
    ['a drag', { dragging: true }, { dragging: false }],
    ['an AI request', { aiPhase: 'pending' as const }, { aiPhase: 'idle' as const }],
    ['a room save', { roomSavePending: true }, { roomSavePending: false }],
  ])('%s holds the check back; it runs when that is over', async (_name, busy, idle) => {
    elsewhere('a', 'floor/theirs');
    act(() => useEditorStore.setState(busy));
    await comeBack();
    expect(calls).toHaveLength(0);
    act(() => useEditorStore.setState(idle));
    await settle();
    expect(s().version).toBe(4);
  });
  it('a drag that began while the answer was on its way is not disturbed', async () => {
    elsewhere('a', 'floor/theirs');
    intercept = () => { useEditorStore.setState({ dragging: true }); };
    await comeBack();
    expect(s().version).toBe(3);
    intercept = () => undefined;
    act(() => useEditorStore.setState({ dragging: false }));
    await settle();
    expect(s().version).toBe(4);
  });
  it('a late answer never lands in another design', async () => {
    elsewhere('a', 'floor/theirs');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    intercept = (_method, path) => (path === '/designs?roomId=r' ? gate : undefined);
    await comeBack();
    await act(async () => void router.navigate('/editor/b'));
    await settle(10);
    const { scene } = s();
    release();
    await settle(10);
    expect(s()).toMatchObject({ designId: 'b', version: 7, dirty: false });
    expect(s().scene).toBe(scene);
    expect(toasts()).toEqual([]);
  });
  it('an edit made while the newer version was being read is not thrown away', async () => {
    elsewhere('a', 'floor/theirs');
    intercept = (_method, path) => {
      if (path === '/designs/a') s().commit((scene) => ({ ...scene, floor: { key: 'floor/mine' } }));
    };
    await comeBack();
    expect(s().scene!.floor.key).toBe('floor/mine');
    expect(notice()).not.toBeNull();
  });
  it('offline: nothing happens, and the next return asks again', async () => {
    elsewhere('a', 'floor/theirs');
    intercept = () => { throw new TypeError('Failed to fetch'); };
    await comeBack();
    expect(s().version).toBe(3);
    intercept = () => undefined;
    await comeBack();
    expect(s().version).toBe(4);
  });
  it('a panel refused for the version can ask for the check', async () => {
    edit('floor/mine');
    elsewhere('a', 'floor/theirs');
    act(() => void checkDesignVersion());
    await settle();
    expect(notice()).not.toBeNull();
  });
});

describe('only the room changed', () => {
  beforeEach(() => {
    room = { ...room, document: roomOf({ ceilingHeight: 3.1 }), updatedAt: '2026-12-24T09:00:00.000Z' };
  });
  it('nothing unsaved: the room is taken and the design does not count as changed', async () => {
    await comeBack();
    expect(s().room!.ceilingHeight).toBe(3.1);
    expect(s().dirty).toBe(false);
    await settle(30_000);
    expect(sent('PUT')).toHaveLength(0);
  });
  it('unsaved work stays and is fitted to the new room', async () => {
    edit('floor/mine');
    await comeBack();
    expect(s().room!.ceilingHeight).toBe(3.1);
    expect(s().scene!.floor.key).toBe('floor/mine');
    expect(notice()).toBeNull();
    expect(toasts()).toEqual(['editor.conflictNotice.roomTaken']);
  });
  it('a room that was only renamed changes nothing here', async () => {
    room = { ...room, document: roomOf() };
    const before = s().loadSeq;
    await comeBack();
    expect(s().loadSeq).toBe(before);
    expect(toasts()).toEqual([]);
    expect(qc.getQueryData<{ updatedAt: string }>(['room', 'r'])!.updatedAt).toBe(room.updatedAt);
  });
});

describe('a save whose answer was lost', () => {
  it('is recognised as our own: the version is taken and the later edit is saved', async () => {
    intercept = (method) => (method === 'PUT' ? new TypeError('Failed to fetch') : undefined);
    edit('floor/mine');
    await settle(10_000);
    expect(designs.get('a')!.version).toBe(4);
    expect(s()).toMatchObject({ version: 3, dirty: true });
    intercept = () => undefined;
    edit('floor/mine-2');
    await settle(10_000);
    expect(notice()).toBeNull();
    expect(designs.get('a')).toMatchObject({ version: 5, scene: { floor: { key: 'floor/mine-2' } } });
    expect(s()).toMatchObject({ version: 5, dirty: false });
  });
  it('is not mistaken for another device’s save of the same number', async () => {
    intercept = (method) => { if (method === 'PUT') throw new TypeError('Failed to fetch'); };
    edit('floor/mine');
    await settle(10_000);
    intercept = () => undefined;
    elsewhere('a', 'floor/theirs');
    edit('floor/mine-2');
    await settle(10_000);
    expect(notice()).not.toBeNull();
    expect(designs.get('a')!.scene.floor.key).toBe('floor/theirs');
  });
});

it('a room save of this editor that moved the version while a save was on its way is no conflict', async () => {
  intercept = (method, path) => {
    if (method !== 'PUT' || path !== '/designs/a' || designs.get('a')!.version !== 3) return;
    elsewhere('a', 'floor/rails-moved');
    s().adoptDesignVersion(4);
  };
  edit('floor/mine');
  await settle(10_000);
  expect(notice()).toBeNull();
  expect(designs.get('a')).toMatchObject({ version: 5, scene: { floor: { key: 'floor/mine' } } });
});

describe('undo to the saved design', () => {
  it('sends nothing and does not warn', async () => {
    edit('floor/mine');
    act(() => s().undo());
    await settle(60_000);
    expect(sent('PUT')).toHaveLength(0);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });
});

describe('leaving with unsaved work', () => {
  const leave = async () => {
    await act(async () => void router.navigate('/rooms'));
    await settle(10);
  };
  it('a clean design leaves without a request', async () => {
    await leave();
    expect(router.state.location.pathname).toBe('/rooms');
    expect(sent('PUT')).toHaveLength(0);
  });
  it('a link inside the app saves first and then leaves', async () => {
    edit('floor/mine');
    await leave();
    expect(router.state.location.pathname).toBe('/rooms');
    expect(designs.get('a')!.scene.floor.key).toBe('floor/mine');
  });
  it('a failed save asks: stay keeps everything, leave goes', async () => {
    edit('floor/mine');
    intercept = (method) => { if (method === 'PUT') throw quota(); };
    await leave();
    expect(router.state.location.pathname).toBe('/editor/a');
    const dialog = () => host.querySelector('[role="alertdialog"]');
    expect(dialog()).not.toBeNull();
    act(() => dialog()!.querySelectorAll('button')[0]!.click());
    expect(dialog()).toBeNull();
    expect(s().dirty).toBe(true);
    await leave();
    act(() => dialog()!.querySelectorAll('button')[1]!.click());
    await settle(10);
    expect(router.state.location.pathname).toBe('/rooms');
  });
  it('a save without an answer does not hold the page for ever', async () => {
    edit('floor/mine');
    intercept = (method) => (method === 'PUT' ? new Promise(() => undefined) : undefined);
    await leave();
    await settle(5000);
    expect(host.querySelector('[role="alertdialog"]')!.textContent).toContain('editor.leaveGuard.noAnswer');
  });
  it('a session that ended may go to the sign-in page', async () => {
    edit('floor/mine');
    act(() => useAuthStore.setState({ principal: null }));
    await leave();
    expect(router.state.location.pathname).toBe('/rooms');
  });
  it('the page goes to the background: unsaved work is saved at once', async () => {
    edit('floor/mine');
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    state.mockRestore();
    expect(designs.get('a')!.scene.floor.key).toBe('floor/mine');
  });
});

it('a design opened from the page cache after a while is checked', async () => {
  await act(async () => void router.navigate('/editor/b'));
  await settle(10);
  elsewhere('a', 'floor/theirs');
  await settle(20_000);
  await act(async () => void router.navigate('/editor/a'));
  await settle(20);
  expect(s()).toMatchObject({ designId: 'a', version: 4 });
  expect(s().scene!.floor.key).toBe('floor/theirs');
});
