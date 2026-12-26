import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';
import { SAVE, savedRoom, shot, sidesInDxf, user } from './mmInput';

/** docs/tasks/pro/PRO-V2-14-mm-input.md, PR 2b: drawing the outline of a room wall by wall. Run with playwright.mm-input.config.ts. */
const sheetOf = (page: Page) => page.getByTestId('wall-drawing');
const corners = (page: Page) => page.getByTestId('drawn-corner');
const lengths = (page: Page) => page.getByTestId('drawn-length');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** Opens the drawing. `at` gives the place of a point of the sheet (metres, as it opens) in the window. */
async function draw(page: Page, { pro = true, locale = 'tr' }: { pro?: boolean; locale?: string } = {}) {
  const { headers } = await user(page, { pro, locale });
  await page.getByRole('tab', { name: /Serbest çizim|Freeform/ }).click();
  await sheetOf(page).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const at = async (x: number, z: number) => {
    const box = (await sheetOf(page).boundingBox())!;
    return { x: box.x + (x * box.width) / 12, y: box.y + (z * box.width) / 12 };
  };
  return { headers, at };
}
const isUncovered = (target: Locator) =>
  target.evaluate((e) => {
    const box = e.getBoundingClientRect();
    return e.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  });
/** Real touches, through the browser's own gestures: it decides what scrolls the page. */
async function fingers(page: Page) {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: { x: number; y: number }[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) });
  const slide = async (from: { x: number; y: number }, to: { x: number; y: number }, steps = 8) => {
    for (let i = 1; i <= steps; i++) {
      await send('touchMove', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
      await page.waitForTimeout(16);
    }
  };
  return { send, slide };
}

test('drawn with the keyboard only: 3850 x 2400 mm in the DXF, also after the room was renamed in its editor', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a keyboard');
  test.setTimeout(150_000);
  const { headers } = await user(page, { pro: true });
  const reach = async (target: Locator) => {
    for (let i = 0; i < 60; i++) {
      if (await target.evaluate((e) => e === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error('not reached by Tab');
  };
  await reach(page.getByRole('tab', { name: 'Serbest çizim' }));
  await page.keyboard.press('Enter');
  // Who comes to the sheet with the keyboard sees its keys in the place of the hint, and nothing below moves.
  const below = async () => (await page.getByTestId('draw-bar').boundingBox())!.y - (await sheetOf(page).boundingBox())!.y;
  const keys = page.getByText('Klavyeyle: Enter köşe koyar');
  await reach(page.getByRole('radio', { name: 'cm' }).or(page.getByRole('button', { name: 'cm', exact: true })).first());
  const before = await below();
  expect((await keys.boundingBox())!.height).toBeLessThan(5);
  await reach(sheetOf(page));
  expect((await keys.boundingBox())!.height).toBeGreaterThan(30);
  expect(Math.abs((await below()) - before)).toBeLessThan(1);
  expect(await isUncovered(keys)).toBe(true);
  await shot(page, 'empty-tr');
  await page.keyboard.press('Enter');
  for (const [arrow, length] of [['ArrowRight', '3850'], ['ArrowDown', '999']] as const) {
    await page.keyboard.press(arrow);
    await page.keyboard.type(length);
    await expect(page.getByTestId('live-length')).toContainText(`${length} mm`);
    await page.keyboard.press('Enter');
  }
  // The field took the focus, and the sheet is still seen beside it.
  expect(await isUncovered(page.getByLabel('Uzunluk (mm)', { exact: true }))).toBe(true);
  for (const corner of await corners(page).all()) expect((await corner.boundingBox())!.y).toBeGreaterThan(80);
  await expect(lengths(page)).toHaveText(['3850 mm', '999 mm']);
  // The second wall was wrong: back to the sheet, take it back, type it again.
  await page.keyboard.press('Shift+Tab');
  await expect(sheetOf(page)).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(corners(page)).toHaveCount(2);
  for (const [arrow, length] of [['ArrowDown', '2400'], ['ArrowLeft', '3850']] as const) {
    await sheetOf(page).focus();
    await page.keyboard.press(arrow);
    await page.keyboard.type(length);
    await page.keyboard.press('Enter');
  }
  await expect(page.getByTestId('said')).toContainText('3. duvar, 3850 mm, 180 derece.');
  await reach(button(page, 'Kapat'));
  await page.keyboard.press('Enter');
  const walls = page.getByTestId('wall-tools').getByRole('combobox');
  await expect(walls).toBeFocused();
  await expect(page.getByTestId('said')).toContainText('Oda kapandı, 4 duvar.');
  await reach(button(page, 'Bu duvara ekle'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('opening-card')).toHaveCount(1);
  await reach(page.getByRole('button', { name: SAVE }));
  await page.keyboard.press('Enter');
  const room = await savedRoom(page, headers);
  expect(room.document.floorPolygon.map(([x, z]) => `${x},${z}`).sort()).toEqual(['0,0', '0,2.4', '3.85,0', '3.85,2.4']);
  const exact = async (again = false) => {
    const sides = await sidesInDxf(page, room.homeId, again);
    expect(sides).toHaveLength(4);
    const sorted = [...sides].sort((a, b) => a - b);
    for (const [i, mm] of [2400, 2400, 3850, 3850].entries()) expect(Math.abs(sorted[i]! - mm)).toBeLessThan(0.005);
  };
  const editor = page.url();
  await exact();
  await page.goto(editor);
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Odayı özelleştir' }).click();
  const panel = page.getByRole('dialog', { name: 'Odayı özelleştir' });
  await panel.getByLabel('Oda adı').fill('Yeni ad');
  await panel.getByRole('button', { name: 'Ölçüleri kaydet' }).click();
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/homes/${room.homeId}`, { headers })).text()).includes('Yeni ad'))).toBe(true);
  await exact(true);
});

test('with the mouse: a typed length goes where it points, guides have names, a refused wall says why, the room closes at right angles', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a mouse');
  const { headers, at } = await draw(page);
  const move = async (x: number, z: number) => { const p = await at(x, z); await page.mouse.move(p.x, p.y, { steps: 3 }); };
  const click = async (x: number, z: number) => { await move(x, z); await page.mouse.down(); await page.mouse.up(); };
  await click(2, 2);
  await move(6, 2.2);
  await page.keyboard.type('5123');
  await expect(page.getByTestId('live-length')).toHaveText('5123 mm · 0°');
  await page.keyboard.press('Enter');
  await click(7.1, 5);
  await move(2.1, 5.05);
  await expect(page.getByTestId('guide-name')).toHaveText('Kesişim');
  await shot(page, 'drawing-guide-tr');
  await click(7.1, 3);
  await expect(page.getByTestId('draw-refusal')).toHaveText('2. ve 3. duvar neredeyse üst üste gelir. Köşeyi başka bir yere koy.');
  await shot(page, 'drawing-refused-tr');
  await click(2.1, 5.05);
  await expect(lengths(page)).toHaveText(['5123 mm', '3000 mm', '5123 mm']);
  await click(2.05, 2.1);
  await expect(page.getByTestId('wall-tools')).toBeVisible();
  await page.getByRole('button', { name: SAVE }).click();
  const room = await savedRoom(page, headers);
  expect(room.document.floorPolygon.map(([x, z]) => `${x},${z}`).sort()).toEqual(['0,0', '0,3', '5.123,0', '5.123,3']);
});

test('the mouse wheel scrolls the page past the sheet and zooms a sheet that is in use; the view can be fitted', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a mouse');
  const { at } = await draw(page);
  const p = await at(6, 3);
  await page.mouse.move(p.x, p.y);
  const scroll = () => page.evaluate(() => window.scrollY);
  const before = await scroll();
  await page.mouse.wheel(0, 120);
  await expect.poll(scroll).not.toBe(before);
  const q = await at(2, 2);
  await page.mouse.click(q.x, q.y);
  await page.mouse.click((await at(6, 2)).x, (await at(6, 2)).y);
  const wide = async () => { const [a, b] = [await corners(page).nth(0).getAttribute('cx'), await corners(page).nth(1).getAttribute('cx')]; return Number(b) - Number(a); };
  const [width, still] = [await wide(), await scroll()];
  await page.mouse.wheel(0, -300);
  await expect.poll(wide).toBeGreaterThan(width * 1.2);
  expect(await scroll()).toBe(still);
  await button(page, 'Uzaklaştır').click();
  await button(page, 'Uzaklaştır').click();
  await button(page, 'Uzaklaştır').click();
  await button(page, 'Sığdır').click();
  await expect.poll(wide).toBeGreaterThan(width);
  // A wall longer than the sheet brings its end into view.
  await page.getByLabel('Uzunluk (mm)', { exact: true }).fill('25000');
  await page.getByLabel('Açı (°)').fill('270');
  await button(page, 'Ekle').click();
  await expect(lengths(page)).toHaveText(['4000 mm', '25000 mm']);
  const box = (await sheetOf(page).boundingBox())!;
  for (const corner of await corners(page).all()) {
    const c = (await corner.boundingBox())!;
    expect(c.y).toBeGreaterThan(box.y);
    expect(c.y + c.height).toBeLessThan(box.y + box.height);
  }
});

test('with a finger: a swipe scrolls the page, a tap places a corner, a held finger sees it in the magnifier, two fingers move the view', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'a finger');
  const { headers, at } = await draw(page);
  const { send, slide } = await fingers(page);
  const scroll = () => page.evaluate(() => window.scrollY);
  const before = await scroll();
  const from = await at(6, 6);
  await send('touchStart', from);
  await slide(from, { x: from.x + 4, y: from.y - 120 });
  await send('touchEnd');
  await expect.poll(scroll).toBeGreaterThan(before + 60);
  await expect(corners(page)).toHaveCount(0);

  await sheetOf(page).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(700); // the fling ends
  const tap = async (x: number, z: number) => { const p = await at(x, z); await send('touchStart', p); await send('touchEnd'); };
  await tap(2, 2);
  await expect(corners(page)).toHaveCount(1);

  // Hold, then slide down and across: the page stays, the corner follows.
  const hold = await at(6, 2.2);
  const still = await scroll();
  await send('touchStart', hold);
  await expect(page.getByTestId('loupe')).toBeVisible();
  await slide(hold, await at(7.02, 2.6));
  await expect(page.getByTestId('live-length')).toHaveText('5000 mm · 0°');
  await shot(page, 'finger-aiming-tr', false);
  await send('touchEnd');
  await expect(lengths(page)).toHaveText(['5000 mm']);
  expect(await scroll()).toBe(still);

  // A wrong corner is taken back with one press, within reach.
  await tap(7, 7.5);
  await expect(corners(page)).toHaveCount(3);
  expect(await isUncovered(button(page, 'Geri al'))).toBe(true);
  await button(page, 'Geri al').tap();
  await expect(corners(page)).toHaveCount(2);

  // Lifted beside the sheet: nothing.
  const away = await at(7, 5);
  await send('touchStart', away);
  await page.waitForTimeout(300);
  await slide(away, { x: away.x, y: (await sheetOf(page).boundingBox())!.y - 20 });
  await send('touchEnd');
  await expect(corners(page)).toHaveCount(2);

  // Two fingers move the view, and neither the page nor its zoom.
  const place = async () => Number(await corners(page).first().getAttribute('cx'));
  const x = await place();
  const [a, b] = [await at(4, 5), await at(7, 5)];
  await send('touchStart', a, b);
  for (let i = 1; i <= 8; i++) { await send('touchMove', { x: a.x + i * 5, y: a.y }, { x: b.x + i * 5, y: b.y }); await page.waitForTimeout(16); }
  await send('touchEnd');
  await expect.poll(place).toBeGreaterThan(x + 25);
  await expect(corners(page)).toHaveCount(2);
  expect(await scroll()).toBe(still);
  expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1);

  await button(page, 'Araçlar').tap();
  await shot(page, 'finger-tools-tr', false); // a picture of the whole page would scroll it to the top
  await button(page, 'Sığdır').tap();

  // Length, arrow, "Ekle": the arrows are there while a length is typed.
  const length = page.getByLabel('Uzunluk (mm)', { exact: true });
  for (const [mm, arrow] of [['3000', 'Aşağı'], ['5000', 'Sola']] as const) {
    await length.tap();
    await length.fill(mm);
    await button(page, arrow).tap();
    await expect(length).toBeFocused();
    // The sheet is still seen above the bar.
    const [paper, over] = [(await sheetOf(page).boundingBox())!, (await page.getByTestId('draw-bar').boundingBox())!];
    expect(paper.y).toBeGreaterThanOrEqual(56);
    expect(paper.y + paper.height).toBeLessThanOrEqual(over.y);
    await shot(page, `finger-typing-${mm}-tr`, false);
    await button(page, 'Ekle').tap();
  }
  await expect(lengths(page)).toHaveText(['5000 mm', '3000 mm', '5000 mm']);
  await expect(page.getByRole('button', { name: SAVE })).toHaveCount(0);
  await sheetOf(page).evaluate((e) => { (document.activeElement as HTMLElement).blur(); e.scrollIntoView({ block: 'center' }); });
  await button(page, 'Kapat').tap();
  await expect(page.getByTestId('wall-tools')).toBeVisible();
  await expect(page.getByTestId('draw-bar')).toHaveCount(0);
  await page.getByRole('button', { name: SAVE }).tap();
  const room = await savedRoom(page, headers);
  expect(room.document.floorPolygon.map(([px, z]) => `${px},${z}`).sort()).toEqual(['0,0', '0,3', '5,0', '5,3']);
});

test('beside the first corner "Kapat" stands with the sentence and closes the room; a tablet has the arrows in its bar', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'a finger');
  const { at } = await draw(page);
  const tap = async (x: number, z: number) => { const p = await at(x, z); await page.touchscreen.tap(p.x, p.y); };
  for (const [x, z] of [[2, 2], [6, 2], [6, 5], [2, 5]] as const) await tap(x, z);
  const length = page.getByLabel('Uzunluk (mm)', { exact: true });
  await length.fill('2990');
  await button(page, 'Yukarı').tap();
  await button(page, 'Ekle').tap();
  await expect(page.getByTestId('draw-refusal')).toHaveText("Bu köşe ilk köşeye çok yakın. Odayı kapatmak için Kapat'a bas.");
  await shot(page, 'near-first-corner-tr', false);
  await button(page, 'Kapat').tap();
  await expect(page.getByTestId('last-wall')).toHaveText('Son duvar 3000 mm oldu.');
  await expect(page.getByTestId('last-wall')).toBeVisible();
  await shot(page, 'last-wall-tr', false);

  // Turned back into a drawing on a tablet.
  await button(page, 'Son köşeyi geri al').tap();
  await page.setViewportSize({ width: 820, height: 1180 });
  await button(page, 'Temizle').tap();
  await sheetOf(page).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await tap(2, 2);
  await length.tap();
  await length.fill('3850');
  await button(page, 'Sağa').tap();
  await expect(length).toBeFocused();
  for (const one of await page.getByTestId('draw-bar').getByRole('button').all()) {
    const box = (await one.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  await shot(page, 'tablet-typing-tr', false);
  await button(page, 'Ekle').tap();
  await expect(lengths(page)).toHaveText(['3850 mm']);
});

test('the on-screen keyboard carries the bar on its upper edge', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'a phone');
  // Emulation has no keyboard: this is the visual viewport as one of 330 px leaves it.
  await page.addInitScript(() => {
    const vv = new EventTarget() as EventTarget & Record<string, number>;
    Object.assign(vv, { offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1, width: 390, height: 844 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  });
  await draw(page);
  await page.getByLabel('Uzunluk (mm)', { exact: true }).tap();
  await page.evaluate(() => { (window.visualViewport as unknown as { height: number }).height = 514; window.visualViewport!.dispatchEvent(new Event('resize')); });
  const bar = page.getByTestId('draw-bar');
  const sheet = sheetOf(page);
  await expect.poll(async () => { const box = (await bar.boundingBox())!; return Math.round(box.y + box.height); }).toBe(502);
  await expect(button(page, 'Sola')).toBeVisible();
  // The whole sheet is seen above the bar.
  const [paper, over] = [(await sheet.boundingBox())!, (await bar.boundingBox())!];
  expect(paper.y).toBeGreaterThanOrEqual(56);
  expect(paper.y + paper.height).toBeLessThanOrEqual(over.y);
  await shot(page, 'keyboard-open-tr');
});

test('every control of the drawing is at least 44 x 44 px and inside the page, in both languages, with and without Pro', async ({ page, isMobile }) => {
  for (const [locale, pro] of [['tr', true], ['en', true], ['tr', false]] as const) {
    const { at } = await draw(page, { locale, pro });
    for (const [x, z] of [[1, 1], [6, 1], [6, 5]] as const) { const p = await at(x, z); await (isMobile ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y)); }
    await expect(corners(page)).toHaveCount(3);
    const bar = page.getByTestId('draw-bar');
    const check = async () => {
      const outer = (await bar.boundingBox())!;
      for (const one of await bar.getByRole('button').all()) {
        const box = (await one.boundingBox())!;
        const name = await one.evaluate((e) => e.outerHTML.slice(0, 120));
        expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44);
        expect(await one.evaluate((e) => e.scrollWidth - e.clientWidth), name).toBeLessThanOrEqual(0);
        expect(box.height, name).toBeLessThanOrEqual(48);
        expect(box.x, name).toBeGreaterThanOrEqual(outer.x - 0.5);
        expect(box.x + box.width, name).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
      }
    };
    const name = `drawing-${locale}${pro ? '' : '-not-pro'}`;
    await check();
    await shot(page, name);
    if (isMobile) {
      await button(page, locale === 'tr' ? 'Araçlar' : 'Tools').tap();
      await check();
      await page.getByLabel(locale === 'tr' ? /^Uzunluk \(/ : /^Length \(/).fill('38');
      await check();
      await button(page, locale === 'tr' ? 'Araçlar' : 'Tools').tap();
      await check();
      await shot(page, `${name}-tools`);
    }
  }
});

test('a weak phone keeps up: 40 corners and a processor six times slower', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'a phone');
  const { headers } = await user(page, { pro: true });
  const { id } = (await (await page.request.get('/api/v1/users/me', { headers })).json()) as { id: string };
  await page.evaluate((userId) => {
    const points = Array.from({ length: 39 }, (_, i) => [0.5 + i * 0.28, i % 2 === 0 ? 1 : 3]);
    sessionStorage.setItem('keyif.rooms.draft.v1', JSON.stringify({ userId, draft: { mode: 'freeform', name: 'Oda', ceilingCm: '270', widthCm: '400', depthCm: '300', quickOpenings: [], points, closed: false, freeformOpenings: [], structures: null } }));
  }, id);
  await page.reload();
  await expect(corners(page)).toHaveCount(39);
  await sheetOf(page).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const box = (await sheetOf(page).boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  const { send } = await fingers(page);
  const y = box.y + box.height * 0.7;
  await send('touchStart', { x: box.x + 60, y });
  await expect(page.getByTestId('loupe')).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { frames: number[] };
    w.frames = [];
    let last = performance.now();
    const step = (now: number) => { w.frames.push(now - last); last = now; requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  for (let i = 0; i < 60; i++) await send('touchMove', { x: box.x + 60 + i * 4, y: y + (i % 7) });
  const frames = (await page.evaluate(() => (window as unknown as { frames: number[] }).frames)).slice(1).sort((a, b) => a - b);
  await send('touchEnd');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const middle = frames[Math.floor(frames.length / 2)]!;
  console.log(`frames ${frames.length}, middle ${middle.toFixed(1)} ms, slowest of 20 ${frames[Math.floor(frames.length * 0.95)]!.toFixed(1)} ms`);
  expect(middle).toBeLessThan(50);
});

test('in a narrow room the length of the wall being placed keeps off the length of the opposite wall', async ({ page, isMobile }) => {
  const { at } = await draw(page);
  const go = async (x: number, z: number, press: boolean) => {
    const p = await at(x, z);
    if (isMobile && press) return page.touchscreen.tap(p.x, p.y);
    await page.mouse.move(p.x, p.y);
    if (press) await page.mouse.click(p.x, p.y);
  };
  for (const [x, z] of [[3, 4], [8, 4], [8, 4.7]] as const) await go(x, z, true);
  await expect(corners(page)).toHaveCount(3);
  if (isMobile) {
    // A finger only: the length is typed in the bar, and the arrows are there while it is.
    await page.getByLabel('Uzunluk (mm)', { exact: true }).tap();
    await page.getByLabel('Uzunluk (mm)', { exact: true }).fill('5000');
    await button(page, 'Sola').tap();
  } else await go(3, 4.7, false);
  const live = page.getByTestId('live-length');
  await expect(live).toBeVisible();
  // The box of the letters: the browser's own also has the light outline around them, 2 px on every side.
  const letters = async (label: Locator) => {
    const box = (await label.boundingBox())!;
    return { left: box.x + 2, right: box.x + box.width - 2, top: box.y + 2, bottom: box.y + box.height - 2 };
  };
  const mine = await letters(live);
  const others = await lengths(page).all();
  expect(others.length).toBeGreaterThan(0);
  for (const label of others) {
    const other = await letters(label);
    expect(mine.left < other.right && other.left < mine.right && mine.top < other.bottom && other.top < mine.bottom, JSON.stringify({ mine, other })).toBe(false);
  }
  await shot(page, 'narrow-room-tr', false);
});
