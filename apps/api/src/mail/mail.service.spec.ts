import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { AppConfigService } from '../config/app-config.service';
import { type Env, validateEnv } from '../config/env.schema';
import { Role } from '../generated/prisma/client';
import { audienceForRole, MailService } from './mail.service';
import type { MailerPort } from './mailer.port';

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
  ADMIN_EMAIL: 'info@renoda.app',
  // The guarded mails (account deleted, new device) go out outside production only through the local sink or noop.
  MAIL_PROVIDER: 'noop',
};

type Message = Parameters<MailerPort['send']>[0];

function mailService(env: Record<string, unknown> = {}) {
  const sent: Message[] = [];
  const mailer = { send: vi.fn(async (m: Message) => void sent.push(m)) } as unknown as MailerPort;
  const config = new AppConfigService(new ConfigService<Env, true>(validateEnv({ ...BASE, ...env })));
  return { mail: new MailService(mailer, config), sent };
}

const AT = new Date('2026-12-01T09:30:00Z');

/**
 * Every MailService method, called once for each recipient it can have. `role` is the recipient's role where the mail goes to
 * any account (verify, reset, new device); the inquiry notification names its side; the other mails have one fixed audience.
 */
const CALLS: Record<string, { audience: 'web' | 'partner' | 'admin' | 'none'; send: (m: MailService) => Promise<void> }[]> = {
  sendEmailVerification: [
    { audience: 'web', send: (m) => m.sendEmailVerification('u@x.test', 'Ada', 'tok/+=', Role.END_USER) },
    { audience: 'partner', send: (m) => m.sendEmailVerification('u@x.test', 'Ada', 'tok/+=', Role.VENDOR_USER) },
    { audience: 'admin', send: (m) => m.sendEmailVerification('u@x.test', 'Ada', 'tok/+=', Role.ADMIN) },
    { audience: 'web', send: (m) => m.sendEmailVerification('u@x.test', 'Ada', 'tok/+=', Role.END_USER, 'en') },
  ],
  sendVendorApplicationReceived: [{ audience: 'partner', send: (m) => m.sendVendorApplicationReceived('v@x.test', 'Acme') }],
  sendVendorApplicationToAdmin: [{ audience: 'admin', send: (m) => m.sendVendorApplicationToAdmin('Acme', 'v@x.test') }],
  sendVendorDecision: [
    { audience: 'partner', send: (m) => m.sendVendorDecision('v@x.test', 'Acme', true) },
    { audience: 'partner', send: (m) => m.sendVendorDecision('v@x.test', 'Acme', false, 'Eksik belge') },
  ],
  sendVendorReinstated: [{ audience: 'partner', send: (m) => m.sendVendorReinstated('v@x.test', 'Acme') }],
  sendAppealToAdmin: [{ audience: 'admin', send: (m) => m.sendAppealToAdmin('Acme') }],
  sendVendorSuspended: [{ audience: 'partner', send: (m) => m.sendVendorSuspended('v@x.test', 'Acme', 'Kural ihlali') }],
  sendVendorReopened: [{ audience: 'partner', send: (m) => m.sendVendorReopened('v@x.test', 'Acme') }],
  sendVendorDocumentsRequested: [{ audience: 'partner', send: (m) => m.sendVendorDocumentsRequested('v@x.test', 'Acme', 'Vergi levhası') }],
  sendProductChangesRequested: [{ audience: 'partner', send: (m) => m.sendProductChangesRequested('v@x.test', 'Koltuk', 'Fotoğraf') }],
  sendProductTakenDown: [{ audience: 'none', send: (m) => m.sendProductTakenDown('v@x.test', 'Koltuk', 'Telif') }],
  sendProductRestored: [{ audience: 'partner', send: (m) => m.sendProductRestored('v@x.test', 'Koltuk') }],
  sendVendorInvite: [{ audience: 'partner', send: (m) => m.sendVendorInvite('t@x.test', 'Can', 'Acme', 'Ada', 'inv/+=') }],
  sendAdminInvite: [{ audience: 'admin', send: (m) => m.sendAdminInvite('a@x.test', 'Can', 'Moderatör', 'Ada', 'adm/+=') }],
  sendAccountWarning: [{ audience: 'none', send: (m) => m.sendAccountWarning('u@x.test', 'Ada', 'Spam') }],
  sendProfessionalDecision: [
    { audience: 'web', send: (m) => m.sendProfessionalDecision('u@x.test', 'Ada', 'approve') },
    { audience: 'web', send: (m) => m.sendProfessionalDecision('u@x.test', 'Ada', 'reject', 'Belge okunamıyor') },
    { audience: 'web', send: (m) => m.sendProfessionalDecision('u@x.test', 'Ada', 'revoke', 'Oda kaydı düşmüş') },
  ],
  sendAccountSuspended: [
    { audience: 'none', send: (m) => m.sendAccountSuspended('u@x.test', 'Ada', 'Spam', AT) },
    { audience: 'none', send: (m) => m.sendAccountSuspended('u@x.test', 'Ada', 'Spam', null) },
  ],
  sendMessageWarning: [{ audience: 'none', send: (m) => m.sendMessageWarning('u@x.test', 'Ada', 42, 'Hakaret') }],
  sendPasswordReset: [
    { audience: 'web', send: (m) => m.sendPasswordReset('u@x.test', 'Ada', 'rst/+=', Role.END_USER) },
    { audience: 'partner', send: (m) => m.sendPasswordReset('u@x.test', 'Ada', 'rst/+=', Role.VENDOR_USER) },
    { audience: 'admin', send: (m) => m.sendPasswordReset('u@x.test', 'Ada', 'rst/+=', Role.ADMIN) },
    { audience: 'web', send: (m) => m.sendPasswordReset('u@x.test', 'Ada', 'rst/+=', Role.END_USER, 'en') },
  ],
  sendInquiryNotification: [
    { audience: 'web', send: (m) => m.sendInquiryNotification('u@x.test', 'Acme', 'Merhaba', 'th1', 'user') },
    { audience: 'partner', send: (m) => m.sendInquiryNotification('v@x.test', 'Ada', 'x'.repeat(301), 'th1', 'vendor') },
  ],
  sendVendorPhotoModel: (['READY', 'ROUND_FAILED', 'FAILED'] as const).flatMap((kind) => (['tr', 'en'] as const).map((locale) => ({
    audience: 'partner' as const, send: (m: MailService) => m.sendVendorPhotoModel('v@x.test', 'Ada', { kind, productId: 'p-1', productName: 'Meşe  sehpa' }, locale),
  }))),
  sendAccountDeleted: [
    { audience: 'none', send: (m) => m.sendAccountDeleted('u@x.test', 'Ada', AT, 'tr') },
    { audience: 'none', send: (m) => m.sendAccountDeleted('u@x.test', ' ', AT, 'en') },
  ],
  sendPresentationResponses: [
    {
      audience: 'web',
      send: (m) => m.sendPresentationResponses('u@x.test', 'Ada', { projectId: 'p1', projectName: 'Çankaya daire', version: 2, approved: 3, changesRequested: 1, comments: 2, locale: 'tr' }),
    },
    {
      audience: 'web',
      send: (m) => m.sendPresentationResponses('u@x.test', 'Ada', { projectId: 'p1', projectName: 'Çankaya daire', version: 2, approved: 3, changesRequested: 1, comments: 2, locale: 'en' }),
    },
  ],
  sendNewDeviceSignIn: [
    {
      audience: 'web',
      send: (m) => m.sendNewDeviceSignIn('u@x.test', 'Ada', { at: AT, device: 'iPhone', country: 'TR', settingsPath: '/settings', role: Role.END_USER }, 'tr'),
    },
    {
      audience: 'partner',
      send: (m) => m.sendNewDeviceSignIn('v@x.test', 'Ada', { at: AT, device: 'Mac', country: null, settingsPath: '/vendor/settings', role: Role.VENDOR_USER }, 'en'),
    },
    {
      audience: 'admin',
      send: (m) => m.sendNewDeviceSignIn('a@x.test', 'Ada', { at: AT, device: 'Mac', country: 'DE', settingsPath: '/admin/account', role: Role.ADMIN }, 'tr'),
    },
  ],
  sendTwoStepChanged: (['set_up', 'reset'] as const).flatMap((change) => ([[Role.VENDOR_USER, 'tr'], [Role.VENDOR_USER, 'en'], [Role.ADMIN, 'tr']] as const).map(([role, locale]) => ({
    audience: role === Role.ADMIN ? 'admin' as const : 'partner' as const, send: (m: MailService) => m.sendTwoStepChanged('v@x.test', 'Ada', { change, at: AT, role }, locale),
  }))),
};

async function sendAll(env: Record<string, unknown> = {}): Promise<{ method: string; audience: string; message: Message }[]> {
  vi.useFakeTimers({ now: AT, toFake: ['Date'] });
  try {
    const out: { method: string; audience: string; message: Message }[] = [];
    for (const [method, calls] of Object.entries(CALLS)) {
      for (const call of calls) {
        const { mail, sent } = mailService(env);
        await call.send(mail);
        expect(sent, method).toHaveLength(1);
        out.push({ method, audience: call.audience, message: sent[0]! });
      }
    }
    return out;
  } finally {
    vi.useRealTimers();
  }
}

describe('MailService link bases (subdomains P2, docs/architecture/subdomains-partner-admin.md 3.6)', () => {
  it('covers every mail method (a new mail must decide its audience here)', () => {
    const methods = Object.getOwnPropertyNames(MailService.prototype).filter((n) => n.startsWith('send'));
    expect(methods.sort()).toEqual(Object.keys(CALLS).sort());
  });

  it('with PARTNER_PUBLIC_URL and ADMIN_PUBLIC_URL unset, every mail is exactly this (branded layout, 2026-12-02; links on WEB_PUBLIC_URL)', async () => {
    const out = await sendAll();
    expect(out.map(({ method, message }) => ({ method, ...message }))).toMatchInlineSnapshot(`
      [
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — e-posta adresini doğrula</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabını tamamlamak için bu adresin sana ait olduğunu doğrula.</p><p style="margin:0 0 16px"><a href="https://renoda.app/verify-email?token=tok%2F%2B%3D" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Adresimi doğrula</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/verify-email?token=tok%2F%2B%3D</p><p style="margin:0 0 16px">Bağlantı 24 saat geçerli. Hesap açmadıysan bu e-postayı yok sayabilirsin.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendEmailVerification",
          "subject": "Renoda — e-posta adresini doğrula",
          "text": "Merhaba Ada,

      Renoda hesabını tamamlamak için bu adresin sana ait olduğunu doğrula.

      Adresimi doğrula: https://renoda.app/verify-email?token=tok%2F%2B%3D

      Bağlantı 24 saat geçerli. Hesap açmadıysan bu e-postayı yok sayabilirsin.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — e-posta adresini doğrula</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabını tamamlamak için bu adresin sana ait olduğunu doğrula.</p><p style="margin:0 0 16px"><a href="https://renoda.app/verify-email?token=tok%2F%2B%3D" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Adresimi doğrula</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/verify-email?token=tok%2F%2B%3D</p><p style="margin:0 0 16px">Bağlantı 24 saat geçerli. Hesap açmadıysan bu e-postayı yok sayabilirsin.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendEmailVerification",
          "subject": "Renoda — e-posta adresini doğrula",
          "text": "Merhaba Ada,

      Renoda hesabını tamamlamak için bu adresin sana ait olduğunu doğrula.

      Adresimi doğrula: https://renoda.app/verify-email?token=tok%2F%2B%3D

      Bağlantı 24 saat geçerli. Hesap açmadıysan bu e-postayı yok sayabilirsin.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — e-posta adresini doğrula</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabını tamamlamak için bu adresin sana ait olduğunu doğrula.</p><p style="margin:0 0 16px"><a href="https://renoda.app/verify-email?token=tok%2F%2B%3D" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Adresimi doğrula</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/verify-email?token=tok%2F%2B%3D</p><p style="margin:0 0 16px">Bağlantı 24 saat geçerli. Hesap açmadıysan bu e-postayı yok sayabilirsin.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendEmailVerification",
          "subject": "Renoda — e-posta adresini doğrula",
          "text": "Merhaba Ada,

      Renoda hesabını tamamlamak için bu adresin sana ait olduğunu doğrula.

      Adresimi doğrula: https://renoda.app/verify-email?token=tok%2F%2B%3D

      Bağlantı 24 saat geçerli. Hesap açmadıysan bu e-postayı yok sayabilirsin.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renoda — verify your e-mail address</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Hello Ada,</p><p style="margin:0 0 16px">Confirm that this address is yours to finish setting up your Renoda account.</p><p style="margin:0 0 16px"><a href="https://renoda.app/verify-email?token=tok%2F%2B%3D" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Verify my address</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">If the button does not work, open this address:<br>https://renoda.app/verify-email?token=tok%2F%2B%3D</p><p style="margin:0 0 16px">The link is valid for 24 hours. If you did not create an account, you can ignore this e-mail.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>If something is wrong, write to info@renoda.app.<br>This e-mail was sent automatically after an action on Renoda.</p></div></body></html>",
          "method": "sendEmailVerification",
          "subject": "Renoda — verify your e-mail address",
          "text": "Hello Ada,

      Confirm that this address is yours to finish setting up your Renoda account.

      Verify my address: https://renoda.app/verify-email?token=tok%2F%2B%3D

      The link is valid for 24 hours. If you did not create an account, you can ignore this e-mail.

      —
      Renoda · renoda.app
      If something is wrong, write to info@renoda.app.
      This e-mail was sent automatically after an action on Renoda.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — satıcı başvurun alındı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Acme için satıcı başvurun bize ulaştı. Ekibimiz inceledikten sonra sonucu e-posta ile bildireceğiz.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Başvurunu gör</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorApplicationReceived",
          "subject": "Renoda — satıcı başvurun alındı",
          "text": "Merhaba,

      Acme için satıcı başvurun bize ulaştı. Ekibimiz inceledikten sonra sonucu e-posta ile bildireceğiz.

      Başvurunu gör: https://renoda.app/vendor

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — yeni satıcı başvurusu: Acme</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Acme (v@x.test) satıcı başvurusu yaptı.</p><p style="margin:0 0 16px"><a href="https://renoda.app/admin/vendors" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Başvuruları aç</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/admin/vendors</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorApplicationToAdmin",
          "subject": "Renoda — yeni satıcı başvurusu: Acme",
          "text": "Acme (v@x.test) satıcı başvurusu yaptı.

      Başvuruları aç: https://renoda.app/admin/vendors

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "info@renoda.app",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Acme satıcı hesabın onaylandı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Acme satıcı hesabın onaylandı. Satıcı paneline girip ürünlerini ekleyebilirsin.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Satıcı paneline git</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorDecision",
          "subject": "Renoda — Acme satıcı hesabın onaylandı",
          "text": "Merhaba,

      Acme satıcı hesabın onaylandı. Satıcı paneline girip ürünlerini ekleyebilirsin.

      Satıcı paneline git: https://renoda.app/vendor

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Acme satıcı başvurun hakkında</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Acme için satıcı başvurun onaylanmadı.</p><p style="margin:0 0 16px">Gerekçe: Eksik belge</p><p style="margin:0 0 16px">Karara 30 gün içinde itiraz edebilirsin.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/appeal" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">İtiraz et</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor/appeal</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorDecision",
          "subject": "Renoda — Acme satıcı başvurun hakkında",
          "text": "Merhaba,

      Acme için satıcı başvurun onaylanmadı.

      Gerekçe: Eksik belge

      Karara 30 gün içinde itiraz edebilirsin.

      İtiraz et: https://renoda.app/vendor/appeal

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Acme satıcı hesabın yeniden açıldı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Acme satıcı hesabındaki askı kaldırıldı. Ürünlerin yeniden müşterilere gösteriliyor ve paneli eskisi gibi kullanabilirsin.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Satıcı paneline git</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorReinstated",
          "subject": "Renoda — Acme satıcı hesabın yeniden açıldı",
          "text": "Merhaba,

      Acme satıcı hesabındaki askı kaldırıldı. Ürünlerin yeniden müşterilere gösteriliyor ve paneli eskisi gibi kullanabilirsin.

      Satıcı paneline git: https://renoda.app/vendor

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — yeni itiraz: Acme</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Acme hesap kararına itiraz etti.</p><p style="margin:0 0 16px"><a href="https://renoda.app/admin/moderation" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">İtiraz kuyruğunu aç</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/admin/moderation</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendAppealToAdmin",
          "subject": "Renoda — yeni itiraz: Acme",
          "text": "Acme hesap kararına itiraz etti.

      İtiraz kuyruğunu aç: https://renoda.app/admin/moderation

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "info@renoda.app",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Acme satıcı hesabın askıya alındı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Acme satıcı hesabın askıya alındı. Ürünlerin şu an müşterilere gösterilmiyor ve panel salt okunur.</p><p style="margin:0 0 16px">Gerekçe: Kural ihlali</p><p style="margin:0 0 16px">Karara 30 gün içinde itiraz edebilirsin.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/appeal" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">İtiraz et</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor/appeal</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorSuspended",
          "subject": "Renoda — Acme satıcı hesabın askıya alındı",
          "text": "Merhaba,

      Acme satıcı hesabın askıya alındı. Ürünlerin şu an müşterilere gösterilmiyor ve panel salt okunur.

      Gerekçe: Kural ihlali

      Karara 30 gün içinde itiraz edebilirsin.

      İtiraz et: https://renoda.app/vendor/appeal

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Acme başvurun yeniden incelemede</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Acme için satıcı başvurun yeniden incelemeye alındı. Sonucu e-posta ile bildireceğiz. Bu sürede başvuru bilgilerini satıcı panelinden güncelleyebilirsin.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Başvurunu güncelle</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorReopened",
          "subject": "Renoda — Acme başvurun yeniden incelemede",
          "text": "Merhaba,

      Acme için satıcı başvurun yeniden incelemeye alındı. Sonucu e-posta ile bildireceğiz. Bu sürede başvuru bilgilerini satıcı panelinden güncelleyebilirsin.

      Başvurunu güncelle: https://renoda.app/vendor

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Acme başvurun için belge gerekiyor</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Acme başvurunu değerlendirebilmemiz için belge yüklemen gerekiyor.</p><p style="margin:0 0 16px">Not: Vergi levhası</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Belgeleri yükle</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorDocumentsRequested",
          "subject": "Renoda — Acme başvurun için belge gerekiyor",
          "text": "Merhaba,

      Acme başvurunu değerlendirebilmemiz için belge yüklemen gerekiyor.

      Not: Vergi levhası

      Belgeleri yükle: https://renoda.app/vendor

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Koltuk için düzeltme isteği</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Ekibimiz Koltuk ilanında düzeltme istiyor. Ürün yayında kalıyor.</p><p style="margin:0 0 16px">Not: Fotoğraf</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/products" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Ürünü düzenle</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor/products</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendProductChangesRequested",
          "subject": "Renoda — Koltuk için düzeltme isteği",
          "text": "Merhaba,

      Ekibimiz Koltuk ilanında düzeltme istiyor. Ürün yayında kalıyor.

      Not: Fotoğraf

      Ürünü düzenle: https://renoda.app/vendor/products

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Koltuk yayından kaldırıldı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Koltuk ilanı ekibimiz tarafından yayından kaldırıldı ve müşterilere gösterilmiyor.</p><p style="margin:0 0 16px">Gerekçe: Telif</p><p style="margin:0 0 16px">Sorunu giderdiğinde info@renoda.app adresine yaz; ürün yeniden incelenir.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendProductTakenDown",
          "subject": "Renoda — Koltuk yayından kaldırıldı",
          "text": "Merhaba,

      Koltuk ilanı ekibimiz tarafından yayından kaldırıldı ve müşterilere gösterilmiyor.

      Gerekçe: Telif

      Sorunu giderdiğinde info@renoda.app adresine yaz; ürün yeniden incelenir.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Koltuk yeniden yayında</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Koltuk ilanı yeniden müşterilere açıldı.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/products" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Ürünlerini gör</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor/products</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendProductRestored",
          "subject": "Renoda — Koltuk yeniden yayında",
          "text": "Merhaba,

      Koltuk ilanı yeniden müşterilere açıldı.

      Ürünlerini gör: https://renoda.app/vendor/products

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Acme seni ekibine davet etti</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Can,</p><p style="margin:0 0 16px">Ada, seni Renoda’da Acme satıcı ekibine davet etti.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor-invite?token=inv%2F%2B%3D" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Daveti kabul et</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor-invite?token=inv%2F%2B%3D</p><p style="margin:0 0 16px">Bağlantı 7 gün geçerli ve tek kullanımlık. Bu daveti beklemiyorsan bu e-postayı yok sayabilirsin.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorInvite",
          "subject": "Renoda — Acme seni ekibine davet etti",
          "text": "Merhaba Can,

      Ada, seni Renoda’da Acme satıcı ekibine davet etti.

      Daveti kabul et: https://renoda.app/vendor-invite?token=inv%2F%2B%3D

      Bağlantı 7 gün geçerli ve tek kullanımlık. Bu daveti beklemiyorsan bu e-postayı yok sayabilirsin.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "t@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — yönetim paneline davet edildin</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Can,</p><p style="margin:0 0 16px">Ada, seni Renoda yönetim ekibine &quot;Moderatör&quot; rolüyle davet etti.</p><p style="margin:0 0 16px"><a href="https://renoda.app/admin-invite?token=adm%2F%2B%3D" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Daveti kabul et</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/admin-invite?token=adm%2F%2B%3D</p><p style="margin:0 0 16px">Bağlantı 7 gün geçerli ve tek kullanımlık. Bu daveti beklemiyorsan bu e-postayı yok sayabilirsin.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendAdminInvite",
          "subject": "Renoda — yönetim paneline davet edildin",
          "text": "Merhaba Can,

      Ada, seni Renoda yönetim ekibine "Moderatör" rolüyle davet etti.

      Daveti kabul et: https://renoda.app/admin-invite?token=adm%2F%2B%3D

      Bağlantı 7 gün geçerli ve tek kullanımlık. Bu daveti beklemiyorsan bu e-postayı yok sayabilirsin.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "a@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — hesabınla ilgili uyarı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Hesabının kullanımıyla ilgili bir uyarı aldın:</p><p style="margin:0 0 16px">Spam</p><p style="margin:0 0 16px">Tekrarlanırsa hesabın geçici olarak askıya alınabilir.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendAccountWarning",
          "subject": "Renoda — hesabınla ilgili uyarı",
          "text": "Merhaba Ada,

      Hesabının kullanımıyla ilgili bir uyarı aldın:

      Spam

      Tekrarlanırsa hesabın geçici olarak askıya alınabilir.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — profesyonel profilin doğrulandı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Profesyonel profilin doğrulandı. Profilinde ve satıcılara gönderdiğin taleplerde &quot;Doğrulanmış profesyonel&quot; rozeti görünür.</p><p style="margin:0 0 16px"><a href="https://renoda.app/profile" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Profiline git</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/profile</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendProfessionalDecision",
          "subject": "Renoda — profesyonel profilin doğrulandı",
          "text": "Merhaba Ada,

      Profesyonel profilin doğrulandı. Profilinde ve satıcılara gönderdiğin taleplerde "Doğrulanmış profesyonel" rozeti görünür.

      Profiline git: https://renoda.app/profile

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — profesyonel profil başvurun hakkında</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Profesyonel profil başvurun onaylanmadı.</p><p style="margin:0 0 16px">Gerekçe: Belge okunamıyor</p><p style="margin:0 0 16px">Bilgilerini güncelleyip yeniden başvurabilirsin.</p><p style="margin:0 0 16px"><a href="https://renoda.app/profile" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Profiline git</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/profile</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendProfessionalDecision",
          "subject": "Renoda — profesyonel profil başvurun hakkında",
          "text": "Merhaba Ada,

      Profesyonel profil başvurun onaylanmadı.

      Gerekçe: Belge okunamıyor

      Bilgilerini güncelleyip yeniden başvurabilirsin.

      Profiline git: https://renoda.app/profile

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — profesyonel doğrulaman kaldırıldı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Profesyonel doğrulaman kaldırıldı; rozet artık görünmüyor.</p><p style="margin:0 0 16px">Gerekçe: Oda kaydı düşmüş</p><p style="margin:0 0 16px">Bilgilerini güncelleyip yeniden başvurabilirsin.</p><p style="margin:0 0 16px"><a href="https://renoda.app/profile" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Profiline git</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/profile</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendProfessionalDecision",
          "subject": "Renoda — profesyonel doğrulaman kaldırıldı",
          "text": "Merhaba Ada,

      Profesyonel doğrulaman kaldırıldı; rozet artık görünmüyor.

      Gerekçe: Oda kaydı düşmüş

      Bilgilerini güncelleyip yeniden başvurabilirsin.

      Profiline git: https://renoda.app/profile

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — hesabın askıya alındı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Hesabın 1 Aralık 2026 12:30 tarihine kadar askıya alındı.</p><p style="margin:0 0 16px">Gerekçe: Spam</p><p style="margin:0 0 16px">Bu sürede giriş yapamazsın.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendAccountSuspended",
          "subject": "Renoda — hesabın askıya alındı",
          "text": "Merhaba Ada,

      Hesabın 1 Aralık 2026 12:30 tarihine kadar askıya alındı.

      Gerekçe: Spam

      Bu sürede giriş yapamazsın.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — hesabın askıya alındı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Hesabın bir sonraki karara kadar askıya alındı.</p><p style="margin:0 0 16px">Gerekçe: Spam</p><p style="margin:0 0 16px">Bu sürede giriş yapamazsın.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendAccountSuspended",
          "subject": "Renoda — hesabın askıya alındı",
          "text": "Merhaba Ada,

      Hesabın bir sonraki karara kadar askıya alındı.

      Gerekçe: Spam

      Bu sürede giriş yapamazsın.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — #TLP-00042 görüşmesiyle ilgili uyarı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Bir görüşmedeki mesajların topluluk kurallarımıza uymadığı için uyarı aldın:</p><p style="margin:0 0 16px">Hakaret</p><p style="margin:0 0 16px">Tekrarlanırsa görüşmelerin kısıtlanabilir veya hesabın askıya alınabilir.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendMessageWarning",
          "subject": "Renoda — #TLP-00042 görüşmesiyle ilgili uyarı",
          "text": "Merhaba Ada,

      Bir görüşmedeki mesajların topluluk kurallarımıza uymadığı için uyarı aldın:

      Hakaret

      Tekrarlanırsa görüşmelerin kısıtlanabilir veya hesabın askıya alınabilir.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — şifre sıfırlama</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabının şifresini sıfırlamak için bir istek aldık.</p><p style="margin:0 0 16px"><a href="https://renoda.app/reset-password?token=rst%2F%2B%3D" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Yeni şifre belirle</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/reset-password?token=rst%2F%2B%3D</p><p style="margin:0 0 16px">Bağlantı 30 dakika geçerli ve tek kullanımlık. Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin; şifren değişmez.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendPasswordReset",
          "subject": "Renoda — şifre sıfırlama",
          "text": "Merhaba Ada,

      Renoda hesabının şifresini sıfırlamak için bir istek aldık.

      Yeni şifre belirle: https://renoda.app/reset-password?token=rst%2F%2B%3D

      Bağlantı 30 dakika geçerli ve tek kullanımlık. Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin; şifren değişmez.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — şifre sıfırlama</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabının şifresini sıfırlamak için bir istek aldık.</p><p style="margin:0 0 16px"><a href="https://renoda.app/reset-password?token=rst%2F%2B%3D" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Yeni şifre belirle</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/reset-password?token=rst%2F%2B%3D</p><p style="margin:0 0 16px">Bağlantı 30 dakika geçerli ve tek kullanımlık. Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin; şifren değişmez.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendPasswordReset",
          "subject": "Renoda — şifre sıfırlama",
          "text": "Merhaba Ada,

      Renoda hesabının şifresini sıfırlamak için bir istek aldık.

      Yeni şifre belirle: https://renoda.app/reset-password?token=rst%2F%2B%3D

      Bağlantı 30 dakika geçerli ve tek kullanımlık. Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin; şifren değişmez.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — şifre sıfırlama</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabının şifresini sıfırlamak için bir istek aldık.</p><p style="margin:0 0 16px"><a href="https://renoda.app/reset-password?token=rst%2F%2B%3D" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Yeni şifre belirle</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/reset-password?token=rst%2F%2B%3D</p><p style="margin:0 0 16px">Bağlantı 30 dakika geçerli ve tek kullanımlık. Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin; şifren değişmez.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendPasswordReset",
          "subject": "Renoda — şifre sıfırlama",
          "text": "Merhaba Ada,

      Renoda hesabının şifresini sıfırlamak için bir istek aldık.

      Yeni şifre belirle: https://renoda.app/reset-password?token=rst%2F%2B%3D

      Bağlantı 30 dakika geçerli ve tek kullanımlık. Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin; şifren değişmez.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renoda — reset your password</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Hello Ada,</p><p style="margin:0 0 16px">Someone asked to reset the password of your Renoda account.</p><p style="margin:0 0 16px"><a href="https://renoda.app/reset-password?token=rst%2F%2B%3D" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Choose a new password</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">If the button does not work, open this address:<br>https://renoda.app/reset-password?token=rst%2F%2B%3D</p><p style="margin:0 0 16px">The link is valid for 30 minutes and works once. If you did not ask for this, you can ignore this e-mail; your password stays the same.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>If something is wrong, write to info@renoda.app.<br>This e-mail was sent automatically after an action on Renoda.</p></div></body></html>",
          "method": "sendPasswordReset",
          "subject": "Renoda — reset your password",
          "text": "Hello Ada,

      Someone asked to reset the password of your Renoda account.

      Choose a new password: https://renoda.app/reset-password?token=rst%2F%2B%3D

      The link is valid for 30 minutes and works once. If you did not ask for this, you can ignore this e-mail; your password stays the same.

      —
      Renoda · renoda.app
      If something is wrong, write to info@renoda.app.
      This e-mail was sent automatically after an action on Renoda.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Acme sana yazdı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Acme:</p><p style="margin:0 0 16px">“Merhaba”</p><p style="margin:0 0 16px"><a href="https://renoda.app/messages/th1" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Cevapla</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/messages/th1</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendInquiryNotification",
          "subject": "Renoda — Acme sana yazdı",
          "text": "Merhaba,

      Acme:

      “Merhaba”

      Cevapla: https://renoda.app/messages/th1

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Ada sana yazdı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba,</p><p style="margin:0 0 16px">Ada:</p><p style="margin:0 0 16px">“xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx…”</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/inbox/th1" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Cevapla</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor/inbox/th1</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendInquiryNotification",
          "subject": "Renoda — Ada sana yazdı",
          "text": "Merhaba,

      Ada:

      “xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx…”

      Cevapla: https://renoda.app/vendor/inbox/th1

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Meşe sehpa için 3D model hazır</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Meşe sehpa ürününün 3D modeli hazır. Modele bak: doğruysa kabul et, değilse neyin değişmesi gerektiğini yaz.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/products/p-1/photo-model" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Modele bak</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor/products/p-1/photo-model</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorPhotoModel",
          "subject": "Renoda — Meşe sehpa için 3D model hazır",
          "text": "Merhaba Ada,

      Meşe sehpa ürününün 3D modeli hazır. Modele bak: doğruysa kabul et, değilse neyin değişmesi gerektiğini yaz.

      Modele bak: https://renoda.app/vendor/products/p-1/photo-model

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renoda — the 3D model of Meşe sehpa is ready</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Hello Ada,</p><p style="margin:0 0 16px">The 3D model of Meşe sehpa is ready. Look at it: accept it if it is right, or write what should change.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/products/p-1/photo-model" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Look at the model</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">If the button does not work, open this address:<br>https://renoda.app/vendor/products/p-1/photo-model</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>If something is wrong, write to info@renoda.app.<br>This e-mail was sent automatically after an action on Renoda.</p></div></body></html>",
          "method": "sendVendorPhotoModel",
          "subject": "Renoda — the 3D model of Meşe sehpa is ready",
          "text": "Hello Ada,

      The 3D model of Meşe sehpa is ready. Look at it: accept it if it is right, or write what should change.

      Look at the model: https://renoda.app/vendor/products/p-1/photo-model

      —
      Renoda · renoda.app
      If something is wrong, write to info@renoda.app.
      This e-mail was sent automatically after an action on Renoda.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Meşe sehpa için düzeltme tamamlanamadı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Meşe sehpa modelinde istediğin düzeltme tamamlanamadı. Önceki model duruyor; onu kabul edebilir ya da yeniden deneyebilirsin.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/products/p-1/photo-model" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Modeli aç</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor/products/p-1/photo-model</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorPhotoModel",
          "subject": "Renoda — Meşe sehpa için düzeltme tamamlanamadı",
          "text": "Merhaba Ada,

      Meşe sehpa modelinde istediğin düzeltme tamamlanamadı. Önceki model duruyor; onu kabul edebilir ya da yeniden deneyebilirsin.

      Modeli aç: https://renoda.app/vendor/products/p-1/photo-model

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renoda — the correction for Meşe sehpa could not be made</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Hello Ada,</p><p style="margin:0 0 16px">The correction you asked for on Meşe sehpa could not be made. The earlier model stands; you can accept it or try again.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/products/p-1/photo-model" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Open the model</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">If the button does not work, open this address:<br>https://renoda.app/vendor/products/p-1/photo-model</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>If something is wrong, write to info@renoda.app.<br>This e-mail was sent automatically after an action on Renoda.</p></div></body></html>",
          "method": "sendVendorPhotoModel",
          "subject": "Renoda — the correction for Meşe sehpa could not be made",
          "text": "Hello Ada,

      The correction you asked for on Meşe sehpa could not be made. The earlier model stands; you can accept it or try again.

      Open the model: https://renoda.app/vendor/products/p-1/photo-model

      —
      Renoda · renoda.app
      If something is wrong, write to info@renoda.app.
      This e-mail was sent automatically after an action on Renoda.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — Meşe sehpa için 3D model hazırlanamadı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Meşe sehpa ürününün 3D modeli hazırlanamadı. Nedenini ve yeniden deneme yolunu ürünün model sayfasında bulabilirsin.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/products/p-1/photo-model" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Sayfayı aç</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/vendor/products/p-1/photo-model</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendVendorPhotoModel",
          "subject": "Renoda — Meşe sehpa için 3D model hazırlanamadı",
          "text": "Merhaba Ada,

      Meşe sehpa ürününün 3D modeli hazırlanamadı. Nedenini ve yeniden deneme yolunu ürünün model sayfasında bulabilirsin.

      Sayfayı aç: https://renoda.app/vendor/products/p-1/photo-model

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renoda — the 3D model of Meşe sehpa could not be made</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Hello Ada,</p><p style="margin:0 0 16px">The 3D model of Meşe sehpa could not be made. The reason and the way to start again are on its page.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/products/p-1/photo-model" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Open the page</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">If the button does not work, open this address:<br>https://renoda.app/vendor/products/p-1/photo-model</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>If something is wrong, write to info@renoda.app.<br>This e-mail was sent automatically after an action on Renoda.</p></div></body></html>",
          "method": "sendVendorPhotoModel",
          "subject": "Renoda — the 3D model of Meşe sehpa could not be made",
          "text": "Hello Ada,

      The 3D model of Meşe sehpa could not be made. The reason and the way to start again are on its page.

      Open the page: https://renoda.app/vendor/products/p-1/photo-model

      —
      Renoda · renoda.app
      If something is wrong, write to info@renoda.app.
      This e-mail was sent automatically after an action on Renoda.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — hesabın silindi</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabın isteğin üzerine kapatıldı ve tüm oturumların sonlandırıldı. Odaların, tasarımların, nesne fotoğrafların ve oluşturulan 3D modeller silindi; kalan kayıtlar en geç 2026-12-01 tarihinde kalıcı olarak silinecek.</p><p style="margin:0 0 16px">Bu işlemi sen yapmadıysan hemen info@renoda.app adresine yaz.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendAccountDeleted",
          "subject": "Renoda — hesabın silindi",
          "text": "Merhaba Ada,

      Renoda hesabın isteğin üzerine kapatıldı ve tüm oturumların sonlandırıldı. Odaların, tasarımların, nesne fotoğrafların ve oluşturulan 3D modeller silindi; kalan kayıtlar en geç 2026-12-01 tarihinde kalıcı olarak silinecek.

      Bu işlemi sen yapmadıysan hemen info@renoda.app adresine yaz.

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renoda — your account was deleted</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Hello,</p><p style="margin:0 0 16px">Your Renoda account was closed at your request and you were signed out everywhere. Your rooms, designs, object photos and generated 3D models are removed; the remaining records are erased for good by 2026-12-01.</p><p style="margin:0 0 16px">If this was not you, write to info@renoda.app right away.</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>If something is wrong, write to info@renoda.app.<br>This e-mail was sent automatically after an action on Renoda.</p></div></body></html>",
          "method": "sendAccountDeleted",
          "subject": "Renoda — your account was deleted",
          "text": "Hello,

      Your Renoda account was closed at your request and you were signed out everywhere. Your rooms, designs, object photos and generated 3D models are removed; the remaining records are erased for good by 2026-12-01.

      If this was not you, write to info@renoda.app right away.

      —
      Renoda · renoda.app
      If something is wrong, write to info@renoda.app.
      This e-mail was sent automatically after an action on Renoda.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — müşterin “Çankaya daire” sunumuna yanıt verdi</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Müşterin “Çankaya daire” projesinin 2. sürüm sunumuna yanıt verdi.</p><p style="margin:0 0 16px">Şu ana kadar: 3 onay, 1 değişiklik isteği, 2 yorum.</p><p style="margin:0 0 16px"><a href="https://renoda.app/projects/p1" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Projeyi aç</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/projects/p1</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendPresentationResponses",
          "subject": "Renoda — müşterin “Çankaya daire” sunumuna yanıt verdi",
          "text": "Merhaba Ada,

      Müşterin “Çankaya daire” projesinin 2. sürüm sunumuna yanıt verdi.

      Şu ana kadar: 3 onay, 1 değişiklik isteği, 2 yorum.

      Projeyi aç: https://renoda.app/projects/p1

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renoda — your client answered &quot;Çankaya daire&quot;</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Hello Ada,</p><p style="margin:0 0 16px">Your client answered version 2 of the presentation for “Çankaya daire”.</p><p style="margin:0 0 16px">So far: 3 approved, 1 change requests, 2 comments.</p><p style="margin:0 0 16px"><a href="https://renoda.app/projects/p1" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Open the project</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">If the button does not work, open this address:<br>https://renoda.app/projects/p1</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>If something is wrong, write to info@renoda.app.<br>This e-mail was sent automatically after an action on Renoda.</p></div></body></html>",
          "method": "sendPresentationResponses",
          "subject": "Renoda — your client answered "Çankaya daire"",
          "text": "Hello Ada,

      Your client answered version 2 of the presentation for “Çankaya daire”.

      So far: 3 approved, 1 change requests, 2 comments.

      Open the project: https://renoda.app/projects/p1

      —
      Renoda · renoda.app
      If something is wrong, write to info@renoda.app.
      This e-mail was sent automatically after an action on Renoda.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — hesabına yeni bir cihazdan giriş yapıldı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabına yeni bir cihazdan giriş yapıldı: iPhone (ülke: TR), 1 Aralık 2026 12:30 (İstanbul saati).</p><p style="margin:0 0 16px">Bu sensen bir şey yapmana gerek yok. Sen değilsen hemen şifreni değiştir ve tanımadığın oturumları kapat.</p><p style="margin:0 0 16px"><a href="https://renoda.app/settings" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Oturumlarımı gör</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/settings</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendNewDeviceSignIn",
          "subject": "Renoda — hesabına yeni bir cihazdan giriş yapıldı",
          "text": "Merhaba Ada,

      Renoda hesabına yeni bir cihazdan giriş yapıldı: iPhone (ülke: TR), 1 Aralık 2026 12:30 (İstanbul saati).

      Bu sensen bir şey yapmana gerek yok. Sen değilsen hemen şifreni değiştir ve tanımadığın oturumları kapat.

      Oturumlarımı gör: https://renoda.app/settings

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "u@x.test",
        },
        {
          "html": "<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renoda — new sign-in to your account</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Hello Ada,</p><p style="margin:0 0 16px">Your Renoda account was signed in from a new device: Mac, 1 December 2026 at 12:30 (Istanbul time).</p><p style="margin:0 0 16px">If this was you, there is nothing to do. If not, change your password now and close the sessions you do not recognise.</p><p style="margin:0 0 16px"><a href="https://renoda.app/vendor/settings" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Review my sessions</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">If the button does not work, open this address:<br>https://renoda.app/vendor/settings</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>If something is wrong, write to info@renoda.app.<br>This e-mail was sent automatically after an action on Renoda.</p></div></body></html>",
          "method": "sendNewDeviceSignIn",
          "subject": "Renoda — new sign-in to your account",
          "text": "Hello Ada,

      Your Renoda account was signed in from a new device: Mac, 1 December 2026 at 12:30 (Istanbul time).

      If this was you, there is nothing to do. If not, change your password now and close the sessions you do not recognise.

      Review my sessions: https://renoda.app/vendor/settings

      —
      Renoda · renoda.app
      If something is wrong, write to info@renoda.app.
      This e-mail was sent automatically after an action on Renoda.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — hesabına yeni bir cihazdan giriş yapıldı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabına yeni bir cihazdan giriş yapıldı: Mac (ülke: DE), 1 Aralık 2026 12:30 (İstanbul saati).</p><p style="margin:0 0 16px">Bu sensen bir şey yapmana gerek yok. Sen değilsen hemen şifreni değiştir ve tanımadığın oturumları kapat.</p><p style="margin:0 0 16px"><a href="https://renoda.app/admin/account" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Oturumlarımı gör</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/admin/account</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendNewDeviceSignIn",
          "subject": "Renoda — hesabına yeni bir cihazdan giriş yapıldı",
          "text": "Merhaba Ada,

      Renoda hesabına yeni bir cihazdan giriş yapıldı: Mac (ülke: DE), 1 Aralık 2026 12:30 (İstanbul saati).

      Bu sensen bir şey yapmana gerek yok. Sen değilsen hemen şifreni değiştir ve tanımadığın oturumları kapat.

      Oturumlarımı gör: https://renoda.app/admin/account

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "a@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — iki adımlı doğrulama açıldı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabında iki adımlı doğrulama açıldı: 1 Aralık 2026 12:30 (İstanbul saati). Girişte artık doğrulama uygulamasındaki kod da sorulur; diğer oturumların kapatıldı.</p><p style="margin:0 0 16px">Bu sensen bir şey yapmana gerek yok. Sen değilsen şifreni bilen biri var: hemen yeni bir şifre belirle, sonra info@renoda.app adresine yaz. Hesabın sana ait olduğunu doğrulayıp kodu kaldırırız.</p><p style="margin:0 0 16px"><a href="https://renoda.app/forgot-password" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Yeni şifre belirle</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/forgot-password</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendTwoStepChanged",
          "subject": "Renoda — iki adımlı doğrulama açıldı",
          "text": "Merhaba Ada,

      Renoda hesabında iki adımlı doğrulama açıldı: 1 Aralık 2026 12:30 (İstanbul saati). Girişte artık doğrulama uygulamasındaki kod da sorulur; diğer oturumların kapatıldı.

      Bu sensen bir şey yapmana gerek yok. Sen değilsen şifreni bilen biri var: hemen yeni bir şifre belirle, sonra info@renoda.app adresine yaz. Hesabın sana ait olduğunu doğrulayıp kodu kaldırırız.

      Yeni şifre belirle: https://renoda.app/forgot-password

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renoda — two-step verification was turned on</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Hello Ada,</p><p style="margin:0 0 16px">Two-step verification was turned on for your Renoda account: 1 December 2026 at 12:30 (Istanbul time). Signing in now also asks for the code from the authenticator app, and your other sessions were closed.</p><p style="margin:0 0 16px">If this was you, there is nothing to do. If not, somebody knows your password: choose a new one now, then write to info@renoda.app. We check that the account is yours and remove the code.</p><p style="margin:0 0 16px"><a href="https://renoda.app/forgot-password" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Choose a new password</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">If the button does not work, open this address:<br>https://renoda.app/forgot-password</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>If something is wrong, write to info@renoda.app.<br>This e-mail was sent automatically after an action on Renoda.</p></div></body></html>",
          "method": "sendTwoStepChanged",
          "subject": "Renoda — two-step verification was turned on",
          "text": "Hello Ada,

      Two-step verification was turned on for your Renoda account: 1 December 2026 at 12:30 (Istanbul time). Signing in now also asks for the code from the authenticator app, and your other sessions were closed.

      If this was you, there is nothing to do. If not, somebody knows your password: choose a new one now, then write to info@renoda.app. We check that the account is yours and remove the code.

      Choose a new password: https://renoda.app/forgot-password

      —
      Renoda · renoda.app
      If something is wrong, write to info@renoda.app.
      This e-mail was sent automatically after an action on Renoda.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — iki adımlı doğrulama açıldı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda hesabında iki adımlı doğrulama açıldı: 1 Aralık 2026 12:30 (İstanbul saati). Girişte artık doğrulama uygulamasındaki kod da sorulur; diğer oturumların kapatıldı.</p><p style="margin:0 0 16px">Bu sensen bir şey yapmana gerek yok. Sen değilsen şifreni bilen biri var: hemen yeni bir şifre belirle, sonra info@renoda.app adresine yaz. Hesabın sana ait olduğunu doğrulayıp kodu kaldırırız.</p><p style="margin:0 0 16px"><a href="https://renoda.app/forgot-password" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Yeni şifre belirle</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/forgot-password</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendTwoStepChanged",
          "subject": "Renoda — iki adımlı doğrulama açıldı",
          "text": "Merhaba Ada,

      Renoda hesabında iki adımlı doğrulama açıldı: 1 Aralık 2026 12:30 (İstanbul saati). Girişte artık doğrulama uygulamasındaki kod da sorulur; diğer oturumların kapatıldı.

      Bu sensen bir şey yapmana gerek yok. Sen değilsen şifreni bilen biri var: hemen yeni bir şifre belirle, sonra info@renoda.app adresine yaz. Hesabın sana ait olduğunu doğrulayıp kodu kaldırırız.

      Yeni şifre belirle: https://renoda.app/forgot-password

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — iki adımlı doğrulaman sıfırlandı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda ekibi hesabının iki adımlı doğrulamasını sıfırladı: 1 Aralık 2026 12:30 (İstanbul saati). Kod ve kurtarma kodları artık çalışmaz, tüm oturumların kapatıldı. Şifrenle giriş yapıp yeniden kurabilirsin.</p><p style="margin:0 0 16px">Bunu sen istemediysen hemen yeni bir şifre belirle ve info@renoda.app adresine yaz.</p><p style="margin:0 0 16px"><a href="https://renoda.app/forgot-password" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Yeni şifre belirle</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/forgot-password</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendTwoStepChanged",
          "subject": "Renoda — iki adımlı doğrulaman sıfırlandı",
          "text": "Merhaba Ada,

      Renoda ekibi hesabının iki adımlı doğrulamasını sıfırladı: 1 Aralık 2026 12:30 (İstanbul saati). Kod ve kurtarma kodları artık çalışmaz, tüm oturumların kapatıldı. Şifrenle giriş yapıp yeniden kurabilirsin.

      Bunu sen istemediysen hemen yeni bir şifre belirle ve info@renoda.app adresine yaz.

      Yeni şifre belirle: https://renoda.app/forgot-password

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Renoda — your two-step verification was reset</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Hello Ada,</p><p style="margin:0 0 16px">The Renoda team reset the two-step verification of your account: 1 December 2026 at 12:30 (Istanbul time). The code and the recovery codes no longer work, and you were signed out everywhere. Sign in with your password and set it up again.</p><p style="margin:0 0 16px">If you did not ask for this, choose a new password now and write to info@renoda.app.</p><p style="margin:0 0 16px"><a href="https://renoda.app/forgot-password" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Choose a new password</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">If the button does not work, open this address:<br>https://renoda.app/forgot-password</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>If something is wrong, write to info@renoda.app.<br>This e-mail was sent automatically after an action on Renoda.</p></div></body></html>",
          "method": "sendTwoStepChanged",
          "subject": "Renoda — your two-step verification was reset",
          "text": "Hello Ada,

      The Renoda team reset the two-step verification of your account: 1 December 2026 at 12:30 (Istanbul time). The code and the recovery codes no longer work, and you were signed out everywhere. Sign in with your password and set it up again.

      If you did not ask for this, choose a new password now and write to info@renoda.app.

      Choose a new password: https://renoda.app/forgot-password

      —
      Renoda · renoda.app
      If something is wrong, write to info@renoda.app.
      This e-mail was sent automatically after an action on Renoda.",
          "to": "v@x.test",
        },
        {
          "html": "<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Renoda — iki adımlı doğrulaman sıfırlandı</title></head><body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5"><div style="max-width:560px;margin:0 auto"><p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p><p style="margin:0 0 16px">Merhaba Ada,</p><p style="margin:0 0 16px">Renoda ekibi hesabının iki adımlı doğrulamasını sıfırladı: 1 Aralık 2026 12:30 (İstanbul saati). Kod ve kurtarma kodları artık çalışmaz, tüm oturumların kapatıldı. Şifrenle giriş yapıp yeniden kurabilirsin.</p><p style="margin:0 0 16px">Bunu sen istemediysen hemen yeni bir şifre belirle ve info@renoda.app adresine yaz.</p><p style="margin:0 0 16px"><a href="https://renoda.app/forgot-password" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Yeni şifre belirle</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b7280">Düğme çalışmazsa bu adresi aç:<br>https://renoda.app/forgot-password</p><hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px"><p style="margin:0;font-size:12px;color:#6b7280">Renoda · renoda.app<br>Bir sorun varsa info@renoda.app adresine yazabilirsin.<br>Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.</p></div></body></html>",
          "method": "sendTwoStepChanged",
          "subject": "Renoda — iki adımlı doğrulaman sıfırlandı",
          "text": "Merhaba Ada,

      Renoda ekibi hesabının iki adımlı doğrulamasını sıfırladı: 1 Aralık 2026 12:30 (İstanbul saati). Kod ve kurtarma kodları artık çalışmaz, tüm oturumların kapatıldı. Şifrenle giriş yapıp yeniden kurabilirsin.

      Bunu sen istemediysen hemen yeni bir şifre belirle ve info@renoda.app adresine yaz.

      Yeni şifre belirle: https://renoda.app/forgot-password

      —
      Renoda · renoda.app
      Bir sorun varsa info@renoda.app adresine yazabilirsin.
      Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.",
          "to": "v@x.test",
        },
      ]
    `);
  });

  const HOSTS = { web: 'https://renoda.app', partner: 'https://partner.renoda.test', admin: 'https://admin.renoda.test' } as const;
  const linksIn = (m: Message) => `${m.text}\n${m.html ?? ''}`.match(/https?:\/\/[^\s"<]+/g) ?? [];

  it('with both URLs set, each link uses the base of its recipient and no other host appears', async () => {
    // a trailing slash in the setting is dropped, so no link gets `//` after the host
    const out = await sendAll({ PARTNER_PUBLIC_URL: `${HOSTS.partner}/`, ADMIN_PUBLIC_URL: HOSTS.admin });
    for (const { method, audience, message } of out) {
      const links = linksIn(message);
      if (audience === 'none') {
        expect(links, method).toEqual([]);
        continue;
      }
      expect(links.length, method).toBeGreaterThan(0);
      for (const link of links) {
        expect(link.startsWith(`${HOSTS[audience as keyof typeof HOSTS]}/`), `${method}: ${link}`).toBe(true);
        expect(link.slice('https://'.length), `${method}: ${link}`).not.toContain('//');
      }
    }
  });

  it('with both URLs set, only the host changes: every message equals today with the base swapped', async () => {
    const today = await sendAll();
    const split = await sendAll({ PARTNER_PUBLIC_URL: HOSTS.partner, ADMIN_PUBLIC_URL: HOSTS.admin });
    expect(split.length).toBe(today.length);
    split.forEach(({ method, audience, message }, i) => {
      const target = audience === 'partner' || audience === 'admin' ? HOSTS[audience] : null;
      const swap = (v: string) => (target ? v.replaceAll(`${HOSTS.web}/`, `${target}/`) : v);
      const before = today[i]!.message;
      expect(message, method).toEqual({ ...before, text: swap(before.text), ...(before.html !== undefined ? { html: swap(before.html) } : {}) });
    });
  });

  it('with only PARTNER_PUBLIC_URL set, admin links keep the web base', async () => {
    for (const { method, audience, message } of await sendAll({ PARTNER_PUBLIC_URL: HOSTS.partner })) {
      for (const link of linksIn(message)) {
        expect(link.startsWith(`${audience === 'partner' ? HOSTS.partner : HOSTS.web}/`), `${method}: ${link}`).toBe(true);
      }
    }
  });

  it('with only ADMIN_PUBLIC_URL set, vendor links keep the web base', async () => {
    for (const { method, audience, message } of await sendAll({ ADMIN_PUBLIC_URL: HOSTS.admin })) {
      for (const link of linksIn(message)) {
        expect(link.startsWith(`${audience === 'admin' ? HOSTS.admin : HOSTS.web}/`), `${method}: ${link}`).toBe(true);
      }
    }
  });

  it('GENEL-17: the two-step mails lead to the page that asks for a new password, never to a link that signs in', async () => {
    const mails = (await sendAll()).filter((m) => m.method === 'sendTwoStepChanged');
    expect(mails).toHaveLength(6);
    for (const { message } of mails) {
      expect(new Set(linksIn(message))).toEqual(new Set([`${HOSTS.web}/forgot-password`]));
      expect(message.text).toContain('info@renoda.app');
    }
  });

  it('GENEL-17: outside production the two-step mails stay away from a real mail provider', async () => {
    const { mail, sent } = mailService({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'x' });
    await mail.sendTwoStepChanged('v@x.test', 'Ada', { change: 'reset', at: AT, role: Role.VENDOR_USER }, 'tr');
    expect(sent).toEqual([]);
  });

  it('maps account roles to sites', () => {
    expect(audienceForRole(Role.END_USER)).toBe('web');
    expect(audienceForRole(Role.VENDOR_USER)).toBe('partner');
    expect(audienceForRole(Role.ADMIN)).toBe('admin');
  });
});

describe('MailService: reserved .invalid recipients (S4-01 amendment 14)', () => {
  it('drops every mail to a `.invalid` address (the panel demo store’s sample customers), logs only the kind, sends the rest', async () => {
    const { mail, sent } = mailService();
    const log = vi.spyOn((mail as unknown as { log: { log: (...a: unknown[]) => void } }).log, 'log').mockImplementation(() => undefined);
    await mail.sendInquiryNotification('ornek-musteri-1@ornek.renoda.invalid', 'Renoda Örnek Mağaza', 'Örnek: merhaba', 'th1', 'user');
    await mail.sendPasswordReset('ornek-magaza@renoda.invalid', 'Örnek', 'tok', Role.VENDOR_USER);
    await mail.sendAccountWarning('X@SOMETHING.INVALID ', 'Ada', 'Spam');
    expect(sent).toEqual([]);
    expect(log).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/ornek|something/i);
    await mail.sendInquiryNotification('ada@example.com', 'Acme', 'Merhaba', 'th1', 'user');
    await mail.sendInquiryNotification('ada@renoda.invalid.example.com', 'Acme', 'Merhaba', 'th1', 'user');
    expect(sent.map((m) => m.to)).toEqual(['ada@example.com', 'ada@renoda.invalid.example.com']);
  });
});
