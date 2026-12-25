import { expect, test, type Locator, type Page } from '@playwright/test';
import DxfParser from 'dxf-parser';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assignPlan } from './assignPlan';

/** docs/tasks/pro/PRO-V2-14-mm-input.md, PR 2a: typed lengths on the page "Oda düzenleyici". Run with playwright.mm-input.config.ts. */
const shots = process.env.MM_INPUT_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const SAVE = 'Kaydet ve düzenleyiciyi aç';

/** A fresh account. The seed admin gives it the Pro plan, or MM_INPUT_PRO_TOKEN is the access token of one that has it already. */
async function account(page: Page, pro: boolean): Promise<string> {
  if (pro && process.env.MM_INPUT_PRO_TOKEN) return process.env.MM_INPUT_PRO_TOKEN;
  const registered = await page.request.post('/api/v1/auth/register', {
    data: { name: 'E2E Ölçü', email: `e2e-mm-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registered.status(), await registered.text()).toBe(201);
  const { accessToken } = (await registered.json()) as { accessToken: string };
  if (pro) await assignPlan(page.request, { Authorization: `Bearer ${accessToken}` }, 'user_pro_monthly');
  return accessToken;
}
async function user(page: Page, { pro, locale = 'tr' }: { pro: boolean; locale?: string }) {
  const accessToken = await account(page, pro);
  await page.goto('/');
  await page.evaluate(([token, language]) => {
    localStorage.setItem('keyif.locale', language!);
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
    sessionStorage.setItem('keyif.rooms.onboardingDismissed', 'true');
  }, [accessToken, locale]);
  await page.goto('/rooms/new/configurator');
  await expect(page.getByTestId('plan-panel')).toBeVisible();
  return { headers: { Authorization: `Bearer ${accessToken}` } };
}
async function shot(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (!shots) return;
  await page.waitForTimeout(300); // colours fade in
  const path = join(shots, `${name}-${page.viewportSize()!.width}`);
  await page.screenshot({ path: `${path}.png` });
  await page.screenshot({ path: `${path}-whole.png`, fullPage: true });
}
/** An L of 4 x 4 m on today's grid (2 m squares of 100 px in the drawing's own units), closed. */
async function drawL(page: Page) {
  await page.getByRole('tab', { name: /Serbest çizim|Freeform/ }).click();
  const grid = page.getByTestId('freeform-grid');
  const box = (await grid.boundingBox())!;
  const at = (x: number, y: number) => grid.click({ position: { x: (x * 50 * box.width) / 600, y: (y * 50 * box.height) / 480 } });
  for (const [x, y] of [[2, 2], [6, 2], [6, 4], [4, 4], [4, 6], [2, 6], [2, 2]] as const) await at(x, y);
  await expect(page.getByTestId('wall-tools')).toBeVisible();
}
/** The room that was just saved, with its home. */
async function savedRoom(page: Page, headers: Record<string, string>) {
  await expect(page).toHaveURL(/\/editor\//, { timeout: 30_000 });
  const designId = new URL(page.url()).pathname.split('/').pop();
  const { roomId } = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()) as { roomId: string };
  return (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as { homeId: string; document: { floorPolygon: [number, number][]; openings: { wallIndex: number; offset: number; width: number }[] } };
}
const pressedAtItsEdge = async (page: Page, button: Locator, edge: 'top' | 'bottom') => {
  await button.evaluate((e) => e.scrollIntoView({ block: 'center' })); // clear of the save bar
  const box = (await button.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, edge === 'top' ? box.y + 2 : box.y + box.height - 2);
  await page.mouse.down();
  await page.mouse.up();
};

test('a room typed as 3850 x 2400 mm with the keyboard only is 3850.0 x 2400.0 in the DXF', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a keyboard');
  const { headers } = await user(page, { pro: true });
  const reach = async (target: Locator) => {
    for (let i = 0; i < 40; i++) {
      if (await target.evaluate((e) => e === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error('not reached by Tab');
  };
  const typeInto = async (label: string, text: string) => {
    await reach(page.getByLabel(label, { exact: true }));
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  await typeInto('Genişlik (mm)', '3850');
  await typeInto('Derinlik (mm)', '2400');
  await typeInto('Tavan yüksekliği (mm)', '2655');
  await expect(page).toHaveURL(/configurator/); // Enter only commits
  await expect(page.getByTestId('plan-panel').locator('svg text').first()).toHaveText('3850 mm');
  await shot(page, 'rectangle-tr');
  await reach(page.getByRole('button', { name: SAVE }));
  await page.keyboard.press('Enter');
  const room = await savedRoom(page, headers);
  expect(room.document.floorPolygon).toEqual([[0, 0], [3.85, 0], [3.85, 2.4], [0, 2.4]]);

  await page.goto(`/homes/${room.homeId}`);
  await page.getByRole('tab', { name: 'Plan' }).click();
  await page.getByRole('button', { name: 'Planı dışa aktar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Planı dışa aktar' });
  await dialog.getByRole('checkbox', { name: /resmi bir belge olmadığını anladım/ }).check();
  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'DXF indir' }).click();
  const text = await readFile((await (await downloading).path())!, 'utf8');
  const outlines = new DxfParser().parseSync(text)!.entities.filter((e) => e.layer === 'A-SPACE-E-') as unknown as { vertices: { x: number; y: number }[] }[];
  expect(outlines).toHaveLength(1);
  const corners = outlines[0]!.vertices;
  const sides = corners.map((p, i) => { const q = corners[(i + 1) % corners.length]!; return Math.hypot(q.x - p.x, q.y - p.y); });
  for (const [i, mm] of [3850, 2400, 3850, 2400].entries()) expect(Math.abs(sides[i]! - mm)).toBeLessThan(0.005);
});

test('a length typed and "Bu duvara ekle" pressed at once: the length counts and the press is not lost', async ({ page, isMobile }) => {
  await user(page, { pro: true });
  await drawL(page);
  const length = page.getByLabel('Uzunluk (mm)', { exact: true });
  const add = page.getByRole('button', { name: 'Bu duvara ekle' });
  const cards = page.getByTestId('opening-card');
  const press = (edge: 'top' | 'bottom') => (isMobile ? add.tap() : pressedAtItsEdge(page, add, edge));
  await length.fill('3857');
  await press('bottom');
  await expect(cards).toHaveCount(1);
  await expect(page.getByTestId('wall-tools').getByRole('combobox')).toContainText('1. duvar, 3857 mm');
  await expect(length).toHaveValue('3857');
  // An error line appears above the button at that moment: the length is refused, the press still counts.
  await length.fill('3.850');
  await press('top');
  await expect(page.getByText('Milimetreyi ayraçsız yaz: 3850.')).toBeVisible();
  await expect(cards).toHaveCount(2);
  // And one goes: the refusal of the outline is only taken back when the new length was accepted.
  await length.fill('1500');
  await length.press('Enter');
  await expect(page.getByText(/ters çevirir\. Başka bir uzunluk yaz/)).toBeVisible();
  await shot(page, 'length-refused-tr');
  await length.fill('4123');
  await press('bottom');
  await expect(cards).toHaveCount(3);
  await expect(page.getByTestId('wall-tools').getByRole('combobox')).toContainText('1. duvar, 4123 mm');
  // By keyboard the button counts once per press as well.
  await page.getByTestId('wall-tools').getByRole('combobox').selectOption('5');
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(cards).toHaveCount(4);
});

test('a length typed and "Kaydet" pressed at once: the room has the new length, and its door its place', async ({ page, isMobile }) => {
  const { headers } = await user(page, { pro: true });
  await drawL(page);
  await page.getByTestId('wall-tools').getByRole('combobox').selectOption('4'); // 6. duvar is the left one, 5. the lower
  await page.getByRole('button', { name: 'Bu duvara ekle' }).click();
  await expect(page.getByTestId('opening-card')).toHaveCount(1);
  await page.getByTestId('wall-tools').getByRole('combobox').selectOption('0');
  await page.getByLabel('Uzunluk (mm)', { exact: true }).fill('3857');
  const save = page.getByRole('button', { name: SAVE });
  if (isMobile) await save.tap();
  else await pressedAtItsEdge(page, save, 'top');
  const room = await savedRoom(page, headers);
  expect(room.document.floorPolygon).toEqual([[0, 0], [3.857, 0], [3.857, 2], [2, 2], [2, 4], [0, 4]]);
  expect(room.document.openings).toMatchObject([{ wallIndex: 4, width: 0.9, offset: 0.55 }]);
});

/** Counts the rooms that are asked for, and lets the API answer late. */
async function slowRooms(page: Page) {
  const asked: string[] = [];
  await page.route('**/api/v1/rooms/rect', async (route) => {
    asked.push(route.request().postData()!);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  return asked;
}

test('two quick presses on "Kaydet" with a slow answer, and a third one on the locked button, make one room', async ({ page, isMobile }) => {
  await user(page, { pro: true });
  const asked = await slowRooms(page);
  await page.getByLabel('Genişlik (mm)', { exact: true }).fill('3857');
  const save = page.getByRole('button', { name: SAVE });
  const box = (await save.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const press = () => (isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  if (isMobile) await Promise.all([press(), press()]);
  else await page.mouse.dblclick(x, y);
  await expect(save).toBeDisabled();
  await press();
  await page.getByLabel('Oda adı').focus(); // a text field in use, as while typing
  await press();
  await expect(page).toHaveURL(/\/editor\//, { timeout: 30_000 });
  expect(asked).toHaveLength(1);
  expect(JSON.parse(asked[0]!)).toMatchObject({ width: 3.857 });
});

test('a press while an AI draft is written, or let go beside the button, does nothing; the next one counts', async ({ page, isMobile }) => {
  await user(page, { pro: true });
  const asked = await slowRooms(page);
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/v1/rooms/ai/draft', async (route) => {
    await held;
    await route.fulfill({ json: { operationId: 'op', document: {}, summary: 'Taslak', assumptions: [], warnings: [], notes: [], draft: { kind: 'RECT', body: { name: 'Salon', ceilingHeight: 2.655, width: 4.123, depth: 3.004, openings: [] } } } });
  });
  const save = page.getByRole('button', { name: SAVE });
  const press = async () => {
    const box = (await save.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await (isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  };
  await page.locator('textarea').fill('bir oda');
  await page.getByRole('button', { name: 'AI ile doldur' }).click();
  await expect(save).toBeDisabled();
  await press();
  await press();
  answer();
  await expect(page.getByLabel('Genişlik (mm)', { exact: true })).toHaveValue('4123');
  expect(asked).toHaveLength(0);

  await drawL(page);
  const length = page.getByLabel('Uzunluk (mm)', { exact: true });
  const add = page.getByRole('button', { name: 'Bu duvara ekle' });
  const cards = page.getByTestId('opening-card');
  await length.fill('3857');
  if (!isMobile) {
    await add.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    const box = (await add.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y - 150, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    await expect(cards).toHaveCount(0);
  }
  await (isMobile ? add.tap() : add.click());
  await expect(cards).toHaveCount(1);
  await expect(page.getByTestId('wall-tools').getByRole('combobox')).toContainText('1. duvar, 3857 mm');
  // A click that moves no focus, as assistive tools send it, takes the typed length along too.
  await length.fill('4123');
  await add.evaluate((e) => (e as HTMLElement).click());
  await expect(cards).toHaveCount(2);
  await expect(page.getByTestId('wall-tools').getByRole('combobox')).toContainText('1. duvar, 4123 mm');
});

test('a kept drawing with a door width the page does not take shows it at the field', async ({ page }) => {
  const { headers } = await user(page, { pro: true });
  const { id } = (await (await page.request.get('/api/v1/users/me', { headers })).json()) as { id: string };
  await page.evaluate((userId) => {
    const door = { id: 'a', wallIndex: 0, type: 'DOOR', width: 0.1, height: 2.1, sillHeight: 0, offset: 0.9, swing: 'INWARD_LEFT' };
    sessionStorage.setItem('keyif.rooms.draft.v1', JSON.stringify({ userId, draft: { mode: 'quick', name: 'Oda', ceilingCm: '270', widthCm: '400', depthCm: '300', quickOpenings: [door], points: [], closed: false, freeformOpenings: [], structures: null } }));
  }, id);
  await page.reload();
  // Until the plan of the account is known the page is in cm, and a refused text keeps the unit it was shown in, with its label.
  const width = page.getByLabel('Açıklık genişliği (cm)', { exact: true });
  await expect(page.getByLabel('Genişlik (mm)', { exact: true })).toHaveValue('4000');
  await expect(width).toHaveValue('10');
  await expect(page.getByText('30 ile 600 cm arasında bir değer yaz.')).toBeVisible();
  await page.getByRole('button', { name: SAVE }).click();
  await expect(width).toBeFocused();
  await shot(page, 'kept-door-width-tr');
  await width.fill('90');
  await width.press('Enter');
  await expect(page.getByLabel('Açıklık genişliği (mm)', { exact: true })).toHaveValue('900');
});

test('every small control of the page is at least 44 x 44 px, and the pictures in both languages', async ({ page }) => {
  for (const locale of ['tr', 'en']) {
    await user(page, { pro: true, locale });
    const tr = locale === 'tr';
    const small = async (...found: Locator[]) => {
      for (const all of found) for (const one of await all.all()) {
        const box = (await one.boundingBox())!;
        expect(Math.min(box.width, box.height), await one.evaluate((e) => e.outerHTML.slice(0, 160))).toBeGreaterThanOrEqual(44);
      }
    };
    await page.getByLabel(tr ? 'Genişlik (mm)' : 'Width (mm)', { exact: true }).fill('3.850');
    await page.getByLabel(tr ? 'Derinlik (mm)' : 'Depth (mm)', { exact: true }).fill('3857');
    await page.getByLabel(tr ? 'Oda adı' : 'Room name').focus();
    await expect(page.getByText(tr ? 'Milimetreyi ayraçsız yaz: 3850.' : 'Type millimetres without a separator: 3850.')).toBeVisible();
    await small(page.getByRole('tab'), page.getByRole('group', { name: tr ? 'Uzunluk birimi' : 'Length unit' }).getByRole('button'), page.getByRole('button', { name: /Pencere ekle|Add window/ }));
    await shot(page, `field-refused-${locale}`);
    await drawL(page);
    await page.getByRole('button', { name: tr ? 'Bu duvara ekle' : 'Add to this wall' }).click();
    await small(page.getByTestId('plan-panel').getByRole('button'), page.getByTestId('wall-tools').getByRole('button'), page.getByRole('button', { name: /Açıklığı kaldır|Remove opening/ }));
    await page.getByTestId('wall-tools').getByRole('combobox').selectOption('3');
    await shot(page, `closed-${locale}`);
    await page.getByLabel(tr ? 'Açıklık genişliği (mm)' : 'Opening width (mm)', { exact: true }).fill('5000');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert')).toContainText(tr ? 'Duvara sığmıyor: 1. Kapı.' : 'Does not fit the wall: Door 1.');
    await shot(page, `opening-blocks-${locale}`);
    await page.getByRole('button', { name: 'cm', exact: true }).click();
    await expect(page.getByLabel(tr ? 'Uzunluk (cm)' : 'Length (cm)', { exact: true })).toHaveValue('200');
    await page.getByRole('button', { name: 'mm', exact: true }).click(); // the choice stays with the account
  }
});

test('"Kaydet" with a refused length shows the field, not hidden behind the pinned plan or the save bar', async ({ page, isMobile }) => {
  await user(page, { pro: true });
  const uncovered = (target: Locator) =>
    expect.poll(() => target.evaluate((e) => {
      const box = e.getBoundingClientRect();
      return e === document.activeElement && [box.top + 4, box.bottom - 4].every((y) => document.elementFromPoint(box.left + box.width / 2, y) === e);
    })).toBe(true);
  const save = page.getByRole('button', { name: SAVE });
  const press = () => (isMobile ? save.tap() : save.click());
  for (const [label, scrollTo] of [['Genişlik (mm)', 'end'], ['Tavan yüksekliği (mm)', 'start']] as const) {
    const field = page.getByLabel(label, { exact: true });
    await field.fill('3.850');
    await page.getByLabel('Oda adı').focus();
    await page.evaluate((at) => window.scrollTo(0, at === 'end' ? document.body.scrollHeight : 0), scrollTo);
    await press();
    await uncovered(field);
    await shot(page, `save-refused-${scrollTo}`);
    await field.press('Escape');
  }
  await expect(page).toHaveURL(/configurator/);
});

test('without Pro lengths are in cm with one decimal and there is no switch', async ({ page }) => {
  const { headers } = await user(page, { pro: false });
  await expect(page.getByRole('group', { name: 'Uzunluk birimi' })).toHaveCount(0);
  await page.getByLabel('Genişlik (cm)', { exact: true }).fill('385,7');
  await page.getByLabel('Oda adı').focus();
  await expect(page.getByTestId('plan-panel').locator('svg text').first()).toHaveText('385,7 cm');
  await shot(page, 'not-pro-tr');
  await page.getByRole('button', { name: SAVE }).click();
  expect((await savedRoom(page, headers)).document.floorPolygon[1]).toEqual([3.857, 0]);
});

test('without the flag the page is the one of before, also for a Pro account', async ({ page }) => {
  await user(page, { pro: true });
  await expect(page.getByRole('group', { name: 'Uzunluk birimi' })).toHaveCount(0);
  await expect(page.getByLabel('Genişlik (cm)', { exact: true })).toHaveAttribute('type', 'number');
  await expect(page.getByTestId('plan-panel').locator('svg text').first()).toHaveText('4.20 m');
  await shot(page, 'flag-off-rectangle');
  await page.getByRole('tab', { name: 'Serbest çizim' }).click();
  await expect(page.getByTestId('freeform-grid')).toBeVisible();
  await expect(page.getByTestId('wall-tools')).toHaveCount(0);
  await shot(page, 'flag-off-freeform');
});
