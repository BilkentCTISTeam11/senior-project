import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * GENEL-09: the selection bar's handle, "Görünümü sıfırla" and sharing a picture inside the app, on phone sizes. Needs the running dev stack
 * and the seeded database. For the app the page runs in a simulated WebView: the test process holds the app's real receiver
 * (apps/mobile/src/editor/imageTransfer.ts). EDITOR_PHONE_SHOTS=<dir> writes pictures.
 */
const shots = process.env.EDITOR_PHONE_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' });
};
const PHONES = [{ width: 360, height: 740 }, { width: 390, height: 844 }, { width: 430, height: 932 }];
const stamp = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
type Polygon = [number, number][];
const ROOMS: { name: string; polygon: Polygon; height: number }[] = [
  { name: 'square', polygon: [[0, 0], [4, 0], [4, 4], [0, 4]], height: 2.7 },
  { name: 'long', polygon: [[0, 0], [10, 0], [10, 2.5], [0, 2.5]], height: 2.7 },
  { name: 'L', polygon: [[0, 0], [6, 0], [6, 2.5], [2.5, 2.5], [2.5, 7], [0, 7]], height: 2.7 },
  { name: 'high', polygon: [[0, 0], [3, 0], [3, 3], [0, 3]], height: 4.5 },
];

test.skip(({ isMobile }) => isMobile, 'sets its own phone sizes: once is enough');
test.setTimeout(240_000);

/** Runs `fn` with the editor store and the r3f root state inside the page (see shell-selection.spec.ts). */
async function inPage<T, A>(page: Page, fn: string, arg?: A): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const resources = performance.getEntriesByType('resource').map((e) => e.name);
      const { useEditorStore } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/src/editor/editor.store.ts'))!);
      const { _roots } = await import(/* @vite-ignore */ resources.find((n) => n.includes('/@react-three_fiber.js'))!);
      const root = [...document.querySelectorAll('canvas')].map((canvas) => _roots.get(canvas)?.store.getState()).find((state) => state?.scene);
      return new Function('store', 'root', 'arg', fn)(useEditorStore, root, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

/** A 5.2 x 4.1 m room with a door, a window and a chair. */
async function setup(page: Page, app?: { shareImage?: boolean }) {
  const registration = await page.request.post('/api/v1/auth/register', {
    data: { name: 'Telefon', email: `phone-${stamp()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(registration.ok()).toBeTruthy();
  const { accessToken } = (await registration.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = await page.request.post('/api/v1/rooms/rect', {
    headers,
    data: {
      name: 'Telefon odası', ceilingHeight: 2.7, width: 5.2, depth: 4.1,
      openings: [
        { wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.5, swing: 'INWARD_LEFT' },
        { wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.5, swing: 'NONE' },
      ],
    },
  });
  expect(created.ok()).toBeTruthy();
  const { id: roomId } = (await created.json()) as { id: string };
  const { document: doc } = (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as { document: { openings: { id: string; type: string }[] } };
  const { id: designId, version } = (await (await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Salon' } })).json()) as { id: string; version: number };
  const { id: chairId } = (await (await page.request.get('/api/v1/products/ince-ahsap-sandalye')).json()) as { id: string };
  const save = await page.request.put(`/api/v1/designs/${designId}`, {
    headers,
    data: {
      baseVersion: version,
      scene: {
        schemaVersion: 1, roomId,
        items: [{ id: 'chair-1', productId: chairId, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }],
      },
    },
  });
  expect(save.ok()).toBeTruthy();
  await page.addInitScript(
    ({ token, app }) => {
      performance.setResourceTimingBufferSize(10_000);
      if (!app) return localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
      const w = window as unknown as Record<string, unknown>;
      w.__KEYIF_HOST__ = { accessToken: token, locale: 'tr', ...app };
      w.ReactNativeWebView = { postMessage: (text: string) => void (w.__toApp as (text: string) => Promise<void>)(text) };
    },
    { token: accessToken, app },
  );
  await page.goto(`/editor/${designId}`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => inPage<boolean>(page, 'return Boolean(root && root.scene && store.getState().scene)'), { timeout: 30_000 }).toBe(true);
  return { door: doc.openings.find((o) => o.type === 'DOOR')!.id, window: doc.openings.find((o) => o.type === 'WINDOW')!.id };
}

/** Waits until the camera rests. */
async function settle(page: Page) {
  const pose = () => inPage<string>(page, 'return JSON.stringify([root.camera.position.toArray(), root.camera.quaternion.toArray(), root.size.width, root.camera.zoom])');
  let last = '';
  await expect.poll(async () => { const now = await pose(); const still = now === last; last = now; return still; }, { timeout: 20_000, intervals: [250] }).toBe(true);
}

/** Every corner of the room, floor and ceiling, in CSS px of the page. */
const corners = (page: Page) =>
  inPage<{ x: number; y: number }[]>(page, `
    const room = store.getState().room; const rect = root.gl.domElement.getBoundingClientRect();
    return room.floorPolygon.flatMap(([x, z]) => [0, room.ceilingHeight].map((y) => {
      const v = root.camera.position.clone().set(x, y, z).project(root.camera);
      return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
    }));`);

test('the handle of the selection bar is at its left edge, in the middle, for everything that can be selected', async ({ page }) => {
  await page.setViewportSize(PHONES[1]!);
  const ids = await setup(page);
  for (const size of [...PHONES, { width: 1280, height: 800 }]) {
    await page.setViewportSize(size);
    for (const [name, select] of [
      ['door', `store.getState().selectShell({ kind: 'opening', id: '${ids.door}' })`],
      ['window', `store.getState().selectShell({ kind: 'opening', id: '${ids.window}' })`],
      ['wall', `store.getState().selectShell({ kind: 'wall', index: 0 })`],
      ['product', `store.getState().select('chair-1')`],
    ] as const) {
      await inPage(page, select);
      const bar = page.getByRole('toolbar');
      await expect(bar).toBeVisible();
      await page.waitForTimeout(300);
      await shot(page, `cubuk-${name}-${size.width}`);
      const measured = await bar.evaluate((el) => {
        const box = (r: DOMRect) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
        const buttons = [...el.querySelectorAll('button')].map((b) => box(b.getBoundingClientRect()));
        return { bar: box(el.getBoundingClientRect()), handle: buttons[0]!, buttons };
      });
      const where = `${name} at ${size.width} px`;
      const { bar: b, handle, buttons } = measured;
      console.log(`${where}: handle ${(handle.left - b.left).toFixed(1)} px from the left, ${((handle.top + handle.bottom - b.top - b.bottom) / 2).toFixed(1)} px from the middle, bar ${(b.right - b.left).toFixed(0)}x${(b.bottom - b.top).toFixed(0)}`);
      expect.soft(handle.left - b.left, where).toBeCloseTo(5, 0); // padding and border
      expect.soft((handle.top + handle.bottom) / 2, where).toBeCloseTo((b.top + b.bottom) / 2, 0);
      for (const button of buttons) {
        expect.soft(button.left, where).toBeGreaterThanOrEqual(0);
        expect.soft(button.right, where).toBeLessThanOrEqual(size.width);
      }
    }
  }
});

test('reset shows the whole room in the free part of a phone screen', async ({ page }) => {
  await page.setViewportSize(PHONES[1]!);
  await setup(page);
  for (const size of PHONES) {
    await page.setViewportSize(size);
    for (const mode of ['ORBIT', 'DOLLHOUSE', 'TOP_3D', 'TOP_DOWN']) {
      await inPage(page, 'store.getState().setCameraMode(arg)', mode);
      await expect.poll(() => inPage<boolean>(page, 'return Boolean(root && root.scene && Boolean(root.camera.isOrthographicCamera) === (arg === "TOP_DOWN"))', mode), { timeout: 30_000 }).toBe(true);
      for (const room of ROOMS) {
        await inPage(page, 'const s = store.getState(); s.setRoom({ ...s.room, openings: [], floorPolygon: arg.polygon, ceilingHeight: arg.height });', room);
        await page.getByRole('button', { name: 'Görünümü sıfırla' }).click();
        await settle(page);
        const seen = await corners(page);
        const where = `${mode}, ${room.name} room, ${size.width} px`;
        const box = { left: Math.min(...seen.map((p) => p.x)), right: Math.max(...seen.map((p) => p.x)), top: Math.min(...seen.map((p) => p.y)), bottom: Math.max(...seen.map((p) => p.y)) };
        console.log(`${where}: ${JSON.stringify(box, (_k, v: unknown) => (typeof v === 'number' ? Math.round(v) : v))}`);
        if (mode === 'ORBIT' || room.name === 'L') await shot(page, `sifirla-${mode}-${room.name}-${size.width}`);
        // Nothing under the controls themselves, measured on the page.
        const tools = (await page.getByRole('button', { name: 'Görünümü sıfırla' }).boundingBox())!;
        expect.soft(box.left, where).toBeGreaterThanOrEqual(0);
        expect.soft(box.right, where).toBeLessThanOrEqual(size.width - 60);
        expect.soft(box.top, where).toBeGreaterThanOrEqual(56);
        expect.soft(box.bottom, where).toBeLessThanOrEqual(tools.y);
      }
    }
  }
});

test('reset keeps the exact desktop view of a room that was fully visible', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setup(page);
  await page.getByRole('button', { name: 'Görünümü sıfırla' }).click();
  await settle(page);
  await shot(page, 'sifirla-masaustu-1280');
  const position = await inPage<number[]>(page, 'return root.camera.position.toArray()');
  const dist = 5.2 * 1.35;
  [2.6 + dist * 0.55, 2.7 * 0.9 + dist * 0.35, 2.05 + dist * 0.85].forEach((value, i) => expect(position[i]).toBeCloseTo(value, 6));
});

test.describe('a picture inside the app', () => {
  interface Transfer { receive: (m: unknown) => void }
  interface Image { filename: string; base64: string }
  /** The app's side, in this process. `lose` drops the message with that number. */
  async function app(page: Page, state: { lose?: number }) {
    const from = '../../mobile/src/editor/';
    const { createImageTransfer } = (await import(`${from}imageTransfer.ts`)) as { createImageTransfer: (o: { send: (m: unknown) => void; deliver: (i: Image) => Promise<void>; busy: () => boolean }) => Transfer };
    const { parseWebToHost } = (await import(`${from}protocol.ts`)) as { parseWebToHost: (raw: string) => { type: string } | null };
    const { hostMessageScript } = (await import('../../mobile/src/embed/bridge.ts' as string)) as { hostMessageScript: (m: unknown, origin: string) => string };
    const images: Image[] = [];
    const sizes: number[] = [];
    const origin = new URL(test.info().project.use.baseURL!).origin;
    const transfer = createImageTransfer({
      send: (message) => void page.evaluate(hostMessageScript(message, origin)).catch(() => {}),
      deliver: async (image) => void images.push(image),
      lost: () => {},
      busy: () => false,
    });
    await page.exposeBinding('__toApp', (_source, text: string) => {
      const message = parseWebToHost(text);
      if (message?.type !== 'image/begin' && message?.type !== 'image/chunk' && message?.type !== 'image/end') return;
      sizes.push(text.length);
      if (sizes.length - 1 === state.lose) return;
      transfer.receive(message);
    });
    return { images, sizes };
  }
  async function shareImage(page: Page) {
    if (!(await page.getByRole('dialog', { name: /Paylaş/ }).isVisible())) {
      await page.getByRole('button', { name: 'Menü' }).click();
      await page.getByRole('button', { name: 'Paylaş', exact: true }).click();
      await page.getByRole('tab', { name: 'Görüntü', exact: true }).click();
    }
    await page.getByRole('button', { name: 'Görüntü olarak paylaş' }).click();
  }

  test('reaches the app; a lost part is reported and the next try works', async ({ page }) => {
    await page.setViewportSize(PHONES[1]!);
    const state: { lose?: number } = { lose: 2 };
    const { images, sizes } = await app(page, state);
    await setup(page, { shareImage: true });
    await shareImage(page);
    await expect(page.getByRole('alert').filter({ hasText: 'Görüntü uygulamaya aktarılamadı' })).toBeVisible({ timeout: 20_000 });
    await shot(page, 'paylas-kopan-aktarim-390');
    expect(images).toHaveLength(0);
    state.lose = undefined;
    sizes.length = 0;
    await shareImage(page);
    await expect.poll(() => images.length, { timeout: 20_000 }).toBe(1);
    await expect(page.getByRole('alert').filter({ hasText: 'aktarılamadı' })).toHaveCount(0);
    const png = Buffer.from(images[0]!.base64, 'base64');
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.subarray(-8, -4).toString()).toBe('IEND');
    expect(Math.max(...sizes)).toBeLessThanOrEqual(32 * 1024);

    // Several MB through the same code: noise does not compress.
    const sent = await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(1600, 1200);
      const context = canvas.getContext('2d')!;
      const data = context.createImageData(1600, 1200);
      for (let i = 0; i < data.data.length; i += 65_536) crypto.getRandomValues(data.data.subarray(i, i + 65_536));
      for (let i = 3; i < data.data.length; i += 4) data.data[i] = 255;
      context.putImageData(data, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/editor/share/image.ts'))!;
      const started = performance.now();
      await ((await import(/* @vite-ignore */ url)) as { deliverImage: (b: Blob, t: string) => Promise<void> }).deliverImage(blob, 'Büyük');
      const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
      return { size: blob.size, ms: performance.now() - started, sha: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('') };
    });
    const { createHash } = await import('node:crypto');
    console.log(`big picture: ${(sent.size / 1e6).toFixed(1)} MB in ${Math.round(sent.ms)} ms, ${sizes.length} messages`);
    expect(sent.size).toBeGreaterThan(4_000_000);
    expect(createHash('sha256').update(Buffer.from(images[1]!.base64, 'base64')).digest('hex')).toBe(sent.sha);
  });

  test('an older app: the page says it must be updated', async ({ page }) => {
    await page.setViewportSize(PHONES[1]!);
    const { images, sizes } = await app(page, {});
    await setup(page, {});
    await shareImage(page);
    await expect(page.getByRole('alert').filter({ hasText: 'güncelleyip tekrar deneyin' })).toBeVisible();
    await shot(page, 'paylas-eski-uygulama-390');
    expect(images).toHaveLength(0);
    expect(sizes).toHaveLength(0);
  });
});
