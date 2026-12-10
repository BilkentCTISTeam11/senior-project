import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  emptyScene,
  ModularSystemRevPayloadSchema,
  SceneDocumentSchema,
  type Composition,
  type PlacedItem,
  type SceneDocument,
} from '@keyif/scene-schema';
import { layoutComposition, modularCatalogOf, type ModularCatalog } from '@keyif/scene-engine';
import { AppConfigService } from '../src/config/app-config.service';
import { type Prisma } from '../src/generated/prisma/client';
import { ModularCatalogProvider } from '../src/rooms/modular-catalog.provider';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// Each case registers throw-away users; the registration throttle (5/min) is not what this suite tests. The config is
// read when AppModule is imported, so the switch is set before the imports run (as in admin-foundation.e2e.ts).
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * MOD-1a §5 against a real database: the modular flag rule, the composition refusals, the capability guard, the
 * `features.modular` field, the copy-invite refusal per feature and the public-share filter. Compositions are written
 * straight into the stored scene (no client creates them yet). The modular catalogue provider is replaced by a
 * switchable one (empty, as the 1a binding, or a one-system fixture), and both flags are switched per test on the app's
 * own config instance. Each case uses a fresh free-plan user; every user is deleted at the end.
 */
describe('MOD-1a modular flag, composition refusals and share filter', () => {
  let t: TestApp;
  let productId: string;
  const users: string[] = [];
  const path = '/api/v1';
  const MOD = { 'X-Scene-Capabilities': 'modular-v1' };
  const flags = { CUSTOM_FURNITURE_ENABLED: false, MODULAR_ENABLED: false };
  let catalog: ModularCatalog = new Map();

  const SYSTEM = randomUUID();
  /** An armless module 1.2 × 1.0 m; the member product is at most 1 m wide, so laid-out members never overlap. */
  const revision = ModularSystemRevPayloadSchema.parse({
    payloadVersion: 1,
    modules: [{
      key: 'seat', moduleType: 'ARMLESS', labelTr: 'Oturak', labelEn: 'Seat', footprint: { w: 1.2, d: 1 },
      connectors: [{ key: 'l', x: -0.6, z: -0.5, side: 'LEFT', profile: 'p' }, { key: 'r', x: 0.6, z: -0.5, side: 'RIGHT', profile: 'p' }],
    }],
    finishes: [{ key: 'dove', labelTr: 'Dove', labelEn: 'Dove' }],
    presets: [],
    rules: { maxModules: 8, openEnd: 'WARN' },
  });
  const fixtureCatalog = () =>
    modularCatalogOf({
      systems: [{ id: SYSTEM, status: 'ACTIVE', vendorId: 'v', currentRev: 1 }],
      revisions: [{ systemId: SYSTEM, rev: 1, payload: revision }],
      mapping: [{ systemId: SYSTEM, moduleKey: 'seat', finishKey: 'dove', productId, variantId: null }],
    });

  const item = (id: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
    id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR',
    origin: 'MANUAL', ...extra,
  });
  const comp = (dx = 0): Composition => ({
    id: 'c1', systemId: SYSTEM, systemRev: 1, finishKey: 'dove', anchorItemId: 'k0', position: { x: 3 + dx, z: 3 }, rotationY: 0,
    modules: [{ itemId: 'k0', moduleKey: 'seat' }, { itemId: 'k1', moduleKey: 'seat', attach: { toItemId: 'k0', toConnector: 'r', connector: 'l' } }],
  });
  /** A two-member composition at its layout (moved by `dx`), plus an ordinary chair. */
  const sofa = (roomId: string, dx = 0, members: Partial<Record<string, Partial<PlacedItem>>> = {}): SceneDocument => {
    const c = comp(dx);
    const layout = layoutComposition(c, revision);
    if (!layout.ok) throw new Error(layout.reasons.join(','));
    const placed = c.modules.map((m) => {
      const pose = layout.transforms.get(m.itemId)!;
      return item(m.itemId, pose.x, pose.z, { rotationY: pose.rotationY, compositionId: 'c1', ...members[m.itemId] });
    });
    return SceneDocumentSchema.parse({ ...emptyScene(roomId), items: [...placed, item('chair', 6, 6)], compositions: [c] });
  };
  const plain = (roomId: string) => SceneDocumentSchema.parse({ ...emptyScene(roomId), items: [item('chair', 6, 6)] });

  /** A new free user with one 8 × 8 room and one design whose stored scene is `stored` (written directly). */
  const fresh = async (stored?: (roomId: string) => SceneDocument) => {
    const user = await registerUser(t);
    users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id);
    const token = user.accessToken;
    const roomId = (await t.http().post(`${path}/rooms/rect`).set(bearer(token)).send({ name: 'Salon', width: 8, depth: 8, ceilingHeight: 2.7 }).expect(201)).body.id as string;
    const id = (await t.http().post(`${path}/designs`).set(bearer(token)).send({ roomId, name: 'MOD' }).expect(201)).body.id as string;
    if (stored) {
      const scene = stored(roomId);
      await t.prisma.design.update({ where: { id }, data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: scene.items.length } });
    }
    const put = (scene: SceneDocument, headers: Record<string, string> = MOD, baseVersion = 1) =>
      t.http().put(`${path}/designs/${id}`).set(bearer(token)).set(headers).send({ scene, baseVersion });
    const check = (scene: unknown, headers: Record<string, string> = MOD) =>
      t.http().post(`${path}/designs/${id}/check`).set(bearer(token)).set(headers).send({ scene });
    const version = async () => (await t.prisma.design.findUniqueOrThrow({ where: { id } })).version;
    return { id, roomId, token, put, check, version };
  };
  /** Accepts a copy invite of design `d` as a new user; the response. */
  const copy = async (d: { id: string; token: string }) => {
    const invite = await t.http().post(`${path}/designs/${d.id}/copy-invites`).set(bearer(d.token)).expect(201);
    const other = await registerUser(t);
    users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: other.email } })).id);
    return t.http().post(`${path}/copy-invites/${invite.body.code}/accept`).set(bearer(other.accessToken));
  };

  beforeAll(async () => {
    t = await createTestApp([{ token: ModularCatalogProvider, useValue: { forScene: async () => catalog } }]);
    const config = t.app.get(AppConfigService);
    const get = config.get.bind(config);
    (config as { get: typeof config.get }).get = ((key) => (key in flags ? flags[key as keyof typeof flags] : get(key))) as typeof config.get;
    productId = (await t.prisma.product.findFirstOrThrow({
      where: {
        status: 'ACTIVE', deletedAt: null, takenDownAt: null, isBundle: false, kind: 'OBJECT', anchorType: 'FLOOR',
        vendor: { status: 'APPROVED' }, width: { lte: 1 }, depth: { lte: 1 }, height: { lte: 2 }, configTemplate: null,
      },
      orderBy: { id: 'asc' },
    })).id;
  });
  beforeEach(() => {
    flags.CUSTOM_FURNITURE_ENABLED = false;
    flags.MODULAR_ENABLED = false;
    catalog = new Map();
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.close();
  });

  it('GET and save report features.modular from MODULAR_ENABLED (false by default)', async () => {
    const d = await fresh();
    expect((await t.http().get(`${path}/designs/${d.id}`).set(bearer(d.token)).expect(200)).body.features).toEqual({ customFurniture: false, customStorage: false, modular: false, itemParams: false, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false, designWallOpenings: false, wallThickness: false, wallTreatments: false, savedCameras: false, lightProfiles: false, lightLines: false });
    flags.MODULAR_ENABLED = true;
    expect((await t.http().get(`${path}/designs/${d.id}`).set(bearer(d.token)).expect(200)).body.features).toEqual({ customFurniture: false, customStorage: false, modular: true, itemParams: false, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false, designWallOpenings: false, wallThickness: false, wallTreatments: false, savedCameras: false, lightProfiles: false, lightLines: false });
    expect((await d.put(plain(d.roomId), {}).expect(200)).body.features).toEqual({ customFurniture: false, customStorage: false, modular: true, itemParams: false, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false, designWallOpenings: false, wallThickness: false, wallTreatments: false, savedCameras: false, lightProfiles: false, lightLines: false });
  });

  it.each(['stored', 'submitted'])('409 SCENE_CAPABILITY_REQUIRED without the header (%s composition), nothing written', async (which) => {
    flags.MODULAR_ENABLED = true;
    catalog = fixtureCatalog();
    const d = await fresh(which === 'stored' ? (roomId) => sofa(roomId) : undefined);
    const submitted = which === 'stored' ? plain(d.roomId) : sofa(d.roomId);
    for (const res of [await d.put(submitted, {}), await d.check(submitted, {})]) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['modular-v1'] } });
    }
    expect(await d.version()).toBe(1);
  });

  it('flag off: a new composition is 422 FEATURE_DISABLED {feature: modular-v1} on save and check, also with a catalogue', async () => {
    catalog = fixtureCatalog();
    const d = await fresh();
    for (const res of [await d.put(sofa(d.roomId)), await d.check(sofa(d.roomId))]) {
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'modular-v1' } });
    }
    expect(await d.version()).toBe(1);
  });

  it('flag on, empty provider (the 1a binding): a new composition is 422 COMPOSITION_SYSTEM_UNKNOWN on save (nothing written) and a BLOCK issue on check', async () => {
    flags.MODULAR_ENABLED = true;
    const d = await fresh();
    const res = await d.put(sofa(d.roomId)).expect(422);
    expect(res.body).toMatchObject({ code: 'COMPOSITION_SYSTEM_UNKNOWN', details: { compositionIds: ['c1'], itemIds: ['k0', 'k1'] } });
    expect(await d.version()).toBe(1);
    // Check returns the full validation (every issue, the cost) instead of refusing, for the configurator.
    const checked = await d.check(sofa(d.roomId)).expect(201);
    expect(checked.body.validation.ok).toBe(false);
    expect(checked.body.validation.issues).toContainEqual(expect.objectContaining({ code: 'COMPOSITION_SYSTEM_UNKNOWN', severity: 'BLOCK' }));
    expect(checked.body.cost).toBeDefined();
  });

  it('flag on, with a catalogue: a new composition saves and checks', async () => {
    flags.MODULAR_ENABLED = true;
    catalog = fixtureCatalog();
    const d = await fresh();
    await d.check(sofa(d.roomId)).expect(201);
    const res = await d.put(sofa(d.roomId)).expect(200);
    expect(res.body.scene.compositions).toEqual([comp()]);
    // Armless ends stay open: the system's `openEnd: WARN` rule only warns.
    expect(res.body.validation.issues.filter((i: { code: string }) => i.code.startsWith('COMPOSITION_')).map((i: { code: string; severity: string }) => `${i.code}:${i.severity}`))
      .toEqual(['COMPOSITION_OPEN_END:WARNING']);
  });

  it('flag off, empty provider: an unchanged stored composition saves and checks (COMPOSITION_SYSTEM_UNKNOWN only warns)', async () => {
    const d = await fresh((roomId) => sofa(roomId));
    const res = await d.put(sofa(d.roomId)).expect(200);
    expect(res.body.validation.issues).toContainEqual(expect.objectContaining({ code: 'COMPOSITION_SYSTEM_UNKNOWN', severity: 'WARNING' }));
    await d.check(sofa(d.roomId)).expect(201);
    // Adding an ordinary item next to it is no composition change either.
    const more = sofa(d.roomId);
    more.items.push(item('lamp', 6, 1));
    await d.put(more, MOD, res.body.version).expect(200);
  });

  it('flag off: a transform-only group move saves with a catalogue (no change); with the empty provider it is refused', async () => {
    catalog = fixtureCatalog();
    const d = await fresh((roomId) => sofa(roomId));
    const res = await d.put(sofa(d.roomId, 1)).expect(200);
    expect(res.body.scene.compositions[0].position).toEqual({ x: 4, z: 3 });
    await d.check(sofa(d.roomId, 1)).expect(201);
    // Engine review M1: with no system loaded nothing can be laid out, so a moved group is 422, never a flag matter.
    catalog = new Map();
    const e = await fresh((roomId) => sofa(roomId));
    expect((await e.put(sofa(e.roomId, 1)).expect(422)).body.code).toBe('COMPOSITION_SYSTEM_UNKNOWN');
  });

  it('flag off: Kanepeyi sil (record and members removed) and Dağıt (record and compositionId dropped) save and check', async () => {
    catalog = fixtureCatalog();
    const removed = await fresh((roomId) => sofa(roomId));
    const gone = SceneDocumentSchema.parse({ ...plain(removed.roomId) });
    const res = await removed.put(gone).expect(200);
    expect(res.body.scene.compositions ?? []).toEqual([]);
    await removed.check(gone).expect(201);

    const ungrouped = await fresh((roomId) => sofa(roomId));
    const loose = sofa(ungrouped.roomId);
    delete loose.compositions;
    loose.items = loose.items.map(({ compositionId: _c, ...rest }) => rest);
    const out = await ungrouped.put(loose).expect(200);
    expect(out.body.scene.compositions ?? []).toEqual([]);
    expect(out.body.scene.items.map((i: PlacedItem) => i.compositionId)).toEqual([undefined, undefined, undefined]);
    await ungrouped.check(loose).expect(201);
    // Adding or changing composition content stays gated: re-grouping the loose members is refused.
    const again = await ungrouped.put(sofa(ungrouped.roomId), MOD, out.body.version).expect(422);
    expect(again.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'modular-v1' } });
  });

  it('flag off: removing one member or re-pointing a member product is FEATURE_DISABLED (content change); removing the whole group saves', async () => {
    catalog = fixtureCatalog();
    const d = await fresh((roomId) => sofa(roomId));
    const fewer = sofa(d.roomId);
    fewer.items = fewer.items.filter((i) => i.id !== 'k1');
    fewer.compositions = [{ ...comp(), modules: [comp().modules[0]!] }];
    const repointed = sofa(d.roomId, 0, { k0: { productId: randomUUID() } });
    for (const scene of [fewer, repointed]) {
      for (const res of [await d.put(scene), await d.check(scene)]) {
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'modular-v1' } });
      }
    }
    expect(await d.version()).toBe(1);
    await d.put(plain(d.roomId)).expect(200);
  });

  it('flag on: a member moved out of its layout is 422 COMPOSITION_LAYOUT_MISMATCH', async () => {
    flags.MODULAR_ENABLED = true;
    catalog = fixtureCatalog();
    const d = await fresh((roomId) => sofa(roomId));
    const moved = sofa(d.roomId);
    moved.items[1]!.position.z += 1;
    const res = await d.put(moved).expect(422);
    expect(res.body).toMatchObject({ code: 'COMPOSITION_LAYOUT_MISMATCH', details: { compositionIds: ['c1'], itemIds: ['k1'] } });
    const checked = await d.check(moved).expect(201);
    expect(checked.body.validation.issues).toContainEqual(expect.objectContaining({ code: 'COMPOSITION_LAYOUT_MISMATCH', severity: 'BLOCK', itemIds: ['k1'] }));
  });

  it('copy invite: a composition is 422 FEATURE_DISABLED {feature: modular-v1} with the flag off and copies with it on', async () => {
    const d = await fresh((roomId) => sofa(roomId));
    const off = await copy(d);
    expect(off.status).toBe(422);
    expect(off.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'modular-v1' } });
    // The modular flag does not open custom furniture, nor the reverse: each capability has its own check.
    flags.CUSTOM_FURNITURE_ENABLED = true;
    expect((await copy(d)).status).toBe(422);
    flags.CUSTOM_FURNITURE_ENABLED = false;
    flags.MODULAR_ENABLED = true;
    const on = await copy(d);
    expect(on.status).toBe(201);
    const copied = await t.prisma.design.findUniqueOrThrow({ where: { id: on.body.designId } });
    expect(SceneDocumentSchema.parse(copied.scene).compositions).toEqual([comp()]);
  });

  it('copy invite: CV3 content needs CUSTOM_FURNITURE_ENABLED only ({feature: custom-furniture-v1})', async () => {
    const config = { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} };
    const d = await fresh((roomId) => SceneDocumentSchema.parse({
      ...emptyScene(roomId),
      items: [item('m0', 0.3, 0.3, { config, runId: 'r1', runOffset: 0 })],
      kitchenRuns: [{ id: 'r1', kind: 'BASE', wall: { wallId: 'w0' }, fixedEnd: 'START', inset: 0 }],
    }));
    flags.MODULAR_ENABLED = true;
    const off = await copy(d);
    expect(off.status).toBe(422);
    expect(off.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'custom-furniture-v1' } });
    flags.CUSTOM_FURNITURE_ENABLED = true;
    expect((await copy(d)).status).toBe(201);
  });

  it('the public share reports features.modular and strips a composition whose system is not ACTIVE or that lost a member', async () => {
    flags.MODULAR_ENABLED = true;
    const whole = await fresh((roomId) => sofa(roomId));
    const share = async (d: { id: string; token: string }) => {
      const created = await t.http().post(`${path}/designs/${d.id}/shares`).set(bearer(d.token)).send({}).expect(201);
      return (await t.http().get(`${path}/public/shares/${created.body.token}`).expect(200)).body;
    };
    // MOD-1b §6.1: the fixture system is not an ACTIVE row of modular_systems, so even a fully published composition is
    // dropped and its members stay as plain items (the ACTIVE case is in modular-systems.e2e.ts).
    const kept = await share(whole);
    expect(kept.features).toEqual({ customFurniture: false, customStorage: false, modular: true, itemParams: false, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false });
    expect(kept.design.scene.compositions ?? []).toEqual([]);
    expect(kept.design.scene.items.map((i: PlacedItem) => i.compositionId)).toEqual([undefined, undefined, undefined]);
    expect(SceneDocumentSchema.safeParse(kept.design.scene).success).toBe(true);

    const gone = await fresh((roomId) => sofa(roomId, 0, { k1: { productId: randomUUID() } }));
    const body = await share(gone);
    expect(body.design.scene.items.map((i: PlacedItem) => i.id)).toEqual(['k0', 'chair']);
    expect(body.design.scene.items[0].compositionId).toBeUndefined();
    expect(body.design.scene.compositions ?? []).toEqual([]);
    expect(SceneDocumentSchema.safeParse(body.design.scene).success).toBe(true);
  });
});
