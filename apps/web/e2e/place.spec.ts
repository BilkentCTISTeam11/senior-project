import { expect, test } from '@playwright/test';

test('product → saved design places once and survives save/reload', async ({ page }) => {
  const response = await page.request.post('/api/v1/auth/register', { data: {
    name: 'Placement QA', email: `place-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`, password: 'password123', privacyConsent: true,
  } });
  expect(response.ok()).toBeTruthy();
  const { accessToken } = await response.json() as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/from-template', { headers, data: { templateKey: 'bedroom-small', name: 'Saved bedroom' } });
  expect(roomResponse.ok()).toBeTruthy();
  const room = await roomResponse.json() as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', { headers, data: { roomId: room.id, name: 'Placement design' } });
  expect(designResponse.ok()).toBeTruthy();
  const design = await designResponse.json() as { id: string };
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    sessionStorage.setItem('keyif.rooms.onboardingDismissed', 'true');
  }, accessToken);
  await page.goto('/p/ince-ahsap-sandalye');
  await page.getByRole('button', { name: 'Odama yerleştir', exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByRole('status').filter({ hasText: 'İnce Ahşap Sandalye' })).toBeVisible();
  await page.getByRole('link', { name: 'Buraya yerleştir', exact: true }).click();
  await expect(page).toHaveURL(`/editor/${design.id}`);
  await expect(page.getByTestId('running-total')).toContainText('9.800');
  const saved = page.waitForResponse((r) => r.url().endsWith(`/designs/${design.id}`) && r.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
  expect((await saved).ok()).toBeTruthy();
  await page.reload();
  await expect(page.getByTestId('running-total')).toContainText('9.800');
  const stored = await page.request.get(`/api/v1/designs/${design.id}`, { headers });
  expect((await stored.json() as { itemCount: number }).itemCount).toBe(1);
});

// CV2-15 Part A: the desktop editor loads the 1024 derivative (`mobileGlbUrl`) for ordinary items. The e2e seed has no
// derivatives, so the batch JSON gets `mobileGlbUrl = glbUrl + '?tier=low'` and every `?tier=low` request is served
// from the same file under a distinct cache key.
test('desktop editor requests the derivative url for a placed item (CV2-15)', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'desktop tier only; touch already used the derivative');
  type Asset = { glbUrl: string | null; mobileGlbUrl?: string | null };
  type Batch = { asset: Asset | null; assetVersions: Asset[]; bundleMembers?: { product: Batch }[] };
  const low = <T extends Asset>(asset: T): T => ({ ...asset, mobileGlbUrl: asset.glbUrl ? `${asset.glbUrl}?tier=low` : null });
  const inject = (product: Batch): Batch => ({
    ...product,
    asset: product.asset && low(product.asset),
    assetVersions: product.assetVersions.map(low),
    ...(product.bundleMembers ? { bundleMembers: product.bundleMembers.map((m) => ({ ...m, product: inject(m.product) })) } : {}),
  });
  const primaries = new Set<string>();
  await page.route('**/api/v1/products/batch**', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Batch[];
    // Every primary the editor could load: asset, every pinned version, and bundle members' (one level deep).
    const collect = (product: Batch) => {
      for (const asset of [product.asset, ...product.assetVersions]) if (asset?.glbUrl) primaries.add(asset.glbUrl);
    };
    for (const product of body) {
      collect(product);
      for (const member of product.bundleMembers ?? []) collect(member.product);
    }
    await route.fulfill({ response, json: body.map(inject) });
  });
  await page.route(/\.glb\?tier=low$/, (route) => route.continue({ url: route.request().url().replace(/\?tier=low$/, '') }));
  const glbRequests: string[] = [];
  let glbPending = 0;
  let glbFinished = 0;
  const isGlb = (url: string) => /\.glb(\?|$)/.test(url);
  page.on('request', (request) => isGlb(request.url()) && (glbRequests.push(request.url()), glbPending++));
  page.on('requestfinished', (request) => isGlb(request.url()) && (glbPending--, glbFinished++));
  page.on('requestfailed', (request) => isGlb(request.url()) && (glbPending--, glbFinished++));

  const response = await page.request.post('/api/v1/auth/register', { data: {
    name: 'Tier QA', email: `tier-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`, password: 'password123', privacyConsent: true,
  } });
  expect(response.ok()).toBeTruthy();
  const { accessToken } = await response.json() as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/from-template', { headers, data: { templateKey: 'bedroom-small', name: 'Tier bedroom' } });
  expect(roomResponse.ok()).toBeTruthy();
  const room = await roomResponse.json() as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', { headers, data: { roomId: room.id, name: 'Tier design' } });
  expect(designResponse.ok()).toBeTruthy();
  const design = await designResponse.json() as { id: string };
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    sessionStorage.setItem('keyif.rooms.onboardingDismissed', 'true');
  }, accessToken);
  await page.goto('/p/ince-ahsap-sandalye');
  await page.getByRole('button', { name: 'Odama yerleştir', exact: true }).filter({ visible: true }).first().click();
  await page.getByRole('link', { name: 'Buraya yerleştir', exact: true }).click();
  await expect(page).toHaveURL(`/editor/${design.id}`);
  await expect(page.getByTestId('running-total')).toContainText('9.800');
  await expect.poll(() => glbRequests.filter((url) => url.endsWith('.glb?tier=low')).length, { timeout: 30_000 }).toBeGreaterThan(0);
  // The model is in: every GLB request has finished and the network is idle, so a late primary fetch would be seen.
  await expect.poll(() => (glbPending === 0 ? glbFinished : -1), { timeout: 30_000 }).toBeGreaterThan(0);
  await page.waitForLoadState('networkidle');
  expect(glbPending).toBe(0);
  expect(primaries.size).toBeGreaterThan(0);
  // No placed item fetched its primary file.
  expect(glbRequests.filter((url) => primaries.has(url))).toEqual([]);
});
