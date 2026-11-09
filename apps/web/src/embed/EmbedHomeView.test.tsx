// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Link, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { useAuthStore } from '../auth/auth.store';
import { EmbedHomeView } from './EmbedHomeView';
import { resetEmbedForTests } from './host';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({ home: undefined as unknown, error: undefined as unknown, pending: false, levelIds: [] as string[], reject: false, props: [] as Array<Record<string, unknown>> }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
}));
vi.mock('../rooms/homes.api', () => ({
  useHome: () => ({ data: state.home, error: state.error, isPending: state.pending, refetch: vi.fn() }),
}));
vi.mock('../rooms/HomeDollhouse', () => ({
  default: (p: { levelId: string; selectedSpaceId: string | null; onSelect: (id: string) => void; home: unknown }) => {
    if (state.reject) throw new Error('chunk failed');
    state.levelIds.push(p.levelId);
    state.props.push(p as unknown as Record<string, unknown>);
    return <button data-testid="dollhouse" data-level={p.levelId} data-selected={p.selectedSpaceId ?? ''} onClick={() => p.onSelect('s1')}>room</button>;
  },
}));

const home = {
  id: 'h1', name: 'Home', updatedAt: 't', spaces: [], connections: [],
  levels: [{ id: 'l2', name: 'Up', sortOrder: 1 }, { id: 'l1', name: 'Ground', sortOrder: 0 }],
};
let root: Root;
const messages = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.map(([raw]) => JSON.parse(raw as string));
async function render(entry = '/embed/home/h1?v=2') {
  const router = createMemoryRouter([
    { path: '/embed/home/:id', element: <><EmbedHomeView /><Link to="/rooms">out</Link></> },
    { path: '/homes/:id', element: <div data-testid="web-home">web home</div> },
    { path: '*', element: <div>outside</div> },
  ], { initialEntries: [entry] });
  const container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => { root = createRoot(container); root.render(<RouterProvider router={router} />); });
  await act(async () => { await Promise.resolve(); });
  return { router, container };
}

const token = () => `h.${btoa(JSON.stringify({ sub: 'u1', email: 'u@test.local', role: 'USER', exp: Date.now() / 1000 + 600 }))}.s`;
beforeEach(() => { resetEmbedForTests(); useAuthStore.getState().setTokens({ accessToken: token() }); window.ReactNativeWebView = { postMessage: () => {} }; state.home = home; state.error = undefined; state.pending = false; state.levelIds = []; state.reject = false; state.props = []; });
afterEach(() => { act(() => root?.unmount()); delete window.ReactNativeWebView; resetEmbedForTests(); document.body.innerHTML = ''; });

it('renders the dollhouse, posts ready once and homeRoom/selected on a room tap, keeping it selected', async () => {
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { container } = await render();
  const house = () => container.querySelector<HTMLElement>('[data-testid="dollhouse"]')!;
  expect(house().dataset.selected).toBe('');
  expect(messages(postMessage)).toEqual([{ type: 'ready' }]);
  await act(async () => house().click());
  expect(messages(postMessage)).toContainEqual({ type: 'homeRoom/selected', spaceId: 's1' });
  expect(house().dataset.selected).toBe('s1');
});

it('shows level tabs sorted by sortOrder and switches the level passed to the dollhouse', async () => {
  const { container } = await render();
  const tabs = [...container.querySelectorAll('[role="tab"]')].map((b) => b.textContent);
  expect(tabs).toEqual(['Ground', 'Up']);
  await act(async () => { [...container.querySelectorAll<HTMLElement>('[role="tab"]')][1]!.click(); });
  expect(container.querySelector<HTMLElement>('[data-testid="dollhouse"]')!.dataset.level).toBe('l2');
});

it('back asks the host to close; other navigation is blocked and handed to the host', async () => {
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { router, container } = await render();
  act(() => { window.__keyifHostReceive?.({ type: 'host/back' }); });
  expect(messages(postMessage)).toContainEqual({ type: 'nav', path: '/' });
  await act(async () => { container.querySelector('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
  expect(router.state.location.pathname).toBe('/embed/home/h1');
  expect(messages(postMessage)).toContainEqual({ type: 'nav', path: '/rooms' });
});

it('shows loading, not-found and error states without the dollhouse', async () => {
  state.pending = true;
  let view = await render();
  expect(view.container.querySelector('[role="status"]')).not.toBeNull();
  act(() => root.unmount());
  state.pending = false; state.home = undefined; state.error = new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' });
  view = await render();
  expect(view.container.textContent).toContain('homes.notFound');
  expect(view.container.querySelector('[data-testid="dollhouse"]')).toBeNull();
  act(() => root.unmount());
  state.error = new ApiError({ statusCode: 500, code: 'X', message: 'x' });
  view = await render();
  expect(view.container.textContent).toContain('common.error');
  expect(view.container.textContent).toContain('common.retry');
});

it('a failing dollhouse shows the unavailable note instead of crashing', async () => {
  state.reject = true;
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { container } = await render();
  expect(container.querySelector('[data-testid="home-dollhouse-error"]')).not.toBeNull();
  spy.mockRestore();
});

it('waits for a principal, then posts nav /login when it drops; no GuestGate', async () => {
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  useAuthStore.getState().clear();
  const { container } = await render();
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  expect(container.querySelector('a[href*="login"]')).toBeNull();
  await act(async () => useAuthStore.getState().setTokens({ accessToken: token() }));
  expect(container.querySelector('[data-testid="dollhouse"]')).not.toBeNull();
  await act(async () => useAuthStore.getState().clear());
  expect(messages(postMessage)).toContainEqual({ type: 'nav', path: '/login' });
});

it('a 401 from the home query posts nav /login once', async () => {
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  state.home = undefined; state.error = new ApiError({ statusCode: 401, code: 'UNAUTHORIZED', message: 'x' });
  await render();
  expect(messages(postMessage).filter((m) => m.type === 'nav' && m.path === '/login')).toHaveLength(1);
});

it('outside an embed it redirects to the web home page', async () => {
  delete window.ReactNativeWebView;
  const { router, container } = await render();
  expect(router.state.location.pathname).toBe('/homes/h1');
  expect(container.querySelector('[data-testid="web-home"]')).not.toBeNull();
});

it('a home without levels shows the empty note, no retry', async () => {
  state.home = { ...home, levels: [] };
  const { container } = await render();
  expect(container.textContent).toContain('homes.dollhouse.empty');
  expect(container.textContent).not.toContain('common.retry');
});


// ---- P3-6g editor mode ----
const poly = [[0, 0], [6, 0], [6, 4], [0, 4]];
const sp = (id: string, levelId: string) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: poly, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] },
});
const stairHome = {
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: 't',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Up', elevation: 2.8, sortOrder: 1 }, { id: 'l3', name: 'Top', elevation: 5.6, sortOrder: 2 }],
  spaces: [sp('sa', 'l1'), sp('sb', 'l2'), sp('sc', 'l3')],
  connections: [
    { id: 'st1', kind: 'STAIR', openingAId: null, openingBId: null, params: {}, source: 'USER', spaceAId: 'sa', spaceBId: 'sb', stale: false },
    { id: 'door1', kind: 'DOOR', openingAId: null, openingBId: null, params: {}, source: 'USER', spaceAId: 'sa', spaceBId: 'sb', stale: false },
  ],
};
const params = { version: 2, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 1, riserCount: 14, treadDepth: 0.28 };
const draftMsg = (over: Record<string, unknown> = {}) => ({ type: 'homeStair/draft', rev: 1, connectionId: null, params, spaceAId: 'sa', spaceBId: 'sb', ...over });
const last = () => state.props[state.props.length - 1]!;
const lastHome = () => last().home as { connections: Array<{ id: string; params: unknown }> };

it('editor mode: no level tabs, no homeRoom/selected, draft appended, rev and focus passed, draftApplied posted', async () => {
  state.home = stairHome;
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { container } = await render('/embed/home/h1?v=2&editor=1');
  expect(container.querySelector('[role="tab"]')).toBeNull();
  expect(last().draft).toEqual({ rev: 0 });
  act(() => { window.__keyifHostReceive?.(draftMsg()); });
  expect(lastHome().connections.map((c) => c.id)).toEqual(['stair-draft', 'door1']); // the same pair already has st1: replaced
  expect(last().draft).toEqual({ rev: 1 });
  expect(last().focus).toMatchObject({ radius: expect.any(Number), target: expect.any(Object) });
  expect(last().levelId).toBe('l2');
  expect(messages(postMessage)).toContainEqual({ type: 'homeStair/draftApplied', rev: 1 });
  await act(async () => container.querySelector<HTMLElement>('[data-testid="dollhouse"]')!.click());
  expect(messages(postMessage).some((m) => m.type === 'homeRoom/selected')).toBe(false);
  // a newer rev replaces; an older one is ignored
  act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 3, params: { ...params, riserCount: 16 } })); });
  expect((lastHome().connections[0]!.params as { riserCount: number }).riserCount).toBe(16);
  act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 2 })); });
  expect(last().draft).toEqual({ rev: 3 });
});

it('editor mode: an existing STAIR connection is replaced; a non-stair id, unknown space or bad params are ignored', async () => {
  state.home = stairHome;
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  await render('/embed/home/h1?editor=1');
  act(() => { window.__keyifHostReceive?.(draftMsg({ connectionId: 'st1' })); });
  expect(lastHome().connections.map((c) => c.id)).toEqual(['st1', 'door1']);
  expect((lastHome().connections[0]!.params as { riserCount: number }).riserCount).toBe(14);
  const before = messages(postMessage).filter((m) => m.type === 'homeStair/draftApplied').length;
  for (const bad of [{ connectionId: 'door1' }, { connectionId: 'nope' }, { spaceAId: 'ghost' }, { spaceBId: 'ghost' }, { params: { ...params, extra: 1 } }, { params: { version: 2 } }, { params: 'x' }])
    act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 9, ...bad })); });
  expect(messages(postMessage).filter((m) => m.type === 'homeStair/draftApplied')).toHaveLength(before);
  // an invalid newer draft keeps the last valid one on screen and is never acknowledged
  expect(last().draft).toEqual({ rev: 1 });
  expect(lastHome().connections.map((c) => c.id)).toEqual(['st1', 'door1']);
  expect((lastHome().connections[0]!.params as { riserCount?: number }).riserCount).toBe(14);
});

it('editor mode: host/back resets the draft; outside editor mode a draft is ignored', async () => {
  state.home = stairHome;
  await render('/embed/home/h1?editor=1');
  act(() => { window.__keyifHostReceive?.(draftMsg()); });
  act(() => { window.__keyifHostReceive?.({ type: 'host/back' }); });
  expect(lastHome().connections.map((c) => c.id)).toEqual(['st1', 'door1']);
  expect(last().draft).toEqual({ rev: 0 });
  act(() => root.unmount());
  state.props = [];
  const { container } = await render('/embed/home/h1');
  act(() => { window.__keyifHostReceive?.(draftMsg()); });
  expect(last().draft).toBeUndefined();
  expect(lastHome().connections).toHaveLength(2);
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(3);
});

it('editor mode: a draft with equal spaces or a lower space that is not below the upper one is rejected', async () => {
  state.home = stairHome;
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  await render('/embed/home/h1?editor=1');
  const before = messages(postMessage).filter((m) => m.type === 'homeStair/draftApplied').length;
  for (const bad of [{ spaceAId: 'sa', spaceBId: 'sa' }, { spaceAId: 'sb', spaceBId: 'sa' }, { spaceAId: 'sc', spaceBId: 'sb' }])
    act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 5, ...bad })); });
  expect(messages(postMessage).filter((m) => m.type === 'homeStair/draftApplied')).toHaveLength(before);
  expect(lastHome().connections.map((c) => c.id)).toEqual(['st1', 'door1']);
  act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 6, spaceAId: 'sb', spaceBId: 'sc' })); });
  expect(lastHome().connections.map((c) => c.id)).toEqual(['st1', 'door1', 'stair-draft']);
});

it('editor mode: a new stair over a pair that already has a STAIR replaces it instead of appending', async () => {
  state.home = stairHome;
  await render('/embed/home/h1?editor=1');
  act(() => { window.__keyifHostReceive?.(draftMsg({ connectionId: null })); });
  expect(lastHome().connections.map((c) => c.id)).toEqual(['stair-draft', 'door1']);
  expect((lastHome().connections[0]!.params as { riserCount: number }).riserCount).toBe(14);
});
