import { afterAll, beforeAll, describe, expect, it as vitestIt, vi } from 'vitest';
import { SmtpMailer } from '../src/mail/adapters';
import { MailerPort } from '../src/mail/mailer.port';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './helpers/app';
import { linksIn, MAIL_E2E_SMTP, sinkReachable, type SinkMail, waitForMail, waitForMails } from './helpers/mailpit';

/**
 * Every transactional mail, triggered through its real flow and read back from the local SMTP sink (Mailpit on loopback,
 * infra/docker-compose.ci.yml). The real SMTP adapter sends, so the MIME parts, the sender and the encoding are what a mailbox
 * would get. Per flow: exactly one mail of that kind, to the right person, with its subject, links on the recipient's own site
 * whose token actually works, branded Turkish ("sen"), a text and an HTML part, the footer, and nothing about another person.
 */
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.AUTH_EVENTS = 'on';
  process.env.AUTH_NEW_DEVICE_MAIL = 'on';
  process.env.PARTNER_PUBLIC_URL = 'http://partner.renoda.test';
  process.env.ADMIN_PUBLIC_URL = 'http://admin.renoda.test';
  process.env.MAIL_FROM = 'Renoda <no-reply@renoda.test>';
});

const WEB = (process.env.WEB_PUBLIC_URL ?? 'http://localhost:5574').replace(/\/+$/, '');
const PARTNER = 'http://partner.renoda.test';
const ADMIN = 'http://admin.renoda.test';
const ADMIN_MAILBOX = process.env.ADMIN_EMAIL ?? 'admin@keyif.local';

let reachable = false;
/** A test that runs only when the sink is up (always in CI, where a missing sink fails the suite instead). */
const it = (name: string, fn: () => Promise<void>) =>
  vitestIt(name, async (ctx) => {
    if (!reachable) ctx.skip();
    await fn();
  });

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';

/** Personal data of everyone the suite created (addresses, person names; company names are public); no mail may carry another person's. */
const people = new Map<string, string[]>();
const remember = (email: string, ...more: string[]) => people.set(email.toLowerCase(), [email.toLowerCase(), ...more]);

/** The checks every transactional mail passes. `audience` is the site its links must open on (`none`: no link at all). */
function expectBranded(mail: SinkMail, to: string, subject: RegExp, audience: 'web' | 'partner' | 'admin' | 'none', allowed: string[] = []) {
  expect(mail.to, mail.subject).toEqual([to.toLowerCase()]);
  expect(mail.subject).toMatch(subject);
  expect(mail.subject.startsWith('Renoda — '), mail.subject).toBe(true);
  expect(mail.from).toEqual({ name: 'Renoda', address: 'no-reply@renoda.test' });
  expect(mail.text.trim().length, `${mail.subject}: text part`).toBeGreaterThan(0);
  expect(mail.html, `${mail.subject}: html part`).toMatch(/<html[\s>]/);
  // Footer: the site and the support address, in both parts.
  for (const part of [mail.text, mail.html]) {
    expect(part, mail.subject).toContain('renoda.app');
    expect(part, mail.subject).toContain('info@renoda.app');
  }
  // Brand voice: "sen", no marketing words.
  expect(`${mail.subject}\n${mail.text}`).not.toMatch(/yazabilirsiniz|Sorularınız|keşfedin|devrim|tek tıkla|kampanya|indirim/i);
  const base = { web: WEB, partner: PARTNER, admin: ADMIN, none: null }[audience];
  const links = linksIn(mail);
  if (base === null) expect(links, mail.subject).toEqual([]);
  else {
    expect(links.length, mail.subject).toBeGreaterThan(0);
    for (const link of links) expect(link.startsWith(`${base}/`), `${mail.subject}: ${link}`).toBe(true);
  }
  // Nobody else's address or name.
  const body = `${mail.subject}\n${mail.text}\n${mail.html}`.toLowerCase();
  for (const [email, values] of people) {
    if (email === to.toLowerCase() || allowed.includes(email)) continue;
    for (const value of values) expect(body, `${mail.subject} carries ${value}`).not.toContain(value.toLowerCase());
  }
}

const tokenIn = (mail: SinkMail, path: string): string => {
  const link = linksIn(mail).find((l) => new URL(l).pathname === path);
  expect(link, `${mail.subject}: link to ${path}`).toBeDefined();
  return new URL(link!).searchParams.get('token')!;
};

const one = async (address: string, subject: RegExp): Promise<SinkMail> => {
  const got = await waitForMail(address, subject);
  expect(got.map((m) => m.subject), `mails to ${address} matching ${subject}`).toHaveLength(1);
  return got[0]!;
};

describe('transactional mails end to end (local SMTP sink)', () => {
  let t: TestApp;
  let admin: string;
  const stamp = unique('mf');

  /** A vendor that applied and was approved (and its owner's details). */
  async function approvedVendor(label: string) {
    const v = await registerVendor(t, `Mf ${label} ${stamp}`);
    remember(v.email);
    const row = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: v.email } }, select: { id: true } });
    await t.http().post(`/api/v1/admin/vendors/${row.id}/approve`).set(bearer(admin)).send({}).expect(201);
    return { ...v, id: row.id };
  }

  beforeAll(async () => {
    reachable = await sinkReachable();
    if (!reachable && process.env.CI === 'true') throw new Error('mail-flows e2e: the Mailpit sink (127.0.0.1:58025) is not running');
    if (!reachable) return console.warn('mail-flows e2e skipped: start the sink with the CI compose override (mailpit service)');
    t = await createTestApp([{ token: MailerPort, useValue: new SmtpMailer(process.env.MAIL_FROM!, MAIL_E2E_SMTP.host, MAIL_E2E_SMTP.port) }]);
    admin = await adminToken(t);
  });

  afterAll(async () => {
    await t?.close();
  });

  it('sign-up: one verification mail on the consumer site; its link verifies the address', async () => {
    const email = `${unique('mf-user')}@test.local`;
    remember(email, 'Ayşe Sınamacı');
    await t.http().post('/api/v1/auth/register').send({ name: 'Ayşe Sınamacı', email, password: 'password123', privacyConsent: true }).expect(201);
    const all = await waitForMails(email);
    expect(all.map((m) => m.subject)).toEqual(['Renoda — e-posta adresini doğrula']);
    const mail = all[0]!;
    expectBranded(mail, email, /doğrula/, 'web');
    expect(mail.text).toContain('Merhaba Ayşe Sınamacı');
    await t.http().post('/api/v1/auth/verify-email').send({ token: tokenIn(mail, '/verify-email') }).expect((r) => expect(r.status).toBeLessThan(300));
    expect((await t.prisma.user.findUniqueOrThrow({ where: { email } })).emailVerified).toBe(true);
  });

  it('password reset: one mail per request, on the site of the account; the link sets a new password', async () => {
    const u = await registerUser(t, { name: 'Reset Kişisi' });
    remember(u.email, 'Reset Kişisi');
    await t.http().post('/api/v1/auth/forgot-password').send({ email: u.email }).expect((r) => expect(r.status).toBeLessThan(300));
    const mail = await one(u.email, /şifre sıfırlama/);
    expectBranded(mail, u.email, /şifre sıfırlama/, 'web');
    await t.http().post('/api/v1/auth/reset-password').send({ token: tokenIn(mail, '/reset-password'), password: 'yeni-sifre-123' }).expect((r) => expect(r.status).toBeLessThan(300));
    await loginAs(t, u.email, 'yeni-sifre-123');

    const v = await registerVendor(t, `Mf Reset ${stamp}`);
    remember(v.email);
    await t.http().post('/api/v1/auth/forgot-password').send({ email: v.email }).expect((r) => expect(r.status).toBeLessThan(300));
    expectBranded(await one(v.email, /şifre sıfırlama/), v.email, /şifre sıfırlama/, 'partner');
  });

  it('vendor sign-up: verification and "application received" to the applicant, one notice to the team mailbox', async () => {
    const before = (await waitForMail(ADMIN_MAILBOX, /yeni satıcı başvurusu/, 0)).length;
    const v = await registerVendor(t, `Mf Başvuru ${stamp}`, { plan: 'application' });
    remember(v.email);
    const mails = await waitForMails(v.email, 2);
    expect(mails.map((m) => m.subject).sort()).toEqual(['Renoda — e-posta adresini doğrula', 'Renoda — satıcı başvurun alındı']);
    expectBranded(mails.find((m) => /doğrula/.test(m.subject))!, v.email, /doğrula/, 'partner');
    expectBranded(mails.find((m) => /başvurun alındı/.test(m.subject))!, v.email, /başvurun alındı/, 'partner');
    const notices = (await waitForMail(ADMIN_MAILBOX, /yeni satıcı başvurusu/, before + 1)).filter((m) => m.subject.includes(v.companyName));
    expect(notices).toHaveLength(1);
    // The team mailbox is told who applied: the applicant's address is the point of this one.
    expectBranded(notices[0]!, ADMIN_MAILBOX, /yeni satıcı başvurusu/, 'admin', [v.email.toLowerCase()]);
  });

  it('vendor decisions: approved, suspended, suspension lifted, rejected, reopened, documents requested — one mail each', async () => {
    const v = await registerVendor(t, `Mf Karar ${stamp}`);
    remember(v.email);
    const id = (await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: v.email } } })).id;

    await t.http().post(`/api/v1/admin/vendors/${id}/request-documents`).set(bearer(admin)).send({ note: 'Vergi levhasını yükle.' }).expect(201);
    const docs = await one(v.email, /belge gerekiyor/);
    expectBranded(docs, v.email, /belge gerekiyor/, 'partner');
    expect(docs.text).toContain('Vergi levhasını yükle.');

    await t.http().post(`/api/v1/admin/vendors/${id}/approve`).set(bearer(admin)).send({}).expect(201);
    expectBranded(await one(v.email, /onaylandı/), v.email, /onaylandı/, 'partner');

    await t.http().post(`/api/v1/admin/vendors/${id}/suspend`).set(bearer(admin)).send({ reason: 'Kural ihlali' }).expect(201);
    const suspended = await one(v.email, /askıya alındı/);
    expectBranded(suspended, v.email, /askıya alındı/, 'partner');
    expect(suspended.text).toContain('Kural ihlali');

    await t.http().post(`/api/v1/admin/vendors/${id}/reinstate`).set(bearer(admin)).send({ reason: 'İtiraz kabul edildi' }).expect(201);
    const lifted = await one(v.email, /yeniden açıldı/);
    expectBranded(lifted, v.email, /yeniden açıldı/, 'partner');
    // A lifted suspension is not a first approval.
    expect((await waitForMail(v.email, /onaylandı/)).length).toBe(1);

    const r = await registerVendor(t, `Mf Ret ${stamp}`);
    remember(r.email);
    const rid = (await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: r.email } } })).id;
    await t.http().post(`/api/v1/admin/vendors/${rid}/reject`).set(bearer(admin)).send({ reason: 'Eksik belge' }).expect(201);
    const rejected = await one(r.email, /başvurun hakkında/);
    expectBranded(rejected, r.email, /başvurun hakkında/, 'partner');
    expect(rejected.text).toContain('Eksik belge');
    await t.http().post(`/api/v1/admin/vendors/${rid}/reopen`).set(bearer(admin)).send({ reason: 'Yeni belge geldi' }).expect(201);
    expectBranded(await one(r.email, /yeniden incelemede/), r.email, /yeniden incelemede/, 'partner');
  });

  it('product decisions: fix requested, taken down, restored — one mail each to the vendor', async () => {
    const v = await approvedVendor('Ürün');
    const leaf = await t.prisma.category.create({ data: { name: `Leaf ${stamp}`, slug: `leaf-${stamp}`, depth: 2 } });
    const p = await t.prisma.product.create({
      data: { vendorId: v.id, categoryId: leaf.id, name: `Mf Koltuk ${stamp}`, slug: `mf-koltuk-${stamp}`, price: 1000, width: 1, depth: 1, height: 1, status: 'ACTIVE' },
    });
    await t.http().post(`/api/v1/admin/products/${p.id}/request-changes`).set(bearer(admin)).send({ reasonCode: 'QUALITY', note: 'Materyal bilgisini ekle.' }).expect(201);
    const fix = await one(v.email, /düzeltme isteği/);
    expectBranded(fix, v.email, /düzeltme isteği/, 'partner');
    expect(fix.text).toContain('Materyal bilgisini ekle.');
    await t.http().post(`/api/v1/admin/products/${p.id}/take-down`).set(bearer(admin)).send({ reasonCode: 'QUALITY', note: 'Telif sorunu var.' }).expect(201);
    expectBranded(await one(v.email, /yayından kaldırıldı/), v.email, /yayından kaldırıldı/, 'none');
    await t.http().post(`/api/v1/admin/products/${p.id}/restore`).set(bearer(admin)).send({ note: 'Sorun giderildi.' }).expect(201);
    expectBranded(await one(v.email, /yeniden yayında/), v.email, /yeniden yayında/, 'partner');
  });

  it('appeal: the team mailbox gets one notice, also when the vendor sends twice at once', async () => {
    const v = await approvedVendor('İtiraz');
    await t.http().post(`/api/v1/admin/vendors/${v.id}/suspend`).set(bearer(admin)).send({ reason: 'Kural ihlali' }).expect(201);
    const token = await loginAs(t, v.email, v.password);
    await t.http().put('/api/v1/vendor/appeal').set(bearer(token)).send({ message: 'Kararın yanlış olduğunu düşünüyoruz, belgeler ekte.' }).expect(200);
    const statuses = await Promise.all([0, 1].map(() => t.http().post('/api/v1/vendor/appeal/submit').set(bearer(token)).send({})));
    expect(statuses.map((s) => s.status).sort()).toEqual([200, 409]);
    const notices = (await waitForMail(ADMIN_MAILBOX, /yeni itiraz/)).filter((m) => m.subject.includes(v.companyName));
    expect(notices).toHaveLength(1);
    expectBranded(notices[0]!, ADMIN_MAILBOX, /yeni itiraz/, 'admin');
  });

  it('inquiry: the vendor hears from the customer and the customer from the vendor, one mail each, links on their own sites', async () => {
    const v = await approvedVendor('Mesaj');
    const leaf = await t.prisma.category.create({ data: { name: `Leaf m ${stamp}`, slug: `leaf-m-${stamp}`, depth: 2 } });
    const p = await t.prisma.product.create({
      data: { vendorId: v.id, categoryId: leaf.id, name: `Mf Masa ${stamp}`, slug: `mf-masa-${stamp}`, price: 1000, width: 1, depth: 1, height: 1, status: 'ACTIVE' },
    });
    const u = await registerUser(t, { name: 'Mesaj Müşterisi' });
    // The customer's address must never reach the vendor (the name is what the vendor sees in the inbox).
    remember(u.email);
    const res = await t.http().post('/api/v1/inquiries').set(bearer(u.accessToken)).send({ productId: p.id, body: 'Bu masa stokta mı?' }).expect(201);
    const toVendor = await one(v.email, /sana yazdı/);
    expectBranded(toVendor, v.email, /Mesaj Müşterisi sana yazdı/, 'partner');
    expect(linksIn(toVendor)).toContain(`${PARTNER}/vendor/inbox/${res.body.thread.id}`);
    expect(toVendor.text).toContain('Bu masa stokta mı?');

    const vendorToken = await loginAs(t, v.email, v.password);
    await t.http().post(`/api/v1/inquiries/${res.body.thread.id}/messages`).set(bearer(vendorToken)).send({ body: 'Evet, stokta.' }).expect(201);
    const toCustomer = await one(u.email, /sana yazdı/);
    expectBranded(toCustomer, u.email, new RegExp(`${v.companyName} sana yazdı`), 'web', [v.email.toLowerCase()]);
    expect(linksIn(toCustomer)).toContain(`${WEB}/messages/${res.body.thread.id}`);
    expect(toCustomer.text).not.toContain(v.email);
  });

  it('vendor team invite: one mail on the partner site; the link creates the colleague account', async () => {
    const v = await approvedVendor('Ekip');
    const email = `${unique('mf-colleague')}@test.local`;
    remember(email, 'Ekip Arkadaşı');
    const token = await loginAs(t, v.email, v.password);
    await t.http().post('/api/v1/vendor/team/invites').set(bearer(token)).send({ name: 'Ekip Arkadaşı', email }).expect(201);
    const mail = await one(email, /ekibine davet etti/);
    expectBranded(mail, email, /ekibine davet etti/, 'partner');
    await t.http().post('/api/v1/auth/vendor-invites/accept').send({ token: tokenIn(mail, '/vendor-invite'), password: 'password123' }).expect(201);
  });

  it('admin team invite: one mail on the admin site; the link creates the admin; a reset for an admin opens there too', async () => {
    const email = `${unique('mf-admin')}@test.local`;
    remember(email, 'Yeni Yönetici');
    await t.http().post('/api/v1/admin/admins/invites').set(bearer(admin)).send({ email, name: 'Yeni Yönetici', role: 'MODERATOR' }).expect(201);
    const mail = await one(email, /yönetim paneline davet/);
    expectBranded(mail, email, /yönetim paneline davet/, 'admin');
    expect(mail.text).toContain('Moderasyon');
    await t.http().post('/api/v1/auth/admin-invites/accept').send({ token: tokenIn(mail, '/admin-invite'), password: 'password123' }).expect(201);
    await t.http().post('/api/v1/auth/forgot-password').send({ email }).expect((r) => expect(r.status).toBeLessThan(300));
    expectBranded(await one(email, /şifre sıfırlama/), email, /şifre sıfırlama/, 'admin');
  });

  it('new-device sign-in: one mail after a sign-in from another device, none for the same device', async () => {
    const email = `${unique('mf-device')}@test.local`;
    remember(email, 'Cihaz Sahibi');
    await t.http().post('/api/v1/auth/register').set('user-agent', MAC).send({ name: 'Cihaz Sahibi', email, password: 'password123', privacyConsent: true }).expect(201);
    await t.http().post('/api/v1/auth/login').set('user-agent', MAC).send({ email, password: 'password123' }).expect(200);
    await t.http().post('/api/v1/auth/login').set('user-agent', WIN).send({ email, password: 'password123' }).expect(200);
    const mail = await one(email, /yeni bir cihazdan/);
    expectBranded(mail, email, /yeni bir cihazdan/, 'web');
    expect(linksIn(mail)).toEqual([`${WEB}/settings`]);
  });

  it('a user whose locale is English gets the reset mail in English', async () => {
    const u = await registerUser(t, { name: 'Eng Lish' });
    remember(u.email, 'Eng Lish');
    await t.prisma.user.update({ where: { email: u.email }, data: { locale: 'en' } });
    await t.http().post('/api/v1/auth/forgot-password').send({ email: u.email }).expect((r) => expect(r.status).toBeLessThan(300));
    const mail = await one(u.email, /password/i);
    expect(mail.subject).toBe('Renoda — reset your password');
    expect(mail.text).toContain('Hello Eng Lish');
    expect(mail.text).toContain('info@renoda.app');
  });

  it('with MAIL_BOUNCE_TRACKING off the Resend webhook does not exist (404) and the team screen shows no mark', async () => {
    await t.http().post('/api/v1/webhooks/resend').set('content-type', 'application/json').send({ type: 'email.bounced' }).expect(404);
    const team = await t.http().get('/api/v1/admin/admins').set(bearer(admin)).expect(200);
    expect(team.body.invites.every((i: { undeliverable: boolean }) => i.undeliverable === false)).toBe(true);
  });
});
