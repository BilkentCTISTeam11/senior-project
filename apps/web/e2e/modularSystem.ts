import { expect, type APIRequestContext } from '@playwright/test';
import { tokenOrThrow } from './modularAuth';

/**
 * Shared by the modular editor spec: the ACTIVE Bagley-like system of `fixtures/modular-bagley.sql` (vendor
 * `e2e-bagley-config`), built through the admin API once; a rerun finds it and keeps it (the fixture removes it).
 * Same payload as `modular-configurator.spec.ts`.
 */
export const SLUG = 'e2e-bagley-config';
export const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@keyif.local';
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin12345';
export const USER_EMAIL = 'e2e-bagley-user@test.local';
/** The fixed password the fixture gives its end user. */
export const USER_PASSWORD = 'e2e-analyst-password-1';
const tokenOf = tokenOrThrow;

const moduleDef = (key: string, moduleType: string, w: number, d: number, labelTr: string) => {
  const half = { w: w / 2, d: d / 2 };
  const left = { key: 'l', x: -half.w, z: -half.d, side: 'LEFT', profile: 'seat' };
  const right = { key: 'r', x: half.w, z: -half.d, side: 'RIGHT', profile: 'seat' };
  const connectors =
    moduleType === 'ARM_LEFT' ? [right] : moduleType === 'ARM_RIGHT' ? [left] : moduleType === 'CORNER' ? [left, { key: 'f', x: half.w, z: half.d, side: 'FRONT', profile: 'seat', mates: 'LEFT' }] : [left, right];
  return { key, moduleType, labelTr, labelEn: labelTr, footprint: { w, d }, connectors };
};
const PAYLOAD = {
  payloadVersion: 1,
  modules: [
    moduleDef('laf-loveseat', 'ARM_LEFT', 1.388, 0.991, 'Sol kollu loveseat'),
    moduleDef('armless-chair', 'ARMLESS', 0.674, 1.02, 'Kolsuz koltuk'),
    moduleDef('raf-loveseat', 'ARM_RIGHT', 1.388, 0.991, 'Sağ kollu loveseat'),
    moduleDef('corner', 'CORNER', 1.084, 1.146, 'Köşe'),
  ],
  finishes: [
    { key: 'dove', labelTr: 'Dove', labelEn: 'Dove', colourHex: '#d9d4cc' },
    { key: 'linen', labelTr: 'Keten', labelEn: 'Linen', colourHex: '#c9b99a' },
  ],
  presets: [
    { key: 'straight', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['laf-loveseat', 'armless-chair', 'raf-loveseat'] },
    { key: 'l-right', labelTr: 'L sağ', shape: 'L_RIGHT', chain: ['armless-chair', 'corner', 'raf-loveseat'] },
  ],
  rules: { maxModules: 8, openEnd: 'WARN' },
};
/** module|finish -> the product name (without the "E2E " prefix) of the fixture. */
const MAPPING: [string, string, string][] = [
  ['laf-loveseat', 'dove', 'Cfg Left-Facing Loveseat, Dove'],
  ['armless-chair', 'dove', 'Cfg Armless Chair, Dove'],
  ['raf-loveseat', 'dove', 'Cfg Right-Facing Loveseat, Dove'],
  ['corner', 'dove', 'Cfg Corner, Dove'],
  ['laf-loveseat', 'linen', 'Cfg Left-Facing Loveseat, Linen'],
  ['armless-chair', 'linen', 'Cfg Armless Chair, Linen'],
  ['raf-loveseat', 'linen', 'Cfg Right-Facing Loveseat, Linen'],
];

/** The ACTIVE system, built through the admin API once (a rerun finds it and keeps it; the fixture removes it). */
export async function ensureSystem(request: APIRequestContext) {
  const existing = await request.get(`/api/v1/modular-systems/${SLUG}`);
  if (existing.ok()) return;
  const headers = { authorization: `Bearer ${await tokenOf(request, ADMIN_EMAIL, ADMIN_PASSWORD)}` };
  const vendors = (await (await request.get('/api/v1/admin/vendors?q=E2E%20Bagley%20config', { headers })).json()) as { items: { id: string; slug: string }[] };
  const vendorId = vendors.items.find((v) => v.slug === 'e2e-bagley-config')!.id;
  type Node = { id: string; slug: string; children: Node[] };
  const find = (nodes: Node[]): string => {
    for (const n of nodes) {
      const hit = n.slug === 'moduler-kanepe' ? n.id : find(n.children);
      if (hit) return hit;
    }
    return '';
  };
  const categoryId = find((await (await request.get('/api/v1/categories?sparse=1')).json()) as Node[]);
  expect(categoryId).not.toBe('');
  const created = await request.post('/api/v1/admin/modular-systems', { headers, data: { vendorId, name: 'E2E Bagley kanepe', slug: SLUG, categoryId } });
  expect(created.status()).toBe(201);
  const system = (await created.json()) as { id: string; contentVersion: number };
  expect((await request.post(`/api/v1/admin/modular-systems/${system.id}/revisions`, { headers, data: { baseRev: null, payload: PAYLOAD } })).status()).toBe(201);
  const candidates = (await (await request.get(`/api/v1/admin/modular-systems/${system.id}/candidates?q=Cfg`, { headers })).json()) as { items: { id: string; name: string }[] };
  const set = MAPPING.map(([moduleKey, finishKey, name]) => {
    const product = candidates.items.find((c) => c.name === `E2E ${name}`);
    expect(product, name).toBeTruthy();
    return { moduleKey, finishKey, productId: product!.id, variantId: null };
  });
  const detail = (await (await request.get(`/api/v1/admin/modular-systems/${system.id}`, { headers })).json()) as { contentVersion: number };
  const mapped = await request.put(`/api/v1/admin/modular-systems/${system.id}/mapping`, { headers, data: { contentVersion: detail.contentVersion, set, remove: [] } });
  expect(mapped.status()).toBe(200);
  const after = (await mapped.json()) as { contentVersion: number };
  const active = await request.patch(`/api/v1/admin/modular-systems/${system.id}`, { headers, data: { contentVersion: after.contentVersion, status: 'ACTIVE' } });
  expect(active.status()).toBe(200);
}

