import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService, type MailAudience } from '../config/app-config.service';
import { Role } from '../generated/prisma/client';
import { MailerPort } from './mailer.port';

/**
 * Transactional templates. Plain text first (works everywhere), minimal HTML second.
 * Sending never throws into request handlers: a mail outage must not block registration.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger(MailService.name);

  constructor(
    private readonly mailer: MailerPort,
    private readonly config: AppConfigService,
  ) {}

  /** `role`: the recipient's role; the link opens on that role's own site (subdomains P2). */
  async sendEmailVerification(to: string, name: string, token: string, role: Role): Promise<void> {
    const url = `${this.base(audienceForRole(role))}/verify-email?token=${encodeURIComponent(token)}`;
    await this.safeSend({
      to,
      subject: 'Renoda — e-posta adresini doğrula',
      text: `Merhaba ${name},\n\nRenoda hesabını doğrulamak için bağlantıya tıkla:\n${url}\n\nBu bağlantı 24 saat geçerlidir.`,
      html: `<p>Merhaba ${escape(name)},</p><p>Renoda hesabını doğrulamak için <a href="${url}">buraya tıkla</a>.</p><p>Bu bağlantı 24 saat geçerlidir.</p>`,
    });
  }

  async sendVendorApplicationReceived(to: string, companyName: string): Promise<void> {
    await this.safeSend({
      to,
      subject: 'Renoda — satıcı başvurun alındı',
      text: `${companyName} için satıcı başvurun alındı. Ekibimiz inceledikten sonra sonucu e-posta ile bildireceğiz.`,
    });
  }

  async sendVendorApplicationToAdmin(companyName: string, applicantEmail: string): Promise<void> {
    await this.safeSend({
      to: this.config.get('ADMIN_EMAIL'),
      subject: `Renoda — yeni satıcı başvurusu: ${companyName}`,
      text: `${companyName} (${applicantEmail}) satıcı başvurusu yaptı. Yönetim paneli: ${this.base('admin')}/admin/vendors`,
    });
  }

  async sendVendorDecision(
    to: string,
    companyName: string,
    approved: boolean,
    reason?: string,
  ): Promise<void> {
    await this.safeSend({
      to,
      subject: approved
        ? `Renoda — ${companyName} satıcı hesabın onaylandı`
        : `Renoda — ${companyName} satıcı başvurun hakkında`,
      text: approved
        ? `Tebrikler! ${companyName} satıcı hesabın onaylandı. Satıcı paneline giriş yapıp ürünlerini ekleyebilirsin: ${this.base('partner')}/vendor`
        : `${companyName} için satıcı başvurun onaylanmadı.${reason ? `\n\nGerekçe: ${reason}` : ''}\n\nSorularınız için bize yazabilirsiniz.`,
    });
  }

  /** A18 notify.newAppeal: a vendor appealed an account decision (A15 queue). */
  async sendAppealToAdmin(companyName: string): Promise<void> {
    await this.safeSend({
      to: this.config.get('ADMIN_EMAIL'),
      subject: `Renoda — yeni itiraz: ${companyName}`,
      text: `${companyName} hesap kararına itiraz etti. İtiraz kuyruğu: ${this.base('admin')}/admin/moderation`,
    });
  }

  /** V02: the account was suspended; listings are hidden and the portal is read-only until a decision changes. */
  async sendVendorSuspended(to: string, companyName: string, reason?: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Renoda — ${companyName} satıcı hesabın askıya alındı`,
      text: `${companyName} satıcı hesabın askıya alındı. Ürünlerin şu an müşterilere gösterilmiyor ve portal salt okunur.${reason ? `\n\nGerekçe: ${reason}` : ''}\n\nKarara 30 gün içinde itiraz edebilirsin: ${this.base('partner')}/vendor/appeal`,
    });
  }

  /** A04: a rejected application is back in the review queue. */
  async sendVendorReopened(to: string, companyName: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Renoda — ${companyName} başvurun yeniden incelemede`,
      text: `${companyName} için satıcı başvurun yeniden incelemeye alındı. Sonucu e-posta ile bildireceğiz. Bu sürede başvuru bilgilerini satıcı panelinden güncelleyebilirsin: ${this.base('partner')}/vendor`,
    });
  }

  /** A27 "Belge iste": the team needs (more) documents before deciding on the application. */
  async sendVendorDocumentsRequested(to: string, companyName: string, note: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Renoda — ${companyName} başvurun için belge gerekiyor`,
      text: `${companyName} başvurunu değerlendirebilmemiz için belge yüklemen gerekiyor.

Not: ${note}

Belgeleri satıcı panelinden yükleyebilirsin: ${this.base('partner')}/vendor`,
    });
  }

  /** A11 "Düzeltme iste": the listing stays live; the team asks the vendor to fix it. */
  async sendProductChangesRequested(to: string, productName: string, note: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Renoda — ${productName} için düzeltme isteği`,
      text: `Ekibimiz ${productName} ilanında düzeltme istiyor. Ürün yayında kalıyor.\n\nNot: ${note}\n\nÜrünü satıcı panelinden düzenleyebilirsin: ${this.base('partner')}/vendor/products`,
    });
  }

  /** A11 "Yayından kaldır": hidden from customers until the team restores it. */
  async sendProductTakenDown(to: string, productName: string, reason: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Renoda — ${productName} yayından kaldırıldı`,
      text: `${productName} ilanı ekibimiz tarafından yayından kaldırıldı ve müşterilere gösterilmiyor.\n\nGerekçe: ${reason}\n\nSorunu giderdiğinde destek ekibimize yazabilirsin; ürün yeniden incelenir.`,
    });
  }

  async sendProductRestored(to: string, productName: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Renoda — ${productName} yeniden yayında`,
      text: `${productName} ilanı yeniden müşterilere açıldı.`,
    });
  }

  /** V19: invitation for a colleague to join a vendor team; the link is single-use and expires in 7 days. */
  async sendVendorInvite(to: string, name: string, companyName: string, inviterName: string, token: string): Promise<void> {
    const url = `${this.base('partner')}/vendor-invite?token=${encodeURIComponent(token)}`;
    await this.safeSend({
      to,
      subject: `Renoda — ${companyName} seni ekibine davet etti`,
      text: `Merhaba ${name},\n\n${inviterName}, seni ${companyName} satıcı ekibine davet etti. Hesabını oluşturmak için bağlantıya tıkla (7 gün geçerli, tek kullanımlık):\n${url}\n\nBu daveti beklemiyorsan bu e-postayı yok sayabilirsin.`,
    });
  }

  /** A14: an invitation to the admin team (7 days, single use). */
  async sendAdminInvite(to: string, name: string, roleLabel: string, inviterName: string, token: string): Promise<void> {
    const url = `${this.base('admin')}/admin-invite?token=${encodeURIComponent(token)}`;
    await this.safeSend({
      to,
      subject: 'Renoda — yönetim paneline davet edildin',
      text: `Merhaba ${name},

${inviterName}, seni Renoda yönetim ekibine "${roleLabel}" rolüyle davet etti. Hesabını oluşturmak için bağlantıya tıkla (7 gün geçerli, tek kullanımlık):
${url}

Bu daveti beklemiyorsan bu e-postayı yok sayabilirsin.`,
    });
  }

  /** A24 "Uyarı gönder": a written warning about the account's behaviour. */
  async sendAccountWarning(to: string, name: string, note: string): Promise<void> {
    await this.safeSend({
      to,
      subject: 'Renoda — hesabınla ilgili uyarı',
      text: `Merhaba ${name},

Hesabının kullanımıyla ilgili bir uyarı aldın:

${note}

Tekrarlanması hâlinde hesabın geçici olarak askıya alınabilir. Sorularınız için bize yazabilirsiniz.`,
    });
  }

  /** A24 "Geçici askı": sign-in is blocked until the date (or until lifted). */
  async sendAccountSuspended(to: string, name: string, note: string, until: Date | null): Promise<void> {
    const end = until ? until.toLocaleString('tr-TR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Istanbul' }) : null;
    await this.safeSend({
      to,
      subject: 'Renoda — hesabın askıya alındı',
      text: `Merhaba ${name},

Hesabın ${end ? `${end} tarihine kadar` : 'bir sonraki karara kadar'} askıya alındı.

Gerekçe: ${note}

Bu sürede giriş yapamazsın. Sorularınız için bize yazabilirsiniz.`,
    });
  }

  /** A28 "Uyarı": the reported side of an inquiry thread is warned. */
  async sendMessageWarning(to: string, name: string, threadNumber: number, note: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Renoda — #TLP-${String(threadNumber).padStart(5, '0')} görüşmesiyle ilgili uyarı`,
      text: `Merhaba ${name},

Bir görüşmedeki mesajların topluluk kurallarımıza uymadığı için uyarı aldın:

${note}

Tekrarlanması hâlinde görüşmeler kısıtlanabilir veya hesabın askıya alınabilir.`,
    });
  }

  /** `role`: the recipient's role; the link opens on that role's own site (subdomains P2). */
  async sendPasswordReset(to: string, name: string, token: string, role: Role): Promise<void> {
    const url = `${this.base(audienceForRole(role))}/reset-password?token=${encodeURIComponent(token)}`;
    await this.safeSend({
      to,
      subject: 'Renoda — şifre sıfırlama',
      text: `Merhaba ${name},\n\nŞifreni sıfırlamak için bağlantıya tıkla (30 dakika geçerli, tek kullanımlık):\n${url}\n\nBu isteği sen yapmadıysan bu e-postayı yok sayabilirsin.`,
    });
  }

  /** FR-MSG-03: new-message notification by e-mail (push is Second Increment). */
  async sendInquiryNotification(to: string, fromName: string, excerpt: string, threadId: string, recipient: 'user' | 'vendor'): Promise<void> {
    const path = recipient === 'vendor' ? `/vendor/inbox/${threadId}` : `/messages/${threadId}`;
    await this.safeSend({
      to,
      subject: `Renoda — ${fromName} sana yazdı`,
      text: `${fromName}:\n\n"${excerpt.slice(0, 300)}${excerpt.length > 300 ? '…' : ''}"\n\nCevaplamak için: ${this.base(recipient === 'vendor' ? 'partner' : 'web')}${path}`,
    });
  }

  /**
   * M9-3D: the farewell mail to the address of an account that is being deleted (sent before the address is anonymised). Outside
   * production it only goes to the local sink (Mailpit) or nowhere (noop): a developer's database must never mail real addresses.
   * The failure log never carries the address.
   */
  async sendAccountDeleted(to: string, name: string, hardDeleteAt: Date, locale: string): Promise<void> {
    const { provider, smtpHost } = this.config.mail;
    const local = ['localhost', '127.0.0.1', '::1'].includes(smtpHost);
    if (!this.config.isProduction && !(provider === 'noop' || (provider === 'smtp' && local))) return;
    const en = locale === 'en';
    const date = hardDeleteAt.toISOString().slice(0, 10);
    const hello = name.trim() ? (en ? `Hello ${name.trim()},` : `Merhaba ${name.trim()},`) : en ? 'Hello,' : 'Merhaba,';
    try {
      await this.mailer.send(
        en
          ? {
              to,
              subject: 'Renoda — your account was deleted',
              text: `${hello}\n\nYour Renoda account was closed at your request and you were signed out everywhere. Your rooms, designs, object photos and generated 3D models are removed; the remaining records are erased for good by ${date}.\n\nIf this was not you, write to us right away.`,
            }
          : {
              to,
              subject: 'Renoda — hesabın silindi',
              text: `${hello}\n\nRenoda hesabın isteğin üzerine kapatıldı ve tüm oturumların sonlandırıldı. Odaların, tasarımların, nesne fotoğrafların ve oluşturulan 3D modeller silindi; kalan kayıtlar en geç ${date} tarihinde kalıcı olarak silinecek.\n\nBu işlemi sen yapmadıysan hemen bize yaz.`,
            },
      );
    } catch (err) {
      this.log.error({ err: (err as Error).message.replaceAll(to, '<address>') }, 'account-deleted mail failed');
    }
  }

  /**
   * M3: a sign-in from a device this account has not used in the last 90 days. Same rule as {@link sendAccountDeleted} outside
   * production (only the local sink or nowhere). Carries no address, no IP and no link that signs anyone in; the link opens the
   * page with the session list. The failure log never carries the address.
   */
  async sendNewDeviceSignIn(
    to: string,
    name: string,
    info: { at: Date; device: string; country: string | null; settingsPath: string; role: Role },
    locale: string,
  ): Promise<void> {
    const { provider, smtpHost } = this.config.mail;
    const local = ['localhost', '127.0.0.1', '::1'].includes(smtpHost);
    if (!this.config.isProduction && !(provider === 'noop' || (provider === 'smtp' && local))) return;
    const en = locale === 'en';
    const when = info.at.toLocaleString(en ? 'en-GB' : 'tr-TR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Istanbul' });
    const url = `${this.base(audienceForRole(info.role))}${info.settingsPath}`;
    const hello = name.trim() ? (en ? `Hello ${name.trim()},` : `Merhaba ${name.trim()},`) : en ? 'Hello,' : 'Merhaba,';
    const where = info.country ? (en ? ` (country: ${info.country})` : ` (ülke: ${info.country})`) : '';
    const message = en
      ? {
          to,
          subject: 'Renoda — new sign-in to your account',
          text: `${hello}\n\nYour Renoda account was signed in from a new device: ${info.device}${where}, ${when} (Istanbul time).\n\nIf this was you, there is nothing to do. If not, change your password now and close the sessions you do not recognise: ${url}`,
        }
      : {
          to,
          subject: 'Renoda — hesabına yeni bir cihazdan giriş yapıldı',
          text: `${hello}\n\nRenoda hesabına yeni bir cihazdan giriş yapıldı: ${info.device}${where}, ${when} (İstanbul saati).\n\nBu sensen bir şey yapmana gerek yok. Sen değilsen hemen şifreni değiştir ve tanımadığın oturumları kapat: ${url}`,
        };
    try {
      await this.mailer.send(message);
    } catch (err) {
      this.log.error({ err: (err as Error).message.replaceAll(to, '<address>') }, 'new-device mail failed');
    }
  }

  /** The link base for a mail audience; unset partner/admin URLs fall back to WEB_PUBLIC_URL (today's links). */
  private base(audience: MailAudience): string {
    return this.config.publicUrlFor(audience);
  }

  private async safeSend(message: Parameters<MailerPort['send']>[0]): Promise<void> {
    try {
      await this.mailer.send(message);
    } catch (err) {
      this.log.error({ to: message.to, subject: message.subject, err }, 'mail send failed');
    }
  }
}

/** Subdomains P2: the site a mail to an account of this role links to. */
export function audienceForRole(role: Role): MailAudience {
  if (role === Role.ADMIN) return 'admin';
  if (role === Role.VENDOR_USER) return 'partner';
  return 'web';
}

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
