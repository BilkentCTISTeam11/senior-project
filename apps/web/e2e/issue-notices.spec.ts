import { expect, test, type Page } from '@playwright/test';

/**
 * Task 59: issue pills and item markers show for 8 s after an issue appears, then fade; a status button in the top bar
 * (red with a BLOCK, amber with warnings only) keeps the count and opens a non-modal issues panel. A manual save refused
 * with PLACEMENT_BLOCKED opens the panel too.
 */
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const evidence = (name: string) => `../../docs/tasks/59-evidence/${name}`;

/** Runs `fn` with the editor store, the issue freshness module and the r3f root. */
async function inPage<T, A = undefined>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(
        /* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!
      );
      const notices = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/issueFreshness.ts'))!);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const root = [...document.querySelectorAll('canvas')]
        .map((canvas) => _roots.get(canvas)?.store.getState())
        .find((state) => state?.scene);
      return new Function('store', 'notices', 'root', 'arg', fn)(useEditorStore, notices, root, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

const ready = (page: Page) => inPage<boolean>(page, 'return Boolean(root?.scene && store.getState().scene);');
const codes = (page: Page) => inPage<string[]>(page, 'return store.getState().validation.issues.map((i) => i.code).sort();');
/** The marker sets the 3D view draws (task 59 `visibleIssueIds`, the same inputs as `useVisibleIssueIds`). */
const markers = (page: Page) =>
  inPage<{ blocked: string[]; warned: string[] }>(
    page,
    `const s = store.getState();
     const r = notices.visibleIssueIds(s.validation.issues, notices.useIssueNoticeStore.getState().fresh, {
       panelOpen: s.sheet === 'issues', hoveredId: s.hoveredItemId, selectedId: s.selectedId, readOnly: s.readOnly });
     return { blocked: [...r.blocked].sort(), warned: [...r.warned].sort() };`,
  );
/** Moves an item without the placement snapping (a plain scene commit, like a drop the engine then validates). */
const place = (page: Page, id: string, x: number, z: number) =>
  inPage(
    page,
    `store.getState().commit((scene) => ({ ...scene, items: scene.items.map((i) =>
       i.id === arg.id ? { ...i, position: { ...i.position, x: arg.x, z: arg.z } } : i) }));`,
    { id, x, z },
  );

async function setup(page: Page) {
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Notices', email: `notices-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Notices room', ceilingHeight: 2.7, width: 4.2, depth: 3.6, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const { id: roomId } = (await room.json()) as { id: string };
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Notices design' } });
  expect(design.ok()).toBeTruthy();
  const { id: designId, version } = (await design.json()) as { id: string; version: number };
  const chair = await page.request.get('/api/v1/products/ince-ahsap-sandalye');
  expect(chair.ok()).toBeTruthy();
  const { id: chairId } = (await chair.json()) as { id: string };
  const chairAt = (id: string, x: number, z: number) => ({
    id, productId: chairId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
  });
  const save = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: { schemaVersion: 1, roomId, items: [chairAt('chair-1', 1, 1), chairAt('chair-2', 3, 2.5), chairAt('chair-3', 3, 1)] },
    },
  });
  expect(save.ok()).toBeTruthy();
  await page.goto('/');
  await page.evaluate(
    (token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })),
    accessToken,
  );
  await page.goto(`/editor/${designId}`);
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect.poll(() => ready(page), { timeout: 20_000 }).toBe(true);
  return { chairId };
}

test('issue pills fade after 8 s; the status button and panel keep the issues; a blocked save opens the panel', async ({ page }) => {
  test.setTimeout(120_000);
  const project = test.info().project.name;
  await setup(page);
  // Keep the mouse off the pill stack so it does not pause the timer.
  await page.mouse.move(5, page.viewportSize()!.height - 5);
  const button = page.getByTestId('issues-button');
  const pills = page.getByTestId('issue-pill');
  await expect.poll(() => codes(page)).toEqual([]);
  await expect(button).toBeHidden();

  // A BLOCK (half outside the room) and a WARNING (two chairs on one spot): two fresh pills.
  await place(page, 'chair-1', 0.05, 1);
  await place(page, 'chair-3', 3, 2.5);
  await expect.poll(() => codes(page)).toEqual(['ITEM_OVERLAP', 'ROOM_BOUNDARY']);
  await expect(pills).toHaveCount(2);
  await expect(pills.first()).toHaveAttribute('data-severity', 'BLOCK');
  expect(await markers(page)).toEqual({ blocked: ['chair-1'], warned: ['chair-2', 'chair-3'] });
  await expect(button).toHaveAttribute('data-tone', 'danger');
  await expect(button).toHaveAccessibleName('1 hata, 1 uyarı');
  await expect(page.getByTestId('issues-badge')).toHaveText('2');
  await page.screenshot({ path: evidence(`pills-${project}.png`) });

  // Gone within 10 s, markers too; the button stays.
  await expect(pills).toHaveCount(0, { timeout: 10_000 });
  expect(await markers(page)).toEqual({ blocked: [], warned: [] });
  await expect(button).toBeVisible();

  // Placement: desktop right of Kaydet; phone in the top bar, Kaydet and Özet icon-only.
  const save = page.getByTestId('save-button');
  const saveBox = (await save.boundingBox())!;
  const buttonBox = (await button.boundingBox())!;
  expect(buttonBox.x).toBeGreaterThanOrEqual(saveBox.x + saveBox.width);
  expect(Math.abs(buttonBox.y + buttonBox.height / 2 - (saveBox.y + saveBox.height / 2))).toBeLessThan(2);
  if (project === 'mobile') {
    await expect(save).toHaveAccessibleName('Kaydet');
    expect(saveBox.width).toBeLessThanOrEqual(48);
    await expect(page.getByTestId('save-dirty-dot')).toBeVisible();
    await expect(page.getByTestId('summary-button')).toHaveAccessibleName('Özet');
    expect((await page.getByTestId('summary-button').boundingBox())!.width).toBeLessThanOrEqual(40);
  }
  await expect(page.getByTestId('running-total')).toHaveAccessibleName(/^Genel toplam: /);
  await page.screenshot({ path: evidence(`button-danger-${project}.png`) });

  // The panel lists both issues (errors first) and brings every marker back.
  await button.click();
  const panel = page.getByRole('dialog', { name: 'Sorunlar' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Sorunlar' })).toBeFocused();
  const entries = panel.getByTestId('issue-entry');
  await expect(entries).toHaveCount(2);
  await expect(entries.nth(0)).toHaveAttribute('data-code', 'ROOM_BOUNDARY');
  await expect(entries.nth(1)).toHaveAttribute('data-code', 'ITEM_OVERLAP');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(await markers(page)).toEqual({ blocked: ['chair-1'], warned: ['chair-2', 'chair-3'] });

  // An entry tap selects its first item; the panel stays open and focus stays in it.
  await entries.nth(1).click();
  await expect.poll(() => inPage<string | null>(page, 'return store.getState().selectedId;')).toBe('chair-2');
  await expect(panel).toBeVisible();
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  await page.screenshot({ path: evidence(`panel-open-${project}.png`) });

  // A manual save with the BLOCK: the server refuses it, the error shows and the panel opens.
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await save.click();
  await expect(panel).toBeVisible();
  await expect(page.getByText(/^Kaydedilemedi:/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  // Owner test 2026-11-10: the save-failed banner fades after 8 s; the red button keeps the error reachable.
  await expect(page.getByText(/^Kaydedilemedi:/)).toBeHidden({ timeout: 12_000 });
  await expect(button).toHaveAttribute('data-tone', 'danger');

  // Fix the BLOCK: amber. Fix the overlap: no button.
  await place(page, 'chair-1', 1, 1);
  await expect(button).toHaveAttribute('data-tone', 'warning');
  await expect(button).toHaveAccessibleName('1 uyarı');
  await expect(pills).toHaveCount(0);
  await page.screenshot({ path: evidence(`button-warning-${project}.png`) });
  await place(page, 'chair-3', 3, 1);
  await expect(button).toBeHidden();
});

test('phone top bar at 360 px: a long total never overlaps the status button', async ({ page }) => {
  test.skip(test.info().project.name !== 'mobile', 'phone layout');
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 360, height: 780 });
  const { chairId } = await setup(page);
  // A long running total (a price edited in the store only) and a warning to show the button.
  await inPage(
    page,
    `const s = store.getState(); store.setState({ products: { ...s.products, [arg]: { ...s.products[arg], price: 98765432.1 } } });`,
    chairId,
  );
  await place(page, 'chair-3', 3, 2.5);
  const button = page.getByTestId('issues-button');
  await expect(button).toBeVisible();
  const total = page.getByTestId('running-total');
  await expect(total).toHaveAccessibleName(/^Genel toplam: /);
  const b = (await button.boundingBox())!;
  // The whole right group (total + Özet) starts right of the status button.
  const group = (await total.locator('xpath=..').boundingBox())!;
  expect(group.x).toBeGreaterThanOrEqual(b.x + b.width);
  expect(group.x + group.width).toBeLessThanOrEqual(360);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.screenshot({ path: evidence('topbar-360-mobile.png'), clip: { x: 0, y: 0, width: 360, height: 80 } });
});
