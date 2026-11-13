import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, SceneDocumentSchema, type Baseboard, type SceneDocument } from '@keyif/scene-schema';
import { AppConfigService } from '../src/config/app-config.service';
import { type Prisma } from '../src/generated/prisma/client';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';

// Each case registers a throw-away user; the registration throttle (5/min) is not what this suite tests.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * CV2-25a1 against a real database: the `skirting-v1` capability guard (409), the `SKIRTING_ENABLED` rule (new or changed
 * skirting content is 422 FEATURE_DISABLED, unchanged stored content and every removal-only edit are accepted),
 * `features.skirting`, the schema limits and the copy-invite refusal. The stored scene is written straight into the database
 * (as the guard suites do); the flag is switched per test on the app's own config instance.
 */
describe('CV2-25a1 skirting flag, capability guard and copy refusal', () => {
  let t: TestApp;
  const users: string[] = [];
  const path = '/api/v1';
  const KEY = { 'X-Scene-Capabilities': 'skirting-v1' };
  const flags = { SKIRTING_ENABLED: false };
  const legacy: Baseboard = { key: 'wall/paint-white', height: 0.1 };
  const override = { wallIndex: 0, at: [0, 0] as [number, number], enabled: false };
  const rich: Baseboard = { ...legacy, profile: 'chamfered', matchFloor: true, wallOverrides: [override] };

  const sceneOf = (roomId: string, baseboard?: Baseboard): SceneDocument =>
    SceneDocumentSchema.parse({ ...emptyScene(roomId), ...(baseboard ? { baseboard } : {}) });

  /** A new free user with one 8 x 8 room and one design whose stored scene is `stored` (written directly). */
  const fresh = async (stored?: (roomId: string) => SceneDocument) => {
    const user = await registerUser(t);
    users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } })).id);
    const token = user.accessToken;
    const roomId = (await t.http().post(`${path}/rooms/rect`).set(bearer(token)).send({ name: 'Salon', width: 8, depth: 8, ceilingHeight: 2.7 }).expect(201)).body.id as string;
    const id = (await t.http().post(`${path}/designs`).set(bearer(token)).send({ roomId, name: 'SK' }).expect(201)).body.id as string;
    if (stored) {
      const scene = stored(roomId);
      await t.prisma.design.update({ where: { id }, data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: scene.items.length } });
    }
    const put = (scene: unknown, headers: Record<string, string> = KEY, baseVersion = 1) =>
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
    flags.SKIRTING_ENABLED = false;
  });
  afterAll(async () => {
    if (!t) return;
    await t.prisma.user.deleteMany({ where: { id: { in: users } } });
    await t.close();
  });

  it('GET and save report features.skirting from SKIRTING_ENABLED (false by default)', async () => {
    const d = await fresh();
    expect((await t.http().get(`${path}/designs/${d.id}`).set(bearer(d.token)).expect(200)).body.features.skirting).toBe(false);
    flags.SKIRTING_ENABLED = true;
    expect((await t.http().get(`${path}/designs/${d.id}`).set(bearer(d.token)).expect(200)).body.features.skirting).toBe(true);
    expect((await d.put(sceneOf(d.roomId, legacy), {}).expect(200)).body.features.skirting).toBe(true);
  });

  it('a legacy baseboard needs no key and saves with the flag off', async () => {
    const d = await fresh((roomId) => sceneOf(roomId, legacy));
    await d.put(sceneOf(d.roomId, { ...legacy, height: 0.12 }), {}).expect(200);
  });

  it.each(['stored', 'submitted'])('409 SCENE_CAPABILITY_REQUIRED without the key (%s skirting content), nothing written', async (which) => {
    flags.SKIRTING_ENABLED = true;
    const d = await fresh(which === 'stored' ? (roomId) => sceneOf(roomId, rich) : undefined);
    const submitted = which === 'stored' ? sceneOf(d.roomId, legacy) : sceneOf(d.roomId, rich);
    for (const res of [await d.put(submitted, {}), await d.check(submitted, {})]) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['skirting-v1'] } });
    }
    expect(await d.version()).toBe(1);
  });

  it('flag off: a new profile, matchFloor, a new or changed override are 422 with the flag; nothing written', async () => {
    const cases: [string, ((roomId: string) => SceneDocument) | undefined, Baseboard][] = [
      ['profile on legacy', (roomId) => sceneOf(roomId, legacy), { ...legacy, profile: 'bullnose' }],
      ['matchFloor on no baseboard', undefined, { ...legacy, matchFloor: true }],
      ['new override', (roomId) => sceneOf(roomId, rich), { ...rich, wallOverrides: [override, { wallIndex: 1, at: [8, 0], enabled: true }] }],
      ['changed override', (roomId) => sceneOf(roomId, rich), { ...rich, wallOverrides: [{ ...override, enabled: true }] }],
    ];
    for (const [label, stored, submitted] of cases) {
      const d = await fresh(stored);
      for (const res of [await d.put(sceneOf(d.roomId, submitted)), await d.check(sceneOf(d.roomId, submitted))]) {
        expect(res.status, label).toBe(422);
        expect(res.body, label).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'skirting-v1', flag: 'SKIRTING_ENABLED' } });
      }
      expect(await d.version(), label).toBe(1);
    }
  });

  it('flag off: unchanged stored content and every removal-only edit save and check', async () => {
    const edits: [string, Baseboard | undefined][] = [
      ['unchanged', rich],
      ['new height', { ...rich, height: 0.12 }],
      ['dropped profile', { ...legacy, matchFloor: true, wallOverrides: [override] }],
      ['dropped overrides', { ...legacy, profile: 'chamfered', matchFloor: true }],
      ['legacy again', legacy],
      ['no baseboard', undefined],
    ];
    for (const [label, edit] of edits) {
      const d = await fresh((roomId) => sceneOf(roomId, rich));
      await d.check(sceneOf(d.roomId, edit)).expect(201);
      await d.put(sceneOf(d.roomId, edit)).expect(200);
      expect(await d.version(), label).toBe(2);
    }
  });

  it('flag on: new content saves with the key; a stored skirting design still loads with the flag off', async () => {
    flags.SKIRTING_ENABLED = true;
    const d = await fresh();
    const res = await d.put(sceneOf(d.roomId, rich)).expect(200);
    expect(res.body.scene.baseboard).toEqual(rich);
    flags.SKIRTING_ENABLED = false;
    const read = await t.http().get(`${path}/designs/${d.id}`).set(bearer(d.token)).expect(200);
    expect(read.body.scene.baseboard).toEqual(rich);
    expect(read.body.features.skirting).toBe(false);
  });

  it('an unknown profile id saves (WARNING only); a malformed id, 257 overrides and duplicate walls are 400 SCENE_INVALID', async () => {
    flags.SKIRTING_ENABLED = true;
    const d = await fresh();
    const check = (baseboard: unknown) => d.check({ ...emptyScene(d.roomId), baseboard });
    expect((await check({ ...legacy, profile: 'ogee' })).status).toBe(201);
    const many = Array.from({ length: 257 }, (_, i) => ({ wallIndex: i, at: [i, 0], enabled: false }));
    for (const bad of [{ ...legacy, profile: 'Ogee!' }, { ...legacy, wallOverrides: many }, { ...legacy, wallOverrides: [override, override] }]) {
      const res = await check(bad);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('SCENE_INVALID');
    }
  });

  it('copy invite: a design with skirting content is refused with the flag off (422 FEATURE_DISABLED) and copies with it on', async () => {
    const owner = await fresh((roomId) => sceneOf(roomId, rich));
    const accept = async () => {
      const invite = await t.http().post(`${path}/designs/${owner.id}/copy-invites`).set(bearer(owner.token)).expect(201);
      const other = await registerUser(t);
      users.push((await t.prisma.user.findUniqueOrThrow({ where: { email: other.email } })).id);
      return t.http().post(`${path}/copy-invites/${invite.body.code}/accept`).set(bearer(other.accessToken));
    };
    const refused = await accept();
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'skirting-v1' } });
    flags.SKIRTING_ENABLED = true;
    expect((await accept()).status).toBeLessThan(300);
  });
});
