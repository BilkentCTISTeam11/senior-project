import { Injectable, Logger } from '@nestjs/common';
import { MailService } from '../../mail/mail.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthEventsService } from '../events/auth-events.service';
import { type ClientInfo } from '../events/client-info';

/**
 * GENEL-17: what the account hears when its sign-in code was set up or reset: a mail, and a record while AUTH_EVENTS=on. Call it
 * after the commit and do not wait for it: it never throws, and a mail server that fails or hangs changes nothing.
 * There is no event type of its own (that needs a migration): both changes close the other sessions, so the record is SESSION_CLOSED.
 */
@Injectable()
export class MfaNoticesService {
  private readonly log = new Logger(MfaNoticesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly events: AuthEventsService,
  ) {}

  /** `client` and `surface` are the account's own, so only for a set-up; a reset names the admin instead. */
  async send(change: 'set_up' | 'reset', userId: string, by: { client?: ClientInfo; surface?: string; actorId?: string } = {}): Promise<void> {
    try {
      await this.events.record({ userId, type: 'SESSION_CLOSED', reason: `mfa_${change}`, ...by });
      const account = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true, name: true, locale: true, role: true } });
      if (account) await this.mail.sendTwoStepChanged(account.email, account.name, { change, at: new Date(), role: account.role }, account.locale);
    } catch (err) {
      this.log.warn(`sign-in code notice failed: ${(err as Error)?.name ?? 'error'}`);
    }
  }
}
