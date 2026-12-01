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
  ],
  sendVendorApplicationReceived: [{ audience: 'none', send: (m) => m.sendVendorApplicationReceived('v@x.test', 'Acme') }],
  sendVendorApplicationToAdmin: [{ audience: 'admin', send: (m) => m.sendVendorApplicationToAdmin('Acme', 'v@x.test') }],
  sendVendorDecision: [
    { audience: 'partner', send: (m) => m.sendVendorDecision('v@x.test', 'Acme', true) },
    { audience: 'none', send: (m) => m.sendVendorDecision('v@x.test', 'Acme', false, 'Eksik belge') },
  ],
  sendAppealToAdmin: [{ audience: 'admin', send: (m) => m.sendAppealToAdmin('Acme') }],
  sendVendorSuspended: [{ audience: 'partner', send: (m) => m.sendVendorSuspended('v@x.test', 'Acme', 'Kural ihlali') }],
  sendVendorReopened: [{ audience: 'partner', send: (m) => m.sendVendorReopened('v@x.test', 'Acme') }],
  sendVendorDocumentsRequested: [{ audience: 'partner', send: (m) => m.sendVendorDocumentsRequested('v@x.test', 'Acme', 'Vergi levhası') }],
  sendProductChangesRequested: [{ audience: 'partner', send: (m) => m.sendProductChangesRequested('v@x.test', 'Koltuk', 'Fotoğraf') }],
  sendProductTakenDown: [{ audience: 'none', send: (m) => m.sendProductTakenDown('v@x.test', 'Koltuk', 'Telif') }],
  sendProductRestored: [{ audience: 'none', send: (m) => m.sendProductRestored('v@x.test', 'Koltuk') }],
  sendVendorInvite: [{ audience: 'partner', send: (m) => m.sendVendorInvite('t@x.test', 'Can', 'Acme', 'Ada', 'inv/+=') }],
  sendAdminInvite: [{ audience: 'admin', send: (m) => m.sendAdminInvite('a@x.test', 'Can', 'Moderatör', 'Ada', 'adm/+=') }],
  sendAccountWarning: [{ audience: 'none', send: (m) => m.sendAccountWarning('u@x.test', 'Ada', 'Spam') }],
  sendAccountSuspended: [
    { audience: 'none', send: (m) => m.sendAccountSuspended('u@x.test', 'Ada', 'Spam', AT) },
    { audience: 'none', send: (m) => m.sendAccountSuspended('u@x.test', 'Ada', 'Spam', null) },
  ],
  sendMessageWarning: [{ audience: 'none', send: (m) => m.sendMessageWarning('u@x.test', 'Ada', 42, 'Hakaret') }],
  sendPasswordReset: [
    { audience: 'web', send: (m) => m.sendPasswordReset('u@x.test', 'Ada', 'rst/+=', Role.END_USER) },
    { audience: 'partner', send: (m) => m.sendPasswordReset('u@x.test', 'Ada', 'rst/+=', Role.VENDOR_USER) },
    { audience: 'admin', send: (m) => m.sendPasswordReset('u@x.test', 'Ada', 'rst/+=', Role.ADMIN) },
  ],
  sendInquiryNotification: [
    { audience: 'web', send: (m) => m.sendInquiryNotification('u@x.test', 'Acme', 'Merhaba', 'th1', 'user') },
    { audience: 'partner', send: (m) => m.sendInquiryNotification('v@x.test', 'Ada', 'x'.repeat(301), 'th1', 'vendor') },
  ],
  sendAccountDeleted: [
    { audience: 'none', send: (m) => m.sendAccountDeleted('u@x.test', 'Ada', AT, 'tr') },
    { audience: 'none', send: (m) => m.sendAccountDeleted('u@x.test', ' ', AT, 'en') },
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

  it('with PARTNER_PUBLIC_URL and ADMIN_PUBLIC_URL unset, every mail is byte-for-byte what it was before P2', async () => {
    const out = await sendAll();
    expect(out.map(({ method, message }) => ({ method, ...message }))).toMatchInlineSnapshot(`
      [
        {
          "html": "<p>Merhaba Ada,</p><p>Renoda hesabını doğrulamak için <a href="https://renoda.app/verify-email?token=tok%2F%2B%3D">buraya tıkla</a>.</p><p>Bu bağlantı 24 saat geçerlidir.</p>",
          "method": "sendEmailVerification",
          "subject": "Renoda — e-posta adresini doğrula",
          "text": "Merhaba Ada,

      Renoda hesabını doğrulamak için bağlantıya tıkla:
      https://renoda.app/verify-email?token=tok%2F%2B%3D

      Bu bağlantı 24 saat geçerlidir.",
          "to": "u@x.test",
        },
        {
          "html": "<p>Merhaba Ada,</p><p>Renoda hesabını doğrulamak için <a href="https://renoda.app/verify-email?token=tok%2F%2B%3D">buraya tıkla</a>.</p><p>Bu bağlantı 24 saat geçerlidir.</p>",
          "method": "sendEmailVerification",
          "subject": "Renoda — e-posta adresini doğrula",
          "text": "Merhaba Ada,

      Renoda hesabını doğrulamak için bağlantıya tıkla:
      https://renoda.app/verify-email?token=tok%2F%2B%3D

      Bu bağlantı 24 saat geçerlidir.",
          "to": "u@x.test",
        },
        {
          "html": "<p>Merhaba Ada,</p><p>Renoda hesabını doğrulamak için <a href="https://renoda.app/verify-email?token=tok%2F%2B%3D">buraya tıkla</a>.</p><p>Bu bağlantı 24 saat geçerlidir.</p>",
          "method": "sendEmailVerification",
          "subject": "Renoda — e-posta adresini doğrula",
          "text": "Merhaba Ada,

      Renoda hesabını doğrulamak için bağlantıya tıkla:
      https://renoda.app/verify-email?token=tok%2F%2B%3D

      Bu bağlantı 24 saat geçerlidir.",
          "to": "u@x.test",
        },
        {
          "method": "sendVendorApplicationReceived",
          "subject": "Renoda — satıcı başvurun alındı",
          "text": "Acme için satıcı başvurun alındı. Ekibimiz inceledikten sonra sonucu e-posta ile bildireceğiz.",
          "to": "v@x.test",
        },
        {
          "method": "sendVendorApplicationToAdmin",
          "subject": "Renoda — yeni satıcı başvurusu: Acme",
          "text": "Acme (v@x.test) satıcı başvurusu yaptı. Yönetim paneli: https://renoda.app/admin/vendors",
          "to": "info@renoda.app",
        },
        {
          "method": "sendVendorDecision",
          "subject": "Renoda — Acme satıcı hesabın onaylandı",
          "text": "Tebrikler! Acme satıcı hesabın onaylandı. Satıcı paneline giriş yapıp ürünlerini ekleyebilirsin: https://renoda.app/vendor",
          "to": "v@x.test",
        },
        {
          "method": "sendVendorDecision",
          "subject": "Renoda — Acme satıcı başvurun hakkında",
          "text": "Acme için satıcı başvurun onaylanmadı.

      Gerekçe: Eksik belge

      Sorularınız için bize yazabilirsiniz.",
          "to": "v@x.test",
        },
        {
          "method": "sendAppealToAdmin",
          "subject": "Renoda — yeni itiraz: Acme",
          "text": "Acme hesap kararına itiraz etti. İtiraz kuyruğu: https://renoda.app/admin/moderation",
          "to": "info@renoda.app",
        },
        {
          "method": "sendVendorSuspended",
          "subject": "Renoda — Acme satıcı hesabın askıya alındı",
          "text": "Acme satıcı hesabın askıya alındı. Ürünlerin şu an müşterilere gösterilmiyor ve portal salt okunur.

      Gerekçe: Kural ihlali

      Karara 30 gün içinde itiraz edebilirsin: https://renoda.app/vendor/appeal",
          "to": "v@x.test",
        },
        {
          "method": "sendVendorReopened",
          "subject": "Renoda — Acme başvurun yeniden incelemede",
          "text": "Acme için satıcı başvurun yeniden incelemeye alındı. Sonucu e-posta ile bildireceğiz. Bu sürede başvuru bilgilerini satıcı panelinden güncelleyebilirsin: https://renoda.app/vendor",
          "to": "v@x.test",
        },
        {
          "method": "sendVendorDocumentsRequested",
          "subject": "Renoda — Acme başvurun için belge gerekiyor",
          "text": "Acme başvurunu değerlendirebilmemiz için belge yüklemen gerekiyor.

      Not: Vergi levhası

      Belgeleri satıcı panelinden yükleyebilirsin: https://renoda.app/vendor",
          "to": "v@x.test",
        },
        {
          "method": "sendProductChangesRequested",
          "subject": "Renoda — Koltuk için düzeltme isteği",
          "text": "Ekibimiz Koltuk ilanında düzeltme istiyor. Ürün yayında kalıyor.

      Not: Fotoğraf

      Ürünü satıcı panelinden düzenleyebilirsin: https://renoda.app/vendor/products",
          "to": "v@x.test",
        },
        {
          "method": "sendProductTakenDown",
          "subject": "Renoda — Koltuk yayından kaldırıldı",
          "text": "Koltuk ilanı ekibimiz tarafından yayından kaldırıldı ve müşterilere gösterilmiyor.

      Gerekçe: Telif

      Sorunu giderdiğinde destek ekibimize yazabilirsin; ürün yeniden incelenir.",
          "to": "v@x.test",
        },
        {
          "method": "sendProductRestored",
          "subject": "Renoda — Koltuk yeniden yayında",
          "text": "Koltuk ilanı yeniden müşterilere açıldı.",
          "to": "v@x.test",
        },
        {
          "method": "sendVendorInvite",
          "subject": "Renoda — Acme seni ekibine davet etti",
          "text": "Merhaba Can,

      Ada, seni Acme satıcı ekibine davet etti. Hesabını oluşturmak için bağlantıya tıkla (7 gün geçerli, tek kullanımlık):
      https://renoda.app/vendor-invite?token=inv%2F%2B%3D

      Bu daveti beklemiyorsan bu e-postayı yok sayabilirsin.",
          "to": "t@x.test",
        },
        {
          "method": "sendAdminInvite",
          "subject": "Renoda — yönetim paneline davet edildin",
          "text": "Merhaba Can,

      Ada, seni Renoda yönetim ekibine "Moderatör" rolüyle davet etti. Hesabını oluşturmak için bağlantıya tıkla (7 gün geçerli, tek kullanımlık):
      https://renoda.app/admin-invite?token=adm%2F%2B%3D

      Bu daveti beklemiyorsan bu e-postayı yok sayabilirsin.",
          "to": "a@x.test",
        },
        {
          "method": "sendAccountWarning",
          "subject": "Renoda — hesabınla ilgili uyarı",
          "text": "Merhaba Ada,

      Hesabının kullanımıyla ilgili bir uyarı aldın:

      Spam

      Tekrarlanması hâlinde hesabın geçici olarak askıya alınabilir. Sorularınız için bize yazabilirsiniz.",
          "to": "u@x.test",
        },
        {
          "method": "sendAccountSuspended",
          "subject": "Renoda — hesabın askıya alındı",
          "text": "Merhaba Ada,

      Hesabın 1 Aralık 2026 12:30 tarihine kadar askıya alındı.

      Gerekçe: Spam

      Bu sürede giriş yapamazsın. Sorularınız için bize yazabilirsiniz.",
          "to": "u@x.test",
        },
        {
          "method": "sendAccountSuspended",
          "subject": "Renoda — hesabın askıya alındı",
          "text": "Merhaba Ada,

      Hesabın bir sonraki karara kadar askıya alındı.

      Gerekçe: Spam

      Bu sürede giriş yapamazsın. Sorularınız için bize yazabilirsiniz.",
          "to": "u@x.test",
        },
        {
          "method": "sendMessageWarning",
          "subject": "Renoda — #TLP-00042 görüşmesiyle ilgili uyarı",
          "text": "Merhaba Ada,

      Bir görüşmedeki mesajların topluluk kurallarımıza uymadığı için uyarı aldın:

      Hakaret

      Tekrarlanması hâlinde görüşmeler kısıtlanabilir veya hesabın askıya alınabilir.",
          "to": "u@x.test",
        },
        {
          "method": "sendPasswordReset",
          "subject": "Renoda — şifre sıfırlama",
          "text": "Merhaba Ada,

      Şifreni sıfırlamak için bağlantıya tıkla (30 dakika geçerli, tek kullanımlık):
      https://renoda.app/reset-password?token=rst%2F%2B%3D

      Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin.",
          "to": "u@x.test",
        },
        {
          "method": "sendPasswordReset",
          "subject": "Renoda — şifre sıfırlama",
          "text": "Merhaba Ada,

      Şifreni sıfırlamak için bağlantıya tıkla (30 dakika geçerli, tek kullanımlık):
      https://renoda.app/reset-password?token=rst%2F%2B%3D

      Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin.",
          "to": "u@x.test",
        },
        {
          "method": "sendPasswordReset",
          "subject": "Renoda — şifre sıfırlama",
          "text": "Merhaba Ada,

      Şifreni sıfırlamak için bağlantıya tıkla (30 dakika geçerli, tek kullanımlık):
      https://renoda.app/reset-password?token=rst%2F%2B%3D

      Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin.",
          "to": "u@x.test",
        },
        {
          "method": "sendInquiryNotification",
          "subject": "Renoda — Acme sana yazdı",
          "text": "Acme:

      "Merhaba"

      Cevaplamak için: https://renoda.app/messages/th1",
          "to": "u@x.test",
        },
        {
          "method": "sendInquiryNotification",
          "subject": "Renoda — Ada sana yazdı",
          "text": "Ada:

      "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx…"

      Cevaplamak için: https://renoda.app/vendor/inbox/th1",
          "to": "v@x.test",
        },
        {
          "method": "sendAccountDeleted",
          "subject": "Renoda — hesabın silindi",
          "text": "Merhaba Ada,

      Renoda hesabın isteğin üzerine kapatıldı ve tüm oturumların sonlandırıldı. Odaların, tasarımların, nesne fotoğrafların ve oluşturulan 3D modeller silindi; kalan kayıtlar en geç 2026-12-01 tarihinde kalıcı olarak silinecek.

      Bu işlemi sen yapmadıysan hemen bize yaz.",
          "to": "u@x.test",
        },
        {
          "method": "sendAccountDeleted",
          "subject": "Renoda — your account was deleted",
          "text": "Hello,

      Your Renoda account was closed at your request and you were signed out everywhere. Your rooms, designs, object photos and generated 3D models are removed; the remaining records are erased for good by 2026-12-01.

      If this was not you, write to us right away.",
          "to": "u@x.test",
        },
        {
          "method": "sendNewDeviceSignIn",
          "subject": "Renoda — hesabına yeni bir cihazdan giriş yapıldı",
          "text": "Merhaba Ada,

      Renoda hesabına yeni bir cihazdan giriş yapıldı: iPhone (ülke: TR), 1 Aralık 2026 12:30 (İstanbul saati).

      Bu sensen bir şey yapmana gerek yok. Sen değilsen hemen şifreni değiştir ve tanımadığın oturumları kapat: https://renoda.app/settings",
          "to": "u@x.test",
        },
        {
          "method": "sendNewDeviceSignIn",
          "subject": "Renoda — new sign-in to your account",
          "text": "Hello Ada,

      Your Renoda account was signed in from a new device: Mac, 1 December 2026 at 12:30 (Istanbul time).

      If this was you, there is nothing to do. If not, change your password now and close the sessions you do not recognise: https://renoda.app/vendor/settings",
          "to": "v@x.test",
        },
        {
          "method": "sendNewDeviceSignIn",
          "subject": "Renoda — hesabına yeni bir cihazdan giriş yapıldı",
          "text": "Merhaba Ada,

      Renoda hesabına yeni bir cihazdan giriş yapıldı: Mac (ülke: DE), 1 Aralık 2026 12:30 (İstanbul saati).

      Bu sensen bir şey yapmana gerek yok. Sen değilsen hemen şifreni değiştir ve tanımadığın oturumları kapat: https://renoda.app/admin/account",
          "to": "a@x.test",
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

  it('maps account roles to sites', () => {
    expect(audienceForRole(Role.END_USER)).toBe('web');
    expect(audienceForRole(Role.VENDOR_USER)).toBe('partner');
    expect(audienceForRole(Role.ADMIN)).toBe('admin');
  });
});
