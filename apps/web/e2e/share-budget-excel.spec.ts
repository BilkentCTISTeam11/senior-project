import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import qrcode from 'qrcode-generator';

/** Tasks 72-74: the share link's QR code, the budget target and the Excel list, in the real editor. */
async function openEditor(page: Page) {
  const email = `small-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  const reg = await page.request.post('/api/v1/auth/register', { data: { email, password: 'Kc-2026-Pass', name: 'E2E İğdır', privacyConsent: true } });
  expect(reg.ok(), await reg.text()).toBe(true);
  const { accessToken } = (await reg.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = (await (
    await page.request.post('/api/v1/rooms/rect', { headers, data: { name: 'Oda', ceilingHeight: 2.7, width: 5, depth: 4, openings: [] } })
  ).json()) as { id: string };
  const design = (await (await page.request.post('/api/v1/designs', { headers, data: { name: 'Çiğdem Işık', roomId: room.id } })).json()) as { id: string };
  await page.context().addInitScript((t) => {
    if (!localStorage.getItem('keyif.auth')) localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 }));
  }, accessToken);
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await page.goto(`/editor/${design.id}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect(page.getByTestId('running-total')).toBeVisible();
  return { headers, designId: design.id };
}

async function store<T>(page: Page, fn: string, arg?: unknown): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/editor/editor.store.ts'))!;
      const { useEditorStore } = await import(/* @vite-ignore */ url);
      return new Function('s', 'arg', fn)(useEditorStore, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

/** Adds a priced floor product twice; returns its price. */
async function addTwo(page: Page): Promise<number> {
  const list = (await (await page.request.get('/api/v1/products?pageSize=48')).json()) as { items: { id: string; price: number; anchorType: string; width: number; depth: number }[] };
  const pick = list.items.filter((p) => p.anchorType === 'FLOOR' && p.price > 0 && p.width < 1 && p.depth < 1)[0]!;
  return store<number>(
    page,
    `return fetch('/api/v1/products/batch?ids=' + arg).then((r) => r.json()).then(([p]) => {
       s.getState().addProducts([p]);
       const a = s.getState().addItem(p), b = s.getState().addItem(p);
       if (!a.ok || !b.ok) throw new Error('not placed');
       return Number(p.price);
     });`,
    pick.id,
  );
}

test('a new share link shows its QR code; it goes away when the link is revoked, and the link then no longer opens (task 72)', async ({ page, browser }) => {
  await openEditor(page);
  await page.getByRole('button', { name: 'Menü' }).click();
  await page.getByText('Paylaş', { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('share-qr')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Bağlantı oluştur' }).click();
  const url = await dialog.getByLabel('Paylaşım bağlantısı', { exact: true }).inputValue();
  await expect(dialog.getByTestId('share-qr')).toHaveAttribute('data-link', url);
  // The drawing is the code of exactly this link.
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  await expect(dialog.getByTestId('share-qr')).toHaveAttribute('viewBox', `0 0 ${code.getModuleCount() + 8} ${code.getModuleCount() + 8}`);
  const [png] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'QR kodunu indir (PNG)' }).click()]);
  const bytes = readFileSync(await png.path());
  expect(bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(1000);
  await page.screenshot({ path: test.info().outputPath('qr.png') });
  if (process.env.E2E_KEEP) await png.saveAs(`${process.env.E2E_KEEP}/qr-${test.info().project.name}.png`), (await import('node:fs')).writeFileSync(`${process.env.E2E_KEEP}/qr-url-${test.info().project.name}.txt`, url);

  const guest = await (await browser.newContext()).newPage();
  const path = new URL(url).pathname;
  await guest.goto(path);
  await expect(guest.getByText('Çiğdem Işık').first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Kaldır' }).click();
  await expect(dialog.getByTestId('share-qr')).toHaveCount(0);
  await guest.goto(path);
  await expect(guest.getByText('Çiğdem Işık')).toHaveCount(0);
  await guest.context().close();
});

test('the budget warns by the lira it is exceeded, and removing a product clears it (task 73)', async ({ page }) => {
  await openEditor(page);
  const price = await addTwo(page);
  await page.getByTestId('running-total').click();
  await page.getByTestId('cost-budget-input').fill(String(Math.floor(price) + 1));
  await page.getByTestId('cost-budget-input').press('Enter');
  const over = page.getByTestId('cost-budget-over');
  await expect(over).toContainText('aşıldı');
  await expect(page.getByTestId('budget-over-mark')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('budget.png') });
  await store(page, 's.getState().removeItem(s.getState().scene.items[1].id)');
  await expect(over).toHaveCount(0);
  await expect(page.getByTestId('cost-budget-remaining')).toBeVisible();
  await expect(page.getByTestId('budget-over-mark')).toHaveCount(0);
});

test('the cost list downloads as an Excel file (task 74)', async ({ page }) => {
  await openEditor(page);
  await addTwo(page);
  await page.getByTestId('running-total').click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('cost-excel').click()]);
  expect(file.suggestedFilename()).toBe('cigdem-isik-maliyet.xlsx');
  expect(readFileSync(await file.path()).subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
  if (process.env.E2E_KEEP) await file.saveAs(`${process.env.E2E_KEEP}/list-${test.info().project.name}.xlsx`);
});
