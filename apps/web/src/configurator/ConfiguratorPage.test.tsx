// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testI18n } from '../test-i18n';
import { r3f, resetR3f, setGltfPending, silenceIntrinsicWarnings } from '../test-r3f-viewer';
import { encodeComposeDraft } from '@keyif/scene-schema';
import { RequireAuth } from '../auth/RequireAuth';
import { mappingRow, SYSTEM_ID, view } from './modular.fixtures';
import { ConfiguratorPage } from './ConfiguratorPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ embedded: false, post: vi.fn() }));
vi.mock('../embed/host', () => ({ isEmbedded: () => host.embedded, postToHost: host.post }));
vi.mock('@react-three/fiber', async () => (await import('../test-r3f-viewer')).fiberMock);
vi.mock('@react-three/drei', async () => (await import('../test-r3f-viewer')).dreiMock);

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
let router: ReturnType<typeof createMemoryRouter>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function mount(search = '', path = '/configure/bagley', guest = false) {
  window.history.replaceState({}, '', `${path}${search}`);
  const i18n = await testI18n('tr');
  router = createMemoryRouter(
    [
      { path: '/configure/:systemSlug', Component: ConfiguratorPage },
      { path: '/embed/configure/:systemSlug', Component: ConfiguratorPage },
      { path: '/rooms', element: guest ? <RequireAuth><p data-testid="rooms">rooms</p></RequireAuth> : <p data-testid="rooms">rooms</p> },
      { path: '/login', element: <p data-testid="login">login</p> },
    ],
    { initialEntries: [`${path}${search}`] },
  );
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nextProvider>,
    );
  });
}
const q = (selector: string) => container.querySelector<HTMLElement>(selector);
const settle = (selector: string) =>
  vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(q(selector)).not.toBeNull();
  });
const tiles = () => [...container.querySelectorAll('[data-testid^="tile-"] button[aria-pressed]')].map((b) => b.getAttribute('aria-label'));

beforeEach(() => {
  resetR3f();
  silenceIntrinsicWarnings();
  for (const row of view().mapping) setGltfPending(row.product.mobileGlb!);
  host.embedded = false;
  host.post.mockClear();
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => json(view())));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('reads the public system by slug without credentials and renders the configurator', async () => {
  await mount();
  await settle('[data-testid="modular-configurator"]');
  expect(fetch).toHaveBeenCalledWith('/api/v1/modular-systems/bagley', expect.objectContaining({ credentials: 'omit' }));
  expect(q('[data-testid="configurator-page"]')!.getAttribute('data-state')).toBe('ready');
  expect(tiles()).toHaveLength(3);
  expect(host.post).not.toHaveBeenCalled();
});

it('a 404 (flag off or system not ACTIVE) is a polite "not available" page, not an error', async () => {
  vi.mocked(fetch).mockImplementation(async () => json({ statusCode: 404, code: 'NOT_FOUND', message: 'nope' }, 404));
  await mount();
  await settle('[data-testid="configurator-unavailable"]');
  const page = q('[data-testid="configurator-page"]')!;
  expect(page.textContent).toContain('Bu sistem şu anda sunulmuyor');
  expect(q('[role="alert"]')).toBeNull();
  expect(q('a')!.getAttribute('href')).toBe('/');
});

it('an unusable payload is also "not available"', async () => {
  vi.mocked(fetch).mockImplementation(async () => json(view({ payload: { nope: true } })));
  await mount();
  await settle('[data-testid="configurator-unavailable"]');
});

it('another failure is an error and the embedded host is told', async () => {
  host.embedded = true;
  vi.mocked(fetch).mockImplementation(async () => json({ statusCode: 500, code: 'ERROR', message: 'boom' }, 500));
  await mount('', '/embed/configure/bagley');
  await settle('[data-testid="configurator-error"]');
  expect(host.post).toHaveBeenCalledWith({ type: 'error', message: 'Yapılandırıcı yüklenemedi.' });
});

it('the embedded route posts ready once the canvas exists', async () => {
  host.embedded = true;
  await mount('?host=app&lng=en', '/embed/configure/bagley');
  await settle('[data-testid="r3f-canvas"]');
  expect(host.post).toHaveBeenCalledWith({ type: 'ready' });
  // ?lng= switches the language of the shared i18n instance only; the test instance stays Turkish.
});

it('?from= opens the preset containing that product’s module in its finish', async () => {
  await mount('?from=p-corner-stone');
  await settle('[data-testid="modular-configurator"]');
  expect(tiles()).toEqual(['laf-sofa, Dove', 'corner, Taş', 'raf-loveseat, Dove']);
});

it('?compose= restores the draft; a stale module is dropped with a notice', async () => {
  const compose = encodeComposeDraft({ s: SYSTEM_ID, r: 9, f: 'dove', m: [['laf-loveseat'], ['gone'], ['armless-chair'], ['armless-chair'], ['raf-loveseat']] });
  await mount(`?compose=${compose}`);
  await settle('[data-testid="modular-configurator"]');
  expect(tiles()).toEqual(['laf-loveseat, Dove', 'armless-chair, Dove', 'armless-chair, Dove', 'raf-loveseat, Dove']);
  expect(q('[data-testid="notice"]')!.textContent).toBe('1 modül artık sunulmuyor, çıkarıldı.');
});

it('a bad ?compose= falls back to the first preset with a notice', async () => {
  await mount(`?compose=${'a'.repeat(2049)}`);
  await settle('[data-testid="modular-configurator"]');
  expect(tiles()).toHaveLength(3);
  expect(q('[data-testid="notice"]')!.textContent).toContain('çok uzun');
});

it('"Odaya yerleştir" goes to the room chooser with place= and compose= carried along', async () => {
  await mount();
  await settle('[data-testid="place"]');
  await act(async () => q('[data-testid="place"]')!.click());
  const { pathname, search } = router.state.location;
  expect(pathname).toBe('/rooms');
  const params = new URLSearchParams(search);
  expect(params.get('place')).toBe('p-laf-loveseat-dove');
  expect(params.get('compose')).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(q('[data-testid="rooms"]')).not.toBeNull();
});

it('MOD-9c: the room chooser hand-off carries the system name and kind', async () => {
  await mount();
  await settle('[data-testid="place"]');
  await act(async () => q('[data-testid="place"]')!.click());
  expect(router.state.location.state).toEqual({ composeName: 'Bagley', composeKind: 'SOFA' });
});

it('embedded, "Odaya yerleştir" asks the host to navigate instead', async () => {
  host.embedded = true;
  await mount('', '/embed/configure/bagley');
  await settle('[data-testid="place"]');
  await act(async () => q('[data-testid="place"]')!.click());
  const nav = host.post.mock.calls.map((c) => c[0] as { type: string; path?: string }).find((m) => m.type === 'nav')!;
  expect(nav.path).toMatch(/^\/rooms\?place=p-laf-loveseat-dove&compose=[A-Za-z0-9_-]+$/);
  expect(router.state.location.pathname).toBe('/embed/configure/bagley');
});

it('?perf=1 mounts the FPS meter, and it is absent otherwise', async () => {
  await mount('?perf=1');
  await settle('[data-testid="perf-meter"]');
  expect(r3f.gltfRequests.length).toBeGreaterThan(0);
  act(() => root.unmount());
  root = createRoot(container);
  await mount();
  await settle('[data-testid="modular-configurator"]');
  expect(q('[data-testid="perf-meter"]')).toBeNull();
});

const otherView = () =>
  view({
    system: { id: SYSTEM_ID, slug: 'other', name: 'Other', kind: 'SOFA', currentRev: 1 },
    mapping: [...view().mapping, mappingRow('corner', 'dove', { product: { ...mappingRow('corner', 'dove').product, id: 'p-foreign' } })],
  });
const route = (url: string) => (url.includes('/by-product/') ? 'product' : url.endsWith('/other') ? 'other' : 'bagley');

it('?from= with a product of another ACTIVE system redirects to that system’s slug, keeping the query', async () => {
  vi.mocked(fetch).mockImplementation(async (input) => {
    const kind = route(String(input));
    return json(kind === 'bagley' ? view() : otherView());
  });
  await mount('?from=p-foreign&lng=en');
  await settle('[data-testid="modular-configurator"]');
  expect(router.state.location.pathname).toBe('/configure/other');
  expect(router.state.location.search).toBe('?from=p-foreign&lng=en');
  expect(fetch).toHaveBeenCalledWith('/api/v1/modular-systems/by-product/p-foreign', expect.anything());
  expect(q('h1')!.textContent).toBe('Other');
  expect(tiles()).toContain('corner, Dove');
});

it('?from= with a product that belongs to no ACTIVE system starts normally with an info notice', async () => {
  vi.mocked(fetch).mockImplementation(async (input) =>
    route(String(input)) === 'product' ? json({ statusCode: 404, code: 'NOT_FOUND', message: 'nope' }, 404) : json(view()),
  );
  await mount('?from=p-nobody');
  await settle('[data-testid="modular-configurator"]');
  expect(router.state.location.pathname).toBe('/configure/bagley');
  expect(q('[data-testid="notice"]')!.textContent).toBe('Bu ürün bu sistemde yok; ilk düzenle başlandı.');
  expect(tiles()).toEqual(['laf-loveseat, Dove', 'armless-chair, Dove', 'raf-loveseat, Dove']);
});

it('a guest who places is sent to sign in with place= and compose= kept for the way back', async () => {
  await mount('', '/configure/bagley', true);
  await settle('[data-testid="place"]');
  await act(async () => q('[data-testid="place"]')!.click());
  expect(router.state.location.pathname).toBe('/rooms');
  expect(q('[data-testid="rooms"]')).toBeNull();
  const signIn = [...container.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/login')!;
  await act(async () => signIn.click());
  expect(router.state.location.pathname).toBe('/login');
  const returnTo = (router.state.location.state as { returnTo: string }).returnTo;
  const url = new URL(returnTo, 'http://x');
  expect(url.pathname).toBe('/rooms');
  expect(url.searchParams.get('place')).toBe('p-laf-loveseat-dove');
  expect(url.searchParams.get('compose')).toMatch(/^[A-Za-z0-9_-]+$/);
});

describe('?finish= (MOD-8)', () => {
  // Linen builds only the L preset once the corner is mapped in it (the armless chair has no linen).
  const linenCornerView = () => view({ mapping: [...view().mapping, mappingRow('corner', 'linen')] });
  const DEFAULT = ['laf-loveseat, Dove', 'armless-chair, Dove', 'raf-loveseat, Dove'];
  beforeEach(() => setGltfPending(mappingRow('corner', 'linen').product.mobileGlb!));

  it('opens the first preset that builds in that finish, then drops the parameter from the URL', async () => {
    vi.mocked(fetch).mockImplementation(async () => json(linenCornerView()));
    await mount('?finish=linen&x=1');
    await settle('[data-testid="modular-configurator"]');
    expect(tiles()).toEqual(['laf-sofa, Keten', 'corner, Keten', 'raf-loveseat, Keten']);
    await vi.waitFor(() => expect(router.state.location.search).toBe('?x=1'));
    expect(router.state.location.pathname).toBe('/configure/bagley');
    expect(tiles()).toEqual(['laf-sofa, Keten', 'corner, Keten', 'raf-loveseat, Keten']);
  });

  it.each(['nope', 'stone'])('an unknown or unbuildable finish (%s) opens the default, and is dropped too', async (finish) => {
    await mount(`?finish=${finish}`);
    await settle('[data-testid="modular-configurator"]');
    expect(tiles()).toEqual(DEFAULT);
    await vi.waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('?from= wins over ?finish=', async () => {
    vi.mocked(fetch).mockImplementation(async () => json(linenCornerView()));
    await mount('?from=p-corner-stone&finish=linen');
    await settle('[data-testid="modular-configurator"]');
    expect(tiles()).toEqual(['laf-sofa, Dove', 'corner, Taş', 'raf-loveseat, Dove']);
    await vi.waitFor(() => expect(router.state.location.search).toBe('?from=p-corner-stone'));
  });

  it('?compose= wins over ?finish=', async () => {
    vi.mocked(fetch).mockImplementation(async () => json(linenCornerView()));
    const compose = encodeComposeDraft({ s: SYSTEM_ID, r: 1, f: 'dove', m: [['laf-loveseat'], ['armless-chair'], ['raf-loveseat']] });
    await mount(`?compose=${compose}&finish=linen`);
    await settle('[data-testid="modular-configurator"]');
    expect(tiles()).toEqual(DEFAULT);
    await vi.waitFor(() => expect(router.state.location.search).toBe(`?compose=${compose}`));
  });
});
