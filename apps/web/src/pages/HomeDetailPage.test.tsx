// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as HomesApi from '../rooms/homes.api';
import { HomeDetailPage } from './HomeDetailPage';

const state = vi.hoisted(() => ({
  dollhouseLoaded: false,
  home: undefined as unknown,
  error: undefined as unknown,
  pending: false,
  designsOk: true,
  designs: [] as { id: string; roomId: string; updatedAt: string; name?: string }[],
  renameHome: undefined as unknown,
  renameLevel: undefined as unknown,
  updateRoom: undefined as unknown,
  createDesign: undefined as unknown,
  refetch: undefined as unknown,
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
}));
vi.mock('../rooms/homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  useHome: () => ({ data: state.home, error: state.error, isError: Boolean(state.error), isPending: state.pending, refetch: state.refetch }),
  renameHome: (...args: unknown[]) => (state.renameHome as (...a: unknown[]) => unknown)(...args),
  renameHomeLevel: (...args: unknown[]) => (state.renameLevel as (...a: unknown[]) => unknown)(...args),
}));
vi.mock('../rooms/rooms.api', () => ({
  useDesigns: () => ({ data: state.designs, isSuccess: state.designsOk }),
  useCreateDesign: () => ({ mutateAsync: (input: unknown) => (state.createDesign as (i: unknown) => unknown)(input), isPending: false }),
  useUpdateRoom: () => ({ mutateAsync: (input: unknown) => (state.updateRoom as (i: unknown) => unknown)(input) }),
}));
vi.mock('../rooms/HomeDollhouse', () => {
  state.dollhouseLoaded = true;
  return {
    default: ({ levelId, levelMode, selectedSpaceId, onSelect, openSelected, contents }: { levelId: string; levelMode?: string; selectedSpaceId: string | null; onSelect: (id: string) => void; openSelected?: boolean; contents?: { levelId?: string } | null }) => (
      <div data-testid="dollhouse" data-open={String(!!openSelected)} data-level={levelId} data-mode={levelMode ?? ''} data-selected={selectedSpaceId ?? ''} data-contents={contents?.levelId ?? ''}>
        <button type="button" onClick={() => onSelect('s-b')}>pick-b</button>
      </div>
    ),
  };
});
vi.mock('../rooms/HomeOverview', () => ({
  default: ({ state, onStateChange, viewAngle, focusNav, contents }: { state: { stage: string; levelId: string | null; spaceId: string | null }; onStateChange: (s: unknown) => void; viewAngle?: number; focusNav?: boolean; contents?: { levelId?: string } | null }) => (
    <div data-testid="overview" data-stage={state.stage} data-level={state.levelId ?? ''} data-room={state.spaceId ?? ''} data-angle={String(viewAngle ?? '')} data-focus-nav={String(!!focusNav)} data-contents={contents?.levelId ?? ''}>
      {/* The navigation bar lives in HomeOverview (its own tests); these stand for its out, level-crumb and level buttons. */}
      <button type="button" onClick={() => onStateChange({ stage: 'out', levelId: null, spaceId: null })}>nav-out</button>
      <button type="button" onClick={() => onStateChange({ stage: 'level', levelId: 'l1', spaceId: null })}>nav-level-l1</button>
      <button type="button" onClick={() => onStateChange({ stage: 'level', levelId: 'l2', spaceId: null })}>tap-level-l2</button>
      <button type="button" onClick={() => onStateChange({ stage: 'room', levelId: 'l1', spaceId: 's-b' })}>tap-room-b</button>
    </div>
  ),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, levelId: string, name: string, extra: Record<string, unknown> = {}, invalid = false) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, ceilingHeight: 2.6, floorPolygon: invalid ? [] : square, invalid, openings: [], structureOpenings: [], structures: [] },
  ...extra,
});
const level = (id: string, name: string, sortOrder: number) => ({ id, name, elevation: sortOrder * 3, sortOrder });
const twoLevels = () => ({
  id: 'h1', name: 'My flat', customName: null, updatedAt: '2026-10-10T00:00:00Z',
  levels: [level('l1', 'Ground', 0), level('l2', 'First', 1)],
  spaces: [space('s-a', 'l1', 'Salon'), space('s-b', 'l1', 'Bad', { roomType: 'BATHROOM', x: 5 }), space('s-c', 'l2', 'Attic'), space('s-bad', 'l1', 'Broken', {}, true), space('s-free', 'l1', 'Floating', { placed: false })],
  connections: [{ id: 'c1', kind: 'DOOR', spaceAId: 's-a', spaceBId: 's-b', openingAId: null, openingBId: null, stale: false, params: null, source: 'CAPTURE' }],
});
const oneLevel = () => ({ ...twoLevels(), levels: [level('l1', 'Ground', 0)], spaces: [space('s-a', 'l1', 'Salon')], connections: [] });

/** The page opens on the overview; the older tests are about the plan and the classic 3D view, so they start on the Plan tab. */
async function render(search = '', { overview = false } = {}) {
  const router = createMemoryRouter(
    [
      { path: '/homes/:id', element: <HomeDetailPage /> },
      { path: '/editor/:id', element: <p>editor</p> },
      { path: '/plans', element: <p>plans</p> },
      { path: '/rooms', element: <p>rooms</p> },
    ],
    { initialEntries: [`/homes/h1${search}`] },
  );
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  const client = new QueryClient();
  await act(async () => { root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>); });
  if (!overview) await act(async () => { [...element.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.textContent === 'homes.dollhouse.tabPlan')?.click(); });
  return { element, router, client, done: () => { act(() => root.unmount()); element.remove(); } };
}
const click = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const key = async (el: Element, k: string) => { await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); };
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const room = (el: Element, id: string) => el.querySelector<SVGGElement>(`[data-space-id="${id}"]`);
const button = (el: Element, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text) || b.getAttribute('aria-label') === text);
const pointer = (el: Element, type: string, x: number, y: number, buttons = 1) => { el.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0, buttons })); };

beforeEach(() => {
  state.home = twoLevels(); state.error = undefined; state.pending = false; state.designsOk = true; state.designs = [];
  state.renameHome = vi.fn().mockResolvedValue({}); state.renameLevel = vi.fn().mockResolvedValue({});
  state.updateRoom = vi.fn().mockResolvedValue({}); state.createDesign = vi.fn().mockResolvedValue({ id: 'd-new' });
  state.refetch = vi.fn();
});

it('shows tabs only with two or more levels and switching changes the drawn rooms', async () => {
  const { element, done } = await render();
  expect(element.querySelector('h1')?.textContent).toBe('My flat');
  expect(element.textContent).toContain('homes.meta');
  const tabs = element.querySelectorAll('[role="tablist"][aria-label="homes.plan.levels"] [role="tab"]');
  expect(tabs).toHaveLength(2);
  expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
  expect(tabs[0]!.getAttribute('tabindex')).toBe('0');
  expect(tabs[1]!.getAttribute('tabindex')).toBe('-1');
  expect(tabs[0]!.getAttribute('aria-controls')).toBe(element.querySelector('[role="tabpanel"]')!.id);
  expect(room(element, 's-a')).toBeTruthy();
  expect(room(element, 's-c')).toBeNull();
  await key(tabs[0]!, 'ArrowRight');
  expect(element.querySelectorAll('[role="tablist"][aria-label="homes.plan.levels"] [role="tab"]')[1]!.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(element.querySelectorAll('[role="tablist"][aria-label="homes.plan.levels"] [role="tab"]')[1]);
  expect(room(element, 's-a')).toBeNull();
  expect(room(element, 's-c')).toBeTruthy();
  await key(element.querySelectorAll('[role="tablist"][aria-label="homes.plan.levels"] [role="tab"]')[1]!, 'Home');
  expect(room(element, 's-a')).toBeTruthy();
  await key(element.querySelectorAll('[role="tablist"][aria-label="homes.plan.levels"] [role="tab"]')[0]!, 'End');
  expect(room(element, 's-c')).toBeTruthy();
  done();
});

it('renders a one-level, one-space home without tabs', async () => {
  state.home = oneLevel();
  const { element, done } = await render();
  expect(element.querySelector('[role="tablist"][aria-label="homes.plan.levels"]')).toBeNull();
  expect(room(element, 's-a')).toBeTruthy();
  done();
});

it('draws valid rooms as labelled focusable buttons, skips invalid ones and tags unplaced ones', async () => {
  const { element, done } = await render();
  const salon = room(element, 's-a')!;
  expect(salon.getAttribute('role')).toBe('button');
  expect(salon.getAttribute('tabindex')).toBe('0');
  expect(salon.getAttribute('aria-label')).toBe('homes.roomLabel');
  expect(room(element, 's-bad')).toBeNull();
  expect(element.querySelector('[data-testid="home-plan"]')!.getAttribute('role')).toBe('group');
  expect(element.querySelector('[data-testid="home-plan-tag-s-free"]')?.textContent).toBe('homes.plan.notPlaced');
  expect(element.querySelector('[data-testid="home-plan-tag-s-a"]')).toBeNull();
  // The invalid room is in the list as a disabled row.
  const rows = [...element.querySelectorAll('[data-testid="home-room-list"] button')];
  expect(rows.find((b) => b.textContent?.includes('Broken'))?.hasAttribute('disabled')).toBe(true);
  done();
});

it('opens the panel with Enter and Space, and Escape closes it and returns focus to the room', async () => {
  const { element, done } = await render();
  const salon = room(element, 's-a')!;
  salon.focus();
  expect(element.querySelector('[data-testid="home-room-panel"]')!.textContent).toContain('homes.panel.empty');
  await key(salon, 'Enter');
  const panel = element.querySelector('[data-testid="home-room-panel"]')!;
  expect(panel.textContent).toContain('Salon');
  expect(panel.textContent).toContain('homes.openInEditor');
  expect(document.activeElement).toBe(panel);
  await key(panel, 'Escape');
  expect(panel.textContent).toContain('homes.panel.empty');
  expect(document.activeElement).toBe(salon);
  const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
  await act(async () => { room(element, 's-b')!.dispatchEvent(space); });
  expect(space.defaultPrevented).toBe(true);
  expect(element.querySelector('[data-testid="home-room-panel"]')!.textContent).toContain('Bad');
  done();
});

it('selects a room from the list and shows its door links', async () => {
  const { element, done } = await render();
  const row = [...element.querySelectorAll('[data-testid="home-room-list"] button')].find((b) => b.textContent?.includes('Salon'))!;
  expect(row.textContent).toContain('homes.doorLinks');
  await click(row);
  expect(element.querySelector('[data-testid="home-room-panel"]')!.textContent).toContain('Salon');
  done();
});

it('Editörde aç goes to the latest design and carries the place parameter', async () => {
  const placeId = '0192f0a1-7c3e-7000-8000-000000000000';
  state.designs = [{ id: 'd-old', roomId: 'room-s-a', updatedAt: '2026-01-01' }, { id: 'd-new', roomId: 'room-s-a', updatedAt: '2026-02-01' }, { id: 'd-x', roomId: 'other', updatedAt: '2026-03-01' }];
  const { element, router, done } = await render(`?place=${placeId}`);
  await click(room(element, 's-a'));
  await click(button(element, 'homes.openInEditor'));
  expect(router.state.location.pathname).toBe('/editor/d-new');
  expect(router.state.location.search).toBe(`?place=${placeId}`);
  done();
});

it('Editörde aç asks for a design name when the room has none, creates it and opens the editor', async () => {
  const { element, router, done } = await render();
  await click(room(element, 's-a'));
  await click(button(element, 'homes.openInEditor'));
  const dialog = element.querySelector('[role="dialog"]')!;
  const input = dialog.querySelector('input')!;
  expect(input.value).toBe('Salon');
  await type(input, 'My design');
  await click(button(dialog, 'common.save'));
  expect(state.createDesign).toHaveBeenCalledWith({ roomId: 'room-s-a', name: 'My design' });
  expect(router.state.location.pathname).toBe('/editor/d-new');
  done();
});

it('keeps the page and the design dialog when the design quota is full', async () => {
  state.createDesign = vi.fn().mockRejectedValue(new ApiError({ statusCode: 402, code: 'QUOTA_EXCEEDED', message: 'x' }));
  const { element, router, done } = await render();
  await click(room(element, 's-a'));
  await click(button(element, 'homes.openInEditor'));
  await type(element.querySelector<HTMLInputElement>('[role="dialog"] input')!, 'My design');
  await click(button(element.querySelector('[role="dialog"]')!, 'common.save'));
  expect(router.state.location.pathname).toBe('/homes/h1');
  expect(element.querySelector<HTMLInputElement>('[role="dialog"] input')!.value).toBe('My design');
  expect(element.querySelector('[role="dialog"] [role="alert"] a[href="/plans"]')).not.toBeNull();
  done();
});

it('renames the home and a level with the stale-guard timestamp, then invalidates', async () => {
  const { element, client, done } = await render();
  const spy = vi.spyOn(client, 'invalidateQueries');
  await click(button(element, 'homes.renameHome'));
  await type(element.querySelector<HTMLInputElement>('[role="dialog"] input')!, '  Villa ');
  await click(button(element.querySelector('[role="dialog"]')!, 'common.save'));
  expect(state.renameHome).toHaveBeenCalledWith('h1', 'Villa', '2026-10-10T00:00:00Z');
  expect(spy).toHaveBeenCalledWith({ queryKey: ['homes'] });
  expect(spy).toHaveBeenCalledWith({ queryKey: ['rooms'] });
  expect(element.querySelector('[role="dialog"]')).toBeNull();
  await click(button(element, 'homes.renameLevelNamed'));
  await type(element.querySelector<HTMLInputElement>('[role="dialog"] input')!, 'Basement');
  await click(button(element.querySelector('[role="dialog"]')!, 'common.save'));
  expect(state.renameLevel).toHaveBeenCalledWith('h1', 'l1', 'Basement', '2026-10-10T00:00:00Z');
  done();
});

it('a 409 HOME_CHANGED reloads the home and shows the changed message', async () => {
  state.renameHome = vi.fn().mockRejectedValue(new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'x' }));
  const { element, client, done } = await render();
  const spy = vi.spyOn(client, 'invalidateQueries');
  await click(button(element, 'homes.renameHome'));
  await click(button(element.querySelector('[role="dialog"]')!, 'common.save'));
  expect(spy).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
  expect(element.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe('homes.changed');
  done();
});

it('renames the selected room through the room update', async () => {
  const { element, done } = await render();
  await click(room(element, 's-a'));
  await click(button(element, 'homes.renameRoom'));
  await type(element.querySelector<HTMLInputElement>('[role="dialog"] input')!, 'Lounge');
  await click(button(element.querySelector('[role="dialog"]')!, 'common.save'));
  expect(state.updateRoom).toHaveBeenCalledWith({ id: 'room-s-a', input: { name: 'Lounge' } });
  done();
});

it('shows not found for 404 and 403, and an error with retry otherwise', async () => {
  state.home = undefined;
  for (const statusCode of [404, 403]) {
    state.error = new ApiError({ statusCode, code: 'NOT_FOUND', message: 'x' });
    const { element, done } = await render();
    expect(element.textContent).toContain('homes.notFound');
    done();
  }
  state.error = new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'x' });
  const { element, done } = await render();
  expect(element.textContent).not.toContain('homes.notFound');
  await click(button(element, 'common.retry'));
  expect(state.refetch).toHaveBeenCalled();
  done();
});

it('zoom buttons change the camera transform and reset restores it', async () => {
  const { element, done } = await render();
  const camera = () => element.querySelector('[data-testid="home-plan-camera"]')!.getAttribute('transform');
  const initial = camera();
  await click(button(element, 'homes.plan.zoomIn'));
  expect(camera()).not.toBe(initial);
  await click(button(element, 'homes.plan.reset'));
  expect(camera()).toBe(initial);
  await key(room(element, 's-a')!, '+');
  expect(camera()).not.toBe(initial);
  await key(room(element, 's-a')!, '0');
  expect(camera()).toBe(initial);
  for (let i = 0; i < 12; i++) await click(button(element, 'homes.plan.zoomIn'));
  expect(camera()).toContain('scale(4)');
  done();
});

it('ctrl-wheel zooms through a non-passive listener and a plain wheel does not', async () => {
  const { element, done } = await render();
  const svg = element.querySelector('[data-testid="home-plan"]')!;
  const camera = () => element.querySelector('[data-testid="home-plan-camera"]')!.getAttribute('transform');
  const initial = camera();
  const plain = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
  await act(async () => { svg.dispatchEvent(plain); });
  expect(plain.defaultPrevented).toBe(false);
  expect(camera()).toBe(initial);
  const ctrl = new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true });
  await act(async () => { svg.dispatchEvent(ctrl); });
  expect(ctrl.defaultPrevented).toBe(true);
  expect(camera()).not.toBe(initial);
  done();
});

it('a drag under 4 px still selects, a longer drag pans and does not select', async () => {
  const { element, done } = await render();
  const svg = element.querySelector('[data-testid="home-plan"]')!;
  const salon = room(element, 's-a')!;
  const camera = () => element.querySelector('[data-testid="home-plan-camera"]')!.getAttribute('transform');
  const initial = camera();
  await act(async () => { pointer(svg, 'pointerdown', 10, 10); pointer(svg, 'pointermove', 12, 11); pointer(svg, 'pointerup', 12, 11, 0); });
  await click(salon);
  expect(camera()).toBe(initial);
  expect(element.querySelector('[data-testid="home-room-panel"]')!.textContent).toContain('Salon');
  await key(element.querySelector('[data-testid="home-room-panel"]')!, 'Escape');
  await act(async () => { pointer(svg, 'pointerdown', 10, 10); pointer(svg, 'pointermove', 40, 30); pointer(svg, 'pointerup', 40, 30, 0); });
  expect(camera()).not.toBe(initial);
  await click(salon);
  expect(element.querySelector('[data-testid="home-room-panel"]')!.textContent).toContain('homes.panel.empty');
  done();
});

it('keeps the page and shows an inline retry banner when data is present and a refetch failed', async () => {
  state.error = new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'x' });
  const { element, done } = await render();
  expect(element.querySelector('h1')?.textContent).toBe('My flat');
  expect(room(element, 's-a')).toBeTruthy();
  await click(button(element, 'common.retry'));
  expect(state.refetch).toHaveBeenCalled();
  done();
});

it('does not open a room until the designs have loaded', async () => {
  state.designsOk = false;
  const { element, router, done } = await render();
  await click(room(element, 's-a'));
  const openButton = button(element, 'homes.openInEditor')!;
  expect(openButton.getAttribute('aria-disabled')).toBe('true');
  await click(openButton);
  expect(element.querySelector('[role="dialog"]')).toBeNull();
  expect(router.state.location.pathname).toBe('/homes/h1');
  done();
});

it('a drag whose button was released outside the plan ends on the next move', async () => {
  const { element, done } = await render();
  const svg = element.querySelector('[data-testid="home-plan"]')!;
  const camera = () => element.querySelector('[data-testid="home-plan-camera"]')!.getAttribute('transform');
  await act(async () => { pointer(svg, 'pointerdown', 10, 10); pointer(svg, 'pointermove', 40, 30); });
  const panned = camera();
  await act(async () => { pointer(svg, 'pointermove', 80, 80, 0); });
  expect(camera()).toBe(panned);
  done();
});

it('zoom buttons stay focusable at the limit (aria-disabled, not disabled)', async () => {
  const { element, done } = await render();
  for (let i = 0; i < 12; i++) await click(button(element, 'homes.plan.zoomIn'));
  const zoomIn = button(element, 'homes.plan.zoomIn')!;
  expect(zoomIn.getAttribute('aria-disabled')).toBe('true');
  expect(zoomIn.hasAttribute('disabled')).toBe(false);
  done();
});

it('returns focus to the trigger when a rename dialog is cancelled and clears a stale conflict message', async () => {
  state.renameHome = vi.fn().mockRejectedValue(new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'x' }));
  const { element, done } = await render();
  const trigger = button(element, 'homes.renameHome')!;
  trigger.focus();
  await click(trigger);
  await click(button(element.querySelector('[role="dialog"]')!, 'common.save'));
  await click(button(element.querySelector('[role="dialog"]')!, 'common.cancel'));
  expect(element.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(element.textContent).not.toContain('homes.changed');
  done();
});

it('loads the 3D view only when its tab is opened (the plan tab chosen first)', async () => {
  state.dollhouseLoaded = false;
  const view = await render();
  expect(view.element.querySelector('[data-testid="dollhouse"]')).toBeNull();
  expect(state.dollhouseLoaded).toBe(false);
  expect(room(view.element, 's-a')).not.toBeNull();
  const tabs = view.element.querySelector('[role="tablist"][aria-label="homes.dollhouse.views"]')!;
  expect(tabs.querySelector('[aria-selected="true"]')?.textContent).toBe('homes.dollhouse.tabPlan');
  await click(button(tabs, 'homes.dollhouse.tab3d'));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(state.dollhouseLoaded).toBe(true);
  expect(view.element.querySelector('[data-testid="dollhouse"]')).not.toBeNull();
  expect(room(view.element, 's-a')).toBeNull();
  await click(button(tabs, 'homes.dollhouse.tabPlan'));
  expect(view.element.querySelector('[data-testid="dollhouse"]')).toBeNull();
  expect(room(view.element, 's-a')).not.toBeNull();
  view.done();
});

it('shares the level tabs and the selection between the plan and the 3D view', async () => {
  const view = await render();
  await click(button(view.element, 'homes.dollhouse.tab3d'));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const box = () => view.element.querySelector('[data-testid="dollhouse"]')!;
  expect(box().getAttribute('data-level')).toBe('l1');
  await click(button(view.element, 'First'));
  expect(box().getAttribute('data-level')).toBe('l2');
  await click(button(view.element, 'Ground'));
  await click(button(view.element, 'pick-b'));
  expect(box().getAttribute('data-selected')).toBe('s-b');
  expect(box().getAttribute('data-open')).toBe('true'); // P3-6p: the selected room opens on the home page
  expect(view.element.querySelector('[data-testid="home-room-panel"]')?.textContent).toContain('Bad');
  await click(button(view.element, 'homes.dollhouse.tabPlan'));
  expect(room(view.element, 's-b')).not.toBeNull();
  expect(view.element.querySelector('[data-testid="home-room-panel"]')?.textContent).toContain('Bad');
  view.done();
});

it('E31: a level tab in 3D shows that level alone; "Tümü" (3D only) shows every level; the old "Sadece bu kat" switch is gone', async () => {
  const view = await render();
  const levelTabs = () => [...view.element.querySelectorAll('[role="tablist"]')].at(-1)!;
  expect([...levelTabs().querySelectorAll('[role="tab"]')].map((b) => b.textContent)).toEqual(['Ground', 'First']); // plan: no "Tümü"
  await click(button(view.element, 'homes.dollhouse.tab3d'));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const box = () => view.element.querySelector('[data-testid="dollhouse"]')!;
  expect(view.element.querySelector('[data-testid="home-only-level"]')).toBeNull();
  expect([...levelTabs().querySelectorAll('[role="tab"]')].map((b) => b.textContent)).toEqual(['Ground', 'First', 'homes.dollhouse.allLevels']);
  // Default: the chosen level alone.
  expect(box().getAttribute('data-level')).toBe('l1');
  expect(box().getAttribute('data-mode')).toBe('only');
  await click(button(view.element, 'First'));
  expect(box().getAttribute('data-level')).toBe('l2');
  expect(box().getAttribute('data-mode')).toBe('only'); // not the floor below with it
  // "Tümü": every level (the top level, with the ones below it).
  await click(button(view.element, 'homes.dollhouse.allLevels'));
  expect(box().getAttribute('data-level')).toBe('l2');
  expect(box().getAttribute('data-mode')).toBe('upTo');
  expect(button(view.element, 'homes.dollhouse.allLevels')!.getAttribute('aria-selected')).toBe('true');
  expect(button(view.element, 'First')!.getAttribute('aria-selected')).toBe('false');
  // The room list names the rooms of every level, and the "rename this level" button has no level to act on.
  const names = [...view.element.querySelectorAll('[data-testid="home-room-list"] li')].map((li) => li.textContent ?? '').join('|');
  for (const n of ['Salon', 'Bad', 'Attic']) expect(names).toContain(n);
  expect(view.element.querySelector('[aria-label^="homes.renameLevelNamed"]')).toBeNull();
  // Back to one level.
  await click(button(view.element, 'Ground'));
  expect(box().getAttribute('data-level')).toBe('l1');
  expect(box().getAttribute('data-mode')).toBe('only');
  expect(view.element.querySelector('[aria-label^="homes.renameLevelNamed"]')).not.toBeNull();
  // The plan keeps the level and has no "Tümü"; coming back to 3D after "Tümü" keeps "Tümü".
  await click(button(view.element, 'homes.dollhouse.allLevels'));
  await click(button(view.element, 'homes.dollhouse.tabPlan'));
  expect([...levelTabs().querySelectorAll('[role="tab"]')].map((b) => b.textContent)).toEqual(['Ground', 'First']);
  expect(button(view.element, 'Ground')!.getAttribute('aria-selected')).toBe('true');
  await click(button(view.element, 'homes.dollhouse.tab3d'));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(box().getAttribute('data-mode')).toBe('upTo');
  view.done();
});

it('the stairs card counts HomeStair.warnings without the info notes: a floor mismatch alone is no warning, an overlap is one', async () => {
  const params21 = { ...stairParams, riserCount: 21, origin: [3.5, 1.5] }; // 4 m of rise over 21 risers, clear of the upper walls: no comfort warning
  const lowHall = (id: string) => (id === 's-a' ? { elevation: -1, kind: 'STAIR_HALL' } : {}); // a stair room, so only the floor mismatch is left
  const spaces = twoLevels().spaces.map((s) => ({ ...s, ...lowHall(s.id) }));
  state.home = { ...twoLevels(), spaces, connections: [stairRow('c-a', params21)] };
  let view = await render();
  const row = () => view.element.querySelector('[data-testid="stair-row-c-a"]')!;
  expect(row().textContent).toContain('homes.stairs.summary');
  expect(row().textContent).not.toContain('homes.stairs.warningCount');
  view.done();
  state.home = { ...twoLevels(), spaces, connections: [stairRow('c-a', params21), stairRow('c-b', params21)] };
  view = await render();
  expect(row().textContent).toContain('homes.stairs.warningCount'); // STAIR_OVERLAP counts
  view.done();
});

it('opens the panel for a room selected in 3D on a lower level than the tab', async () => {
  const view = await render();
  await click(button(view.element, 'homes.dollhouse.tab3d'));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  await click(button(view.element, 'First'));
  await click(button(view.element, 'pick-b'));
  expect(view.element.querySelector('[data-testid="home-room-panel"]')?.textContent).toContain('Bad');
  view.done();
});

const stairRow = (id: string, params: unknown, a = 's-a', b = 's-c') => ({ id, kind: 'STAIR', spaceAId: a, spaceBId: b, openingAId: null, openingBId: null, stale: false, params, source: 'USER' });
const stairParams = { version: 1, type: 'STRAIGHT', origin: [1, 1], direction: 0, width: 0.9, riserCount: 17, treadDepth: 0.27 };

it('the stairs card lists rows with type, count and width; a stair without params offers Ölçüleri gir', async () => {
  state.home = { ...twoLevels(), connections: [stairRow('c-b', null, 's-b', 's-c'), stairRow('c-a', stairParams)] };
  const view = await render();
  const card = view.element.querySelector('[data-testid="home-stairs"]')!;
  expect(card.textContent).toContain('homes.stairs.heading');
  const rows = [...card.querySelectorAll('li')];
  expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(['stair-row-c-a', 'stair-row-c-b']); // stable order
  expect(rows[0]!.textContent).toContain('homes.stairs.rowTitle');
  expect(rows[0]!.textContent).toContain('homes.stairs.type.STRAIGHT');
  expect(rows[0]!.textContent).toContain('homes.stairs.summary');
  expect(rows[1]!.textContent).toContain('homes.stairs.noParams');
  expect(rows[1]!.textContent).toContain('homes.stairs.enterParams');
  view.done();
});

it('the stairs card is hidden for a one-level home without stairs, and Merdiven ekle is disabled with a reason when only one level has placed rooms', async () => {
  state.home = oneLevel();
  let view = await render();
  expect(view.element.querySelector('[data-testid="home-stairs"]')).toBeNull();
  view.done();
  const h = twoLevels();
  state.home = { ...h, spaces: h.spaces.map((s) => (s.levelId === 'l2' ? { ...s, placed: false } : s)) };
  view = await render();
  const add = view.element.querySelector<HTMLButtonElement>('[data-testid="stair-add"]')!;
  expect(add.disabled).toBe(true);
  expect(view.element.querySelector('[data-testid="stair-add-reason"]')!.textContent).toBe('homes.stairs.addNeedsLevels');
  expect(add.getAttribute('aria-describedby')).toBe('home-stairs-reason');
  view.done();
});

it('Merdiven ekle opens the editor, Escape closes it and returns focus to the button', async () => {
  const view = await render();
  const add = view.element.querySelector<HTMLButtonElement>('[data-testid="stair-add"]')!;
  expect(add.disabled).toBe(false);
  add.focus();
  await click(add);
  const dialog = view.element.ownerDocument.querySelector('[data-testid="stair-editor"]')!;
  expect(dialog).toBeTruthy();
  await act(async () => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  await act(async () => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  expect(document.querySelector('[data-testid="stair-editor"]')).toBeNull();
  expect(document.activeElement).toBe(add);
  view.done();
});

it('a row action opens the editor on that stair', async () => {
  state.home = { ...twoLevels(), connections: [stairRow('c-a', stairParams)] };
  const view = await render();
  await click(view.element.querySelector('[data-testid="stair-edit-c-a"]'));
  expect(document.querySelector('[data-testid="stair-editor"]')).toBeTruthy();
  expect(document.querySelector('[data-testid="stair-delete"]')).toBeTruthy();
  view.done();
});

// -- P3-3e: the overview tab ----------------------------------------------------------------------------------------------

const search = (router: { state: { location: { search: string } } }) => new URLSearchParams(router.state.location.search);
const overviewOf = (el: Element) => el.querySelector<HTMLElement>('[data-testid="overview"]');
const tabsOf = (el: Element) => [...el.querySelectorAll('[role="tablist"][aria-label="homes.dollhouse.views"] [role="tab"]')];

it('opens on the overview, the first tab, when the home has rooms to draw: no side panel, no plan', async () => {
  const view = await render('', { overview: true });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const tabs = tabsOf(view.element);
  expect(tabs.map((tab) => tab.textContent)).toEqual(['homes.overview.tab', 'homes.dollhouse.tabPlan', 'homes.dollhouse.tab3d']);
  expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
  expect(overviewOf(view.element)?.getAttribute('data-stage')).toBe('out'); // two levels with rooms: starts outside
  expect(view.element.querySelector('[data-testid="home-room-panel"]')).toBeNull();
  expect(view.element.querySelector('[data-testid="home-plan"]')).toBeNull();
  expect(overviewOf(view.element)?.getAttribute('data-angle')).not.toBe('');
  // The plan and the classic 3D view are still one tab away, with their panel.
  await click(tabs[1]!);
  expect(room(view.element, 's-a')).not.toBeNull();
  expect(view.element.querySelector('[data-testid="home-room-panel"]')).not.toBeNull();
  expect(overviewOf(view.element)).toBeNull();
  view.done();
});

it('a home without a placed room has no overview tab and opens on the plan', async () => {
  state.home = { ...twoLevels(), spaces: [space('s-free', 'l1', 'Floating', { placed: false })] };
  const view = await render('', { overview: true });
  expect(tabsOf(view.element).map((tab) => tab.textContent)).toEqual(['homes.dollhouse.tabPlan', 'homes.dollhouse.tab3d']);
  expect(tabsOf(view.element)[0]!.getAttribute('aria-selected')).toBe('true');
  view.done();
});

it('reads the stage from the URL: level, room (which names its level) and a stale id falls back to the start', async () => {
  const cases: [string, string, string, string][] = [
    ['?stage=level&level=l2', 'level', 'l2', ''],
    ['?stage=room&room=s-b', 'room', 'l1', 's-b'],
    ['?stage=room&room=s-bad', 'out', '', ''],
    ['?stage=level&level=gone', 'out', '', ''],
    ['?stage=nonsense', 'out', '', ''],
  ];
  for (const [query, stage, levelId, roomId] of cases) {
    const view = await render(query, { overview: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const box = overviewOf(view.element)!;
    expect([box.getAttribute('data-stage'), box.getAttribute('data-level'), box.getAttribute('data-room')]).toEqual([stage, levelId, roomId]);
    view.done();
  }
});

it('writes a stage change to the URL as a new history entry, keeps the other params and the router state', async () => {
  const view = await render('?place=p-1', { overview: true });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  await click(button(view.element, 'tap-level-l2'));
  expect(search(view.router).get('stage')).toBe('level');
  expect(search(view.router).get('level')).toBe('l2');
  expect(search(view.router).get('place')).toBe('p-1');
  expect(view.router.state.historyAction).toBe('PUSH');
  expect(overviewOf(view.element)?.getAttribute('data-level')).toBe('l2');
  // Browser back goes one stage up.
  await act(async () => { await view.router.navigate(-1); });
  expect(search(view.router).get('stage')).toBeNull();
  expect(overviewOf(view.element)?.getAttribute('data-stage')).toBe('out');
  view.done();
});

it('retest 6: the overview tab has the same room list under it (all levels), and a row opens that room\'s stage', async () => {
  const view = await render('', { overview: true });
  const lists = view.element.querySelector('[data-testid="overview-lists"]')!;
  expect(lists).not.toBeNull();
  const rows = [...lists.querySelectorAll<HTMLElement>('[data-testid="home-room-list"] button')];
  expect(rows.length).toBeGreaterThan(0);
  expect(overviewOf(view.element)).not.toBeNull();
  const salon = rows.find((b) => b.textContent?.includes('Salon'))!;
  await click(salon);
  expect(search(view.router).get('stage')).toBe('room');
  expect(search(view.router).get('room')).toBe('s-a');
  view.done();
});

it('the page draws no navigation bar of its own (HomeOverview has it): no back button, header or level list; a level change goes to the URL', async () => {
  const view = await render('', { overview: true });
  const bar = () => ['overview-bar', 'overview-back', 'overview-header', 'overview-levels'].map((id) => view.element.querySelector(`[data-testid="${id}"]`));
  expect(bar()).toEqual([null, null, null, null]);
  expect(view.element.querySelector('[data-testid="overview"]')?.getAttribute('data-focus-nav')).toBe('true'); // the bar takes the focus on a stage change
  await click(button(view.element, 'tap-level-l2'));
  expect(search(view.router).get('stage')).toBe('level');
  expect(search(view.router).get('level')).toBe('l2');
  expect(bar()).toEqual([null, null, null, null]);
  view.done();
});

it('going out from the bar of the overview (room -> level -> outside) is a history entry each, and a one-level home has nothing above its level', async () => {
  const view = await render('?stage=room&room=s-a', { overview: true });
  await click(button(view.element, 'nav-level-l1'));
  expect([search(view.router).get('stage'), search(view.router).get('level'), search(view.router).get('room')]).toEqual(['level', 'l1', null]);
  expect(view.router.state.historyAction).toBe('PUSH');
  await click(button(view.element, 'nav-out'));
  expect([search(view.router).get('stage'), search(view.router).get('level')]).toEqual(['out', null]);
  expect(view.router.state.historyAction).toBe('PUSH');
  view.done();
  // A one-level home starts on its level: the page's stage never goes above it, whatever the URL says.
  state.home = oneLevel();
  const one = await render('', { overview: true });
  expect(overviewOf(one.element)?.getAttribute('data-stage')).toBe('room'); // one room: the room stage
  one.done();
  const forced = await render('?stage=out', { overview: true });
  expect(overviewOf(forced.element)?.getAttribute('data-stage')).toBe('room');
  forced.done();
});

it('the room card shows the room, its latest design or "no design yet", and Tasarla opens the editor on the latest design', async () => {
  state.designs = [{ id: 'd-old', roomId: 'room-s-a', updatedAt: '2026-10-01T00:00:00Z', name: 'Old' }, { id: 'd-new', roomId: 'room-s-a', updatedAt: '2026-11-01T00:00:00Z', name: 'My design' }];
  const view = await render('?stage=room&room=s-a', { overview: true });
  const card = view.element.querySelector('[data-testid="overview-room-card"]')!;
  expect(card.querySelector('[data-testid="overview-room-name"]')?.textContent).toBe('Salon');
  expect(card.textContent).toContain('homes.area');
  expect(card.querySelector('[data-testid="overview-room-design"]')?.textContent).toBe('My design');
  expect(view.element.querySelector('[data-testid="home-room-panel"]')).toBeNull();
  await click(card.querySelector('[data-testid="overview-design"]'));
  expect(view.router.state.location.pathname).toBe('/editor/d-new');
  view.done();
});

it('Tasarla on a room without a design asks for the design name first, then creates it (and a full quota keeps the dialog)', async () => {
  const view = await render('?stage=room&room=s-a', { overview: true });
  expect(view.element.querySelector('[data-testid="overview-room-design"]')?.textContent).toBe('homes.overview.noDesign');
  await click(view.element.querySelector('[data-testid="overview-design"]'));
  const dialog = view.element.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector<HTMLInputElement>('input')!.value).toBe('Salon');
  await click(button(dialog, 'common.save'));
  expect(state.createDesign).toHaveBeenCalledWith({ roomId: 'room-s-a', name: 'Salon' });
  expect(view.router.state.location.pathname).toBe('/editor/d-new');
  view.done();
  state.createDesign = vi.fn().mockRejectedValue(new ApiError({ statusCode: 402, code: 'QUOTA_EXCEEDED', message: 'x' }));
  const second = await render('?stage=room&room=s-a', { overview: true });
  await click(second.element.querySelector('[data-testid="overview-design"]'));
  await click(button(second.element.querySelector('[role="dialog"]')!, 'common.save'));
  expect(second.router.state.location.pathname).toBe('/homes/h1');
  expect(second.element.querySelector('[role="dialog"] [role="alert"] a[href="/plans"]')).not.toBeNull();
  second.done();
});

it('does not open a room before the designs have loaded', async () => {
  state.designsOk = false;
  const view = await render('?stage=room&room=s-a', { overview: true });
  expect(view.element.querySelector('[data-testid="overview-room-design"]')?.textContent).toBe('');
  const design = view.element.querySelector('[data-testid="overview-design"]')!;
  expect(design.getAttribute('aria-disabled')).toBe('true');
  await click(design);
  expect(view.element.querySelector('[role="dialog"]')).toBeNull();
  view.done();
});

it('the strip lists the level\'s other rooms; a chip switches the room and replaces the history entry', async () => {
  const view = await render('?stage=room&room=s-a', { overview: true });
  const strip = view.element.querySelector('[data-testid="overview-strip"]')!;
  expect([...strip.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Bad']); // not the room itself, nor the invalid or unplaced ones
  await click(strip.querySelector('button'));
  expect([search(view.router).get('stage'), search(view.router).get('room')]).toEqual(['room', 's-b']);
  expect(view.router.state.historyAction).toBe('REPLACE');
  expect(view.element.querySelector('[data-testid="overview-room-name"]')?.textContent).toBe('Bad');
  expect(overviewOf(view.element)?.getAttribute('data-room')).toBe('s-b');
  // A tap on a room in the 3D view does the same (replace) from the room stage.
  await click(button(view.element, 'tap-room-b'));
  expect(view.router.state.historyAction).toBe('REPLACE');
  view.done();
});

it('the "..." menu offers the room rename, which uses the room update', async () => {
  const view = await render('?stage=room&room=s-a', { overview: true });
  expect(view.element.querySelector('[role="menu"]')).toBeNull();
  await click(view.element.querySelector('[data-testid="overview-menu"]'));
  await click(view.element.querySelector('[role="menu"] [role="menuitem"]'));
  expect(view.element.querySelector('[role="menu"]')).toBeNull();
  await type(view.element.querySelector<HTMLInputElement>('[role="dialog"] input')!, 'Lounge');
  await click(button(view.element.querySelector('[role="dialog"]')!, 'common.save'));
  expect(state.updateRoom).toHaveBeenCalledWith({ id: 'room-s-a', input: { name: 'Lounge' } });
  view.done();
});

it('the level stage has a stair chip to the other level of the stair', async () => {
  state.home = { ...twoLevels(), connections: [stairRow('c-a', stairParams)] };
  const view = await render('?stage=level&level=l1', { overview: true });
  const chip = view.element.querySelector('[data-testid="overview-stair-chip"]');
  expect(chip?.textContent).toBe('homes.overview.stairTo');
  await click(chip);
  expect([search(view.router).get('stage'), search(view.router).get('level')]).toEqual(['level', 'l2']);
  expect(view.router.state.historyAction).toBe('PUSH');
  // The upper level has the chip back down; the room stage has none.
  expect(view.element.querySelector('[data-testid="overview-stair-chip"]')).not.toBeNull();
  view.done();
});

it('the room card fits a phone: one column, only the action row sticks, the strip scrolls on its own and is capped', async () => {
  const view = await render('?stage=room&room=s-a', { overview: true });
  const card = view.element.querySelector('[data-testid="overview-room-card"]')!;
  expect(card.className).not.toContain('sticky');
  const actions = card.querySelector('[data-testid="overview-room-actions"]')!;
  expect(actions.className).toContain('max-lg:sticky');
  // The row holds the name, Tasarla and the menu; the design line and the strip are outside it.
  expect(actions.querySelector('[data-testid="overview-room-name"]')).not.toBeNull();
  expect(actions.querySelector('[data-testid="overview-design"]')).not.toBeNull();
  expect(actions.querySelector('[data-testid="overview-menu"]')).not.toBeNull();
  expect(actions.querySelector('[data-testid="overview-room-design"]')).toBeNull();
  expect(actions.querySelector('[data-testid="overview-strip"]')).toBeNull();
  const strip = card.querySelector('[data-testid="overview-strip"]')!;
  expect(strip.className).toContain('overflow-x-auto');
  expect(strip.className).toContain('max-h-');
  expect(view.element.querySelector('[data-testid="home-overview-tab"]')?.className).toContain('min-w-0');
  view.done();
});

it('touch targets: the strip chips are at least 44 px tall (the bar buttons are checked with HomeOverview)', async () => {
  const view = await render('?stage=level&level=l1', { overview: true });
  for (const chip of view.element.querySelectorAll('[data-testid="overview-strip"] button')) expect(chip.className).toContain('min-h-11');
  view.done();
});

it('a live region announces the stage', async () => {
  const view = await render('?stage=room&room=s-a', { overview: true });
  const live = view.element.querySelector('[data-testid="overview-announce"]')!;
  expect(live.getAttribute('role')).toBe('status');
  expect(live.getAttribute('aria-live')).toBe('polite');
  expect(live.textContent).toBe('homes.overview.announceRoom');
  await click(button(view.element, 'nav-level-l1'));
  expect(view.element.querySelector('[data-testid="overview-announce"]')?.textContent).toBe('homes.overview.announceLevel');
  await click(button(view.element, 'nav-out'));
  expect(view.element.querySelector('[data-testid="overview-announce"]')?.textContent).toBe('homes.overview.announceOut');
  view.done();
});

it('the view tabs stay mounted over a stage change, and focus moves to the card in the room stage (the bar does it outside and on a level; not on the first render)', async () => {
  const view = await render('', { overview: true });
  const tab = tabsOf(view.element)[0] as HTMLElement;
  // First render: nothing grabbed the focus.
  expect(view.element.contains(document.activeElement) && document.activeElement !== document.body).toBe(false);
  tab.focus();
  await click(button(view.element, 'tap-level-l2'));
  expect(tabsOf(view.element)[0]).toBe(tab); // the same node: the tabs are not remounted by the stage change
  expect(document.activeElement).toBe(tab); // a level: the page leaves the focus to the bar inside the overview
  // A room: the card takes the focus; a chip to another room keeps it there.
  await act(async () => { view.router.navigate('/homes/h1?stage=room&room=s-a'); });
  expect(document.activeElement).toBe(view.element.querySelector('[data-testid="overview-room-card"]'));
  await click(view.element.querySelector('[data-testid="overview-strip"] button'));
  expect(document.activeElement).toBe(view.element.querySelector('[data-testid="overview-room-card"]'));
  // Back up: the page does not take the focus (the bar inside the overview does).
  (document.activeElement as HTMLElement).blur();
  await click(button(view.element, 'nav-level-l1'));
  expect(document.activeElement).toBe(document.body);
  // Switching the view keeps the focus on the tab that was used.
  const plan = tabsOf(view.element)[1] as HTMLElement;
  plan.focus();
  await click(plan);
  expect(document.activeElement).toBe(plan);
  view.done();
});

it('the rename dialog opened from the "..." menu gives the focus back to the "..." button', async () => {
  const view = await render('?stage=room&room=s-a', { overview: true });
  const menu = view.element.querySelector<HTMLElement>('[data-testid="overview-menu"]')!;
  await click(menu);
  const item = view.element.querySelector<HTMLElement>('[role="menuitem"]')!;
  item.focus();
  await click(item);
  expect(view.element.querySelector('[role="dialog"]')).not.toBeNull();
  await click(button(view.element.querySelector('[role="dialog"]')!, 'common.cancel'));
  expect(view.element.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(view.element.querySelector('[data-testid="overview-menu"]'));
  view.done();
});

it('the "..." menu closes when the stage or the room changes, also by browser back and forward', async () => {
  const view = await render('?stage=level&level=l1', { overview: true });
  await act(async () => { view.router.navigate('/homes/h1?stage=room&room=s-a'); });
  await click(view.element.querySelector('[data-testid="overview-menu"]'));
  expect(view.element.querySelector('[role="menu"]')).not.toBeNull();
  await act(async () => { await view.router.navigate(-1); });
  expect(search(view.router).get('stage')).toBe('level');
  expect(view.element.querySelector('[role="menu"]')).toBeNull();
  // Forward lands on the very room whose menu was open: it must not come back open.
  await act(async () => { await view.router.navigate(1); });
  expect(search(view.router).get('room')).toBe('s-a');
  expect(view.element.querySelector('[role="menu"]')).toBeNull();
  expect(view.element.querySelector('[data-testid="overview-menu"]')?.getAttribute('aria-expanded')).toBe('false');
  // And from room to room.
  await click(view.element.querySelector('[data-testid="overview-menu"]'));
  await click(view.element.querySelector('[data-testid="overview-strip"] button'));
  expect(view.element.querySelector('[role="menu"]')).toBeNull();
  view.done();
});

it('the rooms offered on the card and the strip are the ones the canvas model draws', async () => {
  // The unplaced, the invalid and a room on an unknown level are in no list.
  state.home = { ...twoLevels(), spaces: [...twoLevels().spaces, space('s-ghost', 'gone', 'Ghost')] };
  const view = await render('?stage=level&level=l1', { overview: true });
  const names = [...view.element.querySelectorAll('[data-testid="overview-strip"] button')].map((b) => b.textContent);
  expect(names).toEqual(['Salon', 'Bad']);
  view.done();
});

it('P3-8c-1: the page shows the area table and "Planı dışa aktar" opens the export dialog (Escape closes it)', async () => {
  const { element, done } = await render();
  expect(element.querySelector('[data-testid="area-table"]')).not.toBeNull();
  await click(button(element, 'homes.export.button'));
  const dlg = element.querySelector('[role="dialog"]');
  expect(dlg?.textContent).toContain('homes.export.title');
  await key(dlg!, 'Escape');
  expect(element.querySelector('[role="dialog"]')).toBeNull();
  done();
});

it('PRO-V2-11: the export dialog offers the ceiling plan with the flag and a server that has the read', async () => {
  const requests: string[] = [];
  const offered = async (capabilities: string[]) => {
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
      requests.push(String(url));
      return String(url).endsWith('/health') ? new Response(JSON.stringify({ capabilities }), { status: 200 }) : new Response('{}', { status: 404 });
    }));
    const { element, done } = await render();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await click(button(element, 'homes.export.button'));
    const option = element.querySelector('[role="dialog"] option[value="ceiling"]');
    done();
    return option !== null;
  };
  expect(await offered(['home-plan-rooms@1'])).toBe(false);
  vi.stubEnv('VITE_CEILING_PLAN', '1');
  expect(await offered(['home-design@1'])).toBe(false);
  expect(await offered(['home-plan-rooms@1'])).toBe(true);
  expect(requests.some((url) => url.includes('plan-rooms'))).toBe(false);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// -- P3-3e-3 S3: furniture boxes ---------------------------------------------------------------------------------------------------

describe('furniture boxes: the contents query and the dev switches', () => {
  const contentsFetches = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/contents'));
  const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const answer = (levelId: string) => new Response(JSON.stringify({ levelId, truncated: 0, rooms: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  const stubFetch = (respond: (url: string) => Response) => {
    const fetchMock = vi.fn(async (url: unknown) => respond(String(url)));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  afterEach(() => { vi.unstubAllGlobals(); });
  const dollhouseOf = (el: Element) => el.querySelector('[data-testid="dollhouse"]');

  it('the plan tab asks nothing; the 3D tab asks for the level it shows and hands the answer to the dollhouse; the level tab follows', async () => {
    const fetchMock = stubFetch((url) => answer(new URL(url, 'http://x').searchParams.get('levelId')!));
    const view = await render();
    await flush();
    expect(contentsFetches(fetchMock)).toEqual([]);
    await click(button(view.element, 'homes.dollhouse.tab3d'));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await flush();
    expect(contentsFetches(fetchMock)).toEqual(['/api/v1/homes/h1/contents?levelId=l1']);
    expect(dollhouseOf(view.element)!.getAttribute('data-contents')).toBe('l1');
    await click(button(view.element, 'First'));
    await flush();
    expect(contentsFetches(fetchMock)).toEqual(['/api/v1/homes/h1/contents?levelId=l1', '/api/v1/homes/h1/contents?levelId=l2']);
    expect(dollhouseOf(view.element)!.getAttribute('data-contents')).toBe('l2');
    // "Tümü": the top level alone (the lower levels of `upTo` get no boxes), already answered.
    await click(button(view.element, 'homes.dollhouse.allLevels'));
    await flush();
    expect(contentsFetches(fetchMock)).toHaveLength(2);
    expect(dollhouseOf(view.element)!.getAttribute('data-contents')).toBe('l2');
    await click(button(view.element, 'homes.dollhouse.tabPlan'));
    await flush();
    expect(contentsFetches(fetchMock)).toHaveLength(2);
    view.done();
  });

  it('?boxes=0 turns the boxes off everywhere: no request from the 3D tab or the overview', async () => {
    const fetchMock = stubFetch((url) => answer(new URL(url, 'http://x').searchParams.get('levelId')!));
    const view = await render('?boxes=0');
    await click(button(view.element, 'homes.dollhouse.tab3d'));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await flush();
    expect(dollhouseOf(view.element)).not.toBeNull();
    expect(dollhouseOf(view.element)!.getAttribute('data-contents')).toBe('');
    view.done();
    const overview = await render('?boxes=0&stage=level&level=l1', { overview: true });
    await flush();
    expect(overviewOf(overview.element)!.getAttribute('data-contents')).toBe('');
    overview.done();
    expect(contentsFetches(fetchMock)).toEqual([]);
  });

  it('a 404 (an older API) is no boxes and no error: the 3D tab and the overview draw as before and show no alert', async () => {
    const fetchMock = stubFetch(() => new Response(JSON.stringify({ statusCode: 404, message: 'Cannot GET /api/v1/homes/h1/contents' }), { status: 404 }));
    const view = await render();
    await click(button(view.element, 'homes.dollhouse.tab3d'));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await flush();
    expect(contentsFetches(fetchMock)).toHaveLength(1);
    expect(dollhouseOf(view.element)!.getAttribute('data-contents')).toBe('');
    expect(view.element.querySelector('[role="alert"]')).toBeNull();
    view.done();
    const overview = await render('?stage=level&level=l1', { overview: true });
    await flush();
    expect(overviewOf(overview.element)!.getAttribute('data-contents')).toBe('');
    expect(overview.element.querySelector('[role="alert"]')).toBeNull();
    overview.done();
  });

  it('the overview asks only in the level and room stages, only for the chosen level, and never at the outside stage', async () => {
    const fetchMock = stubFetch((url) => answer(new URL(url, 'http://x').searchParams.get('levelId')!));
    const view = await render('?stage=out', { overview: true });
    await flush();
    expect(contentsFetches(fetchMock)).toEqual([]);
    expect(overviewOf(view.element)!.getAttribute('data-contents')).toBe('');
    await click(button(view.element, 'nav-level-l1'));
    await flush();
    expect(contentsFetches(fetchMock)).toEqual(['/api/v1/homes/h1/contents?levelId=l1']);
    expect(overviewOf(view.element)!.getAttribute('data-contents')).toBe('l1');
    await click(button(view.element, 'tap-room-b'));
    await flush();
    expect(contentsFetches(fetchMock)).toHaveLength(1); // the room stage of the same level reuses it
    await click(button(view.element, 'tap-level-l2'));
    await flush();
    expect(contentsFetches(fetchMock)).toEqual(['/api/v1/homes/h1/contents?levelId=l1', '/api/v1/homes/h1/contents?levelId=l2']);
    await click(button(view.element, 'nav-out'));
    await flush();
    expect(contentsFetches(fetchMock)).toHaveLength(2); // leaving asks nothing
    view.done();
  });

  it('?perf=1 mounts the fps meter over the page; without it there is none', async () => {
    stubFetch(() => answer('l1'));
    const plain = await render();
    expect(plain.element.querySelector('[data-testid="perf-meter"]')).toBeNull();
    plain.done();
    const perf = await render('?perf=1');
    expect(perf.element.querySelector('[data-testid="perf-meter"]')).not.toBeNull();
    perf.done();
  });
});
