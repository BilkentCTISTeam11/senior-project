import { expect, test } from '@playwright/test';

const unique = () =>
  `capture-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}@test.local`;
test('web hides scan card; dev sample saves geometry, editor proxies, and settings withdraws consent', async ({
  page,
}, testInfo) => {
  // Chromium can omit streaming Request bodies from its network record. Inspect a clone
  // at the actual fetch boundary, before transmission, without consuming the sent body.
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (url.endsWith('/api/v1/rooms/capture') && method === 'POST') {
        const copy = input instanceof Request ? input.clone() : new Request(input, init);
        (window as typeof window & { captureSaveBody?: unknown }).captureSaveBody =
          await copy.json();
      }
      return originalFetch(input, init);
    };
  });
  await page.goto('http://localhost:8081/auth/register/user');
  await page.getByRole('textbox', { name: 'Full name' }).fill('Capture QA');
  await page.getByRole('textbox', { name: 'E-mail' }).fill(unique());
  await page.getByLabel('Password', { exact: true }).fill('password123');
  await page.getByRole('checkbox').first().click();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL('http://localhost:8081/');
  await page.goto('http://localhost:8081/rooms');
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page).toHaveURL('http://localhost:8081/rooms');
  await page.goto('http://localhost:8081/rooms/new');
  await expect(page.getByTestId('rooms-new-build')).toBeVisible();
  await expect(page.getByTestId('rooms-new-capture')).toHaveCount(0);
  await page.goto('http://localhost:8081/plans');
  await page.getByRole('button', { name: 'Select', exact: true }).first().click();
  await expect(page.getByText('Current plan').last()).toBeVisible();
  await page.goto('http://localhost:8081/rooms/capture');
  await expect(page.getByTestId('capture-sample')).toBeDisabled();
  await page.getByTestId('capture-consent').click();
  await page.getByTestId('capture-sample').click();
  await expect(page).toHaveURL(/\/rooms\/capture-review/);
  await expect(page.getByTestId('capture-counts')).toContainText('2 furniture items');
  await page.getByTestId('capture-object-1').click();
  await page.getByTestId('capture-object-visible').click();
  await page.getByTestId('capture-object-done').click();
  await page.getByTestId('capture-name').fill('Sample scanned room');
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/rooms/capture') && r.request().method() === 'POST',
  );
  await page.getByTestId('capture-save').click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const room = await response.json();
  expect(room.source).toBe('CAPTURE');
  expect(room.originClass).toBe('A');
  expect(room.document.capturedObjects[1]).toMatchObject({ visible: false, userCorrected: true });
  const submitted = await page.evaluate(
    () =>
      (
        window as typeof window & {
          captureSaveBody?: {
            capturedObjects: Record<string, unknown>[];
            openings: Record<string, unknown>[];
          };
        }
      ).captureSaveBody,
  );
  expect(submitted).toBeDefined();
  expect(Object.keys(submitted!).sort()).toEqual([
    'capturedObjects',
    'ceilingHeight',
    'consent',
    'consentVersion',
    'floorPolygon',
    'name',
    'openings',
  ]);
  for (const key of [
    'floors',
    'walls',
    'doors',
    'windows',
    'objects',
    'transform',
    'raw',
    'rawScan',
    'images',
    'pointCloud',
    'mesh',
    'usdz',
  ])
    expect(submitted).not.toHaveProperty(key);
  for (const geometry of [...submitted!.capturedObjects, ...submitted!.openings]) {
    for (const key of [
      'transform',
      'identifier',
      'parentIdentifier',
      'dimensions',
      'raw',
      'rawScan',
    ])
      expect(geometry).not.toHaveProperty(key);
  }
  await expect(page).toHaveURL(/\/editor\/[0-9a-f-]+/);
  const editor = page.frameLocator('iframe[title="3D room editor"]');
  await expect(editor.locator('canvas')).toBeVisible();
  // Inspect the editor's real store in Vite development mode; no production debug API is added.
  const frame = page.frames().find((f) => f.url().includes('/editor/') && f !== page.mainFrame())!;
  await expect
    .poll(async () =>
      frame.evaluate(async () => {
        // Reuse the exact module URL (including Vite's HMR timestamp) loaded by the editor.
        const modulePath = performance
          .getEntriesByType('resource')
          .map((entry) => entry.name)
          .find((url) => new URL(url).pathname === '/src/editor/editor.store.ts');
        if (!modulePath) return undefined;
        const { useEditorStore } = await import(/* @vite-ignore */ modulePath);
        return useEditorStore
          .getState()
          .room?.capturedObjects.filter((o: { visible: boolean }) => o.visible).length;
      }),
    )
    .toBe(1);
  // React Three Fiber already exports its live root registry. Inspect the actual
  // rendered scene, rather than relying solely on the room data in the editor store.
  await expect
    .poll(async () =>
      frame.evaluate(async () => {
        const modulePath = performance
          .getEntriesByType('resource')
          .map((entry) => entry.name)
          .find((url) => new URL(url).pathname.endsWith('/@react-three_fiber.js'));
        if (!modulePath) return undefined;
        const { _roots } = await import(/* @vite-ignore */ modulePath);
        const root = _roots.get(document.querySelector('canvas'));
        const group = root?.store.getState().scene.getObjectByName('captured-objects');
        return group?.children.map(
          (object: {
            name: string;
            isMesh?: boolean;
            geometry?: { type: string };
            material?: { opacity: number };
          }) => ({
            name: object.name,
            isMesh: object.isMesh,
            geometry: object.geometry?.type,
            opacity: object.material?.opacity,
          }),
        );
      }),
    )
    .toEqual([
      {
        name: `captured-object-${room.document.capturedObjects[0].id}`,
        isMesh: true,
        geometry: 'BoxGeometry',
        opacity: 0.4,
      },
    ]);
  await page.goto('http://localhost:8081/rooms');
  await expect(page.getByTestId(`room-row-${room.id}`)).toBeVisible();
  await page.getByTestId(`room-row-${room.id}`).getByRole('button', { name: 'Actions for Sample scanned room' }).click();
  await page.getByRole('button', { name: 'Scan summary', exact: true }).click();
  await expect(page).toHaveURL(`http://localhost:8081/rooms/${room.id}/scan-summary`);
  await expect(page.getByTestId('scan-summary')).toBeVisible();
  await expect(page.getByTestId('quick-preview')).toBeVisible();
  await expect(page.getByTestId('scan-summary-counts')).toHaveText('4 walls · 3 openings · 2 furniture items');
  await expect(page.getByTestId('scan-summary-object-0')).toHaveText('Sofa 1 · Visible');
  await expect(page.getByTestId('scan-summary-object-1')).toHaveText('Table 2 · Hidden');
  await expect(page.getByText('No scan hints or warnings.')).toBeVisible();
  await expect(page.getByText('These hints describe the original scan.')).toBeVisible();
  await expect(page.getByText('This summary shows the room as it is now, including editor changes.')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('scan-summary.png'), fullPage: true });
  await page.goto('http://localhost:8081/settings');
  await page.getByRole('button', { name: 'Room scan consent, Withdraw', exact: true }).click();
  await page.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Room scan consent, Withdraw', exact: true })).toHaveCount(0);
  await page.goto(`http://localhost:8081/rooms/${room.id}/scan-summary`);
  await expect(page.getByText('Hints need room scan consent.')).toBeVisible();
  await expect(page.getByText('Hints are only available on the phone that scanned this room.')).toHaveCount(0);
  await page.goto('http://localhost:8081/rooms/capture');
  await expect(page.getByTestId('capture-consent')).toBeVisible();
  await expect(page.getByTestId('capture-sample')).toBeDisabled();
});


test('guest scan-summary deep link redirects through the rooms gate', async ({ page }) => {
  await page.goto('http://localhost:8081/rooms/11111111-1111-4111-8111-111111111111/scan-summary');
  await expect(page).toHaveURL(/\/auth\/gate/);
  await expect(page.getByTestId('scan-summary')).toHaveCount(0);
});
