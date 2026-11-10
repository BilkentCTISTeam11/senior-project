import { expect, test, type Page, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * TOUCH-01 (docs/tasks/TOUCH-01-phone-double-tap-and-input-zoom.md): on a touch phone every screen has
 * `touch-action: manipulation` (no double-tap zoom, pinch stays) and every visible text field is at least 16px (iOS never
 * focus-zooms). No database or real API: every /api/v1 call is answered here. Run with
 * `pnpm exec playwright test -c playwright.touch.config.ts`; TOUCH_SHOTS=<dir> also writes a screenshot per route.
 */
const shots = process.env.TOUCH_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (role: 'VENDOR_USER' | 'ADMIN') =>
  `${b64({ alg: 'none' })}.${b64({
    sub: `touch-${role}`,
    email: 'touch@test.local',
    role,
    vendorId: role === 'VENDOR_USER' ? 'v-touch' : undefined,
    vendorStatus: role === 'VENDOR_USER' ? 'APPROVED' : undefined,
    vendorRole: role === 'VENDOR_USER' ? 'OWNER' : undefined,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.x`;

function me(role: 'VENDOR_USER' | 'ADMIN') {
  const line = { used: 0, limit: null };
  return {
    id: `touch-${role}`,
    email: 'touch@test.local',
    name: 'Touch Test',
    role,
    emailVerified: true,
    onboardingSeen: true,
    locale: 'tr',
    createdAt: '2026-01-01T00:00:00.000Z',
    vendor:
      role === 'VENDOR_USER'
        ? { id: 'v-touch', status: 'APPROVED', companyName: 'Touch Mobilya', slug: 'touch-mobilya' }
        : null,
    entitlements: {
      plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' },
      rooms: line,
      designs: line,
      placementsPerDesign: line,
      captureEnabled: false,
      aiEnabled: false,
      aiAllowanceRemaining: 0,
      variantsEnabled: false,
    },
    consents: [],
  };
}

const card = {
  kind: 'OBJECT',
  id: 'prod-touch',
  slug: 'touch-sofa',
  name: 'Touch Sofa',
  price: 1000,
  currency: 'TRY',
  width: 2,
  depth: 1,
  height: 0.8,
  anchorType: 'FLOOR',
  thumbnailUrl: null,
  images: [],
  has3d: false,
  mountable: false,
  carriesItems: false,
  isBundle: false,
  bundleItemCount: 0,
  averageScore: 4.5,
  reviewCount: 3,
  vendor: { id: 'v-touch', slug: 'touch-mobilya', companyName: 'Touch Mobilya' },
  category: { id: 'c1', slug: 'koltuk', name: 'Koltuk' },
  modular: null,
};

const vendor = {
  id: 'v-touch',
  slug: 'touch-mobilya',
  companyName: 'Touch Mobilya',
  description: null,
  websiteUrl: null,
  averageRating: 4.5,
  ratingCount: 3,
  locations: [],
};

const product = {
  ...card,
  description: 'Test',
  fixtureType: 'NONE',
  materials: [],
  colours: [],
  styleTags: [],
  externalUrl: null,
  variants: [],
  asset: null,
  vendor,
  category: { id: 'c1', slug: 'koltuk', name: 'Koltuk', parent: null },
  otherFromVendor: [],
  modular: null,
  bundleMembers: [],
};

const stockPage = {
  items: [
    {
      kind: 'PRODUCT',
      id: 'prod-touch',
      productId: 'prod-touch',
      productName: 'Touch Sofa',
      productSku: 'TS-1',
      variantName: null,
      sku: 'TS-1',
      stock: 4,
      minStock: 2,
      leadTimeDays: 7,
      available: true,
      status: 'OK',
    },
  ],
  page: 1,
  pageSize: 20,
  total: 1,
  metrics: { totalSku: 1, critical: 0, outOfStock: 0, madeToOrder: 0 },
};

/** Per-path answers; anything not listed is an empty list (and the run fails if that crashes the page). */
function answer(path: string): unknown {
  if (path === '/map/locations' || path === '/categories' || path === '/home') return [];
  if (path === '/products')
    return {
      items: [card],
      page: 1,
      pageSize: 24,
      total: 1,
      facets: { colours: [], materials: [], styles: [], cities: [] },
    };
  if (/^\/products\/[^/]+$/.test(path)) return product;
  if (path === '/vendor/me')
    return {
      id: 'v-touch',
      companyName: 'Touch Mobilya',
      slug: 'touch-mobilya',
      status: 'APPROVED',
      decisionReason: null,
      decidedAt: null,
      memberRole: 'OWNER',
      locations: [],
      _count: { products: 1, inquiries: 0 },
      entitlements: {
        plan: { name: 'Ücretsiz', code: 'free' },
        activeListings: { used: 1, limit: null },
      },
    };
  if (/^\/(products|vendors)\/[^/]+\/reviews$/.test(path)) return [];
  if (path === '/vendor/stock') return stockPage;
  if (/^\/products\/[^/]+\/credits$/.test(path))
    return { productSlug: 'touch-sofa', productName: 'Touch Sofa', models: [], textures: [] };
  if (path === '/vendor/inquiries/overview')
    return {
      items: [],
      metrics: { total: 0, today: 0, unread: 0, awaiting: 0, priority: 0, routed: 0, closed: 0 },
      total: 0,
      limit: 50,
      hasMore: false,
    };
  if (path === '/vendor/team/notifications')
    return {
      events: ['newInquiry', 'newMessage'],
      channels: ['off', 'panel', 'email'],
      prefs: { newInquiry: 'panel', newMessage: 'email' },
    };
  if (path === '/vendor/team') return { members: [], invites: [] };
  if (path === '/admin/me')
    return {
      id: 'touch-ADMIN',
      name: 'Touch Admin',
      role: 'SUPER_ADMIN',
      areas: [
        'vendors',
        'catalog',
        'moderation',
        'content',
        'users',
        'settings',
        'admins',
        'audit',
      ],
      readOnly: false,
    };
  if (path === '/admin/products/moderation/counts')
    return { queue: 0, new: 0, update: 0, highRisk: 0, takenDown: 0 };
  if (path.startsWith('/admin/'))
    return { items: [], total: 0, limit: 50, offset: 0, hasMore: false };
  if (path === '/inquiries/unread-count') return { count: 0 };
  return { items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null };
}

async function mockApi(page: Page, role?: 'VENDOR_USER' | 'ADMIN') {
  if (role) {
    await page.addInitScript(
      ([key, value]) => localStorage.setItem(key!, value!),
      ['keyif.auth', JSON.stringify({ state: { accessToken: token(role) }, version: 0 })],
    );
  }
  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me')
      return role ? json(me(role)) : json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (process.env.TOUCH_LOG) console.log('API', route.request().method(), path + url.search);
    if (route.request().method() !== 'GET') return json({});
    return json(answer(path));
  });
}

type FieldReport = { tag: string; type: string; label: string; size: number };

/** Every visible text-like field with its computed font size. */
async function fields(page: Page): Promise<FieldReport[]> {
  return page.evaluate(() => {
    const skip = new Set([
      'checkbox',
      'radio',
      'range',
      'file',
      'color',
      'hidden',
      'submit',
      'button',
      'image',
      'reset',
    ]);
    return [...document.querySelectorAll('input, textarea, select')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
      })
      .filter((el) => !skip.has((el as HTMLInputElement).type))
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: (el as HTMLInputElement).type ?? '',
        label:
          el.getAttribute('aria-label') ??
          el.getAttribute('name') ??
          el.id ??
          el.getAttribute('placeholder') ??
          '',
        size: parseFloat(getComputedStyle(el).fontSize),
      }));
  });
}

const css = (page: Page, selector: string, prop: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

async function overflow(page: Page) {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

const routes: { name: string; path: string; role?: 'VENDOR_USER' | 'ADMIN'; ready: string }[] = [
  { name: 'home', path: '/', ready: 'main, #root >> *' },
  { name: 'search', path: '/search', ready: 'input:visible' },
  { name: 'product', path: '/p/touch-sofa', ready: 'main, #root >> *' },
  { name: 'login', path: '/login', ready: 'input:visible' },
  { name: 'register-user', path: '/register/user', ready: 'input:visible' },
  { name: 'forgot-password', path: '/forgot-password', ready: 'input:visible' },
  { name: 'vendor-stock', path: '/vendor/stock', role: 'VENDOR_USER', ready: 'main, #root >> *' },
  { name: 'vendor-inbox', path: '/vendor/inbox', role: 'VENDOR_USER', ready: 'main, #root >> *' },
  {
    name: 'vendor-settings',
    path: '/vendor/settings',
    role: 'VENDOR_USER',
    ready: 'main, #root >> *',
  },
  { name: 'admin-products', path: '/admin/products', role: 'ADMIN', ready: 'main, #root >> *' },
  {
    name: 'admin-modular',
    path: '/admin/modular-systems/new',
    role: 'ADMIN',
    ready: 'main, #root >> *',
  },
];

test.describe('phone touch rules', () => {
  for (const r of routes) {
    test(`${r.name}: touch-action and 16px fields`, async ({ page }, info) => {
      const touch = info.project.name !== 'desktop';
      await mockApi(page, r.role);
      await page.goto(r.path);
      await page.locator(r.ready).first().waitFor();
      await page.waitForTimeout(800);
      // A crashed page (React Router's default error screen or a panel error boundary) would pass vacuously.
      await expect(page.getByText('Unexpected Application Error')).toHaveCount(0);
      await expect(page.locator('#root')).not.toBeEmpty();
      // touch-action is generic (all projects): double-tap zoom off, pinch and pan kept.
      for (const sel of ['html', 'body', '#root'])
        expect(await css(page, sel, 'touch-action')).toBe('manipulation');
      // -webkit-touch-callout is not exposed by getComputedStyle/CSSOM in the test browsers: check the served stylesheet.
      expect(await (await page.request.get('/src/styles.css')).text()).toMatch(
        /button,\s*\[role=['"]?button['"]?\]\s*\{[^}]*-webkit-touch-callout:\s*none/,
      );
      expect(
        await page.evaluate(() =>
          document.querySelector('meta[name=viewport]')?.getAttribute('content'),
        ),
      ).toBe('width=device-width, initial-scale=1.0, viewport-fit=cover');

      const list = await fields(page);
      if (touch) {
        for (const f of list)
          expect(f.size, `${r.name} ${f.tag}[${f.type}] ${f.label}`).toBeGreaterThanOrEqual(16);
        expect(await overflow(page), `${r.name} horizontal overflow`).toBeLessThanOrEqual(1);
      }
      info.annotations.push({
        type: 'fields',
        description: `${r.name}: ${list.length} visible (${list.map((f) => f.size).join(',')})`,
      });
      // Last: a full-page capture resizes the emulated viewport and drops Chromium's touch emulation (pointer: coarse).
      if (shots)
        await page.screenshot({
          path: join(shots, `${info.project.name}-${r.name}.png`),
          fullPage: true,
        });
    });
  }

  test('an injected 10px field is raised on touch and left alone with a fine pointer', async ({
    page,
  }, info) => {
    await mockApi(page);
    await page.goto('/login');
    await page.locator('input').first().waitFor();
    const sizes = await page.evaluate(() => {
      const host = document.createElement('div');
      host.innerHTML =
        '<input class="text-[10px]" aria-label="a"><textarea class="text-xs" aria-label="b"></textarea><select class="text-[13px]" aria-label="c"><option>x</option></select><input type="checkbox" class="text-[10px]" aria-label="d">';
      document.body.append(host);
      return [...host.children].map((el) => parseFloat(getComputedStyle(el).fontSize));
    });
    if (info.project.name === 'desktop') {
      expect(sizes[0]).toBeLessThan(16);
      expect(sizes[2]).toBeLessThan(16);
    } else {
      expect(sizes.slice(0, 3).every((s) => s >= 16)).toBe(true);
    }
  });
});
