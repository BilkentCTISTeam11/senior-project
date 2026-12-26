import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { assignPlan } from './assignPlan';

/** PRO-V1-24: what the two browser specs of the moodboard share. */
export const API = '/api/v1';
export const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } } as const;
export type Size = keyof typeof SIZES;

export interface Product { id: string; name: string; available: boolean; variants: { id: string; name: string; available: boolean }[] }
export interface Item { id: string; kind: string; text: string | null; productName: string | null; clientVisible: boolean; variantName: string | null }

export async function world(request: APIRequestContext) {
  const made = await request.post(`${API}/auth/register`, {
    data: { name: 'E2E Tasarımcı', email: `e2e-board-${randomUUID()}@test.local`, password: 'password123', privacyConsent: true },
  });
  expect(made.ok(), await made.text()).toBeTruthy();
  const { accessToken: token } = (await made.json()) as { accessToken: string };
  const headers = { Authorization: `Bearer ${token}` };
  await assignPlan(request, headers, 'user_pro_monthly');
  const call = async <T>(method: 'post' | 'put' | 'get' | 'patch' | 'delete', path: string, data?: unknown): Promise<T> => {
    const res = await request[method](`${API}${path}`, { headers, data });
    expect(res.ok(), `${method} ${path}: ${await res.text()}`).toBeTruthy();
    return (res.status() === 204 ? undefined : await res.json()) as T;
  };
  const project = await call<{ id: string; features: { moodboard?: boolean; externalProducts?: boolean } }>('post', '/projects', { name: 'Çankaya daire' });
  const base = `/projects/${project.id}/moodboard`;
  const names = async () => (await call<{ items: Item[] }>('get', base)).items.map((i) => i.productName ?? i.text ?? i.kind);
  return { token, headers, call, projectId: project.id, base, names, enabled: project.features.moodboard === true && project.features.externalProducts === true };
}
export type World = Awaited<ReturnType<typeof world>>;

export async function open(browser: Browser, size: Size, token: string, locale: 'tr-TR' | 'en-US' = 'tr-TR') {
  const phone = size === 'phone';
  const context = await browser.newContext({ viewport: SIZES[size], isMobile: phone, hasTouch: phone, locale });
  await context.addInitScript((t) => localStorage.getItem('keyif.auth') ?? localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken: t }, version: 0 })), token);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = async (name: string, on = page) => {
    const sideways = await on.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(sideways, `${name}: no sideways scroll`).toBeLessThanOrEqual(0);
    if (process.env.MOODBOARD_SHOTS) await on.screenshot({ path: `${process.env.MOODBOARD_SHOTS}/${name}-${size}.png` });
  };
  return { page, errors, shot, context };
}
export const tiles = (page: Page) => page.locator('[data-testid^="moodboard-tile-"]');
export const group = (page: Page) => page.getByRole('group', { name: 'Moodboard' });
export const said = (page: Page) => group(page).locator('p[role="status"].sr-only');

/** What the demo catalogue offers now, with its variants. */
export async function offered(w: World, kind: 'OBJECT' | 'SURFACE'): Promise<Product[]> {
  const listed = await Promise.all([1, 2, 3].map((n) =>
    w.call<{ items: { id: string; name: string; vendor: { companyName: string } }[] }>('get', `/products?kind=${kind}&pageSize=60&page=${n}`)));
  const all = listed.flatMap((l) => l.items);
  // The database may hold products of other suites ("… msg-my0pddrx-15u60h"); the pictures are taken with the demo catalogue.
  const items = all.filter((p) => !/\d{3}|e2e|test|-[a-z0-9]{5,}/i.test(`${p.name} ${p.vendor.companyName}`)).slice(0, 48);
  return (await w.call<Product[]>('get', `/products/batch?ids=${items.map((i) => i.id).join(',')}`)).filter((p) => p.available);
}
