import { randomUUID } from 'node:crypto';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../src/auth/password';
import { AdminRole, FileBucket, type Prisma, VendorStatus } from '../src/generated/prisma/client';
import { PendingFileDeletionsService } from '../src/projects/pending-file-deletions.service';
import { defaultDeps, main as move } from '../src/scripts/vendor-files-move';
import { PrivateStorageService } from '../src/storage/private-storage.service';
import { StorageService } from '../src/storage/storage.service';
import { newVendorFileKey } from '../src/storage/vendor-files';
import { VendorFilesSweep } from '../src/storage/vendor-files.sweep';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
const DAY = 86_400_000;

/**
 * GENEL-04 (KVKK): vendor documents and appeal files are private. Real buckets are listed and the raw addresses are fetched, so
 * this proves where the bytes are, not only what the API says.
 */
describe('vendor files are private (GENEL-04)', () => {
  let t: TestApp;
  let admin: string;
  let asset: StorageService;
  let priv: PrivateStorageService;
  const stamp = unique('vfile');
  const emails: string[] = [];
  const vendorIds: string[] = [];

  async function vendor(label: string) {
    const v = await registerVendor(t, `Vendor Files ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    return { id: me.body.id as string, email: v.email, token: v.accessToken };
  }
  async function suspended(label: string) {
    const v = await vendor(label);
    await t.prisma.vendorProfile.update({ where: { id: v.id }, data: { status: VendorStatus.SUSPENDED, decidedAt: new Date() } });
    return v;
  }
  async function staff(role: AdminRole) {
    const email = `${unique('staff')}@test.local`;
    emails.push(email);
    await t.prisma.user.create({ data: { email, passwordHash: await hashPassword('password123'), role: 'ADMIN', name: 'Ekip', emailVerified: true, adminMember: { create: { role } } } });
    return loginAs(t, email, 'password123');
  }
  const uploadDocument = (token: string, body = pdf, name = 'vergi_levhası.pdf') =>
    t.http().post('/api/v1/vendor/documents').set(bearer(token)).field('kind', 'AUTHORIZED_ID').attach('file', body, name);
  const uploadAppeal = (token: string, body = pdf, name = 'itiraz eki.pdf') => t.http().post('/api/v1/vendor/appeal/documents').set(bearer(token)).attach('file', body, name);

  const inPrivate = (vendorId: string) => priv.list(`vendor-files/${vendorId}/`);
  const inAsset = async (vendorId: string) => ((await asset.client.send(new ListObjectsV2Command({ Bucket: asset.bucket, Prefix: `vendors/${vendorId}/` }))).Contents ?? []).map((o) => o.Key!);
  /** A link of the private bucket that works now, for at most five minutes, and says nothing about the asset bucket. */
  async function expectPrivateLink(url: string, oldKey?: string) {
    const u = new URL(url);
    expect(u.pathname.startsWith(`/${priv.bucket}/vendor-files/`)).toBe(true);
    expect(Number(u.searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(300);
    if (oldKey) expect(url).not.toContain(oldKey.split('/').pop()!.replace(/\.\w+$/, ''));
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(Buffer.from(await res.arrayBuffer()).equals(pdf)).toBe(true);
    expect((await fetch(`${u.origin}${u.pathname}`)).status).toBeGreaterThanOrEqual(400); // no signature
    // Not in the asset bucket at all. Its public address proves nothing here: the local policy opens a few prefixes, live opens all.
    expect(await asset.readObject(u.pathname.split('/').slice(2).join('/'), 10_000_000)).toBeNull();
    return res;
  }

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    asset = t.app.get(StorageService);
    priv = t.app.get(PrivateStorageService);
  });

  beforeEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    for (const id of vendorIds) {
      for (const key of await inPrivate(id)) await priv.delete(key);
      for (const key of await inAsset(id)) await asset.deleteStrict(key);
    }
    const appeals = await t.prisma.vendorAppeal.findMany({ where: { vendorId: { in: vendorIds } }, select: { id: true } });
    await t.prisma.$transaction([
      t.prisma.$executeRawUnsafe(`SET LOCAL keyif.audit_maintenance = 'on'`),
      t.prisma.adminAuditLog.deleteMany({ where: { targetId: { in: [...vendorIds, ...appeals.map((a) => a.id)] } } }),
      t.prisma.$executeRaw`DELETE FROM admin_audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email = ANY(${emails}))`,
    ]);
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    for (const id of vendorIds) await t.prisma.pendingFileDeletion.deleteMany({ where: { target: { startsWith: `vendor-files/${id}/` } } });
    await t.close();
  });

  it('a new document: private bucket only; owner and deciding admins open it, nobody else; the opening is recorded', async () => {
    const v = await vendor('doc');
    const doc = (await uploadDocument(v.token).expect(201)).body as { id: string };
    expect(await inAsset(v.id)).toEqual([]);
    expect(await inPrivate(v.id)).toHaveLength(1);

    const own = `/api/v1/vendor/documents/${doc.id}/link`;
    const forAdmin = `/api/v1/admin/vendors/${v.id}/documents/${doc.id}/link`;
    await expectPrivateLink((await t.http().get(own).set(bearer(v.token)).expect(200)).body.url);

    const other = await vendor('doc-other');
    const customer = await registerUser(t);
    emails.push(customer.email);
    for (const path of [own, forAdmin]) await t.http().get(path).expect(401);
    await t.http().get(own).set(bearer(other.token)).expect(404);
    await t.http().get(forAdmin).set(bearer(other.token)).expect(403);
    for (const path of [own, forAdmin]) await t.http().get(path).set(bearer(customer.accessToken)).expect(403);
    for (const role of [AdminRole.ANALYST, AdminRole.CONTENT_EDITOR, AdminRole.MODERATOR]) {
      expect((await t.http().get(forAdmin).set(bearer(await staff(role))).expect(403)).body.code, role).toBe('ADMIN_AREA_FORBIDDEN');
    }
    const audits = () => t.prisma.adminAuditLog.findMany({ where: { targetId: v.id, action: 'vendor.document_view' } });
    expect(await audits()).toHaveLength(0); // a refused opening leaves none

    const opened = await t.http().get(forAdmin).set(bearer(await staff(AdminRole.VENDOR_OPS))).expect(200);
    await expectPrivateLink(opened.body.url);
    const [record] = await audits();
    expect(record).toMatchObject({ targetType: 'vendor', metadata: { documentId: doc.id, kind: 'AUTHORIZED_ID' }, note: null });
    expect(record!.actorId).toBeTruthy();
    expect(record!.createdAt).toBeInstanceOf(Date);
    expect(JSON.stringify(record)).not.toMatch(/vergi_levhas|@test\.local|vendor-files/);
  });

  it('a new appeal file: the same, and the stored row holds no address', async () => {
    const v = await suspended('appeal');
    const appeal = (await uploadAppeal(v.token).expect(201)).body as { id: string };
    expect(await inAsset(v.id)).toEqual([]);
    expect(await inPrivate(v.id)).toHaveLength(1);
    const row = await t.prisma.vendorAppeal.findUniqueOrThrow({ where: { id: appeal.id } });
    expect(JSON.stringify(row.documents)).not.toMatch(/https?:|"url"/);

    const own = `/api/v1/vendor/appeal/documents/${appeal.id}/0`;
    const forAdmin = `/api/v1/admin/vendor-appeals/${appeal.id}/documents/0`;
    await expectPrivateLink((await t.http().get(own).set(bearer(v.token)).expect(200)).body.url);
    await t.http().get(own).set(bearer((await vendor('appeal-other')).token)).expect(404);
    for (const path of [own, forAdmin]) await t.http().get(path).expect(401);
    for (const role of [AdminRole.ANALYST, AdminRole.CONTENT_EDITOR]) await t.http().get(forAdmin).set(bearer(await staff(role))).expect(403);
    const audits = () => t.prisma.adminAuditLog.findMany({ where: { targetId: appeal.id, action: 'appeal.document_view' } });
    expect(await audits()).toHaveLength(0);

    // Moderators decide appeals too, so they may open the files.
    await expectPrivateLink((await t.http().get(forAdmin).set(bearer(await staff(AdminRole.MODERATOR))).expect(200)).body.url);
    await t.http().get(`/api/v1/admin/vendor-appeals/${appeal.id}/documents/1`).set(bearer(admin)).expect(404);
    const records = await audits();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ targetType: 'vendor_appeal', metadata: { vendorId: v.id, document: 1 } });
    expect(JSON.stringify(records)).not.toMatch(/itiraz eki|@test\.local|vendor-files/);
  });

  it('two appeal uploads at once are both kept, and the limit of five holds', async () => {
    const v = await suspended('race');
    await t.http().put('/api/v1/vendor/appeal').set(bearer(v.token)).send({ message: 'taslak' }).expect(200);
    const res = await Promise.all(Array.from({ length: 7 }, () => uploadAppeal(v.token)));
    expect(res.map((r) => r.status).sort()).toEqual([201, 201, 201, 201, 201, 400, 400]);
    const row = await t.prisma.vendorAppeal.findFirstOrThrow({ where: { vendorId: v.id } });
    expect(row.documents).toHaveLength(5);
    expect(await inPrivate(v.id)).toHaveLength(5); // the refused ones left nothing behind
  });

  it('type by content and size: HTML, SVG and more than 5 MB are refused, whatever the name says', async () => {
    const v = await vendor('type');
    const w = await suspended('type-appeal');
    const html = Buffer.from('<!doctype html><script>alert(1)</script>');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    for (const [body, name] of [[html, 'a.pdf'], [svg, 'a.png'], [svg, 'a.svg'], [html, 'a.html']] as const) {
      expect((await uploadDocument(v.token, body, name).expect(400)).body.code).toBe('FILE_TYPE');
      expect((await uploadAppeal(w.token, body, name).expect(400)).body.code).toBe('FILE_TYPE');
    }
    const big = Buffer.concat([pdf, Buffer.alloc(5 * 1024 * 1024)]);
    await uploadDocument(v.token, big).expect(413);
    await uploadAppeal(w.token, big).expect(413);
    expect([...(await inPrivate(v.id)), ...(await inPrivate(w.id))]).toEqual([]);

    // A PDF that is called .html is stored and served as a PDF, from the storage address and not from the site.
    const doc = (await uploadDocument(v.token, pdf, 'a.html').expect(201)).body as { id: string };
    const link = (await t.http().get(`/api/v1/vendor/documents/${doc.id}/link`).set(bearer(v.token)).expect(200)).body.url as string;
    expect((await fetch(link)).headers.get('content-type')).toBe('application/pdf');
  });

  /** What the code before GENEL-04 wrote: the object in the asset bucket, for appeals with its public address in the row. */
  async function oldFiles(label: string) {
    const v = await suspended(label);
    const name = () => newVendorFileKey(v.id, 'documents', 'pdf', Date.now() - DAY).split('/').pop()!;
    const documentKey = `vendors/${v.id}/documents/${name()}`;
    const appealKey = `vendors/${v.id}/appeals/${name()}`;
    await asset.put(documentKey, pdf, 'application/pdf', 'private, no-store');
    const url = await asset.put(appealKey, pdf, 'application/pdf');
    const doc = await t.prisma.vendorDocument.create({ data: { vendorId: v.id, kind: 'AUTHORIZED_ID', key: documentKey, name: 'kimlik.pdf', size: pdf.length, contentType: 'application/pdf', uploadedById: randomUUID() } });
    const appeal = await t.prisma.vendorAppeal.create({
      data: { vendorId: v.id, status: 'DRAFT', documents: [{ key: appealKey, url, name: 'eski.pdf', size: pdf.length, contentType: 'application/pdf' }] as unknown as Prisma.InputJsonValue },
    });
    return { ...v, documentKey, appealKey, documentId: doc.id, appealId: appeal.id };
  }

  it('an old file opens for the same people, and no answer names its old address', async () => {
    const v = await oldFiles('old');
    const paths: [path: string, token: string, key: string][] = [
      [`/api/v1/vendor/documents/${v.documentId}/link`, v.token, v.documentKey],
      [`/api/v1/admin/vendors/${v.id}/documents/${v.documentId}/link`, admin, v.documentKey],
      [`/api/v1/vendor/appeal/documents/${v.appealId}/0`, v.token, v.appealKey],
      [`/api/v1/admin/vendor-appeals/${v.appealId}/documents/0`, admin, v.appealKey],
    ];
    for (const [path, token, key] of paths) {
      const res = await t.http().get(path).set(bearer(token)).expect(200);
      expect(JSON.stringify(res.body)).not.toContain(`${asset.bucket}/`);
      await expectPrivateLink(res.body.url, key);
    }
    // Opening only copies: the originals wait for the command.
    expect((await inAsset(v.id)).sort()).toEqual([v.appealKey, v.documentKey].sort());
    for (const path of ['/api/v1/vendor/appeal', '/api/v1/vendor/documents']) {
      expect(JSON.stringify((await t.http().get(path).set(bearer(v.token)).expect(200)).body)).not.toMatch(/vendors\/|"key"|"url"/);
    }
    // The queue actions answer with the appeal too.
    await t.prisma.vendorAppeal.update({ where: { id: v.appealId }, data: { status: 'SUBMITTED', submittedAt: new Date() } });
    const answers = [
      await t.http().get('/api/v1/admin/vendor-appeals').query({ vendorId: v.id }).set(bearer(admin)).expect(200),
      await t.http().post(`/api/v1/admin/vendor-appeals/${v.appealId}/review`).set(bearer(admin)).expect(201),
      await t.http().post(`/api/v1/admin/vendor-appeals/${v.appealId}/reject`).set(bearer(admin)).send({ note: 'Belge yetersiz' }).expect(201),
    ];
    for (const { body } of answers) {
      expect(JSON.stringify(body)).toContain('eski.pdf');
      expect(JSON.stringify(body)).not.toMatch(/vendors\/|"key"|"url"/);
    }
  });

  it('removing an old document deletes original and copy; if the original cannot be deleted the document stays', async () => {
    const v = await oldFiles('old-remove');
    await t.prisma.vendorProfile.update({ where: { id: v.id }, data: { status: VendorStatus.PENDING } });
    await t.http().get(`/api/v1/vendor/documents/${v.documentId}/link`).set(bearer(v.token)).expect(200);
    expect(await inPrivate(v.id)).toHaveLength(1);
    const broken = vi.spyOn(asset, 'deleteStrict').mockRejectedValue(new Error('storage down'));
    expect((await t.http().delete(`/api/v1/vendor/documents/${v.documentId}`).set(bearer(v.token)).expect(503)).body.code).toBe('DOCUMENT_DELETE_FAILED');
    expect(await t.prisma.vendorDocument.count({ where: { id: v.documentId } })).toBe(1);
    broken.mockRestore();
    await t.http().delete(`/api/v1/vendor/documents/${v.documentId}`).set(bearer(v.token)).expect(204);
    await t.http().delete('/api/v1/vendor/appeal/documents/0').set(bearer(v.token)).expect(200);
    expect([...(await inPrivate(v.id)), ...(await inAsset(v.id))]).toEqual([]);
  });

  it('a private deletion that fails is finished by the sweep', async () => {
    const v = await vendor('retry');
    const doc = (await uploadDocument(v.token).expect(201)).body as { id: string };
    const keep = (await uploadDocument(v.token).expect(201)).body as { id: string };
    vi.spyOn(priv, 'delete').mockRejectedValueOnce(new Error('storage down'));
    await t.http().delete(`/api/v1/vendor/documents/${doc.id}`).set(bearer(v.token)).expect(204);
    expect(await inPrivate(v.id)).toHaveLength(2);
    const sweep = t.app.get(VendorFilesSweep);
    await sweep.runOnce();
    expect(await inPrivate(v.id)).toHaveLength(2); // the sweep waits a day
    expect(await sweep.runOnce(Date.now() + DAY)).toMatchObject({ failed: 0, refused: 0 });
    const kept = await t.prisma.vendorDocument.findUniqueOrThrow({ where: { id: keep.id } });
    expect(await inPrivate(v.id)).toEqual([kept.key]);
  });

  it('deleting the vendor, as deleting its account does, leaves no file after the sweep', async () => {
    // The sweep deletes nothing when more files lack a row than have one, so somebody else has documents too.
    const other = await vendor('stays');
    for (let i = 0; i < 3; i++) await uploadDocument(other.token).expect(201);
    const v = await vendor('gone');
    await uploadDocument(v.token).expect(201);
    await t.prisma.vendorProfile.update({ where: { id: v.id }, data: { status: VendorStatus.SUSPENDED, decidedAt: new Date() } });
    await uploadAppeal(v.token).expect(201);
    expect(await inPrivate(v.id)).toHaveLength(2);
    await t.prisma.user.delete({ where: { email: v.email } }); // the statement the account hard delete ends with
    expect(await t.prisma.vendorProfile.count({ where: { id: v.id } })).toBe(0);
    await t.app.get(VendorFilesSweep).runOnce();
    await t.app.get(VendorFilesSweep).runOnce(Date.now() + DAY);
    expect(await inPrivate(v.id)).toEqual([]);
    expect(await inPrivate(other.id)).toHaveLength(3);
  });

  it('the move: a dry run changes nothing, a run moves, a second run finds nothing, and the files still open', async () => {
    const v = await oldFiles('move');
    const orphan = `vendors/${v.id}/documents/${newVendorFileKey(v.id, 'documents', 'pdf', Date.now() - DAY).split('/').pop()!}`;
    const logo = `vendors/${v.id}/logo.png`;
    await asset.put(orphan, pdf, 'application/pdf');
    await asset.put(logo, pdf, 'image/png');
    const before = (await inAsset(v.id)).sort();

    const lines: string[] = [];
    const run = (...extra: string[]) =>
      move(['--expect-database', new URL(process.env.DATABASE_URL!).pathname.slice(1), '--expect-bucket', asset.bucket, '--expect-private-bucket', priv.bucket!, ...extra], process.env, {
        ...defaultDeps, out: (l) => lines.push(l), err: (l) => lines.push(l),
      });
    expect(await run()).toBe(0);
    expect((await inAsset(v.id)).sort()).toEqual(before);
    expect(await inPrivate(v.id)).toEqual([]);

    expect(await run('--yes'), lines.join('\n')).toBe(0);
    expect((await inAsset(v.id)).sort()).toEqual([orphan, logo].sort());
    expect(await inPrivate(v.id)).toHaveLength(2);
    await expectPrivateLink((await t.http().get(`/api/v1/vendor/documents/${v.documentId}/link`).set(bearer(v.token)).expect(200)).body.url, v.documentKey);
    await expectPrivateLink((await t.http().get(`/api/v1/admin/vendor-appeals/${v.appealId}/documents/0`).set(bearer(admin)).expect(200)).body.url, v.appealKey);

    expect(await run('--yes', '--delete-unreferenced')).toBe(0);
    expect(await inAsset(v.id)).toEqual([logo]);
    expect(await inPrivate(v.id)).toHaveLength(2);
    expect(lines.at(-1)).toContain('0 old files left in the asset bucket');
    expect(lines.join('\n')).not.toMatch(/vendors\/|vendor-files\/|kimlik|[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  describe('an upload or a removal that goes wrong half-way (GENEL-23)', () => {
    type Run = (tx: Prisma.TransactionClient) => Promise<unknown>;
    type Real = (run: Run, options?: object) => Promise<unknown>;
    type Vendor = Awaited<ReturnType<typeof vendor>>;
    const HOUR = 3_600_000;

    /** The two places where a vendor stores files: how to start, upload, remove the first one, open the first one, and what makes our code refuse. */
    interface Place {
      what: string;
      start(label: string): Promise<Vendor>;
      upload(v: Vendor): ReturnType<typeof uploadDocument>;
      remove(v: Vendor): Promise<{ status: number; body: { code?: string } }>;
      open(v: Vendor): Promise<{ status: number; body: { url: string } }>;
      /** The keys that the rows hold, the first one first. */
      keys(v: Vendor): Promise<string[]>;
      close(v: Vendor): Promise<unknown>;
      /** A row and a file as the code before GENEL-04 left them. */
      plantOld(v: Vendor): Promise<string>;
      /** Takes the row lock that a removal holds, or fails at once while somebody has it. */
      lock(v: Vendor): Promise<unknown>;
    }
    const firstDocument = (v: Vendor) => t.prisma.vendorDocument.findFirstOrThrow({ where: { vendorId: v.id }, orderBy: { createdAt: 'asc' } });
    const oldKey = (v: Vendor, area: string) => `vendors/${v.id}/${area}/${newVendorFileKey(v.id, 'documents', 'pdf', Date.now() - DAY).split('/').pop()!}`;
    const documentsPlace: Place = {
      what: 'a verification document',
      start: vendor,
      upload: (v) => uploadDocument(v.token),
      remove: async (v) => t.http().delete(`/api/v1/vendor/documents/${(await firstDocument(v)).id}`).set(bearer(v.token)),
      open: async (v) => t.http().get(`/api/v1/vendor/documents/${(await firstDocument(v)).id}/link`).set(bearer(v.token)),
      keys: async (v) => (await t.prisma.vendorDocument.findMany({ where: { vendorId: v.id }, orderBy: { createdAt: 'asc' } })).map((d) => d.key),
      close: (v) => t.prisma.vendorProfile.update({ where: { id: v.id }, data: { status: VendorStatus.APPROVED, decidedAt: new Date() } }),
      plantOld: async (v) => {
        const key = oldKey(v, 'documents');
        await asset.put(key, pdf, 'application/pdf', 'private, no-store');
        await t.prisma.vendorDocument.create({ data: { vendorId: v.id, kind: 'AUTHORIZED_ID', key, name: 'kimlik.pdf', size: pdf.length, contentType: 'application/pdf', uploadedById: randomUUID() } });
        return key;
      },
      lock: (v) => t.prisma.$queryRaw`SELECT 1 AS locked FROM vendor_profiles WHERE id = ${v.id} FOR UPDATE NOWAIT`,
    };
    const appealOf = (v: Vendor) => t.prisma.vendorAppeal.findFirstOrThrow({ where: { vendorId: v.id } });
    const appealsPlace: Place = {
      what: 'an appeal file',
      start: async (label) => {
        const v = await suspended(label);
        await t.http().put('/api/v1/vendor/appeal').set(bearer(v.token)).send({ message: 'taslak' }).expect(200);
        return v;
      },
      upload: (v) => uploadAppeal(v.token),
      remove: async (v) => t.http().delete('/api/v1/vendor/appeal/documents/0').set(bearer(v.token)),
      open: async (v) => t.http().get(`/api/v1/vendor/appeal/documents/${(await appealOf(v)).id}/0`).set(bearer(v.token)),
      keys: async (v) => ((await appealOf(v)).documents as unknown as { key: string }[]).map((d) => d.key),
      close: (v) => t.prisma.vendorAppeal.updateMany({ where: { vendorId: v.id }, data: { status: 'SUBMITTED', submittedAt: new Date() } }),
      plantOld: async (v) => {
        const key = oldKey(v, 'appeals');
        await asset.put(key, pdf, 'application/pdf');
        await t.prisma.vendorAppeal.updateMany({ where: { vendorId: v.id }, data: { documents: [{ key, name: 'eski.pdf', size: pdf.length, contentType: 'application/pdf' }] } });
        return key;
      },
      lock: (v) => t.prisma.$queryRaw`SELECT 1 AS locked FROM vendor_appeals WHERE vendor_id = ${v.id} FOR UPDATE NOWAIT`,
    };
    const places = [documentsPlace, appealsPlace];

    const records = async (v: Vendor) =>
      (await t.prisma.pendingFileDeletion.findMany({ where: { bucket: FileBucket.PRIVATE, target: { startsWith: `vendor-files/${v.id}/` } } })).map((r) => r.target).sort();
    /** The daily job, two hours from now: what was recorded in the test is due. */
    const job = () => t.app.get(PendingFileDeletionsService).finish(new Date(Date.now() + 2 * HOUR));
    /** The next `put` in the private bucket is answered by `then`, which gets the real one. */
    const onNextPut = (then: (real: () => Promise<string>) => Promise<string>) => {
      const real = priv.put.bind(priv);
      vi.spyOn(priv, 'put').mockImplementationOnce(async (...args) => then(() => real(...args)));
    };
    /** The next `put` in the private bucket waits: `started` when it is asked for, and it is written when `arrive` is called. */
    const holdNextPut = () => {
      let arrive = () => {};
      let begun = () => {};
      const gate = new Promise<void>((resolve) => (arrive = resolve));
      const started = new Promise<void>((resolve) => (begun = resolve));
      onNextPut(async (real) => (begun(), await gate, real()));
      return { started, arrive };
    };
    /** The next transaction ends like this. */
    const nextTransaction = (how: (real: Real, run: Run) => Promise<unknown>) => {
      const real = t.prisma.$transaction.bind(t.prisma) as unknown as Real;
      vi.spyOn(t.prisma, '$transaction').mockImplementationOnce(((run: Run) => how(real, run)) as never);
    };
    /** The upload's own transaction, the first one after its file is stored, ends like this. */
    const uploadEnds = (how: (real: Real, run: Run) => Promise<unknown>) =>
      onNextPut(async (put) => {
        const key = await put();
        nextTransaction(how);
        return key;
      });
    const lostAnswer = async (real: Real, run: Run) => {
      await real(run);
      throw new Error('connection lost');
    };
    const notCommitted = (real: Real, run: Run) =>
      real(async (tx) => {
        await run(tx);
        throw new Error('connection lost');
      });
    /** Deletes in the private bucket fail, and the error text names the key. */
    const privateDeletesFail = () => vi.spyOn(priv, 'delete').mockImplementation(async (key) => {
      throw new Error(`private bucket down for ${key}`);
    });

    /**
     * Every line of a logger, with its context. Left out: the line that HttpExceptionFilter (context `Http`) has always written for an
     * answer of 500 or more. It holds the error as it came, so also a storage error's own text.
     */
    const said: { context: unknown; args: unknown[] }[] = [];
    const lines = () => JSON.stringify(said.filter((line) => line.context !== 'Http'), (_key, value: unknown) => (value instanceof Error ? `${value.name}: ${value.message}` : value));
    beforeEach(() => {
      said.length = 0;
      for (const level of ['log', 'warn', 'error', 'debug'] as const)
        vi.spyOn(Logger.prototype, level).mockImplementation(function (this: Logger, ...args: unknown[]) {
          said.push({ context: (this as unknown as { context?: string }).context, args });
        });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      expect(lines()).not.toMatch(/vendor-files\/|vendors\/|\.pdf|[0-9a-f]{8}-[0-9a-f]{4}-/);
    });

    it('the check of the log lines sees the text of an error, whatever the line says', () => {
      new Logger('Some service').warn(new Error('down for vendor-files/x'));
      expect(lines()).toContain('down for vendor-files/x');
      said.length = 0;
    });

    describe.each(places)('$what', (place) => {
      it('uploaded, committed, answer lost: the file stays, also after the job, and opens', async () => {
        const v = await place.start('lost');
        uploadEnds(lostAnswer);
        await place.upload(v).expect(500);
        const [key] = await place.keys(v);
        expect(key).toBeDefined();
        expect(await inPrivate(v.id)).toEqual([key]);
        await job();
        expect([await records(v), await inPrivate(v.id)]).toEqual([[], [key]]);
        await expectPrivateLink((await place.open(v)).body.url);
      });

      it('uploaded, not committed: the job deletes the file', async () => {
        const v = await place.start('rollback');
        uploadEnds(notCommitted);
        await place.upload(v).expect(500);
        expect(await place.keys(v)).toEqual([]);
        expect(await inPrivate(v.id)).toHaveLength(1);
        expect(await records(v)).toEqual(await inPrivate(v.id));
        await job();
        expect([await records(v), await inPrivate(v.id)]).toEqual([[], []]);
      });

      it('refused after its file was stored: the file goes at once', async () => {
        const v = await place.start('refused');
        onNextPut(async (put) => {
          const key = await put();
          await place.close(v);
          return key;
        });
        await place.upload(v).expect(409);
        expect([await place.keys(v), await records(v), await inPrivate(v.id)]).toEqual([[], [], []]);
      });

      it('refused, and the file cannot be deleted: the job deletes it', async () => {
        const v = await place.start('refused-down');
        onNextPut(async (put) => {
          const key = await put();
          await place.close(v);
          return key;
        });
        const down = privateDeletesFail();
        await place.upload(v).expect(409);
        await job(); // still down: the record waits
        down.mockRestore();
        expect(await inPrivate(v.id)).toHaveLength(1);
        expect(await records(v)).toEqual(await inPrivate(v.id));
        await job();
        expect([await records(v), await inPrivate(v.id)]).toEqual([[], []]);
      });

      it('storage fails during the upload: no row, and a write that arrives later goes with the job', async () => {
        const v = await place.start('put-fails');
        await place.upload(v).expect(201);
        const kept = await inPrivate(v.id);
        let arrives: () => Promise<string> = async () => '';
        onNextPut(async (real) => {
          arrives = real;
          throw new Error('timed out');
        });
        await place.upload(v).expect(500);
        expect(await place.keys(v)).toEqual(kept);
        await arrives();
        expect(await inPrivate(v.id)).toHaveLength(2);
        await job();
        expect([await records(v), await inPrivate(v.id)]).toEqual([[], kept]);
      });

      it('removed while storage fails, or with a lost answer: the job deletes the file and not the other one', async () => {
        for (const lost of [false, true]) {
          const v = await place.start(`remove-${lost ? 'lost' : 'down'}`);
          await place.upload(v).expect(201);
          await place.upload(v).expect(201);
          const [gone, kept] = await place.keys(v);
          const down = lost ? null : privateDeletesFail();
          if (lost) nextTransaction(lostAnswer);
          const { status } = await place.remove(v);
          if (lost) expect(status).toBe(500);
          else expect([200, 204]).toContain(status);
          down?.mockRestore();
          expect([await place.keys(v), await records(v)]).toEqual([[kept], [gone]]);
          expect(await inPrivate(v.id)).toHaveLength(2);
          await job();
          expect([await records(v), await inPrivate(v.id)]).toEqual([[], [kept]]);
        }
      });

      it('removed while storage works: neither file nor record is left', async () => {
        const v = await place.start('remove');
        await place.upload(v).expect(201);
        expect([200, 204]).toContain((await place.remove(v)).status);
        expect([await place.keys(v), await records(v), await inPrivate(v.id)]).toEqual([[], [], []]);
      });

      it('an old file whose removal is not committed: the row stays and the file still opens, also after the job', async () => {
        const v = await place.start('old-rollback');
        const key = await place.plantOld(v);
        nextTransaction(notCommitted);
        expect((await place.remove(v)).status).toBe(500);
        expect([await place.keys(v), await records(v)]).toEqual([[key], []]);
        await job();
        const link = await place.open(v);
        expect(link.status).toBe(200);
        await expectPrivateLink(link.body.url, key);
        expect([200, 204]).toContain((await place.remove(v)).status);
        expect([await place.keys(v), await inPrivate(v.id), await inAsset(v.id)]).toEqual([[], [], []]);
        expect(await records(v)).toHaveLength(1); // a copy may still arrive: the job deletes the key once more
        await job();
        expect(await records(v)).toEqual([]);
      });

      it.each([['a removal', 'remove'], ['an opening', 'open']] as const)('an old file: the copy of %s arrives after another removal is done, and goes with the job', async (_what, act) => {
        const v = await place.start(`old-late-${act}`);
        await place.plantOld(v);
        const late = holdNextPut();
        const first = place[act](v);
        await late.started;
        await vi.waitFor(() => place.lock(v), { timeout: 10_000, interval: 100 }); // a removal that holds the row ends by itself first
        expect([200, 204]).toContain((await place.remove(v)).status);
        expect([await place.keys(v), await inPrivate(v.id), await inAsset(v.id)]).toEqual([[], [], []]);
        late.arrive();
        await first;
        expect(await inPrivate(v.id)).toHaveLength(1);
        expect(await records(v)).toEqual(await inPrivate(v.id));
        await job();
        expect([await records(v), await inPrivate(v.id)]).toEqual([[], []]);
      });

      it('an old file is copied before the row is locked; a copy that fails answers 503 and changes nothing', async () => {
        const v = await place.start('old-copy');
        const key = await place.plantOld(v);
        onNextPut(async () => {
          throw new Error(`private bucket down for ${key}`);
        });
        const failed = await place.remove(v);
        expect([failed.status, failed.body.code]).toEqual([503, 'DOCUMENT_DELETE_FAILED']);
        expect([await place.keys(v), await inAsset(v.id), await records(v)]).toEqual([[key], [key], []]);
        let free: unknown = 'not asked';
        onNextPut(async (real) => {
          free = await place.lock(v).then(() => 'free', () => 'locked');
          return real();
        });
        expect([200, 204]).toContain((await place.remove(v)).status);
        expect(free).toBe('free');
      });

      it('an old file whose removal is committed but the answer is lost: nothing is left after the job', async () => {
        const v = await place.start('old-lost');
        await place.plantOld(v);
        nextTransaction(lostAnswer);
        expect((await place.remove(v)).status).toBe(500);
        expect(await place.keys(v)).toEqual([]);
        await job();
        expect([await records(v), await inPrivate(v.id), await inAsset(v.id)]).toEqual([[], [], []]);
      });

      it('private storage off: an upload leaves no record, a new file can be removed and waits for the job, an old one stays', async () => {
        const [v, old] = [await place.start('off'), await place.start('off-old')];
        await place.upload(v).expect(201);
        const [gone] = await place.keys(v);
        const oldFile = await place.plantOld(old);
        const off = vi.spyOn(priv, 'enabled', 'get').mockReturnValue(false);
        const deleted = privateDeletesFail(); // as the service answers while it is off
        expect((await place.upload(v).expect(503)).body.code).toBe('PRIVATE_STORAGE_OFF');
        expect(await records(v)).toEqual([]);
        expect([200, 204]).toContain((await place.remove(v)).status);
        const refused = await place.remove(old);
        expect([refused.status, refused.body.code]).toEqual([503, 'PRIVATE_STORAGE_OFF']);
        await job();
        off.mockRestore();
        deleted.mockRestore();
        expect([await place.keys(v), await records(v)]).toEqual([[], [gone]]);
        expect([await place.keys(old), await inAsset(old.id)]).toEqual([[oldFile], [oldFile]]);
        await job();
        expect([await records(v), await inPrivate(v.id)]).toEqual([[], []]);
      });
    });

    it('an appeal whose list changes while the old file is copied: only the entry in the locked row counts', async () => {
      const entry = (key: string) => ({ key, name: 'eski.pdf', size: pdf.length, contentType: 'application/pdf' });
      const setList = (v: Vendor, keys: string[]) => t.prisma.vendorAppeal.updateMany({ where: { vendorId: v.id }, data: { documents: keys.map(entry) } });
      const v = await appealsPlace.start('old-shift');
      const first = await appealsPlace.plantOld(v);
      const second = await appealsPlace.plantOld(v);
      await setList(v, [first, second]);
      onNextPut(async (real) => (await setList(v, [second]), real())); // the first one was removed meanwhile
      const res = await appealsPlace.remove(v);
      expect([res.status, res.body.code]).toEqual([503, 'DOCUMENT_DELETE_FAILED']); // the second one has no private copy yet
      expect([await appealsPlace.keys(v), await records(v)]).toEqual([[second], []]);
      expect((await inAsset(v.id)).sort()).toEqual([first, second].sort());
      expect((await appealsPlace.remove(v)).status).toBe(200);
      expect([await appealsPlace.keys(v), await inAsset(v.id)]).toEqual([[], [first]]);
    });

    it('a decided application: removing an old document is refused as before, without a copy', async () => {
      const v = await documentsPlace.start('old-decided');
      const key = await documentsPlace.plantOld(v);
      await documentsPlace.close(v);
      const copied = vi.spyOn(priv, 'put');
      const res = await documentsPlace.remove(v);
      expect([res.status, res.body.code]).toEqual([409, 'VENDOR_NOT_PENDING']);
      expect(copied).not.toHaveBeenCalled();
      expect(await inAsset(v.id)).toEqual([key]);
    });
  });
});
