import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function setup(page: Page, template = false) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: {
      name: 'Wall Test',
      email: `wall-${stamp()}@test.local`,
      password: 'password123',
      privacyConsent: true,
    },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const roomResponse = await page.request.post(
    template ? '/api/v1/rooms/from-template' : '/api/v1/rooms/rect',
    {
      headers,
      data: template
        ? { name: 'Six wall room', templateKey: 'bedroom-large' }
        : { name: 'Wall room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
    },
  );
  expect(roomResponse.ok()).toBeTruthy();
  const { id: roomId } = (await roomResponse.json()) as { id: string };
  const designResponse = await page.request.post('/api/v1/designs', {
    headers,
    data: { roomId, name: 'Wall design' },
  });
  expect(designResponse.ok()).toBeTruthy();
  const { id: designId } = (await designResponse.json()) as { id: string };
  await page.goto('/');
  await page.evaluate(
    (token) =>
      localStorage.setItem(
        'keyif.auth',
        JSON.stringify({
          state: { accessToken: token },
          version: 0,
        }),
      ),
    accessToken,
  );
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return { designId, headers };
}

async function openWallPanel(page: Page) {
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Duvar ve tavan', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Duvar ve tavan' });
  await expect(panel).toBeVisible();
  return panel;
}

test('wall pick mode works on desktop and mobile without mistaking a drag for a pick', async ({
  page,
  isMobile,
}) => {
  test.setTimeout(90_000);
  const { designId, headers } = await setup(page);
  const panel = await openWallPanel(page);
  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();

  await panel.getByRole('button', { name: 'Duvar seç' }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByText('Lütfen bir duvar seçin')).toBeVisible();
  await page.getByRole('button', { name: 'Vazgeç' }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Tüm duvarlar' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await panel.getByRole('button', { name: 'Duvar seç' }).click();
  const startX = box!.x + box!.width * 0.35;
  const startY = box!.y + box!.height * 0.45;
  if (isMobile) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: startX, y: startY, id: 1 }],
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: startX + 90, y: startY + 40, id: 1 }],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 90, startY + 40, { steps: 6 });
    await page.mouse.up();
  }
  await expect(page.getByText('Lütfen bir duvar seçin')).toBeVisible();
  await expect(panel).toBeHidden();

  if (isMobile) {
    await page.getByRole('button', { name: 'Kamera' }).click();
    await page.getByRole('menuitemradio', { name: 'Duvar görünümü' }).click();
    await page.getByRole('button', { name: 'Duvar 2', exact: true }).click();
    await page.waitForTimeout(750);
  }

  let selectedWall: number | null = null;
  for (const y of [0.32, 0.42, 0.52, 0.62]) {
    for (const x of [0.26, 0.36, 0.46, 0.56, 0.66]) {
      await canvas.click({ position: { x: box!.width * x, y: box!.height * y } });
      if (await panel.isVisible()) {
        for (let index = 1; index < 4; index++) {
          if (
            (await panel
              .getByRole('button', { name: `Duvar ${index + 1}`, exact: true })
              .getAttribute('aria-pressed')) === 'true'
          )
            selectedWall = index;
        }
        if (selectedWall === null) await panel.getByRole('button', { name: 'Duvar seç' }).click();
      }
      if (selectedWall !== null) break;
    }
    if (selectedWall !== null) break;
  }
  expect(selectedWall).not.toBeNull();
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Duvar seç' }).click();
  await page.getByRole('button', { name: 'Vazgeç' }).click();
  await expect(
    panel.getByRole('button', { name: `Duvar ${selectedWall! + 1}`, exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: 'Duvar seç' }).click();
  await page.keyboard.press('Escape');
  await expect(
    panel.getByRole('button', { name: `Duvar ${selectedWall! + 1}`, exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');

  await panel.getByRole('button', { name: 'Adaçayı', exact: true }).click();
  await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await page.getByRole('button', { name: 'Kaydet' }).click();
  await expect(page.getByRole('button', { name: 'Kaydet' })).toBeDisabled();
  const saved = await page.request.get(`/api/v1/designs/${designId}`, { headers });
  expect(saved.ok()).toBeTruthy();
  const design = (await saved.json()) as {
    scene: {
      defaultWall: { key: string };
      walls: { wallIndex: number; material: { key: string } }[];
    };
  };
  expect(design.scene.defaultWall.key).not.toBe('wall/paint-sage');
  expect(design.scene.walls).toEqual([
    { wallIndex: selectedWall, material: { key: 'wall/paint-sage' } },
  ]);
});

test('wall chips scroll by mouse wheel and drag without changing selection', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Mouse drag behavior is covered by the desktop project.');
  await setup(page, true);
  const panel = await openWallPanel(page);
  const row = panel.getByRole('button', { name: 'Tüm duvarlar' }).locator('..');
  expect(await row.evaluate((node) => node.scrollWidth)).toBeGreaterThan(
    await row.evaluate((node) => node.clientWidth),
  );
  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => row.evaluate((node) => node.scrollLeft)).toBeGreaterThan(200);
  const last = await panel.getByRole('button', { name: 'Duvar 6', exact: true }).boundingBox();
  expect(last).not.toBeNull();
  expect(last!.x + last!.width).toBeLessThanOrEqual(box!.x + box!.width);

  const scroller = panel.locator('div.overflow-y-auto');
  await row.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  await scroller.evaluate((node) => {
    node.scrollTop = 0;
  });
  const end = await row.evaluate((node) => node.scrollLeft);
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(100);
  expect(await row.evaluate((node) => node.scrollLeft)).toBe(end);
  expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0);

  const groupRow = panel.getByRole('button', { name: 'Tümü', exact: true }).locator('..');
  expect(await groupRow.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(
    await groupRow.evaluate((node) => node.clientWidth),
  );
  const groupBox = await groupRow.boundingBox();
  expect(groupBox).not.toBeNull();
  await page.mouse.move(groupBox!.x + groupBox!.width / 2, groupBox!.y + groupBox!.height / 2);
  await page.mouse.wheel(0, 180);
  await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  await scroller.evaluate((node) => {
    node.scrollTop = 0;
  });

  await row.evaluate((node) => {
    node.scrollLeft = 0;
    const range = document.createRange();
    range.selectNodeContents(node.querySelector('button')!);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('Tüm duvarlar');
  await page.mouse.move(box!.x + box!.width * 0.7, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x - 40, box!.y + box!.height / 2, { steps: 8 });
  await page.mouse.up();
  expect(await row.evaluate((node) => node.scrollLeft)).toBeGreaterThan(100);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
  await expect(panel.getByRole('button', { name: 'Tüm duvarlar' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await panel.getByRole('button', { name: 'Duvar 6', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Duvar 6', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await panel.getByRole('button', { name: 'Tüm duvarlar' }).click();
  await row.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  const positionBeforeMaterial = await row.evaluate((node) => node.scrollLeft);
  expect(positionBeforeMaterial).toBeGreaterThan(200);
  await panel.getByRole('button', { name: 'Adaçayı', exact: true }).click();
  expect(await row.evaluate((node) => node.scrollLeft)).toBe(positionBeforeMaterial);

  await row.evaluate((node) => {
    node.scrollLeft = 0;
  });
  await panel
    .getByRole('button', { name: 'Duvar 6', exact: true })
    .evaluate((node) => (node as HTMLButtonElement).click());
  await expect.poll(() => row.evaluate((node) => node.scrollLeft)).toBeGreaterThan(100);
});

test('Discover chips also scroll by wheel and mouse drag', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse drag behavior is covered by the desktop project.');
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto('/');
  const row = page.locator('section .overflow-x-auto').first();
  await expect(row).toBeVisible();
  await expect
    .poll(() => row.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeGreaterThan(0);
  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.wheel(0, 180);
  await expect.poll(() => row.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
  await row.evaluate((node) => {
    node.scrollLeft = 0;
  });
  await page.mouse.move(box!.x + box!.width * 0.7, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.2, box!.y + box!.height / 2, { steps: 6 });
  await page.mouse.up();
  expect(await row.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
  await expect(row.locator('button[aria-pressed="true"]')).toHaveCount(1);

  const link = page.getByRole('link', { name: 'Satıcı konumları' });
  await link.scrollIntoViewIfNeeded();
  const positionBeforeLinkDrag = await row.evaluate((node) => node.scrollLeft);
  const linkBox = await link.boundingBox();
  expect(linkBox).not.toBeNull();
  await page.mouse.move(linkBox!.x + linkBox!.width / 2, linkBox!.y + linkBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(linkBox!.x + linkBox!.width / 2 + 170, linkBox!.y + linkBox!.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  expect(positionBeforeLinkDrag - (await row.evaluate((node) => node.scrollLeft))).toBeGreaterThan(
    100,
  );
  await expect(page).toHaveURL('/');
});

test('short-view sheets leave room for the first swatch ring and retain vertical scrolling', async ({
  page,
  isMobile,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: isMobile ? 390 : 1280, height: isMobile ? 664 : 600 });
  await setup(page);
  // 60-F: the ceiling's first swatch is checked under the "Duvar ve tavan" sheet's Tavan chip.
  for (const title of ['Zemin', 'Duvar ve tavan', 'Kapı & pencere', 'Aydınlatma']) {
    await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
    await page.getByRole('menuitem', { name: title, exact: true }).click();
    const panel = page.getByRole('dialog', { name: title });
    if (title === 'Duvar ve tavan') await panel.getByRole('button', { name: 'Tavan', exact: true }).click();
    const scroller = panel.locator('div.overflow-y-auto');
    const padding = await scroller.evaluate((node) => ({
      top: parseFloat(getComputedStyle(node).paddingTop),
      bottom: parseFloat(getComputedStyle(node).paddingBottom),
    }));
    expect(padding.top).toBeGreaterThanOrEqual(4);
    expect(padding.bottom).toBeGreaterThanOrEqual(4);
    if (title === 'Zemin' || title === 'Duvar ve tavan') {
      const first = panel.getByRole('button', {
        name: title === 'Zemin' ? 'Açık meşe' : 'Sıcak beyaz',
      });
      const swatch = await first.boundingBox();
      const content = await scroller.boundingBox();
      expect(swatch).not.toBeNull();
      expect(content).not.toBeNull();
      expect(swatch!.y - content!.y).toBeGreaterThanOrEqual(2);
      expect(await scroller.evaluate((node) => node.scrollHeight)).toBeGreaterThan(
        await scroller.evaluate((node) => node.clientHeight),
      );
      await scroller.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      expect(await scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    }
    await panel.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  }
  await page.getByRole('button', { name: 'Ürün ekle' }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog' });
  await expect(catalog).toBeVisible();
  expect(
    await catalog
      .locator('div.overflow-y-auto')
      .evaluate((node) => parseFloat(getComputedStyle(node).paddingTop)),
  ).toBeGreaterThanOrEqual(4);
});
