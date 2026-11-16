// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Link, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { useAuthStore } from '../auth/auth.store';
import { EmbedHomeView } from './EmbedHomeView';
import { spaceFocus, stairFocus } from '@keyif/scene-engine';
import { resetEmbedForTests } from './host';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({ home: undefined as unknown, error: undefined as unknown, pending: false, levelIds: [] as string[], reject: false, props: [] as Array<Record<string, unknown>>, overviewProps: [] as Array<Record<string, unknown>>, refetch: undefined as unknown as ReturnType<typeof vi.fn>, contents: undefined as unknown, contentsAsks: [] as Array<{ homeId: string | undefined; levelId: string | null | undefined; enabled: boolean | undefined }> }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
}));
vi.mock('../rooms/homes.api', () => ({
  useHome: () => ({ data: state.home, error: state.error, isPending: state.pending, refetch: state.refetch }),
  // P3-3e-3 S3: the furniture-boxes query is recorded, not run (this page has no QueryClient here); the data is `state.contents`.
  useHomeContents: (homeId: string | undefined, levelId: string | null | undefined, enabled?: boolean) => {
    state.contentsAsks.push({ homeId, levelId, enabled });
    return { data: enabled && levelId ? state.contents : undefined };
  },
}));
vi.mock('../rooms/HomeDollhouse', () => ({
  default: (p: { levelId: string; selectedSpaceId: string | null; onSelect: (id: string) => void; home: unknown }) => {
    if (state.reject) throw new Error('chunk failed');
    state.levelIds.push(p.levelId);
    state.props.push(p as unknown as Record<string, unknown>);
    return <button data-testid="dollhouse" data-level={p.levelId} data-selected={p.selectedSpaceId ?? ''} onClick={() => p.onSelect('s1')}>room</button>;
  },
}));

vi.mock('../rooms/HomeOverview', () => ({
  default: (p: { state: { stage: string; levelId: string | null; spaceId: string | null }; onStateChange: (s: unknown) => void; onDesign?: (id: string) => void; onMenu?: (id: string) => void; fill?: boolean }) => {
    state.overviewProps.push(p as unknown as Record<string, unknown>);
    return (
      <div data-testid="overview" data-stage={p.state.stage} data-level={p.state.levelId ?? ''} data-room={p.state.spaceId ?? ''} data-fill={String(!!p.fill)}>
        <button type="button" onClick={() => p.onStateChange({ stage: 'level', levelId: 'l2', spaceId: null })}>tap-level-l2</button>
        <button type="button" onClick={() => p.onStateChange({ stage: 'room', levelId: 'l1', spaceId: 'sa' })}>tap-room-sa</button>
        <button type="button" onClick={() => p.onDesign?.(p.state.spaceId!)}>design</button>
        <button type="button" onClick={() => p.onMenu?.(p.state.spaceId!)}>menu</button>
      </div>
    );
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
beforeEach(() => { resetEmbedForTests(); useAuthStore.getState().setTokens({ accessToken: token() }); window.ReactNativeWebView = { postMessage: () => {} }; state.home = home; state.error = undefined; state.pending = false; state.levelIds = []; state.reject = false; state.props = []; state.overviewProps = []; state.refetch = vi.fn(); state.contents = undefined; state.contentsAsks = []; });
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
  // P3-6p: the phone's room view opens the selected room (opt-in prop of the shared web component).
  expect(state.props.at(-1)!.openSelected).toBe(true);
  expect(state.props.at(-1)!.outerWalls).toBe('tall'); // like the web home page
  // A second tap on the open room closes it (and tells the host: homeRoom/cleared, see the tests below).
  await act(async () => house().click());
  expect(house().dataset.selected).toBe('');
});

it('a level change clears the room selection', async () => {
  const { container } = await render();
  const house = () => container.querySelector<HTMLElement>('[data-testid="dollhouse"]')!;
  await act(async () => house().click());
  expect(house().dataset.selected).toBe('s1');
  await act(async () => { [...container.querySelectorAll<HTMLElement>('[role="tab"]')][1]!.click(); });
  expect(house().dataset.selected).toBe('');
});

const cleared = { type: 'homeRoom/cleared' };
const deselect = { type: 'homeRoom/deselect' };
const receive = (raw: unknown) => act(async () => { window.__keyifHostReceive?.(raw); });

it('homeRoom/deselect from the host clears the room selection (walls close) and reports homeRoom/cleared exactly once', async () => {
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { container } = await render();
  const house = () => container.querySelector<HTMLElement>('[data-testid="dollhouse"]')!;
  await act(async () => house().click());
  expect(house().dataset.selected).toBe('s1');
  expect(messages(postMessage).filter((m) => m.type === 'homeRoom/cleared')).toEqual([]);
  await receive(deselect);
  expect(house().dataset.selected).toBe('');
  expect(state.props.at(-1)!.selectedSpaceId).toBeNull();
  expect(messages(postMessage).filter((m) => m.type === 'homeRoom/cleared')).toEqual([cleared]);
  // A second deselect (the selection is already gone) answers nothing: no echo loop with a host that reacts to the report.
  await receive(deselect);
  expect(messages(postMessage).filter((m) => m.type === 'homeRoom/cleared')).toEqual([cleared]);
  expect(messages(postMessage).filter((m) => m.type === 'homeRoom/selected')).toEqual([{ type: 'homeRoom/selected', spaceId: 's1' }]);
});

it('homeRoom/deselect with nothing selected does nothing', async () => {
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { container } = await render();
  await receive(deselect);
  await receive(JSON.stringify(deselect));
  expect(container.querySelector<HTMLElement>('[data-testid="dollhouse"]')!.dataset.selected).toBe('');
  expect(messages(postMessage)).toEqual([{ type: 'ready' }]);
});

it('a malformed homeRoom/deselect, and one that does not come through the host bridge, leaves the selection alone', async () => {
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { container } = await render();
  const house = () => container.querySelector<HTMLElement>('[data-testid="dollhouse"]')!;
  await act(async () => house().click());
  for (const bad of ['homeRoom/deselect', '{"type":"homeRoom/deselect"', { type: 'homeRoom/deselected' }, { type: 'HomeRoom/deselect' }, { type: 'homeRoom/deselect', pad: 'x'.repeat(33 * 1024) }, { type: 'homeRoom/cleared' }, null, 7]) await receive(bad);
  // In the native WebView the page never listens to window messages: a post from any origin (even a parent frame) is ignored.
  await act(async () => { window.dispatchEvent(new MessageEvent('message', { data: deselect, origin: 'https://evil.example', source: window.parent })); });
  expect(house().dataset.selected).toBe('s1');
  expect(messages(postMessage).filter((m) => m.type === 'homeRoom/cleared')).toEqual([]);
});

it('every clearing of the open room reports homeRoom/cleared once: a second tap and a level change, and the host reacts to none of them with a deselect', async () => {
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { container } = await render();
  const house = () => container.querySelector<HTMLElement>('[data-testid="dollhouse"]')!;
  const clearedCount = () => messages(postMessage).filter((m) => m.type === 'homeRoom/cleared').length;
  await act(async () => house().click());
  await act(async () => house().click());
  expect(house().dataset.selected).toBe('');
  expect(clearedCount()).toBe(1);
  await act(async () => house().click());
  await act(async () => { [...container.querySelectorAll<HTMLElement>('[role="tab"]')][1]!.click(); });
  expect(house().dataset.selected).toBe('');
  expect(clearedCount()).toBe(2);
  // Changing the level with nothing open reports nothing.
  await act(async () => { [...container.querySelectorAll<HTMLElement>('[role="tab"]')][0]!.click(); });
  expect(clearedCount()).toBe(2);
});

it('homeRoom/deselect does nothing in the editor, and leaves the overview stage alone', async () => {
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const editorView = await render('/embed/home/h1?editor=1');
  await receive(deselect);
  expect(messages(postMessage).some((m) => m.type === 'homeRoom/cleared')).toBe(false);
  await act(async () => { root.unmount(); });
  editorView.container.remove();
  state.home = stairHome;
  const { container } = await render();
  await click(container, 'tap-room-sa');
  await receive(deselect);
  expect(stageOf(container)).toBe('room:l1:sa');
  expect(messages(postMessage).some((m) => m.type === 'homeRoom/cleared')).toBe(false);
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
  expect(last().levelId).toBe('l1'); // the stair's lower level (P3-6h default)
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
  // Outside the editor a draft is ignored: the overview gets the fetched home as it is (the draft would have replaced st1).
  const { container } = await render('/embed/home/h1');
  act(() => { window.__keyifHostReceive?.(draftMsg()); });
  expect(state.props).toHaveLength(0);
  expect((state.overviewProps.at(-1)!.home as { connections: Array<{ id: string }> }).connections.map((c) => c.id)).toEqual(['st1', 'door1']);
  expect(container.querySelector('[data-testid="overview"]')).not.toBeNull();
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


// ---- P3-6h h3a: homeStair/view, highlight, "only this level" ----
const viewMsg = (over: Record<string, unknown> = {}) => ({ type: 'homeStair/view', levelId: 'l2', mode: 'upTo', focus: 'pair', ...over });
const send = (m: unknown) => act(() => { window.__keyifHostReceive?.(m); });
const target = (f: unknown) => (f as { target: { y: number } }).target.y;

it('editor mode defaults before any view: lower level, only, focus on the lower space, highlight from the draft', async () => {
  state.home = stairHome;
  await render('/embed/home/h1?editor=1');
  expect(last().levelMode).toBe('only');
  expect(last().highlightSpaceIds).toBeUndefined(); // no draft yet
  expect(last().focus).toBeUndefined();
  send(draftMsg());
  expect(last().levelMode).toBe('only');
  expect(last().levelId).toBe('l1');
  expect(last().focus).toEqual(spaceFocus(stairHome as never, 'sa'));
  expect(last().highlightSpaceIds).toEqual({ lower: 'sa', upper: 'sb' });
  // the highlight follows the draft's spaces
  send(draftMsg({ rev: 2, spaceAId: 'sb', spaceBId: 'sc' }));
  expect(last().highlightSpaceIds).toEqual({ lower: 'sb', upper: 'sc' });
  expect(last().levelId).toBe('l2');
});

it('editor mode: homeStair/view sets the level, the mode and the focus (lower, upper, pair)', async () => {
  state.home = stairHome;
  await render('/embed/home/h1?editor=1');
  send(draftMsg());
  send(viewMsg({ levelId: 'l2', mode: 'upTo', focus: 'upper' }));
  expect(last().levelId).toBe('l2');
  expect(last().levelMode).toBe('upTo');
  expect(last().focus).toEqual(spaceFocus(stairHome as never, 'sb'));
  send(viewMsg({ levelId: 'l1', mode: 'only', focus: 'pair' }));
  expect(last().levelId).toBe('l1');
  expect(last().levelMode).toBe('only');
  expect(last().focus).toEqual(stairFocus(stairHome as never, { spaceAId: 'sa', spaceBId: 'sb' }));
  send(viewMsg({ levelId: null, mode: 'only', focus: 'lower' }));
  expect(last().levelId).toBe('l1'); // null: the default (the stair's lower level)
  expect(target(last().focus)).toBe(target(spaceFocus(stairHome as never, 'sa')));
  expect(target(spaceFocus(stairHome as never, 'sa'))).not.toBe(target(spaceFocus(stairHome as never, 'sb')));
});

it('editor mode: a view for an unknown level is ignored whole; a view sent before the home loads is kept', async () => {
  state.home = stairHome;
  await render('/embed/home/h1?editor=1');
  send(draftMsg());
  send(viewMsg({ levelId: 'l3', mode: 'upTo', focus: 'upper' }));
  expect(last().levelId).toBe('l3');
  send(viewMsg({ levelId: 'ghost', mode: 'only', focus: 'lower' }));
  expect(last().levelId).toBe('l3');
  expect(last().levelMode).toBe('upTo');
  expect(last().focus).toEqual(spaceFocus(stairHome as never, 'sb'));
  // invalid shapes never reach the page
  send({ type: 'homeStair/view', levelId: 'l1', mode: 'all', focus: 'lower' });
  expect(last().levelId).toBe('l3');
});

it('editor mode: a view that arrives while the home is loading is applied once it is there; an unknown level then falls back to the default', async () => {
  state.pending = true; state.home = undefined;
  await render('/embed/home/h1?editor=1');
  send(viewMsg({ levelId: 'l3', mode: 'upTo', focus: 'upper' }));
  state.pending = false; state.home = stairHome;
  send(draftMsg()); // re-renders with the home loaded
  expect(last().levelId).toBe('l3');
  expect(last().levelMode).toBe('upTo');
  expect(last().focus).toEqual(spaceFocus(stairHome as never, 'sb'));
  act(() => root.unmount());
  state.pending = true; state.home = undefined; state.props = [];
  await render('/embed/home/h1?editor=1');
  send(viewMsg({ levelId: 'ghost', mode: 'upTo', focus: 'upper' }));
  state.pending = false; state.home = stairHome;
  send(draftMsg());
  expect(last().levelId).toBe('l1'); // not a level of this home: the stair's lower level
  expect(last().levelMode).toBe('upTo');
});

it('outside editor mode a homeStair/view is ignored', async () => {
  state.home = stairHome;
  const { container } = await render('/embed/home/h1');
  send(viewMsg({ levelId: 'l3', mode: 'only', focus: 'upper' }));
  expect(stageOf(container)).toBe('out::');
  expect(state.props).toHaveLength(0);
});

it('classic fallback (a home with no drawable room): "only this level" toggle, off by default, maps to levelMode', async () => {
  state.home = { ...stairHome, spaces: [], connections: [] };
  const { container } = await render('/embed/home/h1');
  const box = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(container.textContent).toContain('homes.embed.onlyThisLevel');
  expect(box().checked).toBe(false);
  expect(last().levelMode).toBe('upTo');
  await act(async () => box().click());
  expect(box().checked).toBe(true);
  expect(last().levelMode).toBe('only');
  // the level tabs keep working with it on
  await act(async () => { [...container.querySelectorAll<HTMLElement>('[role="tab"]')][1]!.click(); });
  expect(last().levelId).toBe('l2');
  expect(last().levelMode).toBe('only');
  await act(async () => box().click());
  expect(last().levelMode).toBe('upTo');
});

it('non-editor page: no toggle for a single level, none in editor mode', async () => {
  state.home = { ...stairHome, levels: [stairHome.levels[0]!], spaces: [stairHome.spaces[0]!], connections: [] };
  let view = await render('/embed/home/h1');
  expect(view.container.querySelector('input[type="checkbox"]')).toBeNull();
  act(() => root.unmount());
  state.home = stairHome;
  view = await render('/embed/home/h1?editor=1');
  expect(view.container.querySelector('input[type="checkbox"]')).toBeNull();
});

it('editor mode: the dollhouse camera azimuth goes to the host as homeStair/camera, throttled to about 100 ms; not in the plain page', async () => {
  state.home = stairHome;
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  await render('/embed/home/h1?editor=1');
  const camera = () => messages(postMessage).filter((m) => m.type === 'homeStair/camera');
  expect(state.props.at(-1)!.openSelected).toBe(false); // the stair editor preview opens nothing
  expect(state.props.at(-1)!.outerWalls).toBeUndefined(); // editor keeps the default
  const report = last().onCameraAzimuth as (a: number) => void;
  expect(report).toBeTypeOf('function');
  vi.useFakeTimers();
  try {
    report(1); report(2); report(3);
    expect(camera()).toEqual([{ type: 'homeStair/camera', azimuth: 1 }]);
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(camera()).toEqual([{ type: 'homeStair/camera', azimuth: 1 }, { type: 'homeStair/camera', azimuth: 3 }]);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(camera()).toHaveLength(2);
  } finally { vi.useRealTimers(); }
});

it('plain page: no camera reporting is wired up', async () => {
  await render('/embed/home/h1');
  expect(last().onCameraAzimuth).toBeUndefined();
});

it('editor mode: a draft whose homeUpdatedAt differs from the cached home refetches it, once per value', async () => {
  state.home = stairHome;
  await render('/embed/home/h1?editor=1');
  const cachedAt = (stairHome as { updatedAt: string }).updatedAt;
  // the same version as the cache: no refetch
  act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 1, homeUpdatedAt: cachedAt })); });
  expect(state.refetch).not.toHaveBeenCalled();
  // no version at all (older host): no refetch
  act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 2 })); });
  expect(state.refetch).not.toHaveBeenCalled();
  // a newer version: one refetch, and the same value again (further drafts) does not loop
  act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 3, homeUpdatedAt: '2099-01-01T00:00:00.000Z' })); });
  expect(state.refetch).toHaveBeenCalledTimes(1);
  act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 4, homeUpdatedAt: '2099-01-01T00:00:00.000Z' })); });
  act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 5, homeUpdatedAt: '2099-01-01T00:00:00.000Z' })); });
  expect(state.refetch).toHaveBeenCalledTimes(1);
  // a still newer value refetches again
  act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 6, homeUpdatedAt: '2099-02-01T00:00:00.000Z' })); });
  expect(state.refetch).toHaveBeenCalledTimes(2);
});

it('plain page: a homeUpdatedAt is ignored (drafts are editor-only)', async () => {
  state.home = stairHome;
  await render('/embed/home/h1');
  act(() => { window.__keyifHostReceive?.(draftMsg({ homeUpdatedAt: '2099-01-01T00:00:00.000Z' })); });
  expect(state.refetch).not.toHaveBeenCalled();
});

// ---- P3-6h: drag the draft stair in 3B, plan aligned to the walls ----
it('editor mode: the draft stair is draggable (new draft: stair-draft, edited stair: its id) and the drag posts homeStair/drag', async () => {
  state.home = stairHome;
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  await render('/embed/home/h1?editor=1');
  // Before a draft arrives there is nothing to drag.
  expect(last().dragStairId).toBeUndefined();
  expect(last().onStairDrag).toBeUndefined();
  act(() => { window.__keyifHostReceive?.(draftMsg()); });
  expect(last().dragStairId).toBe('stair-draft');
  const drag = last().onStairDrag as (p: [number, number], phase: string) => void;
  expect(drag).toBeTypeOf('function');
  const posted = () => messages(postMessage).filter((m) => m.type === 'homeStair/drag');
  drag([1.25, 2.5], 'start');
  drag([1.5, 2.75], 'move');
  drag([1.75, 3], 'end');
  drag([1.75, 3], 'cancel');
  expect(posted()).toEqual([
    { type: 'homeStair/drag', phase: 'start', point: [1.25, 2.5] },
    { type: 'homeStair/drag', phase: 'move', point: [1.5, 2.75] },
    { type: 'homeStair/drag', phase: 'end', point: [1.75, 3] },
    { type: 'homeStair/drag', phase: 'cancel', point: [1.75, 3] },
  ]);
  act(() => { window.__keyifHostReceive?.(draftMsg({ rev: 2, connectionId: 'st1' })); });
  expect(last().dragStairId).toBe('st1');
});

it('plain page (classic fallback): no stair drag is wired up', async () => {
  state.home = { ...stairHome, spaces: [], connections: [] };
  await render('/embed/home/h1');
  expect(last().dragStairId).toBeUndefined();
  expect(last().onStairDrag).toBeUndefined();
});

it('passes the wall-aligned view angle of the home to the dollhouse, to the overview (plain page) and to the editor dollhouse (0 for an axis-aligned home)', async () => {
  state.home = stairHome;
  await render('/embed/home/h1?editor=1');
  expect(last().viewAngle).toBe(0);
  act(() => root.unmount());
  const turned = (poly2: number[][]) => poly2.map(([x = 0, z = 0]) => [x * Math.cos(0.3) - z * Math.sin(0.3), x * Math.sin(0.3) + z * Math.cos(0.3)]);
  state.home = { ...stairHome, spaces: stairHome.spaces.map((s) => ({ ...s, room: { ...s.room, floorPolygon: turned(poly) } })) };
  await render('/embed/home/h1');
  expect(state.overviewProps.at(-1)!.viewAngle as number).toBeCloseTo(-0.3, 6);
});

// ---- P3-3e C8: the overview outside editor mode ----
const click = async (container: HTMLElement, label: string) => {
  const button = [...container.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === label)!;
  await act(async () => button.click());
};
const ov = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-testid="overview"]')!;
const stageOf = (container: HTMLElement) => `${ov(container).dataset.stage}:${ov(container).dataset.level}:${ov(container).dataset.room}`;

it('overview: a home with drawable rooms opens the overview (no level tabs, no classic dollhouse), stage from initialState, fill', async () => {
  state.home = stairHome;
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { container } = await render('/embed/home/h1?v=2');
  expect(stageOf(container)).toBe('out::');
  expect(ov(container).dataset.fill).toBe('true');
  expect(container.querySelector('[role="tab"]')).toBeNull();
  expect(container.querySelector('[data-testid="dollhouse"]')).toBeNull();
  expect(messages(postMessage)).toEqual([{ type: 'ready' }]);
});

it('overview: the embed draws no bar of its own around the overview (the overview has the navigation bar) and does not steal focus', async () => {
  state.home = stairHome;
  const { container } = await render('/embed/home/h1?v=2');
  for (const id of ['overview-bar', 'overview-back', 'overview-header', 'overview-levels']) expect(container.querySelector(`[data-testid="${id}"]`)).toBeNull();
  expect(state.overviewProps.at(-1)!.focusNav).toBeUndefined();
  expect(container.querySelector('[data-testid="embed-home-overview"] > div')?.className).toContain('flex-1'); // the overview fills the screen
});

it('overview: a one-room home opens on its room stage and Back there closes (nothing above the initial stage)', async () => {
  state.home = { ...stairHome, spaces: [sp('sa', 'l1')], levels: [stairHome.levels[0]!], connections: [] };
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { container } = await render();
  expect(stageOf(container)).toBe('room:l1:sa');
  act(() => { window.__keyifHostReceive?.({ type: 'host/back' }); });
  expect(messages(postMessage)).toContainEqual({ type: 'nav', path: '/' });
});

it('overview: Back goes one stage up and posts the page\'s own path; at the top stage it asks the host to close', async () => {
  state.home = stairHome;
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { router, container } = await render('/embed/home/h1?v=2');
  await click(container, 'tap-room-sa');
  expect(stageOf(container)).toBe('room:l1:sa');
  const navs = () => messages(postMessage).filter((m) => m.type === 'nav');
  act(() => { window.__keyifHostReceive?.({ type: 'host/back' }); });
  expect(stageOf(container)).toBe('level:l1:');
  expect(navs()).toEqual([{ type: 'nav', path: '/embed/home/h1?v=2' }]);
  act(() => { window.__keyifHostReceive?.({ type: 'host/back' }); });
  expect(stageOf(container)).toBe('out::');
  expect(navs()).toEqual([{ type: 'nav', path: '/embed/home/h1?v=2' }, { type: 'nav', path: '/embed/home/h1?v=2' }]);
  // At the top the host closes: `nav /` as before, and the stage stays.
  act(() => { window.__keyifHostReceive?.({ type: 'host/back' }); });
  expect(navs()).toHaveLength(3);
  expect(navs()[2]).toEqual({ type: 'nav', path: '/' });
  expect(stageOf(container)).toBe('out::');
  // The stage is component state: the router location never changed.
  expect(router.state.location.pathname + router.state.location.search).toBe('/embed/home/h1?v=2');
});

it('overview: Tasarla and the menu post homeRoom/selected with the action; taps change the stage only locally', async () => {
  state.home = stairHome;
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { container } = await render();
  await click(container, 'tap-room-sa');
  expect(messages(postMessage).some((m) => m.type === 'homeRoom/selected')).toBe(false);
  await click(container, 'design');
  await click(container, 'menu');
  expect(messages(postMessage).filter((m) => m.type === 'homeRoom/selected')).toEqual([
    { type: 'homeRoom/selected', spaceId: 'sa', action: 'design' },
    { type: 'homeRoom/selected', spaceId: 'sa', action: 'menu' },
  ]);
});

it('overview: a stale stage after a home refresh is repaired (unknown room falls back to its level or the default)', async () => {
  state.home = stairHome;
  const { container } = await render();
  await click(container, 'tap-room-sa');
  expect(stageOf(container)).toBe('room:l1:sa');
  state.home = { ...stairHome, updatedAt: 't2', spaces: stairHome.spaces.filter((x) => x.id !== 'sa') };
  await act(async () => { window.__keyifHostReceive?.({ type: 'host/back' }); });
  expect(['level:l1:', 'out::']).toContain(stageOf(container));
});

it('overview: editor mode keeps the classic dollhouse (no overview)', async () => {
  state.home = stairHome;
  const { container } = await render('/embed/home/h1?editor=1');
  expect(container.querySelector('[data-testid="overview"]')).toBeNull();
  expect(container.querySelector('[data-testid="dollhouse"]')).not.toBeNull();
});

it('overview: a home without a drawable room keeps the classic dollhouse and its level tabs', async () => {
  const { container } = await render();
  expect(container.querySelector('[data-testid="overview"]')).toBeNull();
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
});

it('overview: two Backs in the same tick climb two stages', async () => {
  state.home = stairHome;
  const postMessage = vi.fn(); window.ReactNativeWebView = { postMessage };
  const { container } = await render();
  await click(container, 'tap-room-sa');
  act(() => { window.__keyifHostReceive?.({ type: 'host/back' }); window.__keyifHostReceive?.({ type: 'host/back' }); });
  expect(stageOf(container)).toBe('out::');
  expect(messages(postMessage).filter((m) => m.type === 'nav').every((m) => m.path === '/embed/home/h1?v=2')).toBe(true);
});

// ---- P3-3e-3 S3: furniture boxes pass through ----
const boxesAnswer = { levelId: 'l1', truncated: 0, rooms: [{ spaceId: 'sa', objects: [] }] };
const asked = () => state.contentsAsks.filter((a) => a.enabled && a.levelId).map((a) => a.levelId);

it('boxes: the overview asks nothing outside, the chosen level in the level and room stages, and hands the answer to the overview untouched', async () => {
  state.home = stairHome;
  state.contents = boxesAnswer;
  const { container } = await render('/embed/home/h1?v=2');
  expect(stageOf(container)).toBe('out::');
  expect(asked()).toEqual([]);
  expect(state.overviewProps.at(-1)!.contents).toBeUndefined();
  await click(container, 'tap-room-sa'); // stage room, level l1
  expect(asked().every((id) => id === 'l1')).toBe(true);
  expect(asked().length).toBeGreaterThan(0);
  expect(state.overviewProps.at(-1)!.contents).toBe(boxesAnswer); // the very object: no copy, no rebuild downstream
  state.contentsAsks = [];
  await click(container, 'tap-level-l2');
  expect(asked().every((id) => id === 'l2')).toBe(true);
  expect(asked().length).toBeGreaterThan(0);
  expect(state.contentsAsks.every((a) => a.homeId === 'h1')).toBe(true);
});

it('boxes: the stair editor (editor=1) and the classic 3D (no drawable room) ask for and pass none', async () => {
  state.home = stairHome;
  state.contents = boxesAnswer;
  await render('/embed/home/h1?editor=1');
  expect(asked()).toEqual([]);
  expect(state.props.length).toBeGreaterThan(0);
  expect(state.props.every((p) => !('contents' in p))).toBe(true);
  await act(async () => { root.unmount(); });
  state.props = [];
  state.home = home; // no drawable room: the classic 3D, whose rooms are the overview's rooms
  await render();
  expect(state.props.length).toBeGreaterThan(0);
  expect(state.props.every((p) => !('contents' in p))).toBe(true);
  expect(asked()).toEqual([]);
});

it('P3-9: the phone overview asks for the low-detail exterior skin and hands it the home as fetched (its saved exterior travels in it)', async () => {
  state.home = stairHome;
  await render('/embed/home/h1');
  const props = state.overviewProps.at(-1)!;
  expect(props.lowDetail).toBe(true);
  expect(props.home).toBe(state.home);
  expect('exterior' in props).toBe(false); // no draft in the embed: the overview reads the home's own settings
});
