import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type RoomDocument } from '@keyif/scene-schema';
import { grantConsents } from './helpers/consents';
import { tinyJpeg } from '../src/capture/object-crops.fixtures';
import { ObjectCropsService } from '../src/capture/object-crops.service';
import { MailService } from '../src/mail/mail.service';
import { presentationPrefix } from '../src/projects/presentation.views';
import { PrivateStorageService } from '../src/storage/private-storage.service';
import { StorageService } from '../src/storage/storage.service';
import { AccountDeletionService } from '../src/users/account-deletion.service';
import { ConsentEvidenceService } from '../src/users/consent-evidence.service';
import { assertE2eTarget } from './helpers/e2e-guard';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, assignPlan } from './helpers/app';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

/**
 * M9-3D: DELETE /users/me. Re-authentication, session revocation, the 3W purge of crops and generated models, the anonymised
 * shell, the evidence rows that outlive the account, the 30-day hard delete and what a deleted account can no longer do.
 * Local M9 buckets and the isolated e2e database only.
 */
describe('account deletion', () => {
  let t: TestApp;
  let assets: StorageService;
  let priv: PrivateStorageService;
  let crops: ObjectCropsService;
  let deletion: AccountDeletionService;
  let evidence: ConsentEvidenceService;
  const users: string[] = [];

  const capture = {
    name: 'M9-3D deletion',
    consent: true,
    consentVersion: 3,
    floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [{ category: 'seating.armchair', source: 'DETECTOR', anchor: 'FLOOR', width: 0.8, depth: 0.8, height: 0.9, position: { x: 1, y: 0, z: 2 }, rotationY: 0, visible: true }],
  };

  /** A test account with the flag, a premium plan, N rooms with crops, a generated model and a design in each room. */
  async function account(roomCount = 1) {
    const u = await registerUser(t, { name: 'Ayşe Gizli' });
    const row = await t.prisma.user.update({ where: { email: u.email }, data: { features: ['ROOM_DETECTOR'] } });
    users.push(row.id);
    await assignPlan(t, u.accessToken, 'user_plus_monthly');
    await grantConsents(t, u.accessToken); // M9-3b: DETECTOR, OBJECT_PHOTOS, OBJECT_PHOTOS_GEN
    const rooms: { id: string; objectRef: string; glb: string }[] = [];
    for (let i = 0; i < roomCount; i++) {
      const res = await t.http().post('/api/v1/rooms/capture').set(bearer(u.accessToken)).send(capture).expect(201);
      const id = res.body.id as string;
      const objectRef = randomUUID();
      for (const path of [`${objectRef}/0`, `${objectRef}/gen/0`]) {
        await t.http().put(`/api/v1/capture/rooms/${id}/object-crops/${path}`).set(bearer(u.accessToken)).set('content-type', 'image/jpeg').set('x-crop-azimuth-bin', '1').send(tinyJpeg()).expect(200);
      }
      const glb = `gen/${id}/${randomUUID()}.glb`;
      await assets.put(glb, Buffer.from('glTF-test'), 'model/gltf-binary');
      const doc = (await t.prisma.room.findUniqueOrThrow({ where: { id } })).document as unknown as RoomDocument;
      doc.capturedObjects[0] = { ...doc.capturedObjects[0]!, generatedModel: { key: glb, source: 'SAM3D', fit: 'UNIFORM' } };
      await t.prisma.$executeRaw`UPDATE rooms SET document = ${JSON.stringify(doc)}::jsonb WHERE id = ${id}`;
      await t.prisma.design.create({ data: { userId: row.id, roomId: id, name: 'Benim tasarımım', scene: {} } });
      rooms.push({ id, objectRef, glb });
    }
    return { ...u, id: row.id, token: u.accessToken, rooms };
  }

  const cropState = async (userId: string) => ({ rows: await t.prisma.roomObjectCrop.count({ where: { userId } }), objects: (await priv.list(`u/${userId}/rooms/`)).length });
  const del = (token: string, password: string) => t.http().post('/api/v1/users/me/delete').set(bearer(token)).send({ password });
  // The account() helper grants the consents through the API (grant evidence); the deletion flow's own events are what these tests read.
  const evidenceOf = (userId: string) => t.prisma.consentEvidence.findMany({ where: { userHash: { in: evidence.userHashes(userId) }, event: { not: 'grant' } }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });

  beforeAll(async () => {
    await assertE2eTarget(process.env, 'suite'); // this suite runs the unscoped hard-delete job: isolated target or CI only
    t = await createTestApp();
    assets = t.app.get(StorageService);
    priv = t.app.get(PrivateStorageService);
    crops = t.app.get(ObjectCropsService);
    deletion = t.app.get(AccountDeletionService);
    evidence = t.app.get(ConsentEvidenceService);
    expect(priv.enabled).toBe(true);
  });
  afterAll(async () => {
    for (const id of users) await crops?.purgeObjectData(id);
    await t?.close();
  });

  it('refuses a missing or wrong password and changes nothing', async () => {
    const a = await account(1);
    await t.http().post('/api/v1/users/me/delete').set(bearer(a.token)).send({}).expect(400);
    const wrong = await del(a.token, 'not-the-password').expect(400);
    expect(wrong.body.code).toBe('PASSWORD_INCORRECT');
    await t.http().post('/api/v1/users/me/delete').send({ password: a.password }).expect(401);
    expect(await cropState(a.id)).toEqual({ rows: 2, objects: 2 });
    expect(await t.prisma.accountDeletion.count({ where: { userId: a.id } })).toBe(0);
    expect(await evidenceOf(a.id)).toEqual([]);
    await t.http().get('/api/v1/users/me').set(bearer(a.token)).expect(200);
  });

  it('refuses a vendor account with 409 and leaves it intact', async () => {
    const v = await registerVendor(t);
    const res = await del(v.accessToken, v.password).expect(409);
    expect(res.body.code).toBe('ACCOUNT_DELETE_UNSUPPORTED');
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: v.email } });
    expect(row.deletedAt).toBeNull();
    expect(await t.prisma.accountDeletion.count({ where: { userId: row.id } })).toBe(0);
  });

  it('deletes the account: purge, soft delete, anonymised shell, no sign-in, evidence without personal data', async () => {
    const a = await account(2);
    const other = await account(1);
    const email = a.email;
    const res = await del(a.token, a.password).expect(202);
    expect(res.body).toMatchObject({ status: 'scheduled', purge: 'done' });
    expect((res.headers['set-cookie'] as unknown as string[]).join(';')).toMatch(/keyif_rt=;.*Path=\/api\/v1\/auth/); // the browser's refresh cookie is cleared
    const days = (new Date(res.body.hardDeleteAt as string).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);

    // Crops and generated models: gone from both buckets and from the documents.
    expect(await cropState(a.id)).toEqual({ rows: 0, objects: 0 });
    for (const r of a.rooms) {
      expect(await assets.exists(r.glb)).toBe(false);
      const room = await t.prisma.room.findUniqueOrThrow({ where: { id: r.id } });
      expect((room.document as unknown as RoomDocument).capturedObjects.some((o) => o.generatedModel)).toBe(false);
      expect(room.deletedAt).not.toBeNull();
    }
    expect(await t.prisma.design.count({ where: { userId: a.id, deletedAt: null } })).toBe(0);
    expect(await t.prisma.design.count({ where: { userId: a.id } })).toBe(2); // soft-deleted, still there for the grace period
    // Somebody else's data is untouched.
    expect(await assets.exists(other.rooms[0]!.glb)).toBe(true);
    expect(await cropState(other.id)).toEqual({ rows: 2, objects: 2 });

    // The shell: no personal field, no sessions, no sign-in.
    const shell = await t.prisma.user.findUniqueOrThrow({ where: { id: a.id } });
    expect(shell.email).toMatch(/^deleted-[0-9a-f-]{36}@invalid$/);
    expect(shell.name).toBe('');
    expect(shell.deletedAt).not.toBeNull();
    expect(shell.features).toEqual([]);
    expect(await t.prisma.refreshToken.count({ where: { userId: a.id, revokedAt: null } })).toBe(0);
    // The explicit signal the phone waits for before it wipes local data: only a deleted account produces it.
    expect((await t.http().post('/api/v1/auth/refresh').send({ refreshToken: a.refreshToken }).expect(401)).body.code).toBe('ACCOUNT_DELETED');
    expect((await t.http().get('/api/v1/users/me').set(bearer(a.token)).expect(401)).body.code).toBe('ACCOUNT_DELETED');
    // A live account's revoked session, and a token that is not ours, stay ordinary expiries.
    const live = await registerUser(t);
    await t.http().post('/api/v1/auth/logout').send({ refreshToken: live.refreshToken }).expect(204);
    expect((await t.http().post('/api/v1/auth/refresh').send({ refreshToken: live.refreshToken }).expect(401)).body.code).toBe('REFRESH_INVALID');
    expect((await t.http().post('/api/v1/auth/refresh').send({ refreshToken: 'not-a-token' }).expect(401)).body.code).toBe('REFRESH_INVALID');
    await t.http().post('/api/v1/auth/login').send({ email, password: a.password }).expect(401);
    await del(a.token, a.password).expect(401);

    // The evidence: the three events, hashed id only, and nothing that identifies the person.
    const rows = await evidenceOf(a.id);
    expect(rows.map((r) => r.event)).toEqual(['purge_done', 'account_deleted', 'purge_request']);
    const dump = JSON.stringify(rows);
    for (const secret of [a.id, email, 'Ayşe', 'Gizli', a.refreshToken]) expect(dump).not.toContain(secret);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.userHash))).toBe(true);
    const columns = await t.prisma.$queryRaw<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name = 'consent_evidence' ORDER BY column_name`;
    expect(columns.map((c) => c.column_name)).toEqual(['at', 'event', 'id', 'key_id', 'locale', 'text_sha256', 'type', 'user_hash', 'version']);
    expect(rows.every((r) => /^[0-9a-f]{8}$/.test(r.keyId))).toBe(true);
    // Append-only: a row cannot be rewritten.
    await expect(t.prisma.consentEvidence.update({ where: { id: rows[0]!.id }, data: { event: 'grant' } })).rejects.toThrow(/append-only/);
    await expect(t.prisma.consentEvidence.delete({ where: { id: rows[0]!.id } })).rejects.toThrow(/append-only/); // younger than the retention period
    await expect(t.prisma.$executeRawUnsafe('TRUNCATE consent_evidence')).rejects.toThrow(/append-only/);
    // The farewell mail went to the old address (the noop mailer of the test app), before it was anonymised.
    expect(t.mail.sent.some((m) => m.to === email && /silindi|deleted/.test(m.subject))).toBe(true);

    // The same e-mail can register again, as a new account.
    const again = await registerUser(t, { email });
    expect(again.accessToken).toBeTruthy();
    const fresh = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    expect(fresh.id).not.toBe(a.id);
    users.push(fresh.id);
  });

  it('the hard-delete job erases a due shell and everything under it, keeps the evidence, and leaves an undue shell alone', async () => {
    const a = await account(1);
    const later = await account(1);
    await t.http().post('/api/v1/users/me/consents/capture/withdraw').set(bearer(later.token)).expect(204);
    await del(a.token, a.password).expect(202);
    await del(later.token, later.password).expect(202);
    expect(await t.prisma.userConsent.count({ where: { userId: a.id } })).toBeGreaterThan(0); // still there during the grace period

    await t.prisma.accountDeletion.update({ where: { userId: a.id }, data: { hardDeleteAt: new Date(Date.now() - 1000) } });
    const swept = await deletion.sweepHardDeletes();
    expect(swept?.deleted).toBeGreaterThanOrEqual(1);

    expect(await t.prisma.user.count({ where: { id: a.id } })).toBe(0);
    expect(await t.prisma.room.count({ where: { userId: a.id } })).toBe(0);
    expect(await t.prisma.design.count({ where: { userId: a.id } })).toBe(0);
    expect(await t.prisma.userConsent.count({ where: { userId: a.id } })).toBe(0);
    expect(await t.prisma.accountDeletion.count({ where: { userId: a.id } })).toBe(0);
    expect(await t.prisma.refreshToken.count({ where: { userId: a.id } })).toBe(0);
    expect(await cropState(a.id)).toEqual({ rows: 0, objects: 0 });
    expect((await evidenceOf(a.id)).map((r) => r.event)).toEqual(['purge_done', 'account_deleted', 'purge_request', 'purge_done']);

    expect(await t.prisma.user.count({ where: { id: later.id } })).toBe(1); // 30 days not over yet
    expect(await t.prisma.accountDeletion.count({ where: { userId: later.id } })).toBe(1);
  });

  it('a failed object delete still anonymises the account (purge pending), blocks the hard delete, and a later run finishes it', async () => {
    const a = await account(1);
    const glb = a.rooms[0]!.glb;
    const failing = vi.spyOn(assets, 'deleteStrict').mockRejectedValue(new Error('asset bucket down'));
    let res;
    try {
      res = await del(a.token, a.password).expect(202);
      expect(res.body.purge).toBe('pending');
      expect((await evidenceOf(a.id)).map((r) => r.event)).toEqual(['purge_pending', 'account_deleted', 'purge_request']);
      expect((await t.prisma.user.findUniqueOrThrow({ where: { id: a.id } })).deletedAt).not.toBeNull();
      expect((await t.prisma.accountDeletion.findUniqueOrThrow({ where: { userId: a.id } })).dataPurgedAt).toBeNull();

      await t.prisma.accountDeletion.update({ where: { userId: a.id }, data: { hardDeleteAt: new Date(Date.now() - 1000) } });
      const swept = await deletion.sweepHardDeletes();
      expect(swept?.deferred).toBeGreaterThanOrEqual(1);
      expect(await t.prisma.user.count({ where: { id: a.id } })).toBe(1); // kept: nothing is orphaned
      expect(await assets.exists(glb)).toBe(true);
    } finally {
      failing.mockRestore();
    }
    await deletion.sweepHardDeletes();
    expect(await assets.exists(glb)).toBe(false);
    expect(await t.prisma.user.count({ where: { id: a.id } })).toBe(0);
  });

  describe('project files', () => {
    /** A project with a presentation file and a product photo, as the project pages store them. */
    async function projectFiles(userId: string) {
      const project = await t.prisma.project.create({ data: { userId, name: 'Silinecek proje' } });
      const folder = presentationPrefix(userId, project.id);
      const keys = [`${folder}${randomUUID()}/render-1.webp`, `${folder}product-photos/${randomUUID()}.webp`].sort();
      for (const key of keys) await assets.put(key, Buffer.from('webp-test'), 'image/webp');
      return keys;
    }
    const left = async (userId: string) => (await assets.listKeys(presentationPrefix(userId))).sort();
    /** Storage refuses to delete the project files of one account; everything else works. */
    function failFor(userId: string) {
      const real = assets.deleteStrict.bind(assets);
      return vi.spyOn(assets, 'deleteStrict').mockImplementation(async (key) => {
        if (key.startsWith(presentationPrefix(userId))) throw new Error('asset bucket down');
        await real(key);
      });
    }

    it('that could not be deleted at the request are retried by the daily job until they are gone, long before the hard delete', async () => {
      const [a, neighbour] = [await account(0), await account(0)];
      const keys = await projectFiles(a.id);
      const kept = await projectFiles(neighbour.id);
      const failing = failFor(a.id);
      try {
        expect((await del(a.token, a.password).expect(202)).body.purge).toBe('pending');
        await deletion.sweepHardDeletes();
        expect(await left(a.id)).toEqual(keys);
      } finally {
        failing.mockRestore();
      }
      await deletion.sweepHardDeletes();
      expect(await left(a.id)).toEqual([]);
      await deletion.sweepHardDeletes(); // running it again changes nothing
      expect(await t.prisma.accountDeletion.count({ where: { userId: a.id } })).toBe(1);
      expect(await left(neighbour.id)).toEqual(kept);
      expect(await t.prisma.project.count({ where: { userId: neighbour.id } })).toBe(1);
      for (const key of kept) await assets.deleteStrict(key);
    });

    it('that are still there keep the shell at the hard delete, without holding back its other data or another account', async () => {
      const [a, b] = [await account(1), await account(0)];
      const keys = await projectFiles(a.id);
      const failing = failFor(a.id);
      try {
        await del(a.token, a.password).expect(202);
        await del(b.token, b.password).expect(202);
        await t.prisma.accountDeletion.updateMany({ where: { userId: { in: [a.id, b.id] } }, data: { hardDeleteAt: new Date(Date.now() - 1000) } });
        expect((await deletion.sweepHardDeletes())?.deferred).toBeGreaterThanOrEqual(1);
        expect(await t.prisma.user.count({ where: { id: a.id } })).toBe(1);
        expect((await evidenceOf(a.id)).map((r) => r.event)).not.toContain('purge_done');
        expect(await left(a.id)).toEqual(keys);
        expect(await assets.exists(a.rooms[0]!.glb)).toBe(false);
        expect(await cropState(a.id)).toEqual({ rows: 0, objects: 0 });
        expect(await t.prisma.user.count({ where: { id: b.id } })).toBe(0);
      } finally {
        failing.mockRestore();
      }
      await deletion.sweepHardDeletes();
      expect(await left(a.id)).toEqual([]);
      expect(await t.prisma.user.count({ where: { id: a.id } })).toBe(0);
      expect((await evidenceOf(a.id)).at(-1)!.event).toBe('purge_done');
    });
  });

  /** GENEL-10: diplomas and registration papers in the private bucket, `professionals/<userId>/documents/`. */
  describe('professional documents', () => {
    const folder = (userId: string) => `professionals/${userId}/documents/`;
    const left = (userId: string) => priv.list(folder(userId));
    const upload = (token: string) =>
      t.http().post('/api/v1/users/me/professional/documents').set(bearer(token)).attach('file', Buffer.from('%PDF-1.4\n% diploma\n'), 'diploma.pdf');
    /** An account with an application and `n` documents, sent through the API. */
    async function applicant(n: number) {
      const a = await account(0);
      await t.prisma.user.update({ where: { id: a.id }, data: { emailVerified: true } });
      await t.http().put('/api/v1/users/me/professional').set(bearer(a.token)).send({ title: 'INTERIOR_DESIGNER', registrationNo: 'IMO-1' }).expect(200);
      for (let i = 0; i < n; i++) await upload(a.token).expect(201);
      expect(await left(a.id)).toHaveLength(n);
      return a;
    }
    /** The private bucket does not answer for the documents of one account; everything else works. */
    function storageDownFor(userId: string) {
      const [list, remove] = [priv.list.bind(priv), priv.delete.bind(priv)];
      const down = (key: string) => {
        if (key.startsWith(folder(userId))) throw new Error('private bucket down');
      };
      const spies = [
        vi.spyOn(priv, 'list').mockImplementation(async (prefix, max) => (down(prefix), list(prefix, max))),
        vi.spyOn(priv, 'delete').mockImplementation(async (key) => (down(key), remove(key))),
      ];
      return () => spies.forEach((spy) => spy.mockRestore());
    }
    const makeDue = (...ids: string[]) =>
      t.prisma.accountDeletion.updateMany({ where: { userId: { in: ids } }, data: { hardDeleteAt: new Date(Date.now() - 1000) } });

    it('that could not be deleted at the request are deleted by the next daily run, and nobody else\'s are', async () => {
      const [a, neighbour] = [await applicant(2), await applicant(1)];
      const kept = await left(neighbour.id);
      const restore = storageDownFor(a.id);
      try {
        expect((await del(a.token, a.password).expect(202)).body.purge).toBe('pending');
      } finally {
        restore();
      }
      expect(await left(a.id)).toHaveLength(2);
      expect(await t.prisma.professionalProfile.count({ where: { userId: a.id } })).toBe(0);
      expect((await t.prisma.user.findUniqueOrThrow({ where: { id: a.id } })).deletedAt).not.toBeNull();
      expect((await t.prisma.accountDeletion.findUniqueOrThrow({ where: { userId: a.id } })).dataPurgedAt).toBeNull();
      const events = (await evidenceOf(a.id)).map((r) => r.event);
      expect(events).toContain('purge_pending');
      expect(events).not.toContain('purge_done');

      await deletion.sweepHardDeletes();
      expect(await left(a.id)).toEqual([]);
      expect(await t.prisma.accountDeletion.count({ where: { userId: a.id } })).toBe(1); // long before the hard delete
      expect(await left(neighbour.id)).toEqual(kept);
      expect(await t.prisma.professionalDocument.count({ where: { userId: neighbour.id } })).toBe(1);
      for (const key of kept) await priv.delete(key);
    });

    it('that are still there keep the shell at the hard delete, without holding back another account', async () => {
      const [a, b] = [await applicant(1), await applicant(1)];
      const restore = storageDownFor(a.id);
      try {
        await del(a.token, a.password).expect(202);
        await del(b.token, b.password).expect(202);
        await makeDue(a.id, b.id);
        expect((await deletion.sweepHardDeletes())?.deferred).toBeGreaterThanOrEqual(1);
        expect(await t.prisma.user.count({ where: { id: a.id } })).toBe(1);
        expect(await t.prisma.user.count({ where: { id: b.id } })).toBe(0);
        expect(await left(b.id)).toEqual([]);
      } finally {
        restore();
      }
      expect(await left(a.id)).toHaveLength(1);
      await deletion.sweepHardDeletes();
      expect(await left(a.id)).toEqual([]);
      expect(await t.prisma.user.count({ where: { id: a.id } })).toBe(0);
    });

    it('of an upload that reaches the bucket only after the deletion, and cannot remove itself, are gone with the hard delete', async () => {
      const a = await applicant(0);
      const put = priv.put.bind(priv);
      let arrived!: () => void;
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => (arrived = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      const held = vi.spyOn(priv, 'put').mockImplementation(async (...args) => {
        arrived();
        await gate;
        return put(...args);
      });
      let restore = () => undefined as void;
      try {
        const uploading = upload(a.token).then((res) => res);
        await waiting;
        expect((await del(a.token, a.password).expect(202)).body.purge).toBe('done');
        restore = storageDownFor(a.id);
        release();
        expect((await uploading).status).toBe(404);
      } finally {
        release();
        restore();
        held.mockRestore();
      }
      expect(await left(a.id)).toHaveLength(1);
      await makeDue(a.id);
      await deletion.sweepHardDeletes();
      expect(await left(a.id)).toEqual([]);
      expect(await t.prisma.user.count({ where: { id: a.id } })).toBe(0);
    });

    it('of an application sent between the content step and the anonymisation go at once, with its rows', async () => {
      const a = await applicant(0);
      const mail = t.app.get(MailService);
      const spy = vi.spyOn(mail, 'sendAccountDeleted').mockImplementation(async () => {
        // The session still works here (step 4): the same calls the person's other tab would make.
        await t.http().put('/api/v1/users/me/professional').set(bearer(a.token)).send({ title: 'INTERIOR_DESIGNER', registrationNo: 'IMO-2' }).expect(200);
        await upload(a.token).expect(201);
      });
      try {
        expect((await del(a.token, a.password).expect(202)).body.purge).toBe('done');
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
      expect(await t.prisma.professionalProfile.count({ where: { userId: a.id } })).toBe(0);
      expect(await left(a.id)).toEqual([]);
    });

    it('an application that waits while the account is anonymised is refused, so no professional data returns to the shell', async () => {
      const a = await applicant(0);
      await t.prisma.professionalProfile.delete({ where: { userId: a.id } });
      let applying!: Promise<{ status: number }>;
      // What step 5 does to the row, held open until the application is waiting behind it.
      await t.prisma.$transaction(
        async (tx) => {
          await tx.user.update({ where: { id: a.id }, data: { email: `deleted-${a.id}@invalid`, emailVerified: false, deletedAt: new Date() } });
          applying = t.http().put('/api/v1/users/me/professional').set(bearer(a.token)).send({ title: 'INTERIOR_DESIGNER', registrationNo: 'IMO-3' }).then((res) => res);
          await vi.waitFor(
            async () => {
              const [row] = await t.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_locks l JOIN pg_stat_activity s USING (pid) WHERE NOT l.granted AND s.datname = current_database()`;
              expect(Number(row!.n)).toBeGreaterThan(0);
            },
            { timeout: 10_000, interval: 50 },
          );
        },
        { timeout: 15_000 },
      );
      expect((await applying).status).toBe(403);
      expect(await t.prisma.professionalProfile.count({ where: { userId: a.id } })).toBe(0);
    });
  });

  it('a request that stopped half-way is finished by sending it again, or by the daily job once it is an hour old', async () => {
    const a = await account(1);
    // What an interrupted request leaves: the row with its first step marked, nothing else done.
    await t.prisma.accountDeletion.create({ data: { userId: a.id, hardDeleteAt: new Date(Date.now() + 30 * 86_400_000), sessionsRevokedAt: new Date() } });
    await del(a.token, a.password).expect(202);
    expect((await evidenceOf(a.id)).map((r) => r.event)).toEqual(['purge_done', 'account_deleted', 'purge_request']);
    expect(await cropState(a.id)).toEqual({ rows: 0, objects: 0 });
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: a.id } })).deletedAt).not.toBeNull();

    // The same stop, but the person never comes back: the job finishes it after an hour, not before.
    const b = await account(1);
    await t.prisma.accountDeletion.create({ data: { userId: b.id, hardDeleteAt: new Date(Date.now() + 30 * 86_400_000), sessionsRevokedAt: new Date() } });
    await deletion.sweepHardDeletes();
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: b.id } })).deletedAt).toBeNull(); // too young
    await t.prisma.accountDeletion.update({ where: { userId: b.id }, data: { requestedAt: new Date(Date.now() - 2 * 3_600_000) } });
    const swept = await deletion.sweepHardDeletes();
    expect(swept?.resumed).toBeGreaterThanOrEqual(1);
    const shell = await t.prisma.user.findUniqueOrThrow({ where: { id: b.id } });
    expect(shell.deletedAt).not.toBeNull();
    expect(shell.email).toMatch(/@invalid$/);
    expect(await cropState(b.id)).toEqual({ rows: 0, objects: 0 });
    expect((await evidenceOf(b.id)).map((r) => r.event)).toEqual(['purge_done', 'account_deleted', 'purge_request']);
  });

  it('refuses further attempts with 429 after five wrong passwords, then the account is still intact', async () => {
    const a = await account(1);
    for (let i = 0; i < 5; i++) await del(a.token, `wrong-${i}`).expect(400);
    await del(a.token, a.password).expect(429);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: a.id } })).deletedAt).toBeNull();
  });

  it('an old evidence row (past the retention period) may be deleted; a young one may not', async () => {
    const hash = evidence.userHash(randomUUID());
    await t.prisma.$executeRaw`INSERT INTO consent_evidence (id, user_hash, key_id, event, at) VALUES (${randomUUID()}, ${hash}, 'abcd1234', 'grant', now() - interval '11 years')`;
    await t.prisma.$executeRaw`INSERT INTO consent_evidence (id, user_hash, key_id, event, at) VALUES (${randomUUID()}, ${hash}, 'abcd1234', 'grant', now() - interval '9 years')`;
    await expect(t.prisma.$executeRaw`DELETE FROM consent_evidence WHERE user_hash = ${hash} AND at > now() - interval '10 years'`).rejects.toThrow(/append-only/);
    expect(await t.prisma.$executeRaw`DELETE FROM consent_evidence WHERE user_hash = ${hash} AND at < now() - interval '10 years'`).toBe(1);
  });

  describe('a fully populated account', () => {
    let vendorId = '';
    let productId = '';
    let categoryId = '';
    const emails: string[] = [];

    beforeAll(async () => {
      const admin = await adminToken(t);
      const v = await registerVendor(t);
      emails.push(v.email);
      const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
      await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
      const vendorToken = await loginAs(t, v.email, v.password);
      vendorId = me.body.id as string;
      categoryId = (await t.prisma.category.create({ data: { name: `Yaprak ${vendorId}`, slug: `yaprak-${vendorId}`, depth: 2 } })).id;
      const res = await t.http().post('/api/v1/vendor/products').set(bearer(vendorToken)).send({
        name: `Silinme Koltuk ${vendorId}`, categoryId, price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR', sku: 'DEL-1',
      }).expect(201);
      productId = res.body.id as string;
      await t.prisma.product.update({ where: { id: productId }, data: { status: 'ACTIVE' } });
    });
    afterAll(async () => {
      await t.prisma.product.deleteMany({ where: { vendorId } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
      await t.prisma.category.deleteMany({ where: { id: categoryId } });
    });

    async function populated() {
      const a = await account(1);
      await t.prisma.interactionEvent.create({ data: { userId: a.id, productId, type: 'PLACE' } });
      await t.http().post(`/api/v1/products/${productId}/reviews`).set(bearer(a.token)).send({ rating: 5, body: 'Çok güzel, adresim Moda Cad. 1' }).expect(201);
      await t.prisma.storeReview.create({ data: { vendorId, userId: a.id, rating: 4, body: 'İyi mağaza' } });
      await t.prisma.productQuestion.create({ data: { productId, userId: a.id, body: 'Telefonum 0555 000 00 00, stokta var mı?' } });
      const thread = await t.prisma.inquiryThread.create({ data: { userId: a.id, vendorId, productId } });
      await t.prisma.message.create({ data: { threadId: thread.id, senderId: a.id, body: 'Merhaba, ben Ayşe Gizli', attachedSummary: { items: 2 } } });
      const report = await t.prisma.messageReport.create({ data: { threadId: thread.id, reporterId: a.id, reporterSide: 'USER', reason: 'SPAM', note: 'kişisel not' } });
      const design = await t.prisma.design.findFirstOrThrow({ where: { userId: a.id } });
      await t.prisma.designShare.create({ data: { designId: design.id, tokenHash: randomUUID().replace(/-/g, ''), createdById: a.id } });
      await t.prisma.tenantAccessLog.create({ data: { actorUserId: a.id, resourceType: 'product', resourceId: productId, method: 'GET', path: '/x' } });
      expect(Number((await t.prisma.product.findUniqueOrThrow({ where: { id: productId } })).reviewCount)).toBeGreaterThanOrEqual(1);
      return { ...a, thread, report };
    }

    it('blanks what the person wrote at once, keeps counters honest, and the hard delete then removes every row', async () => {
      const a = await populated();
      const before = await t.prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { reviewCount: true } });
      await del(a.token, a.password).expect(202);

      expect(await t.prisma.productReview.findMany({ where: { userId: a.id } })).toMatchObject([{ status: 'REMOVED', body: '' }]);
      expect(await t.prisma.storeReview.findMany({ where: { userId: a.id } })).toMatchObject([{ status: 'REMOVED', body: '' }]);
      expect(await t.prisma.productQuestion.findMany({ where: { userId: a.id } })).toMatchObject([{ status: 'REMOVED', body: '' }]);
      expect((await t.prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { reviewCount: true } })).reviewCount).toBe(before.reviewCount - 1);
      expect(await t.prisma.message.findMany({ where: { senderId: a.id } })).toMatchObject([{ body: '', attachedSummary: null }]);
      expect((await t.prisma.messageReport.findUniqueOrThrow({ where: { id: a.report.id } })).note).toBe('');
      expect((await t.prisma.inquiryThread.findUniqueOrThrow({ where: { id: a.thread.id } })).restrictedAt).not.toBeNull();
      expect(await t.prisma.designShare.count({ where: { createdById: a.id } })).toBe(0);
      expect(await t.prisma.tenantAccessLog.count({ where: { actorUserId: a.id } })).toBe(0);
      expect(await t.prisma.interactionEvent.count({ where: { userId: a.id } })).toBe(0);

      await t.prisma.accountDeletion.update({ where: { userId: a.id }, data: { hardDeleteAt: new Date(Date.now() - 1000) } });
      const swept = await deletion.sweepHardDeletes();
      expect(swept?.failed).toBe(0);
      expect(await t.prisma.user.count({ where: { id: a.id } })).toBe(0);
      for (const count of [
        t.prisma.productReview.count({ where: { userId: a.id } }), t.prisma.storeReview.count({ where: { userId: a.id } }),
        t.prisma.productQuestion.count({ where: { userId: a.id } }), t.prisma.message.count({ where: { senderId: a.id } }),
        t.prisma.inquiryThread.count({ where: { userId: a.id } }), t.prisma.messageReport.count({ where: { reporterId: a.id } }),
        t.prisma.userSubscription.count({ where: { userId: a.id } }), t.prisma.room.count({ where: { userId: a.id } }),
        t.prisma.design.count({ where: { userId: a.id } }), t.prisma.userConsent.count({ where: { userId: a.id } }),
      ]) expect(await count).toBe(0);
      expect((await evidenceOf(a.id)).length).toBe(4);
    });

    it('one account that fails does not block the next, and is picked up again on the next run', async () => {
      const bad = await account(1);
      const good = await account(1);
      await del(bad.token, bad.password).expect(202);
      await del(good.token, good.password).expect(202);
      for (const id of [bad.id, good.id]) await t.prisma.accountDeletion.update({ where: { userId: id }, data: { hardDeleteAt: new Date(Date.now() - 1000) } });
      const real = crops.purgeObjectData.bind(crops);
      const spy = vi.spyOn(crops, 'purgeObjectData').mockImplementation(async (userId, roomId) => {
        if (userId === bad.id) throw new Error('poison account');
        return real(userId, roomId);
      });
      try {
        const swept = await deletion.sweepHardDeletes();
        expect(swept?.failed).toBe(1);
      } finally {
        spy.mockRestore();
      }
      expect(await t.prisma.user.count({ where: { id: good.id } })).toBe(0);
      expect(await t.prisma.user.count({ where: { id: bad.id } })).toBe(1);
      await deletion.sweepHardDeletes();
      expect(await t.prisma.user.count({ where: { id: bad.id } })).toBe(0);
    });
  });
});
