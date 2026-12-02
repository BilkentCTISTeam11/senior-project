import { afterAll, beforeAll, describe, expect, it as vitestIt, vi } from 'vitest';
import { SmtpMailer } from '../src/mail/adapters';
import { emailSha256 } from '../src/mail/mail-suppression.service';
import { MailerPort } from '../src/mail/mailer.port';
import { signSvix } from '../src/mail/svix-signature';
import { adminToken, bearer, createTestApp, type TestApp, unique } from './helpers/app';
import { MAIL_E2E_SMTP, mailsTo, sinkReachable, waitForMail } from './helpers/mailpit';

/**
 * Bounce tracking (MAIL_BOUNCE_TRACKING=on) end to end: the signed Resend webhook through the real body parsers, the mark,
 * the skipped send (nothing reaches the local sink), the admin team screen's flag, the audited "clear" and mail flowing again.
 * The signing secret below is a throwaway test value, not a real one.
 */
const SECRET = vi.hoisted(() => {
  const secret = `whsec_${Buffer.from('e2e-only-webhook-key-not-a-secret').toString('base64')}`;
  process.env.RATE_LIMIT_ENABLED = 'false';
  process.env.MAIL_BOUNCE_TRACKING = 'on';
  process.env.RESEND_WEBHOOK_SECRET = secret;
  process.env.MAIL_FROM = 'Renoda <no-reply@renoda.test>';
  return secret;
});

let reachable = false;
const it = (name: string, fn: () => Promise<void>) =>
  vitestIt(name, async (ctx) => {
    if (!reachable) ctx.skip();
    await fn();
  });

describe('mail bounce tracking (Resend webhook, local SMTP sink)', () => {
  let t: TestApp;
  let admin: string;

  const post = (body: unknown, opts: { id?: string; secret?: string; at?: number; raw?: string } = {}) => {
    const raw = opts.raw ?? JSON.stringify(body);
    const id = opts.id ?? unique('msg');
    const ts = String(opts.at ?? Math.floor(Date.now() / 1000));
    return t
      .http()
      .post('/api/v1/webhooks/resend')
      .set('content-type', 'application/json')
      .set('svix-id', id)
      .set('svix-timestamp', ts)
      .set('svix-signature', signSvix(opts.secret ?? SECRET, id, ts, raw))
      .send(raw);
  };
  const bounced = (to: string, type = 'Permanent') => ({
    type: 'email.bounced',
    created_at: new Date().toISOString(),
    data: { email_id: unique('em'), from: 'Renoda <no-reply@renoda.app>', to: [to], subject: 'x', bounce: { message: `550 5.1.1 ${to} does not exist`, subType: 'NoEmail', type } },
  });
  const invite = async (email: string) =>
    (await t.http().post('/api/v1/admin/admins/invites').set(bearer(admin)).send({ email, name: 'Sekme Davetli', role: 'ANALYST' }).expect(201)).body as { id: string };
  const team = async () => (await t.http().get('/api/v1/admin/admins').set(bearer(admin)).expect(200)).body as { invites: { id: string; undeliverable: boolean }[] };

  beforeAll(async () => {
    reachable = await sinkReachable();
    if (!reachable && process.env.CI === 'true') throw new Error('mail-bounce e2e: the Mailpit sink (127.0.0.1:58025) is not running');
    if (!reachable) return console.warn('mail-bounce e2e skipped: start the sink with the CI compose override (mailpit service)');
    t = await createTestApp([{ token: MailerPort, useValue: new SmtpMailer(process.env.MAIL_FROM!, MAIL_E2E_SMTP.host, MAIL_E2E_SMTP.port) }]);
    admin = await adminToken(t);
  });

  afterAll(async () => {
    await t?.close();
  });

  it('refuses unsigned, wrongly signed, stale and malformed deliveries without recording anything', async () => {
    const email = `${unique('mb-refuse')}@test.local`;
    await t.http().post('/api/v1/webhooks/resend').set('content-type', 'application/json').send(bounced(email)).expect(401);
    await post(bounced(email), { secret: `whsec_${Buffer.from('wrong').toString('base64')}` }).expect(401);
    await post(bounced(email), { at: Math.floor(Date.now() / 1000) - 3600 }).expect(401);
    await post(null, { raw: '{not json' }).expect(400);
    expect(await t.prisma.mailSuppression.count({ where: { emailSha256: emailSha256(email) } })).toBe(0);
  });

  it('a hard bounce marks the address (hash only); the next invite mail is skipped; the team screen shows it', async () => {
    const email = `${unique('mb-hard')}@test.local`;
    const id = unique('msg');
    expect((await post(bounced(email), { id }).expect(200)).body).toEqual({ received: true });
    const row = await t.prisma.mailSuppression.findUniqueOrThrow({ where: { emailSha256: emailSha256(email) } });
    expect(row).toMatchObject({ reason: 'bounce', detail: 'Permanent/NoEmail', lastEventId: id });
    // The same delivery again (Resend retries with the same id): answered, not applied twice.
    expect((await post(bounced(email), { id }).expect(200)).body).toEqual({ received: true, duplicate: true });
    expect(await t.prisma.mailWebhookEvent.count({ where: { id } })).toBe(1);

    const { id: inviteId } = await invite(email);
    await new Promise((r) => setTimeout(r, 1000));
    expect(await mailsTo(email)).toEqual([]);
    expect((await team()).invites.find((i) => i.id === inviteId)?.undeliverable).toBe(true);

    // Clear (audited), then a resend reaches the sink again.
    await t.http().post(`/api/v1/admin/admins/invites/${inviteId}/clear-undeliverable`).set(bearer(admin)).expect(200);
    await t.http().post(`/api/v1/admin/admins/invites/${inviteId}/clear-undeliverable`).set(bearer(admin)).expect(409);
    expect(await t.prisma.adminAuditLog.count({ where: { action: 'mail.undeliverable_clear', targetId: inviteId } })).toBe(1);
    const audit = await t.prisma.adminAuditLog.findFirstOrThrow({ where: { action: 'mail.undeliverable_clear', targetId: inviteId } });
    expect(JSON.stringify(audit)).not.toContain(email);
    const resent = (await t.http().post(`/api/v1/admin/admins/invites/${inviteId}/resend`).set(bearer(admin)).expect(201)).body as { id: string };
    expect(await waitForMail(email, /yönetim paneline davet/)).toHaveLength(1);
    expect((await team()).invites.find((i) => i.id === resent.id)?.undeliverable).toBe(false);
  });

  it('a complaint and a provider suppression mark too; a soft bounce and a delivery do not', async () => {
    const complained = `${unique('mb-spam')}@test.local`;
    const suppressed = `${unique('mb-supp')}@test.local`;
    const soft = `${unique('mb-soft')}@test.local`;
    await post({ type: 'email.complained', data: { to: [complained] } }).expect(200);
    await post({ type: 'email.suppressed', data: { to: [suppressed], suppressed: { type: 'OnAccountSuppressionList', message: 'x' } } }).expect(200);
    await post(bounced(soft, 'Transient')).expect(200);
    await post({ type: 'email.delivered', data: { to: [soft] } }).expect(200);
    const reasons = async (e: string) => (await t.prisma.mailSuppression.findUnique({ where: { emailSha256: emailSha256(e) } }))?.reason ?? null;
    expect(await reasons(complained)).toBe('complaint');
    expect(await reasons(suppressed)).toBe('suppressed');
    expect(await reasons(soft)).toBeNull();
    await invite(soft);
    expect(await waitForMail(soft, /yönetim paneline davet/)).toHaveLength(1);
  });
});
