import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page, openings: { wallIndex: number; type: 'WINDOW'; width: number; height: number; sillHeight: number; offset: number }[] = []) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Lighting Test',
      email: `lighting-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Lighting room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Lighting design' },
  });
  expect(designResponse.ok()).toBeTruthy();
  const { id: designId } = (await designResponse.json()) as { id: string };
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({ state: { accessToken: token }, version: 0 }),
      ),
    accessToken,
  );
  return { designId, headers };
}

async function saveAndWait(page: Page) {
  const saved = page.waitForResponse((response) =>
    response.request().method() === 'PUT' && response.url().includes('/api/v1/designs/'),
  );
  await page.getByRole('button', { name: 'Kaydet' }).click();
  expect((await saved).ok()).toBeTruthy();
  await expect(page.locator('#editor-save-status')).toContainText('Kaydedildi');
}

test('fixture controls persist a chandelier setting', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  await catalog.getByRole('searchbox', { name: 'Ara' }).fill('avize');
  await catalog.locator('button').filter({ hasText: 'Kubbe Üçlü Avize' }).first().click();

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  const toggle = panel.getByRole('switch', { name: /Kubbe Üçlü Avize/ });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();

  const slider = panel.getByRole('slider', { name: /Kubbe Üçlü Avize/ });
  await slider.focus();
  await slider.press('Home');
  await slider.press('ArrowRight');
  await panel.getByRole('button', { name: 'Sıcak 2700 K' }).click();
  // Phones: the panel is a bottom sheet over a dimmed viewport — close it before reaching Kaydet.
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await saveAndWait(page);

  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as {
    scene: {
      lighting: {
        fixtures?: { itemId: string; on: boolean; intensity: number; colorTemp?: number }[];
      };
    };
  };
  expect(design.scene.lighting.fixtures).toEqual([
    expect.objectContaining({ on: true, intensity: 0.05, colorTemp: 2700 }),
  ]);

  await page.reload();
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  await expect(panel.getByRole('switch', { name: /Kubbe Üçlü Avize/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(panel.getByRole('button', { name: 'Sıcak 2700 K' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('a SPOT fixture exposes a beam-angle control and its on/off toggle persists (§11)', async ({
  page,
  isMobile,
}) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByRole('button', { name: /Ürün ekle/ }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  await catalog.getByRole('searchbox', { name: 'Ara' }).fill('Gömme LED Spot');
  await catalog.locator('button').filter({ hasText: 'Gömme LED Spot' }).first().click();
  // 60-G: on a phone the add leaves the catalogue at small instead of closing it; close it here.
  if (isMobile) await catalog.getByRole('button', { name: 'Kapat', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Placing a SPOT auto-selects it: its toolbar carries a beam-angle field no other fixture has (CV2-20: the FULL angle, so the
  // legacy half-angle default of 50 shows as 100; a product with a light spec shows its own beams in a list instead).
  const angle = page.getByRole('spinbutton', { name: 'Işın açısı (derece)' });
  await expect(angle).toHaveValue('100');
  await angle.fill('25');
  await angle.blur();
  await expect(angle).toHaveValue('25');

  // Toggling it off/on goes through the same "Aydınlatma" panel switch every fixture type uses.
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  const toggle = panel.getByRole('switch', { name: /Gömme LED Spot/ });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();

  await saveAndWait(page);
  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as {
    scene: {
      lighting: { fixtures?: { itemId: string; on: boolean; beam?: number }[] };
    };
  };
  expect(design.scene.lighting.fixtures).toEqual([
    expect.objectContaining({ on: false, beam: 25 }), // the full angle; writing it removed the legacy half-angle
  ]);

  await page.reload();
  const reselect = page.getByRole('spinbutton', { name: 'Işın açısı (derece)' });
  await expect(reselect).toHaveCount(0); // reload clears selection, like every other item
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  await expect(panel.getByRole('switch', { name: /Gömme LED Spot/ })).toHaveAttribute(
    'aria-checked',
    'false',
  );
});

/**
 * Reads the canvas's actual on-screen pixels via Playwright's own (CDP) screenshot — like
 * `render.spec.ts`, not `gl.readPixels`/`drawImage` on the live WebGL element, whose backbuffer
 * Chromium is free to clear right after compositing when `preserveDrawingBuffer` is off (it is,
 * here) and did return all-zero pixels in practice. The PNG bytes are handed back into the page as
 * a data URL and decoded through a plain `<img>` + 2D canvas, which has no such caveat.
 */
async function averageBrightness(page: Page, canvas: ReturnType<Page['locator']>): Promise<number> {
  const buffer = await canvas.screenshot();
  return page.evaluate(async (base64) => {
    const img = new Image();
    const loaded = new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('averageBrightness: image failed to load'));
    });
    img.src = `data:image/png;base64,${base64}`;
    await loaded;
    const snapshot = document.createElement('canvas');
    snapshot.width = img.naturalWidth;
    snapshot.height = img.naturalHeight;
    const ctx = snapshot.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, snapshot.width, snapshot.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
    return sum / ((data.length / 4) * 3);
  }, buffer.toString('base64'));
}

async function canvasColor(page: Page, canvas: ReturnType<Page['locator']>): Promise<[number, number, number]> {
  const buffer = await canvas.screenshot();
  return page.evaluate(async (base64) => {
    const img = new Image();
    const loaded = new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('canvasColor: image failed to load'));
    });
    img.src = `data:image/png;base64,${base64}`;
    await loaded;
    const snapshot = document.createElement('canvas');
    snapshot.width = img.naturalWidth;
    snapshot.height = img.naturalHeight;
    const ctx = snapshot.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const pixel = ctx.getImageData(4, 4, 1, 1).data;
    return [pixel[0]!, pixel[1]!, pixel[2]!];
  }, buffer.toString('base64'));
}

async function nightPixels(page: Page, canvas: ReturnType<Page['locator']>): Promise<number> {
  const buffer = await canvas.screenshot();
  return page.evaluate(async (base64) => {
    const img = new Image();
    const loaded = new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('nightPixels: image failed to load'));
    });
    img.src = `data:image/png;base64,${base64}`;
    await loaded;
    const snapshot = document.createElement('canvas');
    snapshot.width = img.naturalWidth;
    snapshot.height = img.naturalHeight;
    const ctx = snapshot.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, snapshot.width, snapshot.height);
    let count = 0;
    for (let y = 0; y < snapshot.height; y += 4) for (let x = 0; x < snapshot.width; x += 4) {
      const i = (y * snapshot.width + x) * 4;
      const red = data[i]!;
      const green = data[i + 1]!;
      const blue = data[i + 2]!;
      if (red >= 175 && red <= 205 && Math.abs(red - green) <= 6 && Math.abs(green - blue) <= 6) count++;
    }
    return count;
  }, buffer.toString('base64'));
}

test('night colors the exterior and follows undo, redo, and reload', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop canvas color check');
  test.setTimeout(90_000);
  const { designId } = await setup(page, [
    { wallIndex: 1, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.2 },
  ]);
  await page.goto(`/editor/${designId}`);
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvasColor(page, canvas)).toEqual([238, 240, 242]);
  const dayColor = await canvasColor(page, canvas);

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  await panel.getByRole('radio', { name: 'Gece' }).click();
  await expect.poll(() => canvasColor(page, canvas)).toEqual([191, 192, 192]);
  const nightColor = await canvasColor(page, canvas);
  expect(dayColor[0] - nightColor[0]).toBeGreaterThan(35);
  expect(Math.max(...nightColor) - Math.min(...nightColor)).toBeLessThanOrEqual(2);
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();

  await page.getByRole('button', { name: 'Geri al' }).click();
  await expect.poll(() => canvasColor(page, canvas)).toEqual(dayColor);
  await page.getByRole('button', { name: 'Yinele' }).click();
  await expect.poll(() => canvasColor(page, canvas)).toEqual(nightColor);

  await saveAndWait(page);
  await page.reload();
  await expect.poll(() => canvasColor(page, canvas)).toEqual(nightColor);

  const pickView = async (name: string) => {
    await page.getByRole('button', { name: 'Kamera', exact: true }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  for (const name of ['Maket görünümü', '3D üstten']) {
    await pickView(name);
    await expect.poll(() => canvasColor(page, canvas)).toEqual(nightColor);
  }
  await pickView('Duvar görünümü');
  await expect.poll(() => nightPixels(page, canvas)).toBeGreaterThan(10);
  await pickView('Odada gez');
  await expect.poll(() => nightPixels(page, canvas)).toBeGreaterThan(10);
});

test('switching to Gece visibly darkens the room, and Gündüz restores it (§12)', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  const day = panel.getByRole('radio', { name: 'Gündüz' });
  const night = panel.getByRole('radio', { name: 'Gece' });
  await expect(day).toHaveAttribute('aria-checked', 'true');
  await expect(night).toHaveAttribute('aria-checked', 'false');

  // The daylight reading once the first frames have settled (two consecutive samples agree): a reading
  // taken while materials are still compiling can come out darker than the night one.
  let dayBrightness = 0;
  let previous = Number.NaN;
  await expect
    .poll(
      async () => {
        dayBrightness = await averageBrightness(page, canvas);
        const settled = dayBrightness > 0 && Math.abs(dayBrightness - previous) <= 0.5;
        previous = dayBrightness;
        return settled;
      },
      { timeout: 20_000, intervals: [400] },
    )
    .toBe(true);

  await night.click();
  await expect(night).toHaveAttribute('aria-checked', 'true');
  // Measured ~11% on desktop, ~3% on mobile under the task 57-A rig (different camera framing/viewport). S1-03a: the display
  // rig halves its base at night (and the key follows the moon's 0.1), so the room itself now drops far more than that; the
  // canvas average also holds the unchanged exterior background. 2% still catches a broken mode switch (a ~0% drop).
  await expect
    .poll(async () => averageBrightness(page, canvas), { timeout: 20_000 })
    .toBeLessThan(dayBrightness * 0.98);

  await day.click();
  await expect(day).toHaveAttribute('aria-checked', 'true');
  await expect
    .poll(async () => averageBrightness(page, canvas), { timeout: 20_000 })
    .toBeGreaterThan(dayBrightness * 0.85); // back to roughly the daylight level

  // Leave it on Gece, then save and reload to check the choice persists.
  await night.click();
  await expect(night).toHaveAttribute('aria-checked', 'true');
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await saveAndWait(page);

  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as { scene: { lighting: { exterior?: { mode?: string } } } };
  expect(design.scene.lighting.exterior?.mode).toBe('MOON');

  await page.reload();
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  await expect(panel.getByRole('radio', { name: 'Gece' })).toHaveAttribute('aria-checked', 'true');
});

test('exterior-light controls replace presets and persist their settings', async ({ page }) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  await expect(panel.getByText('Dış ışık', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Gün ışığı' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Sıcak akşam' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Soğuk beyaz' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Loş' })).toHaveCount(0);

  const dial = panel.getByRole('slider', { name: 'Yön (azimut)' });
  await dial.focus();
  await dial.press('Home');
  await expect(dial).toHaveAttribute('aria-valuenow', '0');
  await dial.press('ArrowRight');
  const azimuth = Number(await dial.getAttribute('aria-valuenow'));
  expect(azimuth).toBe(5);
  const elevation = panel.getByRole('slider', { name: 'Yükseklik' });
  await elevation.focus();
  await elevation.press('Home');
  await expect(elevation).toHaveValue('5');

  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await saveAndWait(page);
  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as {
    scene: { lighting: { exterior?: { azimuth: number; elevation: number; intensity: number } } };
  };
  expect(design.scene.lighting.exterior).toMatchObject({ azimuth, elevation: 5, intensity: 1 });

  await page.reload();
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  await expect(panel.getByRole('slider', { name: 'Yön (azimut)' })).toHaveAttribute(
    'aria-valuenow',
    String(azimuth),
  );
});
