import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type RoomDocument } from '@keyif/scene-schema';
import { tinyJpeg } from '../src/capture/object-crops.fixtures';
import { ObjectCropsService } from '../src/capture/object-crops.service';
import { PrivateStorageService } from '../src/storage/private-storage.service';
import { StorageService } from '../src/storage/storage.service';
import { assertE2eTarget } from './helpers/e2e-guard';
import { adminToken, bearer, createTestApp, registerUser, type TestApp } from './helpers/app';
import { grantConsents } from './helpers/consents';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * M9-3W: crops (private bucket) and generated 3D models (asset bucket + `generatedModel`) are purged on room delete, CAPTURE
 * withdrawal and ROOM_DETECTOR removal, and the retention sweep finishes what a failed purge left. Local M9 buckets only.
 */
describe('object data purge (crops + generated models)', () => {
  let t: TestApp;
  let assets: StorageService;
  let priv: PrivateStorageService;
  let crops: ObjectCropsService;
  let admin: string;
  const users: string[] = [];

  const capture = {
    name: 'M9-3W purge',
    consent: true,
    consentVersion: 3,
    floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [{ category: 'seating.armchair', source: 'DETECTOR', anchor: 'FLOOR', width: 0.8, depth: 0.8, height: 0.9, position: { x: 1, y: 0, z: 2 }, rotationY: 0, visible: true }],
  };

  /** A test account with the flag, a premium plan, N rooms (the first one gives the CAPTURE consent) and crops in each. */
  async function account(roomCount = 1) {
    const u = await registerUser(t);
    const row = await t.prisma.user.update({ where: { email: u.email }, data: { features: ['ROOM_DETECTOR'] } });
    users.push(row.id);
    await t.http().post('/api/v1/users/me/plan').set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
    await grantConsents(t, u.accessToken); // M9-3b: DETECTOR, OBJECT_PHOTOS, OBJECT_PHOTOS_GEN
    const rooms: { id: string; objectRef: string }[] = [];
    for (let i = 0; i < roomCount; i++) {
      const res = await t.http().post('/api/v1/rooms/capture').set(bearer(u.accessToken)).send(capture).expect(201);
      const id = res.body.id as string;
      const objectRef = randomUUID();
      for (const path of [`${objectRef}/0`, `${objectRef}/gen/0`]) {
        await t.http().put(`/api/v1/capture/rooms/${id}/object-crops/${path}`).set(bearer(u.accessToken)).set('content-type', 'image/jpeg').set('x-crop-azimuth-bin', '1').send(tinyJpeg()).expect(200);
      }
      rooms.push({ id, objectRef });
    }
    return { token: u.accessToken, id: row.id, rooms };
  }

  /** Puts a GLB into the asset bucket under the room's prefix and points the room's first object at it (what `gen place` does). */
  async function model(roomId: string, key = `gen/${roomId}/${randomUUID()}.glb`, objectIndex = 0): Promise<string> {
    await assets.put(key, Buffer.from('glTF-test'), 'model/gltf-binary');
    const doc = (await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document as unknown as RoomDocument;
    doc.capturedObjects[objectIndex] = { ...doc.capturedObjects[objectIndex]!, generatedModel: { key, source: 'SAM3D', fit: 'UNIFORM' } };
    await t.prisma.$executeRaw`UPDATE rooms SET document = ${JSON.stringify(doc)}::jsonb WHERE id = ${roomId}`;
    return key;
  }

  const hasModel = async (roomId: string) => ((await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document as unknown as RoomDocument).capturedObjects.some((o) => o.generatedModel);
  const cropState = async (userId: string) => ({ rows: await t.prisma.roomObjectCrop.count({ where: { userId } }), objects: (await priv.list(`u/${userId}/rooms/`)).length });
  const exists = (key: string) => assets.exists(key);

  beforeAll(async () => {
    await assertE2eTarget(process.env, 'suite'); // this suite runs an unscoped sweep: isolated target or CI only
    t = await createTestApp();
    assets = t.app.get(StorageService);
    priv = t.app.get(PrivateStorageService);
    crops = t.app.get(ObjectCropsService);
    expect(priv.enabled).toBe(true);
    admin = await adminToken(t);
  });
  afterAll(async () => {
    // Leave no crops or models of this suite in the shared M9 buckets.
    for (const id of users) await crops?.purgeObjectData(id);
    await t?.close();
  });

  it('room delete removes the room\'s crops and models (orphans too) and keeps a model another room still uses', async () => {
    const a = await account(2);
    const [r1, r2] = [a.rooms[0]!, a.rooms[1]!];
    expect(await cropState(a.id)).toEqual({ rows: 4, objects: 4 });
    const own = await model(r1.id);
    const shared = await model(r1.id, undefined, 0);
    await t.prisma.$executeRaw`UPDATE rooms SET document = jsonb_set(document, '{capturedObjects,0,generatedModel}', ${JSON.stringify({ key: shared, source: 'SAM3D', fit: 'UNIFORM' })}::jsonb) WHERE id = ${r2.id}`;
    const orphan = `gen/${r1.id}/${randomUUID()}.glb`;
    await assets.put(orphan, Buffer.from('x'), 'model/gltf-binary');
    const other = await account(1);
    const otherModel = await model(other.rooms[0]!.id);

    await t.http().delete(`/api/v1/rooms/${r1.id}`).set(bearer(a.token)).expect(204);

    expect(await exists(own)).toBe(false);
    expect(await exists(orphan)).toBe(false);
    expect(await exists(shared)).toBe(true); // room 2 still references it
    expect(await hasModel(r1.id)).toBe(false);
    expect(await hasModel(r2.id)).toBe(true);
    expect(await cropState(a.id)).toEqual({ rows: 2, objects: 2 }); // only room 2's crops are left
    expect(await exists(otherModel)).toBe(true);
    expect(await hasModel(other.rooms[0]!.id)).toBe(true);
    expect(await cropState(other.id)).toEqual({ rows: 2, objects: 2 });

    // The last room: nothing of the account is left, and the shared model goes with it.
    await t.http().delete(`/api/v1/rooms/${r2.id}`).set(bearer(a.token)).expect(204);
    expect(await exists(shared)).toBe(false);
    expect(await hasModel(r2.id)).toBe(false);
    expect(await cropState(a.id)).toEqual({ rows: 0, objects: 0 });
    expect(await t.prisma.room.count({ where: { userId: a.id, deletedAt: null } })).toBe(0);
  });

  it('CAPTURE withdrawal removes every crop and model of the account, keeps the rooms, and is safe to repeat', async () => {
    const a = await account(2);
    const keys = [await model(a.rooms[0]!.id), await model(a.rooms[1]!.id)];
    const other = await account(1);
    const otherKey = await model(other.rooms[0]!.id);

    await t.http().post('/api/v1/users/me/consents/capture/withdraw').set(bearer(a.token)).expect(204);

    // The gate now refuses a new crop upload too (no active CAPTURE consent), so the purged data cannot come back.
    await t.http().put(`/api/v1/capture/rooms/${a.rooms[0]!.id}/object-crops/${randomUUID()}/0`).set(bearer(a.token)).set('content-type', 'image/jpeg').set('x-crop-azimuth-bin', '1').send(tinyJpeg()).expect(404);
    for (const key of keys) expect(await exists(key)).toBe(false);
    for (const r of a.rooms) expect(await hasModel(r.id)).toBe(false);
    expect(await cropState(a.id)).toEqual({ rows: 0, objects: 0 });
    expect(await t.prisma.room.count({ where: { userId: a.id, deletedAt: null } })).toBe(2); // "existing rooms remain"
    expect(await t.prisma.userConsent.count({ where: { userId: a.id, type: 'CAPTURE', withdrawnAt: null } })).toBe(0);
    expect(await exists(otherKey)).toBe(true);
    expect(await cropState(other.id)).toEqual({ rows: 2, objects: 2 });

    await t.http().post('/api/v1/users/me/consents/capture/withdraw').set(bearer(a.token)).expect(204);
    expect(await cropState(a.id)).toEqual({ rows: 0, objects: 0 });
  });

  it('removing the ROOM_DETECTOR flag removes crops and models', async () => {
    const a = await account(1);
    const key = await model(a.rooms[0]!.id);
    await t.http().put(`/api/v1/admin/users/${a.id}/features`).set(bearer(admin)).send({ features: [] }).expect(200);
    expect(await exists(key)).toBe(false);
    expect(await hasModel(a.rooms[0]!.id)).toBe(false);
    expect(await cropState(a.id)).toEqual({ rows: 0, objects: 0 });
  });

  it('a failed delete during withdrawal leaves the markers (rows, field, object), still answers 204, and the sweep finishes it', async () => {
    const a = await account(1);
    const roomId = a.rooms[0]!.id;
    const key = await model(roomId);
    const failing = vi.spyOn(assets, 'deleteStrict').mockRejectedValue(new Error('asset bucket down'));
    const crop = vi.spyOn(priv, 'delete').mockRejectedValue(new Error('private bucket down'));
    try {
      await t.http().post('/api/v1/users/me/consents/capture/withdraw').set(bearer(a.token)).expect(204);
    } finally {
      failing.mockRestore();
      crop.mockRestore();
    }
    expect(await exists(key)).toBe(true);
    expect(await hasModel(roomId)).toBe(true);
    expect((await cropState(a.id)).rows).toBe(2);

    const swept = await crops.sweepExclusive();
    expect(swept?.failed).toBe(0);
    expect(swept?.generated?.failed).toBe(0);
    expect(await exists(key)).toBe(false);
    expect(await hasModel(roomId)).toBe(false);
    expect(await cropState(a.id)).toEqual({ rows: 0, objects: 0 });

    const again = await crops.sweepExclusive(); // idempotent: nothing left to do for this account
    expect(again?.failed).toBe(0);
    expect(again?.generated?.failed).toBe(0);
  });

  it('never deletes a key under another account\'s prefix, and the sweep leaves a healthy account alone', async () => {
    const a = await account(1);
    const mine = await model(a.rooms[0]!.id);
    const b = await account(1);
    const theirs = await model(b.rooms[0]!.id);
    // A room of `a` that (wrongly) references b's key: the reference is dropped, the object is not deleted.
    await t.prisma.$executeRaw`UPDATE rooms SET document = jsonb_set(document, '{capturedObjects,0,generatedModel}', ${JSON.stringify({ key: theirs, source: 'SAM3D', fit: 'UNIFORM' })}::jsonb) WHERE id = ${a.rooms[0]!.id}`;
    await t.http().post('/api/v1/users/me/consents/capture/withdraw').set(bearer(a.token)).expect(204);
    expect(await exists(theirs)).toBe(true);
    expect(await hasModel(b.rooms[0]!.id)).toBe(true);
    expect(await hasModel(a.rooms[0]!.id)).toBe(false);
    expect(await exists(mine)).toBe(false); // an unreferenced model under a's own room prefix is found by listing it
    expect(await cropState(b.id)).toEqual({ rows: 2, objects: 2 });
    await crops.sweepExclusive();
    expect(await exists(theirs)).toBe(true); // b has the flag and never withdrew
    expect(await hasModel(b.rooms[0]!.id)).toBe(true);
    expect(await cropState(b.id)).toEqual({ rows: 2, objects: 2 });
  });
});
