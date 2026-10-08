import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, unique, type TestApp } from './helpers/app';

/** V18 store profile and V25 store locations: identity, service terms, opening hours, pin verification. */
describe('Store profile and locations', () => {
  let t: TestApp;
  let admin: string;
  let a: string;
  let b: string;
  const stamp = unique('vs');
  const vendorIds: string[] = [];
  const emails: string[] = [];

  async function approvedVendor(label: string): Promise<string> {
    const v = await registerVendor(t, `Test Vendor ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return loginAs(t, v.email, v.password);
  }

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    a = await approvedVendor('A');
    b = await approvedVendor('B');
  });

  afterAll(async () => {
    await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    await t.close();
  });

  describe('profile (V18)', () => {
    it('saves identity, contact and service terms; empty text clears a field', async () => {
      const saved = await t
        .http()
        .patch('/api/v1/vendor/profile')
        .set(bearer(a))
        .send({
          description: 'Yerel üretim mobilya.',
          contactPhone: '+90 212 555 44 18',
          websiteUrl: 'magaza.example.com',
          prepTime: '2–5 iş günü',
          returnPeriod: '14 gün',
          deliveryRegions: 'Türkiye geneli',
          returnTerms: 'Kullanılmamış ürünler iade edilir.',
        })
        .expect(200);
      expect(saved.body.prepTime).toBe('2–5 iş günü');
      expect(saved.body.descriptionMax).toBe(500);
      const cleared = await t.http().patch('/api/v1/vendor/profile').set(bearer(a)).send({ websiteUrl: '', returnTerms: '  ' }).expect(200);
      expect(cleared.body.websiteUrl).toBeNull();
      expect(cleared.body.returnTerms).toBeNull();
      expect(cleared.body.prepTime).toBe('2–5 iş günü');
      const read = await t.http().get('/api/v1/vendor/profile').set(bearer(a)).expect(200);
      expect(read.body.contactPhone).toBe('+90 212 555 44 18');
      const other = await t.http().get('/api/v1/vendor/profile').set(bearer(b)).expect(200);
      expect(other.body.prepTime).toBeNull();
    });

    it('validates length and e-mail; contact options are booleans from a fixed set', async () => {
      await t.http().patch('/api/v1/vendor/profile').set(bearer(a)).send({ description: 'x'.repeat(501) }).expect(400);
      await t.http().patch('/api/v1/vendor/profile').set(bearer(a)).send({ contactEmail: 'not-an-email' }).expect(400);
      const prefs = await t.http().patch('/api/v1/vendor/profile').set(bearer(a)).send({ contactPrefs: { website: false } }).expect(200);
      expect(prefs.body.contactPrefs).toEqual({ inquiry: true, directions: true, website: false });
      const bad = await t.http().patch('/api/v1/vendor/profile').set(bearer(a)).send({ contactPrefs: { fax: true } }).expect(400);
      expect(bad.body.code).toBe('PREFS_INVALID');
    });

    it('re-encodes a logo and a cover and refuses non-images', async () => {
      const png = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#88aa99' } }).png().toBuffer();
      const logo = await t.http().post('/api/v1/vendor/profile/images/logo').set(bearer(a)).attach('file', png, 'logo.png').expect(201);
      expect(logo.body.logoUrl).toContain('.jpg');
      const cover = await t.http().post('/api/v1/vendor/profile/images/cover').set(bearer(a)).attach('file', png, 'cover.png').expect(201);
      expect(cover.body.coverUrl).toContain('.jpg');
      const bad = await t.http().post('/api/v1/vendor/profile/images/logo').set(bearer(a)).attach('file', Buffer.from('not an image'), 'x.png').expect(400);
      expect(bad.body.code).toBe('IMAGE_INVALID');
      await t.http().post('/api/v1/vendor/profile/images/banner').set(bearer(a)).attach('file', png, 'x.png').expect(400);
    });
  });

  describe('locations (V25)', () => {
    let locationId: string;

    beforeAll(async () => {
      const res = await t.http().get('/api/v1/vendor/locations').set(bearer(a)).expect(200);
      locationId = res.body[0].id;
    });

    it('stores opening hours and the appointment flag', async () => {
      const hours = { mon: { open: '10:00', close: '19:00' }, sun: null };
      const res = await t.http().put(`/api/v1/vendor/locations/${locationId}/hours`).set(bearer(a)).send({ openingHours: hours, appointmentOnly: true }).expect(200);
      expect(res.body.openingHours).toEqual(hours);
      expect(res.body.appointmentOnly).toBe(true);
    });

    it('refuses malformed hours and other vendors\' locations', async () => {
      const r1 = await t.http().put(`/api/v1/vendor/locations/${locationId}/hours`).set(bearer(a)).send({ openingHours: { mon: { open: '19:00', close: '10:00' } } }).expect(400);
      expect(r1.body.code).toBe('HOURS_INVALID');
      await t.http().put(`/api/v1/vendor/locations/${locationId}/hours`).set(bearer(a)).send({ openingHours: { funday: null } }).expect(400);
      await t.http().put(`/api/v1/vendor/locations/${locationId}/hours`).set(bearer(b)).send({ openingHours: {} }).expect(404);
      await t.http().post(`/api/v1/vendor/locations/${locationId}/verify`).set(bearer(b)).expect(404);
    });

    it('needs a pin to verify; without a geocoder it reports UNAVAILABLE', async () => {
      await t.prisma.storeLocation.update({ where: { id: locationId }, data: { latitude: null, longitude: null } });
      const noPin = await t.http().post(`/api/v1/vendor/locations/${locationId}/verify`).set(bearer(a)).expect(400);
      expect(noPin.body.code).toBe('NO_PIN');
      await t.http().patch(`/api/v1/vendor/locations/${locationId}`).set(bearer(a)).send({ latitude: 40.99, longitude: 29.03 }).expect(200);
      const res = await t.http().post(`/api/v1/vendor/locations/${locationId}/verify`).set(bearer(a)).expect(201);
      expect(res.body.status).toBe('UNAVAILABLE');
    });

    it('moving the pin clears an earlier verification', async () => {
      await t.prisma.storeLocation.update({ where: { id: locationId }, data: { verifiedAt: new Date(), pinDeviationM: 12 } });
      const moved = await t.http().patch(`/api/v1/vendor/locations/${locationId}`).set(bearer(a)).send({ latitude: 40.995, longitude: 29.03 }).expect(200);
      expect(moved.body.verifiedAt).toBeNull();
      expect(moved.body.pinDeviationM).toBeNull();
    });
  });
});
