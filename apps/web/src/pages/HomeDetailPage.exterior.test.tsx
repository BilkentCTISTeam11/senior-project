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
  default: ({ state: s, exterior, lowDetail, skin, onStateChange }: { state: { stage: string }; exterior?: unknown; lowDetail?: boolean; skin?: boolean; onStateChange?: (next: unknown) => void }) => (
    <div data-testid="overview" data-stage={s.stage} data-exterior={exterior === undefined ? 'undefined' : JSON.stringify(exterior)} data-low={String(!!lowDetail)} data-skin={String(skin)}>
      <button type="button" data-testid="overview-enter-level" onClick={() => onStateChange?.({ stage: 'level', levelId: 'l1', spaceId: null })}>level</button>
    </div>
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
/** The exterior card and its only preview (the skin) are behind `?exterior=1` (W4): the tests of the card run with it, the gate has its own. */
async function render(search = '?exterior=1') {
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

describe('W4: the card and its preview (the skin) share ONE flag', () => {
  const skinOf = () => element.querySelector('[data-testid="overview"]')!.getAttribute('data-skin');
  const card = () => element.querySelector('[data-testid="exterior-card"]');

  it('without `?exterior=1` (the default) the card is hidden although the API sent `exterior`, and the overview is told the skin is off', async () => {
    state.home = homeWith({ exterior: { v: 1, roof: { type: 'SHED', scope: 'TOP' } } });
    await render('');
    expect(card()).toBeNull();
    expect(skinOf()).toBe('false');
    expect(exteriorOfOverview()).toBe('undefined'); // the overview reads the home itself; the saved settings are untouched
  });

  it('with `?exterior=1` the card and the skin appear together; `?exterior=0` hides both', async () => {
    state.home = homeWith({ exterior: { v: 1, roof: { type: 'SHED', scope: 'TOP' } } });
    await render('?exterior=1');
    expect(card()).not.toBeNull();
    expect(skinOf()).toBe('true');
    act(() => root!.unmount());
    element.remove();
    await render('?exterior=0');
    expect(card()).toBeNull();
    expect(skinOf()).toBe('false');
  });

  it('a saved exterior is not lost when the flag is off: the same home shows the card with its saved values once the flag is on', async () => {
    state.home = homeWith({ exterior: { v: 1, roof: { type: 'SHED', scope: 'TOP' } } });
    await render('');
    expect(card()).toBeNull();
    await act(async () => { void router.navigate('/homes/h1?exterior=1'); });
    expect(card()).not.toBeNull();
    expect(radio('Tek eğim').getAttribute('aria-checked')).toBe('true');
    expect(exteriorOfOverview()).toBe(JSON.stringify({ v: 1, roof: { type: 'SHED', scope: 'TOP' } }));
  });

  it('a stage change made through the overview keeps the flag, so the card and its draft stay', async () => {
    await render('?exterior=1');
    await click(radio('Düz'));
    await click(element.querySelector('[data-testid="overview-enter-level"]'));
    expect(router.state.location.search).toContain('exterior=1');
    expect(router.state.location.search).toContain('stage=level');
    expect(card()).not.toBeNull();
    expect(skinOf()).toBe('true');
    expect(radio('Düz').getAttribute('aria-checked')).toBe('true'); // the draft is still there
    await act(async () => { void router.navigate('/rooms'); });
    expect(dialog()!.textContent).toContain('Kaydedilmemiş dış görünüm değişiklikleri'); // and still guarded
  });

  it('an unsaved draft is not guarded while its card is hidden (nothing on screen to lose)', async () => {
    await render('?exterior=1');
    await click(radio('Düz'));
    await act(async () => { void router.navigate('/homes/h1'); }); // the flag goes: card and skin with it
    expect(card()).toBeNull();
    await act(async () => { void router.navigate('/rooms'); });
    expect(dialog()).toBeNull();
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
    await act(async () => { void router.navigate('/homes/h1?exterior=1&stage=out'); });
    expect(dialog()).toBeNull();
    expect(router.state.location.search).toBe('?exterior=1&stage=out');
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

describe('W5: one page-level guard for the layout mode and the exterior draft', () => {
  const twoRooms = () => homeWith({
    exterior: null,
    levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
    spaces: [{ ...space('s-a', 'l1', 'Salon'), scanPose: null }, { ...space('s-b', 'l1', 'Mutfak'), x: 4.15, scanPose: null }],
  });
  const tab = (label: string) => [...element.querySelectorAll('[role="tab"]')].find((b) => b.textContent === label)!;
  const q = (id: string) => element.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const dirtyExterior = async () => { await render('?exterior=1'); await click(radio('Düz')); };
  const openLayout = async () => { await click(tab('Plan')); await click(q('home-placement-toggle')); };
  const moveRoom = async () => {
    await click(element.querySelector('[data-space-id="s-b"]'));
    await act(async () => { element.querySelector('[data-space-id="s-b"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); });
  };
  const beforeUnloadPrevented = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
  const warned = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.some((c: unknown[]) => /one blocker/i.test(String(c[0])));

  beforeEach(() => { state.home = twoRooms(); });

  it('layout mode open, no placement change, a dirty exterior draft: leaving asks with the exterior text, and a reload is guarded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await dirtyExterior();
    await openLayout();
    expect(q('home-placement')).not.toBeNull();
    expect((q('placement-save') as HTMLButtonElement).disabled).toBe(true); // no placement change
    expect(beforeUnloadPrevented()).toBe(true);
    await act(async () => { void router.navigate('/rooms'); });
    expect(router.state.location.pathname).toBe('/homes/h1');
    expect(dialog()!.textContent).toContain('Kaydedilmemiş dış görünüm değişiklikleri');
    expect(document.querySelectorAll('[data-testid="placement-dialog"]')).toHaveLength(1);
    await click(document.querySelector('[data-testid="placement-dialog-cancel"]'));
    expect(dialog()).toBeNull();
    await act(async () => { void router.navigate('/rooms'); });
    await click(document.querySelector('[data-testid="placement-dialog-confirm"]'));
    expect(router.state.location.pathname).toBe('/rooms');
    expect(warned(warn)).toBe(false);
  });

  it('both dirty: ONE dialog that names both, one reload guard; Stay keeps both, Leave goes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await dirtyExterior();
    await openLayout();
    await moveRoom();
    expect((q('placement-save') as HTMLButtonElement).disabled).toBe(false);
    expect(beforeUnloadPrevented()).toBe(true);
    await act(async () => { void router.navigate('/rooms'); });
    expect(document.querySelectorAll('[data-testid="placement-dialog"]')).toHaveLength(1);
    expect(dialog()!.textContent).toContain('yerleşimde');
    expect(dialog()!.textContent).toContain('dış görünümde');
    await click(document.querySelector('[data-testid="placement-dialog-cancel"]'));
    expect(q('home-placement')).not.toBeNull();
    expect((q('placement-save') as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { void router.navigate('/rooms'); });
    await click(document.querySelector('[data-testid="placement-dialog-confirm"]'));
    expect(router.state.location.pathname).toBe('/rooms');
    expect(warned(warn)).toBe(false);
  });

  it('only the placement dirty: the placement text as before; neither dirty: no prompt', async () => {
    await render('?exterior=1');
    await openLayout();
    await act(async () => { void router.navigate('/homes/h1?exterior=1&view=plan'); });
    expect(dialog()).toBeNull();
    await moveRoom();
    expect(beforeUnloadPrevented()).toBe(true);
    await act(async () => { void router.navigate('/rooms'); });
    expect(dialog()!.textContent).toContain('Vazgeçilsin mi?');
    expect(dialog()!.textContent).toContain('Yerleşimde yaptığınız değişiklikler');
    expect(dialog()!.textContent).not.toContain('dış görünüm');
  });

  it('without layout mode the exterior draft asks as before, and a clean page leaves silently', async () => {
    await render('?exterior=1');
    expect(beforeUnloadPrevented()).toBe(false);
    await click(radio('Düz'));
    await act(async () => { void router.navigate('/rooms'); });
    expect(dialog()!.textContent).toContain('Kaydedilmemiş dış görünüm değişiklikleri');
  });

  it('a placement change that was discarded leaves only the exterior guard', async () => {
    await dirtyExterior();
    await openLayout();
    await moveRoom();
    await click(q('placement-cancel'));
    await click(document.querySelector('[data-testid="placement-dialog-confirm"]')); // the panel's own "discard" prompt
    expect(q('home-placement')).toBeNull();
    await act(async () => { void router.navigate('/rooms'); });
    expect(dialog()!.textContent).toContain('Kaydedilmemiş dış görünüm değişiklikleri');
  });
});
