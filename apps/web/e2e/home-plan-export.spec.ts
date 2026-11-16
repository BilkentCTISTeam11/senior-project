import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { premiumCustomer, seedTwoLevelHome, signIn } from './homeSeed';

/**
 * P3-8c plan export (docs/tasks/mobile/P3-gates.md): the dialog "Planı dışa aktar" gives a DXF per level, the area table card a CSV.
 * WRITTEN, NOT RUN. Assumes: the acknowledgement checkbox "Bu çizimin resmi bir belge olmadığını anladım" (kept in localStorage, so the
 * CSV button is enabled afterwards), a download named `<home>-<level>-rolove-taslak.dxf` / `<home>-alan-tablosu.csv` (planExport.ts), a
 * BOM and `;` in the CSV (areaTableToCsv).
 */
test.describe('plan export', () => {
  test('one level as DXF, the area table as CSV', async ({ page, request }) => {
    const customer = await premiumCustomer(request, 'e2e-home-export');
    const home = await seedTwoLevelHome(request, customer);
    await signIn(page, customer);
    await page.goto(`/homes/${home.homeId}`);
    await page.getByRole('tab', { name: 'Plan' }).click();
    await expect(page.getByTestId('area-table')).toBeVisible();

    await page.getByRole('button', { name: 'Planı dışa aktar' }).click();
    const dialog = page.getByRole('dialog', { name: 'Planı dışa aktar' });
    await expect(dialog).toBeVisible();
    // One level, not "all levels": that downloads several files with pauses between them.
    await dialog.getByLabel('Katlar').selectOption({ label: home.lowerLevelName });
    const download = dialog.getByRole('button', { name: 'DXF indir' });
    await expect(download).toBeDisabled(); // the acknowledgement first
    await dialog.getByRole('checkbox', { name: /resmi bir belge olmadığını anladım/ }).check();
    await expect(download).toBeEnabled();

    const dxfEvent = page.waitForEvent('download');
    await download.click();
    const dxf = await dxfEvent;
    expect(dxf.suggestedFilename()).toMatch(/-rolove-taslak\.dxf$/);
    const dxfText = await readFile((await dxf.path()) ?? '', 'utf8');
    expect(dxfText).toContain('SECTION');
    expect(dxfText.trimEnd().endsWith('EOF')).toBe(true);
    expect(dxfText).toContain('A-SPACE-E-');
    expect(dxfText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/); // no ids in the file
    await dialog.getByRole('button', { name: 'Kapat' }).click();
    await expect(dialog).toBeHidden();

    // The area table: its CSV button works once the acknowledgement was given.
    const table = page.getByTestId('area-table');
    await expect(table.getByTestId('area-row')).toHaveCount(3); // hall, salon, bedroom
    const csvEvent = page.waitForEvent('download');
    await table.getByRole('button', { name: 'CSV indir' }).click();
    const csv = await csvEvent;
    expect(csv.suggestedFilename()).toMatch(/-alan-tablosu\.csv$/);
    const csvText = await readFile((await csv.path()) ?? '', 'utf8');
    expect(csvText.startsWith('﻿')).toBe(true);
    expect(csvText.split('\r\n')[0]).toContain(';');
    expect(csvText).toContain('Toplam (yerleştirilmiş 3/3 oda)');
  });
});
