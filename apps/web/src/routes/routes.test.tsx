// @vitest-environment jsdom
// Phase P1 of docs/architecture/subdomains-partner-admin.md: the route table per surface, and proof that `all` (every
// host while VITE_SURFACE_HOSTS is unset) is the single router as it was before the split.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, matchRoutes, Outlet, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../auth/auth.store';
import { resetEmbedForTests } from '../embed/host';
import { SURFACES, type Surface } from '../surface/surface';
import baseline from './allRoutes.baseline.json';
import { routesFor } from '.';
import { routeOutline } from './routeOutline';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** The guard tests render real sign-in pages behind lazy routes: give a loaded CI runner time. */
const WAIT = { timeout: 10_000 };

// The panels' pages are not under test here, only which routes exist and the guards around them: every export of the
// two panel bundles becomes a stub that prints its name (layouts render their outlet, the status guard passes through).
function stubPanel(file: string) {
  const names = [...readFileSync(`${__dirname}/panels/${file}`, 'utf8').matchAll(/^export \{ (\w+) \}/gm)].map((m) => m[1]!);
  return Object.fromEntries(
    names.map((name) => [
      name,
      name.endsWith('Layout')
        ? () => <div data-testid={name}><Outlet /></div>
        : name === 'VendorRoute'
          ? ({ children }: { children: React.ReactNode }) => children
          : () => <p data-testid="page">{name}</p>,
    ]),
  );
}
vi.mock('./panels/vendorPanel', () => stubPanel('vendorPanel.ts'));
vi.mock('./panels/adminPanel', () => stubPanel('adminPanel.ts'));

/** `/a/b` on `surface` reaches a real page (not the not-found catch-all). */
function serves(surface: Surface, path: string): boolean {
  const matches = matchRoutes(routesFor(surface), path);
  return !!matches && matches[matches.length - 1]!.route.path !== '*';
}

describe('the `all` surface (flag off) is the router as it was', () => {
  it('has exactly the recorded route tree of the single router: order, nesting, index routes and handles', () => {
    expect(routeOutline(routesFor('all'))).toEqual(baseline);
  });

  it('the `app` surface has the same tree but the admin invite (its panels are gated at render time, not removed)', () => {
    expect(routeOutline(routesFor('app'))).toEqual(baseline.filter((line) => line !== '  admin-invite'));
  });

  describe('router.tsx in a production build', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });
    async function builtRouter(hosts: string | undefined) {
      vi.stubEnv('DEV', false);
      if (hosts !== undefined) vi.stubEnv('VITE_SURFACE_HOSTS', hosts);
      vi.resetModules();
      const { router, surface } = await import('../router');
      const outline = routeOutline(router.routes);
      router.dispose();
      return { outline, surface };
    }

    it('VITE_SURFACE_HOSTS unset: `all`, today\'s routes', async () => {
      expect(await builtRouter(undefined)).toEqual({ outline: baseline, surface: 'all' });
    }, 30_000);

    it('a host the map does not list, with no default: `all`, today\'s routes', async () => {
      // jsdom's page is on `localhost`.
      expect(await builtRouter('partner=partner.renoda.app;admin=admin.renoda.app')).toEqual({ outline: baseline, surface: 'all' });
      expect(await builtRouter('partner=partner.renoda.app;default=all')).toEqual({ outline: baseline, surface: 'all' });
    }, 30_000);

    it('a listed host gets its surface\'s table', async () => {
      const { outline, surface } = await builtRouter('admin=localhost');
      expect(surface).toBe('admin');
      expect(outline).toEqual(routeOutline(routesFor('admin')));
      expect(outline).not.toEqual(baseline);
    }, 30_000);
  });
});

describe('route table per surface (subdomains-partner-admin.md 2.2)', () => {
  //            path                               consumer partner admin  app    all
  const table: [string, boolean, boolean, boolean, boolean, boolean][] = [
    // P5: on partner, `/` is the vendor landing. P6: on admin, `/` is a redirect to the console (2.2).
    ['/',                                          true,    true,   true,  true,  true],
    ['/search',                                    true,    false,  false, true,  true],
    ['/p/sofa',                                    true,    false,  false, true,  true],
    ['/v/store',                                   true,    false,  false, true,  true],
    ['/map',                                       true,    false,  false, true,  true],
    ['/rooms',                                     true,    false,  false, true,  true],
    ['/homes/h1',                                  true,    false,  false, true,  true],
    ['/buildings/b1',                              true,    false,  false, true,  true],
    ['/editor/d1',                                 true,    false,  false, true,  true],
    ['/messages/t1',                               true,    false,  false, true,  true],
    ['/settings',                                  true,    false,  false, true,  true],
    ['/login',                                     true,    true,   true,  true,  true],
    ['/forgot-password',                           true,    true,   true,  true,  true],
    ['/forgot-password/sent',                      true,    true,   true,  true,  true],
    ['/reset-password',                            true,    true,   true,  true,  true],
    ['/verify-email',                              true,    true,   false, true,  true],
    ['/register',                                  true,    true,   false, true,  true],
    ['/register/user',                             true,    false,  false, true,  true],
    ['/register/vendor',                           false,   true,   false, true,  true],
    ['/register/vendor/submitted',                 false,   true,   false, true,  true],
    ['/vendor-invite',                             false,   true,   false, true,  true],
    ['/admin-invite',                              false,   false,  true,  false, true],
    ['/vendor',                                    false,   true,   false, true,  true],
    ['/vendor/products/p1',                        false,   true,   false, true,  true],
    ['/vendor/settings/password',                  false,   true,   false, true,  true],
    ['/vendor/settings/two-step',                  false,   true,   false, true,  true],
    ['/admin',                                     false,   false,  true,  true,  true],
    ['/admin/vendors/v1/review',                   false,   false,  true,  true,  true],
    ['/admin/external-suppliers',                  false,   false,  true,  true,  true],
    ['/admin/modular-systems/m1',                  false,   false,  true,  true,  true],
    ['/embed/product/sofa',                        true,    false,  false, true,  true],
    ['/embed/home/h1',                             true,    false,  false, true,  true],
    ['/configure/sofa',                            true,    false,  false, true,  true],
    ['/share/tok',                                 true,    false,  false, true,  true],
    ['/privacy',                                   true,    true,   false, true,  true],
    ['/privacy/v/2',                               true,    true,   false, true,  true],
  ];
  it.each(table)('%s', (path, ...expected) => {
    const surfaces: Surface[] = ['consumer', 'partner', 'admin', 'app', 'all'];
    expect(surfaces.map((s) => serves(s, path))).toEqual(expected);
  });

  it.each(SURFACES)('`%s`: an unknown path still ends on the not-found page', (surface) => {
    const matches = matchRoutes(routesFor(surface), '/no/such/page')!;
    expect(matches[matches.length - 1]!.route.path).toBe('*');
  });

  it('every split surface is a subset of `all` plus its catch-all', () => {
    const all = new Set(routeOutline(routesFor('all')).map((line) => line.trim()));
    for (const surface of ['consumer', 'partner', 'admin'] as const)
      for (const line of routeOutline(routesFor(surface))) expect(all.has(line.trim()) || line === '*').toBe(true);
  });
});

describe('panel code is out of the entry chunk', () => {
  const src = join(__dirname, '..');
  const files = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => ({ path: relative(src, join(src, f)).split('\\').join('/'), text: readFileSync(join(src, f), 'utf8') }));
  const staticImports = (text: string) => [...text.matchAll(/^import\s+(?!type\b)[^;]*?from\s+'([^']+)'/gms)].map((m) => m[1]!);

  it('outside the panels themselves, nothing imports panel pages, layouts or guards except through import()', () => {
    const panelCode = /^(pages\/(admin|vendor)\/|layouts\/(Admin|Vendor)Layout|vendor\/|admin\/|routes\/panels\/)/;
    const outside = files.filter((f) => !panelCode.test(f.path));
    expect(outside.some((f) => f.path === 'router.tsx')).toBe(true);
    for (const file of outside)
      for (const spec of staticImports(file.text))
        expect(spec, `${file.path} imports ${spec}`).not.toMatch(/pages\/(admin|vendor)\/|layouts\/(Admin|Vendor)Layout|vendor\/components\/|panels\//);
  });

  it('nothing statically imports the panel bundles', () => {
    for (const file of files)
      for (const spec of staticImports(file.text)) expect(spec, `${file.path} imports ${spec}`).not.toMatch(/routes\/panels\/|^\.\/panels\//);
  });
});

describe('panel guards after the split', () => {
  const token = (role: string) => `h.${btoa(JSON.stringify({ sub: 'u1', email: 'u@test.local', role, exp: Date.now() / 1000 + 600 }))}.s`;
  let root: Root | undefined;
  let container: HTMLDivElement;

  beforeEach(() => {
    resetEmbedForTests();
    useAuthStore.getState().clear();
    container = document.createElement('div');
    document.body.appendChild(container);
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    delete window.ReactNativeWebView;
    resetEmbedForTests();
    useAuthStore.getState().clear();
    document.body.innerHTML = '';
  });

  async function open(surface: Surface, path: string) {
    const router = createMemoryRouter(routesFor(surface), { initialEntries: [path] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
    await act(async () => {
      root = createRoot(container);
      root.render(
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(() => expect(router.state.navigation.state).toBe('idle'), WAIT);
    await act(async () => {});
    return router;
  }

  it('`all`: a guest on /vendor and on /admin is sent to /login with the page to return to', async () => {
    for (const path of ['/vendor/products', '/admin/vendors']) {
      const router = await open('all', path);
      await vi.waitFor(() => expect(router.state.location.pathname).toBe('/login'), WAIT);
      expect(router.state.location.state).toEqual({ returnTo: path });
      act(() => root?.unmount());
      root = undefined;
    }
  });

  it('`all`: a signed-in vendor gets the portal page; on /admin it is sent away (to / and on to /vendor)', async () => {
    useAuthStore.getState().setTokens({ accessToken: token('VENDOR_USER') });
    await open('all', '/vendor/inbox/t1');
    await vi.waitFor(() => expect(container.querySelector('[data-testid="page"]')?.textContent).toBe('VendorInboxPage'), WAIT);
    expect(container.querySelector('[data-testid="VendorLayout"]')).not.toBeNull();
    act(() => root?.unmount());
    const admin = await open('all', '/admin');
    await vi.waitFor(() => expect(admin.state.location.pathname).toBe('/vendor'), WAIT);
  });

  it('`all`: a signed-in admin gets the console page', async () => {
    useAuthStore.getState().setTokens({ accessToken: token('ADMIN') });
    await open('all', '/admin/settings/costs');
    await vi.waitFor(() => expect(container.querySelector('[data-testid="page"]')?.textContent).toBe('AdminCostsPage'), WAIT);
  });

  it('`all`, embedded in the app: the panel still tells the host it is ready', async () => {
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };
    useAuthStore.getState().setTokens({ accessToken: token('VENDOR_USER') });
    await open('all', '/vendor');
    await vi.waitFor(() => expect(postMessage.mock.calls.map(([raw]) => JSON.parse(raw as string))).toContainEqual({ type: 'ready' }), WAIT);
  });

  it('`partner` (P5): `/` is the vendor landing and `/register` ends on the vendor application', async () => {
    await open('partner', '/');
    await vi.waitFor(() => expect(container.querySelector('a[href="/register/vendor"]')).not.toBeNull(), WAIT);
    expect(container.querySelector('a[href="/login"]')).not.toBeNull();
    act(() => root?.unmount());
    const router = await open('partner', '/register');
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/register/vendor'), WAIT);
    expect(container.querySelector('input[inputmode="numeric"]')).not.toBeNull();
  });

  it('`app`: a plain browser gets the not-found page for the panels; the app\'s WebView gets the panel', async () => {
    useAuthStore.getState().setTokens({ accessToken: token('ADMIN') });
    const router = await open('app', '/admin');
    await vi.waitFor(() => expect(container.textContent).toContain('404'), WAIT);
    expect(router.state.location.pathname).toBe('/admin');
    expect(container.querySelector('[data-testid="AdminLayout"]')).toBeNull();
    act(() => root?.unmount());

    resetEmbedForTests();
    window.ReactNativeWebView = { postMessage: vi.fn() };
    await open('app', '/admin');
    await vi.waitFor(() => expect(container.querySelector('[data-testid="page"]')?.textContent).toBe('AdminOverviewPage'), WAIT);
  });

  describe('`admin` (P6)', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('a signed-in admin on `/` lands on the console', async () => {
      useAuthStore.getState().setTokens({ accessToken: token('ADMIN') });
      const router = await open('admin', '/');
      await vi.waitFor(() => expect(container.querySelector('[data-testid="page"]')?.textContent).toBe('AdminOverviewPage'), WAIT);
      expect(router.state.location.pathname).toBe('/admin');
    });

    it('a guest on `/` ends on the admin sign-in page: no register link, a forgot-password link', async () => {
      const router = await open('admin', '/');
      await vi.waitFor(() => expect(container.querySelector('[data-testid="admin-login"]')).not.toBeNull(), WAIT);
      expect(router.state.location.pathname).toBe('/login');
      expect(container.querySelector('a[href="/register"]')).toBeNull();
      expect(container.querySelector('a[href="/forgot-password"]')).not.toBeNull();
    });

    it('a session of another role does not go round between `/` and `/admin`: it is closed and the sign-in page shows', async () => {
      const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetcher);
      useAuthStore.getState().setTokens({ accessToken: token('VENDOR_USER') });
      const router = await open('admin', '/admin/vendors');
      await vi.waitFor(() => expect(container.querySelector('[data-testid="admin-login"]')).not.toBeNull(), WAIT);
      expect(router.state.location.pathname).toBe('/login');
      expect(useAuthStore.getState().principal).toBeNull();
      expect(fetcher.mock.calls.map(([url]) => url)).toContain('/api/v1/auth/logout');
    });

    it('the password pages and the invite are the shared ones', async () => {
      for (const [path, text] of [
        ['/forgot-password', 'input[type="email"]'],
        ['/reset-password?token=t', 'input[type="password"]'],
        // No token: the invite page's "invalid link" state, which points to the admin sign-in page.
        ['/admin-invite', 'a[href="/login"]'],
      ] as const) {
        await open('admin', path);
        await vi.waitFor(() => expect(container.querySelector(text)).not.toBeNull(), WAIT);
        act(() => root?.unmount());
        root = undefined;
      }
    });
  });
});
