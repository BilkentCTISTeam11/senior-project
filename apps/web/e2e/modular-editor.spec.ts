import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { loginWithRetry, skipOrFail, tokenOrThrow } from './modularAuth';
import { ensureSystem, SLUG, USER_EMAIL, USER_PASSWORD } from './modularSystem';
import { keepModuleEntries } from './moduleEntries';

/**
 * MOD-3b (docs/tasks/catalog/MOD-3-configurator.md rev 2, §3.1-§3.5, §4a): modular sofa groups in the editor, end to end.
 * Needs the fixture of `e2e/fixtures/modular-bagley.sql` and an API started with MODULAR_ENABLED=true (see
 * modular-configurator.spec.ts). Run with E2E_REQUIRE_MODULAR=1 so a missing fixture fails instead of skipping.
 *
 * Assertions use roles, labels, texts and test ids. The 3D viewport cannot be driven from the DOM, so the few things that live
 * only on the canvas (picking a member, reading the group's pose) go through the editor store, the same read helper the other
 * editor specs use; no WebGL pixels are ever compared.
 */
const FLAG_OFF = process.env.E2E_MODULAR_OFF === '1';
test.describe.configure({ mode: 'serial' });
test.beforeEach(keepModuleEntries);

type Snapshot = {
  loaded: boolean;
  items: { id: string; compositionId: string | null; x: number; z: number; rotationY: number }[];
  compositions: { id: string; modules: number }[];
  selectedId: string | null;
  selectedCompositionId: string | null;
  sheet: string | null;
};

/** The store's scene as plain data (the editor has no DOM for what the canvas draws). */
function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
    const s = useEditorStore.getState();
    const items = (s.scene?.items ?? []) as { id: string; compositionId?: string; position: { x: number; z: number }; rotationY: number }[];
    const compositions = (s.scene?.compositions ?? []) as { id: string; modules: unknown[] }[];
    return {
      loaded: !!s.scene,
      items: items.map((i) => ({ id: i.id, compositionId: i.compositionId ?? null, x: i.position.x, z: i.position.z, rotationY: i.rotationY })),
      compositions: compositions.map((c) => ({ id: c.id, modules: c.modules.length })),
      selectedId: s.selectedId ?? null,
      selectedCompositionId: s.selectedCompositionId ?? null,
      sheet: s.sheet ?? null,
    };
  });
}

/** What a tap on a member in the viewport does (the canvas cannot be clicked from the DOM). */
async function selectItem(page: Page, id: string) {
  await page.evaluate(async (target) => {
    const resources = performance.getEntriesByType('resource').map((e) => e.name);
    const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
    useEditorStore.getState().select(target);
  }, id);
}

const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const price = (page: Page) => page.getByTestId('running-total');

async function signIn(page: Page, token: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: value }, version: 0 })), token);
}

async function openEditor(page: Page, designId: string, query = '') {
  await page.goto(`/editor/${designId}${query}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await expect.poll(async () => (await snapshot(page)).loaded).toBe(true);
}

/** Catalogue -> search the Dove armless chair -> its card (a module product opens the "modular-choice" dialog). */
async function openChoice(page: Page) {
  await page.getByRole('button', { name: 'Ürün ekle', exact: true }).click();
  const catalog = page.getByRole('dialog', { name: 'Katalog', exact: true });
  await catalog.getByRole('searchbox').fill('Cfg Armless Chair, Dove');
  await catalog.getByRole('button', { name: /E2E Cfg Armless Chair, Dove/ }).first().click();
  await expect(page.getByTestId('modular-choice')).toBeVisible();
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000);
  const user = await loginWithRetry(request, USER_EMAIL, USER_PASSWORD);
  if (!user.ok) return skipOrFail('modular fixture missing: run apps/web/e2e/fixtures/modular-bagley.sql on the e2e database');
  if (!FLAG_OFF) await ensureSystem(request);
});

test.describe('flag on', () => {
  test.skip(FLAG_OFF, 'needs an API started with MODULAR_ENABLED=true');
  // The free plan allows one room, and both projects share the user: every test removes its own room and design again.
  let created: { designId?: string; roomId?: string } = {};
  let userToken = '';
  const authHeaders = () => ({ authorization: `Bearer ${userToken}` });

  async function makeDesign(request: APIRequestContext, lane: string): Promise<string> {
    userToken = await tokenOrThrow(request, USER_EMAIL, USER_PASSWORD);
    const room = await request.post('/api/v1/rooms/rect', { headers: authHeaders(), data: { name: `E2E Editor ${lane}`, width: 8, depth: 8, ceilingHeight: 2.7 } });
    expect(room.status()).toBe(201);
    created.roomId = ((await room.json()) as { id: string }).id;
    const design = await request.post('/api/v1/designs', { headers: authHeaders(), data: { roomId: created.roomId, name: `E2E editor tasarım ${lane}` } });
    expect(design.status()).toBe(201);
    created.designId = ((await design.json()) as { id: string }).id;
    return created.designId;
  }

  test.afterEach(async ({ request }) => {
    if (userToken) {
      if (created.designId) await request.delete(`/api/v1/designs/${created.designId}`, { headers: authHeaders() });
      if (created.roomId) await request.delete(`/api/v1/rooms/${created.roomId}`, { headers: authHeaders() });
    }
    created = {};
  });

  test('catalogue -> configurator sheet -> place L sağ -> nudge, rotate, save, reload -> reconfigure -> remove module -> Dağıt -> undo', async ({ page, request }, info) => {
    const designId = await makeDesign(request, info.project.name);
    await signIn(page, userToken);
    await openEditor(page, designId);
    expect((await snapshot(page)).compositions).toHaveLength(0);

    await test.step('catalogue: a module product asks single or configure', async () => {
      await openChoice(page);
      await expect(page.getByTestId('choice-single')).toBeVisible();
      await page.getByTestId('configure-product').click();
    });

    await test.step('the sheet opens and the editor viewport is unmounted', async () => {
      const sheet = page.getByTestId('modular-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet).toHaveAttribute('data-mode', 'new');
      await expect(page.getByTestId('modular-configurator')).toBeVisible();
      // Only the configurator's own canvas holds WebGL: it is the single canvas on the page and it lives inside the sheet.
      await expect(page.locator('canvas')).toHaveCount(1);
      await expect(sheet.locator('canvas')).toHaveCount(1);
      expect(await noHorizontalScroll(page)).toBe(true);
    });

    await test.step('L sağ preset, then Odaya yerleştir', async () => {
      await page.getByTestId('preset-l-right').click();
      await expect(page.getByTestId('module-count')).toHaveText('toplam 3 modül');
      await expect(page.getByTestId('total')).toContainText(/137\.?450/);
      await page.getByTestId('place').click();
      await expect(page.getByTestId('modular-sheet')).toHaveCount(0);
      // The editor viewport is back: one canvas again, now outside any sheet.
      await expect(page.locator('canvas')).toHaveCount(1);
    });

    let anchor: Snapshot['items'][number];
    await test.step('the group is placed: one composition, three members, the total follows', async () => {
      await expect.poll(async () => (await snapshot(page)).compositions.length).toBe(1);
      const snap = await snapshot(page);
      expect(snap.compositions[0]!.modules).toBe(3);
      expect(snap.items.filter((i) => i.compositionId === snap.compositions[0]!.id)).toHaveLength(3);
      await expect(price(page)).toContainText(/137\.?450/);
      anchor = snap.items[0]!;
      await selectItem(page, anchor.id);
      await expect(page.getByRole('button', { name: 'Yeniden yapılandır', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Dağıt', exact: true })).toBeVisible();
      expect(await noHorizontalScroll(page)).toBe(true);
    });

    await test.step('arrow-key nudge moves the whole group by 5 cm, then Döndür +15°', async () => {
      const before = await snapshot(page);
      await page.keyboard.press('ArrowRight');
      await expect.poll(async () => (await snapshot(page)).items.find((i) => i.id === anchor.id)!.x).toBeCloseTo(before.items.find((i) => i.id === anchor.id)!.x + 0.05, 2);
      const nudged = await snapshot(page);
      // Every member moved by the same amount (the group stays rigid).
      for (const item of nudged.items) {
        const was = before.items.find((i) => i.id === item.id)!;
        expect(item.x - was.x).toBeCloseTo(0.05, 2);
        expect(item.z - was.z).toBeCloseTo(0, 2);
      }
      await page.getByRole('button', { name: 'Döndür +15°', exact: true }).click();
      await expect.poll(async () => Math.abs((await snapshot(page)).items.find((i) => i.id === anchor.id)!.rotationY - nudged.items.find((i) => i.id === anchor.id)!.rotationY)).toBeGreaterThan(0.2);
    });

    const savedPose = await test.step('save, reload: the group is still there', async () => {
      const pose = (await snapshot(page)).items.map((i) => ({ id: i.id, x: i.x, z: i.z }));
      await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
      await expect(page.locator('#editor-save-status')).toContainText('Kaydedildi', { timeout: 15_000 });
      await page.reload();
      await expect(page.getByTestId('editor')).toBeVisible();
      await expect.poll(async () => (await snapshot(page)).compositions.length).toBe(1);
      const after = await snapshot(page);
      expect(after.items).toHaveLength(3);
      for (const p of pose) {
        const item = after.items.find((i) => i.id === p.id)!;
        expect(item.x).toBeCloseTo(p.x, 3);
        expect(item.z).toBeCloseTo(p.z, 3);
      }
      await expect(price(page)).toContainText(/137\.?450/);
      return pose;
    });
    expect(savedPose).toHaveLength(3);

    await test.step('Yeniden yapılandır: add a module, then Uygula', async () => {
      const beforeIds = (await snapshot(page)).items.map((i) => i.id);
      await selectItem(page, anchor.id);
      await page.getByRole('button', { name: 'Yeniden yapılandır', exact: true }).click();
      await expect(page.getByTestId('modular-sheet')).toHaveAttribute('data-mode', 'reconfigure');
      await expect(page.getByTestId('module-count')).toHaveText('toplam 3 modül');
      await page.getByTestId('add-start').click();
      const picker = page.getByRole('dialog', { name: 'Eklenecek modül' });
      await picker.getByTestId('candidate-armless-chair').click();
      await expect(page.getByTestId('module-count')).toHaveText('toplam 4 modül');
      await expect(page.getByTestId('place')).toHaveText('Uygula');
      await page.getByTestId('place').click();
      await expect(page.getByTestId('modular-sheet')).toHaveCount(0);
      await expect.poll(async () => (await snapshot(page)).items.length).toBe(4);
      await expect(price(page)).toContainText(/186\.?900/);
      // MOD-00 §4.2: a module survives (keeps its item id) only at the same chain position with the same key, and a module added
      // at the left end shifts the others, so only the first position is guaranteed to keep its id.
      const ids = (await snapshot(page)).items.map((i) => i.id);
      expect(ids.filter((id) => beforeIds.includes(id)).length).toBeGreaterThanOrEqual(1);
    });

    await test.step('select a member, Kaldır, Modülü çıkar', async () => {
      const members = (await snapshot(page)).items;
      const victim = members.find((i) => i.id !== anchor.id)!;
      await selectItem(page, victim.id);
      await page.getByRole('button', { name: 'Kaldır', exact: true }).click();
      await expect(page.getByTestId('remove-group')).toBeVisible();
      await page.getByTestId('remove-module').click();
      await expect.poll(async () => (await snapshot(page)).items.length).toBe(3);
      expect((await snapshot(page)).compositions).toHaveLength(1);
      expect((await snapshot(page)).items.some((i) => i.id === victim.id)).toBe(false);
    });

    await test.step('Dağıt: the members become loose items', async () => {
      const keep = (await snapshot(page)).items[0]!;
      await selectItem(page, keep.id);
      await page.getByRole('button', { name: 'Dağıt', exact: true }).click();
      await expect.poll(async () => (await snapshot(page)).compositions.length).toBe(0);
      const loose = await snapshot(page);
      expect(loose.items).toHaveLength(3);
      expect(loose.items.every((i) => i.compositionId === null)).toBe(true);
      await expect(page.getByRole('button', { name: 'Yeniden yapılandır', exact: true })).toHaveCount(0);
    });

    await test.step('undo: the group is back', async () => {
      await page.getByRole('button', { name: 'Geri al', exact: true }).click();
      await expect.poll(async () => (await snapshot(page)).compositions.length).toBe(1);
      const back = await snapshot(page);
      expect(back.items.filter((i) => i.compositionId === back.compositions[0]!.id)).toHaveLength(3);
      expect(await noHorizontalScroll(page)).toBe(true);
    });
  });

  /** /configure/<slug> -> L sağ -> Odaya yerleştir -> /rooms -> the design -> the editor with `?place=&compose=`. */
  async function handOff(page: Page, designId: string) {
    await signIn(page, userToken);
    await page.goto(`/configure/${SLUG}`);
    await expect(page.getByTestId('modular-configurator')).toBeVisible();
    await page.getByTestId('preset-l-right').click();
    await expect(page.getByTestId('total')).toContainText(/137\.?450/);
    await page.getByTestId('place').click();
    await page.waitForURL(/\/rooms\?/);
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.locator(`a[href^="/editor/${designId}"]`).click();
    await page.waitForURL(new RegExp(`/editor/${designId}`));
    await expect(page.getByTestId('modular-sheet')).toBeVisible();
  }

  test('/configure -> Odaya yerleştir -> /rooms -> choose design opens the sheet prefilled and never adds the group', async ({ page, request }, info) => {
    const designId = await makeDesign(request, info.project.name);
    await handOff(page, designId);

    const sheet = page.getByTestId('modular-sheet');
    await expect(sheet).toHaveAttribute('data-mode', 'new');
    // Prefilled with the L sağ draft from the link, not the first preset.
    await expect(page.getByTestId('module-count')).toHaveText('toplam 3 modül');
    await expect(page.getByTestId('total')).toContainText(/137\.?450/);
    // The intent is consumed: the URL no longer carries compose.
    await expect.poll(() => new URL(page.url()).searchParams.has('compose')).toBe(false);
    // The link itself places no group.
    await expect.poll(async () => (await snapshot(page)).loaded).toBe(true);
    const snap = await snapshot(page);
    expect(snap.compositions).toHaveLength(0);
    expect(snap.items.filter((i) => i.compositionId !== null)).toHaveLength(0);

    // The user, not the link, places it.
    await page.getByTestId('place').click();
    await expect(sheet).toHaveCount(0);
    await expect.poll(async () => (await snapshot(page)).compositions.length).toBe(1);
  });

  // MOD-3 §3.4: the `?place=<product>&compose=<draft>` handoff only opens the prefilled sheet; nothing is added
  // (usePlaceProduct.ts skips `place` when `compose` is present).
  test('the compose handoff adds no loose product next to the sheet', async ({ page, request }, info) => {
    const designId = await makeDesign(request, info.project.name);
    await handOff(page, designId);
    await expect.poll(async () => (await snapshot(page)).loaded).toBe(true);
    expect((await snapshot(page)).items).toHaveLength(0);
  });

  test('Ctrl/Cmd+D on a member is refused: a notice, the item count is unchanged', async ({ page, request }, info) => {
    const designId = await makeDesign(request, info.project.name);
    await signIn(page, userToken);
    await openEditor(page, designId);
    await openChoice(page);
    await page.getByTestId('configure-product').click();
    await page.getByTestId('place').click();
    await expect(page.getByTestId('modular-sheet')).toHaveCount(0);
    await expect.poll(async () => (await snapshot(page)).compositions.length).toBe(1);
    const before = await snapshot(page);
    await selectItem(page, before.items[0]!.id);
    await expect(page.getByRole('button', { name: 'Dağıt', exact: true })).toBeVisible();
    await page.keyboard.press('ControlOutOrMeta+d'.replace('ControlOutOrMeta', process.platform === 'darwin' ? 'Meta' : 'Control'));
    await expect(page.getByText('Grubu yapılandır', { exact: true })).toBeVisible();
    const after = await snapshot(page);
    expect(after.items).toHaveLength(before.items.length);
    expect(after.compositions).toHaveLength(1);
  });

  test('a design that already holds a saved group takes a second group: place, save, reload', async ({ page, request }, info) => {
    const designId = await makeDesign(request, info.project.name);
    await signIn(page, userToken);
    await openEditor(page, designId);
    const placeGroup = async () => {
      await openChoice(page);
      await page.getByTestId('configure-product').click();
      await page.getByTestId('place').click();
      await expect(page.getByTestId('modular-sheet')).toHaveCount(0);
    };
    const save = async () => {
      await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
      await expect(page.locator('#editor-save-status')).toContainText('Kaydedildi', { timeout: 15_000 });
    };
    await placeGroup();
    await expect.poll(async () => (await snapshot(page)).compositions.length).toBe(1);
    await save();
    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect.poll(async () => (await snapshot(page)).compositions.length).toBe(1);

    await placeGroup();
    await expect.poll(async () => (await snapshot(page)).compositions.length).toBe(2);
    await save();
    await page.reload();
    await expect(page.getByTestId('editor')).toBeVisible();
    await expect.poll(async () => (await snapshot(page)).compositions.length).toBe(2);
    const after = await snapshot(page);
    expect(after.items.every((i) => i.compositionId !== null)).toBe(true);
    expect(after.items.length).toBeGreaterThanOrEqual(2);
  });

  test('Escape with a dirty draft asks before discarding; a clean draft closes at once', async ({ page, request }, info) => {
    const designId = await makeDesign(request, info.project.name);
    await signIn(page, userToken);
    await openEditor(page, designId);

    // Clean: Escape closes without a question.
    await openChoice(page);
    await page.getByTestId('configure-product').click();
    await expect(page.getByTestId('modular-sheet')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('modular-sheet')).toHaveCount(0);
    await expect(page.getByTestId('modular-discard')).toHaveCount(0);

    // Dirty: a module added (an edit with undo history; picking a preset alone is not one), then Escape.
    await page.getByRole('button', { name: 'Ürün ekle', exact: true }).click();
    const catalog = page.getByRole('dialog', { name: 'Katalog', exact: true });
    await catalog.getByRole('searchbox').fill('Cfg Armless Chair, Dove');
    await catalog.getByRole('button', { name: /E2E Cfg Armless Chair, Dove/ }).first().click();
    await page.getByTestId('configure-product').click();
    await page.getByTestId('preset-l-right').click();
    await page.getByTestId('add-start').click();
    await page.getByRole('dialog', { name: 'Eklenecek modül' }).getByTestId('candidate-armless-chair').click();
    await expect(page.getByTestId('module-count')).toHaveText('toplam 4 modül');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('modular-discard')).toBeVisible();
    await page.getByTestId('modular-discard-cancel').click();
    await expect(page.getByTestId('modular-discard')).toHaveCount(0);
    await expect(page.getByTestId('modular-sheet')).toBeVisible();
    await page.getByTestId('modular-sheet-close').click();
    await expect(page.getByTestId('modular-discard')).toBeVisible();
    await page.getByTestId('modular-discard-confirm').click();
    await expect(page.getByTestId('modular-sheet')).toHaveCount(0);
    expect((await snapshot(page)).compositions).toHaveLength(0);
  });
});
