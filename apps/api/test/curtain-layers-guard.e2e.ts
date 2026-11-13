import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, SceneDocumentSchema, type CurtainRail, type SceneDocument } from '@keyif/scene-schema';
import { AppConfigService } from '../src/config/app-config.service';
import { type Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// Each case registers a throw-away user; the registration throttle (5/min) is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * CV2-21 §3.1 (R3, option a) against a real database: the `curtain-layers-v1` capability guard (409), the
 * `CURTAIN_LAYERS_ENABLED` rule (new or changed layers are 422 FEATURE_DISABLED, unchanged stored layers and every
 * removal-only edit are accepted), `features.curtainLayers`, and the copy-invite refusal. The stored scene is written
 * straight into the database (as the guard suites do); the flag is switched per test on the app's own config instance.
 */
describe('CV2-21 curtain layers flag, capability guard and copy refusal', () => {
  let t: TestApp;
  const users: string[] = [];
  const path = '/api/v1';
  const KEY = { 'X-Scene-Capabilities': 'curtain-layers-v1' };
  const flags = { CURTAIN_LAYERS_ENABLED: false };

  const rail = (layers?: { itemId?: string; open?: number }[], extra: Partial<CurtainRail> = {}): CurtainRail => ({
    id: 'r1', wallIndex: 0, offset: 1, length: 1.5, height: 2.25, ...(layers ? { layers } : {}), ...extra,
  });
  const sceneOf = (roomId: string, ...rails: CurtainRail[]): SceneDocument =>
    SceneDocumentSchema.parse({ ...emptyScene(roomId), ...(rails.length ? { curtainRails: rails } : {}) });

  /** A new free user with one 8 x 8 room and one design whose stored scene is `stored` (written directly). */
  const fresh = async (stored?: (roomId: string) => SceneDocument) => {
    const user = await registerUser(t);
    users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id);
    const token = user.accessToken;
    const roomId = (await t.http().post(`${path}/rooms/rect`).set(bearer(token)).send({ name: 'Salon', width: 8, depth: 8, ceilingHeight: 2.7 }).expect(201)).body.id as string;
    const id = (await t.http().post(`${path}/designs`).set(bearer(token)).send({ roomId, name: 'CL' }).expect(201)).body.id as string;
    if (stored) {
      const scene = stored(roomId);
      await t.prisma.design.update({ where: { id }, data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: scene.items.length } });
    }
    const put = (scene: SceneDocument, headers: Record<string, string> = KEY, baseVersion = 1) =>
      t.http().put(`${path}/designs/${id}`).set(bearer(token)).set(headers).send({ scene, baseVersion });
    const check = (scene: unknown, headers: Record<string, string> = KEY) =>
      t.http().post(`${path}/designs/${id}/check`).set(bearer(token)).set(headers).send({ scene });
    const version = async () => (await t.prisma.design.findUniqueOrThrow({ where: { id } })).version;
    return { id, roomId, token, put, check, version };
  };

  beforeAll(async () => {
    t = await createTestApp();
    const config = t.app.get(AppConfigService);
    const get = config.get.bind(config);
    (config as { get: typeof config.get }).get = ((key) => (key in flags ? flags[key as keyof typeof flags] : get(key))) as typeof config.get;
  });
  beforeEach(() => {
    flags.CURTAIN_LAYERS_ENABLED = false;
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.close();
  });

  it('GET and save report features.curtainLayers from CURTAIN_LAYERS_ENABLED (false by default)', async () => {
    const d = await fresh();
    expect((await t.http().get(`${path}/designs/${d.id}`).set(bearer(d.token)).expect(200)).body.features.curtainLayers).toBe(false);
    flags.CURTAIN_LAYERS_ENABLED = true;
    expect((await t.http().get(`${path}/designs/${d.id}`).set(bearer(d.token)).expect(200)).body.features.curtainLayers).toBe(true);
    expect((await d.put(sceneOf(d.roomId, rail()), {}).expect(200)).body.features.curtainLayers).toBe(true);
  });

  it.each(['stored', 'submitted'])('409 SCENE_CAPABILITY_REQUIRED without the key (%s layers), nothing written', async (which) => {
    flags.CURTAIN_LAYERS_ENABLED = true;
    const d = await fresh(which === 'stored' ? (roomId) => sceneOf(roomId, rail([{}, {}])) : undefined);
    const submitted = which === 'stored' ? sceneOf(d.roomId, rail()) : sceneOf(d.roomId, rail([{}, {}]));
    for (const res of [await d.put(submitted, {}), await d.check(submitted, {})]) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['curtain-layers-v1'] } });
    }
    expect(await d.version()).toBe(1);
  });

  it('flag off: a new rail with layers, layers on a plain rail, a grown layers and a newly named slot are 422 with the flag; nothing written', async () => {
    const cases: [string, ((roomId: string) => SceneDocument) | undefined, (roomId: string) => SceneDocument][] = [
      ['new rail with layers', undefined, (roomId) => sceneOf(roomId, rail([{}]))],
      ['layers on a plain rail', (roomId) => sceneOf(roomId, rail()), (roomId) => sceneOf(roomId, rail([{}, {}]))],
      ['grown layers', (roomId) => sceneOf(roomId, rail([{ itemId: 'a' }, {}])), (roomId) => sceneOf(roomId, rail([{ itemId: 'a' }, {}, {}]))],
      ['newly named slot', (roomId) => sceneOf(roomId, rail([{ itemId: 'a' }, {}])), (roomId) => sceneOf(roomId, rail([{ itemId: 'a' }, { itemId: 'b' }]))],
      ['changed open', (roomId) => sceneOf(roomId, rail([{ itemId: 'a' }])), (roomId) => sceneOf(roomId, rail([{ itemId: 'a', open: 0.5 }]))],
    ];
    for (const [label, stored, submitted] of cases) {
      const d = await fresh(stored);
      for (const res of [await d.put(submitted(d.roomId)), await d.check(submitted(d.roomId))]) {
        expect(res.status, label).toBe(422);
        expect(res.body, label).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'curtain-layers-v1', flag: 'CURTAIN_LAYERS_ENABLED' } });
      }
      expect(await d.version(), label).toBe(1);
    }
  });

  it('flag off: unchanged stored layers and every removal-only edit save and check (clear a slot, drop a slot, drop layers, drop the rail)', async () => {
    const stored = (roomId: string) => sceneOf(roomId, rail([{ itemId: 'a' }, { itemId: 'b' }]));
    const edits: [string, (roomId: string) => SceneDocument][] = [
      ['unchanged', stored],
      ['moved rail', (roomId) => sceneOf(roomId, rail([{ itemId: 'a' }, { itemId: 'b' }], { offset: 1.4 }))],
      ['cleared slot', (roomId) => sceneOf(roomId, rail([{ itemId: 'a' }, {}]))],
      ['dropped slot', (roomId) => sceneOf(roomId, rail([{ itemId: 'a' }]))],
      ['dropped layers', (roomId) => sceneOf(roomId, rail())],
      ['dropped rail', (roomId) => sceneOf(roomId)],
    ];
    for (const [label, edit] of edits) {
      const d = await fresh(stored);
      await d.check(edit(d.roomId)).expect(201);
      await d.put(edit(d.roomId)).expect(200);
      expect(await d.version(), label).toBe(2);
    }
  });

  it('flag on: new layers save with the key; a stored layered design still loads with the flag off', async () => {
    flags.CURTAIN_LAYERS_ENABLED = true;
    const d = await fresh();
    const res = await d.put(sceneOf(d.roomId, rail([{ itemId: 'a' }, {}]))).expect(200);
    expect(res.body.scene.curtainRails[0].layers).toEqual([{ itemId: 'a' }, {}]);
    flags.CURTAIN_LAYERS_ENABLED = false;
    const read = await t.http().get(`${path}/designs/${d.id}`).set(bearer(d.token)).expect(200);
    expect(read.body.scene.curtainRails[0].layers).toEqual([{ itemId: 'a' }, {}]);
    expect(read.body.features.curtainLayers).toBe(false);
  });

  it('a layers array of 0 or 4 and a duplicate id in one rail are 400 SCENE_INVALID', async () => {
    flags.CURTAIN_LAYERS_ENABLED = true;
    const d = await fresh();
    const bad = (layers: unknown[]) => ({ ...emptyScene(d.roomId), curtainRails: [{ ...rail(), layers }] });
    for (const layers of [[], [{}, {}, {}, {}], [{ itemId: 'a' }, { itemId: 'a' }]]) {
      const res = await t.http().post(`${path}/designs/${d.id}/check`).set(bearer(d.token)).set(KEY).send({ scene: bad(layers) });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('SCENE_INVALID');
    }
  });

  it('copy invite: a design with layers is refused with the flag off (422 FEATURE_DISABLED) and copies with it on', async () => {
    const owner = await fresh((roomId) => sceneOf(roomId, rail([{}, {}])));
    const accept = async () => {
      const invite = await t.http().post(`${path}/designs/${owner.id}/copy-invites`).set(bearer(owner.token)).expect(201);
      const other = await registerUser(t);
      users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: other.email } })).id);
      return t.http().post(`${path}/copy-invites/${invite.body.code}/accept`).set(bearer(other.accessToken));
    };
    const refused = await accept();
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'curtain-layers-v1' } });
    flags.CURTAIN_LAYERS_ENABLED = true;
    expect((await accept()).status).toBeLessThan(300);
  });
});
