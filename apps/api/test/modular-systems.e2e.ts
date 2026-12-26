import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  emptyScene,
  ModularSystemRevPayloadSchema,
  SceneDocumentSchema,
  type Composition,
  type CompositionModule,
  type ModularConnector,
  type ModularModuleType,
  type PlacedItem,
  type SceneDocument,
} from '@keyif/scene-schema';
import { layoutComposition } from '@keyif/scene-engine';
import { hashPassword } from '../src/auth/password';
import { ProductsService } from '../src/catalog/products.service';
import { AppConfigService } from '../src/config/app-config.service';
import { ModularCatalogProvider } from '../src/rooms/modular-catalog.provider';
import { type AdminRole, type Prisma } from '../src/generated/prisma/client';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';
import { perfBudget } from '../src/testing/perfBudget';

// Each case registers throw-away users; the registration throttle (5/min) is not what this suite tests. The config is
// read when AppModule is imported, so the switch is set before the imports run (as in admin-foundation.e2e.ts).
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * MOD-1b against a real database: the admin authoring API (role matrix, CAS and revision races, the mapping
 * pre-validation and its trigger backstop, the ACTIVE preconditions and invariants, audit in the transaction), the public
 * reads (flag, status, visibility, explicit fields, pairs and cache headers, route order), the DB catalogue provider in
 * the design save path (§6, §6.1), the share filter and a perf smoke of the product trigger. The fixture is a
 * "bagley-like" system from the MOD-0 survey Dove footprints (`docs/tasks/catalog/MOD-0-survey.json`), with synthetic
 * products. Everything this suite creates is removed at the end (published systems through a guarded clean-up).
 */
describe('MOD-1b modular systems', () => {
  const stamp = unique('mod1b').toLowerCase();
  const api = '/api/v1';
  const MOD = { 'X-Scene-Capabilities': 'modular-v1' };
  const flags = { MODULAR_ENABLED: false };
  const emails: string[] = [];
  const productIds: string[] = [];
  const categoryIds: string[] = [];
  let t: TestApp;
  let admin: string;
  let rootCategoryId: string;
  let otherCategoryId: string;
  let vendor: { id: string; token: string };
  let otherVendor: { id: string; token: string };
  let seq = 0;

  // ───────────────────────── fixture: bagley-like revision ─────────────────────────

  /** MOD-00 §3.2 default connectors (side connectors on the back edge). */
  const connectors = (type: ModularModuleType, w: number, d: number): ModularConnector[] => {
    const left: ModularConnector = { key: 'l', x: -w / 2, z: -d / 2, side: 'LEFT', profile: 'bagley' };
    const right: ModularConnector = { key: 'r', x: w / 2, z: -d / 2, side: 'RIGHT', profile: 'bagley' };
    switch (type) {
      case 'ARM_LEFT': return [right];
      case 'ARM_RIGHT': return [left];
      case 'CORNER': return [left, { key: 'f', x: w / 2, z: d / 2, side: 'FRONT', profile: 'bagley', mates: 'LEFT' }];
      default: return [left, right];
    }
  };
  /** MOD-0 survey, Bagley Dove rows (nominal footprints, metres). */
  const MODULES: [string, ModularModuleType, number, number][] = [
    ['laf-loveseat', 'ARM_LEFT', 1.388, 0.991],
    ['armless-chair', 'ARMLESS', 0.674, 1.02],
    ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991],
    ['laf-sofa', 'ARM_LEFT', 1.962, 1.034],
    ['corner', 'CORNER', 1.084, 1.146],
    ['armless-sofa', 'ARMLESS', 2.092, 1.127],
  ];
  const footprint = (key: string) => {
    const row = MODULES.find(([k]) => k === key)!;
    return { w: row[2], d: row[3] };
  };
  const payload = (modules = MODULES, presets: unknown[] = [
    { key: 'straight', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['laf-loveseat', 'armless-chair', 'raf-loveseat'] },
    { key: 'l-right', labelTr: 'L sağ', shape: 'L_RIGHT', chain: ['laf-sofa', 'corner', 'raf-loveseat'] },
  ]) => ({
    payloadVersion: 1,
    modules: modules.map(([key, moduleType, w, d]) => ({ key, moduleType, labelTr: key, labelEn: key, footprint: { w, d }, connectors: connectors(moduleType, w, d) })),
    finishes: [{ key: 'dove', labelTr: 'Dove', labelEn: 'Dove' }, { key: 'linen', labelTr: 'Keten', labelEn: 'Linen' }],
    presets,
    rules: { maxModules: 8, openEnd: 'WARN' },
  });
  /** The preset modules (dove) of the two presets. */
  const PRESET_MODULES = ['laf-loveseat', 'armless-chair', 'raf-loveseat', 'laf-sofa', 'corner'];

  // ───────────────────────── helpers ─────────────────────────

  async function staff(role: AdminRole): Promise<string> {
    const email = `${unique(`mod1b-${role.toLowerCase()}`)}@test.local`;
    emails.push(email);
    const user = await t.prisma.user.create({ data: { email, name: `MOD ${role}`, role: 'ADMIN', emailVerified: true, passwordHash: await hashPassword('password123') } });
    await t.prisma.adminMember.create({ data: { userId: user.id, role } });
    return loginAs(t, email, 'password123');
  }

  async function approvedVendor(label: string) {
    const v = await registerVendor(t, `MOD ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get(`${api}/vendor/me`).set(bearer(v.accessToken)).expect(200);
    await t.http().post(`${api}/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { id: me.body.id as string, token: await loginAs(t, v.email, v.password) };
  }

  /** A synthetic OBJECT product of the module's footprint (`dw` metres wider), ACTIVE, of `vendor` under moduler-kanepe. */
  async function product(moduleKey: string, extra: Partial<Prisma.ProductUncheckedCreateInput> & { dw?: number } = {}) {
    const { dw = 0, ...data } = extra;
    const fp = MODULES.find(([k]) => k === moduleKey) ? footprint(moduleKey) : { w: 1, d: 1 };
    const n = seq++;
    const created = await t.prisma.product.create({
      data: {
        vendorId: vendor.id, categoryId: rootCategoryId, name: `${moduleKey} ${stamp} ${n}`, slug: `${stamp}-${moduleKey}-${n}`,
        price: 1000 + n, width: fp.w + dw, depth: fp.d, height: 0.9, status: 'ACTIVE', kind: 'OBJECT', sku: `SKU-${n}`, stock: 3, leadTimeDays: 9,
        ...data,
      },
      select: { id: true },
    });
    productIds.push(created.id);
    return created.id;
  }

  const create = (token = admin, body: Record<string, unknown> = {}) =>
    t.http().post(`${api}/admin/modular-systems`).set(bearer(token))
      .send({ vendorId: vendor.id, name: `Bagley ${stamp}`, slug: `bagley-${stamp}-${seq++}`, categoryId: rootCategoryId, ...body });
  const revise = (id: string, baseRev: number | null, body: object = payload(), token = admin) =>
    t.http().post(`${api}/admin/modular-systems/${id}/revisions`).set(bearer(token)).send({ baseRev, payload: body });
  const map = (id: string, contentVersion: number, set: unknown[], remove: unknown[] = [], token = admin) =>
    t.http().put(`${api}/admin/modular-systems/${id}/mapping`).set(bearer(token)).send({ contentVersion, set, remove });
  const patch = (id: string, body: Record<string, unknown>, token = admin) =>
    t.http().patch(`${api}/admin/modular-systems/${id}`).set(bearer(token)).send(body);
  const version = async (id: string) => (await t.prisma.modularSystem.findUniqueOrThrow({ where: { id } })).contentVersion;
  const audits = (id: string, action?: string) => t.prisma.adminAuditLog.count({ where: { targetId: id, ...(action ? { action } : {}) } });

  /**
   * A system with revision 1 and every preset module mapped in dove (fresh products); `active` publishes it. Returns
   * its id and the product of each module in dove.
   */
  async function bagley({ active = false, linen = false } = {}) {
    const id = (await create().expect(201)).body.id as string;
    await revise(id, null).expect(201);
    const dove = new Map<string, string>();
    for (const key of PRESET_MODULES) dove.set(key, await product(key));
    const set = [...dove].map(([moduleKey, productId]) => ({ moduleKey, finishKey: 'dove', productId, variantId: null }));
    const linenProducts = new Map<string, string>();
    if (linen)
      for (const key of ['laf-loveseat', 'armless-chair', 'raf-loveseat']) {
        linenProducts.set(key, await product(key));
        set.push({ moduleKey: key, finishKey: 'linen', productId: linenProducts.get(key)!, variantId: null });
      }
    await map(id, await version(id), set).expect(200);
    if (active) await patch(id, { contentVersion: await version(id), status: 'ACTIVE' }).expect(200);
    return { id, dove, linen: linenProducts };
  }

  /**
   * Guarded clean-up of every system of this suite's vendors: published systems cannot be deleted, so the guard is
   * switched off for this one transaction (the e2e database only).
   */
  async function purgeSystems() {
    const vendorIds = [vendor?.id, otherVendor?.id].filter((v): v is string => Boolean(v));
    if (!vendorIds.length) return;
    await t.prisma.$transaction([
      t.prisma.$executeRawUnsafe('ALTER TABLE modular_systems DISABLE TRIGGER modular_systems_guard_trg'),
      t.prisma.modularSystem.deleteMany({ where: { vendorId: { in: vendorIds } } }),
      t.prisma.$executeRawUnsafe('ALTER TABLE modular_systems ENABLE TRIGGER modular_systems_guard_trg'),
    ]);
  }

  beforeAll(async () => {
    t = await createTestApp();
    const config = t.app.get(AppConfigService);
    const get = config.get.bind(config);
    (config as { get: typeof config.get }).get = ((key) => (key in flags ? flags[key as keyof typeof flags] : get(key))) as typeof config.get;
    admin = await adminToken(t);
    rootCategoryId = (await t.prisma.category.findUniqueOrThrow({ where: { slug: 'moduler-kanepe' } })).id;
    // An ordinary visible leaf outside the moduler-kanepe subtree (never the reserved kitchen-module leaf).
    otherCategoryId = (await t.prisma.category.findFirstOrThrow({
      where: { slug: { notIn: ['moduler-kanepe', 'mutfak-modulu'] }, status: 'ACTIVE', parentId: { not: null }, children: { none: {} }, NOT: { parent: { slug: 'moduler-kanepe' } } },
      orderBy: { slug: 'asc' },
    })).id;
    vendor = await approvedVendor('a');
    otherVendor = await approvedVendor('b');
  });
  beforeEach(() => {
    flags.MODULAR_ENABLED = false;
  });
  afterAll(async () => {
    if (!t) return;
    try {
      await purgeSystems();
      await t.prisma.product.deleteMany({ where: { id: { in: productIds } } });
      await t.prisma.category.deleteMany({ where: { id: { in: categoryIds } } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    } finally {
      await t.close();
    }
  });

  // ───────────────────────── admin API ─────────────────────────

  describe('admin authoring API', () => {
    it('role matrix: MODERATOR and VENDOR_OPS write, ANALYST reads only (also no validate), CONTENT_EDITOR, vendors 403, anonymous 401', async () => {
      const [moderator, ops, analyst, editor] = await Promise.all([staff('MODERATOR'), staff('VENDOR_OPS'), staff('ANALYST'), staff('CONTENT_EDITOR')]);
      const user = await registerUser(t);
      emails.push(user.email);
      const list = `${api}/admin/modular-systems`;
      await t.http().get(list).expect(401);
      await t.http().get(list).set(bearer(vendor.token)).expect(403);
      await t.http().get(list).set(bearer(user.accessToken)).expect(403);
      await t.http().get(list).set(bearer(editor)).expect(403);
      await t.http().get(list).set(bearer(admin)).expect(200);
      await t.http().get(list).set(bearer(analyst)).expect(200);
      await create(analyst).expect(403);
      await create(editor).expect(403);
      const id = (await create(moderator).expect(201)).body.id as string;
      await t.http().get(`${list}/${id}`).set(bearer(analyst)).expect(200);
      await revise(id, null, payload(), analyst).expect(403);
      await revise(id, null, payload(), ops).expect(201);
      await patch(id, { contentVersion: await version(id), name: `Renamed ${stamp}` }, ops).expect(200);
      await patch(id, { contentVersion: await version(id), name: `Again ${stamp}` }, analyst).expect(403);
      await map(id, await version(id), [], [], analyst).expect(403);
      await t.http().post(`${list}/${id}/validate`).set(bearer(analyst)).expect(403);
      await t.http().post(`${list}/${id}/validate`).set(bearer(editor)).expect(403);
      await t.http().post(`${list}/${id}/validate`).set(bearer(moderator)).expect(200);
      await t.http().post(`${list}/${id}/validate`).set(bearer(vendor.token)).expect(403);
      await t.http().get(`${list}/not-a-uuid`).set(bearer(admin)).expect(400);
    });

    it('create: DRAFT and moderated at write, audited; slug taken 409, reserved slug 400, category and vendor 422', async () => {
      const res = await create().expect(201);
      expect(res.body).toMatchObject({ status: 'DRAFT', kind: 'SOFA', currentRev: null, contentVersion: 1, moderatedVersion: 1, vendorId: vendor.id });
      expect(await audits(res.body.id, 'modular.system.create')).toBe(1);
      expect((await create(admin, { slug: res.body.slug }).expect(409)).body.code).toBe('MODULAR_SLUG_TAKEN');
      for (const slug of ['revisions', 'by-product', 'Bad Slug', 'x']) expect((await create(admin, { slug }).expect(400)).body.code).toBe('VALIDATION_FAILED');
      expect((await create(admin, { categoryId: otherCategoryId }).expect(422)).body.code).toBe('MODULAR_CATEGORY_INVALID');
      expect((await create(admin, { vendorId: randomUUID() }).expect(422)).body.code).toBe('MODULAR_VENDOR_INVALID');
    });

    it('revisions: validated payload, baseRev CAS, two concurrent posts from one base give one 201 and one 409', async () => {
      const id = (await create().expect(201)).body.id as string;
      const bad = await revise(id, null, { ...payload(), modules: [] }).expect(422);
      expect(bad.body).toMatchObject({ code: 'MODULAR_PAYLOAD_INVALID' });
      expect(bad.body.details.reasons.some((r: string) => r.startsWith('schema:'))).toBe(true);
      const overlap = payload(MODULES, [{ key: 'nope', labelTr: 'X', shape: 'STRAIGHT', chain: ['laf-loveseat', 'laf-loveseat'] }]);
      expect((await revise(id, null, overlap).expect(422)).body.details.reasons).toEqual(['preset-layout:nope:no-join']);
      expect((await revise(id, 1).expect(409)).body).toMatchObject({ code: 'MODULAR_REVISION_CONFLICT', details: { currentRev: null } });
      const first = await revise(id, null).expect(201);
      expect(first.body).toEqual({ systemId: id, currentRev: 1, contentVersion: 2 });
      const statuses = (await Promise.all([revise(id, 1), revise(id, 1)])).map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409]);
      const system = await t.prisma.modularSystem.findUniqueOrThrow({ where: { id } });
      expect(system).toMatchObject({ currentRev: 2, contentVersion: 3, moderatedVersion: 3 });
      expect(await audits(id, 'modular.revision.create')).toBe(2);
      const detail = await t.http().get(`${api}/admin/modular-systems/${id}`).set(bearer(admin)).expect(200);
      expect(detail.body.revisions.map((r: { rev: number }) => r.rev)).toEqual([2, 1]);
      expect(detail.body.currentRevision.rev).toBe(2);
      // The admin revision read serves a DRAFT system's revisions (the pinned read does not) and carries the list vendor name.
      const one = await t.http().get(`${api}/admin/modular-systems/${id}/revisions/1`).set(bearer(admin)).expect(200);
      expect(Object.keys(one.body).sort()).toEqual(['createdAt', 'payload', 'payloadVersion', 'rev']);
      expect(one.body).toMatchObject({ rev: 1, payloadVersion: 1 });
      await t.http().get(`${api}/admin/modular-systems/${id}/revisions/3`).set(bearer(admin)).expect(404);
      await t.http().get(`${api}/admin/modular-systems/${randomUUID()}/revisions/1`).set(bearer(admin)).expect(404);
      await t.http().get(`${api}/admin/modular-systems/${id}/revisions/x`).set(bearer(admin)).expect(400);
      await t.http().get(`${api}/admin/modular-systems/${id}/revisions/1`).expect(401);
      await t.http().get(`${api}/admin/modular-systems/${id}/revisions/1`).set(bearer(vendor.token)).expect(403);
      const listed = await t.http().get(`${api}/admin/modular-systems`).query({ vendorId: vendor.id }).set(bearer(admin)).expect(200);
      expect(listed.body.items.find((x: { id: string }) => x.id === id).vendorName).toEqual(expect.any(String));
    });

    it('PATCH: a CAS race lands once; a no-op writes nothing; the status path refuses DRAFT -> HIDDEN', async () => {
      const id = (await create().expect(201)).body.id as string;
      const statuses = (await Promise.all([patch(id, { contentVersion: 1, name: `A ${stamp}` }), patch(id, { contentVersion: 1, name: `B ${stamp}` })])).map((r) => r.status).sort();
      expect(statuses).toEqual([200, 409]);
      const before = await audits(id);
      const same = await patch(id, { contentVersion: 2, name: (await t.prisma.modularSystem.findUniqueOrThrow({ where: { id } })).name }).expect(200);
      expect(same.body.contentVersion).toBe(2);
      expect(await audits(id)).toBe(before);
      expect((await patch(id, { contentVersion: 1, name: 'x' }).expect(409)).body).toMatchObject({ code: 'MODULAR_SYSTEM_VERSION_CONFLICT', details: { contentVersion: 2 } });
      expect((await patch(id, { contentVersion: 2, status: 'HIDDEN' }).expect(422)).body).toMatchObject({ code: 'MODULAR_STATUS_INVALID', details: { reasons: ['path:DRAFT->HIDDEN'] } });
      expect((await patch(id, { contentVersion: 2 }).expect(400)).body.code).toBe('NOTHING_TO_UPDATE');
    });
  });

  describe('mapping', () => {
    it('footprint: 0.9 cm off passes, 1.1 cm off fails with the deltas in cm', async () => {
      const id = (await create().expect(201)).body.id as string;
      await revise(id, null).expect(201);
      const near = await product('laf-loveseat', { dw: 0.009 });
      const far = await product('raf-loveseat', { dw: 0.011 });
      const res = await map(id, 2, [
        { moduleKey: 'laf-loveseat', finishKey: 'dove', productId: near, variantId: null },
        { moduleKey: 'raf-loveseat', finishKey: 'dove', productId: far, variantId: null },
      ]).expect(422);
      expect(res.body).toMatchObject({ code: 'MODULAR_MAPPING_INVALID', details: { entries: [{ index: 1, reason: 'footprint', dw: 1.1, dd: 0 }] } });
      await map(id, 2, [{ moduleKey: 'laf-loveseat', finishKey: 'dove', productId: near, variantId: null }]).expect(200);
    });

    it('pre-validation returns every reason with its index; nothing is written', async () => {
      const id = (await create().expect(201)).body.id as string;
      await revise(id, null).expect(201);
      const taken = await bagley();
      const ok = await product('armless-chair');
      const bundle = await product('armless-chair', { isBundle: true });
      const foreign = await product('armless-chair', { vendorId: otherVendor.id });
      const outside = await product('armless-chair', { categoryId: otherCategoryId });
      const deleted = await product('armless-chair', { deletedAt: new Date() });
      const withVariant = await product('armless-chair');
      const variant = await t.prisma.productVariant.create({ data: { productId: withVariant, name: 'Gri', type: 'COLOUR', value: '#888888' } });
      const set = [
        { moduleKey: 'nope', finishKey: 'dove', productId: ok, variantId: null }, // 0 key_unknown
        { moduleKey: 'armless-chair', finishKey: 'velvet', productId: ok, variantId: null }, // 1 key_unknown (finish)
        { moduleKey: 'laf-loveseat', finishKey: 'dove', productId: ok, variantId: null }, // 2 footprint
        { moduleKey: 'armless-chair', finishKey: 'dove', productId: bundle, variantId: null }, // 3 product_shape
        { moduleKey: 'armless-chair', finishKey: 'linen', productId: foreign, variantId: null }, // 4 vendor
        { moduleKey: 'armless-sofa', finishKey: 'dove', productId: outside, variantId: null }, // 5 category (checked before footprint)
        { moduleKey: 'corner', finishKey: 'linen', productId: ok, variantId: variant.id }, // 6 variant_owner
        { moduleKey: 'laf-sofa', finishKey: 'linen', productId: taken.dove.get('laf-sofa')!, variantId: null }, // 7 taken (other system)
        { moduleKey: 'raf-loveseat', finishKey: 'linen', productId: deleted, variantId: null }, // 8 deleted
        { moduleKey: 'raf-loveseat', finishKey: 'linen', productId: ok, variantId: null }, // 9 duplicate key
        { moduleKey: 'armless-sofa', finishKey: 'linen', productId: withVariant, variantId: null }, // 10 footprint (chair on a sofa)
        { moduleKey: 'laf-loveseat', finishKey: 'linen', productId: ok, variantId: null }, // 11 footprint
      ];
      const res = await map(id, 2, set, [{ moduleKey: 'corner', finishKey: 'dove' }]).expect(422);
      expect(res.body.details.entries.map((e: { index: number; reason: string }) => `${e.index}:${e.reason}`)).toEqual([
        '0:key_unknown', '1:key_unknown', '2:footprint', '3:product_shape', '4:vendor', '5:category', '6:variant_owner', '7:taken', '8:deleted', '9:duplicate', '10:footprint', '11:footprint',
      ]);
      // A key in both set and remove; the same (product, variant) twice in one write.
      const both = await map(id, 2, [{ moduleKey: 'armless-chair', finishKey: 'dove', productId: ok, variantId: null }], [{ moduleKey: 'armless-chair', finishKey: 'dove' }]).expect(422);
      expect(both.body.details.entries).toEqual([{ index: 0, reason: 'duplicate' }]);
      const twice = await map(id, 2, [
        { moduleKey: 'armless-chair', finishKey: 'dove', productId: ok, variantId: null },
        { moduleKey: 'armless-chair', finishKey: 'linen', productId: ok, variantId: null },
      ]).expect(422);
      expect(twice.body.details.entries).toEqual([{ index: 1, reason: 'taken' }]);
      expect(await t.prisma.modularSystemProduct.count({ where: { systemId: id } })).toBe(0);
      expect(await version(id)).toBe(2);
      expect(await audits(id, 'modular.mapping.update')).toBe(0);
    });

    it('swaps two products between two finishes in one PUT; a no-op PUT changes nothing and writes no audit row', async () => {
      const { id, dove } = await bagley();
      const other = await product('armless-chair');
      const v = await version(id);
      await map(id, v, [{ moduleKey: 'armless-chair', finishKey: 'linen', productId: other, variantId: null }]).expect(200);
      const swap = await map(id, v + 1, [
        { moduleKey: 'armless-chair', finishKey: 'dove', productId: other, variantId: null },
        { moduleKey: 'armless-chair', finishKey: 'linen', productId: dove.get('armless-chair')!, variantId: null },
      ]).expect(200);
      expect(swap.body).toMatchObject({ changed: true, contentVersion: v + 2, moderatedVersion: v + 2 });
      const rows = await t.prisma.modularSystemProduct.findMany({ where: { systemId: id, moduleKey: 'armless-chair' }, orderBy: { finishKey: 'asc' } });
      expect(rows.map((r) => `${r.finishKey}:${r.productId}`)).toEqual([`dove:${other}`, `linen:${dove.get('armless-chair')}`]);
      const before = await audits(id, 'modular.mapping.update');
      const same = await map(id, v + 2, [{ moduleKey: 'armless-chair', finishKey: 'dove', productId: other, variantId: null }], [{ moduleKey: 'armless-sofa', finishKey: 'dove' }]).expect(200);
      expect(same.body).toMatchObject({ changed: false, contentVersion: v + 2 });
      expect(await audits(id, 'modular.mapping.update')).toBe(before);
      expect((await map(id, v, []).expect(409)).body.code).toBe('MODULAR_SYSTEM_VERSION_CONFLICT');
      // An entry equal to its stored row is not re-checked: a product whose dims drifted since stays mapped and does not
      // block the other entries of the write.
      await t.prisma.product.update({ where: { id: other }, data: { width: 0.9 } });
      const extra = await product('armless-sofa');
      await map(id, v + 2, [
        { moduleKey: 'armless-chair', finishKey: 'dove', productId: other, variantId: null },
        { moduleKey: 'armless-sofa', finishKey: 'dove', productId: extra, variantId: null },
      ]).expect(200);
    });

    it('two concurrent mapping writes of one product to two systems: one lands, the loser writes nothing (audit rolled back with it)', async () => {
      const a = (await create().expect(201)).body.id as string;
      const b = (await create().expect(201)).body.id as string;
      await revise(a, null).expect(201);
      await revise(b, null).expect(201);
      const p = await product('armless-chair');
      const [v1, v2] = await Promise.all(['#101010', '#202020'].map((value) => t.prisma.productVariant.create({ data: { productId: p, name: value, type: 'COLOUR', value } })));
      const res = await Promise.all([
        map(a, 2, [{ moduleKey: 'armless-chair', finishKey: 'dove', productId: p, variantId: v1!.id }]),
        map(b, 2, [{ moduleKey: 'armless-chair', finishKey: 'dove', productId: p, variantId: v2!.id }]),
      ]);
      expect(res.map((r) => r.status).sort()).toEqual([200, 422]);
      const loser = res.find((r) => r.status === 422)!;
      expect(loser.body.code).toBe('MODULAR_MAPPING_INVALID');
      expect(loser.body.details.entries[0].reason).toBe('taken');
      expect(await t.prisma.modularSystemProduct.count({ where: { productId: p } })).toBe(1);
      const loserId = res[0]!.status === 422 ? a : b;
      expect(await audits(loserId, 'modular.mapping.update')).toBe(0);
      expect(await version(loserId)).toBe(2);
    });

    it('a mapping write racing a revision that drops its key: serialised, never a mapping onto a key of neither revision', async () => {
      const id = (await create().expect(201)).body.id as string;
      await revise(id, null).expect(201);
      const p = await product('armless-sofa');
      const without = payload(MODULES.filter(([k]) => k !== 'armless-sofa'));
      const [mapping, revision] = await Promise.all([
        map(id, 2, [{ moduleKey: 'armless-sofa', finishKey: 'dove', productId: p, variantId: null }]),
        revise(id, 1, without),
      ]);
      expect(revision.status).toBe(201);
      expect([200, 409]).toContain(mapping.status);
      const rows = await t.prisma.modularSystemProduct.count({ where: { systemId: id } });
      if (mapping.status === 409) expect(rows).toBe(0);
      else {
        // The mapping landed first; the later revision leaves the row in place, readable and reported as retired.
        expect(rows).toBe(1);
        const v = await t.http().post(`${api}/admin/modular-systems/${id}/validate`).set(bearer(admin)).expect(200);
        expect(v.body.retired).toEqual([{ moduleKey: 'armless-sofa', finishKey: 'dove', productId: p, variantId: null }]);
      }
      // Against revision 2 the key is unknown.
      expect((await map(id, await version(id), [{ moduleKey: 'armless-sofa', finishKey: 'linen', productId: p, variantId: null }]).expect(422)).body.details.entries[0].reason).toBe('key_unknown');
    });

    it('the commit-time triggers are the backstop: a product moved out of the subtree is refused at its own write', async () => {
      const { dove } = await bagley();
      await expect(t.prisma.product.update({ where: { id: dove.get('corner')! }, data: { categoryId: otherCategoryId } })).rejects.toThrow(/modular_mapping_category_subtree/);
      await expect(t.prisma.product.update({ where: { id: dove.get('corner')! }, data: { isBundle: true } })).rejects.toThrow(/modular_mapping_product_shape/);
      // Through the API an ordinary product write refused by a mapping trigger is a 409, never a 500, and carries no SQL.
      const moved = await t.http().patch(`${api}/vendor/products/${dove.get('corner')}`).set(bearer(vendor.token)).send({ categoryId: otherCategoryId }).expect(409);
      expect(moved.body).toEqual({ statusCode: 409, code: 'PRODUCT_MODULAR_MAPPED', message: expect.any(String), details: { constraint: 'modular_mapping_category_subtree' } });
      expect((await t.prisma.product.findUniqueOrThrow({ where: { id: dove.get('corner')! } })).categoryId).toBe(rootCategoryId);
      // Soft-deleting or taking down a mapped product stays free (designs and public reads handle it).
      await t.prisma.product.update({ where: { id: dove.get('corner')! }, data: { deletedAt: new Date() } });
      await t.prisma.product.update({ where: { id: dove.get('corner')! }, data: { deletedAt: null } });
    });
  });

  describe('candidates (MOD-2)', () => {
    const candidates = (id: string, qs = '', token = admin) => t.http().get(`${api}/admin/modular-systems/${id}/candidates${qs}`).set(bearer(token));

    it('lists only the system vendor products of the category subtree; paging and q; rows carry media, variants and mappedAt', async () => {
      const id = (await create().expect(201)).body.id as string;
      await revise(id, null).expect(201);
      const own = await Promise.all(Array.from({ length: 52 }, (_, i) => product('armless-chair', { name: `Cand ${stamp} ${String(i).padStart(2, '0')}` })));
      const wrongVendor = await product('armless-chair', { vendorId: otherVendor.id, name: `Cand ${stamp} foreign` });
      const wrongCategory = await product('armless-chair', { categoryId: otherCategoryId, name: `Cand ${stamp} outside` });
      const deleted = await product('armless-chair', { deletedAt: new Date(), name: `Cand ${stamp} deleted` });
      // The subtree rule is always exercised: this test creates its own child category (removed in afterAll).
      const child = await t.prisma.category.create({ data: { name: `Cand ${stamp} child`, slug: `cand-${stamp}-child`, depth: 1, parentId: rootCategoryId } });
      categoryIds.push(child.id);
      const sub = await product('armless-chair', { categoryId: child.id, name: `Cand ${stamp} sub` });
      // Non-public products are candidates too, with their status; a draft and an inactive one.
      const draft = await product('armless-chair', { status: 'DRAFT', name: `Cand ${stamp} draft` });
      const inactive = await product('armless-chair', { status: 'INACTIVE', name: `Cand ${stamp} inactive` });

      const first = await candidates(id, `?q=${encodeURIComponent(`cand ${stamp}`.toUpperCase())}`).expect(200);
      const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
      expect(first.body).toMatchObject({ total: own.length + 3, page: 1, pageSize: 50 });
      expect(first.body.items).toHaveLength(50);
      const second = await candidates(id, `?q=${encodeURIComponent(`Cand ${stamp}`)}&page=2`).expect(200);
      const seen = [...ids(first.body.items), ...ids(second.body.items)];
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toEqual(expect.arrayContaining(own));
      for (const excluded of [wrongVendor, wrongCategory, deleted]) expect(seen).not.toContain(excluded);
      expect(seen).toEqual(expect.arrayContaining([sub, draft, inactive]));
      expect(second.body.items.length).toBe(own.length + 3 - 50);
      const byId = new Map<string, { status: string }>([...first.body.items, ...second.body.items].map((r: { id: string; status: string }) => [r.id, r]));
      expect(byId.get(draft)?.status).toBe('DRAFT');
      expect(byId.get(inactive)?.status).toBe('INACTIVE');
      expect(byId.get(sub)?.status).toBe('ACTIVE');

      const narrow = await candidates(id, `?q=${encodeURIComponent(`${stamp} 07`)}`).expect(200);
      expect(narrow.body.items.map((r: { name: string }) => r.name)).toEqual([`Cand ${stamp} 07`]);
      expect(narrow.body.items[0]).toEqual({
        id: own[7], name: `Cand ${stamp} 07`, status: 'ACTIVE', width: 0.674, depth: 1.02, price: expect.any(Number),
        thumbnailUrl: null, glbUrl: null, mobileGlbUrl: null, variants: [],
      });
      await candidates(id, '?q=%00zz').expect(400);
      // a blank q is refused (400), not read as "everything"
      await candidates(id, '?q=%20%20%20').expect(400);
      await candidates(id, '?q=%09').expect(400);
      await candidates(id, '?q=').expect(400);
      await candidates(id, '?q=zz-nothing-%25').expect(200);
      await candidates(id, '?page=0').expect(400);
      await candidates('not-a-uuid').expect(400);
      await candidates('00000000-0000-4000-8000-000000000000').expect(404);
    });

    it('mappedAt, variants and current media; a query cannot widen vendor or category', async () => {
      const { id, dove } = await bagley();
      const chair = dove.get('armless-chair')!;
      await t.prisma.productVariant.create({ data: { productId: chair, name: 'Gri', type: 'COLOUR', value: '#888888', available: false } });
      await t.prisma.productImage.create({ data: { productId: chair, objectKey: `k-${stamp}`, url: `http://localhost/${stamp}.webp`, sortOrder: 0 } });
      await t.prisma.asset3D.create({
        data: { productId: chair, tier: 'TIER1_TEAM', sourceFormat: 'GLB', glbUrl: `http://localhost/${stamp}.glb`, mobileGlbUrl: `http://localhost/${stamp}-m.glb`, version: 1, status: 'VALIDATED', isCurrent: true, boundsWidth: 1, boundsDepth: 1, boundsHeight: 1 },
      });
      await candidates(id, `?vendorId=${otherVendor.id}`).expect(400);
      await candidates(id, `?categoryId=${otherCategoryId}`).expect(400);
      const res = await candidates(id, `?q=armless-chair ${stamp}`).expect(200);
      const row = res.body.items.find((r: { id: string }) => r.id === chair);
      expect(row).toMatchObject({
        thumbnailUrl: `http://localhost/${stamp}.webp`, glbUrl: `http://localhost/${stamp}.glb`, mobileGlbUrl: `http://localhost/${stamp}-m.glb`,
        variants: [{ name: 'Gri', available: false }], mappedAt: { moduleKey: 'armless-chair', finishKey: 'dove' },
      });
      const free = res.body.items.find((r: { id: string }) => r.id !== chair);
      if (free) expect(free).not.toHaveProperty('mappedAt');

      // Only the current VALIDATED asset feeds the URLs: a newer ADMIN_REVIEW or PENDING version never shows, and an old
      // non-current one neither.
      await t.prisma.asset3D.create({
        data: { productId: chair, tier: 'TIER1_TEAM', sourceFormat: 'GLB', glbUrl: `http://localhost/${stamp}-review.glb`, mobileGlbUrl: `http://localhost/${stamp}-review-m.glb`, version: 2, status: 'ADMIN_REVIEW', isCurrent: true, boundsWidth: 1, boundsDepth: 1, boundsHeight: 1 },
      });
      await t.prisma.asset3D.create({
        data: { productId: chair, tier: 'TIER1_TEAM', sourceFormat: 'GLB', glbUrl: `http://localhost/${stamp}-pending.glb`, version: 3, status: 'PENDING', isCurrent: false, boundsWidth: 1, boundsDepth: 1, boundsHeight: 1 },
      });
      const again = await candidates(id, `?q=armless-chair ${stamp}`).expect(200);
      const same = again.body.items.find((r: { id: string }) => r.id === chair);
      expect(same).toMatchObject({ glbUrl: `http://localhost/${stamp}.glb`, mobileGlbUrl: `http://localhost/${stamp}-m.glb` });
      expect(JSON.stringify(same)).not.toContain('review');
      expect(JSON.stringify(same)).not.toContain('pending');
      // once the only current asset is not VALIDATED, there are no model URLs at all
      await t.prisma.asset3D.updateMany({ where: { productId: chair, version: 1 }, data: { status: 'ADMIN_REVIEW' } });
      const none = (await candidates(id, `?q=armless-chair ${stamp}`).expect(200)).body.items.find((r: { id: string }) => r.id === chair);
      expect(none).toMatchObject({ glbUrl: null, mobileGlbUrl: null });
      const detailNone = await t.http().get(`${api}/admin/modular-systems/${id}`).set(bearer(admin)).expect(200);
      expect(detailNone.body.mapping.find((m: { productId: string }) => m.productId === chair).product).toMatchObject({ glbUrl: null, mobileGlbUrl: null });
    });

    it('MODERATOR, VENDOR_OPS and ANALYST read (200); CONTENT_EDITOR, vendors 403; anonymous 401', async () => {
      const id = (await create().expect(201)).body.id as string;
      const [moderator, ops, analyst, editor] = await Promise.all([staff('MODERATOR'), staff('VENDOR_OPS'), staff('ANALYST'), staff('CONTENT_EDITOR')]);
      for (const token of [moderator, ops, analyst]) await candidates(id, '', token).expect(200);
      await candidates(id, '', editor).expect(403);
      await candidates(id, '', vendor.token).expect(403);
      await t.http().get(`${api}/admin/modular-systems/${id}/candidates`).expect(401);
    });

    it('detail mapping rows carry the product price and current media, also for a non-public product', async () => {
      const { id, dove } = await bagley();
      const corner = dove.get('corner')!;
      await t.prisma.product.update({ where: { id: corner }, data: { status: 'INACTIVE' } });
      await t.prisma.productImage.create({ data: { productId: corner, objectKey: `d-${stamp}`, url: `http://localhost/${stamp}-d.webp`, sortOrder: 0 } });
      await t.prisma.asset3D.create({
        data: { productId: corner, tier: 'TIER1_TEAM', sourceFormat: 'GLB', glbUrl: `http://localhost/${stamp}-d.glb`, mobileGlbUrl: `http://localhost/${stamp}-dm.glb`, version: 1, status: 'VALIDATED', isCurrent: true, boundsWidth: 1, boundsDepth: 1, boundsHeight: 1 },
      });
      const res = await t.http().get(`${api}/admin/modular-systems/${id}`).set(bearer(admin)).expect(200);
      const row = res.body.mapping.find((m: { productId: string }) => m.productId === corner);
      expect(row.product).toMatchObject({
        status: 'INACTIVE', price: expect.any(Number), thumbnailUrl: `http://localhost/${stamp}-d.webp`,
        glbUrl: `http://localhost/${stamp}-d.glb`, mobileGlbUrl: `http://localhost/${stamp}-dm.glb`,
      });
      const bare = res.body.mapping.find((m: { productId: string }) => m.productId === dove.get('armless-chair'));
      expect(bare.product).toMatchObject({ thumbnailUrl: null, glbUrl: null, mobileGlbUrl: null });
    });
  });

  describe('ACTIVE', () => {
    it('MOD-7 7a-4: a preset module mapped only in a non-default finish still covers the preset (mixed colours)', async () => {
      const { id } = await bagley({ linen: true });
      const v = await version(id);
      // The chair now exists in Linen only: the straight preset builds with a Linen chair, so it is covered.
      await map(id, v, [], [{ moduleKey: 'armless-chair', finishKey: 'dove' }]).expect(200);
      await patch(id, { contentVersion: v + 1, status: 'ACTIVE' }).expect(200);
    });

    it('refuses each failing precondition, then publishes; HIDDEN -> ACTIVE runs them again', async () => {
      const bare = (await create().expect(201)).body.id as string;
      expect((await patch(bare, { contentVersion: 1, status: 'ACTIVE' }).expect(422)).body.details.reasons).toEqual(['no-revision']);

      const { id, dove } = await bagley();
      const v = await version(id);
      // coverage: drop the chair of the straight preset
      await map(id, v, [], [{ moduleKey: 'armless-chair', finishKey: 'dove' }]).expect(200);
      expect((await patch(id, { contentVersion: v + 1, status: 'ACTIVE' }).expect(422)).body.details.reasons).toEqual(['coverage:straight']);
      await map(id, v + 1, [{ moduleKey: 'armless-chair', finishKey: 'dove', productId: dove.get('armless-chair')!, variantId: null }]).expect(200);
      // visibility: a preset product that is not public
      await t.prisma.product.update({ where: { id: dove.get('corner')! }, data: { status: 'INACTIVE' } });
      expect((await patch(id, { contentVersion: v + 2, status: 'ACTIVE' }).expect(422)).body.details.reasons).toEqual(['hidden:corner:dove']);
      await t.prisma.product.update({ where: { id: dove.get('corner')! }, data: { status: 'ACTIVE' } });
      // footprint drift after mapping (a catalogue fix)
      await t.prisma.product.update({ where: { id: dove.get('laf-sofa')! }, data: { depth: 1.2 } });
      expect((await patch(id, { contentVersion: v + 2, status: 'ACTIVE' }).expect(422)).body.details.reasons).toEqual(['footprint:laf-sofa:dove']);
      await t.prisma.product.update({ where: { id: dove.get('laf-sofa')! }, data: { depth: footprint('laf-sofa').d } });
      expect(await audits(id, 'modular.system.status')).toBe(0);

      const ok = await patch(id, { contentVersion: v + 2, status: 'ACTIVE' }).expect(200);
      expect(ok.body).toMatchObject({ status: 'ACTIVE', contentVersion: v + 3, moderatedVersion: v + 3 });
      expect(await audits(id, 'modular.system.status')).toBe(1);
      await patch(id, { contentVersion: v + 3, status: 'HIDDEN' }).expect(200);
      expect((await patch(id, { contentVersion: v + 4, status: 'DRAFT' }).expect(422)).body.details.reasons).toEqual(['path:HIDDEN->DRAFT']);
      await t.prisma.product.update({ where: { id: dove.get('raf-loveseat')! }, data: { takenDownAt: new Date() } });
      expect((await patch(id, { contentVersion: v + 4, status: 'ACTIVE' }).expect(422)).body.details.reasons).toEqual(['hidden:raf-loveseat:dove']);
      await t.prisma.product.update({ where: { id: dove.get('raf-loveseat')! }, data: { takenDownAt: null } });
      await patch(id, { contentVersion: v + 4, status: 'ACTIVE' }).expect(200);
    });

    it('invariants: a revision that breaks a mapped footprint and a remove that breaks preset coverage are refused', async () => {
      const { id } = await bagley({ active: true });
      const v = await version(id);
      const wider = payload(MODULES.map(([k, type, w, d]) => (k === 'corner' ? [k, type, w + 0.05, d] : [k, type, w, d])));
      const res = await revise(id, 1, wider).expect(422);
      expect(res.body).toMatchObject({ code: 'MODULAR_PAYLOAD_INVALID', details: { reasons: ['footprint:corner:dove'] } });
      const gap = await map(id, v, [], [{ moduleKey: 'corner', finishKey: 'dove' }]).expect(422);
      expect(gap.body).toMatchObject({ code: 'MODULAR_ACTIVE_COVERAGE', details: { presets: ['l-right'] } });
      // A revision whose new preset is not mapped is a coverage gap too.
      const more = payload(MODULES, [...payload().presets, { key: 'sofa', labelTr: 'Kanepe', shape: 'STRAIGHT', chain: ['laf-sofa', 'armless-sofa', 'raf-loveseat'] }]);
      expect((await revise(id, 1, more).expect(422)).body).toMatchObject({ code: 'MODULAR_ACTIVE_COVERAGE', details: { presets: ['sofa'] } });
      expect(await version(id)).toBe(v);
      // A valid revision on an ACTIVE system lands.
      await revise(id, 1, payload()).expect(201);
    });

    it('validate lays out every preset and reports the coverage matrix without writing', async () => {
      const { id, dove } = await bagley();
      const v = await version(id);
      const res = await t.http().post(`${api}/admin/modular-systems/${id}/validate`).set(bearer(admin)).expect(200);
      expect(res.body.issues).toEqual([]);
      expect(res.body.presets.map((p: { key: string; ok: boolean }) => `${p.key}:${p.ok}`)).toEqual(['straight:true', 'l-right:true']);
      const straight = res.body.presets[0];
      expect(straight.modules).toHaveLength(3);
      expect(straight.bounds.rect.maxX - straight.bounds.rect.minX).toBeCloseTo(1.388 + 0.674 + 1.388, 6);
      const cell = res.body.coverage.find((c: { moduleKey: string; finishKey: string }) => c.moduleKey === 'corner' && c.finishKey === 'dove');
      expect(cell).toMatchObject({ state: 'mapped', productId: dove.get('corner'), footprintDeltaCm: { dw: 0, dd: 0 }, problems: [] });
      expect(res.body.coverage.find((c: { moduleKey: string; finishKey: string }) => c.moduleKey === 'corner' && c.finishKey === 'linen')).toMatchObject({ state: 'missing' });
      expect(res.body.coverage).toHaveLength(MODULES.length * 2);
      expect(await version(id)).toBe(v);
    });
  });

  // ───────────────────────── MOD-9a storage kind ─────────────────────────

  describe('MOD-9a storage kind', () => {
    let storageRootId: string;
    let storageLeafId: string;

    /** MOD-9 §0.1 Iris Ohyama CX: two 29 cm deep units and the 29 × 29 corner piece (metres); default storage connectors. */
    const CX: [string, ModularModuleType, number, number, number][] = [
      ['cx1', 'UNIT', 0.415, 0.29, 0.305],
      ['cx3', 'UNIT', 0.414, 0.29, 0.876],
      ['cx3c', 'CORNER_UNIT', 0.29, 0.29, 0.872],
    ];
    const storageConnectors = (type: ModularModuleType, w: number, d: number): ModularConnector[] => {
      const left: ModularConnector = { key: 'l', x: -w / 2, z: -d / 2, side: 'LEFT', profile: 'storage' };
      if (type === 'CORNER_UNIT') return [left, { key: 'f', x: w / 2, z: d / 2, side: 'FRONT', profile: 'storage', mates: 'LEFT' }];
      return [left, { key: 'r', x: w / 2, z: -d / 2, side: 'RIGHT', profile: 'storage' }];
    };
    const storagePayload = (rules: Record<string, unknown> = { maxModules: 8 }) => ({
      payloadVersion: 1,
      modules: CX.map(([key, moduleType, w, d]) => ({ key, moduleType, labelTr: key, labelEn: key, footprint: { w, d }, connectors: storageConnectors(moduleType, w, d) })),
      finishes: [{ key: 'brown', labelTr: 'Kahve', labelEn: 'Brown' }],
      presets: [
        { key: 'run', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['cx1', 'cx3'] },
        { key: 'l', labelTr: 'L', shape: 'L_RIGHT', chain: ['cx3', 'cx3c', 'cx1'] },
      ],
      rules,
    });
    const storage = (body: Record<string, unknown> = {}) => create(admin, { kind: 'STORAGE', categoryId: storageLeafId, name: `Iris CX ${stamp}`, ...body });

    beforeAll(async () => {
      storageRootId = (await t.prisma.category.findUniqueOrThrow({ where: { slug: 'depolama' } })).id;
      storageLeafId = (await t.prisma.category.findFirstOrThrow({ where: { parent: { slug: 'depolama' } }, orderBy: { slug: 'asc' } })).id;
    });

    it('create: STORAGE under depolama (root or descendant), audited with its kind; each kind refused under the other root', async () => {
      const leaf = await storage().expect(201);
      expect(leaf.body).toMatchObject({ kind: 'STORAGE', status: 'DRAFT', categoryId: storageLeafId });
      expect((await storage({ categoryId: storageRootId }).expect(201)).body.kind).toBe('STORAGE');
      const audit = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { targetId: leaf.body.id, action: 'modular.system.create' } });
      expect(audit.metadata).toMatchObject({ kind: 'STORAGE' });
      // STORAGE in moduler-kanepe, SOFA (explicit and default) in depolama.
      const wrongRoot = await storage({ categoryId: rootCategoryId }).expect(422);
      expect(wrongRoot.body).toMatchObject({ code: 'MODULAR_CATEGORY_INVALID', message: 'The category is not depolama or one of its descendants.', details: { kind: 'STORAGE', root: 'depolama' } });
      for (const kind of ['SOFA', undefined]) {
        const res = await create(admin, { categoryId: storageLeafId, ...(kind ? { kind } : {}) }).expect(422);
        expect(res.body).toMatchObject({ code: 'MODULAR_CATEGORY_INVALID', message: 'The category is not moduler-kanepe or one of its descendants.', details: { kind: 'SOFA', root: 'moduler-kanepe' } });
      }
      // The reserved and unknown kinds are not creatable.
      for (const kind of ['WARDROBE', 'storage', 'TV']) expect((await storage({ kind }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    });

    it('the kind is immutable: a PATCH carrying it is refused and changes nothing', async () => {
      const id = (await storage().expect(201)).body.id as string;
      const before = await version(id);
      expect((await patch(id, { contentVersion: before, kind: 'SOFA' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
      expect((await patch(id, { contentVersion: before, name: `Renamed ${stamp}`, kind: 'SOFA' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
      const sofa = (await create().expect(201)).body.id as string;
      await patch(sofa, { contentVersion: await version(sofa), kind: 'STORAGE' }).expect(400);
      expect(await t.prisma.modularSystem.findUniqueOrThrow({ where: { id } })).toMatchObject({ kind: 'STORAGE', contentVersion: before });
      expect((await t.prisma.modularSystem.findUniqueOrThrow({ where: { id: sofa } })).kind).toBe('SOFA');
      // A rename still works and keeps the kind.
      expect((await patch(id, { contentVersion: before, name: `Renamed ${stamp}` }).expect(200)).body.kind).toBe('STORAGE');
    });

    it('revisions: module types by kind (type-kind), free only for SOFA (free-kind), STORAGE defaults openEnd to ALLOW', async () => {
      const shelf = (await storage().expect(201)).body.id as string;
      const sofa = (await create().expect(201)).body.id as string;
      // A sofa revision in a STORAGE system and the reverse.
      expect((await revise(shelf, null, payload()).expect(422)).body).toMatchObject({
        code: 'MODULAR_PAYLOAD_INVALID',
        details: { reasons: MODULES.map(([key]) => `type-kind:${key}`) },
      });
      expect((await revise(sofa, null, storagePayload({ maxModules: 8, openEnd: 'WARN' })).expect(422)).body.details.reasons).toEqual(['type-kind:cx1', 'type-kind:cx3', 'type-kind:cx3c']);
      // An ottoman (free) in a STORAGE system.
      const withOttoman = storagePayload();
      withOttoman.modules.push({ key: 'pouf', moduleType: 'OTTOMAN', labelTr: 'Puf', labelEn: 'Pouf', footprint: { w: 0.5, d: 0.5 }, connectors: [], free: true } as never);
      expect((await revise(shelf, null, withOttoman).expect(422)).body.details.reasons).toEqual(['type-kind:pouf', 'free-kind:pouf']);
      // A SOFA revision without openEnd is still a schema error; STORAGE stores ALLOW.
      const noOpenEnd = { ...payload(), rules: { maxModules: 8 } };
      expect((await revise(sofa, null, noOpenEnd).expect(422)).body.details.reasons).toEqual(['schema:rules.openEnd']);
      expect(await audits(shelf, 'modular.revision.create')).toBe(0);
      await revise(shelf, null, storagePayload()).expect(201);
      const stored = await t.prisma.modularSystemRev.findUniqueOrThrow({ where: { systemId_rev: { systemId: shelf, rev: 1 } } });
      expect((stored.payload as { rules: unknown }).rules).toEqual({ maxModules: 8, openEnd: 'ALLOW' });
      // A given openEnd is kept.
      await revise(shelf, 1, storagePayload({ maxModules: 6, openEnd: 'WARN' })).expect(201);
      const second = await t.prisma.modularSystemRev.findUniqueOrThrow({ where: { systemId_rev: { systemId: shelf, rev: 2 } } });
      expect((second.payload as { rules: unknown }).rules).toEqual({ maxModules: 6, openEnd: 'WARN' });
      // The sofa system is unchanged.
      await revise(sofa, null).expect(201);
      // A revision for an unknown system is 404 before the payload is judged (an invalid payload proves the order).
      expect((await revise(randomUUID(), null, { payloadVersion: 1, modules: [] } as never).expect(404)).body.code).toBe('NOT_FOUND');
    });

    it('publishes and reads back: validate lays out the L, the public read has kind STORAGE and the product dimensions; flag off 404', async () => {
      const id = (await storage().expect(201)).body.id as string;
      await revise(id, null, storagePayload()).expect(201);
      const products = new Map<string, string>();
      for (const [key, , w, d, h] of CX) products.set(key, await product(key, { width: w, depth: d, height: h, categoryId: storageLeafId }));
      await map(id, await version(id), [...products].map(([moduleKey, productId]) => ({ moduleKey, finishKey: 'brown', productId, variantId: null }))).expect(200);
      const validate = await t.http().post(`${api}/admin/modular-systems/${id}/validate`).set(bearer(admin)).expect(200);
      expect(validate.body.issues).toEqual([]);
      expect(validate.body.presets.map((p: { key: string; ok: boolean }) => [p.key, p.ok])).toEqual([['run', true], ['l', true]]);
      await patch(id, { contentVersion: await version(id), status: 'ACTIVE' }).expect(200);
      const slug = (await t.prisma.modularSystem.findUniqueOrThrow({ where: { id } })).slug;
      await t.http().get(`${api}/modular-systems/${slug}`).expect(404);
      flags.MODULAR_ENABLED = true;
      const res = await t.http().get(`${api}/modular-systems/${slug}`).expect(200);
      expect(res.body.system).toEqual({ id, slug, name: expect.any(String), kind: 'STORAGE', currentRev: 1 });
      expect(res.body.payload.rules).toEqual({ maxModules: 8, openEnd: 'ALLOW' });
      const cx3 = res.body.mapping.find((m: { moduleKey: string }) => m.moduleKey === 'cx3');
      expect(cx3.product).toMatchObject({ id: products.get('cx3'), width: 0.414, depth: 0.29, height: 0.876 });
      expect((await t.http().get(`${api}/modular-systems/by-product/${products.get('cx3c')}`).expect(200)).body.system.kind).toBe('STORAGE');
    });
  });

  // ───────────────────────── public reads ─────────────────────────

  describe('public reads', () => {
    it('by-id: same body and headers as the slug read, flag off 404, non-ACTIVE and random ids the same 404, route order', async () => {
      const { id } = await bagley({ active: true });
      const slug = (await t.prisma.modularSystem.findUniqueOrThrow({ where: { id } })).slug;
      await t.http().get(`${api}/modular-systems/by-id/${id}`).expect(404);
      flags.MODULAR_ENABLED = true;
      const bySlug = await t.http().get(`${api}/modular-systems/${slug}`).expect(200);
      const byId = await t.http().get(`${api}/modular-systems/by-id/${id}`).expect(200);
      expect(byId.body).toEqual(bySlug.body);
      expect(byId.headers['cache-control']).toBe('private, max-age=60');
      // Route order: by-id is not read as a slug, and a malformed id is a 400 from the pipe.
      await t.http().get(`${api}/modular-systems/by-id/not-a-uuid`).expect(400);
      await patch(id, { contentVersion: await version(id), status: 'HIDDEN' }).expect(200);
      const hidden = await t.http().get(`${api}/modular-systems/by-id/${id}`).expect(404);
      const random = await t.http().get(`${api}/modular-systems/by-id/${randomUUID()}`).expect(404);
      expect(hidden.body).toEqual(random.body);
      const draft = await bagley();
      expect((await t.http().get(`${api}/modular-systems/by-id/${draft.id}`).expect(404)).body).toEqual(random.body);
    });

    it('flag off 404; DRAFT and HIDDEN 404; ACTIVE with visible products only, explicit fields, private cache', async () => {
      const { id, dove } = await bagley({ active: true, linen: true });
      const slug = (await t.prisma.modularSystem.findUniqueOrThrow({ where: { id } })).slug;
      await t.http().get(`${api}/modular-systems/${slug}`).expect(404);
      await t.http().get(`${api}/modular-systems/by-product/${dove.get('corner')}`).expect(404);
      flags.MODULAR_ENABLED = true;
      // A variant row (unavailable variants are listed) on a non-preset module, and a hidden product.
      const sofa = await product('armless-sofa');
      const variant = await t.prisma.productVariant.create({ data: { productId: sofa, name: 'Gri', type: 'COLOUR', value: '#777777', priceDelta: 250, available: false, sku: 'V-SKU', stock: 0 } });
      await map(id, await version(id), [{ moduleKey: 'armless-sofa', finishKey: 'dove', productId: sofa, variantId: variant.id }]).expect(200);
      await t.prisma.product.update({ where: { id: dove.get('laf-sofa')! }, data: { status: 'INACTIVE' } });
      const res = await t.http().get(`${api}/modular-systems/${slug}`).expect(200);
      expect(res.headers['cache-control']).toBe('private, max-age=60');
      expect(res.body.system).toEqual({ id, slug, name: expect.any(String), kind: 'SOFA', currentRev: 1 });
      expect(res.body.payload.modules).toHaveLength(MODULES.length);
      const keys = res.body.mapping.map((m: { moduleKey: string; finishKey: string }) => `${m.moduleKey}|${m.finishKey}`);
      expect(keys).not.toContain('laf-sofa|dove');
      expect(keys).toContain('corner|dove');
      const sofaRow = res.body.mapping.find((m: { moduleKey: string }) => m.moduleKey === 'armless-sofa');
      expect(sofaRow).toEqual({
        moduleKey: 'armless-sofa', finishKey: 'dove',
        product: { id: sofa, name: expect.any(String), price: expect.any(Number), width: 2.092, depth: 1.127, height: 0.9, thumbnail: null, glb: null, mobileGlb: null },
        variant: { id: variant.id, name: 'Gri', priceDelta: 250, available: false },
      });
      expect(JSON.stringify(res.body)).not.toMatch(/"(sku|stock|minStock|leadTimeDays)"/);
      const byProduct = await t.http().get(`${api}/modular-systems/by-product/${dove.get('corner')}`).expect(200);
      expect(byProduct.body.system.id).toBe(id);
      expect(byProduct.headers['cache-control']).toBe('private, max-age=60');
      // A product that is not visible has no system to show.
      await t.http().get(`${api}/modular-systems/by-product/${dove.get('laf-sofa')}`).expect(404);
      await t.http().get(`${api}/modular-systems/by-product/${randomUUID()}`).expect(404);
      await t.http().get(`${api}/modular-systems/by-product/nope`).expect(400);
      // HIDDEN and DRAFT are not shown.
      await patch(id, { contentVersion: await version(id), status: 'HIDDEN' }).expect(200);
      await t.http().get(`${api}/modular-systems/${slug}`).expect(404);
      await t.http().get(`${api}/modular-systems/by-product/${dove.get('corner')}`).expect(404);
      const draft = await bagley();
      const draftSlug = (await t.prisma.modularSystem.findUniqueOrThrow({ where: { id: draft.id } })).slug;
      await t.http().get(`${api}/modular-systems/${draftSlug}`).expect(404);
      await t.http().get(`${api}/modular-systems/by-product/${draft.dove.get('corner')}`).expect(404);
    });

    it('revisions: authenticated, flag-independent, ≤ 16 distinct pairs, DRAFT never served, HIDDEN readable, immutable cache only when complete', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const read = (pairs?: string | string[]) => {
        const req = t.http().get(`${api}/modular-systems/revisions`).set(bearer(user.accessToken));
        return pairs === undefined ? req : req.query({ pairs });
      };
      const hidden = await bagley({ active: true });
      await patch(hidden.id, { contentVersion: await version(hidden.id), status: 'HIDDEN' }).expect(200);
      const draft = await bagley();
      await t.http().get(`${api}/modular-systems/revisions`).query({ pairs: `${hidden.id}:1` }).expect(401);
      // Route order: `revisions` is not read as a slug.
      const empty = await read().expect(200);
      expect(empty.body).toEqual([]);
      expect(empty.headers['cache-control']).toBe('private, no-store');
      const found = await read(`${hidden.id}:1`).expect(200);
      expect(found.body).toEqual([{ systemId: hidden.id, rev: 1, payload: expect.objectContaining({ payloadVersion: 1 }) }]);
      expect(found.headers['cache-control']).toBe('private, max-age=31536000, immutable');
      const partial = await read(`${hidden.id}:1,${draft.id}:1,${randomUUID()}:1`).expect(200);
      expect(partial.body.map((r: { systemId: string }) => r.systemId)).toEqual([hidden.id]);
      expect(partial.headers['cache-control']).toBe('private, no-store');
      for (const bad of [`${hidden.id}:0`, `${hidden.id}`, 'x:1', `${hidden.id}:1,${hidden.id}:1`, Array.from({ length: 17 }, () => `${randomUUID()}:1`).join(',')])
        expect((await read(bad).expect(400)).body.code).toBe('PAIRS_INVALID');
      expect((await read([`${hidden.id}:1`, `${hidden.id}:1`]).expect(400)).body.code).toBe('PAIRS_INVALID');
      await read(Array.from({ length: 16 }, () => `${randomUUID()}:1`).join(',')).expect(200);
    });
  });

  // ───────────────────────── MOD-4 §2: the per-product `modular` field ─────────────────────────

  describe('product modular field (MOD-4)', () => {
    const spy = () => vi.spyOn(t.prisma.modularSystemProduct, 'findMany');
    const surfaces = async (productId: string, slug: string) => {
      const name = (await t.prisma.product.findUniqueOrThrow({ where: { id: productId } })).name;
      const list = await t.http().get(`${api}/products`).query({ q: name, pageSize: 48 }).expect(200);
      const batch = await t.http().get(`${api}/products/batch`).query({ ids: productId, placement: 'saved' }).expect(200);
      const detail = await t.http().get(`${api}/products/${slug}`).expect(200);
      return {
        list: list.body.items.find((i: { id: string }) => i.id === productId),
        batch: batch.body.find((i: { id: string }) => i.id === productId),
        detail: detail.body,
      };
    };

    it('flag off: null everywhere and no modular query is made', async () => {
      const { dove } = await bagley({ active: true });
      const pid = dove.get('corner')!;
      const slug = (await t.prisma.product.findUniqueOrThrow({ where: { id: pid } })).slug;
      const s = spy();
      const r = await surfaces(pid, slug);
      expect(r.list.modular).toBeNull();
      expect(r.batch.modular).toBeNull();
      expect(r.detail.modular).toBeNull();
      expect(s).not.toHaveBeenCalled();
      s.mockRestore();
    });

    it('batch: a mapped product that is inactive or from an unapproved vendor gets modular null', async () => {
      flags.MODULAR_ENABLED = true;
      const { dove } = await bagley({ active: true });
      const [inactive, visible] = [dove.get('corner')!, dove.get('armless-chair')!];
      // The read behind the endpoint: a visitor is not given such a product at all (GENEL-25).
      const batch = async (ids: string[]) => new Map<string, unknown>((await t.app.get(ProductsService).editorBatch(ids, { placement: 'saved' })).map((b) => [b.id, b.modular]));
      await t.prisma.product.update({ where: { id: inactive }, data: { status: 'INACTIVE' } });
      const a = await batch([inactive, visible]);
      expect(a.get(inactive)).toBeNull();
      expect(a.get(visible)).not.toBeNull();
      await t.prisma.product.update({ where: { id: inactive }, data: { status: 'ACTIVE' } });
      // An unapproved vendor's product is not public either.
      await t.prisma.vendorProfile.update({ where: { id: vendor.id }, data: { status: 'PENDING' } });
      try {
        expect((await batch([visible])).get(visible)).toBeNull();
      } finally {
        await t.prisma.vendorProfile.update({ where: { id: vendor.id }, data: { status: 'APPROVED' } });
      }
      expect((await batch([visible])).get(visible)).not.toBeNull();
    });

    it('ACTIVE: set on list, batch and detail with one query per page; DRAFT and HIDDEN are null with the same shape as a plain product', async () => {
      flags.MODULAR_ENABLED = true;
      const { id, dove } = await bagley({ active: true });
      const pid = dove.get('corner')!;
      const row = await t.prisma.modularSystem.findUniqueOrThrow({ where: { id } });
      const slug = (await t.prisma.product.findUniqueOrThrow({ where: { id: pid } })).slug;
      const want = { systemId: id, slug: row.slug, name: row.name };

      const s = spy();
      const name = (await t.prisma.product.findUniqueOrThrow({ where: { id: pid } })).name;
      const list = await t.http().get(`${api}/products`).query({ q: name, pageSize: 48 }).expect(200);
      // MOD-8 §6.2: a list card carries `series` (null without the series collapse); batch and detail keep the plain block.
      expect(list.body.items.find((i: { id: string }) => i.id === pid).modular).toEqual({ ...want, series: null });
      expect(s).toHaveBeenCalledTimes(1); // one query for the page, not one per card
      s.mockClear();
      const batch = await t.http().get(`${api}/products/batch`).query({ ids: [...dove.values()].join(','), placement: 'saved' }).expect(200);
      expect(batch.body).toHaveLength(dove.size);
      expect(batch.body.every((b: { modular: { systemId: string } | null }) => b.modular?.systemId === id)).toBe(true);
      expect(s).toHaveBeenCalledTimes(1); // N products, one query
      s.mockClear();
      const detail = await t.http().get(`${api}/products/${slug}`).expect(200);
      expect(detail.body.modular).toEqual(want);
      expect(s.mock.calls.length).toBeLessThanOrEqual(2); // the product, plus one for its otherFromVendor cards page
      s.mockRestore();

      // A plain product (no mapping) is the reference for the shape of the payload.
      const plain = await product('corner');
      const plainSlug = (await t.prisma.product.findUniqueOrThrow({ where: { id: plain } })).slug;
      const reference = await surfaces(plain, plainSlug);
      expect(reference.list.modular).toBeNull();
      const draft = await bagley();
      const draftProduct = [...draft.dove.values()][0]!;
      await patch(id, { contentVersion: await version(id), status: 'HIDDEN' }).expect(200);
      for (const target of [pid, draftProduct]) {
        const targetSlug = (await t.prisma.product.findUniqueOrThrow({ where: { id: target } })).slug;
        const got = await surfaces(target, targetSlug);
        for (const k of ['list', 'batch', 'detail'] as const) {
          expect(got[k].modular).toBeNull();
          expect(Object.keys(got[k]).sort()).toEqual(Object.keys(reference[k]).sort());
        }
      }
    });
  });

  // ───────────────────────── designs with the DB provider ─────────────────────────

  describe('designs with the DB provider', () => {
    const users: string[] = [];
    afterAll(async () => {
      await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    });

    const straightModules = (finishKey?: string): CompositionModule[] => [
      { itemId: 'k0', moduleKey: 'laf-loveseat', ...(finishKey ? { finishKey } : {}) },
      { itemId: 'k1', moduleKey: 'armless-chair', attach: { toItemId: 'k0', toConnector: 'r', connector: 'l' } },
      { itemId: 'k2', moduleKey: 'raf-loveseat', attach: { toItemId: 'k1', toConnector: 'r', connector: 'l' } },
    ];
    /** The straight Bagley preset placed at (4, 2), members at their layout, each the given product. */
    const sofaScene = (roomId: string, systemId: string, products: Record<string, string>, finishKey = 'dove', systemRev = 1): SceneDocument => {
      const comp: Composition = {
        id: 'c1', systemId, systemRev, finishKey, anchorItemId: 'k0', position: { x: 4, z: 2 }, rotationY: 0, modules: straightModules(),
      };
      const layout = layoutComposition(comp, ModularSystemRevPayloadSchema.parse(payload()));
      if (!layout.ok) throw new Error(layout.reasons.join(','));
      const items: PlacedItem[] = comp.modules.map((m) => {
        const pose = layout.transforms.get(m.itemId)!;
        return {
          id: m.itemId, productId: products[m.moduleKey]!, variantId: null, assetVersion: 1, position: { x: pose.x, y: 0, z: pose.z },
          rotationY: pose.rotationY, anchor: 'FLOOR', origin: 'MANUAL', compositionId: 'c1',
        };
      });
      return SceneDocumentSchema.parse({ ...emptyScene(roomId), items, compositions: [comp] });
    };
    const productsOf = (m: Map<string, string>) => Object.fromEntries(m);

    const fresh = async (stored?: (roomId: string) => SceneDocument) => {
      const user = await registerUser(t);
      users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id);
      const token = user.accessToken;
      const roomId = (await t.http().post(`${api}/rooms/rect`).set(bearer(token)).send({ name: 'Salon', width: 8, depth: 8, ceilingHeight: 2.7 }).expect(201)).body.id as string;
      const id = (await t.http().post(`${api}/designs`).set(bearer(token)).send({ roomId, name: 'MOD-1b' }).expect(201)).body.id as string;
      if (stored) {
        const scene = stored(roomId);
        await t.prisma.design.update({ where: { id }, data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: scene.items.length } });
      }
      const put = (scene: SceneDocument, baseVersion = 1) => t.http().put(`${api}/designs/${id}`).set(bearer(token)).set(MOD).send({ scene, baseVersion });
      const check = (scene: SceneDocument) => t.http().post(`${api}/designs/${id}/check`).set(bearer(token)).set(MOD).send({ scene });
      const share = async () => {
        const created = await t.http().post(`${api}/designs/${id}/shares`).set(bearer(token)).send({}).expect(201);
        return (await t.http().get(`${api}/public/shares/${created.body.token}`).expect(200)).body;
      };
      return { id, roomId, token, put, check, share };
    };
    const compositionIssues = (body: { validation: { issues: { code: string; severity: string }[] } }) =>
      body.validation.issues.filter((i) => i.code.startsWith('COMPOSITION_')).map((i) => `${i.code}:${i.severity}`);

    it('a Bagley-shaped composition of an ACTIVE system saves with the flag on (layout, finish and mapping checked)', async () => {
      flags.MODULAR_ENABLED = true;
      const sys = await bagley({ active: true });
      const d = await fresh();
      const res = await d.put(sofaScene(d.roomId, sys.id, productsOf(sys.dove))).expect(200);
      expect(res.body.scene.compositions).toHaveLength(1);
      expect(compositionIssues(res.body)).toEqual([]);
    });

    // Flag readiness 2026-12-01 (docs/ops/flag-readiness-2026-12-01.md): the on-mode life cycle with the real DB provider.
    it('flag readiness: saved with the flag on it reloads and copies with its composition; flag off again it still loads and saves unchanged, new ones and copies are refused', async () => {
      flags.MODULAR_ENABLED = true;
      const sys = await bagley({ active: true });
      const d = await fresh();
      const scene = sofaScene(d.roomId, sys.id, productsOf(sys.dove));
      await d.put(scene).expect(200);
      const token = d.token;
      const read = (await t.http().get(`${api}/designs/${d.id}`).set(bearer(token)).expect(200)).body;
      expect(read.features.modular).toBe(true);
      expect(read.scene.compositions).toEqual(scene.compositions);
      expect(read.scene.items.filter((i: { compositionId?: string }) => i.compositionId === 'c1')).toHaveLength(3);
      await t.http().get(`${api}/designs/${d.id}/modular-catalogue`).set(bearer(token)).expect(200);

      const copyAs = async () => {
        const invite = await t.http().post(`${api}/designs/${d.id}/copy-invites`).set(bearer(token)).expect(201);
        const other = await registerUser(t);
        users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: other.email } })).id);
        const res = await t.http().post(`${api}/copy-invites/${invite.body.code}/accept`).set(bearer(other.accessToken));
        const copied = res.status < 300 ? (await t.http().get(`${api}/designs/${res.body.designId}`).set(bearer(other.accessToken)).expect(200)).body : null;
        return { res, copied };
      };
      const on = await copyAs();
      expect(on.res.status).toBeLessThan(300);
      expect(on.copied.scene.compositions).toEqual(scene.compositions);

      flags.MODULAR_ENABLED = false;
      const before = await t.prisma.design.findUniqueOrThrow({ where: { id: d.id }, select: { scene: true, version: true, updatedAt: true } });
      const off = (await t.http().get(`${api}/designs/${d.id}`).set(bearer(token)).expect(200)).body;
      expect(off.features.modular).toBe(false);
      expect(off.scene.compositions).toEqual(scene.compositions);
      expect(await t.prisma.design.findUniqueOrThrow({ where: { id: d.id }, select: { scene: true, version: true, updatedAt: true } })).toEqual(before);
      // The catalogue read is off with the flag (the editor then opens without the configurator).
      await t.http().get(`${api}/designs/${d.id}/modular-catalogue`).set(bearer(token)).expect(404);
      await d.put(scene, 2).expect(200);
      const e = await fresh();
      const refused = await e.put(sofaScene(e.roomId, sys.id, productsOf(sys.dove)));
      expect(refused.status).toBe(422);
      expect(refused.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'modular-v1' } });
      const offCopy = await copyAs();
      expect(offCopy.res.status).toBe(422);
      expect(offCopy.res.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'modular-v1' } });
    });

    it('a wrong per-module product is 422 COMPOSITION_FINISH_MISMATCH', async () => {
      flags.MODULAR_ENABLED = true;
      const sys = await bagley({ active: true, linen: true });
      const d = await fresh();
      const products = { ...productsOf(sys.dove), 'armless-chair': sys.linen.get('armless-chair')! };
      const res = await d.put(sofaScene(d.roomId, sys.id, products)).expect(422);
      expect(res.body).toMatchObject({ code: 'COMPOSITION_FINISH_MISMATCH', details: { compositionIds: ['c1'], itemIds: ['k1'] } });
    });

    it('a HIDDEN system: an unchanged stored composition still saves (WARNING), a new one is refused', async () => {
      flags.MODULAR_ENABLED = true;
      const sys = await bagley({ active: true });
      const d = await fresh((roomId) => sofaScene(roomId, sys.id, productsOf(sys.dove)));
      await patch(sys.id, { contentVersion: await version(sys.id), status: 'HIDDEN' }).expect(200);
      const res = await d.put(sofaScene(d.roomId, sys.id, productsOf(sys.dove))).expect(200);
      expect(compositionIssues(res.body)).toEqual(['COMPOSITION_SYSTEM_UNAVAILABLE:WARNING']);
      const e = await fresh();
      expect((await e.put(sofaScene(e.roomId, sys.id, productsOf(sys.dove))).expect(422)).body.code).toBe('COMPOSITION_SYSTEM_UNKNOWN');
    });

    it('a mapping removed later only warns while the composition is unchanged', async () => {
      flags.MODULAR_ENABLED = true;
      const sys = await bagley({ active: true, linen: true });
      const linen = { ...productsOf(sys.dove), ...productsOf(sys.linen) };
      const d = await fresh((roomId) => sofaScene(roomId, sys.id, linen, 'linen'));
      await map(sys.id, await version(sys.id), [], [{ moduleKey: 'armless-chair', finishKey: 'linen' }]).expect(200);
      const res = await d.put(sofaScene(d.roomId, sys.id, linen, 'linen')).expect(200);
      expect(compositionIssues(res.body)).toEqual(['COMPOSITION_FINISH_MISMATCH:WARNING']);
      // The same composition saved as new is refused.
      const e = await fresh();
      expect((await e.put(sofaScene(e.roomId, sys.id, linen, 'linen')).expect(422)).body.code).toBe('COMPOSITION_FINISH_MISMATCH');
    });

    describe('GET /designs/:id/modular-catalogue (MOD-3b)', () => {
      const asOwner = (d: { id: string; token: string }) => t.http().get(`${api}/designs/${d.id}/modular-catalogue`).set(bearer(d.token));
      const withToken = async (stored?: (roomId: string) => SceneDocument) => {
        const user = await registerUser(t);
        users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id);
        const token = user.accessToken;
        const roomId = (await t.http().post(`${api}/rooms/rect`).set(bearer(token)).send({ name: 'Salon', width: 8, depth: 8, ceilingHeight: 2.7 }).expect(201)).body.id as string;
        const id = (await t.http().post(`${api}/designs`).set(bearer(token)).send({ roomId, name: 'MOD-3b' }).expect(201)).body.id as string;
        if (stored) {
          const scene = stored(roomId);
          await t.prisma.design.update({ where: { id }, data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: scene.items.length } });
        }
        return { id, roomId, token };
      };

      it('flag off: 404 for the owner too', async () => {
        const sys = await bagley({ active: true });
        const d = await withToken((roomId) => sofaScene(roomId, sys.id, productsOf(sys.dove)));
        const res = await asOwner(d).expect(404);
        expect(res.body.code).toBe('NOT_FOUND');
      });

      it('owner only: another customer and a guest do not read it', async () => {
        flags.MODULAR_ENABLED = true;
        const sys = await bagley({ active: true });
        const d = await withToken((roomId) => sofaScene(roomId, sys.id, productsOf(sys.dove)));
        const other = await registerUser(t);
        users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: other.email } })).id);
        await asOwner({ id: d.id, token: other.accessToken }).expect(404);
        await t.http().get(`${api}/designs/${d.id}/modular-catalogue`).expect(401);
        await asOwner(d).expect(200);
      });

      it('matches the provider load for the stored scene; mapping rows carry the public fields only; no-store', async () => {
        flags.MODULAR_ENABLED = true;
        const sys = await bagley({ active: true });
        const d = await withToken((roomId) => sofaScene(roomId, sys.id, productsOf(sys.dove)));
        const res = await asOwner(d).expect(200);
        expect(res.headers['cache-control']).toBe('private, no-store');
        const stored = SceneDocumentSchema.parse((await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } })).scene);
        const loaded = await t.app.get(ModularCatalogProvider).forScene(stored, stored);
        expect(res.body.systems.map((s: { id: string }) => s.id).sort()).toEqual([...loaded.keys()].sort());
        for (const row of res.body.systems) {
          const entry = loaded.get(row.id)!;
          expect(row.status).toBe(entry.status);
          // MOD-9a: the kind travels with the catalogue (the editor reads it).
          expect(row.kind).toBe(entry.kind);
          expect(row.kind).toBe('SOFA');
          expect(row.currentRev).toBe(entry.currentRev);
          expect(Object.keys(row.revisions).map(Number).sort()).toEqual([...entry.revisions.keys()].sort());
          expect(row.mapping.map((m: { moduleKey: string; finishKey: string }) => `${m.moduleKey}|${m.finishKey}`).sort()).toEqual([...entry.mapping.keys()].sort());
          for (const m of row.mapping) {
            expect(Object.keys(m).sort()).toEqual(['finishKey', 'moduleKey', 'product', 'variant']);
            expect(Object.keys(m.product).sort()).toEqual(['depth', 'glb', 'height', 'id', 'mobileGlb', 'name', 'price', 'thumbnail', 'width']);
          }
        }
        expect(JSON.stringify(res.body)).not.toMatch(/sku|stock|leadTimeDays|SKU-/i);
        const mapped = res.body.systems.flatMap((row: { mapping: { product: { id: string } }[] }) => row.mapping.map((m) => m.product.id));
        const members = ['laf-loveseat', 'armless-chair', 'raf-loveseat'].map((k) => sys.dove.get(k)!);
        expect([...res.body.visibleProductIds].sort()).toEqual([...new Set([...members, ...mapped])].sort());
        expect(res.body.visibleProductIds).toEqual(expect.arrayContaining(members));
      });

      it('a stored scene pinning a DRAFT system or a random uuid gets no systems; a foreign design reads like an unknown id', async () => {
        flags.MODULAR_ENABLED = true;
        const draft = await bagley();
        const dove = productsOf(draft.dove);
        const onDraft = await withToken((roomId) => sofaScene(roomId, draft.id, dove));
        expect((await asOwner(onDraft).expect(200)).body.systems).toEqual([]);
        const onRandom = await withToken((roomId) => sofaScene(roomId, randomUUID(), dove));
        expect((await asOwner(onRandom).expect(200)).body.systems).toEqual([]);
        const other = await registerUser(t);
        users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: other.email } })).id);
        const foreign = await asOwner({ id: onDraft.id, token: other.accessToken }).expect(404);
        const unknown = await asOwner({ id: randomUUID(), token: other.accessToken }).expect(404);
        expect(foreign.body).toEqual(unknown.body);
      });

      it('a HIDDEN system shows only the revisions up to published_rev; a scene without compositions has no systems', async () => {
        flags.MODULAR_ENABLED = true;
        const sys = await bagley({ active: true });
        const d = await withToken((roomId) => sofaScene(roomId, sys.id, productsOf(sys.dove)));
        await patch(sys.id, { contentVersion: await version(sys.id), status: 'HIDDEN' }).expect(200);
        await revise(sys.id, 1).expect(201);
        const res = await asOwner(d).expect(200);
        expect(res.body.systems).toHaveLength(1);
        expect(res.body.systems[0]).toMatchObject({ id: sys.id, status: 'HIDDEN', currentRev: 1 });
        expect(Object.keys(res.body.systems[0].revisions)).toEqual(['1']);
        const empty = await withToken();
        expect((await asOwner(empty).expect(200)).body).toEqual({ systems: [], visibleProductIds: [] });
      });
    });

    it('§6.1: /check with a guessed DRAFT or HIDDEN system id reads exactly like a random uuid', async () => {
      flags.MODULAR_ENABLED = true;
      const hidden = await bagley({ active: true });
      await patch(hidden.id, { contentVersion: await version(hidden.id), status: 'HIDDEN' }).expect(200);
      const draft = await bagley();
      const d = await fresh();
      const probe = async (systemId: string, products: Map<string, string>) => {
        const res = await d.check(sofaScene(d.roomId, systemId, productsOf(products))).expect(201);
        return res.body.validation.issues.filter((i: { code: string }) => i.code.startsWith('COMPOSITION_'));
      };
      const random = await probe(randomUUID(), hidden.dove);
      expect(random).toEqual([expect.objectContaining({ code: 'COMPOSITION_SYSTEM_UNKNOWN', severity: 'BLOCK', details: { compositionId: 'c1' } })]);
      expect(await probe(hidden.id, hidden.dove)).toEqual(random);
      expect(await probe(draft.id, draft.dove)).toEqual(random);
    });

    it('review LOW-1: a revision appended while HIDDEN is unpublished: neither pairs nor check reveals it until ACTIVE', async () => {
      flags.MODULAR_ENABLED = true;
      const sys = await bagley({ active: true });
      const d = await fresh((roomId) => sofaScene(roomId, sys.id, productsOf(sys.dove)));
      await patch(sys.id, { contentVersion: await version(sys.id), status: 'HIDDEN' }).expect(200);
      await revise(sys.id, 1).expect(201);
      expect(await t.prisma.modularSystem.findUniqueOrThrow({ where: { id: sys.id } })).toMatchObject({ currentRev: 2, publishedRev: 1, status: 'HIDDEN' });
      const user = await registerUser(t);
      users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id);
      const pairs = (q: string) => t.http().get(`${api}/modular-systems/revisions`).set(bearer(user.accessToken)).query({ pairs: q }).expect(200);
      for (const q of [`${sys.id}:2`, `${sys.id}:99`, `${randomUUID()}:2`]) {
        const res = await pairs(q);
        expect(res.body).toEqual([]);
        expect(res.headers['cache-control']).toBe('private, no-store');
      }
      expect((await pairs(`${sys.id}:1`)).body.map((r: { rev: number }) => r.rev)).toEqual([1]);
      // The stored composition (rev 1) is not told about rev 2: no REVISION_STALE, no currentRev anywhere.
      const unchanged = await d.check(sofaScene(d.roomId, sys.id, productsOf(sys.dove))).expect(201);
      expect(compositionIssues(unchanged.body)).toEqual(['COMPOSITION_SYSTEM_UNAVAILABLE:WARNING']);
      expect(JSON.stringify(unchanged.body.validation)).not.toContain('currentRev');
      // Pinning the unpublished rev 2 reads exactly like pinning a revision that does not exist.
      const issuesFor = async (rev: number) =>
        (await d.check(sofaScene(d.roomId, sys.id, productsOf(sys.dove), 'dove', rev)).expect(201)).body.validation.issues.filter((i: { code: string }) => i.code.startsWith('COMPOSITION_'));
      const unpublished = await issuesFor(2);
      expect(unpublished).toEqual(await issuesFor(99));
      expect(JSON.stringify(unpublished)).not.toContain('currentRev');
      // Made ACTIVE again, rev 2 is published.
      await patch(sys.id, { contentVersion: await version(sys.id), status: 'ACTIVE' }).expect(200);
      expect((await pairs(`${sys.id}:2`)).body.map((r: { rev: number }) => r.rev)).toEqual([2]);
      expect(await t.prisma.modularSystem.findUniqueOrThrow({ where: { id: sys.id } })).toMatchObject({ currentRev: 2, publishedRev: 2 });
    });

    it('the share keeps the records of ACTIVE systems only; a HIDDEN system\'s members stay as plain items', async () => {
      flags.MODULAR_ENABLED = true;
      const sys = await bagley({ active: true });
      const d = await fresh((roomId) => sofaScene(roomId, sys.id, productsOf(sys.dove)));
      const kept = await d.share();
      expect(kept.design.scene.compositions).toHaveLength(1);
      expect(kept.design.scene.items.every((i: PlacedItem) => i.compositionId === 'c1')).toBe(true);
      await patch(sys.id, { contentVersion: await version(sys.id), status: 'HIDDEN' }).expect(200);
      const gone = await d.share();
      expect(gone.design.scene.compositions ?? []).toEqual([]);
      expect(gone.design.scene.items.map((i: PlacedItem) => [i.id, i.compositionId])).toEqual([['k0', undefined], ['k1', undefined], ['k2', undefined]]);
      expect(JSON.stringify(gone)).not.toContain(sys.id);
      expect(SceneDocumentSchema.safeParse(gone.design.scene).success).toBe(true);
    });
  });

  // ───────────────────────── perf smoke ─────────────────────────

  /**
   * Timing-based, so it runs locally by default and is skipped in CI unless MOD_PERF_SMOKE=1 (MOD_PERF_SMOKE=0 skips it
   * locally). The bound is 2x plus 250 ms of slack against timer noise.
   */
  const perfSmoke = (process.env.MOD_PERF_SMOKE ?? (process.env.CI ? '0' : '1')) === '1';
  it.runIf(perfSmoke)('perf smoke: a bulk price + category update of ~7.5k unmapped products stays within 2x of the run without the mapping trigger', async () => {
    const prefix = `perf-${stamp}`;
    const [a, b] = [rootCategoryId, otherCategoryId];
    await t.prisma.$executeRawUnsafe(
      `INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, status, updated_at)
       SELECT '${prefix}-' || g, $1, $2, 'Perf ' || g, '${prefix}-' || g, 100, 1, 1, 1, 'ACTIVE', now() FROM generate_series(1, 7500) g`,
      vendor.id, a,
    );
    try {
      const flip = () =>
        t.prisma.$transaction([
          t.prisma.$executeRawUnsafe(
            `UPDATE products SET price = price + 1, category_id = CASE WHEN category_id = $1 THEN $2 ELSE $1 END WHERE id LIKE '${prefix}-%'`,
            a, b,
          ),
        ]);
      const timed = async () => {
        const start = performance.now();
        const [n] = await flip();
        expect(n).toBe(7500);
        return performance.now() - start;
      };
      const toggle = (on: boolean) => t.prisma.$executeRawUnsafe(`ALTER TABLE products ${on ? 'ENABLE' : 'DISABLE'} TRIGGER products_modular_mapping_consistency_trg`);
      await timed(); // warm-up
      const withTrigger: number[] = [];
      const without: number[] = [];
      try {
        for (let i = 0; i < 3; i++) {
          withTrigger.push(await timed());
          await toggle(false);
          without.push(await timed());
          await toggle(true);
        }
      } finally {
        await toggle(true);
      }
      const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[1]!;
      expect(median(withTrigger)).toBeLessThanOrEqual(2 * median(without) + 250);
    } finally {
      await t.prisma.$executeRawUnsafe(`DELETE FROM products WHERE id LIKE '${prefix}-%'`);
    }
  }, perfBudget(120_000));
});
