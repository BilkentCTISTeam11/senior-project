import { expect, test, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * AI-06 editor panel on the phone project only (Pixel 7). No model call and no cost: `propose`, `alternatives`, `accept`
 * and the product batch are answered by `page.route` with the contract fixture. Canvas drags cannot be driven here
 * (see curtain.spec.ts), so placement itself is covered by the store tests; this spec drives the DOM.
 */
const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('../src/editor/ai/__fixtures__/proposal.full-room.json', import.meta.url)), 'utf8'),
) as { products: { id: string; price: number; categorySlug?: string }[]; response: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
// The fixture is what the real server pipeline produced (apps/api/src/ai/propose/contract-fixture.ts): look things up by category.
const slotOf = (category: string) => fixture.response.slots.find((s: { category: string }) => s.category === category);
const TABLE_SLOT: string = slotOf('sehpa').slotId;
const CURTAIN_SLOT: string = slotOf('perde').slotId;
const OPENING_SLOTS: string[] = ['pencere', 'kapi'].map((c) => slotOf(c).slotId);
const chosen = new Set(fixture.response.slots.map((s: { productId: string | null }) => s.productId));
// A second table that fits where the proposed one stands.
const TABLE_ALT = fixture.products.find((p) => p.categorySlug === 'sehpa' && !chosen.has(p.id))!.id;

// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'AI-06 runs on the Pixel 7 project only');
});

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'AI Panel Test', email: `ai-panel-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  // Same geometry as the fixture room (5.4 x 4.2 m, 2.85 m ceiling); the fixture's window and door are left out of the response below.
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'AI room', ceilingHeight: 2.85, width: 5.4, depth: 4.2, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'AI design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId } = (await design.json()) as { id: string };
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  return { designId, roomId };
}

function proposalFor(designId: string, roomId: string) {
  const response = structuredClone(fixture.response);
  response.designId = designId;
  response.scene.roomId = roomId;
  // The real room has no window or door: leave out their finishes, the curtain and its rail.
  const curtainItems: string[] = response.slots.find((s: { slotId: string }) => s.slotId === CURTAIN_SLOT).itemIds;
  response.slots = response.slots.filter((s: { slotId: string }) => ![...OPENING_SLOTS, CURTAIN_SLOT].includes(s.slotId));
  response.aiItemIds = response.aiItemIds.filter((id: string) => !curtainItems.includes(id));
  response.scene.items = response.scene.items.filter((i: { id: string }) => !curtainItems.includes(i.id));
  response.scene.openings = [];
  delete response.scene.curtainRails;
  return response;
}

async function mockAi(page: Page, designId: string, roomId: string, options: { delayMs?: number } = {}) {
  const calls = { propose: 0, alternatives: 0, accept: [] as unknown[] };
  await page.route('**/api/v1/products/batch**', (route: Route) => route.fulfill({ json: fixture.products }));
  await page.route(`**/api/v1/designs/${designId}/ai/propose`, async (route) => {
    calls.propose += 1;
    if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    await route.fulfill({ json: proposalFor(designId, roomId) });
  });
  await page.route(`**/api/v1/designs/${designId}/ai/alternatives`, async (route) => {
    calls.alternatives += 1;
    await route.fulfill({ json: { alternatives: [{ productId: TABLE_ALT, unitPrice: fixture.products.find((p) => p.id === TABLE_ALT)!.price }], more: false } });
  });
  await page.route(`**/api/v1/designs/${designId}/ai/accept`, async (route) => {
    calls.accept.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true } });
  });
  return calls;
}

async function openAndPropose(page: Page, designId: string) {
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByTestId('ai-fab').click();
  await page.getByRole('button', { name: 'Odayı AI ile tasarla', exact: false }).first().click();
  await expect(page.getByRole('dialog', { name: /AI asistan/i })).toBeVisible();
  await page.getByLabel(/Odanı anlat/).fill('Sade ve sıcak bir oturma odası');
  await page.getByLabel(/En çok/).fill('60000');
  await page.getByTestId('ai-submit').click();
}

test('the single AI rail button opens Home and its design action opens the form', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId, roomId } = await setup(page);
  await mockAi(page, designId, roomId);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(page.getByTestId('ai-fab')).toBeVisible();
  await page.getByTestId('ai-fab').click();
  await page.getByRole('button', { name: 'Odayı AI ile tasarla', exact: false }).first().click();
  await expect(page.getByRole('dialog', { name: /AI asistan/i })).toBeVisible();
  await expect(page.getByTestId('ai-allowance')).toContainText('Bu ay kalan öneri hakkı');
  await expect(page.getByTestId('ai-submit')).toBeVisible();
});

test('pending, review, toggling, preview banner, Uygula (one undo step) and the accept call', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId, roomId } = await setup(page);
  const calls = await mockAi(page, designId, roomId, { delayMs: 1500 });
  await openAndPropose(page, designId);

  // Pending remains in the unified proposal view with a pinned status strip; the save pill stays disabled.
  await expect(page.getByTestId('ai-pending')).toBeAttached();
  await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();

  // Review: groups, the preview banner, a modeless sheet (no dim layer) with the footer inside the viewport.
  await expect(page.getByTestId('ai-review')).toBeVisible({ timeout: 20_000 });
  for (const slot of ['s1', 's7', 's8']) await expect(page.getByTestId(`ai-review-row-${slot}`)).toBeVisible();
  await expect(page.getByTestId('ai-preview-banner')).toHaveText('Önizleme — henüz uygulanmadı');
  await expect(page.getByRole('dialog', { name: /AI asistan/i }).locator('button.absolute.inset-0')).toHaveCount(0);
  const viewport = page.viewportSize()!;
  const box = (await page.getByTestId('ai-apply').boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

  // Toggling an item changes the proposed total.
  const total = page.getByTestId('ai-total');
  const before = await total.textContent();
  await page.getByTestId('ai-switch-s7').click();
  await expect(total).not.toHaveText(before!);
  await page.getByTestId('ai-switch-s7').click();
  await expect(total).toHaveText(before!);

  // Uygula: the proposal is applied, accept is called once with the counts, one undo restores the scene.
  await page.getByTestId('ai-apply').click();
  await expect(page.getByTestId('ai-applied')).toContainText('Öneri uygulandı');
  await expect.poll(() => calls.accept.length).toBe(1);
  expect((calls.accept[0] as { applied: { itemCount: number } }).applied.itemCount).toBe(4);
  const running = page.getByTestId('running-total');
  const applied = await running.textContent();
  // Raise a collapsed phone sheet if necessary; desktop uses the same unified panel.
  if (await page.getByTestId('sheet-handle').isVisible()) {
    await page.getByTestId('sheet-handle').focus();
    await page.keyboard.press('End');
  }
  await page.getByTestId('ai-undo').click();
  await expect(running).not.toHaveText(applied!);
});

test('AI-20b: an existing-item suggestion row renders off; one whose item is not in this design is disabled with its reason', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId, roomId } = await setup(page);
  await mockAi(page, designId, roomId);
  // Registered after `mockAi`: Playwright tries the newest route first.
  // The e2e design has no items, so a suggestion about the fixture's user table cannot apply here (the drift rule).
  const from = { productId: TABLE_ALT, position: { x: 4.6, y: 0, z: 3.4 }, rotationY: 0 };
  await page.route(`**/api/v1/designs/${designId}/ai/propose`, async (route) => {
    await route.fulfill({ json: { ...proposalFor(designId, roomId), existingSuggestions: [
      { id: 'x1', itemId: 'item-user-1', action: 'REMOVE', reason: 'FLOW', note: 'Geçişi daraltıyor.', from, priceDeltaTry: -17500 },
    ] } });
  });
  await openAndPropose(page, designId);
  await expect(page.getByTestId('ai-review')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('ai-group-suggestions')).toBeVisible();
  const toggle = page.getByTestId('ai-switch-x1');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(toggle).toHaveAttribute('aria-disabled', 'true');
  // `force`: Playwright refuses to click an aria-disabled control, and the point here is that the click changes nothing.
  await toggle.click({ force: true });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('ai-suggestion-disabled-x1')).toContainText('değişti');
  await expect(page.getByTestId('ai-review-row-x1')).toContainText('Geçişi daraltıyor.');
  await expect(page.getByTestId('ai-suggestions-total')).toHaveCount(0);
});

test('"Başka öner" shows a card for the table and choosing it changes the total', async ({ page }) => {
  test.setTimeout(120_000);
  const { designId, roomId } = await setup(page);
  const calls = await mockAi(page, designId, roomId);
  await openAndPropose(page, designId);
  await expect(page.getByTestId('ai-review')).toBeVisible({ timeout: 20_000 });
  const total = page.getByTestId('ai-total');
  const before = await total.textContent();
  await page.getByTestId(`ai-alt-btn-${TABLE_SLOT}`).click();
  await expect(page.getByTestId(`ai-alt-${TABLE_ALT}`)).toBeVisible();
  expect(calls.alternatives).toBe(1);
  await page.getByTestId(`ai-alt-${TABLE_ALT}`).click();
  await expect(total).not.toHaveText(before!);
});

test('allowance 0 shows the upsell instead of the button', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId, roomId } = await setup(page);
  await mockAi(page, designId, roomId);
  await page.route('**/api/v1/users/me', async (route) => {
    const response = await route.fetch();
    const me = (await response.json()) as { entitlements: Record<string, unknown> };
    me.entitlements.aiAllowanceRemaining = 0;
    await route.fulfill({ response, json: me });
  });
  await page.goto(`/editor/${designId}`);
  await page.getByTestId('ai-fab').click();
  await page.getByRole('button', { name: 'Odayı AI ile tasarla', exact: false }).first().click();
  await expect(page.getByTestId('ai-upsell')).toBeVisible();
  await expect(page.getByTestId('ai-submit')).toHaveCount(0);
});

for (const size of [{ width: 412, height: 915 }, { width: 360, height: 640 }]) {
  test(`the review footer is inside the viewport at ${size.width} x ${size.height}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    const { designId, roomId } = await setup(page);
    await mockAi(page, designId, roomId);
    await openAndPropose(page, designId);
    await expect(page.getByTestId('ai-review')).toBeVisible({ timeout: 20_000 });
    const box = (await page.getByTestId('ai-apply').boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    await expect(page.getByRole('dialog', { name: /AI asistan/i }).locator('button.absolute.inset-0')).toHaveCount(0);
  });

  // The shared editor sheet (60-A): small / half / full by drag or keys, closed with its close button. DOM drags work here
  // (canvas drags do not); Chromium has no safe-area inset.
  test(`the review sheet resizes by drag and closes with its button at ${size.width} x ${size.height}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    const { designId, roomId } = await setup(page);
    await mockAi(page, designId, roomId);
    await openAndPropose(page, designId);
    await expect(page.getByTestId('ai-review')).toBeVisible({ timeout: 20_000 });
    const sheet = page.getByRole('dialog', { name: /AI asistan/i });
    const handle = page.getByTestId('sheet-handle');
    await expect(sheet).toHaveAttribute('data-snap', 'half');
    await expect(sheet.locator('button.absolute.inset-0')).toHaveCount(0);

    const dragHandleTo = async (y: number) => {
      const box = (await handle.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, y, { steps: 12 });
      await page.mouse.up();
    };

    // Up to full: the sheet stops 72 px below the top (FULL_SHEET_TOP_GAP_PX) so the save pill and the total stay visible.
    await dragHandleTo(0);
    await expect(sheet).toHaveAttribute('data-snap', 'full');
    await expect.poll(async () => (await handle.boundingBox())!.y).toBeLessThanOrEqual(72 + 1);

    // Small (Home on the slider): the sheet collapses to its title row; End brings it back to full.
    await handle.focus();
    await page.keyboard.press('Home');
    await expect(sheet).toHaveAttribute('data-snap', 'small');
    await page.keyboard.press('End');
    await expect(sheet).toHaveAttribute('data-snap', 'full');

    // Closing: the job's result waits behind the status pill.
    await sheet.getByRole('button', { name: 'Kapat' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('ai-status-pill')).toBeVisible();
    await page.getByTestId('ai-status-pill').click();
    await expect(page.getByTestId('ai-review')).toBeVisible();
  });
}
