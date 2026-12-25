import { emptyScene, RoomDocumentSchema, SceneDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import {
  customFurnitureBaselineOf,
  previousAnchorsOf,
  previousSurfaceBindingsOf,
  productDimsOf,
  summarizeCost,
  templateCatalogOf,
  templateRevisionPairs,
  validateScene,
  type PricedProduct,
  type ProductDimsSource,
} from '@keyif/scene-engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service';
import { ProductsService } from '../src/catalog/products.service';
import { DesignsService } from '../src/rooms/designs.service';
import { PLATFORM_LINE_OWNER } from '../src/config-lines/platform-owner';
import { type Prisma } from '../src/generated/prisma/client';
import { adminToken, bearer, createTestApp, registerUser, type TestApp, unique } from './helpers/app';

/**
 * CV3-01b-2: the §5 reads (revisions, options, batch `configTemplate`, palette, share), the §6.3 save/check order and
 * `CONFIG_*` codes, the §6.4 restrictions, `configuredLines` (§7) and web/API parity: the "web" column below builds the
 * template catalogue from the same HTTP reads the editor uses and runs the shared engine on it. The platform owner is a
 * singleton, so this suite removes any platform owner rows before and after it runs (the e2e database only).
 * CUSTOM_FURNITURE_ENABLED is switched on the app's own config instance per test (`flag`).
 */
describe('CV3-01b-2 configurable templates in the editor, save path, cost and share', () => {
  const stamp = unique('cv3b2');
  const api = '/api/v1';
  const emails: string[] = [];
  const CV3 = { 'X-Scene-Capabilities': 'custom-furniture-v1' };
  let t: TestApp;
  let admin: string;
  let flagOn = false;
  let lineId: string;
  let draftLineId: string;
  let moduleId: string;
  let draftModuleId: string;
  let guest: { id: string; categoryId: string; vendorId: string };
  let otherGuest: { id: string };

  const lineOptions = {
    frontFinish: [{ id: 'oak', labelTr: 'Meşe', labelEn: 'Oak' }, { id: 'walnut', labelTr: 'Ceviz', labelEn: 'Walnut' }],
  };
  const payload = (width = { min: 0.3, max: 1.2, step: 0.05 }) => ({
    params: { width, height: { min: 0.72, max: 0.72 }, depth: { min: 0.35, max: 0.6, step: 0.01 } },
    options: {},
    finishKinds: ['frontFinish'],
    // CV3-02a: a HOB slot keeps the plain base carcass (OVEN_UNDER would draw a 0.595 m oven niche the 0.72 m envelope lacks).
    slots: [{ key: 'oven', kind: 'HOB', acceptsCategoryIds: [guest.categoryId] }],
  });
  /** CV3-02a §4: a line leaves DRAFT only with all six carcass keys. */
  const carcassDefaults = { panelT: 0.018, backT: 0.008, plinthH: 0.1, worktopT: 0.04, toeRecess: 0.05, wallUnitBottom: 1.45 };
  const config = (extra: Record<string, unknown> = {}) => ({ templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {}, ...extra });
  // CV3-03 (ADR-03-1): the run is on the room's first wall (by its stable id); a module's `runOffset` is its centre x − 1.
  const wallIds = new Map<string, string>();
  const run = (roomId: string) => ({ id: 'r1', kind: 'BASE' as const, wall: { wallId: wallIds.get(roomId) ?? 'w0' }, fixedEnd: 'START' as const, inset: 0 });
  const item = (id: string, x: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
    id, productId: moduleId, variantId: null, assetVersion: 1, position: { x, y: 0, z: 3 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra,
  });
  const kitchen = (roomId: string, items: PlacedItem[]): SceneDocument => SceneDocumentSchema.parse({
    ...emptyScene(roomId),
    items: items.map((i) => (i.runId !== undefined && i.runOffset === undefined ? { ...i, runOffset: i.position.x - 1 } : i)),
    kitchenRuns: [run(roomId)],
  });

  async function purgePlatformOwner(): Promise<void> {
    const vendorIds = [...new Set([PLATFORM_LINE_OWNER.vendorId, ...(await t.prisma.platformVendor.findMany()).map((p) => p.vendorId)])];
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.configLine.deleteMany({ where: { ownerVendorId: { in: vendorIds } } });
    await t.prisma.platformVendor.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { OR: [{ id: PLATFORM_LINE_OWNER.userId }, { vendorProfile: { id: { in: vendorIds } } }] } });
  }

  /** A new free user with one room and one design whose stored scene is `stored(roomId)` (written directly). */
  async function fresh(stored?: (roomId: string) => SceneDocument) {
    const user = await registerUser(t);
    emails.push(user.email);
    const as = bearer(user.accessToken);
    const roomId = (await t.http().post(`${api}/rooms/rect`).set(as).send({ name: 'Mutfak', width: 8, depth: 8, ceilingHeight: 2.7 }).expect(201)).body.id as string;
    wallIds.set(roomId, ((await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document as { walls: { id: string }[] }).walls[0]!.id);
    const id = (await t.http().post(`${api}/designs`).set(as).send({ roomId, name: 'CV3' }).expect(201)).body.id as string;
    if (stored) {
      const scene = stored(roomId);
      await t.prisma.design.update({ where: { id }, data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: scene.items.length } });
    }
    return {
      id, roomId, as,
      put: async (scene: SceneDocument, baseVersion?: number) =>
        t.http().put(`${api}/designs/${id}`).set(as).set(CV3)
          .send({ scene, baseVersion: baseVersion ?? (await t.prisma.design.findUniqueOrThrow({ where: { id } })).version }),
      check: (scene: SceneDocument) => t.http().post(`${api}/designs/${id}/check`).set(as).set(CV3).send({ scene }),
    };
  }

  /**
   * The editor's view of `scene` (CV3-01b §6.1): the batch, the revisions and the line options read over HTTP, the engine
   * catalogue built by `templateCatalogOf`, the dims by `productDimsOf`, then `validateScene` and `summarizeCost` against
   * the stored baseline, as `EditorPage` + the store do.
   */
  async function webView(as: Record<string, string>, roomId: string, scene: SceneDocument, stored: SceneDocument) {
    const ids = [...new Set([...scene.items, ...stored.items].map((i) => i.productId))];
    const products = (await t.http().get(`${api}/products/batch`).query({ ids: ids.join(','), placement: 'saved' }).set(as).expect(200)).body as (ProductDimsSource & {
      id: string; name: string; price: number; currency: string; available: boolean; vendor: PricedProduct['vendor'];
      configTemplate?: Parameters<typeof templateCatalogOf>[0]['products'][number]['configTemplate'];
    })[];
    const refs = new Map(products.flatMap((p) => (p.configTemplate ? [[p.id, p.configTemplate] as const] : [])));
    const pairs = templateRevisionPairs([...scene.items, ...stored.items], refs).map((p) => `${p.productId}:${p.rev}`);
    const revisions = pairs.length ? (await t.http().get(`${api}/config-templates/revisions`).query({ pairs: pairs.join(',') }).set(as).expect(200)).body : [];
    const lineIds = [...new Set([...refs.values()].filter((r) => r.lineStatus !== 'DRAFT').map((r) => r.lineId))];
    const lines = await Promise.all(lineIds.map(async (id) => (await t.http().get(`${api}/config-lines/${id}/options`).set(as).expect(200)).body));
    const templates = templateCatalogOf({ products, revisions, lines });
    const room = RoomDocumentSchema.parse((await t.http().get(`${api}/rooms/${roomId}`).set(as).expect(200)).body.document);
    const dims = new Map(products.map((p) => [p.id, productDimsOf(p)]));
    const validation = validateScene(room, scene, dims, {
      previousAnchors: previousAnchorsOf(stored),
      previousSurfaceBindings: previousSurfaceBindingsOf(stored),
      previousCustomFurniture: customFurnitureBaselineOf(stored, templates),
    });
    const priced = new Map<string, PricedProduct>(products.map((p) => [p.id, {
      productId: p.id, name: p.name, price: p.price, currency: p.currency, vendor: p.vendor, variants: [],
      ...(p.configTemplate ? { configTemplate: { lineId: p.configTemplate.lineId } } : {}),
    }]));
    return { validation, cost: summarizeCost(scene, priced, room, templates) };
  }

  const CUSTOM = /^(CONFIG_|RUN_|SLOT_)/;
  const customCodes = (issues: { code: string; severity: string }[]) => issues.filter((i) => CUSTOM.test(i.code)).map((i) => `${i.code}:${i.severity}`).sort();

  beforeAll(async () => {
    t = await createTestApp();
    // CUSTOM_FURNITURE_ENABLED per test, on the one config instance every service shares.
    const config = t.app.get(AppConfigService);
    const get = config.get.bind(config);
    (config as { get: typeof config.get }).get = ((key) => (key === 'CUSTOM_FURNITURE_ENABLED' ? flagOn : get(key))) as typeof config.get;
    admin = await adminToken(t);
    await purgePlatformOwner();
    const ordinary = { status: 'ACTIVE', deletedAt: null, takenDownAt: null, isBundle: false, kind: 'OBJECT', anchorType: 'FLOOR', vendor: { status: 'APPROVED' }, width: { lte: 0.7 }, depth: { lte: 0.7 }, height: { lte: 1 } } as const;
    const leaf = { status: 'ACTIVE', children: { none: {} }, parent: { status: 'ACTIVE' }, slug: { not: 'mutfak-modulu' } } as const;
    const g = await t.prisma.product.findFirstOrThrow({ where: { ...ordinary, category: leaf }, orderBy: { id: 'asc' } });
    guest = { id: g.id, categoryId: g.categoryId, vendorId: g.vendorId };
    otherGuest = await t.prisma.product.findFirstOrThrow({ where: { ...ordinary, categoryId: { not: g.categoryId } }, orderBy: { id: 'asc' } });
    const line = await t.http().post(`${api}/admin/config-lines`).set(bearer(admin)).send({ slug: `renoda-mutfak-${stamp}`, name: 'Renoda Mutfak', kind: 'KITCHEN', options: lineOptions, carcassDefaults }).expect(201);
    lineId = line.body.id;
    moduleId = (await t.http().post(`${api}/admin/config-lines/${lineId}/templates`).set(bearer(admin)).send({ name: `Alt modül ${stamp}`, moduleType: 'BASE', width: 0.6, height: 0.72, depth: 0.56, payload: payload() }).expect(201)).body.productId;
    await t.http().patch(`${api}/admin/config-lines/${lineId}`).set(bearer(admin)).send({ contentVersion: 1, status: 'ACTIVE' }).expect(200);
    const draft = await t.http().post(`${api}/admin/config-lines`).set(bearer(admin)).send({ slug: `renoda-taslak-${stamp}`, name: 'Taslak', kind: 'KITCHEN', options: lineOptions }).expect(201);
    draftLineId = draft.body.id;
    draftModuleId = (await t.http().post(`${api}/admin/config-lines/${draftLineId}/templates`).set(bearer(admin)).send({ name: `Taslak modül ${stamp}`, moduleType: 'BASE', width: 0.6, height: 0.72, depth: 0.56, payload: payload() }).expect(201)).body.productId;
  });

  afterAll(async () => {
    if (!t) return;
    try {
      await purgePlatformOwner();
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      expect(await t.prisma.platformVendor.count()).toBe(0);
    } finally {
      await t.close();
    }
  });

  describe('§5 reads', () => {
    it('the batch carries configTemplate and categoryId; a platform product is available only while its line is ACTIVE', async () => {
      const batch = (await t.http().get(`${api}/products/batch`).query({ ids: [moduleId, draftModuleId, guest.id].join(',') }).expect(200)).body as Record<string, unknown>[];
      const byId = new Map(batch.map((p) => [p.id, p]));
      expect(byId.get(moduleId)).toMatchObject({ available: true, categoryId: expect.any(String), configTemplate: { lineId, lineStatus: 'ACTIVE', moduleType: 'BASE', currentRev: 1 } });
      // GENEL-25: a DRAFT line's module is not given to a visitor at all. Review S5: where it is read, its line id and revision are not served.
      expect(byId.has(draftModuleId)).toBe(false);
      const [draft] = await t.app.get(ProductsService).editorBatch([draftModuleId]);
      expect(draft).toMatchObject({ available: false, configTemplate: null });
      expect(JSON.stringify(draft)).not.toContain(draftLineId);
      expect(byId.get(guest.id)).toMatchObject({ available: true, categoryId: guest.categoryId });
      expect(byId.get(guest.id)).not.toHaveProperty('configTemplate');
    });

    it('revisions: authenticated, immutable when complete, never a DRAFT line, at most 100 pairs', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const as = bearer(user.accessToken);
      await t.http().get(`${api}/config-templates/revisions`).query({ pairs: `${moduleId}:1` }).expect(401);
      const ok = await t.http().get(`${api}/config-templates/revisions`).query({ pairs: `${moduleId}:1,${moduleId.toUpperCase()}:1` }).set(as).expect(200);
      expect(ok.headers['cache-control']).toBe('private, max-age=31536000, immutable');
      expect(ok.body).toEqual([{ productId: moduleId, rev: 1, payloadVersion: 1, payload: payload() }]);
      const partial = await t.http().get(`${api}/config-templates/revisions`).query({ pairs: `${moduleId}:1,${moduleId}:9,${draftModuleId}:1` }).set(as).expect(200);
      expect(partial.headers['cache-control']).toBe('private, no-store');
      expect(partial.body.map((r: { rev: number }) => r.rev)).toEqual([1]);
      expect((await t.http().get(`${api}/config-templates/revisions`).query({ pairs: 'nope' }).set(as).expect(400)).body.code).toBe('PAIRS_INVALID');
      const many = Array.from({ length: 101 }, (_, i) => `${moduleId}:${i + 1}`).join(',');
      expect((await t.http().get(`${api}/config-templates/revisions`).query({ pairs: many }).set(as).expect(400)).body.code).toBe('PAIRS_INVALID');
      // Review S8: nothing asked, nothing cached; review S2: a repeated parameter is a 400, never a 500.
      for (const empty of [await t.http().get(`${api}/config-templates/revisions`).query({ pairs: '' }).set(as).expect(200), await t.http().get(`${api}/config-templates/revisions`).set(as).expect(200)]) {
        expect(empty.body).toEqual([]);
        expect(empty.headers['cache-control']).toBe('private, no-store');
      }
      const repeated = await t.http().get(`${api}/config-templates/revisions?pairs=${moduleId}:1&pairs=${moduleId}:1`).set(as).expect(400);
      expect(repeated.body.code).toBe('PAIRS_INVALID');
      expect((await t.http().get(`${api}/products/batch?ids=${moduleId}&ids=${guest.id}`).expect(400)).body.code).toBe('IDS_INVALID');
    });

    it('options: hidden entries flagged, flag-independent; a DRAFT or unknown line is 404', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const as = bearer(user.accessToken);
      const res = await t.http().get(`${api}/config-lines/${lineId}/options`).set(as).expect(200);
      expect(res.body).toMatchObject({ id: lineId, status: 'ACTIVE', options: { frontFinish: lineOptions.frontFinish } });
      // CV3-02a §8: the line's carcass defaults, all six keys.
      expect(res.body.carcassDefaults).toEqual(carcassDefaults);
      await t.http().get(`${api}/config-lines/${draftLineId}/options`).set(as).expect(404);
      await t.http().get(`${api}/config-lines/01900000-0000-7000-8000-000000000000/options`).set(as).expect(404);
      await t.http().get(`${api}/config-lines/${lineId}/options`).expect(401);
    });

    it('palette: 404 while the flag is off; with it on, an ACTIVE line with non-hidden options and its templates', async () => {
      const user = await registerUser(t);
      emails.push(user.email);
      const as = bearer(user.accessToken);
      await t.http().get(`${api}/config-lines/renoda-mutfak-${stamp}`).set(as).expect(404);
      flagOn = true;
      try {
        const line = await t.prisma.configLine.findUniqueOrThrow({ where: { id: lineId } });
        await t.http().patch(`${api}/admin/config-lines/${lineId}`).set(bearer(admin))
          .send({ contentVersion: line.contentVersion, options: { frontFinish: [lineOptions.frontFinish[0], { ...lineOptions.frontFinish[1], hidden: true }] } }).expect(200);
        const palette = await t.http().get(`${api}/config-lines/renoda-mutfak-${stamp}`).set(as).expect(200);
        expect(palette.body).toMatchObject({ id: lineId, status: 'ACTIVE', carcassDefaults, options: { frontFinish: [{ id: 'oak' }] } });
        expect(palette.body.options.frontFinish).toHaveLength(1);
        expect(palette.body.templates).toEqual([expect.objectContaining({ productId: moduleId, currentRev: 1, payloadVersion: 1, payload: payload() })]);
        await t.http().get(`${api}/config-lines/renoda-taslak-${stamp}`).set(as).expect(404);
        // The options read still lists the hidden finish, flagged.
        expect((await t.http().get(`${api}/config-lines/${lineId}/options`).set(as).expect(200)).body.options.frontFinish[1]).toMatchObject({ id: 'walnut', hidden: true });
      } finally {
        flagOn = false;
      }
    });
  });

  describe('§6.3 save and check, §6.4 restrictions, web/API parity', () => {
    it('flag on: each CONFIG_* code and the §6.4 BLOCKs, identical in the editor engine (web) and on the server', async () => {
      flagOn = true;
      try {
        const d = await fresh();
        const stored = SceneDocumentSchema.parse(emptyScene(d.roomId));
        const ovenIn = (key: string, productId = guest.id) => item('g1', 1, { productId, slot: { hostItemId: 'm1', key } });
        const cases: [string, PlacedItem[], string][] = [
          ['not a template', [item('m1', 1, { productId: guest.id, config: config(), runId: 'r1' })], 'CONFIG_TEMPLATE_UNKNOWN'],
          // Review S5: a DRAFT line's template is unpublished, so unknown on both sides.
          ['draft line', [item('m1', 1, { productId: draftModuleId, config: config(), runId: 'r1' })], 'CONFIG_TEMPLATE_UNKNOWN'],
          ['future revision', [item('m1', 1, { config: config({ templateRev: 2 }), runId: 'r1' })], 'CONFIG_REVISION_STALE'],
          ['off range', [item('m1', 1, { config: config({ width: 1.5 }), runId: 'r1' })], 'CONFIG_INVALID'],
          ['hidden finish', [item('m1', 1, { config: config({ frontFinish: 'walnut' }), runId: 'r1' })], 'CONFIG_INVALID'],
          ['unknown slot key', [item('m1', 1, { config: config(), runId: 'r1' }), ovenIn('sink')], 'PLACEMENT_BLOCKED'],
          ['guest not accepted', [item('m1', 1, { config: config(), runId: 'r1' }), ovenIn('oven', otherGuest.id)], 'PLACEMENT_BLOCKED'],
          ['run module not a template', [item('m1', 1, { config: config(), runId: 'r1' }), item('m2', 2, { productId: guest.id, runId: 'r1' })], 'PLACEMENT_BLOCKED'],
          // Last: it saves, so the cases above are all judged against the empty stored scene.
          ['valid', [item('m1', 1, { config: config({ frontFinish: 'oak' }), runId: 'r1' }), ovenIn('oven')], 'OK'],
        ];
        for (const [label, items, expected] of cases) {
          const scene = kitchen(d.roomId, items);
          const server = await d.check(scene);
          const web = await webView(d.as, d.roomId, scene, stored);
          const webBlocks = web.validation.issues.filter((i) => i.severity === 'BLOCK' && CUSTOM.test(i.code)).map((i) => i.code);
          if (expected === 'OK') {
            expect(server.status, label).toBe(201);
            expect(customCodes(server.body.validation.issues), label).toEqual(customCodes(web.validation.issues));
            expect(server.body.cost.configuredLines, label).toEqual(web.cost.configuredLines);
            expect(server.body.cost.configuredLines, label).toEqual([expect.objectContaining({ itemId: 'm1', productId: moduleId, lineId, moduleType: 'BASE', width: 0.6, templateRev: 1, runId: 'r1' })]);
            expect(JSON.stringify(server.body.cost.vendors), label).not.toContain(PLATFORM_LINE_OWNER.vendorId);
          } else if (expected === 'PLACEMENT_BLOCKED') {
            // `check` answers BLOCKs in its validation; `save` refuses them (PLACEMENT_BLOCKED, below).
            expect([server.status, server.body.validation.ok], label).toEqual([201, false]);
            expect(customCodes(server.body.validation.issues), label).toEqual(customCodes(web.validation.issues));
            expect(webBlocks.length, label).toBeGreaterThan(0);
          } else {
            expect([server.status, server.body.code], label).toEqual([422, expected]);
            expect(webBlocks[0], label).toBe(expected);
          }
          expect((await d.put(scene)).body.code ?? 'OK', label).toBe(expected);
        }
        // Review S1: a revision beyond the schema bound (here beyond int4) is a 400, never a database error (500).
        for (const templateRev of [2_147_483_648, Number.MAX_SAFE_INTEGER]) {
          const huge = { ...kitchen(d.roomId, []), items: [item('m1', 1, { config: config(), runId: 'r1' })] };
          (huge.items[0]!.config as { templateRev: number }).templateRev = templateRev;
          expect([(await d.check(huge)).status, (await d.check(huge)).body.code]).toEqual([400, 'SCENE_INVALID']);
          expect((await d.put(huge)).body.code).toBe('SCENE_INVALID');
        }
        const stale = await d.check(kitchen(d.roomId, [item('m1', 1, { config: config({ templateRev: 2 }), runId: 'r1' })]));
        expect(stale.body.details).toEqual({ itemIds: ['m1'], itemId: 'm1', currentRev: 1 });
        const invalid = await d.check(kitchen(d.roomId, [item('m1', 1, { config: config({ width: 1.5 }), runId: 'r1' })]));
        expect(invalid.body.details).toEqual({ itemIds: ['m1'], itemId: 'm1', reasons: [{ field: 'width', reason: 'out-of-range' }] });
      } finally {
        flagOn = false;
      }
    });

    it('CV3-02a (review 1): on a non-default line, editor and server judge feasibility with that line carcass alike', async () => {
      // A 0.30 m plinth: three shelves fit a 0.86 m base with the default 0.10 m plinth, but not on this line.
      const high = { ...carcassDefaults, plinthH: 0.3 };
      const base = (shelves: number[]) => ({
        params: { width: { min: 0.3, max: 1.2, step: 0.05 }, height: { min: 0.86, max: 0.86 }, depth: { min: 0.6, max: 0.6 } },
        options: { shelves: { values: shelves, default: 0 } },
        finishKinds: ['frontFinish'],
      });
      const line = (await t.http().post(`${api}/admin/config-lines`).set(bearer(admin))
        .send({ slug: `renoda-yuksek-${stamp}`, name: 'Yüksek', kind: 'KITCHEN', options: lineOptions, carcassDefaults: high }).expect(201)).body.id as string;
      const productId = (await t.http().post(`${api}/admin/config-lines/${line}/templates`).set(bearer(admin))
        .send({ name: `Yüksek alt ${stamp}`, moduleType: 'BASE', width: 0.6, height: 0.86, depth: 0.6, payload: base([0, 1, 2]) }).expect(201)).body.productId as string;
      await t.http().patch(`${api}/admin/config-lines/${line}`).set(bearer(admin)).send({ contentVersion: 1, status: 'ACTIVE' }).expect(200);
      // Write time already judges with this line's carcass.
      expect((await t.http().post(`${api}/admin/config-templates/${productId}/revisions`).set(bearer(admin)).send({ baseRev: 1, payload: base([0, 1, 2, 3]) }).expect(422)).body)
        .toMatchObject({ code: 'CONFIG_PAYLOAD_INVALID', details: { issues: [{ path: 'feasibility', code: 'shelf-pitch' }] } });
      // A revision written before the 02a check (inserted directly) still offers three shelves.
      await t.prisma.$transaction([
        t.prisma.productConfigTemplateRev.create({ data: { productId, rev: 2, payloadVersion: 1, payload: base([0, 1, 2, 3]), createdById: (await t.prisma.user.findFirstOrThrow({ where: { role: 'ADMIN' } })).id } }),
        t.prisma.productConfigTemplate.update({ where: { productId }, data: { currentRev: 2 } }),
      ]);
      flagOn = true;
      try {
        const d = await fresh();
        const stored = SceneDocumentSchema.parse(emptyScene(d.roomId));
        const module = (shelves: number) => kitchen(d.roomId, [item('m1', 1, { productId, config: { templateRev: 2, width: 0.6, height: 0.86, depth: 0.6, options: { shelves } }, runId: 'r1' })]);
        const server = await d.check(module(3));
        expect([server.status, server.body.code]).toEqual([422, 'CONFIG_INVALID']);
        expect(server.body.details).toEqual({ itemIds: ['m1'], itemId: 'm1', reasons: [{ field: 'carcass.shelf-pitch', reason: 'infeasible' }] });
        const web = await webView(d.as, d.roomId, module(3), stored);
        const issue = web.validation.issues.find((i) => i.code === 'CONFIG_INVALID')!;
        expect([issue.severity, issue.details?.reasons]).toEqual(['BLOCK', 'carcass.shelf-pitch:infeasible']);
        // Two shelves build on this line: accepted on both sides.
        expect((await d.check(module(2))).status).toBe(201);
        expect((await webView(d.as, d.roomId, module(2), stored)).validation.issues.filter((i) => CUSTOM.test(i.code) && i.severity === 'BLOCK')).toEqual([]);
        // The catalogues themselves: the server's (one catalogue load) and the editor's (HTTP reads) carry the same carcass.
        const serverCatalogue = (await t.app.get(DesignsService).catalogFor(module(2), undefined, { templates: true })).templates;
        expect(serverCatalogue.get(productId)).toMatchObject({ lineCarcass: high, lineCarcassKnown: true });
        const options = (await t.http().get(`${api}/config-lines/${line}/options`).set(d.as).expect(200)).body;
        const products = (await t.http().get(`${api}/products/batch`).query({ ids: productId }).expect(200)).body;
        expect(templateCatalogOf({ products, revisions: [], lines: [options] }).get(productId)).toMatchObject({ lineCarcass: high, lineCarcassKnown: true });
      } finally {
        flagOn = false;
        await t.prisma.product.delete({ where: { id: productId } });
      }
    });

    it('flag off: a stored kitchen saves after its revision is retired and a finish hidden (C1 warnings, same in the editor)', async () => {
      const scene = (roomId: string) => kitchen(roomId, [item('m1', 1, { config: config({ frontFinish: 'walnut' }), runId: 'r1' }), item('g1', 1, { productId: guest.id, slot: { hostItemId: 'm1', key: 'oven' } })]);
      const d = await fresh(scene);
      // A new revision retires rev 1 (the stored pin); the walnut finish is hidden since the palette test.
      await t.http().post(`${api}/admin/config-templates/${moduleId}/revisions`).set(bearer(admin)).send({ baseRev: 1, payload: payload({ min: 0.3, max: 1.2, step: 0.1 }) }).expect(201);
      const moved = scene(d.roomId);
      moved.items[0]!.position.z = 2;
      moved.items[1]!.position.z = 2;
      const saved = await d.put(moved);
      expect(saved.status, JSON.stringify(saved.body).slice(0, 400)).toBe(200);
      expect(customCodes(saved.body.validation.issues)).toEqual(['CONFIG_REVISION_RETIRED:WARNING']);
      expect(saved.body.cost.configuredLines.map((l: { itemId: string; templateRev: number }) => [l.itemId, l.templateRev])).toEqual([['m1', 1]]);
      const web = await webView(d.as, d.roomId, moved, scene(d.roomId));
      expect(customCodes(web.validation.issues)).toEqual(customCodes(saved.body.validation.issues));
      expect(web.cost.configuredLines).toEqual(saved.body.cost.configuredLines);
      const read = await t.http().get(`${api}/designs/${d.id}`).set(d.as).expect(200);
      expect(read.body.cost.configuredLines).toHaveLength(1);
      expect(JSON.stringify(read.body.cost.vendors)).not.toContain(PLATFORM_LINE_OWNER.vendorId);
      // A changed config on the retired revision is refused (flag off: as changed CV3 content).
      const widened = scene(d.roomId);
      widened.items[0]!.config = config({ width: 0.9 });
      expect((await d.put(widened, saved.body.version)).body.code).toBe('FEATURE_DISABLED');
    });
  });

  describe('§7 cost lines in the share and the inquiry snapshot', () => {
    it('the share shows the module (allow-list) with its revisions and line catalogue, quoted not priced; an inquiry snapshot never carries it', async () => {
      // Review S4: an unused hidden finish never reaches the unauthenticated share; a used one does.
      const line = await t.prisma.configLine.findUniqueOrThrow({ where: { id: lineId } });
      await t.http().patch(`${api}/admin/config-lines/${lineId}`).set(bearer(admin)).send({
        contentVersion: line.contentVersion,
        options: { frontFinish: [lineOptions.frontFinish[0], { ...lineOptions.frontFinish[1], hidden: true }, { id: 'secret', labelTr: 'Gizli', labelEn: 'Secret', hidden: true }] },
      }).expect(200);
      const d = await fresh((roomId) => kitchen(roomId, [
        item('m1', 1, { config: config({ frontFinish: 'walnut' }), runId: 'r1' }),
        item('g1', 1, { productId: guest.id, slot: { hostItemId: 'm1', key: 'oven' } }),
        item('x1', 5, { productId: draftModuleId, config: config(), runId: 'r1' }),
      ]));
      const share = await t.http().post(`${api}/designs/${d.id}/shares`).set(d.as).send({}).expect(201);
      const pub = (await t.http().get(`${api}/public/shares/${share.body.token}`).expect(200)).body;
      // The DRAFT line's module is not shown; the ACTIVE line's is (third allow-list place).
      expect(pub.design.scene.items.map((i: PlacedItem) => i.id)).toEqual(['m1', 'g1']);
      expect(pub.products.map((p: { id: string }) => p.id).sort()).toEqual([moduleId, guest.id].sort());
      // Only the pinned revision (rev 2 is current but no shown item pins it), and the line's visible plus used options.
      expect(pub.configRevisions.map((r: { productId: string; rev: number }) => `${r.productId}:${r.rev}`)).toEqual([`${moduleId}:1`]);
      expect(pub.configLines).toEqual([expect.objectContaining({ id: lineId, carcassDefaults })]);
      expect(pub.configLines[0].options.frontFinish.map((o: { id: string }) => o.id)).toEqual(['oak', 'walnut']);
      expect(JSON.stringify(pub)).not.toContain('secret');
      expect(pub.features).toEqual({ customFurniture: false, customStorage: false, modular: false, itemParams: false, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false });
      expect(pub.design.cost.configuredLines).toEqual([expect.objectContaining({ itemId: 'm1', productId: moduleId })]);
      expect(pub.design.cost.unpriced).toEqual(['x1']);
      expect(JSON.stringify(pub.design.cost.vendors)).not.toContain(PLATFORM_LINE_OWNER.vendorId);
      expect(JSON.stringify(pub)).not.toContain(draftLineId);

      const opened = await t.http().post(`${api}/inquiries`).set(d.as).send({ vendorId: guest.vendorId, body: 'Mutfak teklifi', designId: d.id });
      expect(opened.status).toBe(201);
      const summary = opened.body.messages[0].attachedDesign.summary as Record<string, unknown>;
      expect(summary).not.toHaveProperty('configuredLines');
      expect(JSON.stringify(summary)).not.toContain(moduleId);
      expect(JSON.stringify(summary)).not.toContain(PLATFORM_LINE_OWNER.vendorId);
      expect(summary).toMatchObject({ otherVendorCount: 0, vendors: [expect.objectContaining({ vendorId: guest.vendorId })] });
    });
  });
});
