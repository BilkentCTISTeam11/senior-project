/* eslint-disable @typescript-eslint/no-explicit-any -- evidence probe: loose store access inside page.evaluate */
/**
 * CV2-20 20d evidence: the beam control in the selection toolbar and the beam / optic / colour chips in the Lighting sheet of a default
 * spot (a product with a light spec), desktop and iPhone-profile WebKit, plus the legacy rules (nothing is written before an edit; the
 * oval lens and wall washer are not offered while the render cannot draw them). Runs only through `apps/api/test/run-cv220-baseline.cjs`
 * with `CV220_SPEC=cv220-20d.spec.ts` (scratch database, API 3101, web 5274). Screenshots go to CV220_EVIDENCE_DIR.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const model = (name: string) => fileURLToPath(new URL(`../../../seed/assets/models/${name}`, import.meta.url));
const EVIDENCE_DIR = process.env.CV220_EVIDENCE_DIR ?? '/tmp';

test.beforeEach(({ page }) => {
  test.skip(process.env.CV220_REVIEWED !== '1', 'Run only with the reviewed runner (apps/api/test/run-cv220-baseline.cjs)');
  return page.route('**/cv216c2-assets/**', (route) =>
    route.fulfill({
      path: model(route.request().url().includes('spot') ? 'spot-recessed.glb' : 'nightstand.glb'),
      contentType: 'model/gltf-binary',
    }),
  );
});

async function freshUser(page: Page) {
  const email = `cv220d-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@test.local`;
  const response = await page.request.post('/api/v1/auth/register', {
    data: { name: 'CV220 20d', email, password: 'password123', privacyConsent: true },
  });
  expect(response.ok()).toBeTruthy();
  const { accessToken } = (await response.json()) as { accessToken: string };
  await page.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await page.goto('/');
  await page.evaluate((token) => {
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    localStorage.setItem('i18nextLng', 'tr');
    sessionStorage.setItem('keyif.rooms.onboardingDismissed', 'true');
  }, accessToken);
  return { Authorization: `Bearer ${accessToken}` };
}

async function hookStore(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const path = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/editor/editor.store.ts'));
          if (!path) return false;
          const { useEditorStore } = await import(/* @vite-ignore */ path);
          (window as any).__store = useEditorStore;
          return !!useEditorStore.getState().scene;
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
}

test('20d: toolbar beam control and Lighting sheet chips on a default spot', async ({ page }, info) => {
  test.setTimeout(240_000);
  const headers = await freshUser(page);
  const room = (await (await page.request.post('/api/v1/rooms/rect', { headers, data: { name: 'CV220 20d', width: 6, depth: 5, ceilingHeight: 2.7 } })).json()) as { id: string };
  const design = (await (await page.request.post('/api/v1/designs', { headers, data: { roomId: room.id, name: 'CV220 20d' } })).json()) as { id: string };
  await page.goto(`/editor/${design.id}?newRoom=1`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await hookStore(page);
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().scene.items.length), { timeout: 30_000 }).toBeGreaterThan(5);
  await page.waitForTimeout(2500);

  const fixtures = () => page.evaluate(() => (window as any).__store.getState().scene.lighting.fixtures as Record<string, unknown>[]);
  // Legacy rule: a new room's default spots carry no beam and no optic, and the UI never writes before an edit.
  for (const entry of await fixtures()) expect('beam' in entry || 'optic' in entry).toBe(false);

  const firstId = await page.evaluate(() => (window as any).__store.getState().scene.items[0].id as string);
  await page.evaluate((id) => (window as any).__store.getState().select(id), firstId);
  const beam = page.getByRole('combobox', { name: 'Işın açısı (derece)' });
  await expect(beam).toBeVisible();
  await expect(beam).toHaveValue('100');
  expect(await beam.locator('option').allTextContents()).toEqual(['Dar 24°', '36°', 'Orta 60°', 'Geniş 100°']);
  for (const entry of await fixtures()) expect('beam' in entry).toBe(false);
  await page.screenshot({ path: join(EVIDENCE_DIR, `20d-${info.project.name}-toolbar.png`) });

  await beam.selectOption('36');
  await expect.poll(async () => (await fixtures()).filter((f) => f.beam === 36).length).toBe(1);
  const changed = (await fixtures()).find((f) => f.itemId === firstId)!;
  expect(changed).toMatchObject({ beam: 36, colorTemp: 3000 });
  expect('angle' in changed).toBe(false);
  expect((await fixtures()).filter((f) => 'beam' in f)).toHaveLength(1);

  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Aydınlatma', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Aydınlatma' });
  await expect(panel).toBeVisible();
  const section = panel.locator('section').filter({ has: page.getByRole('group', { name: /Işın açısı/ }) }).first();
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole('group', { name: /Işın açısı/ }).getByRole('button')).toHaveCount(4);
  await expect(section.getByRole('group', { name: /Optik/ }).getByRole('button')).toHaveText(['Yok', 'Opal / yumuşak', 'Yayıcı lens', 'Petek']);
  await expect(section.getByRole('group', { name: /Renk sıcaklığı/ }).getByRole('button')).toHaveText(['Sahneye göre', 'Sıcak 2700 K', '3000 K', 'Nötr 4000 K', 'Soğuk 6500 K']);
  await expect(panel.getByRole('button', { name: /Oval lens|Duvar yıkayıcı/ })).toHaveCount(0);
  await section.getByRole('button', { name: 'Petek' }).click();
  await expect.poll(async () => (await fixtures()).filter((f) => f.optic === 'HONEYCOMB').length).toBe(1);
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(EVIDENCE_DIR, `20d-${info.project.name}-lighting-sheet.png`) });
});
