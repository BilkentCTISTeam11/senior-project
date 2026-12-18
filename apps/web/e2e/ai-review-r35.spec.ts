import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type Route,
} from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Case R35 (P0 mobile) baseline — docs/tasks/ai-room-design/S0-baseline-R35.md.
 *
 * Renders the real EditorPage -> AiPanel -> Assistant -> RoomDesignCard -> AiReview components
 * against the local Vite dev server with all /api/v1 responses mocked via page.route (no backend,
 * no database, no AI provider calls, no secrets).
 *
 * Passing current behavior is asserted with normal `test(...)`.
 * Reproduced R35 baseline gaps are pinned with `test.fail(...)` citing Case R35 and the exact
 * measured values so future UX-1/UX-2/UX-3 fixes flip them visibly.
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

/** Simulate on-screen keyboard by shrinking visual viewport height by ~45% (leaving 55%). */
const keyboardHeight = (height: number) => Math.round(height * 0.55);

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
  // Matches real roomDesignForm behavior (priceBand omitted on wire) and evidence/390x844-review.png.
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

    if (path === '/categories' || path.startsWith('/categories/')) {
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

    return json({});
  });

  return state;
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
 * Computes exact visible percentage of an element's DOM box intersected with the visual viewport
 * and every overflow-clipping/scrolling ancestor (and optionally subtracting the review sticky footer).
 */
async function measureElement(
  page: Page,
  selector: string,
  checkFooterOverlap = false,
): Promise<ElementVisibility> {
  return page.evaluate(
    ({ sel, checkFooter }) => {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el) return { present: false, visiblePct: 0, x: 0, y: 0, w: 0, h: 0, clipped: false };
      const r = el.getBoundingClientRect();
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

      const vw = window.visualViewport?.width ?? window.innerWidth;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      let clipLeft = 0;
      let clipTop = 0;
      let clipRight = vw;
      let clipBottom = vh;

      let cur: HTMLElement | null = el.parentElement;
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
        if (footer && !footer.contains(el)) {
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
    },
    { sel: selector, checkFooter: checkFooterOverlap },
  );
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
  return { context, page };
}

async function waitForLayoutSettled(page: Page) {
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(250);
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

async function sendRoomDesignPromptAndMeasureCard(page: Page) {
  await sendChatPrompt(page, 'Odayı tasarla.');
  const card = page.getByTestId('room-design-card');
  await expect(card).toBeAttached({ timeout: 10_000 });
  await waitForLayoutSettled(page);
  return {
    cta: await measureElement(page, '[data-testid="room-design-card"] button'),
    budget: await measureElement(page, '[data-testid="room-design-budget"]'),
    cost: await measureElement(page, '[data-testid="room-design-cost"]'),
    jumpVisible: await page
      .getByRole('button', { name: 'En yeniye git' })
      .isVisible()
      .catch(() => false),
  };
}

async function clickRoomDesignCardToReview(page: Page) {
  const cardCta = page
    .getByTestId('room-design-card')
    .getByRole('button', { name: 'Odayı tasarla' });
  await cardCta.scrollIntoViewIfNeeded();
  await cardCta.click();
  await expect(page.getByTestId('ai-review')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('ai-apply')).toBeEnabled({ timeout: 10_000 });
  await waitForLayoutSettled(page);
}

async function measureReviewState(page: Page) {
  const apply = await measureElement(page, '[data-testid="ai-apply"]');
  const warning = await measureElement(page, '[data-testid="ai-quality-floor"]', true);
  const total = await measureElement(page, '[data-testid="ai-total"]');
  const footer = await measureElement(page, '[data-testid="ai-footer"]');
  const strip = await measureElement(page, '[data-testid="ai-panel-proposal-strip"]');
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

test.describe('Case R35 baseline — passing current behaviors', () => {
  for (const vp of REFERENCE_VIEWPORTS) {
    test(`R35 passing baseline at ${vp.name}: card financial basis, review Apply & price total, prompts, Back draft, keyboard non-phone`, async ({
      browser,
    }) => {
      const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
      try {
        const apiState = await mockApi(page);
        await openEditorChat(page);

        // Turn 1 ("Odayı tasarla."): long assistant reply + room_design card with budget & credit basis.
        const cardMetrics = await sendRoomDesignPromptAndMeasureCard(page);
        const card = page.getByTestId('room-design-card');
        await card.scrollIntoViewIfNeeded();
        await expect(page.getByTestId('room-design-budget')).toContainText('90.000');
        await expect(page.getByTestId('room-design-cost')).toContainText('2 kredi');

        // Enter AiReview from card.
        await clickRoomDesignCardToReview(page);
        expect(apiState.proposeBodies).toHaveLength(1);
        const reviewNormal = await measureReviewState(page);

        // Passing: at full viewport height, primary action (Uygula) and price basis (ai-total) are 100% visible,
        // no horizontal overflow, and material warning exists in DOM (reachable only by scrolling).
        expect(reviewNormal.apply.visiblePct).toBe(100);
        expect(reviewNormal.layout.applyEnabled).toBe(true);
        expect(reviewNormal.total.visiblePct).toBe(100);
        expect(reviewNormal.layout.totalText).toContain('206.207');
        expect(reviewNormal.layout.horizontalOverflowPx).toBe(0);
        expect(reviewNormal.warning.present).toBe(true);

        // Scrolling reveals the injected LAYOUT_QUALITY_FLOOR material warning.
        const warningEl = page.getByTestId('ai-quality-floor');
        await warningEl.scrollIntoViewIfNeeded();
        await expect(warningEl).toBeVisible();
        const scrolledWarning = await measureElement(
          page,
          '[data-testid="ai-quality-floor"]',
          true,
        );
        expect(scrolledWarning.visiblePct).toBeGreaterThan(0);

        // Scroll back to top of review, then test ~45% on-screen keyboard shrink.
        await page.evaluate(() => {
          const scroller = document.querySelector('[data-testid="ai-review"]')?.parentElement;
          if (scroller) scroller.scrollTop = 0;
        });
        const kbH = keyboardHeight(vp.height);
        await page.setViewportSize({ width: vp.width, height: kbH });
        await waitForLayoutSettled(page);
        const reviewKb = await measureReviewState(page);

        // Price basis (ai-total) stays 100% visible at keyboard height across all 5 viewports;
        // on tablet/desktop (>=768px) Apply stays 100% visible too (phones clip Apply; see test.fail below).
        expect(reviewKb.total.visiblePct).toBe(100);
        if (!vp.phone) {
          expect(reviewKb.apply.visiblePct).toBe(100);
        }

        // Restore full viewport height; verify thread survives Cancel -> Back -> Chat and accepts prompts 2 & 3.
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await waitForLayoutSettled(page);
        await page.getByTestId('ai-discard').click();
        await page
          .locator('[data-testid="ai-footer"] button', { hasText: 'Vazgeç' })
          .first()
          .click();
        await page.getByRole('button', { name: 'Renoda AI başlangıcına dön' }).click();
        await page.getByRole('button', { name: /Ürün bul \/ sor/ }).click();
        await expect(page.getByText('Odayı tasarla.').first()).toBeVisible();

        // Turn 2 ("Neleri değiştirdin?") and Turn 3 ("Vazgeç.").
        await sendChatPrompt(page, 'Neleri değiştirdin?');
        await expect(page.getByText(FOLLOWUP_CHANGED_REPLY)).toBeVisible({ timeout: 10_000 });
        await sendChatPrompt(page, 'Vazgeç.');
        await expect(page.getByText(CANCEL_ACK_REPLY)).toBeVisible({ timeout: 10_000 });
        expect(apiState.acceptCalls).toBe(0);

        // Passing: panel Back button preserves an unsent draft while the panel stays mounted.
        const draft = 'Neleri değiştirdin? Taslak kontrolü';
        await page.locator('#assistant-input').fill(draft);
        await page.getByRole('button', { name: 'Renoda AI başlangıcına dön' }).click();
        await expect(page.locator('#assistant-input')).toHaveValue(draft);

        if (process.env.R35_LOG_METRICS) {
          console.log(
            'R35_PASS_METRIC',
            JSON.stringify({
              viewport: vp.name,
              kbViewport: `${vp.width}x${kbH}`,
              cardMetrics,
              reviewNormal,
              reviewKb,
            }),
          );
        }
      } finally {
        await context.close();
      }
    });
  }
});

test.describe('Case R35 baseline — reproduced gaps (expected failures)', () => {
  for (const vp of REFERENCE_VIEWPORTS) {
    // Case R35: after a long assistant response + room_design card, the user's question is pinned
    // to the top of the log (`scrollToQuestion` sets `stuck = false`), leaving the card CTA
    // ("Odayı tasarla"), budget and credit cost at 0% visible across all 5 reference viewports
    // (390x844: y=2052, 360x780: y=2148, 768x1024/1280x720/1440x900: y=1722; visiblePct=0%).
    test.fail(
      `R35 gap (${vp.name}): room_design CTA and financial basis visible on arrival after long answer`,
      async ({ browser }) => {
        const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
        try {
          await mockApi(page);
          await openEditorChat(page);
          const cardMetrics = await sendRoomDesignPromptAndMeasureCard(page);
          expect(cardMetrics.cta.visiblePct, `${vp.name} card CTA visible %`).toBe(100);
          expect(cardMetrics.budget.visiblePct, `${vp.name} card budget visible %`).toBe(100);
          expect(cardMetrics.cost.visiblePct, `${vp.name} card credit cost visible %`).toBe(100);
        } finally {
          await context.close();
        }
      },
    );

    // Case R35: in AiReview, `Uygula` (`ai-apply`) is 100% visible and enabled in the sticky footer
    // while the injected `LAYOUT_QUALITY_FLOOR` warning (`ai-quality-floor`) sits at the bottom of
    // the ~3013-3115 px scroll list with visiblePct=0% (390x844: y=3324, 360x780: y=3308,
    // 768x1024/1280x720/1440x900: y=3048). Must not allow Apply while critical warning is out of view.
    test.fail(
      `R35 gap (${vp.name}): material warning visible when Apply is visible and enabled`,
      async ({ browser }) => {
        const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
        try {
          await mockApi(page);
          await openEditorChat(page);
          await sendRoomDesignPromptAndMeasureCard(page);
          await clickRoomDesignCardToReview(page);
          const review = await measureReviewState(page);
          expect(review.apply.visiblePct).toBe(100);
          expect(review.layout.applyEnabled).toBe(true);
          expect(
            review.warning.visiblePct,
            `${vp.name} LAYOUT_QUALITY_FLOOR warning visible %`,
          ).toBe(100);
        } finally {
          await context.close();
        }
      },
    );

    // Case R35: Cancel ("Vazgeç") must never leave the chat thread.
    // Measured across all 5 viewports:
    // - AiReview footer Cancel (`ai-discard` -> confirm) leaves `view='proposal'` with `phase='idle'`,
    //   landing on AiForm (`ai-submit` visible, `role="log"` hidden: chatLogVisible=false) and drops focus to BODY.
    // - ProposalStrip Cancel (`ai-panel-proposal-strip` Vazgeç) calls `panel.show('home')`,
    //   also hiding the chat thread (`chatLogVisible=false`).
    test.fail(
      `R35 gap (${vp.name}): Cancel from review keeps the user in the chat thread`,
      async ({ browser }) => {
        const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
        try {
          await mockApi(page);
          await openEditorChat(page);
          await sendRoomDesignPromptAndMeasureCard(page);
          await clickRoomDesignCardToReview(page);

          await page.getByTestId('ai-discard').click();
          await page
            .locator('[data-testid="ai-footer"] button', { hasText: 'Vazgeç' })
            .first()
            .click();
          await waitForLayoutSettled(page);

          const threadMessageVisible = await page.getByText('Odayı tasarla.').first().isVisible();
          expect(
            threadMessageVisible,
            `${vp.name} chat thread message visible after review Cancel`,
          ).toBe(true);
        } finally {
          await context.close();
        }
      },
    );
  }

  for (const vp of REFERENCE_VIEWPORTS.filter((v) => v.phone)) {
    // Case R35 (phone on-screen keyboard, ~45% viewport height shrink):
    // Measured: at 390x464, `ai-apply` (`y=448, h=48`) is clipped to 33% visible (footer 58%);
    // at 360x429, `ai-apply` (`y=448, h=48`) is clipped to 0% visible (footer 32%) because
    // `AiPanel` wraps the review inside `h-[min(76dvh,52rem)]` under Sheet + AiPanelHero + ProposalStrip.
    test.fail(
      `R35 gap (${vp.name} keyboard ~45%): primary Apply button remains unclipped`,
      async ({ browser }) => {
        const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
        try {
          await mockApi(page);
          await openEditorChat(page);
          await sendRoomDesignPromptAndMeasureCard(page);
          await clickRoomDesignCardToReview(page);

          await page.setViewportSize({ width: vp.width, height: keyboardHeight(vp.height) });
          await waitForLayoutSettled(page);

          const reviewKb = await measureReviewState(page);
          expect(reviewKb.apply.visiblePct, `${vp.name} keyboard Apply visible %`).toBe(100);
        } finally {
          await context.close();
        }
      },
    );
  }

  // Case R35: ProposalStrip Cancel ("Vazgeç") jumps to `home` instead of staying in the chat thread
  // (measured at 390x844 and 1280x720: `chatLogVisible=false`, home heading visible).
  for (const vp of [REFERENCE_VIEWPORTS[0], REFERENCE_VIEWPORTS[3]]) {
    test.fail(
      `R35 gap (${vp.name}): ProposalStrip Cancel keeps the user in the chat thread`,
      async ({ browser }) => {
        const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
        try {
          await mockApi(page);
          await openEditorChat(page);
          await sendRoomDesignPromptAndMeasureCard(page);
          await clickRoomDesignCardToReview(page);

          await page
            .getByTestId('ai-panel-proposal-strip')
            .getByRole('button', { name: 'Vazgeç' })
            .click();
          await waitForLayoutSettled(page);

          // `role="log"` stays visible because it wraps AssistantHomeContent; the actual thread messages are hidden.
          const threadMessageVisible = await page.getByText('Odayı tasarla.').first().isVisible();
          expect(
            threadMessageVisible,
            `${vp.name} chat thread message visible after ProposalStrip Cancel`,
          ).toBe(true);
        } finally {
          await context.close();
        }
      },
    );

    // Case R35: Back focus & Escape/reopen draft preservation.
    // Measured at 390x844 and 1280x720:
    // - Clicking Back (`Renoda AI başlangıcına dön`) unmounts the Back button and drops focus to `document.body`.
    // - Closing via Escape and reopening via `ai-fab` unmounts `AssistantSession` and loses the unsent draft (`""`).
    test.fail(
      `R35 gap (${vp.name}): Back keeps focus off document.body and panel close/reopen keeps draft`,
      async ({ browser }) => {
        const { context, page } = await openContext(browser, vp.width, vp.height, vp.phone);
        try {
          await mockApi(page);
          await openEditorChat(page);

          const draft = 'Neleri değiştirdin?';
          await page.locator('#assistant-input').fill(draft);
          await page.getByRole('button', { name: 'Renoda AI başlangıcına dön' }).click();
          await waitForLayoutSettled(page);

          const activeIsBody = await page.evaluate(() => document.activeElement === document.body);
          expect(activeIsBody, `${vp.name} focus dropped to document.body after Back`).toBe(false);

          await page.keyboard.press('Escape');
          await expect(page.getByTestId('ai-panel')).toHaveCount(0);
          await page.getByTestId('ai-fab').click();
          await expect(page.locator('#assistant-input')).toBeVisible();
          await expect(page.locator('#assistant-input')).toHaveValue(draft);
        } finally {
          await context.close();
        }
      },
    );
  }
});
