// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18next from 'i18next';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as HomesApi from '../rooms/homes.api';
import tr from '../i18n/locales/tr.json';
import { HomeDetailPage } from './HomeDetailPage';

/**
 * P3-9 web slice: the "Dış görünüm" card on the home page, its live preview in the overview and the in-page guard for unsaved changes.
 * The overview itself is a stand-in that shows which `exterior` it was handed (HomeOverview.skin.test.tsx tests the drawing).
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ home: undefined as unknown }));
vi.mock('../rooms/homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  useHome: () => ({ data: state.home, error: undefined, isError: false, isPending: false, refetch: vi.fn() }),
}));
vi.mock('../rooms/rooms.api', () => ({
  useDesigns: () => ({ data: [], isSuccess: true }),
  useCreateDesign: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateRoom: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('../rooms/HomeDollhouse', () => ({ default: () => <div data-testid="dollhouse" /> }));
vi.mock('../rooms/HomeOverview', () => ({
  default: ({ state: s, exterior, lowDetail }: { state: { stage: string }; exterior?: unknown; lowDetail?: boolean }) => (
    <div data-testid="overview" data-stage={s.stage} data-exterior={exterior === undefined ? 'undefined' : JSON.stringify(exterior)} data-low={String(!!lowDetail)} />
  ),
}));

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, levelId: string, name: string) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, ceilingHeight: 2.6, floorPolygon: square, invalid: false, openings: [], structureOpenings: [], structures: [] },
});
const homeWith = (extra: Record<string, unknown> = {}) => ({
  id: 'h1', name: 'My flat', customName: null, createdAt: '', updatedAt: '2026-10-10T00:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 3, sortOrder: 1 }],
  spaces: [space('s-a', 'l1', 'Salon'), space('s-c', 'l2', 'Attic')], connections: [],
  ...extra,
});

let i18n: ReturnType<typeof i18next.createInstance>;
let router: ReturnType<typeof createMemoryRouter>;
let root: ReturnType<typeof createRoot> | undefined;
let element: HTMLElement;
async function render(search = '') {
  router = createMemoryRouter(
    [{ path: '/homes/:id', element: <HomeDetailPage /> }, { path: '/rooms', element: <p data-testid="rooms-page">rooms</p> }],
    { initialEntries: [`/homes/h1${search}`] },
  );
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(<I18nextProvider i18n={i18n}><QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider></I18nextProvider>); });
}
const click = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const radio = (text: string) => [...element.querySelectorAll('[role="radiogroup"][aria-label="Çatı tipi"] [role="radio"]')].find((r) => r.textContent === text)!;
const exteriorOfOverview = () => element.querySelector('[data-testid="overview"]')!.getAttribute('data-exterior');
const dialog = () => document.querySelector('[data-testid="placement-dialog"]');

beforeEach(async () => {
  i18n = i18next.createInstance();
  await i18n.use(initReactI18next).init({ lng: 'tr', fallbackLng: 'tr', resources: { tr: { translation: tr } }, interpolation: { escapeValue: false } });
  state.home = homeWith({ exterior: null });
});
afterEach(() => { act(() => root?.unmount()); root = undefined; element?.remove(); vi.restoreAllMocks(); });

describe('the Dış görünüm card on the home page', () => {
  it('is shown under the overview when the home carries an `exterior` key, and hidden when it does not (old API)', async () => {
    await render();
    expect(element.querySelector('[data-testid="exterior-card"]')).not.toBeNull();
    expect(exteriorOfOverview()).toBe('null'); // the saved settings: none
    act(() => root!.unmount());
    element.remove();
    state.home = homeWith();
    await render();
    expect(element.querySelector('[data-testid="exterior-card"]')).toBeNull();
    expect(exteriorOfOverview()).toBe('undefined'); // the overview then reads whatever the home has
  });

  it('shows the saved settings to the overview, and the unsaved draft as soon as a control changes (live preview)', async () => {
    state.home = homeWith({ exterior: { v: 1, roof: { type: 'SHED', scope: 'TOP' } } });
    await render();
    expect(exteriorOfOverview()).toBe(JSON.stringify({ v: 1, roof: { type: 'SHED', scope: 'TOP' } }));
    await click(radio('Düz'));
    expect(exteriorOfOverview()).toBe(JSON.stringify({ v: 1, roof: { type: 'FLAT', scope: 'TOP' } }));
    await click([...element.querySelectorAll('button')].find((b) => b.textContent === 'Geri al'));
    expect(exteriorOfOverview()).toBe(JSON.stringify({ v: 1, roof: { type: 'SHED', scope: 'TOP' } }));
  });

  it('keeps the draft when the user looks at the plan tab and comes back', async () => {
    await render();
    await click(radio('Kırma'));
    await click([...element.querySelectorAll('[role="tab"]')].find((b) => b.textContent === 'Plan')!);
    expect(element.querySelector('[data-testid="exterior-card"]')).toBeNull();
    await click([...element.querySelectorAll('[role="tab"]')].find((b) => b.textContent === 'Genel bakış')!);
    expect(exteriorOfOverview()).toBe(JSON.stringify({ v: 1, roof: { type: 'HIP', scope: 'TOP' } }));
    expect(radio('Kırma').getAttribute('aria-checked')).toBe('true');
  });
});

describe('leaving with unsaved changes asks in the page', () => {
  it('a navigation away with a draft opens the dialog; "Düzenlemeye devam" stays, the other leaves', async () => {
    await render();
    await click(radio('Düz'));
    await act(async () => { void router.navigate('/rooms'); });
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain('Kaydedilmemiş dış görünüm değişiklikleri');
    expect(router.state.location.pathname).toBe('/homes/h1');
    await click(document.querySelector('[data-testid="placement-dialog-cancel"]'));
    expect(dialog()).toBeNull();
    expect(router.state.location.pathname).toBe('/homes/h1');
    await act(async () => { void router.navigate('/rooms'); });
    await click(document.querySelector('[data-testid="placement-dialog-confirm"]'));
    expect(router.state.location.pathname).toBe('/rooms');
  });

  it('a stage change inside the page (a search-param change) never asks, and neither does a clean page', async () => {
    await render();
    await click(radio('Düz'));
    await act(async () => { void router.navigate('/homes/h1?stage=out'); });
    expect(dialog()).toBeNull();
    expect(router.state.location.search).toBe('?stage=out');
    await click([...element.querySelectorAll('button')].find((b) => b.textContent === 'Geri al'));
    await act(async () => { void router.navigate('/rooms'); });
    expect(dialog()).toBeNull();
    expect(router.state.location.pathname).toBe('/rooms');
  });

  it('a reload or a tab close is guarded by the browser while there is a draft, and not otherwise', async () => {
    await render();
    const fires = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(fires()).toBe(false);
    await click(radio('Düz'));
    expect(fires()).toBe(true);
  });
});
