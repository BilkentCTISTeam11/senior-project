import { expect, test, type Locator, type Page } from '@playwright/test';
import type { SceneDocument } from '@keyif/scene-schema';
import { editorWith, shot } from './mmInput';

/** docs/tasks/pro/PRO-V2-12-electrical-plan.md, PR 2: the panel "Elektrik" in the editor. Run with playwright.electrical.config.ts. */
const words = {
  tr: { menu: 'Özelleştir', title: 'Elektrik', socket: 'Priz', switch: 'Anahtar', wall: 'Duvar', add: 'Duvara ekle: Priz', left: 'Soldan (mm)', right: 'Sağdan (mm)', height: 'Yükseklik (mm)', nudge: '10 mm sağa', remove: 'Sil', undo: 'Geri al', done: 'Bitti', which: 'Hangisi?', behind: 'Açılan kapının arkasında kalabilir.', inDoor: 'Burada kapı, pencere ya da boşluk var.' },
  en: { menu: 'Customize', title: 'Electrical', socket: 'Socket', switch: 'Switch', wall: 'Wall', add: 'Add to the wall: Socket', left: 'From the left (mm)', right: 'From the right (mm)', height: 'Height (mm)', nudge: '10 mm right', remove: 'Delete', undo: 'Undo', done: 'Done', which: 'Which one?', behind: 'It may be behind the open door.', inDoor: 'There is a door, a window or an opening here.' },
} as const;
/** The room of `editorWith` is 4203 x 3600 mm. The door is in the wall at the top, its hinge on the left. */
const furnished = {
  openings: [{ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'INWARD_LEFT' }],
  structures: [{ id: 'w1', kind: 'WALL', shape: 'RECT', x: 2, z: 2, width: 1.5, depth: 0.1, rotationY: 0 }],
};

async function start(page: Page, locale: 'tr' | 'en') {
  const w = words[locale];
  await editorWith(page, furnished, { pro: true, locale });
  await page.getByRole('button', { name: w.menu, exact: true }).click();
  await page.getByRole('menuitem', { name: w.title, exact: true }).click();
  const panel = page.getByRole('dialog', { name: w.title });
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('electrical-layer')).toBeAttached();
  /** Metres of the room in pixels of the page. */
  const at = (x: number, z: number) => page.getByTestId('floor-plan').evaluate((svg, [px, pz]) => {
    const m = (svg as unknown as SVGSVGElement).getScreenCTM()!;
    return { x: m.a * px! + m.e, y: m.d * pz! + m.f };
  }, [x, z]);
  const saved = async () => {
    const id = new URL(page.url()).pathname.split('/').pop(), token = await page.evaluate(() => (JSON.parse(localStorage.getItem('keyif.auth')!) as { state: { accessToken: string } }).state.accessToken);
    return ((await (await page.request.get(`/api/v1/designs/${id}`, { headers: { Authorization: `Bearer ${token}` } })).json()) as { scene: SceneDocument }).scene.electrical?.points ?? [];
  };
  const middle = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  return { w, panel, at, saved, middle, spots: page.getByTestId('electrical-point').getByRole('button') };
}

for (const locale of ['tr', 'en'] as const) {
  test(`place, type, save (${locale})`, async ({ page, isMobile }) => {
    const { w, panel, at, saved, spots } = await start(page, locale);
    await shot(page, `electrical-empty-${locale}`, false);
    const press = async (x: number, z: number) => { const p = await at(x, z); await (isMobile ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y)); };
    const kind = (name: string) => panel.getByRole('button', { name, exact: true });
    await (isMobile ? kind(w.switch).tap() : kind(w.switch).click());
    if (isMobile) await expect(page.getByTestId('editor-sheet-panel')).toHaveAttribute('data-snap', 'small');
    // In the doorway it is refused, and the kind stays chosen.
    await press(1.9, 0.1);
    await expect(page.getByTestId('electrical-toolbar').getByText(w.inDoor)).toBeVisible();
    await shot(page, `electrical-refused-${locale}`, false);
    await expect(spots).toHaveCount(0);
    // Left of the door, where its leaf can be.
    await press(1.2, 0.1);
    await expect(spots).toHaveCount(1);
    const card = panel.getByTestId('electrical-card');
    await expect(card.getByText(w.behind)).toBeVisible();
    await shot(page, `electrical-card-${locale}`, false);

    const left = card.getByLabel(w.left, { exact: true }), right = card.getByLabel(w.right, { exact: true });
    await left.fill('3205');
    await left.press('Enter');
    await expect(right).toHaveValue('998');
    await expect(card.getByText(w.behind)).toHaveCount(0);
    await card.getByLabel(w.height, { exact: true }).fill('1053');
    await card.getByRole('button', { name: w.nudge }).click(); // the length counts, and the press is not lost
    await expect(left).toHaveValue('3215');
    await expect.poll(saved, { timeout: 20_000 }).toMatchObject([{ kind: 'SWITCH', along: 3.215, height: 1.053 }]);

    await card.getByRole('button', { name: w.remove, exact: true }).click();
    await expect(spots).toHaveCount(0);
    await shot(page, `electrical-deleted-${locale}`, false);
    await panel.getByRole('button', { name: w.undo }).click();
    await expect(spots).toHaveCount(1);
    await page.reload();
    await page.getByRole('button', { name: w.menu, exact: true }).click();
    await page.getByRole('menuitem', { name: w.title, exact: true }).click();
    await expect(spots).toHaveCount(1);
  });

  test(`round a corner, and two symbols close together (${locale})`, async ({ page, isMobile }) => {
    const { w, panel, at, saved, middle, spots } = await start(page, locale);
    for (const name of [w.socket, w.switch]) {
      await panel.getByRole('button', { name, exact: true }).click();
      if (isMobile) await page.getByTestId('sheet-handle').press('End');
      await panel.getByTestId('electrical-add-to-wall').getByRole('combobox').selectOption({ index: 1 });
      await panel.getByRole('button', { name: new RegExp(`: ${name}$`) }).click();
    }
    await expect(spots).toHaveCount(2);
    await panel.getByRole('button', { name: w.done }).click();
    if (isMobile) {
      await page.getByTestId('sheet-handle').press('Home');
      // It slides down; a tap before that is one on the sheet.
      await expect.poll(async () => (await page.getByTestId('editor-sheet-panel').boundingBox())!.y).toBeGreaterThan(740);
    }
    const p = await middle(spots.first());
    await (isMobile ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
    const list = page.getByTestId('electrical-choices');
    await expect(list.getByRole('button')).toHaveCount(2);
    for (const button of await list.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await shot(page, `electrical-two-${locale}`, false);
    await list.getByRole('button').first().click();
    await expect(list).toHaveCount(0);

    // From the wall on the right round the corner to the one at the bottom.
    const from = await middle(page.locator('[data-testid="electrical-point"][data-selected] [role="button"]')), corner = await at(4.1, 3.4), to = await at(3, 3.5);
    if (isMobile) {
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
      await touch('touchStart', [from]);
      for (const q of [corner, to]) await touch('touchMove', [q]);
      await expect(page.getByTestId('electrical-ghost')).toBeAttached();
      await touch('touchEnd', []);
    } else {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(corner.x, corner.y, { steps: 5 });
      await page.mouse.move(to.x, to.y, { steps: 5 });
      await shot(page, `electrical-drag-${locale}`, false);
      await page.mouse.up();
    }
    await expect.poll(async () => new Set((await saved()).map((q) => JSON.stringify(q.on))).size, { timeout: 20_000 }).toBe(2);
    const moved = (await saved()).find((q) => q.kind === 'SOCKET')!;
    expect(Math.abs(moved.along - 1.2)).toBeLessThan(0.1);
    await shot(page, `electrical-moved-${locale}`, false);
  });
}

test('the plan stands beside the panel, and goes back to its place', async ({ page, isMobile }) => {
  test.skip(isMobile, 'on a phone the panel is below the plan');
  await editorWith(page, furnished, { pro: true });
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole('button', { name: 'Kamera', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Plan', exact: true }).click();
  const plan = page.getByTestId('floor-plan'), panel = page.getByTestId('editor-sheet-panel');
  /** The right end of the room on the page. */
  const right = () => plan.evaluate((svg) => { const m = (svg as unknown as SVGSVGElement).getScreenCTM()!; return m.a * 4.203 + m.e; });
  const before = await right();
  await shot(page, 'electrical-beside-1-before', false);
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Elektrik', exact: true }).click();
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape'); // nothing is begun: this closes the panel
  await expect(panel).toHaveCount(0);
  await page.getByRole('button', { name: 'Özelleştir', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Elektrik', exact: true }).click();
  await expect(panel).toBeVisible();
  await shot(page, 'electrical-beside-2-open', false);
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 768 });
    expect(await right(), String(width)).toBeLessThan((await panel.boundingBox())!.x);
  }
  await page.setViewportSize({ width: 1024, height: 768 });
  await panel.getByRole('button', { name: 'Kapat' }).click();
  await expect(panel).toHaveCount(0);
  await shot(page, 'electrical-beside-3-closed', false);
  expect(await right()).toBeCloseTo(before, 1);
});

test('with the keyboard only', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a keyboard');
  const { panel, saved, spots } = await start(page, 'tr');
  const key = (...keys: string[]) => keys.reduce<Promise<void>>((before, k) => before.then(() => page.keyboard.press(k)), Promise.resolve());
  const card = panel.getByTestId('electrical-card').getByRole('heading');
  // The panel has the focus when it opens: its X, "mm", "cm", then the first kind.
  await expect(panel).toBeFocused();
  await key('Tab', 'Tab', 'Tab', 'Tab');
  const socket = panel.getByRole('button', { name: 'Priz', exact: true });
  await expect(socket).toBeFocused();
  await key('Enter');
  await expect(panel.getByTestId('electrical-add-to-wall')).toBeVisible();
  // Past the other eleven kinds to the wall, then the button. Escape there gives the focus back to the kind.
  await key(...Array<string>(12).fill('Tab'));
  await expect(panel.getByTestId('electrical-add-to-wall').getByRole('combobox')).toBeFocused();
  await key('Tab');
  await expect(panel.getByRole('button', { name: 'Duvara ekle: Priz' })).toBeFocused();
  await key('Escape');
  await expect(socket).toBeFocused();
  await key('Enter', ...Array<string>(13).fill('Tab'), 'Enter');
  await expect(card).toBeFocused();
  await shot(page, 'electrical-focus-card', false);
  await key('Tab');
  await expect(panel.getByRole('button', { name: 'Bitti' })).toBeFocused();
  await key('Enter');
  const row = panel.getByRole('button', { name: /^Priz, Duvar 1/ });
  await expect(row).toBeFocused();

  // Backwards out of the panel is the plan, its only point first.
  const back = 12 + 2 + 1 + 1; // the kinds, mm | cm, the X, and the panel itself
  for (let i = 0; i < back + 8 && !(await spots.first().evaluate((e) => e === document.activeElement)); i++) await key('Shift+Tab');
  await expect(spots.first()).toBeFocused();
  const before = (await spots.first().boundingBox())!;
  await key('Shift+ArrowRight', 'ArrowRight');
  expect((await spots.first().boundingBox())!.x).toBeGreaterThan(before.x);
  await expect(spots.first()).toBeFocused();
  await shot(page, 'electrical-focus', false);
  await expect.poll(saved, { timeout: 20_000 }).toHaveLength(1);
  await key('Delete');
  await expect(spots).toHaveCount(0);
  await expect(page.getByTestId('electrical-deleted').getByRole('button')).toBeFocused();
  await key('Enter');
  await expect(spots).toHaveCount(1);
  await expect(card).toBeFocused();
  await key('Escape');
  await expect(page.getByTestId('electrical-layer')).toHaveCount(0);
});
