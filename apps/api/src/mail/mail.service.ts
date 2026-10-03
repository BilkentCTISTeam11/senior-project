import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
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

  async sendEmailVerification(to: string, name: string, token: string): Promise<void> {
    const url = `${this.config.webUrl}/verify-email?token=${encodeURIComponent(token)}`;
    await this.safeSend({
      to,
      subject: 'Keyif — e-posta adresini doğrula',
      text: `Merhaba ${name},\n\nKeyif hesabını doğrulamak için bağlantıya tıkla:\n${url}\n\nBu bağlantı 24 saat geçerlidir.`,
      html: `<p>Merhaba ${escape(name)},</p><p>Keyif hesabını doğrulamak için <a href="${url}">buraya tıkla</a>.</p><p>Bu bağlantı 24 saat geçerlidir.</p>`,
    });
  }

  async sendVendorApplicationReceived(to: string, companyName: string): Promise<void> {
    await this.safeSend({
      to,
      subject: 'Keyif — satıcı başvurun alındı',
      text: `${companyName} için satıcı başvurun alındı. Ekibimiz inceledikten sonra sonucu e-posta ile bildireceğiz.`,
    });
  }

  async sendVendorApplicationToAdmin(companyName: string, applicantEmail: string): Promise<void> {
    await this.safeSend({
      to: this.config.get('ADMIN_EMAIL'),
      subject: `Keyif — yeni satıcı başvurusu: ${companyName}`,
      text: `${companyName} (${applicantEmail}) satıcı başvurusu yaptı. Yönetim paneli: ${this.config.webUrl}/admin/vendors`,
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
        ? `Keyif — ${companyName} satıcı hesabın onaylandı`
        : `Keyif — ${companyName} satıcı başvurun hakkında`,
      text: approved
        ? `Tebrikler! ${companyName} satıcı hesabın onaylandı. Satıcı paneline giriş yapıp ürünlerini ekleyebilirsin: ${this.config.webUrl}/vendor`
        : `${companyName} için satıcı başvurun onaylanmadı.${reason ? `\n\nGerekçe: ${reason}` : ''}\n\nSorularınız için bize yazabilirsiniz.`,
    });
  }

  /** A18 notify.newAppeal: a vendor appealed an account decision (A15 queue). */
  async sendAppealToAdmin(companyName: string): Promise<void> {
    await this.safeSend({
      to: this.config.get('ADMIN_EMAIL'),
      subject: `Keyif — yeni itiraz: ${companyName}`,
      text: `${companyName} hesap kararına itiraz etti. İtiraz kuyruğu: ${this.config.webUrl}/admin/moderation`,
    });
  }

  /** V02: the account was suspended; listings are hidden and the portal is read-only until a decision changes. */
  async sendVendorSuspended(to: string, companyName: string, reason?: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Keyif — ${companyName} satıcı hesabın askıya alındı`,
      text: `${companyName} satıcı hesabın askıya alındı. Ürünlerin şu an müşterilere gösterilmiyor ve portal salt okunur.${reason ? `\n\nGerekçe: ${reason}` : ''}\n\nKarara 30 gün içinde itiraz edebilirsin: ${this.config.webUrl}/vendor/appeal`,
    });
  }

  /** A04: a rejected application is back in the review queue. */
  async sendVendorReopened(to: string, companyName: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Keyif — ${companyName} başvurun yeniden incelemede`,
      text: `${companyName} için satıcı başvurun yeniden incelemeye alındı. Sonucu e-posta ile bildireceğiz. Bu sürede başvuru bilgilerini satıcı panelinden güncelleyebilirsin: ${this.config.webUrl}/vendor`,
    });
  }

  /** A27 "Belge iste": the team needs (more) documents before deciding on the application. */
  async sendVendorDocumentsRequested(to: string, companyName: string, note: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Keyif — ${companyName} başvurun için belge gerekiyor`,
      text: `${companyName} başvurunu değerlendirebilmemiz için belge yüklemen gerekiyor.

Not: ${note}

Belgeleri satıcı panelinden yükleyebilirsin: ${this.config.webUrl}/vendor`,
    });
  }

  /** A11 "Düzeltme iste": the listing stays live; the team asks the vendor to fix it. */
  async sendProductChangesRequested(to: string, productName: string, note: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Keyif — ${productName} için düzeltme isteği`,
      text: `Ekibimiz ${productName} ilanında düzeltme istiyor. Ürün yayında kalıyor.\n\nNot: ${note}\n\nÜrünü satıcı panelinden düzenleyebilirsin: ${this.config.webUrl}/vendor/products`,
    });
  }

  /** A11 "Yayından kaldır": hidden from customers until the team restores it. */
  async sendProductTakenDown(to: string, productName: string, reason: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Keyif — ${productName} yayından kaldırıldı`,
      text: `${productName} ilanı ekibimiz tarafından yayından kaldırıldı ve müşterilere gösterilmiyor.\n\nGerekçe: ${reason}\n\nSorunu giderdiğinde destek ekibimize yazabilirsin; ürün yeniden incelenir.`,
    });
  }

  async sendProductRestored(to: string, productName: string): Promise<void> {
    await this.safeSend({
      to,
      subject: `Keyif — ${productName} yeniden yayında`,
      text: `${productName} ilanı yeniden müşterilere açıldı.`,
    });
  }

  /** V19: invitation for a colleague to join a vendor team; the link is single-use and expires in 7 days. */
  async sendVendorInvite(to: string, name: string, companyName: string, inviterName: string, token: string): Promise<void> {
    const url = `${this.config.webUrl}/vendor-invite?token=${encodeURIComponent(token)}`;
    await this.safeSend({
      to,
      subject: `Keyif — ${companyName} seni ekibine davet etti`,
      text: `Merhaba ${name},\n\n${inviterName}, seni ${companyName} satıcı ekibine davet etti. Hesabını oluşturmak için bağlantıya tıkla (7 gün geçerli, tek kullanımlık):\n${url}\n\nBu daveti beklemiyorsan bu e-postayı yok sayabilirsin.`,
    });
  }

  async sendPasswordReset(to: string, name: string, token: string): Promise<void> {
    const url = `${this.config.webUrl}/reset-password?token=${encodeURIComponent(token)}`;
    await this.safeSend({
      to,
      subject: 'Keyif — şifre sıfırlama',
      text: `Merhaba ${name},\n\nŞifreni sıfırlamak için bağlantıya tıkla (30 dakika geçerli, tek kullanımlık):\n${url}\n\nBu isteği sen yapmadıysan bu e-postayı yok sayabilirsin.`,
    });
  }

  /** FR-MSG-03: new-message notification by e-mail (push is Second Increment). */
  async sendInquiryNotification(to: string, fromName: string, excerpt: string, threadId: string, recipient: 'user' | 'vendor'): Promise<void> {
    const path = recipient === 'vendor' ? `/vendor/inbox/${threadId}` : `/messages/${threadId}`;
    await this.safeSend({
      to,
      subject: `Keyif — ${fromName} sana yazdı`,
      text: `${fromName}:\n\n"${excerpt.slice(0, 300)}${excerpt.length > 300 ? '…' : ''}"\n\nCevaplamak için: ${this.config.webUrl}${path}`,
    });
  }

  private async safeSend(message: Parameters<MailerPort['send']>[0]): Promise<void> {
    try {
      await this.mailer.send(message);
    } catch (err) {
      this.log.error({ to: message.to, subject: message.subject, err }, 'mail send failed');
    }
  }
}

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
