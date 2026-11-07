import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Ceiling Test',
      email: `ceiling-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Ceiling room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Ceiling design' },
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

// 60-F: the ceiling is the "Tavan" chip of the "Duvar ve tavan" sheet (no menu item of its own).
async function openCeilingPanel(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Tavan', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Duvar ve tavan', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Duvar ve tavan' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Tavan', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Tavan', exact: true })).toHaveAttribute('aria-pressed', 'true');
  return panel;
}

// On a phone the panel is a full-screen sheet that covers undo / redo, so close it first.
const closePanel = (page: Page) =>
  page
    .getByRole('dialog', { name: 'Duvar ve tavan' })
    .getByRole('button', { name: 'Kapat', exact: true })
    .last()
    .click();

/** 60-B: on a phone a pointer pick drops the sheet to small (content inert, out of the accessibility tree). Checks that
 * it did, then raises it to half with the handle (a keyboard slider) so the panel can be read again. */
async function expandAfterPick(page: Page, isMobile: boolean) {
  if (!isMobile) return;
  const handle = page.getByTestId('sheet-handle');
  await expect(handle).toHaveAttribute('aria-valuetext', /Küçük/);
  await handle.focus();
  await page.keyboard.press('ArrowUp');
  await expect(handle).not.toHaveAttribute('aria-valuetext', /Küçük/);
}

test('the ceiling uses the shared wall library, undoes, and survives save and reload', async ({
  page,
  isMobile,
}) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();

  // A design without a ceiling shows the default, and nothing is written for it.
  let panel = await openCeilingPanel(page);
  await expect(panel.getByRole('button', { name: 'Sıcak beyaz' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();

  await panel.getByRole('button', { name: 'Adaçayı', exact: true }).click();
  await expandAfterPick(page, isMobile);
  await expect(panel.getByRole('button', { name: 'Adaçayı', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('button', { name: 'Kaydet' })).toBeEnabled();

  // One undo step: back to the default, then forward again.
  await closePanel(page);
  await page.getByRole('button', { name: 'Geri al' }).click();
  panel = await openCeilingPanel(page);
  await expect(panel.getByRole('button', { name: 'Sıcak beyaz' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await closePanel(page);
  await page.getByRole('button', { name: 'Yinele' }).click();
  panel = await openCeilingPanel(page);
  await expect(panel.getByRole('button', { name: 'Adaçayı', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await closePanel(page);

  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as { scene: { ceiling?: { key: string } } };
  expect(design.scene.ceiling).toEqual({ key: 'wall/paint-sage' });

  // The choice is still there after a reload.
  await page.reload();
  await expect(page.getByTestId('editor')).toBeVisible();
  panel = await openCeilingPanel(page);
  await expect(panel.getByRole('button', { name: 'Adaçayı', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('wall and ceiling panels scroll with wheel or touch input', async ({ page, isMobile }) => {
  test.setTimeout(90_000);
  const { designId } = await setup(page);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  for (const chip of ['Tavan', 'Tüm duvarlar'] as const) {
    await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Duvar ve tavan', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'Duvar ve tavan' });
    await panel.getByRole('button', { name: chip, exact: true }).click();
    const scroller = panel.locator('div.overflow-y-auto');
    await expect(scroller).toBeVisible();
    const dimensions = await scroller.evaluate((node) => ({
      height: node.clientHeight,
      content: node.scrollHeight,
    }));
    expect(dimensions.content).toBeGreaterThan(dimensions.height);
    const box = await scroller.boundingBox();
    expect(box).not.toBeNull();
    const x = box!.x + box!.width / 2;
    const y = box!.y + box!.height * 0.75;
    if (isMobile) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y, id: 1 }],
      });
      for (const distance of [70, 140, 210, 280]) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x, y: y - distance, id: 1 }],
        });
        await page.waitForTimeout(30);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, 400);
    }
    await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  }
});
