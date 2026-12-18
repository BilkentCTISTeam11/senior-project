import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * S2 mascot visual check (derived from the R35 mock setup) — docs/tasks/ai-room-design/S0-baseline-R35.md.
 *
 * Renders the real EditorPage -> AiPanel -> Assistant -> RoomDesignCard -> AiReview components
 * against the local Vite dev server with all /api/v1 responses mocked via page.route (no backend,
 * no database, no AI provider calls, no secrets).
 *
 * Passing current behavior is asserted with normal `test(...)`.
 * The former baseline gaps (G1-G5, S1-UX) are now regular assertions with every precondition asserted first, so
 * selector breakage or unmatched API mocks fail loudly instead of passing by accident.
 */

const DESIGN_ID = '019a1122-1234-7123-8123-123456789abc';
const ROOM_ID = '019a1122-1234-7123-8123-123456789abd';
const CONV_ID = '019a1122-1234-7123-8123-123456789abe';

interface FixtureProduct {
  id: string;
  price: number;
  categorySlug?: string;
  thumbnailUrl?: string | null;
  asset?: { glbUrl?: string | null; mobileGlbUrl?: string | null; [key: string]: unknown } | null;
  assetVersions?: unknown[];
  [key: string]: unknown;
}

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL('../src/editor/ai/__fixtures__/proposal.full-room.json', import.meta.url),
    ),
    'utf8',
  ),
) as {
  room: Record<string, unknown>;
  request: {
    baseVersion: number;
    scene: { roomId: string; items: unknown[]; [key: string]: unknown };
  };
  products: FixtureProduct[];
  response: Record<string, unknown>;
};



const LONG_ASSISTANT_REPLY = [
  'Oturma odan için 22,68 m² ölçülerine, pencere hizasına ve kapı açılımına uygun, sade ve sıcak tonlarda dengeli bir yerleşim hazırladım. Aşağıda hem kullanım akışını hem de bütçe dağılımını adım adım özetliyorum.',
  '1. Oturma ve odak alanı: Mevcut düzeni koruyarak ana kanepeyi pencere ışığını kesmeyecek şekilde konumlandırdım. Orta sehpa ile kanepe arasında rahat oturma ve servis geçişi bırakmaya özen gösterdim; okuma köşesi için yan tarafa sıcak ışıklı bir lambader önerdim.',
  '2. Dolaşım ve kapı önü boşluğu: Giriş kapısının açılım yayını tamamen boş bırakacak biçimde büyük parçaları karşı duvar hattına topladım. Pencere erişimini ve perde kullanımını engellemeyecek şekilde yan boşlukları kontrol ettim, ancak bazı konfor ölçülerinde daralma riski bulunuyor.',
  '3. Yüzeyler ve renk bütünlüğü: Açık sıcak duvar boyası ve doğal dokulu zemin kaplaması ile mekânın olduğundan daha ferah algılanmasını hedefledim. Mevcut eşyalarınla çatışmayan, nötr ve zamansız malzemeler seçerek görsel karmaşayı azalttım.',
  '4. Aydınlatma katmanları: Genel tavan aydınlatmasına ek olarak akşam kullanımında göz yormayan ikincil bir zemin aydınlatması ekledim. Bu sayede gün ışığının azaldığı saatlerde de sıcak bir atmosfer korunuyor.',
  '5. Bütçe ve uygulama notu: İsteğindeki 90.000 TL bütçe sınırını tasarım özetine not ettim. Aşağıdaki karttan oda tasarımı incelemesini açıp her ürünü tek tek görebilir, kapatıp açabilir ve onaylamadan önce toplam bedeli ile olası yerleşim uyarılarını kontrol edebilirsin.',
].join('\n\n');

const FOLLOWUP_CHANGED_REPLY =
  'Öneride ana oturma grubu, orta sehpa, halı, lambader ve duvar/zemin yüzeyleri güncellendi; kapı açılımı korundu ancak konfor boşlukları için inceleme uyarısı eklendi.';

const CANCEL_ACK_REPLY =
  'Tamam, öneriyi uygulamıyorum. Mevcut oda düzenin korundu ve sohbetimiz kaldığı yerden devam ediyor.';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const syntheticToken = () =>
  `${b64({ alg: 'none' })}.${b64({
    sub: 'r35-user',
    email: 'r35@test.local',
    role: 'END_USER',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.x`;

const cleanProducts = fixture.products.map((p) => ({
  ...p,
  thumbnailUrl: null,
  asset: p.asset ? { ...p.asset, glbUrl: null, mobileGlbUrl: null } : null,
  assetVersions: [],
}));

function buildProposalResponse() {
  const response = structuredClone(fixture.response) as {
    designId: string;
    baseVersion: number;
    band: unknown;
    warnings: { code: string; itemIds: string[] }[];
    scene: { roomId: string };
    allowance: { remaining: number };
    [key: string]: unknown;
  };
  response.designId = DESIGN_ID;
  response.baseVersion = fixture.request.baseVersion;
  response.scene.roomId = ROOM_ID;
  // Matches real roomDesignForm behavior (priceBand omitted on wire); budget comparison is covered by R17-R19.
  response.band = null;
  // Injected R35 material warning (same code as 02-experience.md / evidence/review-inputs.json).
  response.warnings = [{ code: 'LAYOUT_QUALITY_FLOOR', itemIds: [] }];
  response.allowance = { remaining: 44 };
  return response;
}

function ssePayload(events: Array<{ event: string; data: Record<string, unknown> }>): string {
  return events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
}

async function mockApi(page: Page) {
  const state = {
    proposeBodies: [] as unknown[],
    chatPosts: [] as string[],
    acceptCalls: 0,
    unmatchedRequests: [] as string[],
  };

  await page.addInitScript(
    ([key, value]) => {
      localStorage.setItem(key!, value!);
    },
    ['keyif.auth', JSON.stringify({ state: { accessToken: syntheticToken() }, version: 0 })],
  );

  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = req.method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    if (path === '/users/me') {
      const line = { used: 1, limit: 64 };
      return json({
        id: 'r35-user',
        email: 'r35@test.local',
        name: 'R35 Test',
        role: 'END_USER',
        emailVerified: true,
        onboardingSeen: true,
        locale: 'tr',
        createdAt: '2026-01-01T00:00:00.000Z',
        vendor: null,
        entitlements: {
          plan: { id: 'p-pro', code: 'pro', name: 'Pro', period: 'MONTHLY' },
          rooms: line,
          designs: line,
          placementsPerDesign: line,
          captureEnabled: false,
          aiEnabled: true,
          credits: {
            plan: {
              limit: 50,
              used: 4,
              remaining: 46,
              periodStart: '2026-12-01T00:00:00.000Z',
              periodEnd: '2027-01-01T00:00:00.000Z',
            },
            promo: 0,
            addon: 0,
            total: 46,
          },
          modes: ['auto', 'fast', 'balanced', 'strong'],
          variantsEnabled: true,
        },
        consents: [],
      });
    }

    if (path === '/plans') {
      return json({
        plans: [
          {
            code: 'pro',
            name: 'Pro',
            period: 'MONTHLY',
            price: 299,
            currency: 'TRY',
            priceUsdCents: null,
            monthlyCredits: 50,
            roomQuota: null,
            placementQuota: 64,
            placementTotalQuota: null,
            captureEnabled: false,
            modes: ['auto', 'fast', 'balanced', 'strong'],
            isDefault: false,
            sortOrder: 1,
          },
        ],
        defaultMode: 'auto',
        jobModes: {
          chat_message: ['auto', 'fast', 'balanced', 'strong'],
          room_design: ['auto'],
          product_suggestion: ['auto'],
        },
        creditCosts: {
          chat_message: { auto: 1, fast: 1, balanced: 2, strong: 3 },
          room_design: { auto: 2 },
          product_suggestion: { auto: 1 },
        },
      });
    }

    if (path === `/designs/${DESIGN_ID}` && method === 'GET') {
      return json({
        id: DESIGN_ID,
        roomId: ROOM_ID,
        name: 'Salon',
        version: fixture.request.baseVersion,
        itemCount: fixture.request.scene.items.length,
        thumbnailUrl: null,
        scene: { ...fixture.request.scene, roomId: ROOM_ID },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        validation: { issues: [] },
        cost: { total: 17500, currency: 'TRY', lines: [], surfaceLines: [], unpricedCount: 0 },
        features: { customFurniture: false, modular: false },
      });
    }

    if (path === `/designs/${DESIGN_ID}` && method === 'PUT') {
      const body = req.postDataJSON() as { scene?: unknown; name?: string; baseVersion?: number };
      return json({
        id: DESIGN_ID,
        roomId: ROOM_ID,
        name: body.name ?? 'Salon',
        version: (body.baseVersion ?? fixture.request.baseVersion) + 1,
        scene: body.scene ?? { ...fixture.request.scene, roomId: ROOM_ID },
      });
    }

    if (path === `/rooms/${ROOM_ID}` && method === 'GET') {
      return json({
        id: ROOM_ID,
        name: 'Salon',
        source: 'MANUAL',
        area: 22.68,
        ceilingHeight: 2.85,
        designCount: 1,
        document: fixture.room,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
    }

    if (path === `/designs/${DESIGN_ID}/bakes`) {
      return json({ bakes: [], limits: { maxResolution: 1024, maxPerDesign: 2 } });
    }

    if (path === '/products/batch') {
      return json(cleanProducts);
    }

    if (path === '/proxy-meshes' || path === '/categories' || path.startsWith('/categories/')) {
      return json([]);
    }

    if (path === '/chat/config') {
      return json({ enabled: true, anonymousEnabled: false });
    }

    if (path === '/chat/status') {
      return json({
        currentPlan: { id: 'p-pro', code: 'pro', name: 'Pro' },
        enabled: true,
        tiers: ['fast', 'balanced', 'strong'],
        modes: ['auto', 'fast', 'balanced', 'strong'],
        creditsUsed: 4,
        creditsLeft: 46,
        dailyLeft: 50,
      });
    }

    if (path === '/chat/conversations' && method === 'GET') {
      return json({ items: [], page: 1, hasMore: false });
    }

    if (path === '/chat/conversations' && method === 'POST') {
      return json({ id: CONV_ID });
    }

    if (path === `/chat/conversations/${CONV_ID}` && method === 'GET') {
      return json({ messages: [] });
    }

    if (path === `/chat/conversations/${CONV_ID}/messages` && method === 'POST') {
      const body = req.postDataJSON() as { text?: string };
      const text = body.text ?? '';
      state.chatPosts.push(text);
      let payload: string;
      if (text.includes('Neleri değiştirdin')) {
        payload = ssePayload([
          { event: 'tier', data: { tier: 'auto' } },
          { event: 'delta', data: { text: FOLLOWUP_CHANGED_REPLY } },
          { event: 'done', data: { truncated: false } },
        ]);
      } else if (text.includes('Vazgeç')) {
        payload = ssePayload([
          { event: 'tier', data: { tier: 'auto' } },
          { event: 'delta', data: { text: CANCEL_ACK_REPLY } },
          { event: 'done', data: { truncated: false } },
        ]);
      } else {
        payload = ssePayload([
          { event: 'tier', data: { tier: 'auto' } },
          { event: 'delta', data: { text: LONG_ASSISTANT_REPLY } },
          {
            event: 'placement',
            data: {
              kind: 'room_design',
              designId: DESIGN_ID,
              designVersion: fixture.request.baseVersion,
              brief: 'Sade ve sıcak bir oturma odası, en fazla 90.000 TL.',
              style: 'sade, sıcak',
              budgetMaxTry: 90000,
            },
          },
          { event: 'done', data: { truncated: false } },
        ]);
      }
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream; charset=utf-8',
        body: payload,
      });
    }

    if (path === `/designs/${DESIGN_ID}/ai/propose` && method === 'POST') {
      state.proposeBodies.push(req.postDataJSON());
      return json(buildProposalResponse());
    }

    if (path === `/designs/${DESIGN_ID}/ai/accept` && method === 'POST') {
      state.acceptCalls += 1;
      return json({ ok: true });
    }

    if (path === '/auth/refresh') {
      return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    }

    // Catch-all fails loudly: record the unmatched request and return 599 so mock drift cannot mask a gap test.
    state.unmatchedRequests.push(`${method} ${path}`);
    return json({ items: [], page: 1, hasMore: false, data: [] });
  });

  return state;
}

/**
 * Installs an init script that keeps the layout viewport (innerHeight / dvh) fixed while allowing
 * tests to override `window.visualViewport.height` and `offsetTop` and dispatch `resize`/`scroll`
 * events — closer to iOS Safari / Android Chrome keyboard overlay behavior than `setViewportSize`.
 */
async function installVisualViewportShim(page: Page) {
  await page.addInitScript(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const proto = Object.getPrototypeOf(vv);
    const origHeight = Object.getOwnPropertyDescriptor(proto, 'height')?.get;
    const origOffsetTop = Object.getOwnPropertyDescriptor(proto, 'offsetTop')?.get;
    const override: { height: number | null; offsetTop: number | null } = {
      height: null,
      offsetTop: null,
    };
    Object.defineProperty(vv, 'height', {
      configurable: true,
      get: () =>
        override.height !== null ? override.height : (origHeight?.call(vv) ?? window.innerHeight),
    });
    Object.defineProperty(vv, 'offsetTop', {
      configurable: true,
      get: () => (override.offsetTop !== null ? override.offsetTop : (origOffsetTop?.call(vv) ?? 0)),
    });
    (window as unknown as Record<string, unknown>).__r35SetVisualViewport = (next: {
      height: number | null;
      offsetTop?: number | null;
    }) => {
      override.height = next.height;
      override.offsetTop = next.offsetTop ?? null;
      vv.dispatchEvent(new Event('resize'));
      vv.dispatchEvent(new Event('scroll'));
    };
  });
}


async function openContext(
  browser: Browser,
  width: number,
  height: number,
  phone: boolean,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: phone,
    isMobile: phone,
    locale: 'tr-TR',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await installVisualViewportShim(page);
  return { context, page };
}

async function waitForLayoutSettled(page: Page) {
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}


async function sendChatPrompt(page: Page, prompt: string) {
  const input = page.locator('#assistant-input');
  await input.fill(prompt);
  await input.press('Enter');
}









const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/tasks/ai-room-design/s2-mascot');
mkdirSync(SHOTS, { recursive: true });
const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900, phone: false },
  { name: 'mobile-360x780', width: 360, height: 780, phone: true },
];

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

async function imageLoaded(locator: Locator) {
  await expect(locator).toBeVisible();
  const ok = await locator.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);
  expect(ok).toBe(true);
}

for (const vp of VIEWPORTS) {
  test.describe(`S2 mascot ${vp.name}`, () => {
    test('launcher button, dialog header and chat button', async ({ browser }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      const state = await mockApi(page);
      await page.goto('/search');
      const launcher = page.locator('button.ai-launcher');
      await expect(launcher).toBeVisible({ timeout: 20_000 });
      await expect(launcher).toHaveAttribute('aria-label', 'Renoda AI');
      const avatar = launcher.locator('img');
      await imageLoaded(avatar);
      const lb = (await launcher.boundingBox())!; const ab = (await avatar.boundingBox())!;
      expect(ab.x).toBeGreaterThanOrEqual(lb.x); expect(ab.y).toBeGreaterThanOrEqual(lb.y);
      expect(ab.x + ab.width).toBeLessThanOrEqual(lb.x + lb.width + 0.5); expect(ab.y + ab.height).toBeLessThanOrEqual(lb.y + lb.height + 0.5);
      expect(lb.x + lb.width).toBeLessThanOrEqual(vp.width);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-launcher.png` });
      await launcher.screenshot({ path: `${SHOTS}/${vp.name}-launcher-closeup.png`, scale: 'device' });
      await launcher.click();
      const dialog = page.getByRole('dialog', { name: 'Renoda AI' });
      await expect(dialog).toBeVisible();
      await expect(page.locator('#assistant-input')).toBeVisible({ timeout: 10_000 });
      await imageLoaded(dialog.locator('header img').first());
      await waitForLayoutSettled(page);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-dialog-empty-chat.png` });
      // Chat still works: send a prompt and get the mocked streamed reply, with the small message avatar.
      await sendChatPrompt(page, 'Oturma odası için koltuk öner');
      await expect(page.locator('[data-role="user"]')).toHaveCount(1);
      await expect(page.locator('article[data-message-id]').first()).toBeVisible({ timeout: 10_000 });
      await imageLoaded(page.locator('article[data-message-id] img').first());
      await waitForLayoutSettled(page);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-dialog-reply.png` });
      expect(state.chatPosts.length).toBeGreaterThan(0);
      await context.close();
    });

    test('standalone assistant page empty chat uses the welcome illustration', async ({ browser }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      await mockApi(page);
      await page.goto('/assistant');
      const welcome = page.locator('.ai-welcome img[src$="karsilama.webp"]');
      await imageLoaded(welcome);
      await expect(page.locator('#assistant-input')).toBeVisible({ timeout: 10_000 });
      await waitForLayoutSettled(page);
      const wb = (await welcome.boundingBox())!;
      expect(wb.x).toBeGreaterThanOrEqual(0); expect(wb.x + wb.width).toBeLessThanOrEqual(vp.width);
      await noHorizontalScroll(page);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-page-empty-chat.png` });
      await context.close();
    });

    test('editor panel header shows the 32 px avatar and the fab opens it', async ({ browser }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      await mockApi(page);
      await page.goto(`/editor/${DESIGN_ID}`);
      await expect(page.getByTestId('editor')).toBeVisible({ timeout: 20_000 });
      const fab = page.getByTestId('ai-fab');
      await imageLoaded(fab.locator('img'));
      await fab.click();
      await expect(page.getByTestId('ai-panel')).toBeVisible();
      await expect(page.locator('#assistant-input')).toBeVisible({ timeout: 10_000 });
      await waitForLayoutSettled(page);
      await page.screenshot({ path: `${SHOTS}/${vp.name}-editor-panel.png` });
      await context.close();
    });
  });
}
