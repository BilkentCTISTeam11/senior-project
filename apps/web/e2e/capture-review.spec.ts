import { mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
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

/** A PNG of `width × height` from a colour per pixel, so a screenshot shows a shape and not a blank box (OC-10a part 11). */
function png(width: number, height: number, colour: (x: number, y: number) => [number, number, number]): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) rows.set(colour(x, y), y * (width * 3 + 1) + 1 + x * 3);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
/** A render: a chair-ish block on a light ground. */
const RENDER = png(256, 256, (x, y) => {
  const seat = y > 120 && y < 150 && x > 60 && x < 196;
  const back = y > 40 && y <= 120 && x > 60 && x < 84;
  const leg = y >= 150 && y < 220 && ((x > 64 && x < 74) || (x > 182 && x < 192));
  return seat || back || leg ? [120, 84, 52] : [236, 236, 232];
});
/** The next version's render: the back made a little taller (OC-10a part 13, old beside new). */
const RENDER_2 = png(256, 256, (x, y) => {
  const seat = y > 120 && y < 150 && x > 60 && x < 196;
  const back = y > 20 && y <= 120 && x > 60 && x < 84;
  const leg = y >= 150 && y < 220 && ((x > 64 && x < 74) || (x > 182 && x < 192));
  return seat || back || leg ? [96, 70, 44] : [236, 236, 232];
});
const VERSION_2 = '66666666-6666-4666-8666-666666666666';
/** A product photo as a phone might give it (a PNG; the page re-encodes it as baseline JPEG). */
const PHOTO = png(640, 480, (x, y) => [180 + ((x >> 4) % 2) * 40, 150 + ((y >> 4) % 2) * 40, 120]);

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

/**
 * OC-10a part 11: what the photo-model routes answer in a test. Without it the feature is not open for the vendor (403
 * PHOTO_MODEL_NOT_OPEN), as for every vendor outside the first opening: the other pages then show no link to it.
 */
interface PhotoModelMock {
  /** The OBJECT_CAPTURE grant of `/users/me`: its text version, or null for none. */
  consentVersion: number | null;
  /** `GET …/photo-model`, read again on every poll. */
  model: () => unknown;
  /** `GET …/photo-set`. */
  set: () => unknown;
  /** `POST …/photo-set` (and `/photos`): what it answers; the request is kept in `uploads`. */
  upload?: () => unknown;
  uploads?: { contentType: string; bytes: number; slots: string | null; files: number; jpegFiles: number }[];
  /** OC-10a part 12: `POST …/photo-model/<route>` (corrections, answers, size-answer); the body is kept in `rounds`. */
  round?: (route: string, body: unknown) => unknown;
  rounds?: { route: string; body: unknown }[];
  /** OC-10a part 10: how many stored photos the live set serves (`GET …/photo-set/photos/:index`); 3 by default. */
  storedPhotos?: number;
  /** `POST …/photo-model/versions/:id/accept`: what it answers; the request is kept in `accepts`. */
  accept?: (body: unknown) => unknown;
  accepts?: { versionId: string; body: unknown }[];
}

async function mock(page: Page, role: 'VENDOR_USER' | 'ADMIN', photoModel?: PhotoModelMock): Promise<Calls> {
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
    if (path === '/users/me') {
      const version = photoModel?.consentVersion ?? null;
      return json({
        ...me(role),
        consents: version === null ? [] : [{ type: 'OBJECT_CAPTURE', grantedAt: '2026-11-10T08:00:00.000Z', withdrawnAt: null, textVersion: version }],
        objectCaptureConsent: { enabled: true, grantable: true, latest: 2, required: 1 },
      });
    }
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    const photoRoute = path.startsWith(`/vendor/products/${PRODUCT}/photo-`);
    if (photoRoute && !photoModel) return json({ statusCode: 403, code: 'PHOTO_MODEL_NOT_OPEN', message: 'not open' }, 403);
    if (photoModel && path === `/vendor/products/${PRODUCT}/photo-model` && method === 'GET') return json(photoModel.model());
    if (photoModel && path === `/vendor/products/${PRODUCT}/photo-set` && method === 'GET') return json(photoModel.set());
    // OC-10a part 10: a stored photo of the live set, as the API answers it (private bytes); the index outside the set is a 404.
    const stored = /^\/vendor\/products\/[^/]+\/photo-set\/photos\/(\d+)$/.exec(path);
    if (photoModel && stored && method === 'GET') {
      if (Number(stored[1]) >= (photoModel.storedPhotos ?? 3)) return json({ statusCode: 404, code: 'NOT_FOUND', message: 'Not found.' }, 404);
      return route.fulfill({ status: 200, contentType: 'image/jpeg', body: PHOTO });
    }
    const acceptRoute = /^\/vendor\/products\/[^/]+\/photo-model\/versions\/([^/]+)\/accept$/.exec(path);
    if (photoModel?.accept && method === 'POST' && acceptRoute) {
      const sent = route.request().postDataJSON() as unknown;
      photoModel.accepts?.push({ versionId: acceptRoute[1]!, body: sent });
      return json(photoModel.accept(sent), 200);
    }
    if (path.startsWith(`/admin/assets/${ASSET}/photo-model/`)) return route.fulfill({ status: 200, contentType: 'image/png', body: path.endsWith('/glb') ? PIXEL : RENDER });
    if (photoModel && path.startsWith(`/vendor/products/${PRODUCT}/photo-model/versions/`) && path.includes('/renders/')) {
      // A later version's renders differ a little, so old beside new shows two pictures.
      return route.fulfill({ status: 200, contentType: 'image/png', body: path.includes(VERSION_2) ? RENDER_2 : RENDER });
    }
    const roundRoute = /^\/vendor\/products\/[^/]+\/photo-model\/(corrections|answers|size-answer)$/.exec(path)?.[1];
    if (photoModel?.round && method === 'POST' && roundRoute) {
      const sent = route.request().postDataJSON() as unknown;
      photoModel.rounds?.push({ route: roundRoute, body: sent });
      return json(photoModel.round(roundRoute, sent), 201);
    }
    if (photoModel?.upload && method === 'POST' && (path === `/vendor/products/${PRODUCT}/photo-set` || path === `/vendor/products/${PRODUCT}/photo-set/photos`)) {
      // What the browser sent: a multipart body with `slots` first and the re-encoded photos as JPEG.
      const request = route.request();
      const raw = request.postDataBuffer() ?? Buffer.alloc(0);
      const text = raw.toString('latin1');
      photoModel.uploads?.push({
        contentType: request.headers()['content-type'] ?? '',
        bytes: raw.length,
        slots: /name="slots"\r\n\r\n([^\r]*)/.exec(text)?.[1] ?? null,
        files: (text.match(/name="photos"; filename=/g) ?? []).length,
        jpegFiles: (text.match(/Content-Type: image\/jpeg\r\n\r\n\xff\xd8\xff/g) ?? []).length,
      });
      return json(photoModel.upload(), 201);
    }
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

// ── OC-10a part 11: the vendor's model from photos ──────────────────────────────────────────────────────────────────

const VERSION = '55555555-5555-4555-8555-555555555555';
const PM_VIEWS = ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'] as const;
const photoSet = (slots: readonly string[]) => ({
  photoSet: {
    id: SET, createdAt: '2026-11-15T09:00:00.000Z', expiresAt: '2026-12-15T09:00:00.000Z', frontIndex: 0,
    photos: slots.map((slot, index) => ({ index, slot, width: 2048, height: 1536 })), missing: [], maxPhotos: 12,
  },
});
/** Words the vendor must never see on this page (OC-00 rule 12), each also planted in the mocked answers below. */
const LEAKS = /claude|fable|pm-draft|score|puan|USD|maliyet|SECRET|41234|token/i;
const planted = { score: 87.5, costUsd: 1.42, model: 'claude-fable-5-2-20261001', promptVersion: 'pm-draft-v3', draft: { parts: ['SECRET_PART'] }, buildReport: { triangles: 41234 } };
const run = (extra: Record<string, unknown>) => ({
  id: 'run-1', status: 'WORKING', step: 'DRAFTING', reason: null, resumeAt: null, createdAt: '2026-11-15T09:10:00.000Z', finishedAt: null,
  expiresAt: '2026-12-15T09:00:00.000Z', filesPurged: false, canCancel: true, versions: [], questions: [], ...planted, ...extra,
});
const readyVersion = {
  id: VERSION, n: 1, origin: 'FIRST', layer: null, createdAt: '2026-11-15T09:16:00.000Z', band: 'NEEDS_WORK', accepted: false, ...planted,
  checks: [
    { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, action: 'ANSWER', detail: { depthMm: 14.9 } },
    { code: 'PATTERN_SEAM', layer: 'materials', level: 'FAIL', question: false, reshoot: false, action: 'TEAM' },
    { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', question: false, reshoot: false, action: 'CORRECT' },
    { code: 'SIZE_UNCHECKED', layer: 'size', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' },
    { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' },
  ],
  uncheckedLayers: ['size', 'detail'],
  renders: PM_VIEWS.map((view) => ({ view, path: `/api/v1/vendor/products/${PRODUCT}/photo-model/versions/${VERSION}/renders/${view}` })),
  glbPath: `/api/v1/vendor/products/${PRODUCT}/photo-model/versions/${VERSION}/glb`,
};
const questions = [
  { id: 'q1', versionId: VERSION, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: { count: 2 } },
  { id: 'q2', versionId: VERSION, source: 'MODEL', code: 'MATERIAL', kind: 'CHOICE', options: ['Metal', 'Ahşap'], photoIndex: 1, text: 'Ayaklar metal mi, ahşap mı?', params: {} },
];
const shots = process.env.CAPTURE_REVIEW_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

test.describe('OC-10a part 11: model from photos at 360 × 640', () => {
  test.use({ viewport: { width: 360, height: 640 } });

  test('photo slots: six views with what to shoot, the consent text, and a real re-encode and upload', async ({ page }) => {
    let stored: readonly string[] | null = null;
    const pm: PhotoModelMock = {
      consentVersion: null,
      model: () => ({ run: null, roundsLeft: 6, canStart: true, ...planted }),
      set: () => (stored ? photoSet(stored) : { photoSet: null }),
      upload: () => {
        stored = ['FRONT', 'DIAGONAL_LEFT', 'SIDE'];
        return photoSet(stored).photoSet;
      },
      uploads: [],
    };
    const calls = await mock(page, 'VENDOR_USER', pm);
    await page.goto(`/vendor/products/${PRODUCT}/photo-model`);
    await expect(page.getByRole('heading', { level: 1, name: 'Fotoğraflardan model' })).toBeVisible();

    // The consent first: the legal package's text with the draft note, a checkbox, two equal choices.
    const consent = page.getByTestId('photo-consent');
    await expect(consent).toHaveAttribute('data-consent-state', 'ask');
    await expect(consent.getByTestId('photo-consent-draft')).toHaveText('Bu metin taslaktır; avukat onayından sonra yayımlanır.');
    const grant = consent.getByRole('button', { name: 'İzin ver', exact: true });
    const decline = consent.getByRole('button', { name: 'İzin verme', exact: true });
    await expect(grant).toBeDisabled();
    const [g, d] = [(await grant.boundingBox())!, (await decline.boundingBox())!];
    expect(Math.abs(g.height - d.height)).toBeLessThanOrEqual(1);
    expect(g.height).toBeGreaterThanOrEqual(44);
    if (shots) await page.screenshot({ path: `${shots}/photo-model-consent-360.png`, fullPage: true });

    // The slots: six, each with one sentence of what to shoot; the required ones marked missing.
    const slots = page.getByTestId('photo-slots');
    await expect(slots.locator('[data-photo-slot]')).toHaveCount(6);
    await expect(slots.locator('[data-photo-slot="FRONT"]')).toContainText('Ürünün ön yüzünü tam karşıdan, tamamı görünecek şekilde çekin.');
    await expect(slots.locator('[data-missing]')).toHaveCount(4);
    await expect(page.getByTestId('photo-model-size')).toContainText('Genişlik 55 cm · Derinlik 60 cm · Yükseklik 90 cm');
    await expect(page.getByRole('button', { name: 'Modelimi oluştur' })).toBeDisabled();

    // Grant (the server's answer is mocked), then choose three photos and upload them.
    await consent.getByRole('checkbox').check();
    await page.route(`**/api/v1/vendor/consents/object-capture/grant`, (route) => {
      pm.consentVersion = 2;
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ created: true, grantedAt: '2026-11-15T09:05:00.000Z', textVersion: 2 }) });
    });
    await grant.click();
    await expect(consent).toHaveAttribute('data-consent-state', 'granted');
    for (const slot of ['FRONT', 'DIAGONAL_LEFT', 'SIDE']) {
      await page.getByTestId(`photo-file-${slot}`).setInputFiles({ name: `${slot.toLowerCase()}.png`, mimeType: 'image/png', buffer: PHOTO });
    }
    await expect(slots.locator('[data-photo-slot] img')).toHaveCount(3);
    await expect(slots.locator('[data-missing]')).toHaveCount(0);
    if (shots) await page.screenshot({ path: `${shots}/photo-model-slots-360.png`, fullPage: true });
    await slots.getByRole('button', { name: 'Fotoğrafları yükle' }).click();
    await expect(slots.getByText('Fotoğraflar yüklendi.')).toBeVisible();
    // The browser re-encoded each PNG as a JPEG and sent the views in the order of the files.
    expect(pm.uploads).toHaveLength(1);
    expect(pm.uploads![0]!.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(pm.uploads![0]!.slots).toBe('FRONT,DIAGONAL_LEFT,SIDE');
    expect(pm.uploads![0]!.files).toBe(3);
    expect(pm.uploads![0]!.jpegFiles).toBe(3);
    // The set is read again: the start is open now.
    await expect(page.getByRole('button', { name: 'Modelimi oluştur' })).toBeEnabled();

    await expect(page.locator('body')).not.toContainText(LEAKS);
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    expect(calls.filter((call) => call.path.startsWith('/admin/'))).toEqual([]);
  });

  test('a working run: the step in the vendor\'s words, cancel, polled while it works', async ({ page }) => {
    let reads = 0;
    const pm: PhotoModelMock = {
      consentVersion: 2,
      model: () => {
        reads += 1;
        return { run: run({ status: 'WORKING', step: reads < 2 ? 'PREPARING' : 'DRAFTING' }), roundsLeft: 6, canStart: false };
      },
      set: () => photoSet(['FRONT', 'DIAGONAL_LEFT', 'SIDE']),
    };
    const calls = await mock(page, 'VENDOR_USER', pm);
    await page.goto(`/vendor/products/${PRODUCT}/photo-model`);
    const working = page.getByTestId('photo-model-working');
    await expect(working).toContainText('Modeliniz hazırlanıyor.');
    // The next poll, about 2.5 s later, brings the next step.
    await expect(working.locator('[data-run-step]')).toHaveText('Ürünün parçaları ve ölçüleri çıkarılıyor.', { timeout: 6_000 });
    await expect(page.getByTestId('photo-model-expires')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Çalışmayı iptal et' })).toBeVisible();
    // Photos cannot be added while it works; the button to start is not offered.
    await expect(page.getByTestId('photo-upload-reason')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Modelimi oluştur' })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(LEAKS);
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    if (shots) {
      await page.getByTestId('photo-model-run').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${shots}/photo-model-working-360.png`, fullPage: true });
    }
  });

  test('the first ready version: six renders fetched with the token, the band, checks as sentences, questions read-only', async ({ page }) => {
    const pm: PhotoModelMock = {
      consentVersion: 2,
      model: () => ({ run: run({ status: 'READY', step: null, versions: [readyVersion], questions }), roundsLeft: 6, canStart: false }),
      set: () => photoSet(['FRONT', 'DIAGONAL_LEFT', 'SIDE']),
    };
    const calls = await mock(page, 'VENDOR_USER', pm);
    await page.goto(`/vendor/products/${PRODUCT}/photo-model`);
    const version = page.getByTestId('photo-model-version');
    await expect(version.getByRole('heading', { name: 'Model, 1. sürüm' })).toBeVisible();
    await expect(version.locator('[data-capture-band]')).toHaveText('Geliştirilmeli');
    // The renders: six view buttons of at least 44 px, the shown one loaded as a blob through the API.
    const radios = version.getByRole('radio');
    await expect(radios).toHaveCount(6);
    for (const radio of await radios.all()) expect((await radio.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // Part 12: the renders are the compare view's, beside the photo (part 10: the stored photo, fetched through the API).
    const image = version.getByRole('img', { name: '1. sürüm, Ön görünümü' });
    await expect(image).toBeVisible();
    expect(await image.getAttribute('src')).toMatch(/^blob:/);
    await expect(version.getByRole('img', { name: 'Fotoğrafınız: Fotoğraf 1 · Ön' })).toBeVisible();
    await version.getByRole('radio', { name: 'Sol ön', exact: true }).click();
    await expect(version.getByRole('img', { name: '1. sürüm, Sol ön görünümü' })).toBeVisible();
    // The checks: sentences; the team's fault says so; nothing checked is named; the questions are read-only.
    const checks = version.getByTestId('photo-model-checks');
    await expect(checks.getByRole('listitem')).toHaveCount(3);
    await expect(checks).toContainText('ekibimiz buna bakacak');
    await expect(version.getByTestId('photo-model-unchecked')).toContainText('Ölçü, Ayrıntılar');
    const asked = version.getByTestId('photo-model-questions');
    await expect(asked.getByRole('listitem')).toHaveCount(2);
    await expect(asked).toContainText('Ayaklar metal mi, ahşap mı?');
    // A server without `limits` (part 7's) takes no round: the answers are shown, and nothing can be sent.
    await expect(asked.locator('button:enabled, input:enabled, textarea:enabled')).toHaveCount(0);
    await expect(asked).toContainText('Şu anda yeni tur başlatılamaz.');
    // Part 10: no "coming soon" line any more; the accept step stands closed under the version.
    await expect(version.getByTestId('photo-model-soon')).toHaveCount(0);
    await expect(version.getByTestId('photo-model-accept')).toHaveAttribute('data-accept-open', 'false');
    // The 3D preview stays closed until asked for: the GLB is not fetched.
    await expect(version.getByRole('button', { name: '3B önizlemeyi aç' })).toBeVisible();
    expect(calls.filter((call) => call.path.endsWith('/glb'))).toEqual([]);
    // Only the views shown were asked for. (The dev server runs React's StrictMode, which starts every effect twice and
    // aborts the first: so each view may appear twice here; in production it is fetched once.)
    expect([...new Set(calls.filter((call) => call.path.includes('/renders/')).map((call) => call.path.split('/').at(-1)))]).toEqual(['front', 'front_left']);
    // And only the stored photo shown.
    expect([...new Set(calls.filter((call) => call.path.includes('/photo-set/photos/')).map((call) => call.path))]).toEqual([`/vendor/products/${PRODUCT}/photo-set/photos/0`]);

    await expect(page.locator('body')).not.toContainText(LEAKS);
    await expect(page.locator('body')).not.toContainText(/PARTS_INTERSECT|PATTERN_SEAM|NOT_CHECKED|vendorPhotoModel\./);
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/photo-model-ready-360.png`, fullPage: true });
  });
});

// ── OC-10a parts 12 and 13: compare, mark, correct, answer, history ─────────────────────────────────────────────────

const limitsOf = (extra: Record<string, unknown> = {}) => ({ roundsLeft: 5, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: true, layers: ['PARTS', 'SURFACE', 'FRAME'], ...planted, ...extra });
const secondVersion = {
  ...readyVersion, id: VERSION_2, n: 2, parentVersionId: VERSION, origin: 'CORRECTION', layer: 'PARTS', createdAt: '2026-11-15T10:20:00.000Z',
  checks: [
    { code: 'PART_FLOATS', layer: 'structure', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' },
    { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', question: false, reshoot: false, action: 'CORRECT' },
    { code: 'COUNTS_UNCHECKED', layer: 'counts', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' },
    { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' },
  ],
  uncheckedLayers: ['counts', 'detail'],
  renders: PM_VIEWS.map((view) => ({ view, path: `/api/v1/vendor/products/${PRODUCT}/photo-model/versions/${VERSION_2}/renders/${view}` })),
  glbPath: `/api/v1/vendor/products/${PRODUCT}/photo-model/versions/${VERSION_2}/glb`,
};
const doneRound = {
  id: 'round-1', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: VERSION, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: VERSION_2, versionN: 2, ...planted,
  points: [
    { text: 'Üç çubuk küçük halkada birleşiyor.', photo: null, render: { versionId: VERSION, view: 'front', rect: { x: 0.3, y: 0.4, w: 0.3, h: 0.2 } }, counts: { BARS_AT_MARK: 3 }, ...planted },
    { text: 'Minder havada duruyor.', photo: null, render: null, counts: null },
  ],
  answers: [],
};
const shotsOf = async (page: Page, name: string, target?: Locator) => {
  if (!shots) return;
  if (target) await target.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/${name}`, fullPage: true });
  // A full-page shot resizes the page for a moment: let it settle before the next click lands.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 150)))));
};

test.describe('OC-10a parts 12 and 13: corrections at 360 × 640', () => {
  test.use({ viewport: { width: 360, height: 640 } });

  test('a two-point round: a mark drawn with the pointer, a count, sent once with the documented body', async ({ page }) => {
    let sentRound = false;
    const pm: PhotoModelMock = {
      consentVersion: 2,
      model: () =>
        sentRound
          ? { run: run({ status: 'WORKING', step: 'DRAFTING', versions: [readyVersion], questions: [], rounds: [{ ...doneRound, state: 'WORKING', versionId: null, versionN: null, baseVersionId: null, createdAt: null, points: [] }] }), roundsLeft: 4, canStart: false, limits: limitsOf({ roundsLeft: 4, canCorrect: false }) }
          : { run: run({ status: 'READY', step: null, versions: [readyVersion], questions: [], rounds: [] }), roundsLeft: 5, canStart: false, limits: limitsOf() },
      set: () => photoSet(['FRONT', 'DIAGONAL_LEFT', 'SIDE']),
      round: () => {
        sentRound = true;
        return pm.model();
      },
      rounds: [],
    };
    const calls = await mock(page, 'VENDOR_USER', pm);
    await page.goto(`/vendor/products/${PRODUCT}/photo-model`);
    const compare = page.getByTestId('photo-model-compare');
    await expect(compare.getByRole('img', { name: '1. sürüm, Ön görünümü' })).toBeVisible();
    await expect(page.getByTestId('rounds-left')).toHaveText('Bu ürün için 5 tur hakkınız kaldı.');
    // The CORRECT row of the checks leads into the form; here the form is opened from its own button.
    const round = page.getByTestId('photo-model-round');
    await round.getByRole('button', { name: 'Düzeltme iste' }).click();
    // Part 8: the API offers FRAME as well; its help says when it runs as a parts correction.
    await expect(round.getByRole('radio')).toHaveCount(3);
    await expect(round.getByRole('radio', { name: /İnce metal iskelet/ })).toBeVisible();
    await expect(round).toContainText('Modelde ince metal çubuklardan bir iskelet yoksa ya da iskelet ürünün taramasından ölçülemiyorsa bu düzeltme parça düzeltmesi olarak yapılır.');
    await round.getByRole('radio', { name: /Parçalar ve yapı/ }).check();

    // Point 1: a sentence and a rectangle drawn on the render with the pointer.
    await round.getByRole('button', { name: 'Yeni nokta yaz' }).click();
    await round.getByRole('textbox').fill('Üç çubuk küçük halkada birleşiyor.');
    await expect(round.getByTestId('round-counter')).toHaveText('34 / 300');
    const layer = page.locator('[data-testid="compare-render"] [data-mark-layer]');
    await layer.scrollIntoViewIfNeeded();
    // Review major 4: the picture scrolls until "Bölge işaretle" is on.
    await expect(layer).not.toHaveAttribute('data-drawing', 'true');
    await page.locator('[data-testid="compare-render"] [data-mark-draw]').click();
    await expect(layer).toHaveAttribute('data-drawing', 'true');
    const box = (await layer.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.45, { steps: 4 });
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.6, { steps: 4 });
    await page.mouse.up();
    const drawn = page.locator('[data-testid="compare-render"] [data-mark-rect]');
    await expect(drawn).toBeVisible();
    const [x, y, w, h] = (await drawn.getAttribute('data-mark-rect'))!.split(',').map(Number);
    expect(x).toBeCloseTo(0.25, 1);
    expect(y).toBeCloseTo(0.3, 1);
    expect(w).toBeCloseTo(0.4, 1);
    expect(h).toBeCloseTo(0.3, 1);
    await shotsOf(page, 'photo-model-mark-360.png', compare);
    await round.getByRole('button', { name: 'Noktayı ekle' }).click();

    // Point 2: a count from the closed list, labelled as not checked automatically.
    await round.getByRole('button', { name: 'Yeni nokta yaz' }).click();
    await round.getByRole('textbox').fill('Minder havada duruyor.');
    await round.getByText('Sayı belirtin (isteğe bağlı)').click();
    await expect(round.getByText('Kendiliğinden kontrol edilmez.').first()).toBeVisible();
    await round.getByLabel('Minder').fill('1');
    await round.getByRole('button', { name: 'Noktayı ekle' }).click();
    await expect(round.locator('[data-round-point]')).toHaveCount(2);
    await expect(round.locator('[data-round-point="0"]')).toContainText('Model, Ön görünümünde işaret');
    await shotsOf(page, 'photo-model-round-360.png', round);
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);

    // Sent once, even with a double tap.
    await round.getByRole('button', { name: 'Düzeltmeyi gönder' }).dblclick();
    await expect(page.getByTestId('photo-model-working')).toBeVisible();
    expect(pm.rounds).toHaveLength(1);
    const sent = pm.rounds![0]!.body as { layer: string; baseVersionId: string; points: Record<string, unknown>[] };
    expect(pm.rounds![0]!.route).toBe('corrections');
    expect(Object.keys(sent).sort()).toEqual(['baseVersionId', 'layer', 'points']);
    expect(sent.layer).toBe('PARTS');
    expect(sent.baseVersionId).toBe(VERSION);
    expect(sent.points).toHaveLength(2);
    expect(Object.keys(sent.points[0]!).sort()).toEqual(['render', 'text']);
    expect(sent.points[0]).toMatchObject({ text: 'Üç çubuk küçük halkada birleşiyor.', render: { versionId: VERSION, view: 'front', rect: { x, y, w, h } } });
    expect(Object.keys((sent.points[0]!.render as { rect: object }).rect).sort()).toEqual(['h', 'w', 'x', 'y']);
    expect(sent.points[1]).toEqual({ text: 'Minder havada duruyor.', counts: { CUSHIONS: 1 } });
    await expect(page.locator('[data-history-entry="CORRECTION"]')).toHaveAttribute('data-round-state', 'WORKING');
    await expect(page.locator('body')).not.toContainText(LEAKS);
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([`/vendor/products/${PRODUCT}/photo-model/corrections`]);
    await shotsOf(page, 'photo-model-sent-360.png', page.getByTestId('photo-model-run'));
  });

  test('answering the questions: yes or no, an option, a number, sent together as one round', async ({ page }) => {
    let answered = false;
    const asked = [
      ...questions,
      { id: 'q3', versionId: VERSION, source: 'MODEL', code: 'MODEL_LEG_COUNT', kind: 'COUNT', options: [], photoIndex: 0, text: 'Kaç ayak yere basıyor?', params: {} },
    ];
    const pm: PhotoModelMock = {
      consentVersion: 2,
      model: () =>
        answered
          ? { run: run({ status: 'WORKING', step: 'PREPARING', versions: [readyVersion], questions: [] }), roundsLeft: 4, canStart: false, limits: limitsOf({ roundsLeft: 4, canCorrect: false }) }
          : { run: run({ status: 'READY', step: null, versions: [readyVersion], questions: asked, rounds: [] }), roundsLeft: 5, canStart: false, limits: limitsOf() },
      set: () => photoSet(['FRONT', 'DIAGONAL_LEFT', 'SIDE']),
      round: () => {
        answered = true;
        return pm.model();
      },
      rounds: [],
    };
    const calls = await mock(page, 'VENDOR_USER', pm);
    await page.goto(`/vendor/products/${PRODUCT}/photo-model`);
    const form = page.getByTestId('photo-model-questions');
    await expect(form.getByRole('heading', { name: 'Soruları cevaplayın' })).toBeVisible();
    await form.locator('[data-question="q1"]').getByRole('button', { name: 'Hayır' }).click();
    await form.locator('[data-question="q2"]').getByRole('button', { name: 'Metal' }).click();
    await form.locator('[data-question="q3"]').getByRole('spinbutton').fill('3');
    for (const control of await form.getByRole('button').all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(form.locator('[data-question="q2"]').getByRole('button', { name: 'Metal' })).toHaveAttribute('aria-pressed', 'true');
    // An element shot: it does not resize the page (a full-page shot here made the next tap miss in this harness).
    if (shots) await form.screenshot({ path: `${shots}/photo-model-answers-360.png` });
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    await form.getByRole('button', { name: 'Cevapları gönder' }).click();
    await expect(page.getByTestId('photo-model-working')).toBeVisible();
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([`/vendor/products/${PRODUCT}/photo-model/answers`]);
    expect(pm.rounds).toEqual([{
      route: 'answers',
      body: { versionId: VERSION, answers: [{ questionId: 'q1', answer: { yes: false } }, { questionId: 'q2', answer: { choice: 'Metal' } }, { questionId: 'q3', answer: { count: 3 } }] },
    }]);
    await expect(page.locator('body')).not.toContainText(LEAKS);
  });

  test('the history: rounds with what was written, version 2 beside version 1 with the checks that changed', async ({ page }) => {
    const failed = {
      ...doneRound, id: 'round-2', layer: 'SURFACE', baseVersionId: VERSION_2, createdAt: '2026-11-15T11:00:00.000Z', state: 'FAILED', versionId: null, versionN: null,
      points: [{ text: 'Minder keten, açık bej.', photo: null, render: null, counts: null }],
    };
    const pm: PhotoModelMock = {
      consentVersion: 2,
      model: () => ({ run: run({ status: 'READY', step: null, reason: 'COULD_NOT_BUILD', versions: [secondVersion, readyVersion], questions: [], rounds: [doneRound, failed] }), roundsLeft: 4, canStart: false, limits: limitsOf({ roundsLeft: 4 }) }),
      set: () => photoSet(['FRONT', 'DIAGONAL_LEFT', 'SIDE']),
      round: () => pm.model(),
      rounds: [],
    };
    const calls = await mock(page, 'VENDOR_USER', pm);
    await page.goto(`/vendor/products/${PRODUCT}/photo-model`);
    await expect(page.getByTestId('photo-model-version')).toHaveAttribute('data-version', '2');
    // The counts the vendor stated are a layer of their own that nothing checked.
    await expect(page.getByTestId('photo-model-unchecked')).toContainText('Sayılar');
    const history = page.getByTestId('photo-model-history');
    await expect(history.locator('[data-history-entry]')).toHaveCount(3);
    const done = history.locator('[data-history-entry="CORRECTION"]').first();
    await expect(done).toContainText('Düzeltme · Parçalar ve yapı');
    await expect(done).toContainText('2. sürümü oluşturdu');
    await expect(done).toContainText('Üç çubuk küçük halkada birleşiyor.');
    await expect(done).toContainText('İşaretli bölgede birleşen çubuk: 3');
    const failedEntry = history.locator('[data-round-state="FAILED"]');
    await expect(failedEntry).toContainText('Tamamlanamadı');
    await expect(failedEntry.getByRole('button', { name: 'Yeniden gönder' })).toBeEnabled();

    await done.getByRole('button', { name: '2. sürümü öncekiyle karşılaştır' }).click();
    const pair = done.getByTestId('old-beside-new');
    await expect(pair.getByRole('img', { name: '1. sürüm (önceki), Ön görünümü' })).toBeVisible();
    await expect(pair.getByRole('img', { name: '2. sürüm, Ön görünümü' })).toBeVisible();
    await expect(pair.locator('[data-change]')).toHaveText([
      'Yeni: Modelde bir parça hiçbir yere dayanmadan duruyor.',
      'Giderildi: Modelde bazı parçalar birbirinin içinden geçiyor.',
      'Giderildi: Bir yüzeyde desenin ek yeri belli oluyor.',
    ]);
    // Fixed cameras: the scan review's note about the file's axes is not shown.
    await expect(pair).not.toContainText('Görünümler dosyanın eksenlerine göredir.');
    // Both panes stack at this width; the pair does not widen the page.
    const [first, second] = await pair.locator('figure').all();
    expect((await second!.boundingBox())!.y).toBeGreaterThan((await first!.boundingBox())!.y);
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    await shotsOf(page, 'photo-model-history-360.png', pair);

    // Send again puts the failed round's points back into the form, on version 2, its base.
    await failedEntry.getByRole('button', { name: 'Yeniden gönder' }).click();
    const round = page.getByTestId('photo-model-round');
    await expect(round).toHaveAttribute('data-round-open', 'true');
    await expect(round.getByRole('radio', { name: /Renk ve yüzey/ })).toBeChecked();
    await expect(round.locator('[data-round-point="0"]')).toContainText('Minder keten, açık bej.');
    await shotsOf(page, 'photo-model-resend-360.png', round);
    await expect(page.locator('body')).not.toContainText(LEAKS);
    await expect(page.locator('body')).not.toContainText(/vendorPhotoModel\.|captureReview\.|COUNTS_UNCHECKED|PART_FLOATS/);
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  test('part 8 review: the frame\'s rows by what they found, the layer on each version, a frame correction run as parts', async ({ page }) => {
    // Version 1: the frame measured from the scan, with fewer legs than the scan's feet and fewer pieces than the drawn frame.
    const first = {
      ...readyVersion, band: 'NEEDS_WORK',
      checks: [
        { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT', sources: ['SCAN'] },
        { code: 'PARTS_REMOVED', layer: 'structure', level: 'FLAG', question: false, reshoot: false, action: 'CORRECT', sources: ['FRAME_BARS_DRAFTED'] },
        { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE', reason: 'FEET_UNMATCHED' },
        { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' },
      ],
      uncheckedLayers: ['frame', 'detail'],
    };
    // Version 2: a FRAME correction that ran as a parts correction (the legs are not thin metal bars in the model).
    const second = {
      ...secondVersion, layer: 'FRAME', ranAs: 'PARTS',
      checks: [
        { code: 'PARTS_REMOVED', layer: 'structure', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT', sources: ['PARTS'] },
        { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE', reason: 'NOT_THIN_FRAME' },
        { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' },
      ],
      uncheckedLayers: ['frame', 'detail'],
    };
    const frameRound = { ...doneRound, layer: 'FRAME', points: [{ text: 'Dört ayak var, ince metal çubuklar.', photo: null, render: null, counts: { LEGS: 4 } }] };
    const pm: PhotoModelMock = {
      consentVersion: 2,
      model: () => ({ run: run({ status: 'READY', step: null, versions: [second, first], questions: [], rounds: [frameRound] }), roundsLeft: 4, canStart: false, limits: limitsOf({ roundsLeft: 4 }) }),
      set: () => photoSet(['FRONT', 'DIAGONAL_LEFT', 'SIDE']),
      round: () => pm.model(),
      rounds: [],
    };
    const calls = await mock(page, 'VENDOR_USER', pm);
    await page.goto(`/vendor/products/${PRODUCT}/photo-model`);
    const version = page.getByTestId('photo-model-version');
    await expect(version).toHaveAttribute('data-version', '2');
    await expect(version.getByTestId('photo-model-version-origin')).toHaveText('Düzeltme · İnce metal iskelet');
    await expect(version.getByTestId('photo-model-version-ran-as')).toHaveText('Bu düzeltme parça düzeltmesi olarak yapıldı.');
    await expect(version.locator('[data-check-code="PARTS_REMOVED"]')).toContainText('Önceki modeldeki bir parça bu modelde yok.');
    await expect(version.getByTestId('photo-model-unchecked')).toContainText('modelde ince metal çubuklardan bir iskelet bulunmadı');
    await shotsOf(page, 'photo-model-frame-as-parts-360.png', version);

    const history = page.getByTestId('photo-model-history');
    const entry = history.locator('[data-history-entry="CORRECTION"]');
    await expect(entry.locator('[data-history-ran-as]')).toHaveText('Bu düzeltme parça düzeltmesi olarak yapıldı.');
    await entry.getByRole('button', { name: '2. sürümü öncekiyle karşılaştır' }).click();
    const pair = entry.getByTestId('old-beside-new');
    // Review of bee8df2b (m9): the new side is the entry's own version: its origin and "made as parts" are read once, above.
    await expect(pair.getByTestId('old-beside-new-origins').getByRole('listitem')).toHaveText(['1. sürüm (önceki) · İlk model']);
    await expect(entry.getByText('Bu düzeltme parça düzeltmesi olarak yapıldı.')).toHaveCount(1);
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    await shotsOf(page, 'photo-model-frame-compare-360.png', pair);

    // Version 1: the first model's frame rows, the FLAG with its own sentence and the way into a correction.
    await history.locator('[data-history-entry="FIRST"]').getByRole('button', { name: '1. sürümü göster' }).click();
    await expect(version).toHaveAttribute('data-version', '1');
    await expect(version.getByTestId('photo-model-version-origin')).toHaveText('İlk model');
    await expect(version.locator('[data-check-code="COUNT_DIFFERS"]')).toContainText('Modelde ürünün taramasındakinden daha az ayak var.');
    const flag = version.locator('[data-check-code="PARTS_REMOVED"]');
    await expect(flag).toContainText('fotoğraflardan çizilen iskeletten daha az çubuk parçası var');
    await expect(flag.locator('[data-check-explain], [data-check-confirm]')).toHaveCount(0);
    await expect(version.getByTestId('photo-model-unchecked')).toContainText('taramada ürünün yere bastığı bir yerde modelde yere değen bir şey olmadığı için ölçülmüş sayılmadı');
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    await shotsOf(page, 'photo-model-frame-first-360.png', version);

    await expect(page.locator('body')).not.toContainText(LEAKS);
    await expect(page.locator('body')).not.toContainText(/vendorPhotoModel\.|FRAME_BARS|FEET_UNMATCHED|NOT_THIN_FRAME|COUNT_DIFFERS|PARTS_REMOVED/);
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });
});

// ── OC-10a part 10: accepting a version, the stored photos, the admin's photo-model card ────────────────────────────

test.describe('OC-10a part 10 at 360 × 640', () => {
  test.use({ viewport: { width: 360, height: 640 } });

  test('the accept step: every FAIL and unchecked layer ticked by hand, sent once with the documented body, then in review', async ({ page }) => {
    let acceptedNow = false;
    const ready = () => ({ run: run({ status: 'READY', step: null, inReview: false, versions: [readyVersion], questions: [], rounds: [] }), roundsLeft: 5, canStart: false, limits: limitsOf() });
    const inReview = () => ({ run: run({ status: 'ACCEPTED', step: null, inReview: true, versions: [{ ...readyVersion, accepted: true }], questions: [], rounds: [] }), roundsLeft: 5, canStart: false, limits: limitsOf() });
    const pm: PhotoModelMock = {
      consentVersion: 2,
      model: () => (acceptedNow ? inReview() : ready()),
      set: () => photoSet(['FRONT', 'DIAGONAL_LEFT', 'SIDE']),
      accept: () => {
        acceptedNow = true;
        return inReview();
      },
      accepts: [],
    };
    const calls = await mock(page, 'VENDOR_USER', pm);
    await page.goto(`/vendor/products/${PRODUCT}/photo-model`);
    const step = page.getByTestId('photo-model-accept');
    await step.getByRole('button', { name: '1. sürümü kabul et' }).click();
    await expect(step).toHaveAttribute('data-accept-open', 'true');
    const items = step.locator('[data-accept-item]');
    await expect(items).toHaveCount(4);
    await expect(step.locator('[data-accept-key="PATTERN_SEAM"]')).toContainText('Bu hâliyle kabul ediyorum.');
    await expect(step.locator('[data-accept-key="PARTS_INTERSECT"]')).toContainText('Ürün böyle, onaylıyorum.');
    await expect(step.locator('[data-accept-key="detail"]')).toContainText('Bunu fotoğraflarımla karşılaştırdım.');
    await expect(step.getByTestId('accept-what')).toContainText('Model onaylandığında fotoğraflarınız silinir.');
    const send = step.getByRole('button', { name: 'Kabul et ve incelemeye gönder' });
    await expect(send).toBeDisabled();
    // Each tick is a line of at least 44 px, ticked by hand: nothing is ticked for the vendor.
    for (const label of await step.locator('[data-accept-item] label').all()) expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    for (const box of await step.locator('[data-accept-item] input[type="checkbox"]').all()) {
      await expect(box).not.toBeChecked();
      await box.check();
    }
    await expect(send).toBeEnabled();
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    if (shots) await step.screenshot({ path: `${shots}/photo-model-accept-360.png` });
    await send.dblclick();
    await expect(page.getByTestId('photo-model-in-review')).toBeVisible();
    expect(pm.accepts).toEqual([{
      versionId: VERSION,
      body: { confirmations: { PARTS_INTERSECT: 'PRODUCT_IS_LIKE_THIS', PATTERN_SEAM: 'ACCEPTED_AS_IS' }, comparedLayers: { size: true, detail: true } },
    }]);
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([`/vendor/products/${PRODUCT}/photo-model/versions/${VERSION}/accept`]);
    // In review: no step, no form, no cancel, no photo changes; each says why.
    await expect(page.getByTestId('photo-model-accept')).toHaveCount(0);
    await expect(page.getByTestId('round-unavailable')).toContainText('Kabul ettiğiniz model işleniyor ya da ekibimizin incelemesinde.');
    await expect(page.getByTestId('cancel-in-review')).toBeVisible();
    await expect(page.getByTestId('photo-upload-reason')).toContainText('Bu sürede fotoğraflar eklenemez ve değiştirilemez.');
    // Review of f25b24c6 (m5): the step's place is taken by a line, and the focus is on it.
    await expect(page.getByTestId('accept-in-review')).toBeFocused();
    await expect(page.locator('body')).not.toContainText(LEAKS);
    await expect(page.locator('body')).not.toContainText(/vendorPhotoModel\.|PRODUCT_IS_LIKE_THIS|PARTS_INTERSECT|PATTERN_SEAM/);
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    await shotsOf(page, 'photo-model-in-review-360.png', page.getByTestId('photo-model-run'));
  });

  test('the compare view: a stored photo fetched through the API, a mark drawn on it, and a photo no longer kept', async ({ page }) => {
    const pm: PhotoModelMock = {
      consentVersion: 2,
      storedPhotos: 2,
      model: () => ({ run: run({ status: 'READY', step: null, inReview: false, versions: [readyVersion], questions: [], rounds: [] }), roundsLeft: 5, canStart: false, limits: limitsOf() }),
      set: () => photoSet(['FRONT', 'DIAGONAL_LEFT', 'SIDE']),
    };
    const calls = await mock(page, 'VENDOR_USER', pm);
    await page.goto(`/vendor/products/${PRODUCT}/photo-model`);
    const compare = page.getByTestId('photo-model-compare');
    const photo = compare.getByRole('img', { name: 'Fotoğrafınız: Fotoğraf 1 · Ön' });
    await expect(photo).toBeVisible();
    expect(await photo.getAttribute('src')).toMatch(/^blob:/);
    // A mark on it: the form's point open, "Bölge işaretle" on the photo, then a drag.
    const round = page.getByTestId('photo-model-round');
    await round.getByRole('button', { name: 'Düzeltme iste' }).click();
    await round.getByRole('radio', { name: /Parçalar ve yapı/ }).check();
    await round.getByRole('button', { name: 'Yeni nokta yaz' }).click();
    await round.getByRole('textbox').fill('Oturak hasırla örülü.');
    const side = page.locator('[data-testid="compare-photo"]');
    await side.locator('[data-mark-draw]').click();
    const layer = side.locator('[data-mark-layer]');
    await layer.scrollIntoViewIfNeeded();
    const box = (await layer.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 4 });
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.65, { steps: 4 });
    await page.mouse.up();
    await expect(side.locator('[data-mark-rect]')).toBeVisible();
    await expect(side.locator('[data-mark-draw]')).toHaveAttribute('aria-pressed', 'false');
    if (shots) await compare.screenshot({ path: `${shots}/photo-model-stored-photo-mark-360.png` });
    await round.getByRole('button', { name: 'Noktayı ekle' }).click();
    await expect(round.locator('[data-round-point="0"]')).toContainText('Fotoğraf 1 · Ön üzerinde işaret');
    // The third photo is not kept any more (404): it says so, and nothing else is asked for it.
    await compare.locator('select').selectOption('2');
    await expect(compare.locator('[data-photo-gone]')).toHaveText('Bu fotoğraf artık saklanmıyor.');
    expect([...new Set(calls.filter((call) => call.path.includes('/photo-set/photos/')).map((call) => call.path.split('/').at(-1)))]).toEqual(['0', '2']);
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    await expect(page.locator('body')).not.toContainText(LEAKS);
  });

  test('admin: the photo-model card of a TIER3_PHOTO_MODEL version, read-only, the decision bar as always', async ({ page }) => {
    const calls = await mock(page, 'ADMIN');
    const pmBase = `/api/v1/admin/assets/${ASSET}/photo-model`;
    const photoModelAsset = {
      ...adminAsset, tier: 'TIER3_PHOTO_MODEL', repairReview: undefined, aiReview: null,
      aiReviewInfo: { state: 'NONE', reason: 'NOT_A_SCAN', gate: 'ON', failureCode: null, skipReason: null, judgedAssetId: null, nextAttemptAt: null },
      photoModel: {
        run: { id: 'run-1', status: 'ACCEPTED', failureCode: null, createdAt: '2026-11-15T09:00:00.000Z', finishedAt: null, roundsUsed: 1, filesDeleteAt: '2026-12-15T09:00:00.000Z', purgeGraceSeconds: 1800, filesPurged: false },
        acceptedVersion: {
          id: VERSION, n: 1, parentVersionId: null, origin: 'FIRST', layer: null, status: 'READY', failureCode: null, createdAt: '2026-11-15T09:16:00.000Z', renderedAt: null,
          acceptedAt: '2026-11-15T11:00:00.000Z', assetId: ASSET, band: 'NEEDS_WORK',
          checks: readyVersion.checks.map((row) => ({ ...row, independent: 'partly', calibrated: true })),
          uncheckedLayers: ['size', 'detail'], flags: [],
          acceptance: { schemaVersion: 1, acceptedById: 'capture-VENDOR_USER', at: '2026-11-15T11:00:00.000Z', comparedLayers: ['size', 'detail'], fails: [{ code: 'PARTS_INTERSECT', by: 'CONFIRMED', statement: 'PRODUCT_IS_LIKE_THIS' }, { code: 'PATTERN_SEAM', by: 'CONFIRMED', statement: 'ACCEPTED_AS_IS' }] },
          acceptedById: 'capture-VENDOR_USER',
          renders: PM_VIEWS.map((view) => ({ view, path: `${pmBase}/renders/${view}` })), glbPath: `${pmBase}/glb`,
        },
        versions: [{ id: VERSION, n: 1, parentVersionId: null, origin: 'FIRST', layer: null, status: 'READY', createdAt: '2026-11-15T09:16:00.000Z', acceptedAt: '2026-11-15T11:00:00.000Z', assetId: ASSET }],
        rounds: [], questions: [], aiNote: { state: 'NONE', reason: 'NOT_IN_THIS_SLICE' }, canViewFiles: true,
      },
    };
    // Registered after `mock`: Playwright asks the newest route first.
    await page.route(`**/api/v1/admin/assets/${ASSET}`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(photoModelAsset) }));
    await page.goto(`/admin/products/models/${ASSET}`);
    const card = page.getByRole('region', { name: 'Fotoğraflardan model' });
    await expect(card).toBeVisible();
    await expect(card.locator('#photo-model-disclaimer')).toHaveText('Bu model, satıcının fotoğraflarından, yapay zekânın yazdığı bir tarife göre programımızla kuruldu. Buradaki hiçbir bilgi karar vermez; onay ve ret sizin kararınızdır.');
    await expect(card.getByRole('img', { name: '1. sürüm, Ön görünümü' })).toBeVisible();
    await expect(card.getByTestId('photo-model-files-date')).toContainText('kararınızı bundan önce verin');
    // Review of f25b24c6 (M2): a fault of ours was accepted as it is, not confirmed as the product.
    await expect(card.locator('[data-accepted-fail="PATTERN_SEAM"]')).toContainText('Satıcı bu hâliyle kabul etti.');
    await expect(card.locator('[data-accepted-fail="PARTS_INTERSECT"]')).toContainText('Satıcı onayladı: ürün böyle.');
    await expect(page.getByTestId('ai-note-instead')).toHaveText('Bu sürümde fotoğraflardan kurulan modeller için yapay zekâ notu yok.');
    await expect(page.getByRole('region', { name: 'Çekim fotoğrafları' })).toHaveCount(0);
    for (const name of ['Modeli onayla', 'Reddet']) await expect(page.getByRole('button', { name, exact: true })).toBeEnabled();
    await expect(page.locator('#a20-note')).toHaveValue('');
    const box = (await card.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    expect(await overflow(page), `wider than the viewport: ${JSON.stringify(await wide(page))}`).toBeLessThanOrEqual(0);
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    // Only the shown render was fetched; the GLB waits for "open the 3D preview".
    expect(calls.filter((call) => call.path.startsWith(`/admin/assets/${ASSET}/photo-model/`)).map((call) => call.path.split('/').at(-1))).not.toContain('glb');
    await expect(card).not.toContainText(/NEEDS_WORK|Geliştirilmeli|admin\.models\./);
    if (shots) await card.screenshot({ path: `${shots}/admin-photo-model-card-360.png` });
  });
});
