import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminToken,
  bearer,
  createTestApp,
  loginAs,
  registerUser,
  registerVendor,
  type TestApp,
} from './helpers/app';

/**
 * FR-ACC-13 / NFR-SEC-03 / NFR-SEC-09: authenticated as vendor A, every read and write
 * addressed to a resource owned by vendor B answers 404, including by direct id
 * manipulation, and the attempt is logged.
 */
describe('tenant isolation and admin approval (FR-ACC-13, FR-ADM-01)', () => {
  let t: TestApp;
  let admin: string;
  let a: Awaited<ReturnType<typeof registerVendor>>;
  let b: Awaited<ReturnType<typeof registerVendor>>;
  let aToken: string;
  let bLocationId: string;
  let aLocationId: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    a = await registerVendor(t, 'Vendor A');
    b = await registerVendor(t, 'Vendor B');
    const rowOf = async (email: string) =>
      (await t.http().get('/api/v1/admin/vendors').query({ status: 'PENDING', q: email }).set(bearer(admin)).expect(200)).body.items[0];
    const aRow = await rowOf(a.email);
    const bRow = await rowOf(b.email);
    await t.http().post(`/api/v1/admin/vendors/${aRow.id}/approve`).set(bearer(admin)).send({}).expect(201);
    await t
      .http()
      .post(`/api/v1/admin/vendors/${bRow.id}/reject`)
      .set(bearer(admin))
      .send({ reason: 'Eksik belge' })
      .expect(201);
    // Re-login so the access token carries the new vendor status.
    aToken = await loginAs(t, a.email, a.password);
    const aLocs = await t.http().get('/api/v1/vendor/locations').set(bearer(aToken)).expect(200);
    const bLocs = await t.http().get('/api/v1/vendor/locations').set(bearer(b.accessToken)).expect(200);
    aLocationId = aLocs.body[0].id;
    bLocationId = bLocs.body[0].id;
  });

  afterAll(async () => {
    await t.close();
  });

  it('admin decisions are reflected in vendor status', async () => {
    const meA = await t.http().get('/api/v1/vendor/me').set(bearer(aToken)).expect(200);
    const meB = await t.http().get('/api/v1/vendor/me').set(bearer(b.accessToken)).expect(200);
    expect(meA.body.status).toBe('APPROVED');
    expect(meB.body.status).toBe('REJECTED');
    expect(meB.body.decisionReason).toBe('Eksik belge');
  });

  it('reject requires a reason', async () => {
    const v = await registerVendor(t, 'Vendor C');
    const pending = await t.http().get('/api/v1/admin/vendors').query({ status: 'PENDING', q: v.email }).set(bearer(admin)).expect(200);
    const row = pending.body.items.find((x: { user: { email: string } }) => x.user.email === v.email);
    await t.http().post(`/api/v1/admin/vendors/${row.id}/reject`).set(bearer(admin)).send({}).expect(400);
  });

  it('vendor A can read and update its own location', async () => {
    await t.http().get(`/api/v1/vendor/locations/${aLocationId}`).set(bearer(aToken)).expect(200);
    const upd = await t
      .http()
      .patch(`/api/v1/vendor/locations/${aLocationId}`)
      .set(bearer(aToken))
      .send({ name: 'Ana Mağaza' })
      .expect(200);
    expect(upd.body.name).toBe('Ana Mağaza');
  });

  it("vendor A cannot read, update or delete vendor B's location (404) and the attempt is logged", async () => {
    const before = await t.prisma.tenantAccessLog.count();
    await t.http().get(`/api/v1/vendor/locations/${bLocationId}`).set(bearer(aToken)).expect(404);
    await t
      .http()
      .patch(`/api/v1/vendor/locations/${bLocationId}`)
      .set(bearer(aToken))
      .send({ name: 'hacked' })
      .expect(404);
    await t.http().delete(`/api/v1/vendor/locations/${bLocationId}`).set(bearer(aToken)).expect(404);
    const after = await t.prisma.tenantAccessLog.count();
    expect(after - before).toBe(3);
    const untouched = await t.prisma.storeLocation.findUniqueOrThrow({ where: { id: bLocationId } });
    expect(untouched.name).toBe('Merkez');
  });

  it('a vendor keeps at least one location', async () => {
    await t.http().delete(`/api/v1/vendor/locations/${aLocationId}`).set(bearer(aToken)).expect(400);
    const created = await t
      .http()
      .post('/api/v1/vendor/locations')
      .set(bearer(aToken))
      .send({ name: 'Şube', address: 'Bağdat Cad. 100', city: 'İstanbul' })
      .expect(201);
    await t.http().delete(`/api/v1/vendor/locations/${created.body.id}`).set(bearer(aToken)).expect(204);
  });

  it('an end user cannot reach tenant routes at all', async () => {
    const u = await registerUser(t);
    await t.http().get(`/api/v1/vendor/locations/${aLocationId}`).set(bearer(u.accessToken)).expect(403);
  });

  it('admin, and only admin, sees every tenant', async () => {
    // Newest first, so the two vendors this suite registered are on the first page.
    const all = await t.http().get('/api/v1/admin/vendors').set(bearer(admin)).expect(200);
    const emails = all.body.items.map((v: { user: { email: string } }) => v.user.email);
    expect(emails).toEqual(expect.arrayContaining([a.email, b.email]));
    await t.http().get('/api/v1/admin/vendors').set(bearer(aToken)).expect(403);
  });
});
