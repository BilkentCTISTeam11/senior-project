import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type RoomDocument } from '@keyif/scene-schema';
import { tinyJpeg } from '../src/capture/object-crops.fixtures';
import { GeneratedModelsPurge } from '../src/capture/generated-models-purge';
import { ObjectCropsService } from '../src/capture/object-crops.service';
import { PrivateStorageService } from '../src/storage/private-storage.service';
import { StorageService } from '../src/storage/storage.service';
import { ConsentStateService } from '../src/users/consent-state.service';
import { CONSENT_POLICY, CONSENT_TEXTS, DEFAULT_CONSENT_POLICY } from '../src/users/consent';
import { ConsentEvidenceService } from '../src/users/consent-evidence.service';
import { TRAINING_PURGE_HOOK } from '../src/users/training-purge';
import { assertE2eTarget } from './helpers/e2e-guard';
import { assignPlan, bearer, createTestApp, registerUser, registerVendor, type TestApp } from './helpers/app';
import { ALL_PHOTO_CONSENTS, consentBody, type DetectorConsent, grantConsents } from './helpers/consents';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  // The suite exercises the enforced gates; the environment default (unset = false outside production) must not decide that.
  process.env.DETECTOR_CONSENT_ENFORCED = 'true';
});

/**
 * M9-3b (spec M9-3 §3.2, §4, §5.2, §11): the four optional detector consents. Grant and withdraw with the version and sha256 check,
 * `/me` requirements, the gates (model download, crop PUT, GEN photos), the DETECTOR-box tripwire, the purge on withdrawal through
 * the 3W functions, the TRAINING hook and the evidence rows. Local M9 DB and buckets only (node test/run-e2e-m9.cjs).
 */
let t: TestApp;
let assets: StorageService;
let priv: PrivateStorageService;
let crops: ObjectCropsService;
let evidence: ConsentEvidenceService;
const users: string[] = [];

const ME = '/api/v1/users/me';
const consentUrl = (type: string) => `${ME}/consents/${type}`;
const capture = (objects: unknown[] = []) => ({
  name: 'M9-3b consent',
  consent: true,
  consentVersion: 3,
  floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: objects,
});
const box = (source: 'DETECTOR' | 'MANUAL') => ({ category: 'seating.armchair', source, anchor: 'FLOOR', width: 0.8, depth: 0.8, height: 0.9, position: { x: 1, y: 0, z: 2 }, rotationY: 0, visible: true });

interface Account { id: string; token: string; email: string }
/** A test account: ROOM_DETECTOR flag and the premium plan (capture on). No consent yet. */
async function account(flag = true): Promise<Account> {
  const u = await registerUser(t);
  const row = await t.prisma.user.update({ where: { email: u.email }, data: flag ? { features: ['ROOM_DETECTOR'] } : {} });
  users.push(row.id);
  // S6 §4.9: a paid plan is admin-assigned (the self-serve route takes the free plan only).
  await assignPlan(t, u.accessToken, 'user_plus_monthly');
  return { id: row.id, token: u.accessToken, email: u.email };
}
/** A room with a MANUAL box (that gives the CAPTURE consent row too). */
async function room(a: Account): Promise<string> {
  return (await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(capture([box('MANUAL')])).expect(201)).body.id as string;
}
const put = (a: Account, roomId: string, path: string, expected: number) =>
  t.http().put(`/api/v1/capture/rooms/${roomId}/object-crops/${path}`).set(bearer(a.token)).set('content-type', 'image/jpeg').set('x-crop-azimuth-bin', '1').send(tinyJpeg()).expect(expected);
const me = async (a: Account) => (await t.http().get(ME).set(bearer(a.token)).expect(200)).body;
const rows = (a: Account, type?: string) => t.prisma.userConsent.findMany({ where: { userId: a.id, ...(type ? { type: type as never } : { type: { not: 'PRIVACY' } }) }, orderBy: { grantedAt: 'asc' } });
const active = async (a: Account) => (await rows(a)).filter((r) => r.withdrawnAt === null && r.type !== 'CAPTURE' && r.type !== 'PRIVACY').map((r) => r.type).sort();
const events = async (a: Account) => (await t.prisma.consentEvidence.findMany({ where: { userHash: evidence.userHash(a.id) } })).map((e) => `${e.event}:${e.type ?? ''}`).sort();
const cropCount = (a: Account) => t.prisma.roomObjectCrop.count({ where: { userId: a.id } });
const cropKinds = async (a: Account) => (await t.prisma.roomObjectCrop.findMany({ where: { userId: a.id }, select: { kind: true } })).map((r) => r.kind).sort();
const bucketCount = async (a: Account) => (await priv.list(`u/${a.id}/rooms/`)).length;

/** Puts a GLB under the room's prefix and points the first object at it (what `gen place` does). */
async function model(roomId: string): Promise<string> {
  const key = `gen/${roomId}/${randomUUID()}.glb`;
  await assets.put(key, Buffer.from('glTF-test'), 'model/gltf-binary');
  const doc = (await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document as unknown as RoomDocument;
  doc.capturedObjects[0] = { ...doc.capturedObjects[0]!, generatedModel: { key, source: 'SAM3D', fit: 'UNIFORM' } };
  await t.prisma.$executeRaw`UPDATE rooms SET document = ${JSON.stringify(doc)}::jsonb WHERE id = ${roomId}`;
  return key;
}
const hasModel = async (roomId: string) => ((await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document as unknown as RoomDocument).capturedObjects.some((o) => o.generatedModel);

/** A flagged account with all three photo consents, one room, a MATCH and a GEN crop and a generated model. */
async function loaded() {
  const a = await account();
  await grantConsents(t, a.token);
  const roomId = await room(a);
  const ref = randomUUID();
  await put(a, roomId, `${ref}/0`, 200);
  await put(a, roomId, `${ref}/gen/0`, 200);
  const glb = await model(roomId);
  return { a, roomId, ref, glb };
}

beforeAll(async () => {
  await assertE2eTarget(process.env, 'suite');
  t = await createTestApp();
  assets = t.app.get(StorageService);
  priv = t.app.get(PrivateStorageService);
  crops = t.app.get(ObjectCropsService);
  evidence = t.app.get(ConsentEvidenceService);
  expect(priv.enabled).toBe(true);
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  for (const id of users) await crops?.purgeObjectData(id);
  await t?.close();
});

describe('GET /users/me — consentRequirements', () => {
  it('lists the required version of all five types', async () => {
    const a = await account();
    expect((await me(a)).consentRequirements).toEqual({ CAPTURE: 2, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 });
  });
  it('lists the new consents with their version, after a grant and after a withdrawal', async () => {
    const a = await account();
    await grantConsents(t, a.token, ['DETECTOR']);
    const detector = async () => (await me(a)).consents.filter((c: { type: string }) => c.type === 'DETECTOR'); // registration also writes PRIVACY
    expect(await detector()).toEqual([expect.objectContaining({ type: 'DETECTOR', textVersion: 1, withdrawnAt: null })]);
    await t.http().post(`${consentUrl('DETECTOR')}/withdraw`).set(bearer(a.token)).expect(202);
    expect(await detector()).toEqual([expect.objectContaining({ type: 'DETECTOR', withdrawnAt: expect.any(String) })]);
  });
});

describe('POST /users/me/consents/:type — grant', () => {
  it.each(['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN', 'TRAINING'] as const)('%s: stores version, sha256, locale and client, writes one grant evidence row, and repeats are idempotent', async (type) => {
    const a = await account();
    await grantConsents(t, a.token, ALL_PHOTO_CONSENTS.slice(0, ALL_PHOTO_CONSENTS.indexOf(type as never)));
    const body = { ...consentBody(type), client: 'mobile' };
    const first = await t.http().post(consentUrl(type)).set(bearer(a.token)).send(body).expect(200);
    expect(first.body).toMatchObject({ type, textVersion: 1, created: true });
    const again = await t.http().post(consentUrl(type)).set(bearer(a.token)).send(body).expect(200);
    expect(again.body).toMatchObject({ type, textVersion: 1, created: false, grantedAt: first.body.grantedAt });
    expect(await rows(a, type)).toEqual([expect.objectContaining({ textVersion: 1, textSha256: body.textSha256, locale: 'tr', client: 'mobile', withdrawnAt: null })]);
    const grants = (await t.prisma.consentEvidence.findMany({ where: { userHash: evidence.userHash(a.id), event: 'grant', type } }));
    expect(grants).toEqual([expect.objectContaining({ version: 1, textSha256: body.textSha256, locale: 'tr' })]);
  });

  it('accepts the type in lower case, like the existing capture route', async () => {
    const a = await account();
    await t.http().post(consentUrl('detector')).set(bearer(a.token)).send(consentBody('DETECTOR')).expect(200);
    expect(await active(a)).toEqual(['DETECTOR']);
  });

  it('without the ROOM_DETECTOR flag: 403 DETECTOR_DISABLED for every type (TRAINING too), and nothing is written', async () => {
    const a = await account(false);
    for (const type of ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN', 'TRAINING'] as const) {
      expect((await t.http().post(consentUrl(type)).set(bearer(a.token)).send(consentBody(type)).expect(403)).body.code).toBe('DETECTOR_DISABLED');
    }
    expect(await rows(a)).toHaveLength(0);
    expect(await events(a)).toEqual([]);
  });

  it('refuses a vendor account and an unauthenticated call', async () => {
    const v = await registerVendor(t);
    await t.http().post(consentUrl('DETECTOR')).set(bearer(v.accessToken)).send(consentBody('DETECTOR')).expect(403);
    await t.http().post(consentUrl('DETECTOR')).send(consentBody('DETECTOR')).expect(401);
  });

  it('400 VALIDATION_FAILED: an unknown type, a wrong sha256, an unknown version, a locale without a text, a malformed body', async () => {
    const a = await account();
    const good = consentBody('DETECTOR');
    const bad = async (type: string, body: object) => (await t.http().post(consentUrl(type)).set(bearer(a.token)).send(body).expect(400)).body.code;
    expect(await bad('CAPTURE', good)).toBe('VALIDATION_FAILED');
    expect(await bad('NOPE', good)).toBe('VALIDATION_FAILED');
    expect(await bad('DETECTOR', { ...good, textSha256: 'a'.repeat(64) })).toBe('VALIDATION_FAILED'); // not the stored text
    expect(await bad('DETECTOR', { ...good, textSha256: consentBody('TRAINING').textSha256 })).toBe('VALIDATION_FAILED'); // another type's text
    expect(await bad('DETECTOR', { ...good, textVersion: 2 })).toBe('VALIDATION_FAILED');
    expect(await bad('DETECTOR', { ...good, locale: 'en' })).toBe('VALIDATION_FAILED'); // no English text exists yet
    expect(await bad('DETECTOR', { ...good, textSha256: 'XYZ' })).toBe('VALIDATION_FAILED');
    expect(await bad('DETECTOR', { ...good, textVersion: 0 })).toBe('VALIDATION_FAILED');
    expect(await bad('DETECTOR', { ...good, extra: true })).toBe('VALIDATION_FAILED');
    expect(await bad('DETECTOR', {})).toBe('VALIDATION_FAILED');
    expect(await rows(a)).toHaveLength(0);
  });

  it('409 CONSENT_PREREQUISITE: OBJECT_PHOTOS needs DETECTOR, OBJECT_PHOTOS_GEN needs OBJECT_PHOTOS; TRAINING needs neither', async () => {
    const a = await account();
    const photos = await t.http().post(consentUrl('OBJECT_PHOTOS')).set(bearer(a.token)).send(consentBody('OBJECT_PHOTOS')).expect(409);
    expect(photos.body).toMatchObject({ code: 'CONSENT_PREREQUISITE', details: { requires: 'DETECTOR' } });
    await t.http().post(consentUrl('OBJECT_PHOTOS_GEN')).set(bearer(a.token)).send(consentBody('OBJECT_PHOTOS_GEN')).expect(409);
    await grantConsents(t, a.token, ['TRAINING']);
    await t.http().post(consentUrl('OBJECT_PHOTOS')).set(bearer(a.token)).send(consentBody('OBJECT_PHOTOS')).expect(409); // TRAINING is not DETECTOR
    await grantConsents(t, a.token, ['DETECTOR', 'OBJECT_PHOTOS']);
    const gen = await t.http().post(consentUrl('OBJECT_PHOTOS_GEN')).set(bearer(a.token)).send(consentBody('OBJECT_PHOTOS_GEN')).expect(200);
    expect(gen.body.created).toBe(true);
  });

  it('a withdrawn consent can be granted again: a new row, a new grant evidence row, the old row stays as history', async () => {
    const a = await account();
    await grantConsents(t, a.token, ['DETECTOR']);
    await t.http().post(`${consentUrl('DETECTOR')}/withdraw`).set(bearer(a.token)).expect(202);
    await grantConsents(t, a.token, ['DETECTOR']);
    const all = await rows(a, 'DETECTOR');
    expect(all.map((r) => r.withdrawnAt !== null)).toEqual([true, false]);
    expect(await events(a)).toEqual(['grant:DETECTOR', 'grant:DETECTOR', 'purge_done:DETECTOR', 'purge_request:DETECTOR', 'withdraw:DETECTOR']);
  });

  it('concurrent grants of one type leave one active row and one evidence row', async () => {
    const a = await account();
    const body = consentBody('DETECTOR');
    const results = await Promise.all(Array.from({ length: 5 }, () => t.http().post(consentUrl('DETECTOR')).set(bearer(a.token)).send(body)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await rows(a, 'DETECTOR')).toHaveLength(1);
    expect(await events(a)).toEqual(['grant:DETECTOR']);
  });

  it('evidence rows carry no personal data: only the pseudonymous hash, type, version, text hash, locale and event', async () => {
    const a = await account();
    await grantConsents(t, a.token, ['DETECTOR']);
    const row = await t.prisma.consentEvidence.findFirstOrThrow({ where: { userHash: evidence.userHash(a.id) } });
    expect(Object.keys(row).sort()).toEqual(['at', 'event', 'id', 'keyId', 'locale', 'textSha256', 'type', 'userHash', 'version']);
    expect(JSON.stringify(row)).not.toContain(a.email);
    expect(JSON.stringify(row)).not.toContain(a.id);
  });
});

describe('re-consent rule: a material text change raises `required`', () => {
  it('an older active row stops counting, an outdated grant is CONSENT_OUTDATED, and the new version works', async () => {
    const policy = { required: { ...DEFAULT_CONSENT_POLICY.required, DETECTOR: 2 }, latest: { ...DEFAULT_CONSENT_POLICY.latest, DETECTOR: 2 } };
    const v2 = 'e'.repeat(64);
    const t2 = await createTestApp([
      { token: CONSENT_POLICY, useValue: policy },
      { token: CONSENT_TEXTS, useValue: { sha256: (type: string, version: number, locale: string) => (type === 'DETECTOR' && version === 2 && locale === 'tr' ? v2 : consentBody(type as DetectorConsent, version, locale as 'tr').textSha256) } },
    ]);
    try {
      const u = await registerUser(t2);
      const row = await t2.prisma.user.update({ where: { email: u.email }, data: { features: ['ROOM_DETECTOR'] } });
      users.push(row.id);
      await assignPlan(t2, u.accessToken, 'user_plus_monthly'); // S6 §4.9: paid plans are admin-assigned
      await t2.prisma.userConsent.createMany({ data: [{ userId: row.id, type: 'CAPTURE', textVersion: 3 }, { userId: row.id, type: 'DETECTOR', textVersion: 1 }] }); // granted under v1
      expect((await t2.http().get(ME).set(bearer(u.accessToken)).expect(200)).body.consentRequirements.DETECTOR).toBe(2);
      // The v1 row no longer counts: the gate asks again.
      expect((await t2.http().get('/api/v1/capture/detector-model').set(bearer(u.accessToken)).expect(403)).body).toMatchObject({ code: 'DETECTOR_CONSENT_REQUIRED', details: { requiredVersion: 2 } });
      // And a client that still shows v1 cannot grant it.
      expect((await t2.http().post(consentUrl('DETECTOR')).set(bearer(u.accessToken)).send(consentBody('DETECTOR')).expect(400)).body).toMatchObject({ code: 'CONSENT_OUTDATED', details: { requiredVersion: 2 } });
      const granted = await t2.http().post(consentUrl('DETECTOR')).set(bearer(u.accessToken)).send({ textVersion: 2, textSha256: v2, locale: 'tr' }).expect(200);
      expect(granted.body).toMatchObject({ textVersion: 2, created: true });
      const after = await t2.http().get('/api/v1/capture/detector-model').set(bearer(u.accessToken));
      expect(after.status === 200 || (after.status === 404 && after.body.code === 'DETECTOR_NONE')).toBe(true);
    } finally {
      await t2.close();
    }
  });
});

describe('gates', () => {
  it('model download: the flag 404 first, then 403 DETECTOR_CONSENT_REQUIRED, then open; re-read on every call', async () => {
    const off = await account(false);
    expect((await t.http().get('/api/v1/capture/detector-model').set(bearer(off.token)).expect(404)).body.code).toBe('DETECTOR_DISABLED');
    const a = await account();
    // No room and no CAPTURE row yet: the model download needs the flag, the plan and DETECTOR only (a fresh account must be able to fetch it).
    expect(await rows(a, 'CAPTURE')).toHaveLength(0);
    const denied = await t.http().get('/api/v1/capture/detector-model').set(bearer(a.token)).expect(403);
    expect(denied.body).toMatchObject({ code: 'DETECTOR_CONSENT_REQUIRED', details: { type: 'DETECTOR', requiredVersion: 1 } });
    await grantConsents(t, a.token, ['DETECTOR']);
    const open = await t.http().get('/api/v1/capture/detector-model').set(bearer(a.token));
    expect(open.status === 200 || (open.status === 404 && open.body.code === 'DETECTOR_NONE')).toBe(true);
    await t.http().post(`${consentUrl('DETECTOR')}/withdraw`).set(bearer(a.token)).expect(202);
    expect((await t.http().get('/api/v1/capture/detector-model').set(bearer(a.token)).expect(403)).body.code).toBe('DETECTOR_CONSENT_REQUIRED');
  });

  it('crop PUT, list and manifest need OBJECT_PHOTOS (403 CROPS_CONSENT_REQUIRED); delete stays open for the owner', async () => {
    const a = await account();
    const roomId = await room(a);
    const ref = randomUUID();
    await grantConsents(t, a.token, ['DETECTOR']);
    expect((await put(a, roomId, `${ref}/0`, 403)).body).toMatchObject({ code: 'CROPS_CONSENT_REQUIRED', details: { type: 'OBJECT_PHOTOS', requiredVersion: 1 } });
    await t.http().get(`/api/v1/capture/rooms/${roomId}/object-crops`).set(bearer(a.token)).expect(403);
    await t.http().put(`/api/v1/capture/rooms/${roomId}/object-crops/manifest`).set(bearer(a.token)).send({ objects: [] }).expect(403);
    expect(await cropCount(a)).toBe(0);
    await grantConsents(t, a.token, ['OBJECT_PHOTOS']);
    await put(a, roomId, `${ref}/0`, 200);
    await t.http().get(`/api/v1/capture/rooms/${roomId}/object-crops`).set(bearer(a.token)).expect(200);
    // Withdrawn: refused on the very next call, but the owner can still delete.
    await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202);
    await put(a, roomId, `${ref}/0`, 403);
    await t.http().delete(`/api/v1/capture/rooms/${roomId}/object-crops`).set(bearer(a.token)).expect(200);
  });

  it('a GEN photo needs OBJECT_PHOTOS_GEN as well (403 GEN_CONSENT_REQUIRED); a matching crop does not', async () => {
    const a = await account();
    await grantConsents(t, a.token, ['DETECTOR', 'OBJECT_PHOTOS']);
    const roomId = await room(a);
    const ref = randomUUID();
    expect((await put(a, roomId, `${ref}/gen/0`, 403)).body).toMatchObject({ code: 'GEN_CONSENT_REQUIRED', details: { type: 'OBJECT_PHOTOS_GEN' } });
    await put(a, roomId, `${ref}/0`, 200);
    await t.http().put(`/api/v1/capture/rooms/${roomId}/object-crops/manifest`).set(bearer(a.token)).send({ objects: [{ objectRef: ref, crops: [{ kind: 'GEN', index: 0, meta: {} }] }] }).expect(403);
    await grantConsents(t, a.token, ['OBJECT_PHOTOS_GEN']);
    await put(a, roomId, `${ref}/gen/0`, 200);
  });

  it('the whole chain is checked: OBJECT_PHOTOS_GEN under a withdrawn DETECTOR (rows edited behind the API) opens nothing', async () => {
    const { a, roomId } = await loaded();
    await t.prisma.userConsent.updateMany({ where: { userId: a.id, type: 'DETECTOR' }, data: { withdrawnAt: new Date() } });
    expect((await put(a, roomId, `${randomUUID()}/gen/0`, 403)).body.code).toBe('DETECTOR_CONSENT_REQUIRED');
    expect((await put(a, roomId, `${randomUUID()}/0`, 403)).body.code).toBe('DETECTOR_CONSENT_REQUIRED');
  });

  it('TRAINING gates nothing: an account without it uses every feature', async () => {
    const a = await account();
    await grantConsents(t, a.token); // no TRAINING
    const roomId = await room(a);
    await put(a, roomId, `${randomUUID()}/0`, 200);
    await put(a, roomId, `${randomUUID()}/gen/0`, 200);
    expect(await active(a)).toEqual(['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN']);
  });

  it('the flag gate is unchanged: no flag is a 404 before any consent is looked at', async () => {
    const a = await account(false);
    const roomId = await room(a);
    expect((await put(a, roomId, `${randomUUID()}/0`, 404)).body.code).toBe('CROPS_DISABLED');
  });
});

describe('tripwire: createCapture and DETECTOR boxes (strip, never fail the scan)', () => {
  const sources = async (id: string) => ((await t.prisma.room.findUniqueOrThrow({ where: { id } })).document as unknown as RoomDocument).capturedObjects.map((o) => o.source).sort();
  it('without the DETECTOR consent the DETECTOR boxes are dropped and counted, the room is saved (201) with the other boxes and the CAPTURE consent', async () => {
    const a = await account();
    const before = t.app.get(ConsentStateService).counts()['detector_boxes_stripped:DETECTOR'] ?? 0;
    const res = await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(capture([box('DETECTOR'), box('DETECTOR'), box('MANUAL')])).expect(201);
    expect(await sources(res.body.id)).toEqual(['MANUAL']);
    expect(t.app.get(ConsentStateService).counts()['detector_boxes_stripped:DETECTOR']).toBe(before + 2);
    expect(await rows(a, 'CAPTURE')).toHaveLength(1);
    // A body with only detector boxes is still a saved room.
    const only = await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(capture([box('DETECTOR')])).expect(201);
    expect(await sources(only.body.id)).toEqual([]);
  });
  it('with the consent every box is kept; after a withdrawal the boxes are dropped again; stored boxes stay (spec Q4)', async () => {
    const a = await account();
    await grantConsents(t, a.token, ['DETECTOR']);
    const kept = (await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(capture([box('DETECTOR')])).expect(201)).body.id as string;
    expect(await sources(kept)).toEqual(['DETECTOR']);
    await t.http().post(`${consentUrl('DETECTOR')}/withdraw`).set(bearer(a.token)).expect(202);
    expect(await sources(kept)).toEqual(['DETECTOR']);
    const after = (await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(capture([box('DETECTOR'), box('MANUAL')])).expect(201)).body.id as string;
    expect(await sources(after)).toEqual(['MANUAL']);
  });
});

describe('DETECTOR_CONSENT_ENFORCED=false (rollout safety): the gates log and allow; grant, withdraw, evidence and purge still work', () => {
  it('no gate refuses, the would-be refusals are counted, and nothing is stripped', async () => {
    vi.spyOn(ConsentStateService.prototype, 'enforced', 'get').mockReturnValue(false);
    const counts = () => t.app.get(ConsentStateService).counts();
    const a = await account(); // flagged, premium, no consent at all
    const roomId = await room(a);
    const before = { ...counts() };
    const model = await t.http().get('/api/v1/capture/detector-model').set(bearer(a.token));
    expect(model.status === 200 || (model.status === 404 && model.body.code === 'DETECTOR_NONE')).toBe(true);
    await put(a, roomId, `${randomUUID()}/0`, 200);
    await put(a, roomId, `${randomUUID()}/gen/0`, 200);
    await t.http().get(`/api/v1/capture/rooms/${roomId}/object-crops`).set(bearer(a.token)).expect(200);
    const kept = (await t.http().post('/api/v1/rooms/capture').set(bearer(a.token)).send(capture([box('DETECTOR')])).expect(201)).body.id as string;
    expect(((await t.prisma.room.findUniqueOrThrow({ where: { id: kept } })).document as unknown as RoomDocument).capturedObjects.map((o) => o.source)).toEqual(['DETECTOR']);
    expect(counts()['would_block:DETECTOR']).toBeGreaterThan(before['would_block:DETECTOR'] ?? 0);
    expect(counts()['would_block:OBJECT_PHOTOS']).toBeGreaterThan(before['would_block:OBJECT_PHOTOS'] ?? 0);
    expect(counts()['would_block:OBJECT_PHOTOS_GEN']).toBeGreaterThan(before['would_block:OBJECT_PHOTOS_GEN'] ?? 0);
    expect(counts()['detector_boxes_stripped:DETECTOR']).toBe(before['detector_boxes_stripped:DETECTOR']);
    // The endpoints work regardless: grant, evidence, withdraw and the purge of what was uploaded.
    await grantConsents(t, a.token);
    expect(await active(a)).toEqual(['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN']);
    expect((await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'done' });
    expect(await cropCount(a)).toBe(0);
    expect(await events(a)).toEqual(expect.arrayContaining(['grant:DETECTOR', 'withdraw:OBJECT_PHOTOS', 'purge_done:OBJECT_PHOTOS']));
  });
});

describe('POST /users/me/consents/:type/withdraw — cascade, purge and evidence', () => {
  it('OBJECT_PHOTOS_GEN: removes the generation photos and models only; the matching crops and the other consents stay', async () => {
    const { a, roomId, glb } = await loaded();
    expect(await cropKinds(a)).toEqual(['GEN', 'MATCH']);
    const res = await t.http().post(`${consentUrl('OBJECT_PHOTOS_GEN')}/withdraw`).set(bearer(a.token)).expect(202);
    expect(res.body).toEqual({ purge: 'done' });
    expect(await cropKinds(a)).toEqual(['MATCH']);
    expect(await bucketCount(a)).toBe(1);
    expect(await assets.exists(glb)).toBe(false);
    expect(await hasModel(roomId)).toBe(false);
    expect(await active(a)).toEqual(['DETECTOR', 'OBJECT_PHOTOS']);
    expect(await events(a)).toEqual(expect.arrayContaining(['withdraw:OBJECT_PHOTOS_GEN', 'purge_request:OBJECT_PHOTOS_GEN', 'purge_done:OBJECT_PHOTOS_GEN']));
    // The GEN upload is closed at once; the matching one still works.
    await put(a, roomId, `${randomUUID()}/gen/0`, 403);
    await put(a, roomId, `${randomUUID()}/0`, 200);
  });

  it('OBJECT_PHOTOS: cascades to GEN, removes every crop and model, keeps DETECTOR and TRAINING, and the rooms', async () => {
    const { a, roomId, glb } = await loaded();
    await grantConsents(t, a.token, ['TRAINING']);
    expect((await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'done' });
    expect(await cropCount(a)).toBe(0);
    expect(await bucketCount(a)).toBe(0);
    expect(await assets.exists(glb)).toBe(false);
    expect(await active(a)).toEqual(['DETECTOR', 'TRAINING']);
    expect(await t.prisma.room.count({ where: { id: roomId, deletedAt: null } })).toBe(1);
    expect(await events(a)).toEqual(expect.arrayContaining(['withdraw:OBJECT_PHOTOS', 'withdraw:OBJECT_PHOTOS_GEN', 'purge_request:OBJECT_PHOTOS', 'purge_done:OBJECT_PHOTOS']));
  });

  it('DETECTOR: cascades down the whole chain in dependency order, purges, leaves TRAINING and the stored boxes', async () => {
    const { a, glb } = await loaded();
    await grantConsents(t, a.token, ['TRAINING']);
    expect((await t.http().post(`${consentUrl('DETECTOR')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'done' });
    expect(await active(a)).toEqual(['TRAINING']);
    expect(await cropCount(a)).toBe(0);
    expect(await assets.exists(glb)).toBe(false);
    const withdrawals = await t.prisma.consentEvidence.findMany({ where: { userHash: evidence.userHash(a.id), event: 'withdraw' } });
    expect(withdrawals.map((e) => e.type).sort()).toEqual(['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN']);
    expect(withdrawals.every((e) => e.version === 1 && e.locale === 'tr' && /^[0-9a-f]{64}$/.test(e.textSha256 ?? ''))).toBe(true);
    // The other three consents of another account are untouched.
    const other = await loaded();
    expect(await active(other.a)).toEqual(['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN']);
    expect(await cropCount(other.a)).toBe(2);
  });

  it('withdrawing twice is safe: 202 again, no second withdraw evidence', async () => {
    const { a } = await loaded();
    await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202);
    await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202);
    const all = await events(a);
    expect(all.filter((e) => e === 'withdraw:OBJECT_PHOTOS')).toHaveLength(1);
    expect(all.filter((e) => e === 'withdraw:OBJECT_PHOTOS_GEN')).toHaveLength(1);
  });

  it('a person who never granted anything: 202 done, nothing recorded', async () => {
    const a = await account();
    expect((await t.http().post(`${consentUrl('DETECTOR')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'done' });
    expect(await events(a)).toEqual([]);
  });

  it('the purge runs even without any consent row: crops and models stored before the consent API are removed, and no evidence is written', async () => {
    const a = await account();
    const roomId = await room(a);
    const ref = randomUUID();
    const key = `u/${a.id}/rooms/${roomId}/crops/${ref}/0.jpg`;
    await priv.put(key, tinyJpeg(), 'image/jpeg');
    await t.prisma.roomObjectCrop.create({ data: { roomId, userId: a.id, objectRef: ref, kind: 'MATCH', index: 0, sha256: 'a'.repeat(64), bytes: 1, width: 1, height: 1, azimuthBin: 0, storageKey: key } });
    const glb = await model(roomId);
    expect(await active(a)).toEqual([]);
    expect((await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'done' });
    expect(await cropCount(a)).toBe(0);
    expect(await bucketCount(a)).toBe(0);
    expect(await assets.exists(glb)).toBe(false);
    expect(await events(a)).toEqual([]);
  });

  it('a repeated withdrawal with nothing left to change adds no purge evidence', async () => {
    const { a } = await loaded();
    await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202);
    const once = await events(a);
    await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202);
    expect(await events(a)).toEqual(once);
  });

  it('a grant after a withdrawal whose purge is still pending retries the purge first: 409 PURGE_PENDING while it cannot finish, then 200', async () => {
    const { a } = await loaded();
    const failing = vi.spyOn(priv, 'delete').mockRejectedValue(new Error('private bucket down'));
    expect((await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'pending' });
    expect((await t.http().post(consentUrl('OBJECT_PHOTOS')).set(bearer(a.token)).send(consentBody('OBJECT_PHOTOS')).expect(409)).body.code).toBe('PURGE_PENDING');
    expect(await active(a)).toEqual(['DETECTOR']);
    failing.mockRestore();
    await t.http().post(consentUrl('OBJECT_PHOTOS')).set(bearer(a.token)).send(consentBody('OBJECT_PHOTOS')).expect(200);
    expect(await cropCount(a)).toBe(0); // the old data is gone before the new consent opens the door
    expect(await events(a)).toEqual(expect.arrayContaining(['purge_pending:OBJECT_PHOTOS', 'purge_done:OBJECT_PHOTOS']));
  });

  it('unknown type is a 400; a vendor and an anonymous caller are refused', async () => {
    const a = await account();
    await t.http().post(`${ME}/consents/NOPE/withdraw`).set(bearer(a.token)).expect(400);
    await t.http().post(consentUrl('DETECTOR') + '/withdraw').expect(401);
    const v = await registerVendor(t);
    await t.http().post(`${consentUrl('DETECTOR')}/withdraw`).set(bearer(v.accessToken)).expect(403);
  });

  it('a failed bucket delete answers 202 pending, keeps the rows as the retry marker, and the sweep or a repeat finishes it', async () => {
    const { a, roomId, glb } = await loaded();
    const failing = vi.spyOn(priv, 'delete').mockRejectedValue(new Error('private bucket down'));
    const assetFailing = vi.spyOn(assets, 'deleteStrict').mockRejectedValue(new Error('asset bucket down'));
    expect((await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'pending' });
    expect(await cropCount(a)).toBe(2);
    expect(await hasModel(roomId)).toBe(true);
    expect(await events(a)).toEqual(expect.arrayContaining(['purge_pending:OBJECT_PHOTOS']));
    failing.mockRestore();
    assetFailing.mockRestore();
    // The retention sweep finds both: the crop rows of an account that withdrew OBJECT_PHOTOS, and the model of one that withdrew GEN.
    await crops.sweep();
    await t.app.get(GeneratedModelsPurge).sweepGenerated();
    expect(await cropCount(a)).toBe(0);
    expect(await bucketCount(a)).toBe(0);
    expect(await assets.exists(glb)).toBe(false);
    expect(await hasModel(roomId)).toBe(false);
    // A repeat of the call after the sweep reports done and records the result.
    expect((await t.http().post(`${consentUrl('OBJECT_PHOTOS')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'done' });
    expect(await events(a)).toEqual(expect.arrayContaining(['purge_done:OBJECT_PHOTOS']));
  });

  it('the sweep removes only the GEN crops of an account that withdrew only the generation consent', async () => {
    const { a } = await loaded();
    vi.spyOn(priv, 'delete').mockRejectedValue(new Error('private bucket down'));
    await t.http().post(`${consentUrl('OBJECT_PHOTOS_GEN')}/withdraw`).set(bearer(a.token)).expect(202);
    vi.restoreAllMocks();
    await crops.sweep();
    expect(await cropKinds(a)).toEqual(['MATCH']);
  });

  it('the sweep leaves an account that never granted the consents alone (nothing written before the consent API is touched)', async () => {
    const a = await account();
    const roomId = await room(a);
    const ref = randomUUID();
    const key = `u/${a.id}/rooms/${roomId}/crops/${ref}/0.jpg`;
    await priv.put(key, tinyJpeg(), 'image/jpeg');
    await t.prisma.roomObjectCrop.create({ data: { roomId, userId: a.id, objectRef: ref, kind: 'MATCH', index: 0, sha256: 'a'.repeat(64), bytes: 1, width: 1, height: 1, azimuthBin: 0, storageKey: key } });
    await crops.sweep();
    expect(await cropCount(a)).toBe(1);
  });

  it('the CAPTURE alias: 204, the CAPTURE row is withdrawn, crops and models go, the evidence is written', async () => {
    const { a, glb } = await loaded();
    await t.http().post(`${ME}/consents/capture/withdraw`).set(bearer(a.token)).expect(204);
    expect(await cropCount(a)).toBe(0);
    expect(await assets.exists(glb)).toBe(false);
    expect(await events(a)).toEqual(expect.arrayContaining(['withdraw:CAPTURE', 'purge_request:CAPTURE', 'purge_done:CAPTURE']));
    // The crop upload stays closed by the CAPTURE gate (3W) as before.
    await put(a, (await t.prisma.room.findFirstOrThrow({ where: { userId: a.id } })).id, `${randomUUID()}/0`, 404);
    await t.http().post(`${ME}/consents/capture/withdraw`).set(bearer(a.token)).expect(204);
  });
});

describe('TRAINING: a record and a hook, no store', () => {
  const hook = () => t.app.get(TRAINING_PURGE_HOOK) as { purgeTrainingItems: (hash: string, opts: { reason: string }) => Promise<'done' | 'pending'> };

  it('grant and withdraw are independent of the other three; withdrawal calls the training-set hook with the hash and records the events; no crop is touched', async () => {
    const { a } = await loaded();
    await grantConsents(t, a.token, ['TRAINING']);
    const spy = vi.spyOn(hook(), 'purgeTrainingItems');
    expect((await t.http().post(`${consentUrl('TRAINING')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'done' });
    expect(spy).toHaveBeenCalledWith(evidence.userHash(a.id), { reason: 'training_withdrawn' });
    expect(await active(a)).toEqual(['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN']);
    expect(await cropCount(a)).toBe(2);
    expect(await events(a)).toEqual(expect.arrayContaining(['withdraw:TRAINING', 'training_purge_request:TRAINING', 'training_purge_done:TRAINING']));
    expect(await events(a)).not.toContain('purge_request:TRAINING');
  });

  it('a pending hook answers 202 pending and records training_purge_pending; a repeat can finish it', async () => {
    const a = await account();
    await grantConsents(t, a.token, ['TRAINING']);
    vi.spyOn(hook(), 'purgeTrainingItems').mockResolvedValueOnce('pending').mockRejectedValueOnce(new Error('store down'));
    expect((await t.http().post(`${consentUrl('TRAINING')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'pending' });
    expect((await t.http().post(`${consentUrl('TRAINING')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'pending' });
    expect((await t.http().post(`${consentUrl('TRAINING')}/withdraw`).set(bearer(a.token)).expect(202)).body).toEqual({ purge: 'done' });
    const all = await events(a);
    expect(all.filter((e) => e === 'training_purge_pending:TRAINING')).toHaveLength(2);
    expect(all.filter((e) => e === 'training_purge_done:TRAINING')).toHaveLength(1);
    expect(all.filter((e) => e === 'withdraw:TRAINING')).toHaveLength(1);
  });

  it('account deletion calls the same hook (reason account_deleted) and a pending answer keeps the purge pending', async () => {
    const a = await account();
    await grantConsents(t, a.token, ['TRAINING']);
    const spy = vi.spyOn(hook(), 'purgeTrainingItems').mockResolvedValueOnce('pending');
    const res = await t.http().post(`${ME}/delete`).set(bearer(a.token)).send({ password: 'password123' }).expect(202);
    expect(res.body.purge).toBe('pending');
    expect(spy).toHaveBeenCalledWith(evidence.userHash(a.id), { reason: 'account_deleted' });
    expect(await events(a)).toEqual(expect.arrayContaining(['training_purge_request:TRAINING', 'training_purge_pending:TRAINING', 'account_deleted:']));
  });
});
