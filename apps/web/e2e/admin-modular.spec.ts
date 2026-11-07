import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * MOD-2 §8: the admin authoring of a modular system, end to end in the browser. Needs the fixture of
 * `e2e/fixtures/modular-bagley.sql` (run it on the scratch e2e database; it is idempotent, and `-v purge_only=1` cleans up):
 * one Bagley-like vendor per Playwright project (so the mobile and desktop runs never share a product), the MOD-0 Dove
 * footprints, the Stone armless chair that is 8.2 cm off, and an ANALYST staff user. Without it the suite skips with a hint.
 *
 * Assertions use roles, texts and test ids (the fixture products have no GLB, so the 3D tiles are the SVG thumbnails and the
 * coverage rows, never WebGL pixels). The tests of a project run in order and share one system, so run with `--workers=1`.
 */
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin12345';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@keyif.local';
const ANALYST_EMAIL = 'e2e-bagley-analyst@test.local';
/** The fixed test password the fixture gives the ANALYST user (the admin's own password is never shared with it). */
const ANALYST_PASSWORD = 'e2e-analyst-password-1';
const passwordOf = (email: string) => (email === ANALYST_EMAIL ? ANALYST_PASSWORD : ADMIN_PASSWORD);

/** The MOD-0 survey Dove rows (nominal footprints, cm) and the product name of each in the fixture. */
const MODULES: { key: string; type: string; label: string; w: string; d: string; product: string }[] = [
  { key: 'laf-loveseat', type: 'Sol kollu', label: 'Sol kollu loveseat', w: '138.8', d: '99.1', product: 'Left-Facing Loveseat, Dove' },
  { key: 'armless-chair', type: 'Kolsuz', label: 'Kolsuz koltuk', w: '67.4', d: '102', product: 'Armless Chair, Dove' },
  { key: 'raf-loveseat', type: 'Sağ kollu', label: 'Sağ kollu loveseat', w: '138.8', d: '99.1', product: 'Right-Facing Loveseat, Dove' },
  { key: 'laf-sofa', type: 'Sol kollu', label: 'Sol kollu kanepe', w: '196.2', d: '103.4', product: 'Left-Facing Sofa, Dove' },
  { key: 'corner', type: 'Köşe', label: 'Köşe', w: '108.4', d: '114.6', product: 'Corner, Dove' },
  { key: 'laf-corner-sofa', type: 'Köşe kanepe (sol kol)', label: 'Sol köşe kanepe', w: '231.7', d: '106.1', product: 'Left-Facing Corner Sofa, Dove' },
  { key: 'wedge', type: 'Köşe', label: 'Kama', w: '105', d: '104.2', product: 'Wedge, Dove' },
];
/** Straight, L-right, the corner-sofa L (MOD-0 test D) and the wedge L (test E). */
const PRESETS = [
  { key: 'straight', label: 'Düz', shape: 'Düz', chain: ['laf-loveseat', 'armless-chair', 'raf-loveseat'] },
  { key: 'l-right', label: 'L sağ', shape: 'L sağ', chain: ['laf-sofa', 'corner', 'raf-loveseat'] },
  { key: 'corner-sofa-l', label: 'L köşe kanepe', shape: 'L sağ', chain: ['laf-corner-sofa', 'raf-loveseat'] },
  { key: 'wedge-l', label: 'L kama', shape: 'L sağ', chain: ['laf-loveseat', 'wedge', 'raf-loveseat'] },
];
const STONE_PRODUCT = 'Armless Chair, Stone';

/** Tokens are cached per email: the login route is rate-limited and the four runs would otherwise log in eight times. */
const tokens = new Map<string, string>();
async function login(request: APIRequestContext, email: string, password: string): Promise<string | null> {
  const cached = tokens.get(email);
  if (cached) return cached;
  const res = await request.post('/api/v1/auth/login', { data: { email, password } });
  if (!res.ok()) return null;
  const token = ((await res.json()) as { accessToken: string }).accessToken;
  tokens.set(email, token);
  return token;
}
async function tokenOf(request: APIRequestContext, email: string): Promise<string> {
  const token = await login(request, email, passwordOf(email));
  expect(token, `login of ${email}`).not.toBeNull();
  return token!;
}

/** Sign in as a staff user (the same way the app stores a session) and open `path`. */
async function signInAndOpen(page: Page, request: APIRequestContext, email: string, path: string) {
  const token = await tokenOf(request, email);
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: value }, version: 0 })), token);
  await page.goto(path);
}

const tab = (page: Page, name: string) => page.getByRole('group', { name: 'Sistem sekmeleri' }).getByRole('button', { name });
const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test.describe.configure({ mode: 'serial' });

let systemId = '';

test.beforeAll(async ({ request }) => {
  test.skip(!(await login(request, ANALYST_EMAIL, ANALYST_PASSWORD)), 'modular fixture missing: run apps/web/e2e/fixtures/modular-bagley.sql on the e2e database');
});

test('creates a system, authors modules in the form, saves two revisions, maps Dove, validates and publishes', async ({ page, request }, info) => {
  const lane = info.project.name;
  const vendorName = `E2E Bagley ${lane}`;
  const systemName = `E2E Bagley sistemi ${lane}`;
  await signInAndOpen(page, request, ADMIN_EMAIL, '/admin/modular-systems/new');

  // 1. create
  await page.getByLabel('Vendor ara (en az 2 harf)').fill(vendorName);
  await page.getByRole('option', { name: vendorName }).click();
  await page.getByLabel('Ad', { exact: true }).fill(systemName);
  await expect(page.getByLabel('URL anahtarı')).toHaveValue(/^e2e-bagley-sistemi-/);
  await page.getByLabel('URL anahtarı').fill(`e2e-bagley-sistemi-${lane}`);
  await page.getByRole('button', { name: 'Oluştur' }).click();
  await page.waitForURL(/\/admin\/modular-systems\/[0-9a-f-]{36}$/);
  systemId = page.url().split('/').pop()!;
  await expect(page.getByRole('heading', { name: systemName })).toBeVisible();
  await expect(page.getByText('Taslak', { exact: true }).first()).toBeVisible();

  // 2. author modules, finishes and presets in the form
  await tab(page, 'Modüller').click();
  await expect(page.getByText('Henüz revizyon yok.')).toBeVisible();
  for (const [i, m] of MODULES.entries()) {
    await page.getByRole('button', { name: 'Modül ekle' }).click();
    const card = page.getByTestId(`module-${i}`);
    await expect(card).toBeVisible();
    await card.getByLabel('Anahtar').fill(m.key);
    await card.getByLabel('Tür').selectOption({ label: m.type });
    await card.getByLabel('Ad (TR)').fill(m.label);
    await card.getByLabel('Ad (EN)').fill(m.key);
    await card.getByLabel('Genişlik (cm)').fill(m.w);
    await card.getByLabel('Derinlik (cm)').fill(m.d);
  }
  await expect(page.getByRole('region', { name: 'Modüller (7/16)' })).toBeVisible();
  // the default connectors follow the type: a corner sofa has only its front connector
  await expect(page.getByTestId('connector-5-f')).toBeVisible();
  await expect(page.getByTestId('connector-5-l')).toHaveCount(0);

  const finishes = page.getByRole('region', { name: /^Renkler \(/ });
  for (const [i, f] of [{ key: 'dove', label: 'Dove' }, { key: 'stone', label: 'Stone' }].entries()) {
    await page.getByRole('button', { name: 'Renk ekle' }).click();
    await finishes.getByLabel('Anahtar').nth(i).fill(f.key);
    await finishes.getByLabel('Ad (TR)').nth(i).fill(f.label);
    await finishes.getByLabel('Ad (EN)').nth(i).fill(f.label);
  }
  const presets = page.getByRole('region', { name: /^Hazır düzenler \(/ });
  for (const [i, p] of PRESETS.entries()) {
    await page.getByRole('button', { name: 'Düzen ekle' }).click();
    await presets.getByLabel('Anahtar').nth(i).fill(p.key);
    await presets.getByLabel('Ad (TR)').nth(i).fill(p.label);
    await presets.getByLabel('Biçim').nth(i).selectOption({ label: p.shape });
    await presets.getByLabel('Zincir').nth(i).fill(p.chain.join(', '));
  }
  // phone width: the form never widens the page
  expect(await noHorizontalScroll(page)).toBe(true);
  // the engine accepts the four layouts client-side: nothing blocks the save
  await expect(page.getByText(/sorun var; düzeltmeden kaydedilemez/)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);

  // 3. save rev 1, then a second revision, so the history has an older revision to read
  const save = page.getByRole('button', { name: 'Revizyonu kaydet' });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('Revizyon kaydedildi.')).toBeVisible();
  await expect(page.getByText('Rev 1', { exact: true })).toBeVisible();
  await page.getByTestId('module-0').getByLabel('Ad (TR)').fill('Sol kollu loveseat 2');
  await save.click();
  await expect(page.getByText('Rev 2', { exact: true })).toBeVisible();

  // the DRAFT system's revision 1 reads through the admin revision endpoint (the pinned public read refuses DRAFT systems)
  const revisionRead = page.waitForResponse((r) => r.url().includes(`/admin/modular-systems/${systemId}/revisions/1`) && r.status() === 200);
  await page.getByRole('listitem').filter({ hasText: 'Rev 1' }).getByRole('button', { name: 'Görüntüle' }).click();
  await revisionRead;
  const rev1 = page.locator('pre').filter({ hasText: '"payloadVersion"' });
  await expect(rev1).toContainText('"labelTr": "Sol kollu loveseat"');
  await expect(rev1).not.toContainText('Sol kollu loveseat 2');

  // 4. map Dove: one product per module, in one saved change set
  await tab(page, 'Eşleme').click();
  for (const m of MODULES) {
    const cell = page.locator(`[data-cell="${m.key}|dove"]`);
    await cell.getByRole('button', { name: 'Ürün seç' }).click();
    const dialog = page.getByRole('dialog', { name: 'Ürün seç' });
    await dialog.getByLabel('Ürün adı ara').fill(m.product);
    const candidate = dialog.locator('[data-candidate]').filter({ hasText: m.product });
    await expect(candidate).toHaveCount(1);
    await expect(candidate).toContainText('Δ 0 / 0 cm');
    await candidate.getByRole('button', { name: 'Seç' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(cell).toContainText(`E2E Bagley ${m.product}`);
  }
  await expect(page.getByTestId('pending-count')).toHaveText('Bekleyen değişiklik: 7');
  await page.getByRole('button', { name: 'Eşlemeyi kaydet' }).click();
  await expect(page.getByTestId('pending-count')).toHaveText('Bekleyen değişiklik: 0');
  await expect(page.locator('[data-cell$="|dove"] [data-delta]')).toHaveCount(7);
  await expect(page.locator('[data-cell$="|dove"] [data-delta].text-danger-600')).toHaveCount(0);
  // the page itself never scrolls sideways; on a phone the matrix scrolls inside its own overflow-x-auto wrapper
  expect(await noHorizontalScroll(page)).toBe(true);
  const matrix = page.locator('div.overflow-x-auto').filter({ has: page.getByRole('table', { name: 'Modül × renk eşlemesi' }) });
  await expect(matrix).toHaveCount(1);
  if (lane === 'mobile') {
    const [scrollWidth, clientWidth] = await matrix.evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(scrollWidth).toBeGreaterThan(clientWidth);
  }

  // 5. Doğrula: the four presets are fine, with a coverage row per module, and the other finish shows grey boxes
  await tab(page, 'Doğrula').click();
  await expect(page.getByText('Revizyonda sorun yok.')).toBeVisible();
  for (const p of PRESETS) {
    const tile = page.locator(`[data-preset="${p.key}"]`);
    await expect(tile).toBeVisible();
    await expect(tile.getByText('tamam', { exact: true })).toBeVisible();
    await expect(tile.getByRole('alert')).toHaveCount(0);
    await expect(tile.getByTestId(`size-${p.key}`)).toHaveText(/^\d+ × \d+ cm$/);
    const rows = tile.locator('[data-coverage]');
    await expect(rows).toHaveCount(p.chain.length);
    for (const key of p.chain) {
      const product = MODULES.find((m) => m.key === key)!.product;
      await expect(tile.locator(`[data-coverage="${key}|dove"]`).first()).toContainText(`E2E Bagley ${product}`);
    }
  }
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await noHorizontalScroll(page)).toBe(true);
  await page.getByLabel('Renk', { exact: true }).selectOption({ label: 'Stone' });
  await expect(page.locator('[data-preset="straight"] [data-coverage$="|stone"]').first()).toContainText('eşlenmemiş (gri kutu)');
  await page.getByLabel('Renk', { exact: true }).selectOption({ label: 'Dove' });

  // 6. Yayınla: the preconditions are met, the system turns ACTIVE with the current revision published
  await tab(page, 'Genel').click();
  await page.getByRole('button', { name: 'Yayınla', exact: true }).click();
  const confirm = page.getByRole('dialog');
  await expect(confirm.getByTestId('preconditions')).toContainText('Koşullar sağlanıyor.');
  await confirm.getByRole('button', { name: 'Yayınla', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByText('Yayında', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Gizle' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Yayınla', exact: true })).toHaveCount(0);

  // the list shows the vendor name (not its id) and the mapping count
  await page.goto('/admin/modular-systems');
  const row = page.getByRole('row').filter({ hasText: systemName });
  await expect(row.getByTestId('modular-vendor-name')).toHaveText(vendorName);
  expect(await noHorizontalScroll(page)).toBe(true);
  await expect(row).toContainText('2 / 2');
  await expect(row).toContainText('7');

  // 7. the wrong-footprint product is refused in the matrix: the picker flags it, the server refuses it, nothing is mapped
  await page.goto(`/admin/modular-systems/${systemId}?tab=mapping`);
  const stoneCell = page.locator('[data-cell="armless-chair|stone"]');
  await stoneCell.getByRole('button', { name: 'Ürün seç' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ürün seç' });
  await dialog.getByLabel('Ürün adı ara').fill(STONE_PRODUCT);
  const wrong = dialog.locator('[data-candidate]').filter({ hasText: STONE_PRODUCT });
  await expect(wrong).toHaveCount(1);
  await expect(wrong).toContainText('ölçü uymuyor');
  await expect(wrong).toContainText('Δ -5.3 / -8.2 cm');
  await wrong.getByRole('button', { name: 'Seç' }).click();
  await expect(stoneCell.locator('[data-delta]')).toHaveClass(/text-danger-600/);
  await expect(page.getByTestId('pending-count')).toHaveText('Bekleyen değişiklik: 1');
  await page.getByRole('button', { name: 'Eşlemeyi kaydet' }).click();
  await expect(stoneCell.getByRole('alert')).toContainText(/1 cm.den fazla farklı/);
  await expect(stoneCell.getByRole('alert')).toContainText('Δ -5.3 / -8.2 cm');
  await expect(page.getByTestId('pending-count')).toHaveText('Bekleyen değişiklik: 1');
  const token = await tokenOf(request, ADMIN_EMAIL);
  const detail = await request.get(`/api/v1/admin/modular-systems/${systemId}`, { headers: { authorization: `Bearer ${token}` } });
  const mapping = ((await detail.json()) as { mapping: { moduleKey: string; finishKey: string }[] }).mapping;
  expect(mapping).toHaveLength(7);
  expect(mapping.some((r) => r.finishKey === 'stone')).toBe(false);
  // dropping the refused change clears the pending count
  await stoneCell.getByRole('button', { name: 'Kaldır' }).click();
  await expect(page.getByTestId('pending-count')).toHaveText('Bekleyen değişiklik: 0');
});

test('ANALYST: the pages render read-only and Doğrula shows the notice instead of calling validate', async ({ page, request }) => {
  expect(systemId, 'the first test of this project creates the system').not.toBe('');
  const validateCalls: string[] = [];
  page.on('request', (r) => r.method() === 'POST' && r.url().includes('/validate') && validateCalls.push(r.url()));
  await signInAndOpen(page, request, ANALYST_EMAIL, '/admin/modular-systems');
  await expect(page.getByRole('heading', { name: 'Modüler sistemler', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: /E2E Bagley sistemi/ }).first()).toBeVisible();

  await page.goto(`/admin/modular-systems/${systemId}`);
  await expect(page.getByRole('button', { name: 'Gizle' })).toBeDisabled();

  await tab(page, 'Modüller').click();
  await expect(page.getByTestId('module-0')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Revizyonu kaydet' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Modül ekle' })).toBeDisabled();

  await tab(page, 'Eşleme').click();
  const cell = page.locator('[data-cell="laf-loveseat|dove"]');
  // the cell deltas are computed on the client, so the analyst still sees them
  await expect(cell.locator('[data-delta]')).toContainText('Δ 0 / 0 cm');
  await expect(cell.getByRole('button', { name: 'Değiştir' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Eşlemeyi kaydet' })).toBeDisabled();

  await tab(page, 'Doğrula').click();
  await expect(page.getByRole('status').filter({ hasText: 'salt okunur rolde çalışmaz' })).toBeVisible();
  await expect(page.locator('[data-preset]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Yeniden doğrula' })).toHaveCount(0);
  expect(validateCalls).toEqual([]);
  expect(await noHorizontalScroll(page)).toBe(true);
});
