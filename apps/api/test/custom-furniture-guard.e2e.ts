import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DESIGN_BODY_LIMIT, emptyScene, SceneDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { type Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

/**
 * CV3-01a Parts D and E, §9 and the public-share filter against a real database, with CUSTOM_FURNITURE_ENABLED at its
 * default (off). CV3 content is written straight into the stored scene, as no client can create it yet. Each case uses
 * a fresh free-plan user (one room, one design, 15 placements).
 */
describe('CV3-01a scene-capability guard and custom-furniture flag', () => {
  let t: TestApp;
  let productId: string;
  const users: string[] = [];
  const path = '/api/v1';
  const CV3 = { 'X-Scene-Capabilities': 'custom-furniture-v1' };
  const config = { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} };
  // CV3-03 (ADR-03-1): runs are measured from a wall end by the room's stable wall ids; members carry `runOffset`.
  const run = { id: 'r1', kind: 'BASE' as const, wall: { wallId: 'w0' }, fixedEnd: 'START' as const, inset: 0 };
  const wallIds = new Map<string, string[]>();
  const runOn = (roomId: string, id: string, wall: number) => ({ ...run, id, wall: { wallId: wallIds.get(roomId)?.[wall] ?? `w${wall}` } });
  const item = (id: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
    id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR',
    origin: 'MANUAL', ...extra,
  });
  const plain = (roomId: string) => SceneDocumentSchema.parse({ ...emptyScene(roomId), items: [item('sofa', 4, 4)] });
  /** Up to 13 modules on wall 0 (run r1), the rest on wall 2 (run r2), side by side. */
  const kitchen = (roomId: string, modules = 2): SceneDocument =>
    SceneDocumentSchema.parse({
      ...emptyScene(roomId),
      items: Array.from({ length: modules }, (_, i) =>
        item(`m${i}`, 0.5 + (i % 10) * 0.6, 1 + Math.floor(i / 10), { config, runId: i < 13 ? 'r1' : 'r2', runOffset: (i < 13 ? i : i - 13) * 0.6, rotationY: i < 13 ? 0 : Math.PI })),
      kitchenRuns: modules > 13 ? [runOn(roomId, 'r1', 0), runOn(roomId, 'r2', 2)] : [runOn(roomId, 'r1', 0)],
    });

  /** A new free user with one room and one design whose stored scene is `stored` (written directly). */
  const fresh = async (stored?: (roomId: string) => SceneDocument) => {
    const user = await registerUser(t);
    users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id);
    const token = user.accessToken;
    const roomId = (await t.http().post(`${path}/rooms/rect`).set(bearer(token)).send({ name: 'Mutfak', width: 8, depth: 8, ceilingHeight: 2.7 }).expect(201)).body.id as string;
    const roomDoc = (await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document as { walls?: { id: string }[] };
    wallIds.set(roomId, (roomDoc.walls ?? []).map((w) => w.id));
    const id = (await t.http().post(`${path}/designs`).set(bearer(token)).send({ roomId, name: 'CV3' }).expect(201)).body.id as string;
    if (stored) {
      const scene = stored(roomId);
      await t.prisma.design.update({ where: { id }, data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: scene.items.length } });
    }
    const put = (scene: SceneDocument, headers: Record<string, string> = {}, baseVersion = 1) =>
      t.http().put(`${path}/designs/${id}`).set(bearer(token)).set(headers).send({ scene, baseVersion });
    const check = (scene: unknown, headers: Record<string, string> = {}) =>
      t.http().post(`${path}/designs/${id}/check`).set(bearer(token)).set(headers).send({ scene });
    const version = async () => (await t.prisma.design.findUniqueOrThrow({ where: { id } })).version;
    return { id, roomId, token, put, check, version };
  };

  beforeAll(async () => {
    t = await createTestApp();
    productId = (await t.prisma.product.findFirstOrThrow({
      where: {
        status: 'ACTIVE', deletedAt: null, takenDownAt: null, isBundle: false, kind: 'OBJECT', anchorType: 'FLOOR',
        vendor: { status: 'APPROVED' }, width: { lte: 1 }, depth: { lte: 1 }, height: { lte: 2 },
      },
    })).id;
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.close();
  });

  it('GET reports features.customFurniture (and MOD-1a features.modular) = false by default', async () => {
    const d = await fresh();
    const res = await t.http().get(`${path}/designs/${d.id}`).set(bearer(d.token)).expect(200);
    expect(res.body.features).toEqual({ customFurniture: false, customStorage: false, modular: false, itemParams: false, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false, designWallOpenings: false, wallThickness: false, wallTreatments: false, savedCameras: false, lightProfiles: true, lightLines: false });
  });

  it('an ordinary scene saves and checks without the header (old clients)', async () => {
    const d = await fresh();
    await d.put(plain(d.roomId)).expect(200);
    await d.check(plain(d.roomId)).expect(201);
  });

  it.each(['stored', 'submitted', 'both'])('409 SCENE_CAPABILITY_REQUIRED without the header (%s), nothing written', async (which) => {
    const d = await fresh(which === 'submitted' ? undefined : (roomId) => kitchen(roomId));
    const submitted = which === 'stored' ? plain(d.roomId) : kitchen(d.roomId);
    const before = await d.version();
    for (const res of [await d.put(submitted), await d.check(submitted)]) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['custom-furniture-v1'] } });
    }
    expect(await d.version()).toBe(before);
  });

  it('flag off: new CV3 content is 422 FEATURE_DISABLED', async () => {
    const d = await fresh();
    expect((await d.put(kitchen(d.roomId), CV3).expect(422)).body.code).toBe('FEATURE_DISABLED');
    expect((await d.check(kitchen(d.roomId), CV3).expect(422)).body.code).toBe('FEATURE_DISABLED');
    expect(await d.version()).toBe(1);
  });

  it('flag off: unchanged stored CV3 content stays saveable; a changed config is refused', async () => {
    const d = await fresh((roomId) => kitchen(roomId));
    const moved = kitchen(d.roomId);
    moved.items[0]!.position.z = 2;
    const saved = await d.put(moved, CV3).expect(200);
    expect(saved.body.scene.kitchenRuns).toEqual([runOn(d.roomId, 'r1', 0)]);
    expect(saved.body.scene.items[0].runOffset).toBe(0);
    expect(saved.body.scene.items[0].config).toEqual(config);
    await d.check(moved, CV3).expect(201);
    const widened = kitchen(d.roomId);
    widened.items[0]!.config = { ...config, width: 0.9 };
    expect((await d.put(widened, CV3, saved.body.version).expect(422)).body.code).toBe('FEATURE_DISABLED');
  });

  it('flag off: deleting the last module of a linked run saves (CV3-03c review M1: the partner corner prune is no change)', async () => {
    const linked = (roomId: string) =>
      SceneDocumentSchema.parse({
        ...emptyScene(roomId),
        items: [
          item('a0', 0.3, 0.3, { config, runId: 'ra', runOffset: 0 }), item('a1', 0.9, 0.3, { config, runId: 'ra', runOffset: 0.6 }),
          item('b0', 7.7, 0.9, { config, runId: 'rb', runOffset: 0.6, rotationY: -Math.PI / 2 }),
        ],
        kitchenRuns: [{ ...runOn(roomId, 'ra', 0), corners: { end: 'rb' } }, { ...runOn(roomId, 'rb', 1), corners: { start: 'ra' } }],
      });
    const d = await fresh(linked);
    const stored = linked(d.roomId);
    // What the editor sends after deleting b0: run rb is gone and ra lost its `corners.end`.
    const deleted = SceneDocumentSchema.parse({
      ...stored,
      items: stored.items.filter((i) => i.id !== 'b0'),
      kitchenRuns: [runOn(d.roomId, 'ra', 0)],
    });
    const before = await d.version();
    const res = await d.put(deleted, CV3, before);
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    expect(res.body.scene.kitchenRuns).toEqual([runOn(d.roomId, 'ra', 0)]);
    // Unlinking two runs that both stay is still new content: refused with the flag off.
    const d2 = await fresh(linked);
    const unlinked = SceneDocumentSchema.parse({ ...linked(d2.roomId), kitchenRuns: [runOn(d2.roomId, 'ra', 0), { ...runOn(d2.roomId, 'rb', 1), corners: { start: 'ra' } }] });
    expect((await d2.put(unlinked, CV3).expect(422)).body.code).toBe('FEATURE_DISABLED');
  });

  it('check parses safely: an invalid scene is 400 SCENE_INVALID', async () => {
    const d = await fresh();
    const res = await d.check({ ...emptyScene(d.roomId), kitchenRuns: [{ ...run, inset: -1 }] }).expect(400);
    expect(res.body.code).toBe('SCENE_INVALID');
    // The 01a run shape (start/end) has no reader any more (CV3-03 m1).
    const legacy = await d.check({ ...emptyScene(d.roomId), kitchenRuns: [{ ...run, start: 0, end: 2 }] }).expect(400);
    expect(legacy.body.code).toBe('SCENE_INVALID');
  });

  it('§9: a kitchen run counts as one placement on the free plan (15)', async () => {
    // 20 modules, a slotted appliance and 3 ordinary items: 4 placements, not 24.
    const scene = (roomId: string) => {
      const s = kitchen(roomId, 20);
      s.items.push(item('oven', 0.5, 1, { slot: { hostItemId: 'm0', key: 'oven' } }));
      for (const x of [3, 4.5, 6]) s.items.push(item(`chair${x}`, x, 6));
      return s;
    };
    const d = await fresh(scene);
    const res = await d.put(scene(d.roomId), CV3).expect(200);
    expect(res.body.itemCount).toBe(24);
    // Review m1: both runs are attached and fit their walls, not merely softened by the stored-scene baseline. (The
    // modules are ordinary products here, so the template rule RUN_MODULE_NOT_TEMPLATE is the stored warning.)
    const geometric = /^(RUN_DETACHED|RUN_OVERFLOW|RUN_SPAN_OVERLAP|RUN_OPENING_CONFLICT|RUN_STACK_CONFLICT|CORNER_)/;
    expect(res.body.validation.issues.filter((i: { code: string }) => geometric.test(i.code))).toEqual([]);
  });

  it('design save and check take bodies up to 256 kB; other routes keep 100 kB; oversize is a JSON 413', async () => {
    const d = await fresh();
    // ~148 kB: over the 100 kB default, refused only by the 400-item cap, so the body was parsed.
    const big = { ...emptyScene(d.roomId), items: Array.from({ length: 700 }, (_, i) => item(`big-${i}`.padEnd(36, 'x'), 4, 4)) };
    const bytes = Buffer.byteLength(JSON.stringify({ scene: big, baseVersion: 1 }));
    expect(bytes).toBeGreaterThan(130 * 1024);
    expect(bytes).toBeLessThan(256 * 1024);
    expect((await d.put(big).expect(422)).body.code).toBe('SCENE_ITEM_LIMIT');
    expect((await d.check(big).expect(422)).body.code).toBe('SCENE_ITEM_LIMIT');
    // Just under the limit is read, just over it is not; and 150 kB on routes outside it (rename, duplicate).
    const padded = (size: number) => ({ ...big, pad: 'x'.repeat(size - Buffer.byteLength(JSON.stringify({ scene: { ...big, pad: '' }, baseVersion: 1 }))) });
    expect((await d.put(padded(DESIGN_BODY_LIMIT)).expect(422)).body.code).toBe('SCENE_ITEM_LIMIT');
    const tooLarge = await d.put(padded(DESIGN_BODY_LIMIT + 1)).expect(413);
    expect(tooLarge.body).toEqual({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' });
    expect((await t.http().patch(`${path}/designs/${d.id}`).set(bearer(d.token)).send({ name: 'x', pad: 'y'.repeat(150 * 1024) }).expect(413)).body.code).toBe('PAYLOAD_TOO_LARGE');
    expect((await t.http().post(`${path}/designs/${d.id}/duplicate`).set(bearer(d.token)).send({ pad: 'y'.repeat(150 * 1024) }).expect(413)).body.code).toBe('PAYLOAD_TOO_LARGE');
    // Small bodies still parse everywhere (JSON and form encoding).
    expect((await t.http().patch(`${path}/designs/${d.id}`).set(bearer(d.token)).send({ name: 'Renamed' }).expect(200)).body.name).toBe('Renamed');
    expect((await t.http().patch(`${path}/designs/${d.id}`).set(bearer(d.token)).type('form').send('name=Formed').expect(200)).body.name).toBe('Formed');
  });

  it('two saves from one base version: one lands, the other is 409 VERSION_CONFLICT', async () => {
    const d = await fresh();
    const [a, b] = await Promise.all([d.put(plain(d.roomId)), d.put(plain(d.roomId))]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409)!.body.code).toBe('VERSION_CONFLICT');
    expect(await d.version()).toBe(2);
  });

  it('flag off: a copy invite of a design with CV3 content is refused with 422 FEATURE_DISABLED', async () => {
    const d = await fresh((roomId) => kitchen(roomId));
    const invite = await t.http().post(`${path}/designs/${d.id}/copy-invites`).set(bearer(d.token)).expect(201);
    const other = await registerUser(t);
    users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: other.email } })).id);
    const res = await t.http().post(`${path}/copy-invites/${invite.body.code}/accept`).set(bearer(other.accessToken)).expect(422);
    expect(res.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'custom-furniture-v1' } });
    expect(await t.prisma.design.count({ where: { user: { email: other.email } } })).toBe(0);
  });

  it('the public share drops unpublished modules with their slot guests and emptied runs', async () => {
    const d = await fresh((roomId) => SceneDocumentSchema.parse({
      ...emptyScene(roomId),
      items: [
        item('gone', 1, 1, { productId: randomUUID(), config, runId: 'r2', runOffset: 0 }),
        item('oven', 1, 1, { slot: { hostItemId: 'gone', key: 'oven' } }),
        item('kept', 3, 1, { config, runId: 'r1', runOffset: 0 }),
        item('sofa', 5, 5),
      ],
      // CV3-03: the dropped run's reciprocal corner entry goes with it.
      kitchenRuns: [{ ...run, corners: { end: 'r2' } }, { ...run, id: 'r2', wall: { wallId: 'w1' }, corners: { start: 'r1' } }],
    }));
    const share = await t.http().post(`${path}/designs/${d.id}/shares`).set(bearer(d.token)).send({}).expect(201);
    const res = await t.http().get(`${path}/public/shares/${share.body.token}`).expect(200);
    expect(res.body.design.scene.items.map((i: PlacedItem) => i.id)).toEqual(['kept', 'sofa']);
    expect(res.body.design.scene.kitchenRuns).toEqual([run]);
    expect(SceneDocumentSchema.safeParse(res.body.design.scene).success).toBe(true);
  });
});
