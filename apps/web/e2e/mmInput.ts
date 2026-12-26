import { expect, type APIResponse, type Page } from '@playwright/test';
import { type RoomDocument } from '@keyif/scene-schema';
import DxfParser from 'dxf-parser';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assignPlan } from './assignPlan';

/** What the browser suites of PRO-V2-14 share: an account, the page "Oda düzenleyici", pictures, the saved room and its DXF. */
const shots = process.env.MM_INPUT_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
export const SAVE = 'Kaydet ve düzenleyiciyi aç';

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
export async function user(page: Page, { pro, locale = 'tr' }: { pro: boolean; locale?: string }) {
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
/** A room of 4203 x 3600 x 2655 mm with a design, open in the editor. `more` goes into the room: doors, windows, columns. */
export async function editorWith(page: Page, more: object, { pro, locale = 'tr' }: { pro: boolean; locale?: string }) {
  const accessToken = await account(page, pro);
  const headers = { Authorization: `Bearer ${accessToken}` };
  const created = async (answer: APIResponse) => { expect(answer.ok(), await answer.text()).toBe(true); return ((await answer.json()) as { id: string }).id; };
  const roomId = await created(await page.request.post('/api/v1/rooms/rect', { headers, data: { name: 'Ölçü odası', ceilingHeight: 2.655, width: 4.203, depth: 3.6 } }));
  await created(await page.request.patch(`/api/v1/rooms/${roomId}`, { headers, data: more }));
  const designId = await created(await page.request.post('/api/v1/designs', { headers, data: { roomId, name: 'Ölçü' } }));
  await page.goto('/');
  await page.evaluate(([token, language]) => {
    localStorage.setItem('keyif.locale', language!);
    localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: token }, version: 0 }));
  }, [accessToken, locale]);
  await page.goto(`/editor/${designId}`);
  await expect(page.getByTestId('editor')).toBeVisible();
  return async () => ((await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as { document: RoomDocument }).document;
}
/** `whole`: the page to its end too. Not while a finger is down: the browser is resized for it and ends the touch. */
export async function shot(page: Page, name: string, whole = true) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (!shots) return;
  await page.waitForTimeout(300); // colours fade in
  const path = join(shots, `${name}-${page.viewportSize()!.width}`);
  await page.screenshot({ path: `${path}.png` });
  if (whole) await page.screenshot({ path: `${path}-whole.png`, fullPage: true });
}
/** The room that was just saved, with its home. */
export async function savedRoom(page: Page, headers: Record<string, string>) {
  await expect(page).toHaveURL(/\/editor\//, { timeout: 30_000 });
  const designId = new URL(page.url()).pathname.split('/').pop();
  const { roomId } = (await (await page.request.get(`/api/v1/designs/${designId}`, { headers })).json()) as { roomId: string };
  return (await (await page.request.get(`/api/v1/rooms/${roomId}`, { headers })).json()) as { homeId: string; document: { floorPolygon: [number, number][]; openings: { wallIndex: number; offset: number; width: number }[] } };
}
/** Exports the plan of a home through the dialog and gives the lengths of the walls of its only room, in mm, as the file has them. */
export async function sidesInDxf(page: Page, homeId: string, again = false): Promise<number[]> {
  await page.goto(`/homes/${homeId}`);
  await page.getByRole('tab', { name: 'Plan' }).click();
  await page.getByRole('button', { name: 'Planı dışa aktar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Planı dışa aktar' });
  // The account agrees once.
  if (!again) await dialog.getByRole('checkbox', { name: /resmi bir belge olmadığını anladım/ }).check();
  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'DXF indir' }).click();
  const text = await readFile((await (await downloading).path())!, 'utf8');
  const outlines = new DxfParser().parseSync(text)!.entities.filter((e) => e.layer === 'A-SPACE-E-') as unknown as { vertices: { x: number; y: number }[] }[];
  expect(outlines).toHaveLength(1);
  const corners = outlines[0]!.vertices;
  return corners.map((p, i) => { const q = corners[(i + 1) % corners.length]!; return Math.hypot(q.x - p.x, q.y - p.y); });
}
