import { emptyScene, RoomDocumentSchema, SceneDocumentSchema, type KitchenRun, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppConfigService } from '../src/config/app-config.service';
import { PLATFORM_LINE_OWNER } from '../src/config-lines/platform-owner';
import { seedInContext } from '../src/config-lines/seed/cli';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';
import { E2E_ADMIN_EMAIL } from './helpers/e2e-admin';
import { assertE2eDatabase } from './helpers/recess-fixture';

/**
 * CV3-09k (§9 API, and the HTTP e2e that 09j deferred): a storage scene through the real save / check / GET / share / inquiry
 * routes on the Renoda storage line seeded for real. Capability `custom-furniture-v3`, the storage flag gate, the interior
 * round trip, and the rule that no price estimate ever appears in a payload or a stored snapshot. Runs on an `*_e2e` database
 * only (the platform owner is a singleton: its rows are removed before and after, every user the suite registers is deleted).
 */
describe('CV3-09k storage scene on the server', () => {
  const DATABASE = assertE2eDatabase();
  const api = '/api/v1';
  const V3 = { 'X-Scene-Capabilities': 'custom-furniture-v1,custom-furniture-v2,custom-furniture-v3' };
  const V1 = { 'X-Scene-Capabilities': 'custom-furniture-v1,custom-furniture-v2' };
  const emails: string[] = [];
  let t: TestApp;
  let storageOn = true;
  let wardrobe: { productId: string; rev: number };
  let bookcase: { productId: string; rev: number };
  let kitchenBase: { productId: string; rev: number };
  let ordinary: string;

  async function purgePlatformOwner(): Promise<void> {
    const vendorIds = [...new Set([PLATFORM_LINE_OWNER.vendorId, ...(await t.prisma.platformVendor.findMany()).map((p) => p.vendorId)])];
    await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.configLine.deleteMany({ where: { ownerVendorId: { in: vendorIds } } });
    await t.prisma.platformVendor.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await t.prisma.user.deleteMany({ where: { OR: [{ id: PLATFORM_LINE_OWNER.userId }, { vendorProfile: { id: { in: vendorIds } } }] } });
  }
  const template = async (line: string, seedKey: string) => {
    const row = await t.prisma.productConfigTemplate.findFirstOrThrow({ where: { line: { slug: line }, seedKey }, select: { productId: true, currentRev: true } });
    return { productId: row.productId, rev: row.currentRev };
  };

  beforeAll(async () => {
    t = await createTestApp();
    const db = (await t.prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`)[0]?.db;
    if (db !== DATABASE) throw new Error(`This suite runs on ${DATABASE} only (connected to ${db})`);
    const config = t.app.get(AppConfigService);
    const get = config.get.bind(config);
    (config as { get: typeof config.get }).get = ((key) =>
      key === 'CUSTOM_FURNITURE_ENABLED' ? true : key === 'CUSTOM_STORAGE_ENABLED' ? storageOn : get(key)) as typeof config.get;
    await purgePlatformOwner();
    const seed = { actorEmail: E2E_ADMIN_EMAIL, expectDatabase: DATABASE, apply: true, activate: true };
    await seedInContext(seed, () => undefined);
    await seedInContext({ ...seed, line: 'renoda-dolap' }, () => undefined);
    wardrobe = await template('renoda-dolap', 'gardirop-kapakli');
    bookcase = await template('renoda-dolap', 'kitaplik');
    kitchenBase = await template('renoda-standart', 'alt-dolap');
    ordinary = (await t.prisma.product.findFirstOrThrow({
      where: { status: 'ACTIVE', deletedAt: null, takenDownAt: null, isBundle: false, kind: 'OBJECT', anchorType: 'FLOOR', vendor: { status: 'APPROVED' }, width: { lte: 0.5 }, depth: { lte: 0.5 }, height: { lte: 1 }, configTemplate: null },
      orderBy: { id: 'asc' },
    })).id;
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

  const finishes = { frontFinish: 'mel-white', handle: 'bar-chrome', carcass: 'white' };
  const interior = { bays: [{ zones: [{ kind: 'DRAWERS', front: 'DOOR', h: 300, n: 2 }, { kind: 'HANG', front: 'DOOR' }, { kind: 'SHELVES', front: 'OPEN', h: 300, n: 1 }] }] };
  const open = { bays: [{ zones: [{ kind: 'SHELVES', front: 'OPEN', n: 4 }] }] };
  const member = (id: string, runId: string, at: number, tpl: { productId: string; rev: number }, size: { width: number; height: number; depth: number }, inner: unknown, options: Record<string, unknown>): PlacedItem => ({
    id, productId: tpl.productId, variantId: null, assetVersion: 1, position: { x: 1, y: 0.3, z: 1 }, rotationY: 0.4, anchor: 'FLOOR', origin: 'MANUAL', runId, runOffset: at,
    config: { templateRev: tpl.rev, ...size, options, ...finishes, ...(inner ? { interior: inner } : {}) },
  } as PlacedItem);
  const run = (id: string, wallId: string): KitchenRun => ({ id, kind: 'BASE', wall: { wallId }, fixedEnd: 'START', inset: 0 });

  async function fresh() {
    const user = await registerUser(t);
    emails.push(user.email);
    const as = bearer(user.accessToken);
    const roomId = (await t.http().post(`${api}/rooms/rect`).set(as).send({ name: 'Yatak odası', width: 4, depth: 3.5, ceilingHeight: 2.6 }).expect(201)).body.id as string;
    const id = (await t.http().post(`${api}/designs`).set(as).send({ roomId, name: 'Dolap' }).expect(201)).body.id as string;
    const room = RoomDocumentSchema.parse((await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document);
    const walls = room.walls!.map((w) => w.id);
    const version = async () => (await t.prisma.design.findUniqueOrThrow({ where: { id } })).version;
    // A 1.8 m hinged wardrobe (two 0.9 m modules) and a 0.9 m bookcase on wall 1 (the 4 m wall, from its far end).
    const scene = (): SceneDocument =>
      SceneDocumentSchema.parse({
        ...emptyScene(roomId),
        items: [
          member('w-0', 'r-wardrobe', 0, wardrobe, { width: 0.9, height: 2.4, depth: 0.58 }, interior, { frontStyle: 'flat', topBox: 0, metal: 'chrome', glassTint: 'clear', decor: 'auto' }),
          member('w-1', 'r-wardrobe', 0.9, wardrobe, { width: 0.9, height: 2.4, depth: 0.58 }, interior, { frontStyle: 'shaker', topBox: 0, metal: 'chrome', glassTint: 'clear', decor: 'none' }),
          member('b-0', 'r-books', 0, bookcase, { width: 0.9, height: 2, depth: 0.35 }, open, { frontStyle: 'flat', metal: 'chrome', glassTint: 'clear', decor: 'auto' }),
        ],
        kitchenRuns: [run('r-wardrobe', walls[0]!), run('r-books', walls[1]!)],
      });
    return {
      as, roomId, id, walls, version, scene,
      put: async (s: SceneDocument, headers: Record<string, string> = V3) => t.http().put(`${api}/designs/${id}`).set(as).set(headers).send({ scene: s, baseVersion: await version() }),
      check: (s: SceneDocument, headers: Record<string, string> = V3) => t.http().post(`${api}/designs/${id}/check`).set(as).set(headers).send({ scene: s }),
      get: () => t.http().get(`${api}/designs/${id}`).set(as).expect(200),
    };
  }
  type Issue = { code: string; severity: string };
  const blocks = (issues: Issue[]) => issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code);

  it('saves a storage scene with custom-furniture-v3 and reloads the same interior, options and finishes', async () => {
    const d = await fresh();
    const saved = await d.put(d.scene());
    expect(saved.status, JSON.stringify(saved.body).slice(0, 600)).toBe(200);
    expect(blocks(saved.body.validation.issues)).toEqual([]);
    const reloaded = SceneDocumentSchema.parse((await d.get()).body.scene);
    const byId = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!;
    expect(reloaded.items).toHaveLength(3);
    expect(byId(reloaded, 'w-0').config).toMatchObject({ width: 0.9, height: 2.4, depth: 0.58, options: { frontStyle: 'flat', decor: 'auto' }, ...finishes, interior });
    expect(byId(reloaded, 'w-1').config).toMatchObject({ options: { frontStyle: 'shaker', decor: 'none' }, interior });
    expect(byId(reloaded, 'b-0').config).toMatchObject({ height: 2, depth: 0.35, interior: open });
    // Server-derived poses: against the wall, runOffset and widths untouched; the stored scene is a fixpoint.
    expect(reloaded.items.map((i) => [i.id, i.runOffset, i.config!.width])).toEqual([['w-0', 0, 0.9], ['w-1', 0.9, 0.9], ['b-0', 0, 0.9]]);
    expect(byId(reloaded, 'w-0').position.y).toBe(0);
    const again = await d.put(reloaded);
    expect(again.status).toBe(200);
    expect(again.body.scene.items).toEqual(reloaded.items);
    expect(await d.version()).toBe(saved.body.version + 1);
    // `check` agrees with the save and accepts the same header.
    expect((await d.check(d.scene())).body.validation.issues).toEqual(saved.body.validation.issues);
  });

  it('without custom-furniture-v3 the save and the check are 409 SCENE_CAPABILITY_REQUIRED and nothing is written', async () => {
    const d = await fresh();
    const before = await d.version();
    const save = await d.put(d.scene(), V1);
    expect([save.status, save.body.code]).toEqual([409, 'SCENE_CAPABILITY_REQUIRED']);
    const check = await d.check(d.scene(), V1);
    expect([check.status, check.body.code]).toEqual([409, 'SCENE_CAPABILITY_REQUIRED']);
    expect(await d.version()).toBe(before);
    expect((await d.put(d.scene())).status).toBe(200);
    // The stored scene needs v3: a v2-only client may not overwrite it, even with a kitchen-only scene.
    const stale = await d.put(SceneDocumentSchema.parse({ ...emptyScene(d.roomId) }), V1);
    expect([stale.status, stale.body.code]).toEqual([409, 'SCENE_CAPABILITY_REQUIRED']);
  });

  it('a kitchen scene still saves without v3 (the capability is storage only)', async () => {
    const d = await fresh();
    const scene = SceneDocumentSchema.parse({
      ...emptyScene(d.roomId),
      items: [{ ...member('k-0', 'r-k', 0, kitchenBase, { width: 0.6, height: 0.86, depth: 0.6 }, null, {}), anchor: 'FLOOR', config: { templateRev: kitchenBase.rev, width: 0.6, height: 0.86, depth: 0.6, options: {}, frontFinish: 'white-matt', handle: 'bar-steel', carcass: 'white' } }],
      kitchenRuns: [run('r-k', d.walls[0]!)],
    });
    const res = await d.put(scene, { 'X-Scene-Capabilities': 'custom-furniture-v1' });
    expect(res.status, JSON.stringify(res.body).slice(0, 400)).toBe(200);
  });

  it('flag off: a new or changed storage module is 422 FEATURE_DISABLED (custom-furniture-v3); an unchanged stored design still saves', async () => {
    const d = await fresh();
    storageOn = false;
    try {
      const before = await d.version();
      const refused = await d.put(d.scene());
      expect([refused.status, refused.body.code]).toEqual([422, 'FEATURE_DISABLED']);
      expect(refused.body.details.feature).toBe('custom-furniture-v3');
      expect(await d.version()).toBe(before);
      storageOn = true;
      expect((await d.put(d.scene())).status).toBe(200);
      const stored = SceneDocumentSchema.parse((await d.get()).body.scene);
      storageOn = false;
      expect((await d.put(stored)).status).toBe(200);
      // A changed interior is a change.
      const changed = { ...stored, items: stored.items.map((i) => (i.id === 'b-0' ? { ...i, config: { ...i.config!, interior: { bays: [{ zones: [{ kind: 'SHELVES', front: 'OPEN', n: 3 }] }] } } } : i)) } as SceneDocument;
      const res = await d.put(changed);
      expect([res.status, res.body.code]).toEqual([422, 'FEATURE_DISABLED']);
      // The read says storage is off, so the editor does not offer it.
      expect((await d.get()).body.features.customStorage).toBe(false);
    } finally {
      storageOn = true;
    }
  });

  it('a bad interior is 422 CONFIG_INVALID (a zone kind the template does not declare) and nothing is written', async () => {
    const d = await fresh();
    const scene = d.scene();
    const bad = { ...scene, items: scene.items.map((i) => (i.id === 'b-0' ? { ...i, config: { ...i.config!, interior: { bays: [{ zones: [{ kind: 'HANG', front: 'OPEN' }] }] } } } : i)) } as SceneDocument;
    const before = await d.version();
    const res = await d.put(bad);
    expect([res.status, res.body.code]).toEqual([422, 'CONFIG_INVALID']);
    expect(res.body.details).toMatchObject({ itemId: 'b-0', reasons: [{ field: 'interior.zone-kind' }] });
    expect(await d.version()).toBe(before);
  });

  /** The key names in a JSON value (any depth) that look like a price estimate. */
  const estimateKeys = (value: unknown, found: string[] = []): string[] => {
    if (Array.isArray(value)) value.forEach((x) => estimateKeys(x, found));
    else if (value !== null && typeof value === 'object')
      for (const [k, x] of Object.entries(value)) {
        if (/estimate|cardversion|ratecard|referenceprice|storageprice/i.test(k)) found.push(k);
        estimateKeys(x, found);
      }
    return found;
  };

  it('no response or snapshot of a storage design carries a price estimate (save, check, GET, share, public share, inquiry); a client estimate is never stored', async () => {
    const d = await fresh();
    const saved = await d.put(d.scene());
    expect(saved.status).toBe(200);
    const checked = await d.check(d.scene());
    const share = await t.http().post(`${api}/designs/${d.id}/shares`).set(d.as).send({}).expect(201);
    const pub = await t.http().get(`${api}/public/shares/${share.body.token}`).expect(200);
    const opened = await t.http().post(`${api}/inquiries`).set(d.as).send({ productId: ordinary, body: 'Dolap', designId: d.id }).expect(201);
    const payloads = { save: saved.body, check: checked.body, get: (await d.get()).body, share: share.body, publicShare: pub.body, inquiry: opened.body };
    for (const [name, body] of Object.entries(payloads)) expect([name, estimateKeys(body)]).toEqual([name, []]);
    expect(JSON.stringify(pub.body)).toContain('interior'); // the share carries the storage design itself
    const stored = await t.prisma.message.findMany({ where: { attachedDesignId: d.id }, select: { attachedSummary: true } });
    expect(stored.length).toBeGreaterThan(0);
    expect(estimateKeys(stored)).toEqual([]);
    expect(estimateKeys((await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } })).scene)).toEqual([]);
    // Top level (strict DTO): 400 and nothing written; inside the scene it is stripped.
    const before = await d.version();
    const top = await t.http().put(`${api}/designs/${d.id}`).set(d.as).set(V3).send({ scene: d.scene(), baseVersion: before, estimate: { low: 1, mid: 1, high: 1, cardVersion: 'renoda-storage-ref-2026-11-23-draft' } });
    expect(top.status).toBe(400);
    expect(await d.version()).toBe(before);
    const inner = await t.http().put(`${api}/designs/${d.id}`).set(d.as).set(V3).send({ scene: { ...d.scene(), estimate: { storage: { low: 1, mid: 1, high: 1 } } }, baseVersion: before });
    expect(inner.status).toBe(200);
    expect(estimateKeys((await t.prisma.design.findUniqueOrThrow({ where: { id: d.id } })).scene)).toEqual([]);
  });
});
