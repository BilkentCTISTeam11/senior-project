import { expect, test, type Page } from '@playwright/test';

const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function setup(page: Page) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Walkthrough Test', email: `e2e-walk-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const room = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: { name: 'Walk room', width: 4, depth: 3.5, ceilingHeight: 2.7, openings: [] },
  });
  expect(room.ok()).toBeTruthy();
  const roomId = ((await room.json()) as { id: string }).id;
  const design = await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Walk design' } });
  expect(design.ok()).toBeTruthy();
  const designId = ((await design.json()) as { id: string }).id;
  await page.goto('/');
  await page.evaluate((token) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 })), accessToken);
  return designId;
}

/** The tour starts from the first entry of the Kamera menu. */
async function enterTour(page: Page) {
  await page.getByRole('button', { name: 'Kamera', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Odada gez' }).click();
}

test('walkthrough controls mirror keyboard input and reset safely', async ({ page }) => {
  test.setTimeout(60_000);
  const designId = await setup(page);
  await page.goto(`/editor/${designId}`);
  await enterTour(page);

  const joystick = page.getByRole('group', { name: 'Hareket joystick\'i' });
  const left = page.getByRole('button', { name: 'Sola dön' });
  const right = page.getByRole('button', { name: 'Sağa dön' });
  const run = page.getByRole('button', { name: 'Koş' });
  await expect(joystick).toBeVisible();
  await expect(left).toBeVisible();
  await expect(right).toBeVisible();
  await expect(run).toBeVisible();

  // The on-screen controls render at once, the key listener only when the canvas scene has mounted
  // (slow under software WebGL): keep pressing until the first press registers.
  await expect(async () => {
    await page.keyboard.down('z');
    await expect(left).toHaveAttribute('aria-pressed', 'true', { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await page.keyboard.up('z');
  await expect(left).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.down('c');
  await expect(right).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('c');
  await expect(right).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.down('Shift');
  await expect(run).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Shift');
  await expect(run).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.down('w');
  await expect(joystick).toHaveAttribute('data-dir', 'forward');
  await page.keyboard.up('w');
  await expect(joystick).toHaveAttribute('data-dir', 'idle');

  const box = await joystick.boundingBox();
  expect(box).not.toBeNull();
  await joystick.dispatchEvent('pointerdown', { pointerId: 7, pointerType: 'touch', clientX: box!.x + box!.width / 2, clientY: box!.y + box!.height / 2 });
  await joystick.dispatchEvent('pointermove', { pointerId: 7, pointerType: 'touch', clientX: box!.x + box!.width / 2, clientY: box!.y + 8 });
  await expect(joystick).toHaveAttribute('data-dir', 'forward');
  await joystick.dispatchEvent('pointerup', { pointerId: 7, pointerType: 'touch' });
  await expect(joystick).toHaveAttribute('data-dir', 'idle');

  await page.getByRole('button', { name: 'Turdan çık' }).click();
  await expect(page.getByRole('button', { name: 'Kamera', exact: true })).toBeVisible();
});

test('a tour ended mid-press does not restart walking, and the cost summary owns Escape and the keys', async ({ page }) => {
  test.setTimeout(60_000);
  const designId = await setup(page);
  await page.goto(`/editor/${designId}`);
  await enterTour(page);

  const joystick = page.getByRole('group', { name: 'Hareket joystick\'i' });
  const left = page.getByRole('button', { name: 'Sola dön' });
  const right = page.getByRole('button', { name: 'Sağa dön' });
  await expect(joystick).toBeVisible();

  // A pressed on-screen button reads as pressed, not just to the accessibility tree.
  const idle = await left.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.keyboard.down('z');
  await expect(left).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => left.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(idle);
  await page.keyboard.up('z');

  // Space holds a turn on a focused button; two held buttons cancel and leave no residue.
  await left.focus();
  await page.keyboard.down('Space');
  await expect(left).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Space');
  await expect(left).toHaveAttribute('aria-pressed', 'false');
  await right.focus();
  await page.keyboard.down('Enter');
  await expect(right).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Enter');
  await expect(right).toHaveAttribute('aria-pressed', 'false');

  // Leave the tour with W still down, come back: the joystick must be idle.
  await page.keyboard.down('w');
  await expect(joystick).toHaveAttribute('data-dir', 'forward');
  await page.getByRole('button', { name: 'Turdan çık' }).click();
  await page.keyboard.up('w');
  await enterTour(page);
  await expect(joystick).toHaveAttribute('data-dir', 'idle');

  // The cost summary over the tour: W does not walk behind it, the first Escape closes it, the second leaves.
  await page.getByTestId('running-total').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.down('w');
  await expect(joystick).toHaveAttribute('data-dir', 'idle');
  await page.keyboard.up('w');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(joystick).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Kamera', exact: true })).toBeVisible();
});

test('turning the view by dragging shows the matching turn button pressed', async ({ page }) => {
  test.setTimeout(60_000);
  const designId = await setup(page);
  await page.goto(`/editor/${designId}`);
  await enterTour(page);

  const left = page.getByRole('button', { name: 'Sola dön' });
  const right = page.getByRole('button', { name: 'Sağa dön' });
  const canvas = page.locator('canvas').first();
  await expect(left).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const y = box!.y + box!.height / 2;
  let x = box!.x + box!.width / 2;

  // A finger dragging the canvas turns the view the way the mouse does under pointer lock. Keep
  // dragging while asserting: the button is held only briefly after each turning frame.
  const drag = async (step: number, pressed: typeof left, other: typeof left) => {
    await canvas.dispatchEvent('pointerdown', { pointerId: 9, pointerType: 'touch', clientX: x, clientY: y });
    await expect(async () => {
      x += step;
      await canvas.dispatchEvent('pointermove', { pointerId: 9, pointerType: 'touch', clientX: x, clientY: y });
      await expect(pressed).toHaveAttribute('aria-pressed', 'true', { timeout: 400 });
    }).toPass({ timeout: 30_000 });
    await expect(other).toHaveAttribute('aria-pressed', 'false');
    await canvas.dispatchEvent('pointerup', { pointerId: 9, pointerType: 'touch', clientX: x, clientY: y });
    // Standing still lets go again.
    await expect(pressed).toHaveAttribute('aria-pressed', 'false');
  };
  await drag(6, right, left); // finger right: the view turns right
  await drag(-6, left, right); // finger left: the view turns left
});

/**
 * Pointer lock cannot be granted in headless Chromium, so the page's lock API is simulated: the
 * lock element is overridden and `pointerlockchange` / `pointerlockerror` are dispatched, which is
 * exactly what the browser does around a real lock.
 */
async function simulateLock(page: Page, mode: 'lock' | 'unlock' | 'error' | 'stubRequest') {
  await page.evaluate((m) => {
    const canvas = document.querySelector('canvas');
    const setLock = (el: Element | null) =>
      Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => el });
    if (m === 'stubRequest') {
      // "Devam et" asks the canvas for the lock again; grant it like a browser would after a click.
      HTMLCanvasElement.prototype.requestPointerLock = function () {
        setLock(this);
        document.dispatchEvent(new Event('pointerlockchange'));
      } as typeof HTMLCanvasElement.prototype.requestPointerLock;
      return;
    }
    if (m === 'error') return void document.dispatchEvent(new Event('pointerlockerror'));
    setLock(m === 'lock' ? canvas : null);
    document.dispatchEvent(new Event('pointerlockchange'));
  }, mode);
}

test('losing the pointer lock pauses the tour with a cursor-friendly card; resume, Q and Esc work', async ({ page }) => {
  test.setTimeout(60_000);
  const designId = await setup(page);
  await page.goto(`/editor/${designId}`);
  await enterTour(page);
  await expect(page.getByRole('group', { name: 'Hareket joystick\'i' })).toBeVisible();
  await simulateLock(page, 'stubRequest');

  // The lock listeners attach when the canvas scene has mounted: keep dispatching until it reacts.
  await expect(async () => {
    await simulateLock(page, 'lock');
    await expect(page.getByTestId('walkthrough-keys')).toHaveText('Esc: duraklat · Q: çık', { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // First Esc: the browser releases the lock; the pause card appears with focus on "Devam et".
  await simulateLock(page, 'unlock');
  const card = page.getByRole('dialog', { name: 'Yürüyüş duraklatıldı' });
  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: 'Devam et' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(card.getByRole('button', { name: 'Yürüyüşten çık' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(card.getByRole('button', { name: 'Devam et' })).toBeFocused();

  // Resume re-locks; the card goes away.
  await card.getByRole('button', { name: 'Devam et' }).click();
  await expect(card).toHaveCount(0);

  // Q leaves straight from the locked state, without a mouse click.
  await page.keyboard.press('q');
  await expect(page.getByRole('button', { name: 'Kamera', exact: true })).toBeVisible();

  // Second round: lock, pause, then a second Esc leaves.
  await enterTour(page);
  await expect(async () => {
    await simulateLock(page, 'lock');
    await expect(page.getByTestId('walkthrough-keys')).toHaveText('Esc: duraklat · Q: çık', { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await simulateLock(page, 'unlock');
  await expect(page.getByRole('dialog', { name: 'Yürüyüş duraklatıldı' })).toBeVisible();
  await page.waitForTimeout(400); // past the window in which the releasing Esc itself may still arrive
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Kamera', exact: true })).toBeVisible();
});

test('a refused pointer lock falls back to drag-to-look with the exit pill intact', async ({ page }) => {
  test.setTimeout(60_000);
  const designId = await setup(page);
  await page.goto(`/editor/${designId}`);
  await enterTour(page);
  await expect(page.getByRole('group', { name: 'Hareket joystick\'i' })).toBeVisible();

  await expect(async () => {
    await simulateLock(page, 'error');
    await expect(page.getByText('Bakmak için sürükle')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('walkthrough-keys')).toHaveText('Esc: çık · Q: çık');
  await page.getByRole('button', { name: 'Turdan çık' }).click();
  await expect(page.getByRole('button', { name: 'Kamera', exact: true })).toBeVisible();
});
