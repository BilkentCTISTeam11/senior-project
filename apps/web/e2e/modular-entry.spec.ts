import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { loginWithRetry, skipOrFail, tokenOrThrow } from './modularAuth';
import { ensureSystem, SLUG, USER_EMAIL, USER_PASSWORD } from './modularSystem';
import { keepModuleEntries } from './moduleEntries';

/**
 * MOD-4 (docs/tasks/catalog/MOD-4-entry-points.md rev 2 §5): the entry points to the modular configurator on the web: the
 * product page block, the "Modüler" badge on the shop and editor series cards (MOD-8), and the editor card tap. Same fixture and API flags as
 * modular-editor.spec.ts (the fixture adds the unmapped "Plain Stool" product used as the non-module control). Run with
 * E2E_REQUIRE_MODULAR=1. Assertions use roles, texts and test ids.
 */
const MODULE_SLUG = 'e2e-bagley-config-armless-chair-dove';
const PLAIN_SLUG = 'e2e-bagley-config-plain-stool-dove';
test.describe.configure({ mode: 'serial' });
test.beforeEach(keepModuleEntries);

const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

async function signIn(page: Page, token: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: value }, version: 0 })), token);
}

/** The editor's items and compositions, read from the store (the canvas has no DOM). */
function snapshot(page: Page) {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
    const s = useEditorStore.getState();
    return { loaded: !!s.scene, items: (s.scene?.items ?? []).length as number, compositions: (s.scene?.compositions ?? []).length as number };
  });
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000);
  const user = await loginWithRetry(request, USER_EMAIL, USER_PASSWORD);
  if (!user.ok) return skipOrFail('modular fixture missing: run apps/web/e2e/fixtures/modular-bagley.sql on the e2e database');
  await ensureSystem(request);
});

test.describe('entry points', () => {
  let created: { designId?: string; roomId?: string } = {};
  let userToken = '';
  const authHeaders = () => ({ authorization: `Bearer ${userToken}` });

  async function makeDesign(request: APIRequestContext, lane: string): Promise<string> {
    userToken = await tokenOrThrow(request, USER_EMAIL, USER_PASSWORD);
    const room = await request.post('/api/v1/rooms/rect', { headers: authHeaders(), data: { name: `E2E Entry ${lane}`, width: 8, depth: 8, ceilingHeight: 2.7 } });
    expect(room.status()).toBe(201);
    created.roomId = ((await room.json()) as { id: string }).id;
    const design = await request.post('/api/v1/designs', { headers: authHeaders(), data: { roomId: created.roomId, name: `E2E entry tasarım ${lane}` } });
    expect(design.status()).toBe(201);
    created.designId = ((await design.json()) as { id: string }).id;
    return created.designId;
  }

  test.afterEach(async ({ request }) => {
    if (userToken) {
      if (created.designId) await request.delete(`/api/v1/designs/${created.designId}`, { headers: authHeaders() });
      if (created.roomId) await request.delete(`/api/v1/rooms/${created.roomId}`, { headers: authHeaders() });
    }
    created = {};
  });

  test('product page: the series block shows with Yapılandır, in the sticky bar too on a phone; no horizontal scroll', async ({ page }, info) => {
    await page.goto(`/p/${MODULE_SLUG}`);
    const phone = info.project.name === 'mobile';
    const block = page.getByTestId('product-modular-block');
    await expect(block).toBeVisible();
    await expect(block).toContainText('modüler serisinin parçası');
    await expect(block).toContainText('E2E Bagley kanepe');
    await expect(page.getByTestId('product-configure')).toBeVisible();
    await expect(page.getByTestId('product-configure')).toHaveText('Yapılandır');
    const bar = page.getByTestId('product-configure-bar');
    if (phone) {
      await expect(bar).toBeVisible();
      await expect(bar).toHaveText('Yapılandır');
      const box = await bar.boundingBox();
      // The sticky bar hugs the bottom of the viewport (above the tab bar).
      expect(box!.y + box!.height).toBeGreaterThan(page.viewportSize()!.height * 0.6);
    } else {
      await expect(bar).toBeHidden();
    }
    expect(await noHorizontalScroll(page)).toBe(true);
  });

  test('Yapılandır -> /configure?from= -> Odaya yerleştir -> room chooser -> editor sheet prefilled, no loose product', async ({ page, request }, info) => {
    const designId = await makeDesign(request, info.project.name);
    await signIn(page, userToken);
    await page.goto(`/p/${MODULE_SLUG}`);
    const phone = info.project.name === 'mobile';
    await page.getByTestId(phone ? 'product-configure-bar' : 'product-configure').click();
    await page.waitForURL(new RegExp(`/configure/${SLUG}\\?from=`));
    await expect(page.getByTestId('modular-configurator')).toBeVisible();
    await page.getByTestId('preset-l-right').click();
    await expect(page.getByTestId('total')).toContainText(/137\.?450/);
    await page.getByTestId('place').click();
    await page.waitForURL(/\/rooms\?/);
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.locator(`a[href^="/editor/${designId}"]`).click();
    await page.waitForURL(new RegExp(`/editor/${designId}`));
    const sheet = page.getByTestId('modular-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveAttribute('data-mode', 'new');
    await expect(page.getByTestId('module-count')).toHaveText('toplam 3 modül');
    await expect(page.getByTestId('total')).toContainText(/137\.?450/);
    await expect.poll(async () => (await snapshot(page)).loaded).toBe(true);
    const snap = await snapshot(page);
    expect(snap.compositions).toBe(0);
    expect(snap.items).toBe(0);
  });

  test('shop listing: the modules collapse into a series card with the Modüler badge, a plain product card has none', async ({ page }) => {
    await page.goto('/search?q=Cfg%20Armless%20Chair%2C%20Dove');
    // MOD-8 §3.1: the card stands for the series; it links to the configurator, not to the module's product page.
    const series = page.locator(`a[href="/configure/${SLUG}"]`).first();
    await expect(series).toBeVisible();
    await expect(series.getByTestId('card-modular-badge')).toHaveText('Modüler');
    await expect(series.getByTestId('card-title')).toHaveText('E2E Bagley kanepe');
    await expect(page.locator(`a[href="/p/${MODULE_SLUG}"]`)).toHaveCount(0);
    await page.goto('/search?q=Plain%20Stool');
    const plain = page.locator(`a[href="/p/${PLAIN_SLUG}"]`).first();
    await expect(plain).toBeVisible();
    await expect(plain.getByTestId('card-modular-badge')).toHaveCount(0);
    expect(await noHorizontalScroll(page)).toBe(true);
  });

  test('editor catalogue: badge on the series card, tap opens the configurator without a by-product request, a plain card adds directly', async ({ page, request }, info) => {
    const designId = await makeDesign(request, info.project.name);
    const byProduct: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/modular-systems/by-product')) byProduct.push(r.url());
    });
    await signIn(page, userToken);
    await page.goto(`/editor/${designId}`);
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect.poll(async () => (await snapshot(page)).loaded).toBe(true);
    await page.getByRole('button', { name: 'Ürün ekle', exact: true }).click();
    const catalog = page.getByRole('dialog', { name: 'Katalog', exact: true });
    const search = catalog.getByRole('searchbox');

    await search.fill('Cfg Armless Chair, Dove');
    // MOD-8 §3.3: one series card; the tap opens the configurator, with no "single or configure" choice.
    const card = catalog.getByRole('button', { name: /E2E Bagley kanepe/ }).first();
    await expect(card).toBeVisible();
    await expect(card.getByTestId('card-modular-badge')).toHaveText('Modüler');
    await card.click();
    await expect(page.getByTestId('modular-sheet')).toHaveAttribute('data-mode', 'new');
    await expect(page.getByTestId('modular-choice')).toHaveCount(0);
    expect((await snapshot(page)).items).toBe(0);
    await page.getByTestId('modular-sheet-close').click();
    await expect(page.getByTestId('modular-sheet')).toHaveCount(0);

    await page.getByRole('button', { name: 'Ürün ekle', exact: true }).click();
    await search.fill('Plain Stool');
    const plain = catalog.getByRole('button', { name: /E2E Plain Stool, Dove/ }).first();
    await expect(plain).toBeVisible();
    await expect(plain.getByTestId('card-modular-badge')).toHaveCount(0);
    await plain.click();
    await expect.poll(async () => (await snapshot(page)).items).toBe(1);
    await expect(page.getByTestId('modular-choice')).toHaveCount(0);
    expect((await snapshot(page)).compositions).toBe(0);
    expect(byProduct).toEqual([]);
  });
});
