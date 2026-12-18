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
 * Case R35 (P0 mobile) baseline — docs/tasks/ai-room-design/S0-baseline-R35.md.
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

const REFERENCE_VIEWPORTS = [
  { name: '390x844', width: 390, height: 844, phone: true },
  { name: '360x780', width: 360, height: 780, phone: true },
  { name: '768x1024', width: 768, height: 1024, phone: false },
  { name: '1280x720', width: 1280, height: 720, phone: false },
  { name: '1440x900', width: 1440, height: 900, phone: false },
] as const;

/** ~45% height reduction (leaving 55%) used for both reduced-viewport stress and visualViewport overlay height. */
const reducedViewportHeight = (height: number) => Math.round(height * 0.55);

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
        // main validates the catalogue (isPlanCatalogue): the add-on block is required
        addon: { blockCredits: 50, blockPriceTry: 199, blockPriceUsdCents: 499, webUsageCapUsdCents: 2000 },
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
    return json({ error: 'UNMATCHED_R35_MOCK_ROUTE', method, path }, 599);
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

async function setVisualViewportOverlay(
  page: Page,
  next: { height: number | null; offsetTop?: number | null },
) {
  await page.evaluate((payload) => {
    const fn = (
      window as unknown as {
        __r35SetVisualViewport?: (arg: { height: number | null; offsetTop?: number | null }) => void;
      }
    ).__r35SetVisualViewport;
    if (!fn) throw new Error('R35 visualViewport shim not installed');
    fn(payload);
  }, next);
  await waitForLayoutSettled(page);
}

interface ElementVisibility {
  present: boolean;
  visiblePct: number;
  x: number;
  y: number;
  w: number;
  h: number;
  clipped: boolean;
  coveredByStickyFooter?: boolean;
}

/**
 * Computes exact visible percentage of a matched Locator's DOM box intersected with the visual
 * viewport (including `visualViewport.offsetTop`/`offsetLeft`) and every overflow-clipping or
 * scrolling ancestor (optionally subtracting the review sticky footer).
 */
async function measureLocator(
  locator: Locator,
  checkFooterOverlap = false,
): Promise<ElementVisibility> {
  if ((await locator.count()) === 0) {
    return { present: false, visiblePct: 0, x: 0, y: 0, w: 0, h: 0, clipped: false };
  }
  return locator.evaluate((el, checkFooter) => {
    const htmlEl = el as HTMLElement;
    const r = htmlEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
      return {
        present: true,
        visiblePct: 0,
        x: Math.round(r.left),
        y: Math.round(r.top),
        w: Math.round(r.width),
        h: Math.round(r.height),
        clipped: true,
      };
    }

    const vv = window.visualViewport;
    const vvLeft = vv?.offsetLeft ?? 0;
    const vvTop = vv?.offsetTop ?? 0;
    const vw = vv?.width ?? window.innerWidth;
    const vh = vv?.height ?? window.innerHeight;
    let clipLeft = vvLeft;
    let clipTop = vvTop;
    let clipRight = vvLeft + vw;
    let clipBottom = vvTop + vh;

    let cur: HTMLElement | null = htmlEl.parentElement;
    while (cur && cur !== document.documentElement) {
      const cs = getComputedStyle(cur);
      const clips =
        cur.tagName === 'DIALOG' ||
        ['hidden', 'clip', 'scroll', 'auto'].includes(cs.overflow) ||
        ['hidden', 'clip', 'scroll', 'auto'].includes(cs.overflowX) ||
        ['hidden', 'clip', 'scroll', 'auto'].includes(cs.overflowY);
      if (clips) {
        const pr = cur.getBoundingClientRect();
        const bl = parseFloat(cs.borderLeftWidth) || 0;
        const bt = parseFloat(cs.borderTopWidth) || 0;
        const innerLeft = pr.left + bl;
        const innerTop = pr.top + bt;
        const innerRight = cur.clientWidth > 0 ? innerLeft + cur.clientWidth : pr.right;
        const innerBottom = cur.clientHeight > 0 ? innerTop + cur.clientHeight : pr.bottom;
        clipLeft = Math.max(clipLeft, innerLeft);
        clipTop = Math.max(clipTop, innerTop);
        clipRight = Math.min(clipRight, innerRight);
        clipBottom = Math.min(clipBottom, innerBottom);
      }
      cur = cur.parentElement;
    }

    let coveredByStickyFooter = false;
    if (checkFooter) {
      const footer = document.querySelector<HTMLElement>('[data-testid="ai-footer"]');
      if (footer && !footer.contains(htmlEl)) {
        const fr = footer.getBoundingClientRect();
        if (fr.height > 0 && fr.top < clipBottom) {
          if (r.bottom > fr.top && r.top < fr.bottom) coveredByStickyFooter = true;
          clipBottom = Math.min(clipBottom, fr.top);
        }
      }
    }

    const visW = Math.max(0, Math.min(r.right, clipRight) - Math.max(r.left, clipLeft));
    const visH = Math.max(0, Math.min(r.bottom, clipBottom) - Math.max(r.top, clipTop));
    const area = r.width * r.height;
    const visiblePct = Math.round(((visW * visH) / area) * 100);
    return {
      present: true,
      visiblePct,
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
      clipped: visiblePct < 100,
      coveredByStickyFooter,
    };
  }, checkFooterOverlap);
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

/** Opens the editor, opens the Renoda AI panel, and enters the active chat thread cleanly. */
async function openEditorChat(page: Page) {
  await page.goto(`/editor/${DESIGN_ID}`);
  await expect(page.getByTestId('editor')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('ai-fab').click();
  await expect(page.getByTestId('ai-panel')).toBeVisible();
  await expect(page.locator('#assistant-input')).toBeVisible({ timeout: 10_000 });
  // Enter chat view before sending so the thread scroll behavior is identical across every viewport.
  await page.getByRole('button', { name: /Ürün bul \/ sor/ }).click();
  await expect(page.locator('[role="log"]')).toBeVisible();
}

async function sendChatPrompt(page: Page, prompt: string) {
  const input = page.locator('#assistant-input');
  await input.fill(prompt);
  await input.press('Enter');
}

function roomDesignCardCta(page: Page): Locator {
  return page.getByTestId('room-design-card').getByRole('button', { name: 'Odayı tasarla', exact: true });
}

function jumpToLatestButton(page: Page): Locator {
  return page.getByRole('button', { name: 'En yeniye git', exact: true });
}

function chatThreadMessage(page: Page, text: string): Locator {
  return page.locator('[role="log"]').getByText(text, { exact: true });
}

async function sendRoomDesignPromptAndMeasureCard(page: Page) {
  await sendChatPrompt(page, 'Odayı tasarla.');
  const card = page.getByTestId('room-design-card');
  await expect(card).toBeAttached({ timeout: 10_000 });
  await expect(roomDesignCardCta(page)).toBeAttached({ timeout: 10_000 });
  await waitForLayoutSettled(page);
  const jumpBtn = jumpToLatestButton(page);
  return {
    cta: await measureLocator(roomDesignCardCta(page)),
    budget: await measureLocator(page.getByTestId('room-design-budget')),
    cost: await measureLocator(page.getByTestId('room-design-cost')),
    jump: await measureLocator(jumpBtn),
    jumpVisible: await jumpBtn.isVisible().catch(() => false),
  };
}

async function clickRoomDesignCardToReview(page: Page) {
  const cardCta = roomDesignCardCta(page);
  await cardCta.scrollIntoViewIfNeeded();
  await cardCta.click();
  await expect(page.getByTestId('ai-review')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('ai-apply')).toBeEnabled({ timeout: 10_000 });
  await waitForLayoutSettled(page);
}

async function confirmReviewDiscard(page: Page) {
  await page.getByTestId('ai-discard').click();
  // Both confirmation buttons inside the warning Alert (`editor.ai.discard` danger and
  // `editor.ai.consent.no` secondary) currently share the Turkish label "Vazgeç" without a
  // dedicated testid; intersect exact role+name with the danger variant class to avoid `.first()`.
  const confirmBtn = page
    .getByTestId('ai-footer')
    .getByRole('status')
    .getByRole('button', { name: 'Vazgeç', exact: true })
    .and(page.locator('button.bg-danger-600'));
  await expect(confirmBtn).toBeVisible();
  await confirmBtn.click();
  await expect(page.getByTestId('ai-review')).toHaveCount(0);
  await waitForLayoutSettled(page);
}

async function measureReviewState(page: Page) {
  const apply = await measureLocator(page.getByTestId('ai-apply'));
  const warning = await measureLocator(page.getByTestId('ai-quality-floor'), true);
  const total = await measureLocator(page.getByTestId('ai-total'));
  const footer = await measureLocator(page.getByTestId('ai-footer'));
  const strip = await measureLocator(page.getByTestId('ai-panel-proposal-strip'));
  const layout = await page.evaluate(() => {
    const dialog =
      document.querySelector<HTMLElement>('dialog[open]') ??
      document.querySelector<HTMLElement>('[data-testid="editor-sheet-panel"]');
    const dr = dialog?.getBoundingClientRect();
    const review = document.querySelector<HTMLElement>('[data-testid="ai-review"]');
    const scroller = review?.parentElement;
    const applyBtn = document.querySelector<HTMLButtonElement>('[data-testid="ai-apply"]');
    const totalEl = document.querySelector<HTMLElement>('[data-testid="ai-total"]');
    const warnEl = document.querySelector<HTMLElement>('[data-testid="ai-quality-floor"]');
    const panel = document.querySelector<HTMLElement>('[data-testid="ai-panel"]');
    return {
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
      visualViewportH: Math.round(window.visualViewport?.height ?? window.innerHeight),
      visualViewportOffsetTop: Math.round(window.visualViewport?.offsetTop ?? 0),
      panelRect: dr
        ? {
            x: Math.round(dr.left),
            y: Math.round(dr.top),
            w: Math.round(dr.width),
            h: Math.round(dr.height),
          }
        : null,
      panelHeightPct: dr ? Math.round((dr.height / window.innerHeight) * 100) : 0,
      reviewScrollClientH: scroller?.clientHeight ?? 0,
      reviewScrollTotalH: scroller?.scrollHeight ?? 0,
      applyEnabled: applyBtn ? !applyBtn.disabled : false,
      totalText: totalEl?.textContent?.trim() ?? '',
      warningText: warnEl?.textContent?.trim() ?? '',
      horizontalOverflowPx: panel ? Math.max(0, panel.scrollWidth - panel.clientWidth) : 0,
      isModalDialog: Boolean(document.querySelector('dialog[open]')),
    };
  });
  return { apply, warning, total, footer, strip, layout };
}

test.describe('Case R35 baseline — behaviors that held before and after S1-UX', () => {
  for (const vp of REFERENCE_VIEWPORTS) {
    test(`R35 passing (${vp.name}): card arrival financial basis and jump-to-latest affordance`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);

        const cardMetrics = await sendRoomDesignPromptAndMeasureCard(page);
        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);
        expect(cardMetrics.cta.present).toBe(true);
        expect(cardMetrics.budget.present).toBe(true);
        expect(cardMetrics.cost.present).toBe(true);
        // S1-UX (R35-G1): the user had not scrolled, so the arriving card is revealed whole (the former behavior left it
        // below the fold behind an "En yeniye git" button); the button is only for a user who scrolled away meanwhile.
        expect(cardMetrics.cta.visiblePct, `${vp.name} card CTA visible on arrival`).toBe(100);

        // Once scrolled into view, the card exposes budget and credit basis before submission.
        const card = page.getByTestId('room-design-card');
        await card.scrollIntoViewIfNeeded();
        await expect(page.getByTestId('room-design-budget')).toContainText('90.000');
        await expect(page.getByTestId('room-design-cost')).toContainText('2 kredi');

        if (process.env.R35_LOG_METRICS) {
          console.log('R35_CARD_METRIC', JSON.stringify({ viewport: vp.name, cardMetrics }));
        }
      } finally {
        await context.close();
      }
    });

    test(`R35 passing (${vp.name}): review decision surface at full height and scrollable warning`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);
        await sendRoomDesignPromptAndMeasureCard(page);
        await clickRoomDesignCardToReview(page);

        expect(apiState.proposeBodies).toHaveLength(1);
        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);
        if (process.env.R35_CAPTURE_PREFIX && (vp.name === '390x844' || vp.name === '1440x900')) {
          const outDir = resolve(
            dirname(fileURLToPath(import.meta.url)),
            '../../../docs/tasks/ai-room-design/s1-ux',
          );
          mkdirSync(outDir, { recursive: true });
          await page.screenshot({
            path: resolve(outDir, `${process.env.R35_CAPTURE_PREFIX}-${vp.name}-review.png`),
          });
          if (vp.name === '390x844') {
            // S1-UX phase A: the same review with the sheet expanded by its chevron.
            const expand = page.getByTestId('sheet-expand');
            await expand.click();
            await waitForLayoutSettled(page);
            await page.screenshot({
              path: resolve(outDir, `${process.env.R35_CAPTURE_PREFIX}-${vp.name}-review-expanded.png`),
            });
            await expand.click();
            await waitForLayoutSettled(page);
          }
        }
        const reviewNormal = await measureReviewState(page);

        // Passing: at full viewport height, primary action (Uygula) and price basis (ai-total) are
        // present and 100% visible (no hardcoded fixture total), 0px horizontal overflow, and
        // material warning exists in DOM (reachable by scrolling).
        expect(reviewNormal.apply.present).toBe(true);
        expect(reviewNormal.apply.visiblePct).toBe(100);
        expect(reviewNormal.layout.applyEnabled).toBe(true);
        expect(reviewNormal.total.present).toBe(true);
        expect(reviewNormal.total.visiblePct).toBe(100);
        await expect(page.getByTestId('ai-total')).toBeVisible();
        expect(reviewNormal.layout.totalText.length).toBeGreaterThan(0);
        expect(reviewNormal.layout.horizontalOverflowPx).toBe(0);
        expect(reviewNormal.warning.present).toBe(true);

        // Scrolling reveals the injected LAYOUT_QUALITY_FLOOR material warning.
        const warningEl = page.getByTestId('ai-quality-floor');
        await warningEl.scrollIntoViewIfNeeded();
        await expect(warningEl).toBeVisible();
        const scrolledWarning = await measureLocator(warningEl, true);
        expect(scrolledWarning.visiblePct).toBeGreaterThan(0);

        if (process.env.R35_LOG_METRICS) {
          console.log('R35_REVIEW_NORMAL_METRIC', JSON.stringify({ viewport: vp.name, reviewNormal }));
        }
      } finally {
        await context.close();
      }
    });

    test(`R35 passing (${vp.name}): reduced-viewport stress and visualViewport keyboard-overlay measurements`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);

        const targetH = reducedViewportHeight(vp.height);

        // 1. Focused chat composer under BOTH emulations:
        //    (a) reduced-viewport stress (setViewportSize)
        const composer = page.locator('#assistant-input');
        await composer.focus();
        await expect(composer).toBeFocused();
        await page.setViewportSize({ width: vp.width, height: targetH });
        await waitForLayoutSettled(page);
        const composerReduced = await measureLocator(composer);
        expect(composerReduced.present).toBe(true);
        expect(composerReduced.visiblePct).toBe(100);

        //    (b) visualViewport keyboard-overlay emulation (layout viewport fixed, visualViewport.height shrunk)
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await waitForLayoutSettled(page);
        await composer.focus();
        await expect(composer).toBeFocused();
        await setVisualViewportOverlay(page, { height: targetH, offsetTop: 0 });
        const vvChatCheck = await page.evaluate(() => ({
          innerH: window.innerHeight,
          vvH: Math.round(window.visualViewport?.height ?? window.innerHeight),
          vvOffsetTop: Math.round(window.visualViewport?.offsetTop ?? 0),
        }));
        expect(vvChatCheck.innerH).toBe(vp.height);
        expect(vvChatCheck.vvH).toBe(targetH);
        expect(vvChatCheck.vvOffsetTop).toBe(0);
        const composerVisualViewport = await measureLocator(composer);
        expect(composerVisualViewport.present).toBe(true);

        // Reset visualViewport before opening review.
        await setVisualViewportOverlay(page, { height: null, offsetTop: null });
        await sendRoomDesignPromptAndMeasureCard(page);
        await clickRoomDesignCardToReview(page);

        // 2. Review surface under reduced-viewport stress (~45% setViewportSize):
        await page.setViewportSize({ width: vp.width, height: targetH });
        await waitForLayoutSettled(page);
        const reviewReduced = await measureReviewState(page);
        expect(reviewReduced.layout.viewportH).toBe(targetH);
        expect(reviewReduced.total.visiblePct).toBe(100);
        if (!vp.phone) {
          expect(reviewReduced.apply.visiblePct).toBe(100);
        }

        // 3. Review surface under visualViewport keyboard-overlay emulation (layout viewport fixed):
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await waitForLayoutSettled(page);
        await setVisualViewportOverlay(page, { height: targetH, offsetTop: 0 });
        const reviewVisualViewport = await measureReviewState(page);
        expect(reviewVisualViewport.layout.viewportH).toBe(vp.height);
        expect(reviewVisualViewport.layout.visualViewportH).toBe(targetH);
        expect(reviewVisualViewport.layout.visualViewportOffsetTop).toBe(0);
        expect(reviewVisualViewport.apply.present).toBe(true);
        expect(reviewVisualViewport.total.present).toBe(true);

        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);

        if (process.env.R35_LOG_METRICS) {
          console.log(
            'R35_VIEWPORT_STRESS_METRIC',
            JSON.stringify({
              viewport: vp.name,
              targetH,
              composerReduced,
              composerVisualViewport,
              reviewReduced,
              reviewVisualViewport,
            }),
          );
        }
      } finally {
        await context.close();
      }
    });

    test(`R35 passing (${vp.name}): multi-turn prompts after Cancel and Back draft preservation`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);
        await sendRoomDesignPromptAndMeasureCard(page);
        await clickRoomDesignCardToReview(page);

        // Cancel review, manually navigate Back -> Chat, verify thread history and prompts 2 & 3.
        await confirmReviewDiscard(page);
        await page.getByRole('button', { name: 'Renoda AI başlangıcına dön', exact: true }).click();
        await page.getByRole('button', { name: /Ürün bul \/ sor/ }).click();
        await expect(chatThreadMessage(page, 'Odayı tasarla.')).toBeVisible();

        // Turn 2 ("Neleri değiştirdin?") and Turn 3 ("Vazgeç.").
        await sendChatPrompt(page, 'Neleri değiştirdin?');
        await expect(page.getByText(FOLLOWUP_CHANGED_REPLY)).toBeVisible({ timeout: 10_000 });
        await sendChatPrompt(page, 'Vazgeç.');
        await expect(page.getByText(CANCEL_ACK_REPLY)).toBeVisible({ timeout: 10_000 });
        expect(apiState.acceptCalls).toBe(0);
        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);

        // Passing: panel Back button preserves an unsent draft while the panel stays mounted.
        const draft = 'Neleri değiştirdin? Taslak kontrolü';
        await page.locator('#assistant-input').fill(draft);
        await page.getByRole('button', { name: 'Renoda AI başlangıcına dön', exact: true }).click();
        await expect(page.locator('#assistant-input')).toHaveValue(draft);
      } finally {
        await context.close();
      }
    });
  }
});

test.describe('Case R35 — former baseline gaps, fixed in S1-UX (regular assertions)', () => {
  for (const vp of REFERENCE_VIEWPORTS) {
    // Case R35-G1a: after a long assistant response + room_design card, the user's question is
    // pinned to the top of the log (`scrollToQuestion` sets `stuck = false`), leaving the card
    // CTA ("Odayı tasarla") at 0% visible on arrival across all 5 reference viewports.
    test(`R35 fixed (${vp.name}): room_design CTA visible on arrival after long answer`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);
        const cardMetrics = await sendRoomDesignPromptAndMeasureCard(page);

        // Preconditions must pass before marking the gap as expected-to-fail.
        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);
        expect(cardMetrics.cta.present, `${vp.name} card CTA present in DOM`).toBe(true);
        expect(cardMetrics.cta.visiblePct, `${vp.name} card CTA visible %`).toBe(100);
      } finally {
        await context.close();
      }
    });

    // Case R35-G1b: card budget line (`room-design-budget`) is 0% visible on arrival across all 5 viewports.
    test(`R35 fixed (${vp.name}): room_design budget line visible on arrival after long answer`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);
        const cardMetrics = await sendRoomDesignPromptAndMeasureCard(page);

        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);
        expect(cardMetrics.budget.present, `${vp.name} card budget present in DOM`).toBe(true);
        expect(cardMetrics.budget.visiblePct, `${vp.name} card budget visible %`).toBe(100);
      } finally {
        await context.close();
      }
    });

    // Case R35-G1c: card credit cost (`room-design-cost`) is 0% visible on arrival across all 5 viewports.
    test(`R35 fixed (${vp.name}): room_design credit cost visible on arrival after long answer`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);
        const cardMetrics = await sendRoomDesignPromptAndMeasureCard(page);

        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);
        expect(cardMetrics.cost.present, `${vp.name} card credit cost present in DOM`).toBe(true);
        expect(cardMetrics.cost.visiblePct, `${vp.name} card credit cost visible %`).toBe(100);
      } finally {
        await context.close();
      }
    });

    // Case R35-G2: in AiReview, `Uygula` (`ai-apply`) is 100% visible and enabled in the sticky
    // footer while the injected `LAYOUT_QUALITY_FLOOR` warning (`ai-quality-floor`) sits at the
    // bottom of the ~3013-3115 px scroll list with visiblePct=0%.
    test(`R35 fixed (${vp.name}): material warning visible when Apply is visible and enabled`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);
        await sendRoomDesignPromptAndMeasureCard(page);
        await clickRoomDesignCardToReview(page);
        const review = await measureReviewState(page);

        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);
        expect(review.apply.present).toBe(true);
        expect(review.apply.visiblePct).toBe(100);
        expect(review.layout.applyEnabled).toBe(true);
        expect(review.warning.present).toBe(true);
        expect(
          review.warning.visiblePct,
          `${vp.name} LAYOUT_QUALITY_FLOOR warning visible %`,
        ).toBe(100);
      } finally {
        await context.close();
      }
    });

    // Case R35-G4a: AiReview footer Cancel (`ai-discard` -> confirm) leaves `view='proposal'` with
    // `phase='idle'`, landing on AiForm (`role="log"` hidden) instead of staying in the chat thread.
    test(`R35 fixed (${vp.name}): Cancel from review keeps the user in the chat thread`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);
        await sendRoomDesignPromptAndMeasureCard(page);
        await clickRoomDesignCardToReview(page);

        await confirmReviewDiscard(page);
        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);

        const threadMessageVisible = await chatThreadMessage(page, 'Odayı tasarla.').isVisible();
        expect(
          threadMessageVisible,
          `${vp.name} chat thread message visible after review Cancel`,
        ).toBe(true);
      } finally {
        await context.close();
      }
    });
  }

  for (const vp of REFERENCE_VIEWPORTS.filter((v) => v.phone)) {
    // Case R35-G3a (reduced-viewport stress, ~45% height reduction via setViewportSize):
    // `AiPanel` wraps the review inside `h-[min(76dvh,52rem)]` under Sheet + AiPanelHero + ProposalStrip,
    // clipping `ai-apply` to 33% at 390x464 and 0% at 360x429.
    test(`R35 fixed (${vp.name} reduced-viewport stress ~45%): primary Apply button remains unclipped`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);
        await sendRoomDesignPromptAndMeasureCard(page);
        await clickRoomDesignCardToReview(page);

        const targetH = reducedViewportHeight(vp.height);
        await page.setViewportSize({ width: vp.width, height: targetH });
        await waitForLayoutSettled(page);

        const reviewReduced = await measureReviewState(page);
        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);
        expect(reviewReduced.layout.viewportH).toBe(targetH);
        expect(reviewReduced.apply.present).toBe(true);
        expect(
          reviewReduced.apply.visiblePct,
          `${vp.name} reduced-viewport stress Apply visible %`,
        ).toBe(100);
      } finally {
        await context.close();
      }
    });

    // Case R35-G3b (visualViewport keyboard-overlay emulation, ~45% visualViewport.height shrink
    // with layout viewport fixed): because AiPanel/AiReview do not adapt to visualViewport resize,
    // the sticky footer and `ai-apply` stay in the bottom half of the layout viewport (0% visible).
    test(`R35 fixed (${vp.name} visualViewport keyboard overlay ~45%): primary Apply button remains unclipped`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);
        await sendRoomDesignPromptAndMeasureCard(page);
        await clickRoomDesignCardToReview(page);

        const targetH = reducedViewportHeight(vp.height);
        await setVisualViewportOverlay(page, { height: targetH, offsetTop: 0 });

        const reviewVv = await measureReviewState(page);
        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);
        expect(reviewVv.layout.viewportH).toBe(vp.height);
        expect(reviewVv.layout.visualViewportH).toBe(targetH);
        expect(reviewVv.apply.present).toBe(true);
        expect(
          reviewVv.apply.visiblePct,
          `${vp.name} visualViewport keyboard-overlay Apply visible %`,
        ).toBe(100);
      } finally {
        await context.close();
      }
    });

    // Case R35-G3c (visualViewport keyboard-overlay emulation, focused chat composer):
    // keeping layout viewport fixed while shrinking visualViewport.height by ~45% leaves the
    // focused `#assistant-input` composer covered beneath the overlaid keyboard (0% visible).
    test(`R35 fixed (${vp.name} visualViewport keyboard overlay ~45%): focused chat composer remains unclipped`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);

        const composer = page.locator('#assistant-input');
        await composer.focus();
        await expect(composer).toBeFocused();

        const targetH = reducedViewportHeight(vp.height);
        await setVisualViewportOverlay(page, { height: targetH, offsetTop: 0 });
        const vv = await page.evaluate(() => ({
          innerH: window.innerHeight,
          vvH: Math.round(window.visualViewport?.height ?? window.innerHeight),
        }));
        const composerVv = await measureLocator(composer);

        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);
        expect(vv.innerH).toBe(vp.height);
        expect(vv.vvH).toBe(targetH);
        expect(composerVv.present).toBe(true);
        expect(
          composerVv.visiblePct,
          `${vp.name} visualViewport keyboard-overlay composer visible %`,
        ).toBe(100);
      } finally {
        await context.close();
      }
    });
  }

  for (const vp of [REFERENCE_VIEWPORTS[0], REFERENCE_VIEWPORTS[3]]) {
    // Case R35-G4b: ProposalStrip Cancel ("Vazgeç") calls `panel.show('home')`, hiding thread messages.
    test(`R35 fixed (${vp.name}): ProposalStrip Cancel keeps the user in the chat thread`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);
        await sendRoomDesignPromptAndMeasureCard(page);
        await clickRoomDesignCardToReview(page);

        // S1-UX: the proposal view has its own footer decision; the strip is the way back into a pending proposal from the
        // thread. Leave the review (Back) and return to the chat thread, where the strip waits with İncele / Vazgeç.
        await expect(page.getByTestId('ai-panel-proposal-strip')).toHaveCount(0);
        await page.getByRole('button', { name: 'Renoda AI başlangıcına dön', exact: true }).click();
        await page.getByRole('button', { name: /Ürün bul \/ sor/ }).click();
        await expect(page.locator('[role="log"]')).toBeVisible();
        const stripCancel = page
          .getByTestId('ai-panel-proposal-strip')
          .getByRole('button', { name: 'Vazgeç', exact: true });
        await expect(stripCancel).toBeVisible();
        await stripCancel.click();
        await expect(page.getByTestId('ai-panel-proposal-strip')).toHaveCount(0);
        await waitForLayoutSettled(page);
        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);

        const threadMessageVisible = await chatThreadMessage(page, 'Odayı tasarla.').isVisible();
        expect(
          threadMessageVisible,
          `${vp.name} chat thread message visible after ProposalStrip Cancel`,
        ).toBe(true);
      } finally {
        await context.close();
      }
    });

    // Case R35-G5a: clicking Back (`Renoda AI başlangıcına dön`) unmounts the Back button and
    // drops `document.activeElement` to `document.body`.
    test(`R35 fixed (${vp.name}): Back from chat keeps focus off document.body`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);

        const backBtn = page.getByRole('button', {
          name: 'Renoda AI başlangıcına dön',
          exact: true,
        });
        await expect(backBtn).toBeVisible();
        await backBtn.click();
        await expect(backBtn).toHaveCount(0);
        await waitForLayoutSettled(page);
        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);

        const activeIsBody = await page.evaluate(() => document.activeElement === document.body);
        expect(activeIsBody, `${vp.name} focus dropped to document.body after Back`).toBe(false);
      } finally {
        await context.close();
      }
    });

    // Case R35-G5b: closing the panel via Escape and reopening via `ai-fab` unmounts
    // `AssistantSession` and loses the unsent draft (`""`).
    test(`R35 fixed (${vp.name}): Escape close and reopen preserves unsent draft`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);

        const draft = 'Neleri değiştirdin?';
        const input = page.locator('#assistant-input');
        await input.fill(draft);
        await expect(input).toHaveValue(draft);

        await page.keyboard.press('Escape');
        await expect(page.getByTestId('ai-panel')).toHaveCount(0);
        await page.getByTestId('ai-fab').click();
        await expect(input).toBeVisible();
        expect(apiState.unmatchedRequests, 'unmatched /api/v1 requests').toEqual([]);

        const reopenedValue = await input.inputValue();
        expect(reopenedValue, `${vp.name} unsent draft after Escape close and reopen`).toBe(draft);
      } finally {
        await context.close();
      }
    });
  }
});
