import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect as baseExpect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

/**
 * GENEL-15: one design open on two devices of the same account: a desktop (1280 px) and a phone (390 px), each a browser context of its own.
 * Needs the running dev stack and the seeded database. CONFLICT_SHOTS=<dir> writes pictures.
 */
/** Two 3D pages in software rendering: on a busy machine a page can stand still for several seconds. */
const expect = baseExpect.configure({ timeout: 30_000 });
const shots = process.env.CONFLICT_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const shot = async (page: Page, name: string) => {
  if (shots) await page.waitForTimeout(2500); // a design that was just opened is drawn by then
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' });
};
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test.skip(({ isMobile }) => isMobile, 'opens its own two devices: once is enough');
test.setTimeout(240_000);
// The devices of a test are 3D pages of one shared browser: left open they would add up.
test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close();
});

interface Item { id: string; productId: string; position: { x: number; y: number; z: number }; rotationY: number }
interface Saved { id: string; name: string; version: number; scene: { items: Item[] } }

async function inPage<T, A = undefined>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/editor/editor.store.ts'))!;
      const { useEditorStore } = await import(/* @vite-ignore */ url);
      return new Function('store', 'arg', fn)(useEditorStore, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

/** An account with one design of two chairs, in a template room or a hand-drawn one. */
async function account(browser: Browser, kind: 'template' | 'drawn') {
  const api = (await browser.newContext()).request;
  const base = test.info().project.use.baseURL!;
  const registration = await api.post(`${base}/api/v1/auth/register`, {
    data: { name: 'Çakışma', email: `conflict-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken: token } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${token}` };
  const call = async <T>(method: string, path: string, data?: unknown): Promise<T> => {
    const answer = await api.fetch(`${base}/api/v1${path}`, { method, headers, data });
    expect(answer.ok(), `${method} ${path}: ${await answer.text()}`).toBeTruthy();
    return (await answer.json()) as T;
  };
  const room = kind === 'template'
    ? await call<{ id: string }>('POST', '/rooms/from-template', { templateKey: 'home-office', name: 'Şablon oda' })
    : await call<{ id: string }>('POST', '/rooms/polygon', {
        name: 'Çizilmiş oda', ceilingHeight: 2.7, floorPolygon: [[0, 0], [5, 0], [5, 2.6], [3.2, 2.6], [3.2, 4.4], [0, 4.4]],
        openings: [{ wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.5, swing: 'NONE' }],
      });
  const chair = await call<{ id: string }>('GET', '/products/ince-ahsap-sandalye');
  const created = await call<Saved>('POST', '/designs', { roomId: room.id, name: 'Salon' });
  const at = (id: string, x: number, z: number) =>
    ({ id, productId: chair.id, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' });
  await call('PUT', `/designs/${created.id}`, { baseVersion: created.version, scene: { schemaVersion: 1, roomId: room.id, items: [at('chair-1', 1.1, 1.1), at('chair-2', 2.2, 1.1)] } });
  return { token, call, roomId: room.id, designId: created.id };
}
type Account = Awaited<ReturnType<typeof account>>;
const saved = (a: Account, id = a.designId) => a.call<Saved>('GET', `/designs/${id}`);
const chair = (d: Pick<Saved, 'scene'>, id = 'chair-1') => d.scene.items.find((i) => i.id === id)!;

async function device(browser: Browser, a: Account, options: typeof DESKTOP | typeof PHONE, designId = a.designId) {
  const context: BrowserContext = await browser.newContext({ ...options, locale: 'tr-TR', baseURL: test.info().project.use.baseURL });
  await context.addInitScript((token) => {
    performance.setResourceTimingBufferSize(10_000);
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, a.token);
  const page = await context.newPage();
  const puts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'PUT' && r.url().includes('/designs/')) puts.push(r.url()); });
  await page.goto(`/editor/${designId}`);
  await ready(page, designId);
  return { page, puts };
}
const ready = async (page: Page, designId: string) => {
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => inPage<string | null>(page, 'return store.getState().scene && store.getState().designId'), { timeout: 30_000 }).toBe(designId);
};
const move = (page: Page, x: number, z = 1.1, id = 'chair-1') =>
  inPage<void, { x: number; z: number; id: string }>(page, 'store.getState().moveItem(arg.id, { x: arg.x, y: 0, z: arg.z })', { x, z, id });
const xOf = (page: Page, id = 'chair-1') => inPage<number, string>(page, 'return store.getState().scene.items.find((i) => i.id === arg).position.x', id);
const dirty = (page: Page) => inPage<boolean>(page, 'return store.getState().dirty');
const save = async (page: Page) => {
  await page.getByTestId('save-button').click();
  await expect.poll(() => dirty(page)).toBe(false);
};
/** The tab comes to the front (headless pages are always in front, so the browser's own event is sent). */
const comeBack = async (page: Page) => {
  await page.waitForTimeout(1100);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
};
const notice = (page: Page) => page.getByTestId('design-conflict');

for (const kind of ['template', 'drawn'] as const) {
  test(`${kind} room: the phone keeps its unsaved work as a copy, and both designs reopen on both devices`, async ({ browser }) => {
    const a = await account(browser, kind);
    const desktop = await device(browser, a, DESKTOP);
    const phone = await device(browser, a, PHONE);
    await move(desktop.page, 0.7);
    await save(desktop.page);
    await move(phone.page, 1.45, 1.45);
    await move(phone.page, 2.5, 1.9, 'chair-2');

    await comeBack(phone.page);
    await expect(notice(phone.page)).toBeVisible();
    // The tool rail floats at the right edge of a phone: the notice ends before it.
    const [box, rail] = [await notice(phone.page).boundingBox(), await phone.page.getByRole('group', { name: 'Araçlar', exact: true }).boundingBox()];
    expect(box!.x + box!.width).toBeLessThanOrEqual(rail!.x);
    await shot(phone.page, `${kind}-1-phone-conflict`);
    expect(phone.puts).toEqual([]);
    await phone.page.getByTestId('conflict-copy').click();
    await expect(phone.page).not.toHaveURL(new RegExp(a.designId));
    const copyId = phone.page.url().split('/editor/')[1]!;
    await ready(phone.page, copyId);
    await expect(notice(phone.page)).toHaveCount(0);
    await shot(phone.page, `${kind}-2-phone-copy`);

    const [original, copy] = [await saved(a), await saved(a, copyId)];
    expect(chair(original).position.x).toBeCloseTo(0.7);
    expect(chair(original, 'chair-2').position).toMatchObject({ x: 2.2, z: 1.1 });
    expect(original.name).toBe('Salon');
    expect(copy.name).toBe('Salon (kopya)');
    expect(copy.scene.items.map((i) => i.productId)).toEqual(original.scene.items.map((i) => i.productId));
    expect(chair(copy).position).toMatchObject({ x: 1.45, z: 1.45 });
    expect(chair(copy, 'chair-2').position).toMatchObject({ x: 2.5, z: 1.9 });

    // Close and reopen, the other way round.
    await desktop.page.context().close();
    await phone.page.context().close();
    const copyOnDesktop = await device(browser, a, DESKTOP, copyId);
    expect(await xOf(copyOnDesktop.page)).toBeCloseTo(1.45);
    await shot(copyOnDesktop.page, `${kind}-3-desktop-copy`);
    const originalOnPhone = await device(browser, a, PHONE);
    expect(await xOf(originalOnPhone.page)).toBeCloseTo(0.7);
    expect(await dirty(originalOnPhone.page)).toBe(false);
  });
}

test('both save in the same moment: one wins, the other keeps its work and can open the winner', async ({ browser }) => {
  const a = await account(browser, 'drawn');
  const one = await device(browser, a, DESKTOP);
  const two = await device(browser, a, DESKTOP);
  // Both saves are held until both are on their way, then the server gets them together.
  let release = () => {};
  const both = new Promise<void>((resolve) => (release = resolve));
  let waiting = 0;
  for (const { page } of [one, two])
    await page.route(`**/api/v1/designs/${a.designId}`, async (route) => {
      if (route.request().method() === 'PUT' && ++waiting === 2) release();
      if (route.request().method() === 'PUT') await both;
      await route.continue();
    });
  await move(one.page, 0.7);
  await move(two.page, 1.5);
  for (const { page } of [one, two]) await inPage(page, 'void store.getState().flushDesignSave()');
  await expect.poll(async () => (await notice(one.page).count()) + (await notice(two.page).count())).toBe(1);
  const [winner, loser] = (await notice(one.page).count()) ? [two, one] : [one, two];
  const mine = await xOf(loser.page);
  const theirs = await xOf(winner.page);
  expect(mine).not.toBeCloseTo(theirs);
  expect(chair(await saved(a)).position.x).toBeCloseTo(theirs);
  await shot(loser.page, 'same-moment-1-desktop-conflict');
  // Editing goes on; nothing is sent for longer than the autosave waits.
  await move(loser.page, 1.8);
  await loser.page.waitForTimeout(11_000);
  expect(loser.puts).toHaveLength(1);
  await loser.page.getByTestId('conflict-open').click();
  await shot(loser.page, 'same-moment-2-desktop-ask');
  expect(await xOf(loser.page)).toBeCloseTo(1.8);
  await loser.page.getByTestId('conflict-open-yes').click();
  await expect(notice(loser.page)).toHaveCount(0);
  expect(await xOf(loser.page)).toBeCloseTo(theirs);
  expect(await dirty(loser.page)).toBe(false);
  // Both go on from the same version.
  await move(loser.page, 2.0, 2.0);
  await save(loser.page);
  expect(chair(await saved(a)).position).toMatchObject({ x: 2, z: 2 });
});

test('nothing unsaved: coming back loads the newer version, with a notice and without a save', async ({ browser }) => {
  const a = await account(browser, 'template');
  const desktop = await device(browser, a, DESKTOP);
  const phone = await device(browser, a, PHONE);
  await move(desktop.page, 0.7);
  await save(desktop.page);
  await comeBack(phone.page);
  await expect.poll(() => xOf(phone.page)).toBeCloseTo(0.7);
  await expect(phone.page.getByText('son hâli açıldı')).toBeVisible();
  await shot(phone.page, 'return-1-phone-loaded');
  await phone.page.waitForTimeout(11_000);
  expect(phone.puts).toEqual([]);
  expect((await saved(a)).version).toBe(3);
});

test('quota exceeded: only then the other version can be replaced, after a question that names it', async ({ browser }) => {
  const a = await account(browser, 'drawn');
  // The free plan holds three designs.
  for (const name of ['İki', 'Üç']) await a.call('POST', '/designs', { roomId: a.roomId, name });
  const desktop = await device(browser, a, DESKTOP);
  const phone = await device(browser, a, PHONE);
  await move(desktop.page, 0.7);
  await save(desktop.page);
  await move(phone.page, 1.45, 1.45);
  await comeBack(phone.page);
  await expect(phone.page.getByTestId('conflict-replace')).toHaveCount(0);
  await phone.page.getByTestId('conflict-copy').click();
  await expect(phone.page.getByTestId('conflict-replace')).toBeVisible();
  await shot(phone.page, 'quota-1-phone-refused');
  expect(chair(await saved(a)).position.x).toBeCloseTo(0.7);
  await phone.page.getByTestId('conflict-replace').click();
  await expect(notice(phone.page)).toContainText('2 ürün');
  await shot(phone.page, 'quota-2-phone-ask');
  // The desktop saves once more before the answer: that version was not named, so it is not replaced.
  await move(desktop.page, 0.8);
  await save(desktop.page);
  await phone.page.getByTestId('conflict-replace-yes').click();
  await expect(phone.page.getByTestId('conflict-replace')).toBeVisible();
  expect(chair(await saved(a)).position.x).toBeCloseTo(0.8);
  await phone.page.getByTestId('conflict-replace').click();
  await phone.page.getByTestId('conflict-replace-yes').click();
  await expect(notice(phone.page)).toHaveCount(0);
  expect(chair(await saved(a)).position).toMatchObject({ x: 1.45, z: 1.45 });
  // Now the desktop is the older one.
  await move(desktop.page, 0.9);
  await desktop.page.getByTestId('save-button').click();
  await expect(notice(desktop.page)).toBeVisible();
  await desktop.page.getByTestId('conflict-copy').click();
  await expect(desktop.page.getByTestId('conflict-replace')).toBeVisible();
  await desktop.page.getByTestId('conflict-replace').click();
  await expect(desktop.page.getByTestId('conflict-replace-yes')).toBeVisible();
  await shot(desktop.page, 'quota-3-desktop-ask');
});

test('the room changed on the desktop, the design on the phone: both are kept', async ({ browser }) => {
  const a = await account(browser, 'drawn');
  const phone = await device(browser, a, PHONE);
  const room = await a.call<{ updatedAt: string; document: { openings: { id: string; wallIndex: number; type: string; width: number; height: number; sillHeight: number; offset: number; swing: string }[] } }>('GET', `/rooms/${a.roomId}`);
  await a.call('PATCH', `/rooms/${a.roomId}`, { baseUpdatedAt: room.updatedAt, openings: room.document.openings.map((o) => ({ ...o, offset: 2.4 })) });
  await move(phone.page, 1.45, 1.45);
  await comeBack(phone.page);
  await expect.poll(() => inPage<number>(phone.page, 'return store.getState().room.openings[0].offset')).toBeCloseTo(2.4);
  await shot(phone.page, 'room-1-phone-taken');
  expect(await xOf(phone.page)).toBeCloseTo(1.45);
  await expect(notice(phone.page)).toHaveCount(0);
  await inPage(phone.page, 'void store.getState().flushDesignSave()'); // or the autosave, on a slow machine
  await expect.poll(async () => chair(await saved(a)).position.x).toBeCloseTo(1.45);
  const after = await a.call<typeof room>('GET', `/rooms/${a.roomId}`);
  expect(after.document.openings[0]!.offset).toBeCloseTo(2.4);
});

test('undo back to the saved design is saved, and no version is written', async ({ browser }) => {
  const a = await account(browser, 'template');
  const { page, puts } = await device(browser, a, DESKTOP);
  // Inside the page: on a slow machine the steps from out here take longer than the autosave waits.
  const between = await inPage<string>(page, `
    store.getState().moveItem('chair-1', { x: 1.45, y: 0, z: 1.1 });
    return new Promise((resolve) => setTimeout(() => {
      const status = document.querySelector('#editor-save-status').textContent;
      document.querySelector('button[aria-label="Geri al"]').click();
      resolve(status);
    }, 500));`);
  expect(between).toBe('Kaydedilmemiş değişiklikler');
  await expect(page.locator('#editor-save-status')).toContainText('Kaydedildi');
  expect(await xOf(page)).toBeCloseTo(1.1);
  await page.waitForTimeout(11_000);
  expect(puts).toEqual([]);
  expect((await saved(a)).version).toBe(2);
});

test('leaving: a link saves first, the background saves at once, a closed tab warns', async ({ browser }) => {
  const a = await account(browser, 'template');
  const { page, puts } = await device(browser, a, PHONE);
  await move(page, 1.3);
  await page.locator('[data-editor-menu-trigger]').click();
  await page.getByRole('link', { name: 'Odalarım' }).click();
  await expect(page).toHaveURL(/\/rooms/);
  expect(chair(await saved(a)).position.x).toBeCloseTo(1.3);

  await page.goto(`/editor/${a.designId}`);
  await ready(page, a.designId);
  expect(await xOf(page)).toBeCloseTo(1.3);
  await move(page, 1.4);
  puts.length = 0;
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => puts.length).toBe(1);
  await expect.poll(async () => chair(await saved(a)).position.x).toBeCloseTo(1.4);

  // The server cannot be reached: the person is asked.
  await page.route('**/api/v1/designs/**', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
  await move(page, 1.5);
  await page.locator('[data-editor-menu-trigger]').click();
  await page.getByRole('link', { name: 'Odalarım' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await shot(page, 'leave-1-phone-ask');
  await page.getByRole('button', { name: 'Tasarımda kal' }).click();
  await expect(page).toHaveURL(/\/editor\//);
  expect(await xOf(page)).toBeCloseTo(1.5);
  await page.mouse.click(200, 400); // the browser warns only after a real gesture on the page
  const warned = page.waitForEvent('dialog');
  void page.close({ runBeforeUnload: true });
  const dialog = await warned;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
});

test('with a panel open the notice is still in reach', async ({ browser }) => {
  const a = await account(browser, 'template');
  const desktop = await device(browser, a, DESKTOP);
  const phone = await device(browser, a, PHONE);
  await move(desktop.page, 0.7);
  await save(desktop.page);
  await move(phone.page, 1.45, 1.45);
  await inPage(phone.page, "store.getState().openSheet('catalog')");
  await comeBack(phone.page);
  await expect(notice(phone.page)).toBeVisible();
  await shot(phone.page, 'panel-1-phone');
  await phone.page.getByTestId('conflict-copy').click({ trial: true, timeout: 30_000 });
  await phone.page.getByRole('dialog', { name: 'Katalog' }).getByRole('button', { name: 'Kapat' }).click({ trial: true, timeout: 30_000 });
  await a.call('PUT', `/designs/${a.designId}`, { baseVersion: 3, scene: (await saved(a)).scene });
  await move(desktop.page, 0.75);
  await inPage(desktop.page, "store.getState().openSheet('catalog')");
  await comeBack(desktop.page);
  await expect(notice(desktop.page)).toBeVisible();
  await shot(desktop.page, 'panel-2-desktop');
  await desktop.page.getByTestId('conflict-copy').click({ trial: true, timeout: 30_000 });
});
