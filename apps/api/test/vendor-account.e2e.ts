import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminToken, bearer, createTestApp, loginAs, registerVendor, unique, type TestApp } from './helpers/app';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');

/** Faz 6: plan & quota (V27), team & notifications (V19), account decision & appeal (V30), campaigns (V17). */
describe('Vendor account: plan, team, appeal, campaigns', () => {
  let t: TestApp;
  let admin: string;
  let a: string;
  let b: string;
  let aVendorId: string;
  let bVendorId: string;
  let categoryId: string;
  const stamp = unique('va');
  const vendorIds: string[] = [];
  const emails: string[] = [];
  const products: string[] = [];

  async function approvedVendor(label: string): Promise<{ token: string; vendorId: string }> {
    const v = await registerVendor(t, `Test Vendor ${stamp} ${label}`);
    emails.push(v.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(v.accessToken)).expect(200);
    vendorIds.push(me.body.id);
    await t.http().post(`/api/v1/admin/vendors/${me.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { token: await loginAs(t, v.email, v.password), vendorId: me.body.id as string };
  }

  const newProduct = async (token: string, name: string, activate = true): Promise<string> => {
    const res = await t
      .http()
      .post('/api/v1/vendor/products')
      .set(bearer(token))
      .send({ name, categoryId, price: 100, width: 1, depth: 1, height: 1, anchorType: 'FLOOR' })
      .expect(201);
    products.push(res.body.id);
    if (activate) await t.prisma.product.update({ where: { id: res.body.id }, data: { status: 'ACTIVE' } });
    return res.body.id as string;
  };

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    const leaf = await t.prisma.category.create({ data: { name: `Yaprak ${stamp}`, slug: `yaprak-${stamp}`, depth: 2 } });
    categoryId = leaf.id;
    ({ token: a, vendorId: aVendorId } = await approvedVendor('A'));
    ({ token: b, vendorId: bVendorId } = await approvedVendor('B'));
  });

  afterAll(async () => {
    if (!t) return;
    try {
      await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
      await t.prisma.user.deleteMany({ where: { email: { in: [...emails, ...emails.map((e) => `team-${e}`)] } } });
      if (categoryId) await t.prisma.category.deleteMany({ where: { id: categoryId } });
    } finally {
      await t.close();
    }
  });

  describe('plan and quota (V27)', () => {
    it('lists the vendor plans with this month\'s usage', async () => {
      const res = await t.http().get('/api/v1/vendor/plan').set(bearer(a)).expect(200);
      expect(res.body.plans.length).toBeGreaterThanOrEqual(2);
      expect(res.body.plans.every((p: { code: string }) => p.code.startsWith('vendor_'))).toBe(true);
      const lines = Object.fromEntries(res.body.usage.map((u: { key: string }) => [u.key, u]));
      expect(Object.keys(lines).sort()).toEqual(['ai', 'models', 'products', 'visualSearch']);
      expect(lines.ai.used).toBe(0);
      expect(lines.ai.limit).toBeGreaterThan(0);
      expect(res.body.currentPlanId).toBeTruthy();
    });

    it('counts AI generations and model requests spent this month', async () => {
      const productId = await newProduct(a, `Sehpa ${stamp}`);
      await t.prisma.vendorAiUsage.create({ data: { vendorId: aVendorId, productId, kind: 'description' } });
      const res = await t.http().get('/api/v1/vendor/plan').set(bearer(a)).expect(200);
      expect(res.body.usage.find((u: { key: string }) => u.key === 'ai').used).toBe(1);
      const other = await t.http().get('/api/v1/vendor/plan').set(bearer(b)).expect(200);
      expect(other.body.usage.find((u: { key: string }) => u.key === 'ai').used).toBe(0);
    });
  });

  describe('team and notifications (V19)', () => {
    let inviteId: string;
    const colleague = () => `team-${emails[0]}`;

    it('the owner invites a colleague; the invite appears pending', async () => {
      const res = await t.http().post('/api/v1/vendor/team/invites').set(bearer(a)).send({ name: 'Emre Aydın', email: colleague(), jobTitle: 'Ürün yöneticisi' }).expect(201);
      inviteId = res.body.id;
      const team = await t.http().get('/api/v1/vendor/team').set(bearer(a)).expect(200);
      expect(team.body.members).toHaveLength(1);
      expect(team.body.members[0].role).toBe('OWNER');
      expect(team.body.invites.map((i: { email: string }) => i.email)).toContain(colleague().toLowerCase());
      const again = await t.http().post('/api/v1/vendor/team/invites').set(bearer(a)).send({ name: 'Emre', email: colleague() }).expect(409);
      expect(again.body.code).toBe('INVITE_PENDING');
    });

    it('rejects an e-mail that already has an account', async () => {
      const res = await t.http().post('/api/v1/vendor/team/invites').set(bearer(a)).send({ name: 'Başka', email: emails[1] }).expect(409);
      expect(res.body.code).toBe('EMAIL_TAKEN');
    });

    it('the colleague accepts the link, joins as MEMBER and cannot manage the team', async () => {
      const raw = `invite-${stamp}`;
      await t.prisma.vendorInvite.update({ where: { id: inviteId }, data: { tokenHash: sha256(raw) } });
      const info = await t.http().get(`/api/v1/auth/vendor-invites/${raw}`).expect(200);
      expect(info.body.email).toBe(colleague().toLowerCase());
      const bad = await t.http().post('/api/v1/auth/vendor-invites/accept').send({ token: 'nope', password: 'password123' }).expect(400);
      expect(bad.body.code).toBe('TOKEN_INVALID');
      const accepted = await t.http().post('/api/v1/auth/vendor-invites/accept').send({ token: raw, password: 'password123' }).expect(201);
      const member = accepted.body.accessToken as string;

      const me = await t.http().get('/api/v1/vendor/me').set(bearer(member)).expect(200);
      expect(me.body.id).toBe(aVendorId);
      expect(me.body.memberRole).toBe('MEMBER');
      const denied = await t.http().post('/api/v1/vendor/team/invites').set(bearer(member)).send({ name: 'Üçüncü', email: `x-${colleague()}` }).expect(403);
      expect(denied.body.code).toBe('VENDOR_OWNER_ONLY');
      // The link is single use.
      await t.http().post('/api/v1/auth/vendor-invites/accept').send({ token: raw, password: 'password123' }).expect(400);

      const team = await t.http().get('/api/v1/vendor/team').set(bearer(a)).expect(200);
      expect(team.body.members).toHaveLength(2);
      expect(team.body.invites).toHaveLength(0);
    });

    it('saves notification preferences per member and validates them', async () => {
      const first = await t.http().get('/api/v1/vendor/team/notifications').set(bearer(a)).expect(200);
      expect(first.body.prefs.newInquiry).toBe('email_panel');
      await t.http().put('/api/v1/vendor/team/notifications').set(bearer(a)).send({ prefs: { newInquiry: 'off' } }).expect(200);
      const after = await t.http().get('/api/v1/vendor/team/notifications').set(bearer(a)).expect(200);
      expect(after.body.prefs.newInquiry).toBe('off');
      const bad = await t.http().put('/api/v1/vendor/team/notifications').set(bearer(a)).send({ prefs: { newInquiry: 'carrier-pigeon' } }).expect(400);
      expect(bad.body.code).toBe('PREFS_INVALID');
    });

    it('removing a member ends their access; the owner cannot be removed; other vendors get 404', async () => {
      const team = await t.http().get('/api/v1/vendor/team').set(bearer(a)).expect(200);
      const owner = team.body.members.find((m: { role: string }) => m.role === 'OWNER');
      const member = team.body.members.find((m: { role: string }) => m.role === 'MEMBER');
      const ownerDel = await t.http().delete(`/api/v1/vendor/team/members/${owner.id}`).set(bearer(a)).expect(400);
      expect(ownerDel.body.code).toBe('OWNER_CANNOT_BE_REMOVED');
      await t.http().delete(`/api/v1/vendor/team/members/${member.id}`).set(bearer(b)).expect(404);
      const colleagueToken = await loginAs(t, colleague(), 'password123');
      await t.http().delete(`/api/v1/vendor/team/members/${member.id}`).set(bearer(a)).expect(204);
      const after = await t.http().get('/api/v1/vendor/me').set(bearer(colleagueToken)).expect(403);
      // The web app ends the session on this code instead of showing an error.
      expect(after.body.code).toBe('VENDOR_MEMBERSHIP_ENDED');
    });

    it('a removed member can be invited again and joins with their own password', async () => {
      // The account is still there (no team any more), yet the address is no longer "taken".
      const again = await t.http().post('/api/v1/vendor/team/invites').set(bearer(a)).send({ name: 'Emre Aydın', email: colleague() }).expect(201);
      const raw = `reinvite-${stamp}`;
      await t.prisma.vendorInvite.update({ where: { id: again.body.id }, data: { tokenHash: sha256(raw) } });
      const info = await t.http().get(`/api/v1/auth/vendor-invites/${raw}`).expect(200);
      expect(info.body.existingAccount).toBe(true);
      // An invitation alone does not open the account: the password has to be the account's own.
      const wrong = await t.http().post('/api/v1/auth/vendor-invites/accept').send({ token: raw, password: 'not-the-password' }).expect(401);
      expect(wrong.body.code).toBe('INVITE_PASSWORD_WRONG');
      const joined = await t.http().post('/api/v1/auth/vendor-invites/accept').send({ token: raw, password: 'password123' }).expect(201);
      const me = await t.http().get('/api/v1/vendor/me').set(bearer(joined.body.accessToken)).expect(200);
      expect(me.body.id).toBe(aVendorId);
      expect(me.body.memberRole).toBe('MEMBER');
      // Someone who is on a team is still "taken".
      const taken = await t.http().post('/api/v1/vendor/team/invites').set(bearer(a)).send({ name: 'Emre', email: colleague() }).expect(409);
      expect(taken.body.code).toBe('EMAIL_TAKEN');
    });
  });

  describe('account decision and appeal (V30)', () => {
    it('an approved vendor has nothing to appeal', async () => {
      const res = await t.http().get('/api/v1/vendor/appeal').set(bearer(b)).expect(200);
      expect(res.body.canAppeal).toBe(false);
      await t.http().put('/api/v1/vendor/appeal').set(bearer(b)).send({ message: 'x'.repeat(30) }).expect(403);
    });

    it('a suspended vendor drafts, attaches a document, submits, and the admin accepts', async () => {
      await t.http().post(`/api/v1/admin/vendors/${bVendorId}/suspend`).set(bearer(admin)).send({ reason: 'İşletme belgesi güncel değil' }).expect(201);
      const overview = await t.http().get('/api/v1/vendor/appeal').set(bearer(b)).expect(200);
      expect(overview.body.status).toBe('SUSPENDED');
      expect(overview.body.decisionReason).toBe('İşletme belgesi güncel değil');
      expect(overview.body.canAppeal).toBe(true);
      expect(overview.body.history.map((h: { kind: string }) => h.kind)).toEqual(['applied', 'suspended']);

      const short = await t.http().put('/api/v1/vendor/appeal').set(bearer(b)).send({ message: 'kısa' }).expect(200);
      expect(short.body.status).toBe('DRAFT');
      const tooShort = await t.http().post('/api/v1/vendor/appeal/submit').set(bearer(b)).expect(400);
      expect(tooShort.body.code).toBe('APPEAL_MESSAGE_SHORT');

      const notAFile = await t.http().post('/api/v1/vendor/appeal/documents').set(bearer(b)).attach('file', Buffer.from('MZ not a pdf'), 'virus.pdf').expect(400);
      expect(notAFile.body.code).toBe('FILE_TYPE');
      const withDoc = await t.http().post('/api/v1/vendor/appeal/documents').set(bearer(b)).attach('file', pdf, 'vergi_levhası.pdf').expect(201);
      expect(withDoc.body.documents).toHaveLength(1);
      expect(withDoc.body.documents[0].contentType).toBe('application/pdf');
      expect(withDoc.body.documents[0].name).toBe('vergi_levhası.pdf'); // not mojibake
      // The file itself is private: the list carries no public URL, only a short-lived link on request.
      expect(withDoc.body.documents[0].url).toBeUndefined();
      const link = await t.http().get(`/api/v1/vendor/appeal/documents/${withDoc.body.id}/0`).set(bearer(b)).expect(200);
      expect((await fetch(link.body.url)).status).toBe(200);
      await t.http().get(`/api/v1/vendor/appeal/documents/${withDoc.body.id}/0`).set(bearer(a)).expect(404);

      await t.http().put('/api/v1/vendor/appeal').set(bearer(b)).send({ message: 'Güncel vergi levhası ektedir, yeniden değerlendirme rica ederiz.' }).expect(200);
      const sent = await t.http().post('/api/v1/vendor/appeal/submit').set(bearer(b)).expect(200);
      expect(sent.body.status).toBe('SUBMITTED');
      await t.http().put('/api/v1/vendor/appeal').set(bearer(b)).send({ message: 'Sonradan değiştirmeye çalış' }).expect(409);

      const queue = await t.http().get('/api/v1/admin/vendor-appeals').query({ vendorId: bVendorId }).set(bearer(admin)).expect(200);
      const row = queue.body.items.find((r: { vendorId: string }) => r.vendorId === bVendorId);
      expect(row.status).toBe('SUBMITTED');
      const adminLink = await t.http().get(`/api/v1/admin/vendor-appeals/${row.id}/documents/0`).set(bearer(admin)).expect(200);
      expect(adminLink.body.name).toBe('vergi_levhası.pdf');
      await t.http().post(`/api/v1/admin/vendor-appeals/${row.id}/review`).set(bearer(admin)).expect(201);
      await t.http().post(`/api/v1/admin/vendor-appeals/${row.id}/accept`).set(bearer(admin)).send({ note: 'Belge doğrulandı' }).expect(201);

      const vendor = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: bVendorId } });
      expect(vendor.status).toBe('APPROVED');
      const after = await t.http().get('/api/v1/vendor/appeal').set(bearer(b)).expect(200);
      expect(after.body.appeal.status).toBe('ACCEPTED');
      expect(after.body.history.map((h: { kind: string }) => h.kind)).toContain('appealAccepted');
      await t.http().post(`/api/v1/admin/vendor-appeals/${row.id}/reject`).set(bearer(admin)).send({ note: 'Geç kaldı' }).expect(409);
    });

    it('an appeal is refused after the 30 day window', async () => {
      await t.http().post(`/api/v1/admin/vendors/${bVendorId}/suspend`).set(bearer(admin)).send({ reason: 'Tekrar' }).expect(201);
      await t.prisma.vendorProfile.update({ where: { id: bVendorId }, data: { decidedAt: new Date(Date.now() - 40 * 86_400_000) } });
      const overview = await t.http().get('/api/v1/vendor/appeal').set(bearer(b)).expect(200);
      expect(overview.body.canAppeal).toBe(false);
      const res = await t.http().put('/api/v1/vendor/appeal').set(bearer(b)).send({ message: 'x'.repeat(30) }).expect(403);
      expect(res.body.code).toBe('APPEAL_WINDOW_CLOSED');
      await t.http().post(`/api/v1/admin/vendors/${bVendorId}/reinstate`).set(bearer(admin)).send({ reason: 'Test sonu: hesap geri açıldı' }).expect(201);
    });
  });

  describe('campaigns (V17)', () => {
    let liveProduct: string;
    let draftProduct: string;
    let campaignId: string;

    it('creates a collection, schedules it and derives its phase and visibility', async () => {
      liveProduct = await newProduct(a, `Berjer ${stamp}`);
      draftProduct = await newProduct(a, `Taslak ${stamp}`, false);
      const created = await t
        .http()
        .post('/api/v1/vendor/campaigns')
        .set(bearer(a))
        .send({ name: `Sonbahar ${stamp}`, type: 'COLLECTION', productIds: [liveProduct] })
        .expect(201);
      campaignId = created.body.id;
      expect(created.body.phase).toBe('DRAFT');
      // The product has no photo yet, so the campaign cannot show it.
      expect(created.body.visibility).toBe(0);
      expect(created.body.products[0].hiddenReason).toBe('noImage');

      await t.http().post(`/api/v1/vendor/campaigns/${campaignId}/publish`).set(bearer(a)).expect(200);
      const overview = await t.http().get('/api/v1/vendor/campaigns').set(bearer(a)).expect(200);
      const item = overview.body.items.find((c: { id: string }) => c.id === campaignId);
      expect(item.phase).toBe('ACTIVE');
      expect(overview.body.stats.active).toBe(1);
    });

    it('refuses unpublished products, foreign products and inverted dates', async () => {
      const foreign = await newProduct(b, `Yabancı ${stamp}`);
      const r1 = await t.http().post('/api/v1/vendor/campaigns').set(bearer(a)).send({ name: 'Yabancı', type: 'COLLECTION', productIds: [foreign] }).expect(400);
      expect(r1.body.code).toBe('CAMPAIGN_PRODUCTS_INVALID');
      const r2 = await t
        .http()
        .post('/api/v1/vendor/campaigns')
        .set(bearer(a))
        .send({ name: 'Tarih', type: 'STORE_PROMO', startsAt: '2030-02-01', endsAt: '2030-01-01' })
        .expect(400);
      expect(r2.body.code).toBe('CAMPAIGN_DATES');
      const draft = await t.http().post('/api/v1/vendor/campaigns').set(bearer(a)).send({ name: 'Taslak ürün', type: 'COLLECTION', productIds: [draftProduct] }).expect(201);
      const r3 = await t.http().post(`/api/v1/vendor/campaigns/${draft.body.id}/publish`).set(bearer(a)).expect(400);
      expect(r3.body.code).toBe('CAMPAIGN_PRODUCT_NOT_LIVE');
      await t.http().get(`/api/v1/vendor/campaigns/${campaignId}`).set(bearer(b)).expect(404);
    });

    it('a future start is PLANNED; an Editor\'s Pick waits for the admin', async () => {
      const planned = await t
        .http()
        .post('/api/v1/vendor/campaigns')
        .set(bearer(a))
        .send({ name: 'Yakında', type: 'STORE_PROMO', startsAt: '2031-01-01', endsAt: '2031-02-01' })
        .expect(201);
      const published = await t.http().post(`/api/v1/vendor/campaigns/${planned.body.id}/publish`).set(bearer(a)).expect(200);
      expect(published.body.phase).toBe('PLANNED');
      expect(published.body.visibility).toBe(100);

      const pick = await t.http().post('/api/v1/vendor/campaigns').set(bearer(a)).send({ name: 'Editörün seçimi', type: 'EDITORS_PICK', productIds: [liveProduct] }).expect(201);
      const pending = await t.http().post(`/api/v1/vendor/campaigns/${pick.body.id}/publish`).set(bearer(a)).expect(200);
      expect(pending.body.phase).toBe('PENDING_REVIEW');
      const queue = await t.http().get('/api/v1/admin/campaigns').query({ vendorId: pick.body.vendorId }).set(bearer(admin)).expect(200);
      expect(queue.body.items.some((c: { id: string }) => c.id === pick.body.id)).toBe(true);
      const noNote = await t.http().post(`/api/v1/admin/campaigns/${pick.body.id}/reject`).set(bearer(admin)).send({}).expect(400);
      expect(noNote.body).toBeTruthy();
      await t.http().post(`/api/v1/admin/campaigns/${pick.body.id}/reject`).set(bearer(admin)).send({ note: 'Görseller yetersiz' }).expect(201);
      const back = await t.http().get(`/api/v1/vendor/campaigns/${pick.body.id}`).set(bearer(a)).expect(200);
      expect(back.body.phase).toBe('REJECTED');
      expect(back.body.adminNote).toBe('Görseller yetersiz');
      const edited = await t
        .http()
        .put(`/api/v1/vendor/campaigns/${pick.body.id}`)
        .set(bearer(a))
        .send({ name: 'Editörün seçimi 2', type: 'EDITORS_PICK', productIds: [liveProduct] })
        .expect(200);
      expect(edited.body.phase).toBe('DRAFT');
      await t.http().post(`/api/v1/vendor/campaigns/${pick.body.id}/publish`).set(bearer(a)).expect(200);
      await t.http().post(`/api/v1/admin/campaigns/${pick.body.id}/approve`).set(bearer(admin)).send({}).expect(201);
      const approved = await t.http().get(`/api/v1/vendor/campaigns/${pick.body.id}`).set(bearer(a)).expect(200);
      expect(approved.body.phase).toBe('ACTIVE');
    });

    it('a running campaign is cancelled before it can be deleted', async () => {
      await t.http().delete(`/api/v1/vendor/campaigns/${campaignId}`).set(bearer(a)).expect(409);
      const cancelled = await t.http().post(`/api/v1/vendor/campaigns/${campaignId}/cancel`).set(bearer(a)).expect(200);
      expect(cancelled.body.phase).toBe('CANCELLED');
      await t.http().delete(`/api/v1/vendor/campaigns/${campaignId}`).set(bearer(a)).expect(204);
    });
  });
});
