import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { seedAdminPassword, seedVendorPassword } from './seedAccounts';

/**
 * CV2-05v-3c: the admin family panel with its audited edit form, and the vendor's read-only family context. Needs the synthetic
 * families of `e2e/fixtures/family-variants.sql` (run it once on the scratch e2e database after `pnpm seed`); without them the
 * suite skips with a hint. The sofa family belongs to the demo vendor `lal-ev` (seed password: SEED_VENDOR_PASSWORD).
 *
 *   sofa: Gri (default), Bej, Deri, 460 cm, Seçenek 5
 *
 * Every test puts the fixture back as it found it, so the suite is repeatable and `family-variants.spec.ts` is unaffected. The
 * tests change one shared family, so run the file with `--workers=1` (the mobile and desktop projects would otherwise interleave).
 */
const SHOTS = process.env.FAMILY_SHOTS ?? '';
const SOFA = 'e2e-fam-sofa-gri';

interface Member {
  id: string;
  slug: string;
  label: string;
  isDefault: boolean;
  sortOrder: number;
  axis: string;
  colourHex: string | null;
}

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } });
  expect(res.ok()).toBeTruthy();
  return ((await res.json()) as { accessToken: string }).accessToken;
}
const adminLogin = (request: APIRequestContext) =>
  login(request, process.env.ADMIN_EMAIL ?? 'admin@keyif.local', seedAdminPassword());

async function signIn(page: Page, token: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: value }, version: 0 })), token);
}

async function members(request: APIRequestContext, token: string): Promise<{ productId: string; members: Member[] }> {
  const product = (await (await request.get(`/api/v1/products/${SOFA}`)).json()) as { id: string };
  const detail = await request.get(`/api/v1/admin/products/${product.id}`, { headers: { authorization: `Bearer ${token}` } });
  const family = ((await detail.json()) as { family: { members: Member[] } }).family;
  return { productId: product.id, members: family.members };
}

async function restore(request: APIRequestContext, token: string, original: Member[]) {
  const headers = { authorization: `Bearer ${token}` };
  const def = original.find((m) => m.isDefault)!;
  await request.patch(`/api/v1/admin/products/${def.id}/family-member`, { headers, data: { isDefault: true } });
  for (const m of original) {
    await request.patch(`/api/v1/admin/products/${m.id}/family-member`, {
      headers,
      data: { label: m.label, axis: m.axis, colourHex: m.colourHex, sortOrder: m.sortOrder },
    });
  }
}

test.beforeAll(async ({ request }) => {
  const res = await request.get(`/api/v1/products/${SOFA}`);
  const family = res.ok() ? ((await res.json()) as { family?: unknown }).family : null;
  test.skip(!family, 'family fixture missing: run apps/web/e2e/fixtures/family-variants.sql on the e2e database');
});

/** The screenshot of one element (the sticky bars of a full-page capture would cover it). */
async function shot(page: Page, name: string, projectName: string, testId = 'admin-family') {
  if (SHOTS) await page.getByTestId(testId).first().screenshot({ path: `${SHOTS}/${name}-${projectName}.png` });
}

test.describe('admin: family panel on the product detail (05v-3c)', () => {
  test('lists the family with hidden members, edits a label with the rename note, audits it, and shows the divergence', async ({ page, request }, info) => {
    const token = await adminLogin(request);
    const before = await members(request, token);
    try {
      await signIn(page, token);
      await page.goto(`/admin/products/${before.productId}`);
      const panel = page.getByTestId('admin-family');
      await expect(panel).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Ürün ailesi' })).toBeVisible();
      await expect(panel.locator('li[data-testid^="family-member-"]')).toHaveCount(5);
      await expect(panel).toContainText('5 üye · 5 tanesi müşterilere görünür');
      await expect(panel.getByTestId(`family-member-${before.productId}`)).toContainText('Bu ürün');
      await expect(panel.getByTestId(`family-member-${before.productId}`)).toContainText('Varsayılan');
      await shot(page, 'admin-family-panel', info.project.name);

      // phone and desktop: no horizontal scrolling, touch targets of at least 44 px
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      const bej = before.members.find((m) => m.label === 'Bej')!;
      const edit = page.getByRole('button', { name: 'Bej seçeneğini düzenle' });
      expect((await edit.boundingBox())!.height).toBeGreaterThanOrEqual(44);

      // keyboard: Escape closes the form and the focus returns to the button that opened it
      await edit.focus();
      await page.keyboard.press('Enter');
      const label = page.getByLabel('Seçenek etiketi');
      await expect(label).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('family-member-form')).toHaveCount(0);
      await expect(edit).toBeFocused();

      await edit.click();
      await expect(page.getByTestId('family-rename-note')).toContainText('Etiketi değiştirmek ürün adını değiştirmez');
      await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
      // client-side check, then a server 409 for a taken label
      await label.fill('');
      await expect(page.getByRole('alert')).toContainText('Etiket boş olamaz.');
      await label.fill('gri');
      await page.getByRole('button', { name: 'Kaydet' }).click();
      await expect(page.getByTestId('family-form-error')).toContainText('Ailedeki başka bir seçenek bu etiketi zaten kullanıyor.');
      await shot(page, 'admin-family-form-error', info.project.name);

      await label.fill('Açık Bej');
      await page.getByRole('button', { name: 'Kaydet' }).click();
      const saved = page.getByRole('status').filter({ hasText: 'kaydedildi' });
      await expect(saved).toHaveText('“Açık Bej” kaydedildi.');
      const row = page.getByTestId(`family-member-${bej.id}`);
      await expect(row).toContainText('Açık Bej');
      await expect(row).toContainText('Ad ve etiket farklı');
      await expect(row).toContainText('Ürün adı: E2E Mercan İkili Kanepe, Bej');
      await expect(page.getByTestId('family-member-form')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Açık Bej seçeneğini düzenle' })).toBeVisible();
      await shot(page, 'admin-family-saved', info.project.name);

      // the product name is untouched, the customer picker shows the new label, and the audit log has the entry
      const after = await members(request, token);
      expect(after.members.find((m) => m.id === bej.id)!.label).toBe('Açık Bej');
      // customers (not signed in) get the new label in the picker data
      const customer = (await (await request.get(`/api/v1/products/${SOFA}`)).json()) as { family: { members: { label: string }[] } };
      expect(customer.family.members.map((m) => m.label)).toContain('Açık Bej');
      const audit = await request.get('/api/v1/admin/audit-log?action=product.family_member_update&limit=5', { headers: { authorization: `Bearer ${token}` } });
      const rows = ((await audit.json()) as { items: { targetId: string; metadata: { changes: { label: { from: string; to: string } } } }[] }).items;
      expect(rows.find((r) => r.targetId === bej.id)?.metadata.changes.label).toEqual({ from: 'Bej', to: 'Açık Bej' });
      await page.goto('/admin/audit-log?group=products');
      await expect(page.getByText('product.family_member_update').first()).toBeVisible();
    } finally {
      await restore(request, token, before.members);
    }
  });

  test('switches the default and the colour: the previous default is cleared, an axis without colour drops it', async ({ page, request }, info) => {
    const token = await adminLogin(request);
    const before = await members(request, token);
    try {
      await signIn(page, token);
      await page.goto(`/admin/products/${before.productId}`);
      const deri = before.members.find((m) => m.label === 'Deri')!;
      const bej = before.members.find((m) => m.label === 'Bej')!;
      await page.getByRole('button', { name: 'Deri seçeneğini düzenle' }).click();
      const makeDefault = page.getByLabel('Varsayılan seçenek yap');
      await expect(makeDefault).toBeEnabled();
      await makeDefault.check();
      await page.getByRole('button', { name: 'Kaydet' }).click();
      await expect(page.getByTestId(`family-member-${deri.id}`)).toContainText('Varsayılan');
      await expect(page.getByTestId(`family-member-${before.productId}`)).not.toContainText('Varsayılan');
      // the default member's own form cannot unset it
      await page.getByRole('button', { name: 'Deri seçeneğini düzenle' }).click();
      await expect(page.getByLabel('Varsayılan seçenek yap')).toBeDisabled();
      await page.getByRole('button', { name: 'Vazgeç' }).click();

      await page.getByRole('button', { name: 'Bej seçeneğini düzenle' }).click();
      await page.getByLabel('Renk kodu (#rrggbb)').fill('#AABBCC');
      await page.getByLabel('Renk kodu (#rrggbb)').blur();
      await expect(page.getByLabel('Renk kodu (#rrggbb)')).toHaveValue('#aabbcc');
      await page.getByLabel('Eksen (etiket neyi anlatıyor?)').selectOption('SIZE');
      await expect(page.getByText('kayıtlı renk kaydederken silinir')).toBeVisible();
      await shot(page, 'admin-family-form', info.project.name);
      await page.getByRole('button', { name: 'Kaydet' }).click();
      await expect(page.getByTestId(`family-member-${bej.id}`)).toContainText('Boyut');
      await expect(page.getByTestId(`family-member-${bej.id}`).getByTestId('family-swatch')).toHaveCount(0);
      const after = await members(request, token);
      expect(after.members.find((m) => m.id === bej.id)).toMatchObject({ axis: 'SIZE', colourHex: null });
      expect(after.members.filter((m) => m.isDefault).map((m) => m.id)).toEqual([deri.id]);
    } finally {
      await restore(request, token, before.members);
    }
  });
});

test.describe('vendor: read-only family context (05v-3c)', () => {
  test('the list and the product page show "Aile: Gri (5 seçenek)" and the bundle option is locked', async ({ page, request }, info) => {
    const token = await login(request, 'lal-ev@vendor.keyif.local', seedVendorPassword());
    const list = await request.get('/api/v1/vendor/products?pageSize=100', { headers: { authorization: `Bearer ${token}` } });
    const sofa = ((await list.json()) as { items: { id: string; slug: string; family: { label: string; memberCount: number } | null }[] }).items.find((p) => p.slug === SOFA)!;
    expect(sofa.family).toMatchObject({ label: 'Gri', memberCount: 5 });

    await signIn(page, token);
    await page.goto('/vendor/products');
    const row = page.getByTestId('vendor-product-row').filter({ hasText: 'Kanepe, Gri' }).first();
    await expect(row.getByTestId('vendor-family-line')).toHaveText('Aile: Gri (5 seçenek)');
    await shot(page, 'vendor-list-family-line', info.project.name, 'vendor-product-row');

    await page.goto(`/vendor/products/${sofa.id}`);
    const card = page.getByTestId('vendor-family-card');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('vendor-family-line')).toHaveText('Aile: Gri (5 seçenek)');
    await expect(card).toContainText('Renoda ekibi yönetir');
    await expect(card.locator('button, input, select, a')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await shot(page, 'vendor-product-family-card', info.project.name, 'vendor-family-card');
    await page.getByRole('tab', { name: 'Varyantlar' }).click();
    const bundle = page.getByRole('checkbox', { name: 'Bu ürün bir takım (bundle)' });
    await expect(bundle).toBeDisabled();
    await expect(bundle).toHaveAccessibleDescription('Bir ürün ailesinin üyesi paket ürün olamaz.');
  });
});
