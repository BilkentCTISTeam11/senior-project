import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadRenodaStorageLine } from '../src/config-lines/seed/line-data';
import { stableJson } from '../src/config-lines/seed/line-seed';
import { main, seedInContext } from '../src/config-lines/seed/cli';
import { AppConfigService } from '../src/config/app-config.service';
import { PLATFORM_LINE_OWNER } from '../src/config-lines/platform-owner';
import { adminToken, bearer, createTestApp, registerUser, registerVendor, loginAs, type TestApp, unique } from './helpers/app';
import { E2E_ADMIN_EMAIL } from './helpers/e2e-admin';
import { cv3E2eDatabase } from './helpers/recess-fixture';

/**
 * CV3-09f: the storage line on the real database: the reserved `dolap-modulu` leaf and the two template triggers keyed on the line
 * kind, the admin v2 write path (create, revise, refusals), the storage flag gates, and the idempotent `--line renoda-dolap` seed.
 * Runs on the CV3 e2e database only (the platform owner is a singleton: its rows are removed before and after).
 */
describe('CV3-09f storage line: leaf, admin v2 write path, seed', () => {
  const DATABASE = cv3E2eDatabase();
  const api = '/api/v1';
  const stamp = unique('cv3f');
  const emails: string[] = [];
  const data = loadRenodaStorageLine();
  let t: TestApp;
  let admin: string;
  let storageOn = false;
  let leafId: string;
  let lineId: string;
  let kitchenLineId: string;

  const six = { panelT: 0.018, backT: 0.008, plinthH: 0.08, worktopT: 0, toeRecess: 0.02, wallUnitBottom: 1.45 };
  const wardrobe = data.templates.find((x) => x.seedKey === 'gardirop-kapakli')!;
  const filler = data.templates.find((x) => x.seedKey === 'dolap-dolgu')!;
  const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  interface Interior {
    bays: { min: number; max: number };
    fronts: string[];
    zonesMax: number;
    layout?: string;
    default: { bays: { zones: { h?: number; n?: number; front: string }[] }[] };
  }
  interface Payload extends Record<string, unknown> {
    interior: Interior;
  }
  const wardrobePayload = (change: (p: Payload) => void = () => undefined) => {
    const p = copy(wardrobe.rawPayload) as unknown as Payload;
    change(p);
    return p;
  };
  const body = (over: Record<string, unknown> = {}) => ({ name: `Gardırop ${stamp}`, moduleType: 'STORAGE', width: wardrobe.width, height: wardrobe.height, depth: wardrobe.depth, payload: wardrobePayload(), ...over });
  const create = (id: string, over: Record<string, unknown> = {}) => t.http().post(`${api}/admin/config-lines/${id}/templates`).set(bearer(admin)).send(body(over));
  const issues = (res: { body: { details?: { issues?: unknown } } }) => res.body.details?.issues;

  async function purgePlatformOwner(): Promise<void> {
    const vendorIds = [...new Set([PLATFORM_LINE_OWNER.vendorId, ...(await t.prisma.platformVendor.findMany()).map((p) => p.vendorId)])];
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.configLine.deleteMany({ where: { ownerVendorId: { in: vendorIds } } });
    await t.prisma.platformVendor.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { OR: [{ id: PLATFORM_LINE_OWNER.userId }, { vendorProfile: { id: { in: vendorIds } } }] } });
  }

  beforeAll(async () => {
    t = await createTestApp();
    const db = (await t.prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`)[0]?.db;
    if (db !== DATABASE) throw new Error(`This suite runs on ${DATABASE} only (connected to ${db})`);
    const config = t.app.get(AppConfigService);
    const get = config.get.bind(config);
    (config as { get: typeof config.get }).get = ((key) =>
      key === 'CUSTOM_FURNITURE_ENABLED' ? true : key === 'CUSTOM_STORAGE_ENABLED' ? storageOn : get(key)) as typeof config.get;
    admin = await adminToken(t);
    await purgePlatformOwner();
    leafId = (await t.prisma.category.findUniqueOrThrow({ where: { slug: 'dolap-modulu' } })).id;
  });

  afterAll(async () => {
    if (!t) return;
    try {
      await purgePlatformOwner();
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    } finally {
      await t.close();
    }
  });

  describe('the dolap-modulu leaf', () => {
    it('is a HIDDEN childless leaf under depolama with the product-decides rule', async () => {
      const leaf = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'dolap-modulu' }, include: { parent: true, placementRule: true, children: true } });
      expect(leaf).toMatchObject({ status: 'HIDDEN', depth: 1, name: 'Dolap Modülü', parent: { slug: 'depolama' }, children: [], placementRule: { defaultAnchor: 'FLOOR', allowedAnchors: [], carriesItems: true, acceptsRecessed: true } });
    });

    it('admin category and placement routes answer 409 CATEGORY_RESERVED, and the DB refuses the same changes', async () => {
      const hidden = await t.prisma.category.create({ data: { name: `Gizli ${stamp}`, slug: `gizli-${stamp}`, depth: 0, status: 'HIDDEN' } });
      try {
        const c = {
          patch: (b: object) => t.http().patch(`${api}/admin/categories/${leafId}`).set(bearer(admin)).send(b),
          create: (b: object) => t.http().post(`${api}/admin/categories`).set(bearer(admin)).send(b),
          remove: () => t.http().delete(`${api}/admin/categories/${leafId}`).set(bearer(admin)),
        };
        for (const b of [{ slug: `dolap-modulu-${stamp}` }, { status: 'ACTIVE' }, { parentId: hidden.id }, { parentId: null }]) expect((await c.patch(b).expect(409)).body.code).toBe('CATEGORY_RESERVED');
        expect((await c.create({ name: `Alt ${stamp}`, parentId: leafId }).expect(409)).body.code).toBe('CATEGORY_RESERVED');
        expect((await c.create({ name: `Kopya ${stamp}`, slug: 'dolap-modulu' }).expect(409)).body.code).toBe('CATEGORY_RESERVED');
        expect((await c.remove().expect(409)).body.code).toBe('CATEGORY_RESERVED');
        expect((await t.http().patch(`${api}/admin/categories/${hidden.id}`).set(bearer(admin)).send({ slug: 'dolap-modulu' }).expect(409)).body.code).toBe('CATEGORY_RESERVED');
        const rule = { defaultAnchor: 'FLOOR', allowedAnchors: ['FLOOR', 'WALL'], carriesItems: true };
        expect((await t.http().put(`${api}/admin/placement/rules/${leafId}`).set(bearer(admin)).send(rule).expect(409)).body.code).toBe('CATEGORY_RESERVED');
        expect((await t.http().delete(`${api}/admin/placement/rules/${leafId}`).set(bearer(admin)).expect(409)).body.code).toBe('CATEGORY_RESERVED');
        await expect(t.prisma.category.update({ where: { id: leafId }, data: { status: 'ACTIVE' } })).rejects.toThrow(/reserved for configurable modules/);
        await expect(t.prisma.categoryPlacementRule.delete({ where: { categoryId: leafId } })).rejects.toThrow(/reserved for configurable modules/);
        await expect(t.prisma.category.update({ where: { id: hidden.id }, data: { parentId: leafId } })).rejects.toThrow(/reserved for configurable modules/);
      } finally {
        await t.prisma.category.delete({ where: { id: hidden.id } });
      }
    });

    it('is exclusive: a vendor product, a CSV row and a direct write are refused, as is the kitchen leaf', async () => {
      const v = await registerVendor(t, `CV3 ${stamp} leaf`);
      emails.push(v.email);
      const me = await t.http().get(`${api}/vendor/me`).set(bearer(v.accessToken)).expect(200);
      await t.http().post(`${api}/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
      const token = await loginAs(t, v.email, v.password);
      const product = { name: `Dolap ${stamp}`, categoryId: leafId, price: 100, width: 0.6, depth: 0.5, height: 0.7, anchorType: 'FLOOR' };
      expect((await t.http().post(`${api}/vendor/products`).set(bearer(token)).send(product).expect(400)).body.code).toBe('CATEGORY_RESERVED');
      const csv = ['Ürün adı;Ürün kodu (SKU);Fiyat;Stok;Kategori;Genişlik (cm);Derinlik (cm);Yükseklik (cm)', 'Modül;CV3F-LEAF-1;100;1;dolap-modulu;60;50;70'].join('\r\n');
      const up = await t.http().post(`${api}/vendor/imports`).set(bearer(token)).attach('file', Buffer.from(csv, 'utf8'), 'urunler.csv').expect(201);
      const validated = await t.http().post(`${api}/vendor/imports/${up.body.id}/validate`).set(bearer(token)).send({ mapping: up.body.suggestedMapping }).expect(201);
      expect(validated.body.problems.map((p: { issues: { code: string }[] }) => p.issues[0]!.code)).toEqual(['E_CATEGORY_UNKNOWN']);
      await expect(t.prisma.product.create({ data: { vendorId: me.body.id, categoryId: leafId, name: 'Direct', slug: `direct-${stamp}`, price: 1, width: 1, depth: 1, height: 1 } })).rejects.toThrow(/config_module_category_exclusive|template products only/);
    });
  });

  describe('admin write path of storage templates', () => {
    let templateId: string;

    beforeAll(async () => {
      storageOn = true;
      lineId = (await t.http().post(`${api}/admin/config-lines`).set(bearer(admin)).send({ slug: `renoda-dolap-${stamp}`, name: `Dolap ${stamp}`, kind: 'STORAGE', carcassDefaults: six }).expect(201)).body.id;
      kitchenLineId = (await t.http().post(`${api}/admin/config-lines`).set(bearer(admin)).send({ slug: `renoda-mutfak-${stamp}`, name: `Mutfak ${stamp}`, kind: 'KITCHEN', carcassDefaults: { ...six, plinthH: 0.1, worktopT: 0.04, toeRecess: 0.05 } }).expect(201)).body.id;
    });

    it('creates a storage template: v2 payload with its interior, filed under dolap-modulu, FLOOR anchor, moderated at write', async () => {
      const res = await create(lineId).expect(201);
      expect(res.body).toMatchObject({ lineId, moduleType: 'STORAGE', currentRev: 1 });
      templateId = res.body.productId;
      const product = await t.prisma.product.findUniqueOrThrow({ where: { id: templateId }, include: { category: true, configTemplate: true, configTemplateRevs: true } });
      expect(product).toMatchObject({ categoryId: leafId, anchorType: 'FLOOR', kind: 'OBJECT', status: 'ACTIVE', vendorId: PLATFORM_LINE_OWNER.vendorId, configTemplate: { moduleType: 'STORAGE', lineId } });
      expect(Number(product.price)).toBe(0);
      expect(product.moderatedVersion).toBe(product.contentVersion);
      expect(product.configTemplateRevs).toHaveLength(1);
      expect(product.configTemplateRevs[0]).toMatchObject({ rev: 1, payloadVersion: 2 });
      expect(stableJson(product.configTemplateRevs[0]!.payload)).toBe(stableJson(wardrobePayload()));
      expect(await t.prisma.adminAuditLog.count({ where: { action: 'config.template.create', targetId: templateId } })).toBe(1);
    });

    it('a filler is version 1 without an interior; both storage fronts types are authorable on the storage line', async () => {
      const res = await create(lineId, { name: `Dolgu ${stamp}`, moduleType: 'STORAGE_FILLER', width: filler.width, height: filler.height, depth: filler.depth, payload: copy(filler.rawPayload) }).expect(201);
      const rev = await t.prisma.productConfigTemplateRev.findUniqueOrThrow({ where: { productId_rev: { productId: res.body.productId, rev: 1 } } });
      expect(rev.payloadVersion).toBe(1);
      const panel = data.templates.find((x) => x.seedKey === 'dolap-yan-panel')!;
      await create(lineId, { name: `Yan ${stamp}`, moduleType: 'STORAGE_END_PANEL', width: panel.width, height: panel.height, depth: panel.depth, payload: copy(panel.rawPayload) }).expect(201);
    });

    it('appends a version 2 revision from baseRev; a stale base is 409; the revision keeps payload version 2', async () => {
      const next = wardrobePayload((p) => {
        p.interior.default.bays[0]!.zones[2]!.n = 1;
      });
      const res = await t.http().post(`${api}/admin/config-templates/${templateId}/revisions`).set(bearer(admin)).send({ baseRev: 1, payload: next }).expect(201);
      expect(res.body).toMatchObject({ productId: templateId, currentRev: 2 });
      const rev = await t.prisma.productConfigTemplateRev.findUniqueOrThrow({ where: { productId_rev: { productId: templateId, rev: 2 } } });
      expect(rev.payloadVersion).toBe(2);
      expect(stableJson(rev.payload)).toBe(stableJson(next));
      await t.http().post(`${api}/admin/config-templates/${templateId}/revisions`).set(bearer(admin)).send({ baseRev: 1, payload: next }).expect(409);
    });

    it('refuses a module type of the other line kind (400 CONFIG_MODULE_TYPE_LINE_MISMATCH) before it writes anything', async () => {
      const before = await t.prisma.product.count({ where: { vendorId: PLATFORM_LINE_OWNER.vendorId } });
      const onKitchen = await create(kitchenLineId).expect(400);
      expect(onKitchen.body).toMatchObject({ code: 'CONFIG_MODULE_TYPE_LINE_MISMATCH', details: { moduleType: 'STORAGE', lineKind: 'KITCHEN' } });
      const kitchenType = await create(lineId, { moduleType: 'BASE', payload: { params: wardrobe.rawPayload.params, options: {}, finishKinds: ['frontFinish'] } }).expect(400);
      expect(kitchenType.body).toMatchObject({ code: 'CONFIG_MODULE_TYPE_LINE_MISMATCH', details: { moduleType: 'BASE', lineKind: 'STORAGE' } });
      expect(await t.prisma.product.count({ where: { vendorId: PLATFORM_LINE_OWNER.vendorId } })).toBe(before);
    });

    it('refuses bad payloads and bad interiors with 422 CONFIG_PAYLOAD_INVALID, on create and on revise', async () => {
      const noInterior = wardrobePayload((p) => {
        delete (p as { interior?: Interior }).interior;
      });
      expect(issues(await create(lineId, { payload: noInterior }).expect(422))).toEqual(expect.arrayContaining([{ path: 'interior', code: 'interior-required' }]));
      // A kitchen-shaped (version 1) payload for the filler may not carry an interior.
      const fillerWith = { ...copy(filler.rawPayload), interior: wardrobePayload().interior };
      expect((await create(lineId, { moduleType: 'STORAGE_FILLER', width: filler.width, height: filler.height, depth: filler.depth, payload: fillerWith }).expect(422)).body.code).toBe('CONFIG_PAYLOAD_INVALID');
      // The declaration contradicts itself: min > max bays, a default outside the declared fronts and kinds, zones over the maximum.
      expect(issues(await create(lineId, { payload: wardrobePayload((p) => { p.interior.bays = { min: 2, max: 1 }; }) }).expect(422))).toEqual(expect.arrayContaining([{ path: 'interior.bays', code: 'range-inverted' }]));
      expect(issues(await create(lineId, { payload: wardrobePayload((p) => { p.interior.fronts = ['OPEN']; }) }).expect(422))).toEqual(
        expect.arrayContaining([{ path: 'interior.default.bays[0]!.zones[0]!', code: 'default-invalid' }]),
      );
      expect(issues(await create(lineId, { payload: wardrobePayload((p) => { p.interior.zonesMax = 2; }) }).expect(422))).toEqual(expect.arrayContaining([{ path: 'interior.default.bays[0].zones', code: 'default-invalid' }]));
      // The shape: an unknown interior key and a zone without its front default are schema errors.
      expect((await create(lineId, { payload: wardrobePayload((p) => { p.interior.layout = 'x'; }) }).expect(422)).body.code).toBe('CONFIG_PAYLOAD_INVALID');
      // The default interior is not buildable: two drawers in 0.20 m, under the 0.12 m each of the engine (feasibility names the first failing combination).
      const infeasible = await create(lineId, { payload: wardrobePayload((p) => { p.interior.default.bays[0]!.zones[0]!.h = 200; }) }).expect(422);
      expect(issues(infeasible)).toEqual([{ path: 'feasibility', code: 'zone-height' }]);
      expect(infeasible.body.details.infeasible).toMatchObject({ reason: 'zone-height', part: 'b1z1' });
      // A zone height above what its kind allows, and a sliding template whose default has a door front.
      const slidingTemplate = data.templates.find((x) => x.seedKey === 'gardirop-surgulu')!;
      const slidingBody = (change: (p: Payload) => void) => {
        const p = copy(slidingTemplate.rawPayload) as unknown as Payload;
        change(p);
        return { name: `Surgulu ${stamp}`, moduleType: 'STORAGE_SLIDING', width: slidingTemplate.width, height: slidingTemplate.height, depth: slidingTemplate.depth, payload: p };
      };
      await create(lineId, slidingBody(() => undefined)).expect(201);
      const sliding = await create(lineId, slidingBody((p) => { p.interior.fronts = ['OPEN', 'DOOR']; p.interior.default.bays[0]!.zones[0]!.front = 'DOOR'; })).expect(422);
      expect(issues(sliding)).toEqual([{ path: 'feasibility', code: 'zone-front' }]);
      // The same rules on the revision path: an infeasible interior is refused and writes no revision.
      const revs = () => t.prisma.productConfigTemplateRev.count({ where: { productId: templateId } });
      const count = await revs();
      const bad = await t.http().post(`${api}/admin/config-templates/${templateId}/revisions`).set(bearer(admin)).send({ baseRev: 2, payload: wardrobePayload((p) => { p.interior.default.bays[0]!.zones[0]!.h = 200; }) }).expect(422);
      expect(issues(bad)).toEqual([{ path: 'feasibility', code: 'zone-height' }]);
      expect(await revs()).toBe(count);
    });

    it('the storage flag gates creation (409 FEATURE_DISABLED) and the public palette of a storage line (404)', async () => {
      await t.http().patch(`${api}/admin/config-lines/${lineId}`).set(bearer(admin)).send({ contentVersion: 1, status: 'ACTIVE' }).expect(200);
      const user = await registerUser(t);
      emails.push(user.email);
      const palette = () => t.http().get(`${api}/config-lines/renoda-dolap-${stamp}`).set(bearer(user.accessToken));
      const on = await palette().expect(200);
      expect(on.body).toMatchObject({ kind: 'STORAGE', status: 'ACTIVE' });
      expect(on.body.templates.find((x: { productId: string }) => x.productId === templateId)).toMatchObject({ moduleType: 'STORAGE', payloadVersion: 2, currentRev: 2 });
      storageOn = false;
      try {
        expect((await create(lineId).expect(409)).body.code).toBe('FEATURE_DISABLED');
        await palette().expect(404);
        // Revisions stay readable (stored designs render): flag-independent.
        const revisions = await t.http().get(`${api}/config-templates/revisions`).query({ pairs: `${templateId}:2` }).set(bearer(user.accessToken)).expect(200);
        expect(revisions.body).toEqual([expect.objectContaining({ productId: templateId, rev: 2, payloadVersion: 2 })]);
      } finally {
        storageOn = true;
      }
    });

    it('the DB files a template under the leaf of its line kind only (both directions)', async () => {
      const storageTemplate = await t.prisma.product.findUniqueOrThrow({ where: { id: templateId } });
      const kitchenLeaf = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'mutfak-modulu' } });
      await expect(t.prisma.product.update({ where: { id: templateId }, data: { categoryId: kitchenLeaf.id } })).rejects.toThrow(/filed under the module leaf of its line kind|config_template_category/);
      expect((await t.prisma.product.findUniqueOrThrow({ where: { id: templateId } })).categoryId).toBe(storageTemplate.categoryId);
    });
  });

  describe('--line renoda-dolap seed', () => {
    const run = async (options: { apply?: boolean; activate?: boolean } = {}) => {
      const lines: string[] = [];
      const result = await seedInContext({ actorEmail: E2E_ADMIN_EMAIL, expectDatabase: DATABASE, apply: false, activate: false, line: 'renoda-dolap', ...options }, (l) => lines.push(l));
      return { ...result, lines };
    };
    const snapshot = async () => {
      const [lines, templates, revisions] = await Promise.all([
        t.prisma.configLine.findMany({ where: { slug: 'renoda-dolap' }, orderBy: { id: 'asc' }, select: { id: true, status: true, contentVersion: true, options: true, carcassDefaults: true } }),
        t.prisma.productConfigTemplate.findMany({ where: { line: { slug: 'renoda-dolap' } }, orderBy: { productId: 'asc' }, select: { productId: true, seedKey: true, currentRev: true, product: { select: { contentVersion: true } } } }),
        t.prisma.productConfigTemplateRev.count({ where: { product: { configTemplate: { line: { slug: 'renoda-dolap' } } } } }),
      ]);
      return JSON.stringify({ lines, templates, revisions });
    };

    beforeAll(async () => {
      await purgePlatformOwner();
    });

    it('a dry run plans the line and its ten templates and writes nothing; the CLI accepts --line and refuses an unknown one', async () => {
      const before = await snapshot();
      const dry = await run({ activate: true });
      expect(dry.applied).toBe(false);
      expect(dry.plan.writes.map((w) => w.op)).toEqual(['line.create', ...Array(10).fill('template.create'), 'line.activate']);
      expect(dry.lines.at(-1)).toBe('dry run: 12 writes planned, nothing written (pass --apply)');
      expect(await snapshot()).toBe(before);
      expect(await main(['--actor-email', E2E_ADMIN_EMAIL, '--expect-database', DATABASE, '--line', 'renoda-dolap'])).toBe(0);
      expect(await main(['--actor-email', E2E_ADMIN_EMAIL, '--expect-database', DATABASE, '--line', 'nope'])).toBe(2);
      expect(await snapshot()).toBe(before);
    });

    it('apply creates the line and its templates once, files them under dolap-modulu, and the second run changes nothing', async () => {
      const done = await run({ apply: true, activate: true });
      expect(done.applied).toBe(true);
      expect(done.lines.some((l) => /^applied: line created .*10 templates created, 0 revised/.test(l))).toBe(true);
      const line = await t.prisma.configLine.findUniqueOrThrow({ where: { id: done.lineId! }, include: { templates: { include: { product: true, currentRevision: true } } } });
      expect(line).toMatchObject({ slug: 'renoda-dolap', kind: 'STORAGE', status: 'ACTIVE', ownerKind: 'PLATFORM' });
      expect(line.templates.map((x) => x.seedKey).sort()).toEqual(data.templates.map((x) => x.seedKey).sort());
      const versions = Object.fromEntries(line.templates.map((x) => [x.seedKey, x.currentRevision.payloadVersion]));
      expect(Object.values(versions).filter((v) => v === 2)).toHaveLength(8);
      expect(versions).toMatchObject({ 'dolap-dolgu': 1, 'dolap-yan-panel': 1, 'gardirop-kapakli': 2, 'gardirop-kose': 2, 'tv-unitesi': 2 });
      for (const x of line.templates) expect(x.product.categoryId).toBe(leafId);
      const before = await snapshot();
      const again = await run({ apply: true, activate: true });
      expect(again.plan.writes).toEqual([]);
      expect(again.applied).toBe(false);
      expect(again.lines.at(-1)).toBe('nothing to do');
      expect(await snapshot()).toBe(before);
    });
  });
});
