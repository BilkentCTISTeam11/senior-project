import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { assignPlan } from './assignPlan';

/**
 * PRO-V1-7b part 1 (docs/tasks/pro/PRO-V1-7b-batch-render.md) with the real API, database and storage: the stored renders on the project
 * page, in the publish form and in the client's presentation, and a second designer who reaches none of them. The API has to run with
 * PROJECT_RENDERS_ENABLED=true, otherwise the spec is skipped. Both sizes are contexts of their own, so it runs in the desktop project only:
 *   pnpm --filter @keyif/web exec playwright test project-renders.spec.ts --project=desktop --workers=1
 * PROJECT_RENDERS_SHOTS=<folder> keeps a picture of each screen.
 */
const API = '/api/v1';
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const;

interface Designer { token: string; headers: { Authorization: string } }
async function proDesigner(request: APIRequestContext): Promise<Designer> {
  const made = await request.post(`${API}/auth/register`, {
    data: { name: 'E2E Tasarımcı', email: `e2e-renders-${randomUUID()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(made.ok(), await made.text()).toBeTruthy();
  const { accessToken } = (await made.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  await assignPlan(request, headers, 'user_pro_monthly');
  return { token: accessToken, headers };
}

/** A project with one home, and in it a set with one design and a design of its own. */
async function world(request: APIRequestContext) {
  const designer = await proDesigner(request);
  const call = async <T>(method: 'post' | 'put' | 'get', path: string, data?: unknown): Promise<T> => {
    const res = await request[method](`${API}${path}`, { headers: designer.headers, data });
    expect(res.ok(), `${method} ${path}: ${await res.text()}`).toBeTruthy();
    return (await res.json()) as T;
  };
  const home = await call<{ homeId: string; room: { id: string } }>('post', '/homes/capture/rooms', {
    captureKey: randomUUID(), name: 'Salon', ceilingHeight: 2.6, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], openings: [], capturedObjects: [],
    consent: true, consentVersion: 3, levelElevation: 0, levelName: 'Zemin kat', kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0,
  });
  const project = await call<{ id: string; features: { projectRenders?: boolean } }>('post', '/projects', { name: 'Çankaya daire' });
  await call('put', `/projects/${project.id}/homes/${home.homeId}`);
  const alone = await call<{ id: string }>('post', '/designs', { roomId: home.room.id, name: 'Koyu tonlar' });
  const set = await call<{ id: string }>('post', `/homes/${home.homeId}/designs`, { name: 'Konsept 1' });
  const member = await call<{ designId: string }>('put', `/home-designs/${set.id}/members/${home.room.id}`);
  const share = await call<{ token: string }>('post', `/projects/${project.id}/shares`, {});
  return { designer, projectId: project.id, enabled: project.features.projectRenders === true, alone: alone.id, member: member.designId, shareToken: share.token };
}
type World = Awaited<ReturnType<typeof world>>;

/** A JPEG as the editor will send it, made on a canvas of the page. */
async function jpeg(page: Page, colour: string, width = 1600, height = 1000): Promise<Buffer> {
  const url = await page.evaluate(([c, w, h]) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = canvas.getContext('2d')!;
    g.fillStyle = c as string;
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#ffffff';
    g.fillRect(canvas.width / 4, canvas.height / 4, canvas.width / 2, canvas.height / 2);
    return canvas.toDataURL('image/jpeg', 0.95);
  }, [colour, width, height] as const);
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}
const store = (request: APIRequestContext, w: World, image: Buffer, fields: { designId: string; batchId: string; position: number; name: string }, headers = w.designer.headers) =>
  request.post(`${API}/projects/${w.projectId}/renders`, {
    headers, multipart: { ...fields, position: String(fields.position), image: { name: 'render.jpg', mimeType: 'image/jpeg', buffer: image } },
  });

async function open(browser: Browser, size: keyof typeof SIZES, token?: string): Promise<{ page: Page; errors: string[] }> {
  const phone = size === 'phone';
  const context = await browser.newContext({ viewport: SIZES[size], isMobile: phone, hasTouch: phone, locale: 'tr-TR' });
  if (token) await context.addInitScript((t) => localStorage.getItem('keyif.auth') ?? localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 })), token);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { page, errors };
}
const loaded = (page: Page, images: string) =>
  expect.poll(() => page.locator(images).evaluateAll((all) => all.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0))).toBe(true);

for (const size of ['desktop', 'phone'] as const)
  test(`renders of a project: card, presentation, deletion, another designer (${size})`, async ({ browser, page: base, request, isMobile }) => {
    test.skip(isMobile, 'both sizes run in the desktop project');
    test.setTimeout(120_000);
    const w = await world(request);
    test.skip(!w.enabled, 'the API runs with PROJECT_RENDERS_ENABLED=false');
    const shot = async (page: Page, name: string) => {
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(sideways, `${name}: no sideways scroll`).toBeLessThanOrEqual(0);
      if (process.env.PROJECT_RENDERS_SHOTS) await page.screenshot({ path: `${process.env.PROJECT_RENDERS_SHOTS}/${name}-${size}.png` });
    };

    const { page, errors } = await open(browser, size, w.designer.token);
    await page.goto(`/projects/${w.projectId}`);
    await expect(page.getByTestId('project-presentation')).toBeVisible();
    await expect(page.getByTestId('project-renders').getByTestId('render-batch')).toHaveCount(0);
    await expect(page.getByTestId('presentation-project-renders')).toHaveCount(0);

    await base.goto('/');
    const [light, dark, tall] = [await jpeg(base, '#c9b28f'), await jpeg(base, '#3f4a5a'), await jpeg(base, '#7f9a7a', 900, 1400)];
    const batch = randomUUID();
    const long = 'Mutfak kapısından yemek masasına ve pencereye doğru bakış 2';
    for (const [position, [name, image]] of ([['Pencereden', light], ['Kapıdan', light], [long, tall]] as const).entries()) {
      const res = await store(request, w, image, { designId: w.member, batchId: batch, position, name });
      expect(res.status(), await res.text()).toBe(201);
    }
    expect((await store(request, w, light, { designId: w.member, batchId: batch, position: 0, name: 'Tekrar' })).status()).toBe(201);
    expect((await store(request, w, dark, { designId: w.alone, batchId: randomUUID(), position: 0, name: 'Akşam' })).status()).toBe(201);

    // The card: the newest batch first, each in the order of its cameras; the repeated upload added nothing.
    await page.reload();
    const card = page.getByTestId('project-renders');
    await expect(card.getByTestId('render-batch')).toHaveCount(2);
    await expect(card.getByTestId('render-batch').first()).toContainText('Koyu tonlar');
    await expect(card.locator('[data-testid^="project-render-"] p')).toHaveText(['Akşam', 'Pencereden', 'Kapıdan', long]);
    await card.scrollIntoViewIfNeeded();
    await card.locator('img').last().scrollIntoViewIfNeeded();
    await loaded(page, '[data-testid="project-renders"] img');
    await card.evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await shot(page, '1-card');
    const [picture] = await Promise.all([page.context().waitForEvent('page'), card.getByRole('link', { name: 'Aç: Pencereden' }).click()]);
    await picture.waitForLoadState();
    expect(new URL(picture.url()).pathname).toMatch(/\/renders\/[0-9a-f-]{36}\.webp$/);
    await picture.close();

    // The presentation: the design of the chosen set comes first; a chosen picture and an uploaded file together.
    const form = page.getByTestId('project-presentation');
    const picker = page.getByTestId('presentation-project-renders');
    await expect(picker.getByRole('checkbox').first()).toHaveAccessibleName('Pencereden');
    await form.getByLabel('Sunum başlığı').fill('İlk sunum');
    await picker.getByRole('checkbox', { name: 'Akşam' }).check();
    await picker.getByRole('checkbox', { name: 'Kapıdan' }).check();
    await page.getByTestId('presentation-renders').setInputFiles({ name: 'eskiz.jpg', mimeType: 'image/jpeg', buffer: tall });
    await expect(picker).toContainText('3 / 12');
    await loaded(page, '[data-testid="presentation-project-renders"] li:nth-child(-n+2) img');
    await form.evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await shot(page, '2-form');
    await form.getByRole('button', { name: 'Sunumu yayınla' }).click();
    await expect(form.getByTestId('presentation-versions')).toContainText('İlk sunum');
    await expect(form.locator('img[alt^="Render "]')).toHaveCount(3);
    await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(0);

    // Deleting asks first; the published version keeps its copy.
    await card.getByRole('button', { name: 'Sil: Kapıdan' }).click();
    await expect(card.getByRole('alert')).toContainText('Yayınladığın sunumlar kendi kopyasını korur');
    await card.getByRole('alert').scrollIntoViewIfNeeded();
    await shot(page, '3-delete');
    await card.getByRole('alert').getByRole('button', { name: 'Vazgeç' }).click();
    await expect(card.getByRole('button', { name: 'Sil: Kapıdan' })).toBeFocused();
    await card.getByRole('button', { name: 'Sil: Kapıdan' }).click();
    await card.getByRole('alert').getByRole('button', { name: 'Sil', exact: true }).click();
    await expect(card.locator('[data-testid^="project-render-"] p')).toHaveText(['Akşam', 'Pencereden', long]);
    await expect(picker.getByRole('checkbox')).toHaveCount(3);

    // The client: three pictures in the published version, and nothing of the project's own list.
    const client = await open(browser, size);
    const answer = client.page.waitForResponse((r) => r.url().includes(`/public/project-shares/${w.shareToken}`));
    await client.page.goto(`/share/project/${w.shareToken}`);
    const body = await (await answer).text();
    for (const own of ['/renders/', 'Pencereden', 'Akşam']) expect(body).not.toContain(own);
    const seen = client.page.locator('img[alt^="Render "]');
    await expect(seen).toHaveCount(3);
    for (let i = 0; i < 3; i++) await seen.nth(i).scrollIntoViewIfNeeded();
    await loaded(client.page, 'img[alt^="Render "]');
    // In the shown order: first the design of the set, then the other one, then the file.
    expect(await seen.evaluateAll((all) => all.map((i) => [(i as HTMLImageElement).naturalWidth, (i as HTMLImageElement).naturalHeight]))).toEqual([[1600, 1000], [1600, 1000], [900, 1400]]);
    await seen.first().evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await shot(client.page, '4-client');

    // Another Pro designer: no page, no list, no upload, no deletion, and no picture of this project in a presentation.
    const other = await proDesigner(request);
    const [stored] = (await (await request.get(`${API}/projects/${w.projectId}/renders`, { headers: w.designer.headers })).json()) as { id: string }[];
    const foreign = [
      await request.get(`${API}/projects/${w.projectId}/renders`, { headers: other.headers }),
      await request.delete(`${API}/projects/${w.projectId}/renders/${stored!.id}`, { headers: other.headers }),
      await store(request, w, light, { designId: w.member, batchId: randomUUID(), position: 0, name: 'x' }, other.headers),
    ];
    expect(foreign.map((r) => r.status())).toEqual([404, 404, 404]);
    const second = await open(browser, size, other.token);
    await second.page.goto(`/projects/${w.projectId}`);
    await expect(second.page.getByRole('alert')).toBeVisible();
    await expect(second.page.locator('img[src*="/renders/"]')).toHaveCount(0);
    await shot(second.page, '5-other-designer');
    expect([...errors, ...client.errors, ...second.errors]).toEqual([]);
    for (const p of [page, client.page, second.page]) await p.context().close();
  });
