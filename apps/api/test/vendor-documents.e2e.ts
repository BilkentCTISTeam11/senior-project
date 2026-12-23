import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrivateStorageService } from '../src/storage/private-storage.service';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// Registers more vendors than the registration throttle (5/min) allows; the config is read at import time.
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');

/** V02 Başvuru belgeleri: the applicant uploads verification documents that the team reviews on A27. */
describe('vendor verification documents (V02)', () => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('vdoc');
  const userEmails: string[] = [];
  const vendorIds: string[] = [];

  async function vendor(label: string) {
    const v = await registerVendor(t, `Vendor Docs ${stamp} ${label}`);
    userEmails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    return { id: me.body.id as string, email: v.email, password: v.password, token: v.accessToken };
  }

  const upload = (token: string, kind: string, body: Buffer = pdf, name = 'vergi_levhası.pdf') =>
    t.http().post('/api/v1/vendor/documents').set(bearer(token)).field('kind', kind).attach('file', body, name);

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
  });

  afterAll(async () => {
    // Uploaded files live in the bucket, not in the rows the user cascade removes.
    const storage = t.app.get(PrivateStorageService);
    const docs = await t.prisma.vendorDocument.findMany({ where: { vendorId: { in: vendorIds } }, select: { key: true } });
    await Promise.all(docs.map((d) => storage.delete(d.key).catch(() => undefined)));
    await t.prisma.$transaction([
      t.prisma.$executeRawUnsafe(`SET LOCAL keyif.audit_maintenance = 'on'`),
      t.prisma.adminAuditLog.deleteMany({ where: { targetId: { in: vendorIds } } }),
    ]);
    await t.prisma.user.deleteMany({ where: { email: { in: userEmails } } });
    await t.close();
  });

  it('the owner uploads checked documents while pending; lists carry no URL; the limit holds under concurrency', async () => {
    const v = await vendor('docs');
    const notPdf = await upload(v.token, 'TAX_CERTIFICATE', Buffer.from('MZ not a pdf'), 'virus.pdf').expect(400);
    expect(notPdf.body.code).toBe('FILE_TYPE');
    await upload(v.token, 'NOT_A_KIND').expect(400);
    await t.http().get('/api/v1/vendor/documents').expect(401);

    const first = await upload(v.token, 'TAX_CERTIFICATE').expect(201);
    expect(first.body).toMatchObject({ kind: 'TAX_CERTIFICATE', name: 'vergi_levhası.pdf', contentType: 'application/pdf' });
    expect(first.body.url).toBeUndefined();
    expect(first.body.key).toBeUndefined();
    for (const kind of ['SIGNATURE_CIRCULAR', 'AUTHORIZED_ID', 'OTHER']) await upload(v.token, kind).expect(201);

    // Four stored, three concurrent uploads for the last slot: exactly one wins.
    const race = await Promise.all([upload(v.token, 'OTHER'), upload(v.token, 'OTHER'), upload(v.token, 'OTHER')]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 400, 400]);
    expect(await t.prisma.vendorDocument.count({ where: { vendorId: v.id } })).toBe(5);

    const list = await t.http().get('/api/v1/vendor/documents').set(bearer(v.token)).expect(200);
    expect(list.body).toMatchObject({ maxDocuments: 5, editable: true, request: null });
    expect(JSON.stringify(list.body)).not.toMatch(/"(url|key)"/);
    const link = await t.http().get(`/api/v1/vendor/documents/${first.body.id}/link`).set(bearer(v.token)).expect(200);
    expect((await fetch(link.body.url)).status).toBe(200);

    const removable = list.body.documents[4].id;
    await t.http().delete(`/api/v1/vendor/documents/${removable}`).set(bearer(v.token)).expect(204);
    await t.http().delete(`/api/v1/vendor/documents/${removable}`).set(bearer(v.token)).expect(404);

    // Another vendor cannot reach these documents.
    const other = await vendor('docs-other');
    await t.http().get(`/api/v1/vendor/documents/${first.body.id}/link`).set(bearer(other.token)).expect(404);
    await t.http().delete(`/api/v1/vendor/documents/${first.body.id}`).set(bearer(other.token)).expect(404);

    // The admin opens an uploaded document through a short-lived link (A27).
    const adminLink = await t.http().get(`/api/v1/admin/vendors/${v.id}/documents/${first.body.id}/link`).set(bearer(admin)).expect(200);
    expect((await fetch(adminLink.body.url)).status).toBe(200);

    // Decided applications keep their documents frozen.
    await t.http().post(`/api/v1/admin/vendors/${v.id}/approve`).set(bearer(admin)).send({}).expect(201);
    const frozen = await upload(v.token, 'OTHER').expect(409);
    expect(frozen.body.code).toBe('VENDOR_NOT_PENDING');
    await t.http().delete(`/api/v1/vendor/documents/${first.body.id}`).set(bearer(v.token)).expect(409);
    const after = await t.http().get('/api/v1/vendor/documents').set(bearer(v.token)).expect(200);
    expect(after.body.editable).toBe(false);
  });

  it('only the owner manages documents (an invited member gets 403)', async () => {
    const v = await vendor('member');
    const staff = await registerUser(t);
    userEmails.push(staff.email);
    const user = await t.prisma.user.update({ where: { email: staff.email }, data: { role: 'VENDOR_USER' } });
    await t.prisma.vendorMember.create({ data: { vendorId: v.id, userId: user.id, role: 'MEMBER' } });
    const memberToken = await loginAs(t, staff.email, staff.password);
    const res = await upload(memberToken, 'OTHER').expect(403);
    expect(res.body.code).toBe('VENDOR_OWNER_ONLY');
  });

  it('a document request from the team shows on V02', async () => {
    const v = await vendor('request');
    await t
      .http()
      .post(`/api/v1/admin/vendors/${v.id}/request-documents`)
      .set(bearer(admin))
      .send({ note: 'İmza sirkülerini ekleyin.' })
      .expect(201);
    const seen = await t.http().get('/api/v1/vendor/documents').set(bearer(v.token)).expect(200);
    expect(seen.body.request).toMatchObject({ note: 'İmza sirkülerini ekleyin.' });
  });
});
