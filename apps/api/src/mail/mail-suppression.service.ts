import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';

export type SuppressionReason = 'bounce' | 'complaint' | 'suppressed';

/** The stored key of an address: SHA-256 of the trimmed, lower-cased address (the address itself is never stored). */
export function emailSha256(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

/**
 * Undeliverable addresses (MAIL_BOUNCE_TRACKING). Off: nothing is read or written and every mail goes out as before. A failed
 * lookup never blocks a mail (the provider then decides, as before this feature).
 */
@Injectable()
export class MailSuppressionService {
  private readonly log = new Logger(MailSuppressionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  get enabled(): boolean {
    return this.config.mail.bounceTracking;
  }

  /** A short, non-reversible reference for logs (the first 12 hex digits of the stored hash). */
  ref(email: string): string {
    return emailSha256(email).slice(0, 12);
  }

  async shouldSkip(email: string): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      return (await this.prisma.mailSuppression.count({ where: { emailSha256: emailSha256(email) } })) > 0;
    } catch (err) {
      this.log.warn(`suppression lookup failed: ${(err as Error)?.name ?? 'error'}`);
      return false;
    }
  }

  /** Which of these addresses are marked (lower-cased). Empty while the flag is off. */
  async undeliverable(emails: string[]): Promise<Set<string>> {
    if (!this.enabled || emails.length === 0) return new Set();
    const byHash = new Map(emails.map((e) => [emailSha256(e), e.trim().toLowerCase()]));
    const rows = await this.prisma.mailSuppression.findMany({ where: { emailSha256: { in: [...byHash.keys()] } }, select: { emailSha256: true } });
    return new Set(rows.map((r) => byHash.get(r.emailSha256)!));
  }

  async mark(email: string, reason: SuppressionReason, detail: string | null, eventId: string): Promise<void> {
    const key = emailSha256(email);
    await this.prisma.mailSuppression.upsert({
      where: { emailSha256: key },
      create: { emailSha256: key, reason, detail, lastEventId: eventId },
      update: { reason, detail, lastEventId: eventId },
    });
    this.log.warn({ ref: key.slice(0, 12), reason, detail }, 'address marked undeliverable');
  }

  /** Removes the mark; returns what it was (null when there was none). */
  async clear(email: string): Promise<{ reason: string; detail: string | null } | null> {
    const key = emailSha256(email);
    const row = await this.prisma.mailSuppression.findUnique({ where: { emailSha256: key }, select: { reason: true, detail: true } });
    if (!row) return null;
    await this.prisma.mailSuppression.deleteMany({ where: { emailSha256: key } });
    return row;
  }
}
