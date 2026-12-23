// @vitest-environment jsdom
// Phase P5 of docs/architecture/subdomains-partner-admin.md: the partner host's pages, the "Satıcı ol" hand-off from the
// consumer register page and the links that cross hosts. jsdom's page is on `localhost`; `VITE_SURFACE_HOSTS` decides
// which surface that is.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommerceOnly } from '../../auth/RequireAuth';
import { useAuthStore } from '../../auth/auth.store';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { SurfaceLink } from '../../surface/crossSurface';
import { RegisterChoicePage } from '../auth/RegisterChoicePage';
import { RegisterVendorPage } from '../auth/RegisterVendorPage';
import { VendorSubmittedPage } from '../auth/VendorSubmittedPage';
import { PartnerLandingPage } from './PartnerLandingPage';
import { PartnerRegisterAlias } from './PartnerRegisterAlias';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.unstubAllEnvs();
  useAuthStore.getState().clear();
});

const CONSUMER = 'consumer=localhost;partner=partner.test;admin=admin.test';
const PARTNER = 'partner=localhost;consumer=shop.test;admin=admin.test';
const port = () => (window.location.port ? `:${window.location.port}` : '');
const token = (role: string) => `h.${btoa(JSON.stringify({ sub: 'u1', email: 'u@test.local', role, exp: Date.now() / 1000 + 600 }))}.s`;

async function open(routes: RouteObject[], path: string, hosts?: string) {
  if (hosts) vi.stubEnv('VITE_SURFACE_HOSTS', hosts);
  await i18n.changeLanguage('tr');
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const container = document.createElement('div');
  document.body.append(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  await act(async () => {
    root = createRoot(container);
    root.render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  return { container, router };
}
const linkNamed = (c: HTMLElement, text: string) => [...c.querySelectorAll('a')].find((a) => a.textContent?.includes(text));

describe('"Satıcı ol" on the consumer register page (3.5)', () => {
  const routes = [{ path: '/register', element: <RegisterChoicePage /> }];

  it('flag off: today\'s card, an in-app link to the vendor form', async () => {
    const { container } = await open(routes, '/register');
    const card = linkNamed(container, i18n.t('register.vendor.title'))!;
    expect(card.getAttribute('href')).toBe('/register/vendor');
    expect(container.textContent).not.toContain(i18n.t('partner.handoff.title'));
  });

  it('consumer host: a same-tab link to the partner landing carrying only `lng` and `src`', async () => {
    const { container } = await open(routes, '/register', CONSUMER);
    const card = linkNamed(container, 'Satıcı ol')!;
    const url = new URL(card.getAttribute('href')!);
    expect(url.origin).toBe(`http://partner.test${port()}`);
    expect(url.pathname).toBe('/');
    expect([...url.searchParams.keys()].sort()).toEqual(['lng', 'src']);
    expect(url.searchParams.get('lng')).toBe('tr');
    expect(url.searchParams.get('src')).toBe('register');
    expect(card.getAttribute('target')).toBeNull();
    // The buyer card stays an in-app link.
    expect(linkNamed(container, i18n.t('register.user.title'))!.getAttribute('href')).toBe('/register/user');
  });

  it('the language follows the page', async () => {
    const { container } = await open(routes, '/register', CONSUMER);
    await act(async () => void (await i18n.changeLanguage('en')));
    const card = linkNamed(container, en.partner.handoff.title)!;
    expect(new URL(card.getAttribute('href')!).searchParams.get('lng')).toBe('en');
    await i18n.changeLanguage('tr');
  });
});

describe('partner landing', () => {
  const routes = [{ path: '/', element: <PartnerLandingPage /> }];

  it('a guest sees "Başvur" and "Giriş yap"; the storefront link goes to the consumer host', async () => {
    const { container } = await open(routes, '/', PARTNER);
    expect(container.querySelector('h1')?.textContent).toBe(tr.partner.landing.title);
    expect(linkNamed(container, 'Başvur')!.getAttribute('href')).toBe('/register/vendor');
    expect(linkNamed(container, 'Giriş yap')!.getAttribute('href')).toBe('/login');
    expect(linkNamed(container, tr.partner.landing.toStorefront)!.getAttribute('href')).toBe(`http://shop.test${port()}/`);
  });

  it('a signed-in vendor gets the way into the portal instead', async () => {
    useAuthStore.getState().setTokens({ accessToken: token('VENDOR_USER') });
    const { container } = await open(routes, '/', PARTNER);
    expect(linkNamed(container, tr.partner.landing.toPanel)!.getAttribute('href')).toBe('/vendor');
    expect(linkNamed(container, 'Başvur')).toBeUndefined();
  });
});

describe('partner `/register` is the vendor application', () => {
  it('redirects to /register/vendor and keeps the query', async () => {
    const { router } = await open(
      [
        { path: '/register', element: <PartnerRegisterAlias /> },
        { path: '/register/vendor', element: <p>form</p> },
      ],
      '/register?src=register',
      PARTNER,
    );
    expect(router.state.location.pathname).toBe('/register/vendor');
    expect(router.state.location.search).toBe('?src=register');
  });
});

describe('vendor application copy', () => {
  it('partner host: application wording and the e-mail hint', async () => {
    const { container } = await open([{ path: '/register/vendor', element: <RegisterVendorPage /> }], '/register/vendor', PARTNER);
    expect(container.querySelector('h1')?.textContent).toBe(tr.partner.apply.heading);
    expect(container.textContent).toContain(tr.partner.apply.emailHint);
    expect(container.textContent).toContain(tr.partner.apply.intro);
    expect(container.textContent).not.toContain(tr.register.vendor.intro);
  });

  it('flag off: today\'s wording', async () => {
    const { container } = await open([{ path: '/register/vendor', element: <RegisterVendorPage /> }], '/register/vendor');
    expect(container.querySelector('h1')?.textContent).toBe(tr.register.vendor.heading);
    expect(container.textContent).not.toContain(tr.partner.apply.emailHint);
  });

  it('submitted page on the partner host: "keep browsing" goes to the consumer host', async () => {
    const { container } = await open([{ path: '/s', element: <VendorSubmittedPage /> }], '/s', PARTNER);
    expect(container.textContent).toContain(tr.partner.apply.submittedBody);
    expect(linkNamed(container, tr.gate.keepBrowsing)!.getAttribute('href')).toBe(`http://shop.test${port()}/`);
  });
});

describe('the partner copy promises no plan, price, free tier or trial (D3) and follows the brand rules', () => {
  const banned = [
    /ücretsiz/i, /deneme/i, /bedava/i, /\bfree\b/i, /\btrial\b/i, /\bpro\b/i, /\bbusiness plan/i, /\bplan/i, /fiyat/i, /\bprice/i,
    /\d/, /[$€₺]/, /\bTL\b/, /keşfedin/i, /devrim/i, /tek tıkla/i, /hayalinizdeki/i, /inanılmaz/i, /hemen şimdi/i, /yapay zek/i,
  ];
  const texts = (block: unknown): string[] =>
    typeof block === 'string' ? [block] : Object.values(block as Record<string, unknown>).flatMap(texts);

  it.each([
    ['tr', tr],
    ['en', en],
  ] as const)('%s', (_lang, locale) => {
    const all = [...texts(locale.partner), locale.apiErrors.WRONG_SURFACE];
    for (const text of all) for (const word of banned) expect(text, text).not.toMatch(word);
  });

  // GENEL-01 (z8tj1j5zub): any address works, Gmail too; the only rule is one account per address.
  it.each([
    ['tr', tr, /iş e-?posta/i, /ayrı bir e-posta/],
    ['en', en, /(business|work|company) e-?mail/i, /separate e-mail/],
  ] as const)('%s: asks for a separate e-mail, not a business one', (_lang, locale, business, separate) => {
    for (const text of texts(locale.partner)) expect(text, text).not.toMatch(business);
    const { landing, apply, wrongSurface } = locale.partner;
    for (const text of [landing.emailNote, apply.emailHint, apply.errors.EMAIL_TAKEN, wrongSurface.buyerAccount]) expect(text, text).toMatch(separate);
    for (const text of [landing.emailNote, apply.emailHint, apply.errors.EMAIL_TAKEN]) expect(text, text).toContain('Gmail');
  });

  it('both languages have the same keys', () => {
    const keys = (block: unknown, prefix = ''): string[] =>
      typeof block === 'string' ? [prefix] : Object.entries(block as Record<string, unknown>).flatMap(([k, v]) => keys(v, `${prefix}.${k}`));
    expect(keys(en.partner)).toEqual(keys(tr.partner));
  });
});

describe('links and redirects across hosts', () => {
  it('SurfaceLink: an in-app link when the split is off, a plain <a> to the other host when it is on', async () => {
    const routes = [{ path: '/', element: <SurfaceLink surface="consumer" to="/p/sofa" state={{ x: 1 }}>sofa</SurfaceLink> }];
    let { container } = await open(routes, '/');
    expect(linkNamed(container, 'sofa')!.getAttribute('href')).toBe('/p/sofa');
    act(() => root?.unmount());
    root = undefined;
    ({ container } = await open(routes, '/', PARTNER));
    expect(linkNamed(container, 'sofa')!.getAttribute('href')).toBe(`http://shop.test${port()}/p/sofa`);
  });

  it('CommerceOnly: flag off, a vendor on the storefront goes to /vendor in this app', async () => {
    useAuthStore.getState().setTokens({ accessToken: token('VENDOR_USER') });
    const { router } = await open(
      [
        { path: '/', element: <CommerceOnly><p>store</p></CommerceOnly> },
        { path: '/vendor', element: <p>portal</p> },
      ],
      '/',
    );
    expect(router.state.location.pathname).toBe('/vendor');
  });

  it('CommerceOnly: on the consumer host, a vendor session is sent to the partner host with a full page load', async () => {
    const replace = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, hostname: original.hostname, protocol: original.protocol, port: original.port, replace } });
    try {
      useAuthStore.getState().setTokens({ accessToken: token('VENDOR_USER') });
      const { container } = await open([{ path: '/', element: <CommerceOnly><p>store</p></CommerceOnly> }], '/', CONSUMER);
      expect(replace).toHaveBeenCalledWith(`http://partner.test${port()}/vendor`);
      expect(container.textContent).not.toContain('store');
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });
});
