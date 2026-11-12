import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Opening Draft Test',
      email: `opening-draft-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Opening Draft room', ceilingHeight: 2.7, width: 4.2, depth: 3.6 },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Opening Draft design' },
  });
  expect(designResponse.ok()).toBeTruthy();
  const { id: designId } = (await designResponse.json()) as { id: string };
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { roomId, designId, headers };
}

async function openOpenings(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name: 'Kapı & pencere' }).click();
  return page.getByRole('dialog', { name: 'Kapı & pencere' });
}

/** Where the back wall sits in the default camera view of this test room (see `dragDraft`). */
const backWallPoint = (isMobile: boolean, type: 'DOOR' | 'WINDOW') =>
  isMobile ? { x: 275, y: 250 } : { x: type === 'DOOR' ? 735 : 690, y: type === 'DOOR' ? 250 : 230 };

/** Task 50-B: the wall is chosen by clicking it in the room; the draft starts at the clicked point. */
async function addDraft(page: Page, type: 'DOOR' | 'WINDOW', isMobile: boolean) {
  const panel = await openOpenings(page);
  await panel.getByRole('button', { name: '+ Ekle' }).click();
  if (type === 'WINDOW') await panel.getByRole('button', { name: 'Pencere', exact: true }).click();
  await panel.getByRole('button', { name: 'Duvar seç', exact: true }).click();
  await expect(page.getByText('Kapının/pencerenin ekleneceği duvara tıklayın')).toBeVisible();
  const { x, y } = backWallPoint(isMobile, type);
  // A wall click counts only when press and release are close in time (RoomShell's click gesture);
  // the software-rendered mobile profile can drop a frame-starved tap, so tap again until the pick lands.
  const hint = panel.getByText('Duvarda sürükleyerek konumlandırın, sonra onaylayın.');
  await expect(async () => {
    if (isMobile) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await expect(hint).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  return panel;
}

/** Real mouse/touch input on the draft outline in the default camera view of this test room. */
async function dragDraft(page: Page, isMobile: boolean, type: 'DOOR' | 'WINDOW') {
  if (isMobile) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: 275, y: 250 }],
    });
    for (let i = 1; i <= 10; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: 275 - i * 4, y: 250 }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    const startX = type === 'DOOR' ? 735 : 690;
    const y = type === 'DOOR' ? 250 : 230;
    await page.mouse.move(startX, y);
    await page.mouse.down();
    await page.mouse.move(startX - 105, y, { steps: 12 });
    await page.mouse.up();
  }
}

for (const { type, style, styleLabel, width, height, sillHeight } of [
  { type: 'WINDOW', style: 'GRID', styleLabel: 'Izgaralı', width: 110, height: 130, sillHeight: 80 },
  { type: 'DOOR', style: 'FLAT', styleLabel: 'Düz', width: 100, height: 200, sillHeight: 0 },
] as const) {
  test(`a new ${type.toLowerCase()} keeps its dragged position, size, style and colour after confirm`, async ({ page, isMobile }) => {
    // Picking the wall in the room (task 50-B) and applying the size add two steps; on the
    // software-rendered mobile profile the whole round trip runs past 90 s.
    test.setTimeout(120_000);
    const { roomId, designId, headers } = await setup(page);
    let panel = await addDraft(page, type, isMobile);
    await panel.getByRole('button', { name: styleLabel, exact: true }).click();
    await panel.getByRole('button', { name: 'Antrasit', exact: true }).click();
    const widthField = panel.getByLabel('Genişlik (cm)');
    await widthField.fill(String(width));
    await widthField.blur();
    const heightField = panel.getByLabel('Yükseklik (cm)', { exact: true });
    await heightField.fill(String(height));
    await heightField.blur();
    if (type === 'WINDOW') {
      const sillField = panel.getByLabel('Yerden yükseklik (cm)');
      await sillField.fill(String(sillHeight));
      await sillField.blur();
    }
    await expect(widthField).toHaveValue(String(width));
    // Since task 39 a size is applied with this button (or Enter), not on blur.
    await panel.getByRole('button', { name: 'Ölçüleri uygula' }).click();
    await expect(panel.getByText('Ölçüler uygulandı. Yerleştirmek için Onayla’ya basın.')).toBeVisible();
    await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
    await dragDraft(page, isMobile, type);
    panel = await openOpenings(page);
    await panel.getByRole('button', { name: 'Onayla', exact: true }).click();
    // CV2-19 C (2cc52ba0): a confirmed door hides its shape and colour chips when a fittable catalogue door exists
    // ("Ürünle değiştir" instead), so the chips are checked for windows only; the door's style and colour are checked
    // through the saved scene below.
    if (type === 'WINDOW') {
      await expect(panel.getByRole('button', { name: styleLabel, exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.getByRole('button', { name: 'Antrasit', exact: true })).toHaveAttribute('aria-pressed', 'true');
    }

    const roomSaved = await page.request.get(`/api/v1/rooms/${roomId}`, { headers });
    expect(roomSaved.ok()).toBeTruthy();
    const document = (await roomSaved.json()) as {
      document: { openings: { id: string; type: string; offset: number; width: number; height: number; sillHeight: number }[] };
    };
    expect(document.document.openings).toHaveLength(1);
    const opening = document.document.openings[0]!;
    expect(opening.type).toBe(type);
    expect(opening.offset).toBeLessThan(1.2); // default centred offsets are 1.5 m / 1.65 m
    expect(opening.width).toBeCloseTo(width / 100);
    expect(opening.height).toBeCloseTo(height / 100);
    expect(opening.sillHeight).toBeCloseTo(sillHeight / 100);

    await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
    await page.getByRole('button', { name: 'Kaydet' }).click();
    await expect.poll(async () => {
      const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
      const design = (await saved.json()) as { scene: { openings?: { openingId: string; style?: string; color?: string }[] } };
      return design.scene.openings;
    }).toEqual([{ openingId: opening.id, style, color: 'anthracite' }]);

    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    panel = await openOpenings(page);
    if (type === 'WINDOW') {
      await expect(panel.getByRole('button', { name: styleLabel, exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.getByRole('button', { name: 'Antrasit', exact: true })).toHaveAttribute('aria-pressed', 'true');
    }
    await expect(panel.getByLabel('Genişlik (cm)')).toHaveValue(String(width));
  });
}

test('cancelling a styled draft leaves no opening or orphan finish', async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  const { roomId, designId, headers } = await setup(page);
  const panel = await addDraft(page, 'WINDOW', isMobile);
  await panel.getByRole('button', { name: 'Izgaralı', exact: true }).click();
  await panel.getByRole('button', { name: 'Antrasit', exact: true }).click();
  await panel.getByRole('button', { name: 'İptal', exact: true }).click();
  await expect(panel.getByText('Bu odada kapı veya pencere tanımlı değil.')).toBeVisible();
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect.poll(async () => {
    const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
    const design = (await saved.json()) as { scene: { openings?: unknown[] } };
    return design.scene.openings ?? [];
  }).toEqual([]);
  const roomSaved = await page.request.get(`/api/v1/rooms/${roomId}`, { headers });
  expect(((await roomSaved.json()) as { document: { openings: unknown[] } }).document.openings).toEqual([]);
});
