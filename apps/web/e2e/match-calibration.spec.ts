import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * M9-4 P1d: the calibration page in a real browser (phone and desktop profile). No database or API: every /api/v1 call is answered here, so labels, the
 * crop URL and the approval are asserted from the requests the page makes. Turkish UI (locale tr-TR).
 */
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const cand = (rank: number) => ({ rank, productId: `p${rank}`, name: `Sandalye ${rank}`, thumbnailUrl: null, score: 0.85 - rank * 0.05, components: {}, sizeDeltaCm: { w: 2, d: -1, h: 0 }, fits: true, label: null });
const task = (id: string) => ({
  key: `run1:${id}`, roomId: 'room1', roomName: 'Salon', runId: 'run1', capturedId: id, groupId: null, groupSize: 1, category: 'seating.chair', family: 'seating', basis: 'photo', tier: 'CHOOSE', approximate: false, matchOnly: false,
  reasonTr: 'Fotoğraf ve ölçü', cropCount: 1, box: { w: 0.5, d: 0.5, h: 0.9 }, review: null, candidates: [cand(1), cand(2), cand(3)],
});
const fam = { family: 'seating', n: 8, same: 6, similar: 1, different: 1, skipped: 0, tAuto: 0.7, precisionAtT: 1, precisionSameOnlyAtT: 0.9, coverage: 0.75, nAtT: 6, cpLower: 0.61, publicEligible: false, looN: 6, looPrecision: 1, looCoverage: 0.75, status: 'ok' };
const report = { matcherVersion: 'p1b.0', minN: 5, minPrecision: 0.9, families: [fam], overall: { n: 8, autoN: 6, coverage: 0.75, precision: 1 }, excluded: { sizeBasis: 0, approximate: 0, matchOnly: 0, notFits: 0, lowerRanks: 0 }, photoRows: 8, scoring: { embedders: ['siglip2-base@r1'], catalogueVersions: 1 }, digest: 'd'.repeat(64), tAuto: { seating: 0.7 } };
const proposed = { id: 'cfg1', status: 'PROPOSED', matcherVersion: 'p1b.0', params: { tAuto: { seating: 0.7 }, minN: 5, minPrecision: 0.9, basis: 'photo' }, evidence: report, digest: report.digest, createdAt: '2026-11-14T10:00:00.000Z', decidedAt: null };
// 1x1 transparent PNG, served as the "bucket" image
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==', 'base64');

async function mockApi(page: Page, opts: { off?: boolean } = {}) {
  const calls = { labels: [] as unknown[], approve: [] as unknown[], cropUrls: 0 };
  await page.addInitScript(
    ([key, value]) => localStorage.setItem(key!, value!),
    ['keyif.auth', JSON.stringify({ state: { accessToken: `${b64({ alg: 'none' })}.${b64({ sub: 'adm', email: 'o@test.local', role: 'ADMIN', exp: Math.floor(Date.now() / 1000) + 3600 })}.x` }, version: 0 })],
  );
  await page.route('**/bucket/crop.png*', (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    const method = route.request().method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/users/me') return json({ id: 'adm', email: 'o@test.local', name: 'Sahip', role: 'ADMIN', emailVerified: true, onboardingSeen: true, locale: 'tr', createdAt: '2026-01-01T00:00:00.000Z', vendor: null, entitlements: null, consents: [] });
    if (path === '/admin/me') return json({ id: 'adm', name: 'Sahip', role: 'SUPER_ADMIN', areas: ['vendors', 'catalog', 'moderation', 'content', 'users', 'settings', 'admins', 'audit'], readOnly: false });
    if (path === '/auth/refresh') return json({ statusCode: 401, code: 'UNAUTHORIZED' }, 401);
    if (path === '/admin/match-calibration/status') {
      if (opts.off) return json({ statusCode: 404, code: 'CALIBRATION_DISABLED', message: 'Not found.' }, 404);
      return json({ matcherVersion: 'p1b.0', sourceAccounts: 1, rooms: 1, minN: 5, minPrecision: 0.9, approved: null, proposed });
    }
    if (path === '/admin/match-calibration/tasks') return json({ items: [task('o1'), task('o2')], nextCursor: null, progress: { total: 2, labelled: 0, skipped: 0, remaining: 2 } });
    if (path === '/admin/match-calibration/labels' && method === 'PUT') { calls.labels.push(route.request().postDataJSON()); return json({ saved: 1, cleared: 0 }); }
    if (path === '/admin/match-calibration/crop-url') { calls.cropUrls += 1; return json({ url: `http://localhost:${new URL(page.url()).port}/bucket/crop.png?X-Amz-Expires=60`, expiresAt: '2099-01-01T00:00:00.000Z', index: 0, count: 1 }); }
    if (path === '/admin/match-calibration/thresholds/configs') return json([proposed]);
    if (path === '/admin/match-calibration/thresholds') return json(report);
    if (path === `/admin/match-calibration/thresholds/configs/cfg1/approve`) { calls.approve.push(route.request().postDataJSON()); return json({ ...proposed, status: 'APPROVED', decidedAt: '2026-11-14T11:00:00.000Z' }); }
    if (path === '/admin/match-calibration/tuning') return json({ matcherVersion: 'p1b.0', reference: { tChoose: 0.6, sizeOnlyExtra: 0.1, approxMinSize: 0.5, r1DecideMargin: 3 }, r1: { answered: 0, decidedWithoutCard: 0, sweep: [], terms: [] }, approxBands: [], ranking: { families: [], bands: [] } });
    if (method !== 'GET') return json({});
    return json({ items: [], data: [], total: 0, page: 1, pageSize: 20, nextCursor: null });
  });
  return calls;
}

const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('labelling with the keyboard and buttons: crop, three candidates, A/B/F, skip and undo; no horizontal scroll', async ({ page }) => {
  const calls = await mockApi(page);
  await page.goto('/admin/match-calibration');
  await expect(page.getByRole('heading', { name: 'Eşleştirme kalibrasyonu' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Salon · seating\.chair/ })).toBeVisible();
  const photo = page.getByAltText('Taranan eşyanın fotoğrafı');
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await expect(page.getByText('Sandalye 1')).toBeVisible();
  await expect(page.getByText('Sandalye 3')).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);

  await page.keyboard.press('a');
  await page.keyboard.press('b');
  await expect.poll(() => calls.labels.length).toBe(2);
  expect(calls.labels[0]).toEqual({ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p1', label: 'SAME' }] });
  expect(calls.labels[1]).toEqual({ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p2', label: 'SIMILAR' }] });
  await page.keyboard.press('z');
  await expect.poll(() => calls.labels.length).toBe(3);
  expect(calls.labels[2]).toEqual({ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p2', label: 'CLEAR' }] });
  // the button path: the third candidate's "Farklı"
  await page.getByRole('button', { name: 'Farklı' }).nth(2).click();
  await expect.poll(() => calls.labels.length).toBe(4);
  expect(calls.labels[3]).toEqual({ runId: 'run1', capturedId: 'o1', labels: [{ productId: 'p3', label: 'DIFFERENT' }] }); // the card clicked, not the active one
  await page.keyboard.press('s');
  await expect(page.getByText('Nesne 2 / 2')).toBeVisible();
  await expect(page.getByRole('progressbar')).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
});

test('thresholds: the derivation table, a dialog that opens on the safe button, and "Onayla" posts the digest of what was shown', async ({ page }) => {
  const calls = await mockApi(page);
  await page.goto('/admin/match-calibration');
  await page.getByRole('tab', { name: 'Eşikler' }).click();
  await expect(page.getByRole('cell', { name: '0.70' })).toBeVisible();
  await expect(page.getByText('yalnızca senin test hesaplarında').first()).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await page.getByRole('button', { name: 'Onayla' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('alt sınır');
  await expect(dialog).toContainText('29 ardışık');
  await expect(dialog.getByRole('button', { name: 'Vazgeç' })).toBeFocused();
  await expect(dialog).toContainText('Yaklaşık hiçbir zaman otomatik yerleşmez');
  await dialog.getByRole('button', { name: "Onayla ve AUTO'yu aç" }).click();
  await expect.poll(() => calls.approve.length).toBe(1);
  expect(calls.approve[0]).toEqual({ digest: report.digest, confirm: true, autoApply: true });
});

test('the off state when the API answers 404', async ({ page }) => {
  await mockApi(page, { off: true });
  await page.goto('/admin/match-calibration');
  await expect(page.getByText('Bu sayfa kapalı')).toBeVisible();
  await expect(page.getByRole('tablist')).toHaveCount(0);
});
