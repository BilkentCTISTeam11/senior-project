import { expect, test, type Page } from '@playwright/test';
import { API, group, type Item, offered, open, type Size, SIZES, tiles, world } from './moodboardWorld';

/**
 * PRO-V1-24 part 2b (docs/tasks/pro/PRO-V1-24-moodboard.md, 10.3) with the real API, database and storage: products, materials, off-platform products and
 * pictures are added on the page. See project-moodboard.spec.ts for what the API has to run with.
 */

/** A picture as a camera or a drawing program would save it. */
async function drawn(page: Page, name: string, [width, height]: [number, number], colour: string, type: 'image/jpeg' | 'image/png' = 'image/jpeg') {
  const url = await page.evaluate(([w, h, fill, mime]) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = canvas.getContext('2d')!;
    g.fillStyle = fill;
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,.25)';
    for (let x = 0; x < w; x += w / 6) g.fillRect(x, 0, w / 12, h);
    return canvas.toDataURL(mime, 0.9);
  }, [width, height, colour, type] as const);
  return { name, mimeType: type, buffer: Buffer.from(url.slice(url.indexOf(',') + 1), 'base64') };
}

for (const size of Object.keys(SIZES) as Size[])
  test(`adding to the moodboard of a project (${size})`, async ({ request, browser }, info) => {
    test.skip(info.project.name !== 'desktop', 'both sizes run in the desktop project');
    test.setTimeout(240_000);
    const w = await world(request);
    test.skip(!w.enabled, 'the API runs with MOODBOARD_ENABLED=false or EXTERNAL_PRODUCTS_ENABLED=false');
    const kilim = { kind: 'RUG', anchor: 'FLOOR', width: 2, depth: 3, height: 0.01, price: 8900, supplierName: null, link: null };
    await w.call('post', `/projects/${w.projectId}/external-products`, { ...kilim, name: 'El dokuması kilim' });
    const other = await w.call<{ id: string }>('post', '/projects', { name: 'Başka proje' });
    await w.call('post', `/projects/${other.id}/external-products`, { ...kilim, name: 'Başka projenin halısı' });
    const furniture = await offered(w, 'OBJECT');
    const optional = furniture.find((p) => p.variants.some((v) => v.available))!;
    const variant = optional.variants.find((v) => v.available)!;
    const plain = furniture.find((p) => p.variants.length === 0)!;

    const { page, errors, shot, context } = await open(browser, size, w.token);
    const items = async () => (await w.call<{ items: Item[] }>('get', w.base)).items;
    const adds = page.getByRole('button', { name: /^(Ürün|Malzeme|Platform dışı|Fotoğraf|Renk|Not)$/ });
    const panel = (name: string) => page.getByRole('region', { name, exact: true });
    const row = (name: string) => page.locator('[data-pick]').filter({ hasText: name }).first();
    const line = (name: string) => page.locator(`[data-file="${name}"]`);
    await page.goto(`/projects/${w.projectId}/moodboard`);
    await expect(adds).toHaveCount(6);

    // A product without options, with the keyboard alone; on a phone in the part of the screen that the soft keyboard leaves free.
    await page.getByRole('button', { name: 'Ürün', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Ürün ara')).toBeFocused();
    if (size === 'phone') await page.setViewportSize({ width: 390, height: 480 });
    await page.keyboard.type(plain.name);
    await expect(row(plain.name)).toBeVisible();
    await expect(page.locator('[data-pick]').first()).toContainText(plain.name.split(' ')[0]!);
    await shot('20-search');
    await expect(page.getByLabel('Ürün ara')).toBeInViewport({ ratio: 1 });
    await expect(row(plain.name).getByRole('button')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Tab');
    await expect(page.locator('[data-pick]').first().getByRole('button')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tiles(page)).toHaveCount(1);
    await expect(page.locator('[data-pick]').first()).toContainText('Panoda');
    await expect(page.locator('[data-pick]').first().getByRole('button')).toBeFocused();
    if (size === 'phone') await page.setViewportSize(SIZES.phone);

    // One with options: the standard version first; Escape closes the question only.
    await page.getByLabel('Ürün ara').fill(optional.name);
    await row(optional.name).getByRole('button', { name: `Panoya ekle: ${optional.name}` }).click();
    const option = page.getByLabel(`${optional.name} için seçenek`);
    await expect(option).toBeFocused();
    await expect(option.locator('option').first()).toHaveText('Standart');
    await page.keyboard.press('Escape');
    await expect(option).toHaveCount(0);
    await expect(row(optional.name).getByRole('button')).toBeFocused();
    await page.keyboard.press('Enter');
    await option.selectOption({ label: variant.name });
    await shot('21-option');
    await row(optional.name).getByRole('button', { name: 'Ekle', exact: true }).click();
    await expect(tiles(page).nth(1)).toContainText(variant.name);
    await expect(tiles(page).nth(1)).toContainText('₺');

    // Withdrawn between the list and the press: said in the row, nothing added.
    await page.route('**/api/v1/products/batch*', (route) => route.fulfill({ json: [] }));
    await row(optional.name).getByRole('button').click();
    await expect(row(optional.name)).toContainText('Bu ürün artık sunulmuyor.');
    await page.unroute('**/api/v1/products/batch*');
    expect(await items()).toHaveLength(2);

    // More of the list, and back to the button that opened it.
    await page.getByLabel('Ürün ara').fill('');
    await expect(page.locator('[data-pick]')).toHaveCount(24);
    await page.getByRole('button', { name: 'Daha fazla göster' }).click();
    await expect(page.locator('[data-pick]').nth(24).getByRole('button')).toBeFocused();
    const small = await panel('Ürün').locator('button').evaluateAll((all) => all.map((b) => b.getBoundingClientRect()).filter((r) => r.width < 44 || r.height < 44).length);
    expect(small, 'buttons under 44 px').toBe(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Ürün', exact: true })).toBeFocused();

    // A material by its surface.
    await page.getByRole('button', { name: 'Malzeme', exact: true }).click();
    await page.getByLabel('Yüzey').selectOption({ label: 'Zemin' });
    await expect(page.locator('[data-pick]').first()).toContainText('₺');
    await shot('22-materials');
    const material = page.locator('[data-pick]').first();
    await material.getByRole('button').click();
    const standard = material.getByRole('button', { name: 'Ekle', exact: true });
    await expect(standard.or(material.getByText('Panoda')).first()).toBeVisible();
    if (await material.getByRole('combobox').count()) await standard.click();
    await expect(tiles(page)).toHaveCount(3);
    await panel('Malzeme').getByRole('button', { name: 'Kapat' }).click();
    await expect(page.getByRole('button', { name: 'Malzeme', exact: true })).toBeFocused();

    // Off-platform: this project's only.
    await page.getByRole('button', { name: 'Platform dışı', exact: true }).click();
    await expect(page.locator('[data-pick]')).toHaveCount(1);
    await expect(page.locator('[data-pick]')).toContainText('El dokuması kilim');
    await page.locator('[data-pick]').getByRole('button').click();
    await expect(tiles(page)).toHaveCount(4);
    await expect(tiles(page).nth(3)).toContainText('₺8.900');
    await shot('23-off-platform');
    await page.keyboard.press('Escape');

    // Pictures: good ones and all that cannot be used, in one choice.
    await page.getByRole('button', { name: 'Fotoğraf', exact: true }).click();
    await expect(panel('Fotoğraf')).toContainText('Yalnız kullanma ve müşterine gösterme hakkın olan fotoğrafları ekle.');
    await shot('24-pictures-empty');
    const files = page.locator('input[type="file"]');
    await files.setInputFiles([
      await drawn(page, 'salon.jpg', [1600, 1200], '#b98b5e'),
      { name: 'telefon.heic', mimeType: 'image/heic', buffer: Buffer.from('heic') },
      { name: 'cok-buyuk.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) },
      { name: 'bozuk.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') },
      await drawn(page, 'dev.png', [8000, 5200], '#446688', 'image/png'), // 41.6 megapixels
      await drawn(page, 'kumas.png', [900, 900], '#7a8f6a', 'image/png'),
    ]);
    await expect(panel('Fotoğraf')).toContainText('6 fotoğraftan 2 tanesi eklendi', { timeout: 60_000 });
    for (const name of ['telefon.heic', 'cok-buyuk.jpg', 'bozuk.jpg', 'dev.png']) await expect(line(name)).toContainText(/^.*Eklenmedi\. .*(10 MB|40 megapiksel)/);
    for (const name of ['salon.jpg', 'kumas.png']) await expect(line(name)).toContainText('Eklendi');
    await expect(tiles(page)).toHaveCount(6);
    const picture = tiles(page).nth(5).locator('img');
    await picture.scrollIntoViewIfNeeded();
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(900);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot('25-pictures');
    await page.getByRole('button', { name: 'Listeyi temizle' }).click();

    // Too many requests in the middle: the rest waits and goes on when asked.
    const upload = `**${API}${w.base}/photos`;
    let answered = 0;
    await page.route(upload, (route) => (++answered === 2 ? route.fulfill({ status: 429, json: { statusCode: 429, code: 'RATE_LIMITED', message: 'x' } }) : route.fallback()));
    await files.setInputFiles([await drawn(page, 'a.jpg', [400, 300], '#aa7755'), await drawn(page, 'b.jpg', [400, 300], '#55aa77'), await drawn(page, 'c.jpg', [400, 300], '#7755aa')]);
    await expect(line('b.jpg')).toContainText('Gönderilmedi. Çok fazla deneme');
    await expect(line('c.jpg')).toContainText('Bekliyor');
    await shot('26-too-many');
    await page.getByRole('button', { name: 'Kalanları gönder' }).click();
    await expect(panel('Fotoğraf')).toContainText('3 fotoğraftan 3 tanesi eklendi');
    await page.unroute(upload);
    await page.getByRole('button', { name: 'Listeyi temizle' }).click();

    // Stopped while it is sent: the server has it all the same. A note that waited for it says so and is saved then, and the other file waits.
    let arrived = false;
    await page.route(upload, async (route) => {
      await route.fetch();
      arrived = true; // and no answer
    });
    await files.setInputFiles([await drawn(page, 'yavas.jpg', [400, 300], '#aa5577'), await drawn(page, 'sonraki.jpg', [400, 300], '#5577aa')]);
    await panel('Fotoğraf').getByRole('button', { name: 'Kapat' }).click();
    await page.getByRole('button', { name: 'Not', exact: true }).click();
    await page.getByRole('form').getByLabel('Not', { exact: true }).fill('Bekleyen not');
    await page.getByRole('form').getByRole('button', { name: 'Ekle' }).click();
    await expect(page.getByText('Fotoğraf gönderiliyor, sonra kaydedilecek.')).toBeFocused(); // the pressed button is off
    await shot('31-waits');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Not', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Fotoğraf', exact: true }).click();
    await expect.poll(() => arrived).toBe(true);
    await shot('32-stop');
    const stopped = page.waitForEvent('requestfailed', (r) => r.url().endsWith(`${w.base}/photos`));
    await line('yavas.jpg').getByRole('button', { name: 'Göndermeyi durdur: yavas.jpg' }).click();
    await stopped;
    const list = page.getByRole('list', { name: 'Seçilen fotoğraflar' });
    await expect(list).toBeFocused();
    await expect(line('yavas.jpg')).toContainText('Fotoğraf panoya eklenmiş olabilir: yeni kartı kontrol et.');
    await expect(line('sonraki.jpg')).toContainText('Bekliyor');
    await expect(tiles(page).filter({ hasText: 'Bekleyen not' })).toHaveCount(1);
    await shot('33-stopped');
    await page.unroute(upload);
    await page.getByRole('button', { name: 'Kalanları gönder' }).click();
    await expect(list).toBeFocused();
    await expect(line('sonraki.jpg')).toContainText('Eklendi');
    await page.getByRole('button', { name: 'Listeyi temizle' }).click();
    await expect(page.getByRole('button', { name: 'Fotoğraf seç' })).toBeFocused();

    // The server adds it, the answer is lost; sent again it is there twice, and both cards say so until one is deleted.
    await page.route(upload, async (route) => {
      await route.fetch();
      await route.abort();
    });
    await files.setInputFiles(await drawn(page, 'perde.jpg', [600, 400], '#997744'));
    await expect(line('perde.jpg')).toContainText('Fotoğraf panoya eklenmiş olabilir: yeni kartı kontrol et.');
    await expect(tiles(page).filter({ hasText: 'Az önce eklendi' })).toHaveCount(1);
    await shot('27-lost-answer');
    await page.unroute(upload);
    await line('perde.jpg').getByRole('button', { name: /^Yeniden gönder/ }).click();
    const twice = tiles(page).filter({ hasText: 'İki kez eklenmiş olabilir' });
    await expect(twice).toHaveCount(2);
    await twice.first().scrollIntoViewIfNeeded();
    await shot('28-twice');
    const before = (await items()).length;
    await twice.first().getByRole('button', { name: /^Düzenle/ }).click();
    await page.getByRole('form').getByRole('button', { name: 'Sil' }).click();
    await page.getByRole('form').getByRole('alert').getByRole('button', { name: 'Sil' }).click();
    await expect(twice).toHaveCount(0);
    expect(await items()).toHaveLength(before - 1);

    // The board fills up while files wait.
    for (let i = before - 1; i < 59; i++) await w.call('post', `${w.base}/items`, { kind: 'NOTE', text: `Not ${i + 1}` });
    await page.reload();
    await expect(group(page)).toContainText('59 / 60 kart');
    await page.getByRole('button', { name: 'Fotoğraf', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Fotoğraf seç' })).toBeFocused();
    await files.setInputFiles([await drawn(page, 'son.jpg', [400, 300], '#335577'), await drawn(page, 'fazla.jpg', [400, 300], '#773355')]);
    await expect(line('fazla.jpg')).toContainText('Gönderilmedi. Pano dolu.');
    await expect(page.getByRole('button', { name: 'Kalanları gönder' })).toBeDisabled();
    await expect(group(page)).toContainText('60 / 60 kart');
    await expect(list).toBeFocused(); // "Fotoğraf seç" is off now
    await shot('29-full');
    await page.getByRole('button', { name: 'Listeyi temizle' }).click();
    await expect(panel('Fotoğraf')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Fotoğraf', exact: true })).toBeDisabled();
    await expect(group(page)).toBeFocused();

    const [last] = (await items()).slice(-1);
    await w.call('delete', `${w.base}/items/${last!.id}`);
    await page.reload();
    // The last card that fits, from a picker.
    await page.getByRole('button', { name: 'Ürün', exact: true }).click();
    await page.getByLabel('Ürün ara').fill(plain.name);
    await row(plain.name).getByRole('button').click();
    await expect(group(page)).toContainText('60 / 60 kart');
    await expect(panel('Ürün')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(group(page)).toBeFocused();
    await w.call('delete', `${w.base}/items/${(await items()).at(-1)!.id}`);
    await page.reload();
    await page.getByRole('button', { name: 'Fotoğraf', exact: true }).click();
    // Leaving the page and signing out while a picture is on its way: the request is broken off, and nothing more is sent.
    let asked = 0;
    await page.route(upload, () => void asked++); // never answered
    await files.setInputFiles([await drawn(page, 'x.jpg', [400, 300], '#335577'), await drawn(page, 'y.jpg', [400, 300], '#773355')]);
    await expect(panel('Fotoğraf')).toContainText('Yüklenirken bu sayfada kal.');
    await shot('30-sending');
    const broken = page.waitForEvent('requestfailed', (r) => r.url().endsWith(`${w.base}/photos`));
    await page.locator('a[href="/profile"]').filter({ visible: true }).first().click();
    await expect(page).toHaveURL(/\/profile$/);
    await page.getByRole('main').getByRole('button', { name: 'Çıkış yap' }).click();
    await broken;
    await expect(page).toHaveURL(/\/$/);
    expect(asked).toBe(1);

    expect(errors).toEqual([]);
    await context.close();
  });
