import { Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService, type MailAudience } from '../config/app-config.service';
import { isReservedEmail } from '../common/reserved-identity';
import { Role } from '../generated/prisma/client';
import { MailSuppressionService } from './mail-suppression.service';
import { type MailMessage, MailerPort } from './mailer.port';

/** The address people write to when something in a mail is wrong (placeholder until a dedicated support inbox exists). */
export const SUPPORT_ADDRESS = 'info@renoda.app';

type Locale = 'tr' | 'en';

/** One transactional mail before layout: who it greets, what it says, at most one action link. */
interface Content {
  /** The recipient's name; empty or missing greets without a name. `null`: no greeting (mails to the team mailbox). */
  name?: string | null;
  paragraphs: string[];
  action?: { label: string; url: string };
  /** Paragraphs after the action (validity, "ignore this if…"). */
  after?: string[];
}

const FOOTER: Record<Locale, string[]> = {
  tr: [`Renoda · renoda.app`, `Bir sorun varsa ${SUPPORT_ADDRESS} adresine yazabilirsin.`, 'Bu e-posta Renoda’daki bir işlem üzerine otomatik gönderildi.'],
  en: [`Renoda · renoda.app`, `If something is wrong, write to ${SUPPORT_ADDRESS}.`, 'This e-mail was sent automatically after an action on Renoda.'],
};

/**
 * Transactional templates: every mail has a plain-text part and a plain HTML part from the same content, sender "Renoda",
 * the footer above and no marketing. Brand voice: "sen", short sentences. Links open on the recipient's own site (subdomains
 * P2). Sending never throws into request handlers: a mail outage must not block registration. Logs never carry the address.
 */
@Injectable()
export class MailService {
  private readonly log = new Logger(MailService.name);

  constructor(
    private readonly mailer: MailerPort,
    private readonly config: AppConfigService,
    /** Bounce tracking (MAIL_BOUNCE_TRACKING); absent in unit tests that build the service by hand. */
    @Optional() private readonly suppressions?: MailSuppressionService,
  ) {}

  /** `role`: the recipient's role; the link opens on that role's own site (subdomains P2). */
  async sendEmailVerification(to: string, name: string, token: string, role: Role, locale = 'tr'): Promise<void> {
    const url = `${this.base(audienceForRole(role))}/verify-email?token=${encodeURIComponent(token)}`;
    const en = locale === 'en';
    await this.deliver(
      'verify-email',
      this.compose(
        to,
        en ? 'Renoda — verify your e-mail address' : 'Renoda — e-posta adresini doğrula',
        en
          ? { name, paragraphs: ['Confirm that this address is yours to finish setting up your Renoda account.'], action: { label: 'Verify my address', url }, after: ['The link is valid for 24 hours. If you did not create an account, you can ignore this e-mail.'] }
          : { name, paragraphs: ['Renoda hesabını tamamlamak için bu adresin sana ait olduğunu doğrula.'], action: { label: 'Adresimi doğrula', url }, after: ['Bağlantı 24 saat geçerli. Hesap açmadıysan bu e-postayı yok sayabilirsin.'] },
        en ? 'en' : 'tr',
      ),
    );
  }

  async sendVendorApplicationReceived(to: string, companyName: string): Promise<void> {
    await this.deliver(
      'vendor-application-received',
      this.compose(to, 'Renoda — satıcı başvurun alındı', {
        paragraphs: [`${companyName} için satıcı başvurun bize ulaştı. Ekibimiz inceledikten sonra sonucu e-posta ile bildireceğiz.`],
        action: { label: 'Başvurunu gör', url: `${this.base('partner')}/vendor` },
      }),
    );
  }

  async sendVendorApplicationToAdmin(companyName: string, applicantEmail: string): Promise<void> {
    await this.deliver(
      'vendor-application-admin',
      this.compose(this.config.get('ADMIN_EMAIL'), `Renoda — yeni satıcı başvurusu: ${companyName}`, {
        name: null,
        paragraphs: [`${companyName} (${applicantEmail}) satıcı başvurusu yaptı.`],
        action: { label: 'Başvuruları aç', url: `${this.base('admin')}/admin/vendors` },
      }),
    );
  }

  /** A first decision on an application: approved, or rejected with an optional reason (the vendor may appeal it). */
  async sendVendorDecision(to: string, companyName: string, approved: boolean, reason?: string): Promise<void> {
    await this.deliver(
      approved ? 'vendor-approved' : 'vendor-rejected',
      approved
        ? this.compose(to, `Renoda — ${companyName} satıcı hesabın onaylandı`, {
            paragraphs: [`${companyName} satıcı hesabın onaylandı. Satıcı paneline girip ürünlerini ekleyebilirsin.`],
            action: { label: 'Satıcı paneline git', url: `${this.base('partner')}/vendor` },
          })
        : this.compose(to, `Renoda — ${companyName} satıcı başvurun hakkında`, {
            paragraphs: [`${companyName} için satıcı başvurun onaylanmadı.`, ...(reason ? [`Gerekçe: ${reason}`] : []), 'Karara 30 gün içinde itiraz edebilirsin.'],
            action: { label: 'İtiraz et', url: `${this.base('partner')}/vendor/appeal` },
          }),
    );
  }

  /** A04 "Yeniden aç" on a suspended account: the suspension is lifted (not a first approval). */
  async sendVendorReinstated(to: string, companyName: string): Promise<void> {
    await this.deliver(
      'vendor-reinstated',
      this.compose(to, `Renoda — ${companyName} satıcı hesabın yeniden açıldı`, {
        paragraphs: [`${companyName} satıcı hesabındaki askı kaldırıldı. Ürünlerin yeniden müşterilere gösteriliyor ve paneli eskisi gibi kullanabilirsin.`],
        action: { label: 'Satıcı paneline git', url: `${this.base('partner')}/vendor` },
      }),
    );
  }

  /** A18 notify.newAppeal: a vendor appealed an account decision (A15 queue). */
  async sendAppealToAdmin(companyName: string): Promise<void> {
    await this.deliver(
      'appeal-admin',
      this.compose(this.config.get('ADMIN_EMAIL'), `Renoda — yeni itiraz: ${companyName}`, {
        name: null,
        paragraphs: [`${companyName} hesap kararına itiraz etti.`],
        action: { label: 'İtiraz kuyruğunu aç', url: `${this.base('admin')}/admin/moderation` },
      }),
    );
  }

  /** V02: the account was suspended; listings are hidden and the portal is read-only until a decision changes. */
  async sendVendorSuspended(to: string, companyName: string, reason?: string): Promise<void> {
    await this.deliver(
      'vendor-suspended',
      this.compose(to, `Renoda — ${companyName} satıcı hesabın askıya alındı`, {
        paragraphs: [
          `${companyName} satıcı hesabın askıya alındı. Ürünlerin şu an müşterilere gösterilmiyor ve panel salt okunur.`,
          ...(reason ? [`Gerekçe: ${reason}`] : []),
          'Karara 30 gün içinde itiraz edebilirsin.',
        ],
        action: { label: 'İtiraz et', url: `${this.base('partner')}/vendor/appeal` },
      }),
    );
  }

  /** A04: a rejected application is back in the review queue. */
  async sendVendorReopened(to: string, companyName: string): Promise<void> {
    await this.deliver(
      'vendor-reopened',
      this.compose(to, `Renoda — ${companyName} başvurun yeniden incelemede`, {
        paragraphs: [`${companyName} için satıcı başvurun yeniden incelemeye alındı. Sonucu e-posta ile bildireceğiz. Bu sürede başvuru bilgilerini satıcı panelinden güncelleyebilirsin.`],
        action: { label: 'Başvurunu güncelle', url: `${this.base('partner')}/vendor` },
      }),
    );
  }

  /** A27 "Belge iste": the team needs (more) documents before deciding on the application. */
  async sendVendorDocumentsRequested(to: string, companyName: string, note: string): Promise<void> {
    await this.deliver(
      'vendor-documents-requested',
      this.compose(to, `Renoda — ${companyName} başvurun için belge gerekiyor`, {
        paragraphs: [`${companyName} başvurunu değerlendirebilmemiz için belge yüklemen gerekiyor.`, `Not: ${note}`],
        action: { label: 'Belgeleri yükle', url: `${this.base('partner')}/vendor` },
      }),
    );
  }

  /** A11 "Düzeltme iste": the listing stays live; the team asks the vendor to fix it. */
  async sendProductChangesRequested(to: string, productName: string, note: string): Promise<void> {
    await this.deliver(
      'product-changes-requested',
      this.compose(to, `Renoda — ${productName} için düzeltme isteği`, {
        paragraphs: [`Ekibimiz ${productName} ilanında düzeltme istiyor. Ürün yayında kalıyor.`, `Not: ${note}`],
        action: { label: 'Ürünü düzenle', url: `${this.base('partner')}/vendor/products` },
      }),
    );
  }

  /**
   * OC-37 §6: a model from photos is ready, or its round failed (`ROUND_FAILED`: the earlier model stands). Names the product and
   * leads to its page; no image and no reason. Outside production only the local sink, as {@link sendAccountDeleted}.
   */
  async sendVendorPhotoModel(to: string, name: string, model: { kind: 'READY' | 'ROUND_FAILED' | 'FAILED'; productId: string; productName: string }, locale: string): Promise<void> {
    if (!this.localOrProduction()) return;
    const en = locale === 'en';
    const url = `${this.base('partner')}/vendor/products/${encodeURIComponent(model.productId)}/photo-model`;
    const p = model.productName.replace(/\s+/g, ' ').trim();
    const text = en
      ? {
          READY: { subject: `Renoda — the 3D model of ${p} is ready`, body: `The 3D model of ${p} is ready. Look at it: accept it if it is right, or write what should change.`, label: 'Look at the model' },
          ROUND_FAILED: { subject: `Renoda — the correction for ${p} could not be made`, body: `The correction you asked for on ${p} could not be made. The earlier model stands; you can accept it or try again.`, label: 'Open the model' },
          FAILED: { subject: `Renoda — the 3D model of ${p} could not be made`, body: `The 3D model of ${p} could not be made. The reason and the way to start again are on its page.`, label: 'Open the page' },
        }[model.kind]
      : {
          READY: { subject: `Renoda — ${p} için 3D model hazır`, body: `${p} ürününün 3D modeli hazır. Modele bak: doğruysa kabul et, değilse neyin değişmesi gerektiğini yaz.`, label: 'Modele bak' },
          ROUND_FAILED: { subject: `Renoda — ${p} için düzeltme tamamlanamadı`, body: `${p} modelinde istediğin düzeltme tamamlanamadı. Önceki model duruyor; onu kabul edebilir ya da yeniden deneyebilirsin.`, label: 'Modeli aç' },
          FAILED: { subject: `Renoda — ${p} için 3D model hazırlanamadı`, body: `${p} ürününün 3D modeli hazırlanamadı. Nedenini ve yeniden deneme yolunu ürünün model sayfasında bulabilirsin.`, label: 'Sayfayı aç' },
        }[model.kind];
    await this.deliver(`photo-model-${model.kind.toLowerCase().replace('_', '-')}`, this.compose(to, text.subject, { name, paragraphs: [text.body], action: { label: text.label, url } }, en ? 'en' : 'tr'));
  }

  /** A11 "Yayından kaldır": hidden from customers until the team restores it. */
  async sendProductTakenDown(to: string, productName: string, reason: string): Promise<void> {
    await this.deliver(
      'product-taken-down',
      this.compose(to, `Renoda — ${productName} yayından kaldırıldı`, {
        paragraphs: [
          `${productName} ilanı ekibimiz tarafından yayından kaldırıldı ve müşterilere gösterilmiyor.`,
          `Gerekçe: ${reason}`,
          `Sorunu giderdiğinde ${SUPPORT_ADDRESS} adresine yaz; ürün yeniden incelenir.`,
        ],
      }),
    );
  }

  async sendProductRestored(to: string, productName: string): Promise<void> {
    await this.deliver(
      'product-restored',
      this.compose(to, `Renoda — ${productName} yeniden yayında`, {
        paragraphs: [`${productName} ilanı yeniden müşterilere açıldı.`],
        action: { label: 'Ürünlerini gör', url: `${this.base('partner')}/vendor/products` },
      }),
    );
  }

  /** V19: invitation for a colleague to join a vendor team; the link is single-use and expires in 7 days. */
  async sendVendorInvite(to: string, name: string, companyName: string, inviterName: string, token: string): Promise<void> {
    await this.deliver(
      'vendor-invite',
      this.compose(to, `Renoda — ${companyName} seni ekibine davet etti`, {
        name,
        paragraphs: [`${inviterName}, seni Renoda’da ${companyName} satıcı ekibine davet etti.`],
        action: { label: 'Daveti kabul et', url: `${this.base('partner')}/vendor-invite?token=${encodeURIComponent(token)}` },
        after: ['Bağlantı 7 gün geçerli ve tek kullanımlık. Bu daveti beklemiyorsan bu e-postayı yok sayabilirsin.'],
      }),
    );
  }

  /** A14: an invitation to the admin team (7 days, single use). */
  async sendAdminInvite(to: string, name: string, roleLabel: string, inviterName: string, token: string): Promise<void> {
    await this.deliver(
      'admin-invite',
      this.compose(to, 'Renoda — yönetim paneline davet edildin', {
        name,
        paragraphs: [`${inviterName}, seni Renoda yönetim ekibine "${roleLabel}" rolüyle davet etti.`],
        action: { label: 'Daveti kabul et', url: `${this.base('admin')}/admin-invite?token=${encodeURIComponent(token)}` },
        after: ['Bağlantı 7 gün geçerli ve tek kullanımlık. Bu daveti beklemiyorsan bu e-postayı yok sayabilirsin.'],
      }),
    );
  }

  /** A24 "Uyarı gönder": a written warning about the account's behaviour. */
  async sendAccountWarning(to: string, name: string, note: string): Promise<void> {
    await this.deliver(
      'account-warning',
      this.compose(to, 'Renoda — hesabınla ilgili uyarı', {
        name,
        paragraphs: ['Hesabının kullanımıyla ilgili bir uyarı aldın:', note, 'Tekrarlanırsa hesabın geçici olarak askıya alınabilir.'],
      }),
    );
  }

  /** PRO-V1-1: the verified-professional decision (approve, reject, revoke); the reason is the one shown on the profile. */
  async sendProfessionalDecision(to: string, name: string, action: 'approve' | 'reject' | 'revoke', reason?: string): Promise<void> {
    const link = { label: 'Profiline git', url: `${this.base('web')}/profile` };
    const message =
      action === 'approve'
        ? this.compose(to, 'Renoda — profesyonel profilin doğrulandı', {
            name,
            paragraphs: ['Profesyonel profilin doğrulandı. Profilinde ve satıcılara gönderdiğin taleplerde "Doğrulanmış profesyonel" rozeti görünür.'],
            action: link,
          })
        : this.compose(to, action === 'reject' ? 'Renoda — profesyonel profil başvurun hakkında' : 'Renoda — profesyonel doğrulaman kaldırıldı', {
            name,
            paragraphs: [
              action === 'reject' ? 'Profesyonel profil başvurun onaylanmadı.' : 'Profesyonel doğrulaman kaldırıldı; rozet artık görünmüyor.',
              ...(reason ? [`Gerekçe: ${reason}`] : []),
              'Bilgilerini güncelleyip yeniden başvurabilirsin.',
            ],
            action: link,
          });
    await this.deliver(`professional-${action}`, message);
  }

  /** A24 "Geçici askı": sign-in is blocked until the date (or until lifted). */
  async sendAccountSuspended(to: string, name: string, note: string, until: Date | null): Promise<void> {
    const end = until ? until.toLocaleString('tr-TR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Istanbul' }) : null;
    await this.deliver(
      'account-suspended',
      this.compose(to, 'Renoda — hesabın askıya alındı', {
        name,
        paragraphs: [`Hesabın ${end ? `${end} tarihine kadar` : 'bir sonraki karara kadar'} askıya alındı.`, `Gerekçe: ${note}`, 'Bu sürede giriş yapamazsın.'],
      }),
    );
  }

  /** A28 "Uyarı": the reported side of an inquiry thread is warned. */
  async sendMessageWarning(to: string, name: string, threadNumber: number, note: string): Promise<void> {
    await this.deliver(
      'message-warning',
      this.compose(to, `Renoda — #TLP-${String(threadNumber).padStart(5, '0')} görüşmesiyle ilgili uyarı`, {
        name,
        paragraphs: [
          'Bir görüşmedeki mesajların topluluk kurallarımıza uymadığı için uyarı aldın:',
          note,
          'Tekrarlanırsa görüşmelerin kısıtlanabilir veya hesabın askıya alınabilir.',
        ],
      }),
    );
  }

  /** `role`: the recipient's role; the link opens on that role's own site (subdomains P2). */
  async sendPasswordReset(to: string, name: string, token: string, role: Role, locale = 'tr'): Promise<void> {
    const url = `${this.base(audienceForRole(role))}/reset-password?token=${encodeURIComponent(token)}`;
    const en = locale === 'en';
    await this.deliver(
      'password-reset',
      this.compose(
        to,
        en ? 'Renoda — reset your password' : 'Renoda — şifre sıfırlama',
        en
          ? { name, paragraphs: ['Someone asked to reset the password of your Renoda account.'], action: { label: 'Choose a new password', url }, after: ['The link is valid for 30 minutes and works once. If you did not ask for this, you can ignore this e-mail; your password stays the same.'] }
          : { name, paragraphs: ['Renoda hesabının şifresini sıfırlamak için bir istek aldık.'], action: { label: 'Yeni şifre belirle', url }, after: ['Bağlantı 30 dakika geçerli ve tek kullanımlık. Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin; şifren değişmez.'] },
        en ? 'en' : 'tr',
      ),
    );
  }

  /** FR-MSG-03: new-message notification by e-mail (push is Second Increment). */
  async sendInquiryNotification(to: string, fromName: string, excerpt: string, threadId: string, recipient: 'user' | 'vendor'): Promise<void> {
    const path = recipient === 'vendor' ? `/vendor/inbox/${threadId}` : `/messages/${threadId}`;
    await this.deliver(
      'inquiry',
      this.compose(to, `Renoda — ${fromName} sana yazdı`, {
        paragraphs: [`${fromName}:`, `“${excerpt.slice(0, 300)}${excerpt.length > 300 ? '…' : ''}”`],
        action: { label: 'Cevapla', url: `${this.base(recipient === 'vendor' ? 'partner' : 'web')}${path}` },
      }),
    );
  }

  /**
   * PRO-V1-5 D8: the client answered a presentation. Names the project and the counts only, never the client's words (they stay
   * in the app). The caller throttles it (one per version per 30 minutes).
   */
  async sendPresentationResponses(
    to: string,
    name: string,
    p: { projectId: string; projectName: string; version: number; approved: number; changesRequested: number; comments: number; locale: string },
  ): Promise<void> {
    const en = p.locale === 'en';
    const url = `${this.base('web')}/projects/${p.projectId}`;
    await this.deliver(
      'presentation-responses',
      en
        ? this.compose(
            to,
            `Renoda — your client answered "${p.projectName}"`,
            {
              name,
              paragraphs: [
                `Your client answered version ${p.version} of the presentation for “${p.projectName}”.`,
                `So far: ${p.approved} approved, ${p.changesRequested} change requests, ${p.comments} comments.`,
              ],
              action: { label: 'Open the project', url },
            },
            'en',
          )
        : this.compose(to, `Renoda — müşterin “${p.projectName}” sunumuna yanıt verdi`, {
            name,
            paragraphs: [
              `Müşterin “${p.projectName}” projesinin ${p.version}. sürüm sunumuna yanıt verdi.`,
              `Şu ana kadar: ${p.approved} onay, ${p.changesRequested} değişiklik isteği, ${p.comments} yorum.`,
            ],
            action: { label: 'Projeyi aç', url },
          }),
    );
  }

  /**
   * M9-3D: the farewell mail to the address of an account that is being deleted (sent before the address is anonymised). Outside
   * production it only goes to the local sink (Mailpit) or nowhere (noop): a developer's database must never mail real addresses.
   */
  async sendAccountDeleted(to: string, name: string, hardDeleteAt: Date, locale: string): Promise<void> {
    if (!this.localOrProduction()) return;
    const en = locale === 'en';
    const date = hardDeleteAt.toISOString().slice(0, 10);
    await this.deliver(
      'account-deleted',
      en
        ? this.compose(
            to,
            'Renoda — your account was deleted',
            {
              name,
              paragraphs: [
                `Your Renoda account was closed at your request and you were signed out everywhere. Your rooms, designs, object photos and generated 3D models are removed; the remaining records are erased for good by ${date}.`,
                `If this was not you, write to ${SUPPORT_ADDRESS} right away.`,
              ],
            },
            'en',
          )
        : this.compose(to, 'Renoda — hesabın silindi', {
            name,
            paragraphs: [
              `Renoda hesabın isteğin üzerine kapatıldı ve tüm oturumların sonlandırıldı. Odaların, tasarımların, nesne fotoğrafların ve oluşturulan 3D modeller silindi; kalan kayıtlar en geç ${date} tarihinde kalıcı olarak silinecek.`,
              `Bu işlemi sen yapmadıysan hemen ${SUPPORT_ADDRESS} adresine yaz.`,
            ],
          }),
    );
  }

  /**
   * M3: a sign-in from a device this account has not used in the last 90 days. Same rule as {@link sendAccountDeleted} outside
   * production (only the local sink or nowhere). Carries no address, no IP and no link that signs anyone in; the link opens the
   * page with the session list.
   */
  async sendNewDeviceSignIn(
    to: string,
    name: string,
    info: { at: Date; device: string; country: string | null; settingsPath: string; role: Role },
    locale: string,
  ): Promise<void> {
    if (!this.localOrProduction()) return;
    const en = locale === 'en';
    const when = info.at.toLocaleString(en ? 'en-GB' : 'tr-TR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Istanbul' });
    const url = `${this.base(audienceForRole(info.role))}${info.settingsPath}`;
    const where = info.country ? (en ? ` (country: ${info.country})` : ` (ülke: ${info.country})`) : '';
    await this.deliver(
      'new-device',
      en
        ? this.compose(
            to,
            'Renoda — new sign-in to your account',
            {
              name,
              paragraphs: [
                `Your Renoda account was signed in from a new device: ${info.device}${where}, ${when} (Istanbul time).`,
                'If this was you, there is nothing to do. If not, change your password now and close the sessions you do not recognise.',
              ],
              action: { label: 'Review my sessions', url },
            },
            'en',
          )
        : this.compose(to, 'Renoda — hesabına yeni bir cihazdan giriş yapıldı', {
            name,
            paragraphs: [
              `Renoda hesabına yeni bir cihazdan giriş yapıldı: ${info.device}${where}, ${when} (İstanbul saati).`,
              'Bu sensen bir şey yapmana gerek yok. Sen değilsen hemen şifreni değiştir ve tanımadığın oturumları kapat.',
            ],
            action: { label: 'Oturumlarımı gör', url },
          }),
    );
  }

  /**
   * GENEL-17: the sign-in code of an account was set up, or our team reset it. Same rule as {@link sendAccountDeleted} outside
   * production. Carries no code and no link that signs anyone in; the link opens the page that asks for a new password. That comes
   * first when it was somebody else: they know the password, and could set the code up again.
   */
  async sendTwoStepChanged(to: string, name: string, info: { change: 'set_up' | 'reset'; at: Date; role: Role }, locale: string): Promise<void> {
    if (!this.localOrProduction()) return;
    const en = locale === 'en';
    const setUp = info.change === 'set_up';
    const when = info.at.toLocaleString(en ? 'en-GB' : 'tr-TR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Istanbul' });
    const action = { label: en ? 'Choose a new password' : 'Yeni şifre belirle', url: `${this.base(audienceForRole(info.role))}/forgot-password` };
    await this.deliver(
      setUp ? 'two-step-on' : 'two-step-reset',
      en
        ? this.compose(
            to,
            setUp ? 'Renoda — two-step verification was turned on' : 'Renoda — your two-step verification was reset',
            {
              name,
              paragraphs: setUp
                ? [
                    `Two-step verification was turned on for your Renoda account: ${when} (Istanbul time). Signing in now also asks for the code from the authenticator app, and your other sessions were closed.`,
                    `If this was you, there is nothing to do. If not, somebody knows your password: choose a new one now, then write to ${SUPPORT_ADDRESS}. We check that the account is yours and remove the code.`,
                  ]
                : [
                    `The Renoda team reset the two-step verification of your account: ${when} (Istanbul time). The code and the recovery codes no longer work, and you were signed out everywhere. Sign in with your password and set it up again.`,
                    `If you did not ask for this, choose a new password now and write to ${SUPPORT_ADDRESS}.`,
                  ],
              action,
            },
            'en',
          )
        : this.compose(to, setUp ? 'Renoda — iki adımlı doğrulama açıldı' : 'Renoda — iki adımlı doğrulaman sıfırlandı', {
            name,
            paragraphs: setUp
              ? [
                  `Renoda hesabında iki adımlı doğrulama açıldı: ${when} (İstanbul saati). Girişte artık doğrulama uygulamasındaki kod da sorulur; diğer oturumların kapatıldı.`,
                  `Bu sensen bir şey yapmana gerek yok. Sen değilsen şifreni bilen biri var: hemen yeni bir şifre belirle, sonra ${SUPPORT_ADDRESS} adresine yaz. Hesabın sana ait olduğunu doğrulayıp kodu kaldırırız.`,
                ]
              : [
                  `Renoda ekibi hesabının iki adımlı doğrulamasını sıfırladı: ${when} (İstanbul saati). Kod ve kurtarma kodları artık çalışmaz, tüm oturumların kapatıldı. Şifrenle giriş yapıp yeniden kurabilirsin.`,
                  `Bunu sen istemediysen hemen yeni bir şifre belirle ve ${SUPPORT_ADDRESS} adresine yaz.`,
                ],
            action,
          }),
    );
  }

  /** The link base for a mail audience; unset partner/admin URLs fall back to WEB_PUBLIC_URL (today's links). */
  private base(audience: MailAudience): string {
    return this.config.publicUrlFor(audience);
  }

  /** Outside production the guarded mails go only to a local sink (SMTP on loopback) or nowhere (noop). */
  private localOrProduction(): boolean {
    const { provider, smtpHost } = this.config.mail;
    const local = ['localhost', '127.0.0.1', '::1'].includes(smtpHost);
    return this.config.isProduction || provider === 'noop' || (provider === 'smtp' && local);
  }

  /** Plain text and plain HTML from one content; every value from people or records is escaped in the HTML part. */
  private compose(to: string, subject: string, c: Content, locale: Locale = 'tr'): MailMessage {
    const name = c.name?.trim();
    const greeting = c.name === null ? null : name ? (locale === 'en' ? `Hello ${name},` : `Merhaba ${name},`) : locale === 'en' ? 'Hello,' : 'Merhaba,';
    const before = [...(greeting ? [greeting] : []), ...c.paragraphs];
    const after = c.after ?? [];
    const footer = FOOTER[locale];
    const text = [
      ...before,
      ...(c.action ? [`${c.action.label}: ${c.action.url}`] : []),
      ...after,
      ['—', ...footer].join('\n'),
    ].join('\n\n');
    const p = (s: string) => `<p style="margin:0 0 16px">${escape(s).replace(/\n/g, '<br>')}</p>`;
    const button = c.action
      ? `<p style="margin:0 0 16px"><a href="${escape(c.action.url)}" style="display:inline-block;background:#1f2937;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">${escape(c.action.label)}</a></p>` +
        `<p style="margin:0 0 16px;font-size:13px;color:#6b7280">${locale === 'en' ? 'If the button does not work, open this address:' : 'Düğme çalışmazsa bu adresi aç:'}<br>${escape(c.action.url)}</p>`
      : '';
    const html =
      `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><title>${escape(subject)}</title></head>` +
      `<body style="margin:0;padding:24px;background:#ffffff;color:#111827;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5">` +
      `<div style="max-width:560px;margin:0 auto">` +
      `<p style="margin:0 0 24px;font-size:18px;font-weight:600">Renoda</p>` +
      before.map(p).join('') +
      button +
      after.map(p).join('') +
      `<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px">` +
      `<p style="margin:0;font-size:12px;color:#6b7280">${footer.map(escape).join('<br>')}</p>` +
      `</div></body></html>`;
    return { to, subject, text, html };
  }

  /**
   * The one place a mail leaves: skipped (and logged without the address) when the address is under the RFC 2606 `.invalid`
   * TLD (system-owned and sample accounts, S4-01 amendment 14: e.g. the panel demo store's `@ornek.renoda.invalid` customers)
   * or when bounce tracking marked it undeliverable, otherwise handed to the provider. Never throws.
   */
  private async deliver(kind: string, message: MailMessage): Promise<void> {
    if (isReservedEmail(message.to)) {
      this.log.log({ kind }, 'mail skipped: reserved .invalid address');
      return;
    }
    try {
      if (await this.suppressions?.shouldSkip(message.to)) {
        this.log.warn({ kind, ref: this.suppressions!.ref(message.to) }, 'mail skipped: address marked undeliverable');
        return;
      }
      await this.mailer.send(message);
    } catch (err) {
      this.log.error({ kind, err: ((err as Error)?.message ?? String(err)).replaceAll(message.to, '<address>') }, 'mail send failed');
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
