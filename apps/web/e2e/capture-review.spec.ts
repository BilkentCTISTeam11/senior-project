import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

/**
 * OC-09 E1 (`docs/tasks/capture/OC-09-review-ui.md` D10): the capture review screens at 360 × 640, the one width the
 * spec claims: no horizontal overflow and the reading order of the new cards, on the vendor model page (advice card,
 * the repair's before and after) and on the admin model detail (AI card, renders, the photo card closed).
 *
 * No database and no real API: every /api/v1 call and every signed image link is answered here. Run with
 * `pnpm exec playwright test -c playwright.capture.config.ts` (it starts its own Vite server on port 5375).
 */
const ASSET = '11111111-1111-4111-8111-111111111111';
const PRODUCT = '22222222-2222-4222-8222-222222222222';
const SET = '33333333-3333-4333-8333-333333333333';
const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
/** A 1 × 1 PNG: the renders' pixels do not matter here, their boxes do. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (role: 'VENDOR_USER' | 'ADMIN') =>
  `${b64({ alg: 'none' })}.${b64({
    sub: `capture-${role}`, email: 'capture@test.local', role,
    vendorId: role === 'VENDOR_USER' ? 'v-capture' : undefined,
    vendorStatus: role === 'VENDOR_USER' ? 'APPROVED' : undefined,
    vendorRole: role === 'VENDOR_USER' ? 'OWNER' : undefined,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.x`;

function me(role: 'VENDOR_USER' | 'ADMIN') {
  const line = { used: 0, limit: null };
  return {
    id: `capture-${role}`, email: 'capture@test.local', name: 'Capture Test', role, emailVerified: true, onboardingSeen: true, locale: 'tr',
    createdAt: '2026-01-01T00:00:00.000Z',
    vendor: role === 'VENDOR_USER' ? { id: 'v-capture', status: 'APPROVED', companyName: 'Capture Mobilya', slug: 'capture-mobilya' } : null,
    entitlements: {
      plan: { id: 'p', code: 'free', name: 'Ücretsiz', period: 'NONE' }, rooms: line, designs: line, placementsPerDesign: line,
      captureEnabled: false, aiEnabled: false, aiAllowanceRemaining: 0, variantsEnabled: false,
    },
    consents: [],
  };
}

const previews = (phases: readonly string[]) =>
  Object.fromEntries(phases.map((phase) => [phase, VIEWS.map((view) => ({ view, width: 256, height: 256, contentType: 'image/webp', url: `https://storage.capture.test/review/${phase}/${view}.webp?X-Amz-Signature=1` }))]));
const repairReview = { sourceAssetId: ASSET, state: 'DONE', analysis: null, previews: previews(['before', 'after']) };
const advice = [{ code: 'RESHOOT_SLOWER', params: {} }, { code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }, { code: 'RESHOOT_CLEAR_SURROUNDINGS', params: {} }];

const vendorProduct = { id: PRODUCT, kind: 'OBJECT', name: 'Örgü Sandalye', slug: 'orgu-sandalye', status: 'DRAFT', width: 0.55, depth: 0.6, height: 0.9, images: [], variants: [] };
const vendorAssets = {
  budget: { maxTriangles: 50000, maxFileBytes: 5_000_000, maxTexturePx: 2048 },
  assets: [{
    id: ASSET, productId: PRODUCT, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'GLB', glbUrl: null, usdzUrl: null, thumbnailUrl: null, triangleCount: 41000, fileSize: 3_200_000,
    boundsWidth: 0.55, boundsDepth: 0.6, boundsHeight: 0.9, reviewedAt: null, updatedAt: '2026-11-15T09:00:00.000Z', recessDepth: null, recessShape: null,
    version: 2, status: 'ADMIN_REVIEW', rejectionReason: null, isCurrent: false, createdAt: '2026-11-15T08:00:00.000Z',
    aiReview: { status: 'DONE', band: 'NEEDS_WORK', advice }, repairReview,
  }],
};

const adminAsset = {
  id: ASSET, productId: PRODUCT, version: 2, tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW', sourceFormat: 'GLB', fileSize: 3_200_000, triangleCount: 41000,
  createdAt: '2026-11-15T08:00:00.000Z', updatedAt: '2026-11-15T09:00:00.000Z', isCurrent: false, boundsWidth: 0.55, boundsDepth: 0.6, boundsHeight: 0.9,
  rejectionReason: null, recessDepth: null, recessShape: null, previewUrl: null, modelRequest: null,
  comparison: { declared: { width: 0.55, depth: 0.6, height: 0.9 }, model: { width: 0.56, depth: 0.6, height: 0.9 }, rotated: false, deviationPercent: 1.8, withinTolerance: true },
  versions: [{ id: ASSET, version: 2, tier: 'TIER3_VENDOR_SCAN', status: 'ADMIN_REVIEW', isCurrent: false, rejectionReason: null, createdAt: '2026-11-15T08:00:00.000Z' }],
  product: { id: PRODUCT, name: 'Örgü Sandalye', slug: 'orgu-sandalye', width: 0.55, depth: 0.6, height: 0.9, anchorType: 'FLOOR', fixtureType: 'NONE', vendor: { id: 'v-capture', companyName: 'Capture Mobilya' } },
  repairReview,
  aiReviewInfo: null,
  aiReview: {
    judgementId: 'j1', status: 'DONE', trigger: 'AUTO', skipReason: null, failureCode: null, attempts: 1, waiting: null, nextAttemptAt: null,
    requestedAt: '2026-11-15T08:20:00.000Z', finishedAt: '2026-11-15T08:21:00.000Z',
    result: {
      judgementId: 'j1', trigger: 'AUTO', score: 58, layout: 71, detail: 44, materials: 60, band: 'NEEDS_WORK',
      flaws: [{ code: 'MELTED_SURFACE', view: 'left', severity: 'major' }, { code: 'SURROUNDINGS_FUSED', view: 'bottom', severity: 'minor' }, { code: 'BLURRY_TEXTURE', view: 'front', severity: 'minor' }],
      advice,
      noteTr: 'Genel biçim ve oranlar doğru, oturma yüzeyi ürünü iyi yansıtıyor. Sol taraftaki kol erimiş görünüyor ve tabanda zeminden kalan bir parça var.',
      model: 'claude-fable-5-2-20261001', promptVersion: 'judge-v1', finishedAt: '2026-11-15T08:21:00.000Z',
    },
  },
};
const evidence = {
  storage: 'ON', canViewFrames: true,
  sets: [{ id: SET, purpose: 'SCAN_FRAMES', createdAt: '2026-11-15T07:58:00.000Z', expiresAt: '2026-12-15T07:58:00.000Z', frameCount: 9, consentVersion: 2, aiUsable: true, viewedByMe: false, viewedAt: null }],
};
const prechecks = {
  productId: PRODUCT, declared: { width: 0.55, depth: 0.6, height: 0.9 }, limit: 20,
  prechecks: [{
    id: '44444444-4444-4444-8444-444444444444', createdAt: '2026-11-15T07:50:00.000Z', source: 'SCAN_FRAMES', promptVersion: 'precheck-v2', model: 'claude-fable-5-2-20261001',
    read: { route: 'SCAN', complexity: 'COMPLEX', reflective: 'NONE', blockers: ['SEE_THROUGH'], frontal: false, frontRatio: null, conditions: ['CLEAR_SURROUNDINGS', 'LEFT_SIDE_DARK'], photoSlots: ['DIAGONAL_LEFT', null] },
    vendor: {
      id: '44444444-4444-4444-8444-444444444444', createdAt: '2026-11-15T07:50:00.000Z', source: 'SCAN_FRAMES', route: 'PHOTO', scanWarning: true, blockers: ['SEE_THROUGH'], size: 'UNKNOWN',
      advice: [{ code: 'USE_PHOTO_ROUTE', params: {} }, { code: 'CLEAR_SURROUNDINGS', params: {} }, { code: 'LEFT_SIDE_DARK', params: {} }],
      photos: { slots: ['DIAGONAL_LEFT', null], missingFromThese: [['FRONT'], ['SIDE']] },
    },
    declaredRatios: { widthOverHeight: 0.6111, depthOverHeight: 0.6667 },
  }],
};

/** What was asked of the API, so a test can say what was never asked. */
type Calls = { method: string; path: string }[];

function answer(path: string): unknown {
  if (path === `/vendor/products/${PRODUCT}`) return vendorProduct;
  if (path === `/vendor/products/${PRODUCT}/assets`) return vendorAssets;
  if (path === '/vendor/me')
    return {
      id: 'v-capture', companyName: 'Capture Mobilya', slug: 'capture-mobilya', status: 'APPROVED', decisionReason: null, decidedAt: null, memberRole: 'OWNER', locations: [],
      _count: { products: 1, inquiries: 0 }, entitlements: { plan: { name: 'Ücretsiz', code: 'free' }, activeListings: { used: 1, limit: null } },
    };
  if (path === '/admin/me')
    return { id: 'capture-ADMIN', name: 'Capture Admin', role: 'SUPER_ADMIN', areas: ['vendors', 'catalog', 'moderation', 'content', 'users', 'settings', 'admins', 'audit'], readOnly: false };
  if (path === `/admin/assets/${ASSET}`) return adminAsset;
  if (path === `/admin/assets/${ASSET}/evidence`) return evidence;
  if (path === `/admin/products/${PRODUCT}/capture-prechecks`) return prechecks;
  if (path === '/admin/products/moderation/counts') return { queue: 0, new: 0, update: 0, highRisk: 0, takenDown: 0 };
  if (path === '/inquiries/unread-count') return { count: 0 };
  if (path === '/vendor/inquiries/overview') return { items: [], metrics: { total: 0, today: 0, unread: 0, awaiting: 0, priority: 0, routed: 0, closed: 0 }, total: 0, limit: 50, hasMore: false };
  if (path.startsWith('/admin/')) return { items: [], total: 0, limit: 50, offset: 0, hasMore: false };
  return { items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null };
}

async function mock(page: Page, role: 'VENDOR_USER' | 'ADMIN'): Promise<Calls> {
  const calls: Calls = [];
  await page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), ['keyif.auth', JSON.stringify({ state: { accessToken: token(role) }, version: 0 })]);
  // Turkish, whatever the browser says: the assertions below read the Turkish copy.
  await page.addInitScript(() => localStorage.setItem('keyif.locale', 'tr'));
  await page.route('https://storage.capture.test/**', (route: Route) => route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }));
  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    const method = route.request().method();
    calls.push({ method, path });
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me') return json(me(role));
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    // Nothing in these tests writes: a POST would be the photo look, a judge request or a decision.
    if (method !== 'GET') return json({ statusCode: 500, code: 'UNEXPECTED_WRITE', message: `${method} ${path}` }, 500);
    return json(answer(path));
  });
  return calls;
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** The elements wider than the viewport, for the failure message. */
const wide = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('body *')]
      .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
      .slice(0, 8)
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} → ${Math.round(el.getBoundingClientRect().right)}px`),
  );
/** True when `first` comes before `second` in the document: the order a screen reader and a keyboard meet them in. */
async function before(first: Locator, second: Locator): Promise<boolean> {
  const a = await first.elementHandle();
  const b = await second.elementHandle();
  if (!a || !b) return false;
  return a.evaluate((node, other) => Boolean(node.compareDocumentPosition(other as Node) & Node.DOCUMENT_POSITION_FOLLOWING), b);
}
const top = async (locator: Locator) => (await locator.boundingBox())!.y;

test.describe('OC-09 E1: capture review at 360 × 640', () => {
  test.use({ viewport: { width: 360, height: 640 } });

  test('vendor model page: tips and before/after, no horizontal overflow, in reading order', async ({ page }) => {
    const calls = await mock(page, 'VENDOR_USER');
    await page.goto(`/vendor/products/${PRODUCT}/model`);
    const tips = page.getByTestId('ai-advice');
    const renders = page.getByTestId('repair-renders');
    await expect(tips).toBeVisible();
    await expect(renders).toBeVisible();

    // What a vendor reads: the band, the tips with the part as a label, and that the team decides.
    await expect(tips.getByRole('heading', { name: 'Çekim önerileri' })).toBeVisible();
    await expect(tips.locator('[data-capture-band]')).toHaveText('Geliştirilmeli');
    await expect(tips.getByRole('listitem')).toHaveCount(3);
    await expect(tips.getByText('Bölüm: kulp')).toBeVisible();
    await expect(tips.getByText('Bunlar öneridir. Modelinizi ekibimiz inceler ve kararı ekibimiz verir.')).toBeVisible();
    // Never a number of the judgement, a flaw or a model name.
    await expect(tips).not.toContainText(/\d/);
    await expect(page.locator('body')).not.toContainText(/claude|judge-v|Erimiş yüzey/i);

    // The repair's before and after: both panes stacked below 640 px, one row of six view buttons, every image named.
    await expect(renders.getByRole('heading', { name: 'Onarım öncesi ve sonrası' })).toBeVisible();
    const radios = renders.getByRole('radio');
    await expect(radios).toHaveCount(6);
    await expect(renders.getByRole('radio', { name: 'Ön', exact: true })).toHaveAttribute('aria-checked', 'true');
    const beforePane = renders.locator('[data-review-pane="before"]');
    const afterPane = renders.locator('[data-review-pane="after"]');
    await expect(beforePane.getByRole('img', { name: 'Onarımdan önce, Ön görünümü' })).toBeVisible();
    await expect(afterPane.getByRole('img', { name: 'Onarımdan sonra, Ön görünümü' })).toBeVisible();
    expect(await top(afterPane)).toBeGreaterThan(await top(beforePane));
    for (const radio of await radios.all()) expect((await radio.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    // Arrow keys move the view for both panes.
    await renders.getByRole('radio', { name: 'Ön', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(renders.getByRole('radio', { name: 'Arka', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(renders.getByRole('radio', { name: 'Arka', exact: true })).toBeFocused();
    await expect(afterPane.getByRole('img', { name: 'Onarımdan sonra, Arka görünümü' })).toBeVisible();

    // Reading order: the preview with its before/after, then the validation panel with the lock and the tips, then the history.
    expect(await before(renders, tips)).toBe(true);
    expect(await before(page.getByText('Yayın kilidi'), tips)).toBe(true);
    expect(await before(tips, page.getByRole('heading', { name: 'Versiyon geçmişi' }))).toBe(true);

    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    // The page only read: no write, and no admin route.
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    expect(calls.filter((call) => call.path.startsWith('/admin/'))).toEqual([]);
    // With CAPTURE_REVIEW_SHOTS=<dir> the page is saved for a human to look at.
    if (process.env.CAPTURE_REVIEW_SHOTS) await page.screenshot({ path: `${process.env.CAPTURE_REVIEW_SHOTS}/vendor-model-360.png`, fullPage: true });
  });

  test('admin model detail: AI card, renders, photo card closed, pre-check history; no horizontal overflow, in reading order', async ({ page }) => {
    const calls = await mock(page, 'ADMIN');
    await page.goto(`/admin/products/models/${ASSET}`);
    const ai = page.getByRole('region', { name: 'Yapay zekâ notu' });
    const renders = page.getByRole('region', { name: 'Görüntüler' });
    const photos = page.getByRole('region', { name: 'Çekim fotoğrafları' });
    const history = page.getByRole('region', { name: 'Ön kontrol geçmişi' });
    for (const card of [ai, renders, photos, history]) await expect(card).toBeVisible();

    // The AI card: the fixed sentence first, the score as a plain number with its hint, flaws, the vendor's view, the note.
    await expect(ai.locator('#ai-note-disclaimer')).toHaveText('Bu not yapay zekânın görüşüdür; hiçbir şeye karar vermez. Onay ve ret sizin kararınızdır.');
    await expect(ai.getByTestId('ai-score')).toHaveText('58 / 100');
    await expect(ai.getByText('Tek bir değerlendirme birkaç puan sapabilir.')).toBeVisible();
    await expect(ai.getByTestId('ai-vendor-sees')).toHaveText('Satıcının gördüğü (bu puandan): Geliştirilmeli');
    await expect(ai.getByText('Erimiş yüzey')).toBeVisible();
    await expect(ai.locator('[lang="tr"]')).toContainText('Sol taraftaki kol erimiş görünüyor');
    expect(await before(ai.locator('#ai-note-disclaimer'), ai.getByTestId('ai-score'))).toBe(true);

    // A flaw selects its render in the viewer.
    await ai.getByRole('button', { name: 'görünüm: Sol' }).click();
    await expect(renders.getByRole('radio', { name: 'Sol', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(renders.getByRole('img', { name: 'Onarımdan önce, Sol görünümü' })).toBeVisible();
    expect(await top(renders.locator('[data-review-pane="after"]'))).toBeGreaterThan(await top(renders.locator('[data-review-pane="before"]')));

    // The photo card is closed: what is kept and that the look is recorded, no photo, and no request for one.
    await expect(photos.getByText('9 fotoğraf')).toBeVisible();
    await expect(photos.getByText('Fotoğrafları açtığınızda bu sete ilk bakışınız denetim kaydına yazılır.')).toBeVisible();
    await expect(photos.getByRole('button', { name: 'Fotoğrafları göster' })).toBeVisible();
    await expect(photos.getByRole('img')).toHaveCount(0);
    expect(calls.filter((call) => call.path.includes('/frames/') || call.path.endsWith('/view'))).toEqual([]);

    // The pre-check history: what the vendor was told beside what the model read, stacked at this width.
    await expect(history.getByRole('heading', { name: 'Satıcıya söylenen' }).first()).toBeVisible();
    await expect(history.getByRole('heading', { name: 'Modelin okuduğu' }).first()).toBeVisible();
    expect(await top(history.locator('[data-precheck-side="model"]'))).toBeGreaterThan(await top(history.locator('[data-precheck-side="vendor"]')));
    await expect(history.getByText(/şu an beyan edilen ölçüyle/)).toBeVisible();

    // Reading order: the AI card, the renders, the photos, the pre-checks, then the decision.
    const decision = page.locator('#a20-note');
    expect(await before(ai, renders)).toBe(true);
    expect(await before(renders, photos)).toBe(true);
    expect(await before(photos, history)).toBe(true);
    expect(await before(history, decision)).toBe(true);
    // Both decision buttons point to the sentence that the note decides nothing.
    for (const name of ['Modeli onayla', 'Reddet']) {
      await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-describedby', 'ai-note-disclaimer');
      await expect(page.getByRole('button', { name, exact: true })).toBeEnabled();
    }

    // The new cards do not widen the page. (The decision bar's note field has had a 280 px minimum since before OC-09.)
    for (const card of [ai, renders, photos, history]) {
      const box = (await card.boundingBox())!;
      expect(box.x + box.width, await card.getAttribute('aria-label') ?? '').toBeLessThanOrEqual(360);
    }
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    if (process.env.CAPTURE_REVIEW_SHOTS) await page.screenshot({ path: `${process.env.CAPTURE_REVIEW_SHOTS}/admin-model-360.png`, fullPage: true });
  });
});
