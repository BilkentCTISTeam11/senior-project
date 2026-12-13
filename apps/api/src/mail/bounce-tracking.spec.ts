import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../config/app-config.service';
import { type Env, validateEnv } from '../config/env.schema';
import { Role } from '../generated/prisma/client';
import { emailSha256, MailSuppressionService } from './mail-suppression.service';
import { MailService } from './mail.service';
import type { MailerPort, MailMessage } from './mailer.port';
import { isWebhookBodyRoute } from '../body-parsers';
import { classifyResendEvent, recipientsOf, ResendWebhookController } from './resend-webhook.controller';
import { signSvix, verifySvixSignature } from './svix-signature';

const BASE = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/x',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
  ASSET_PUBLIC_URL: 'http://localhost:9000/b',
  WEB_PUBLIC_URL: 'https://renoda.app',
  MAIL_PROVIDER: 'noop',
};
const config = (env: Record<string, unknown> = {}) => new AppConfigService(new ConfigService<Env, true>(validateEnv({ ...BASE, ...env })));

describe('Svix signature (Resend webhooks)', () => {
  // The test vector from Svix's manual verification guide.
  const secret = 'whsec_plJ3nmyCDGBKInavdOK15jsl';
  const body = Buffer.from('{"event_type":"ping","data":{"success":true}}');
  const headers = { id: 'msg_loFOjxBNrRLzqYUf', timestamp: '1731705121', signature: 'v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=' };

  it('accepts the published test vector inside the time window', () => {
    expect(verifySvixSignature(secret, headers, body, 1731705121 + 10)).toBe('ok');
    expect(signSvix(secret, headers.id, headers.timestamp, body)).toBe(headers.signature);
  });

  it('accepts any matching entry of a space-separated list and ignores other versions', () => {
    expect(verifySvixSignature(secret, { ...headers, signature: `v2,abc v1,bm9wZQ== ${headers.signature}` }, body, 1731705121)).toBe('ok');
  });

  it('refuses a changed body, a wrong secret, missing headers and a stale or future timestamp', () => {
    expect(verifySvixSignature(secret, headers, Buffer.from(`${body.toString()} `), 1731705121)).toBe('mismatch');
    expect(verifySvixSignature('whsec_' + Buffer.from('other').toString('base64'), headers, body, 1731705121)).toBe('mismatch');
    expect(verifySvixSignature(secret, { ...headers, signature: undefined }, body, 1731705121)).toBe('missing-headers');
    expect(verifySvixSignature(secret, headers, body, 1731705121 + 301)).toBe('stale');
    expect(verifySvixSignature(secret, headers, body, 1731705121 - 301)).toBe('stale');
    expect(verifySvixSignature(secret, { ...headers, timestamp: 'abc' }, body, 1731705121)).toBe('stale');
    expect(verifySvixSignature(secret, { ...headers, signature: 'v1,' }, body, 1731705121)).toBe('mismatch');
  });
});

describe('Resend event classification', () => {
  it('marks hard bounces, complaints and provider suppressions; not soft bounces or other events', () => {
    expect(classifyResendEvent({ type: 'email.bounced', data: { bounce: { type: 'Permanent', subType: 'NoEmail' } } })).toEqual({ reason: 'bounce', detail: 'Permanent/NoEmail' });
    expect(classifyResendEvent({ type: 'email.bounced', data: {} })).toEqual({ reason: 'bounce', detail: 'Permanent/General' });
    expect(classifyResendEvent({ type: 'email.bounced', data: { bounce: { type: 'Transient', subType: 'MailboxFull' } } })).toBeNull();
    expect(classifyResendEvent({ type: 'email.bounced', data: { bounce: { type: 'Temporary' } } })).toBeNull();
    expect(classifyResendEvent({ type: 'email.bounced', data: { bounce: { type: 'Undetermined' } } })).toBeNull();
    expect(classifyResendEvent({ type: 'email.complained', data: {} })).toEqual({ reason: 'complaint', detail: null });
    expect(classifyResendEvent({ type: 'email.suppressed', data: { suppressed: { type: 'OnAccountSuppressionList' } } })).toEqual({ reason: 'suppressed', detail: 'OnAccountSuppressionList' });
    for (const type of ['email.delivered', 'email.delivery_delayed', 'email.opened', 'suppression.removed', undefined]) {
      expect(classifyResendEvent({ type, data: {} }), String(type)).toBeNull();
    }
  });

  it('reads the recipients as lower-case addresses', () => {
    expect(recipientsOf({ data: { to: ['A@X.test', 'Can <c@x.test>', 42, 'nope'] } })).toEqual(['a@x.test', 'c@x.test']);
    expect(recipientsOf({ data: { to: 'b@x.test' } })).toEqual(['b@x.test']);
    expect(recipientsOf({ data: {} })).toEqual([]);
  });
});

describe('MailService with bounce tracking', () => {
  function setup(env: Record<string, unknown>, marked: string[]) {
    const sent: MailMessage[] = [];
    const mailer = { send: vi.fn(async (m: MailMessage) => void sent.push(m)) } as unknown as MailerPort;
    const cfg = config(env);
    const prisma = { mailSuppression: { count: vi.fn(async ({ where }: { where: { emailSha256: string } }) => (marked.map(emailSha256).includes(where.emailSha256) ? 1 : 0)) } };
    const suppressions = new MailSuppressionService(prisma as never, cfg);
    return { mail: new MailService(mailer, cfg, suppressions), sent, prisma };
  }

  it('flag off: a marked address still gets mail and nothing is looked up', async () => {
    const { mail, sent, prisma } = setup({}, ['ada@x.test']);
    await mail.sendPasswordReset('ada@x.test', 'Ada', 't', Role.END_USER);
    expect(sent).toHaveLength(1);
    expect(prisma.mailSuppression.count).not.toHaveBeenCalled();
  });

  it('flag on: a marked address (any case) is skipped, others go out, guarded mails too', async () => {
    const { mail, sent } = setup({ MAIL_BOUNCE_TRACKING: 'on' }, ['ada@x.test']);
    await mail.sendPasswordReset(' ADA@x.test', 'Ada', 't', Role.END_USER);
    await mail.sendNewDeviceSignIn('ada@x.test', 'Ada', { at: new Date(), device: 'Mac', country: null, settingsPath: '/settings', role: Role.END_USER }, 'tr');
    await mail.sendPasswordReset('can@x.test', 'Can', 't', Role.END_USER);
    expect(sent.map((m) => m.to)).toEqual(['can@x.test']);
  });

  it('escapes every value from people or records in the HTML part', async () => {
    const { mail, sent } = setup({}, []);
    await mail.sendProductChangesRequested('v@x.test', '<b>Koltuk</b>', 'Not "x" & <script>');
    expect(sent[0]!.html).toContain('&lt;b&gt;Koltuk&lt;/b&gt;');
    expect(sent[0]!.html).toContain('Not &quot;x&quot; &amp; &lt;script&gt;');
    expect(sent[0]!.html).not.toContain('<script>');
    expect(sent[0]!.text).toContain('Not "x" & <script>');
  });
});

describe('Resend webhook endpoint guards', () => {
  const call = (env: Record<string, unknown>) =>
    new ResendWebhookController({} as never, config(env)).resend({ body: Buffer.from('{}'), headers: {} } as never);

  it('answers 404 while MAIL_BOUNCE_TRACKING is off, 503 while the secret is unset, 401 without a signature', async () => {
    await expect(call({})).rejects.toMatchObject({ status: 404 });
    await expect(call({ MAIL_BOUNCE_TRACKING: 'on' })).rejects.toMatchObject({ status: 503 });
    await expect(call({ MAIL_BOUNCE_TRACKING: 'on', RESEND_WEBHOOK_SECRET: 'whsec_dGVzdA==' })).rejects.toMatchObject({ status: 401 });
  });

  it('only the exact webhook route is read raw', () => {
    expect(isWebhookBodyRoute('POST', '/api/v1/webhooks/resend')).toBe(true);
    expect(isWebhookBodyRoute('GET', '/api/v1/webhooks/resend')).toBe(false);
    expect(isWebhookBodyRoute('POST', '/api/v1/webhooks/resend/x')).toBe(false);
    expect(isWebhookBodyRoute('POST', '/api/v1/auth/login')).toBe(false);
  });
});
