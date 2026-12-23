import { expect, test, type Page } from '@playwright/test';
import { keepModuleEntries } from './moduleEntries';

/**
 * GENEL-08: an unconfirmed door/window survives a column or wall save and a 409, or goes away with a message, and "+ Ekle"
 * works again without a reload. `KAPI_SHOTS=<path prefix>` saves screenshots.
 */
test.beforeEach(keepModuleEntries);
test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 });
});
test.setTimeout(120_000);

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** Away from the middle of the room, where a new column goes: a column built into it would take the draft's place. */
const wall = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 2.1, z: 0.8, width: 2, depth: 0.1, rotationY: 0 };

async function setup(page: Page, room: object) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Draft Lock Test', email: `draft-lock-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', { headers, data: { name: 'Draft lock room', ceilingHeight: 2.7, width: 4.2, depth: 3.6 } });
  const { id: roomId } = (await created.json()) as { id: string };
  expect((await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data: room })).ok()).toBeTruthy();
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Draft lock design' } });
  const { id: designId } = (await design.json()) as { id: string };
  await page.context().addInitScript((token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })), accessToken);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  const saved = async () => {
    const { document } = (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as {
      document: { openings: unknown[]; structureOpenings?: unknown[]; structures?: { id: string; kind: string }[] };
    };
    return { openings: document.openings.length + (document.structureOpenings?.length ?? 0), structures: document.structures ?? [] };
  };
  const otherDevice = async (data: object) => expect((await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data })).ok()).toBeTruthy();
  return { saved, otherDevice };
}

async function openTab(page: Page, name: 'Kapı & pencere' | 'Kolon & duvar') {
  await page.getByRole('button', { name: 'Özelleştir' }).click();
  await page.getByRole('menuitem', { name }).click();
  return page.getByRole('dialog', { name });
}
const close = (page: Page) => page.getByRole('button', { name: 'Kapat', exact: true }).last().click();
const add = (page: Page) => page.getByRole('button', { name: '+ Ekle' });
const hint = (page: Page) => page.getByText('Duvarda sürükleyerek konumlandırın, sonra onaylayın.');
const removed = (page: Page) => page.getByRole('status').filter({ hasText: 'Onaylanmamış kapı veya pencere bulunduğu yere artık sığmadığı için kaldırıldı.' });
const shot = async (page: Page, name: string) => {
  if (process.env.KAPI_SHOTS) await page.screenshot({ path: `${process.env.KAPI_SHOTS}-${page.viewportSize()!.width}-${name}.png` });
};

/** A door draft: picked by a click on the back wall of this room, or put into the interior wall by the pick's own action. */
async function draftDoor(page: Page, isMobile: boolean, where: 'outer' | 'interior') {
  await openTab(page, 'Kapı & pencere');
  await add(page).click();
  await page.getByRole('button', { name: 'Duvar seç', exact: true }).click();
  await expect(async () => {
    if (where === 'interior') {
      await page.evaluate(async () => {
        const path = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/editor/editor.store.ts'));
        const { useEditorStore } = await import(/* @vite-ignore */ path!);
        const s = useEditorStore.getState();
        s.finishStructurePick(s.room.structures[0].id, 1);
      });
    } else if (isMobile) await page.touchscreen.tap(195, 250);
    else await page.mouse.click(735, 250);
    await expect(hint(page)).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 40_000 });
  await expect(add(page)).toBeDisabled();
  await close(page);
}
async function addColumn(page: Page) {
  const panel = await openTab(page, 'Kolon & duvar');
  await panel.getByRole('button', { name: 'Kolon ekle' }).click();
  await panel.getByRole('button', { name: 'Odaya ekle' }).click();
  return panel;
}

for (const where of ['outer', 'interior'] as const) {
  test(`a door draft in an ${where} wall survives a new column and a 409, then a new door can be added`, async ({ page, isMobile }) => {
    const { saved, otherDevice } = await setup(page, where === 'interior' ? { structures: [wall] } : {});
    await draftDoor(page, isMobile, where);
    let panel = await addColumn(page);
    await expect(panel.getByText('Kaydedildi.')).toBeVisible();
    await close(page);
    await openTab(page, 'Kapı & pencere');
    await shot(page, `${where}-after-column`);
    await expect(hint(page)).toBeVisible();
    expect(await saved()).toMatchObject({ openings: 0 });
    await close(page);

    // Another device changes the room: the next save answers 409 and the room is loaded again.
    await otherDevice({ ceilingHeight: 2.6 });
    panel = await addColumn(page);
    await expect(panel.getByRole('alert')).toBeVisible();
    await close(page);
    panel = await openTab(page, 'Kapı & pencere');
    await shot(page, `${where}-after-409`);
    await expect(hint(page)).toBeVisible();
    expect(await saved()).toMatchObject({ openings: 0 });

    // Undo and redo of a look given to the draft, then confirm; the next one can be added at once.
    const looks = panel.getByRole('button', { name: 'Antrasit', exact: true });
    await looks.click();
    await expect(looks).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Control+z');
    await expect(looks).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Control+Shift+z');
    await expect(looks).toHaveAttribute('aria-pressed', 'true');
    await panel.getByRole('button', { name: 'Onayla', exact: true }).click();
    await expect(hint(page)).toBeHidden();
    await expect(add(page)).toBeEnabled();
    await shot(page, `${where}-confirmed`);
    expect(await saved()).toMatchObject({ openings: 1 });
  });
}

test('removing the wall under a door draft removes it with a message and unlocks "+ Ekle"', async ({ page, isMobile }) => {
  const { saved } = await setup(page, { structures: [wall] });
  await draftDoor(page, isMobile, 'interior');
  const panel = await openTab(page, 'Kolon & duvar');
  await panel.getByRole('button', { name: 'Kaldır', exact: true }).click();
  await expect(panel.getByText('Kaldırıldı.')).toBeVisible();
  await shot(page, 'wall-removed');
  await expect.soft(removed(page)).toBeVisible();
  await close(page);
  await openTab(page, 'Kapı & pencere');
  await shot(page, 'wall-removed-openings');
  await expect(add(page)).toBeEnabled();
  await close(page);
  await draftDoor(page, isMobile, 'outer');
  expect(await saved()).toMatchObject({ openings: 0, structures: [] });
});

test('"Pencere ekle" on a wall leads to the door that waits for its confirmation', async ({ page, isMobile }) => {
  const { saved } = await setup(page, {});
  await draftDoor(page, isMobile, 'outer');
  await page.evaluate(async () => {
    const path = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/editor/editor.store.ts'));
    const { useEditorStore } = await import(/* @vite-ignore */ path!);
    useEditorStore.getState().selectShell({ kind: 'wall', index: 1 });
  });
  await page.getByRole('button', { name: 'Pencere ekle', exact: true }).click();
  await expect(hint(page)).toBeVisible();
  await expect(page.getByTestId('opening-card')).toHaveCount(1);
  await shot(page, 'second-add');
  await page.getByRole('button', { name: 'Onayla', exact: true }).click();
  await expect(add(page)).toBeEnabled();
  expect(await saved()).toMatchObject({ openings: 1 });
});

test('removing another door does not save the draft', async ({ page, isMobile }) => {
  const { saved } = await setup(page, {
    openings: [{ wallIndex: 1, type: 'DOOR', width: 0.9, height: 2, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' }],
  });
  await draftDoor(page, isMobile, 'outer');
  const panel = await openTab(page, 'Kapı & pencere');
  await panel.getByRole('button', { name: 'Kaldır', exact: true }).click();
  await expect(panel.getByTestId('opening-card')).toHaveCount(1);
  await expect(hint(page)).toBeVisible();
  expect(await saved()).toMatchObject({ openings: 0 });
});
