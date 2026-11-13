import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CAPTURE_CONSENT_REQUIRED_VERSION, CONSENT_POLICY, type ConsentKey, type ConsentPolicy, isConsentRowCurrent } from './consent';

type Db = Pick<Prisma.TransactionClient, 'userConsent'>;

/** Reads the current state of a person's consents against the server's required versions, on every call (nothing is cached). */
@Injectable()
export class ConsentStateService {
  private readonly log = new Logger(ConsentStateService.name);
  /** In-process counters of decisions that were not enforced or that stripped data: event name -> count. Never holds an id. */
  private readonly counters = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    @Inject(CONSENT_POLICY) private readonly policy: ConsentPolicy,
    @Inject(CAPTURE_CONSENT_REQUIRED_VERSION) private readonly captureRequired: number,
  ) {}

  /** DETECTOR_CONSENT_ENFORCED: false means the gates only log (rollout safety until the phone ships the consent screens). Unset: true in production, false elsewhere. */
  get enforced(): boolean {
    return this.config.get('DETECTOR_CONSENT_ENFORCED') ?? this.config.isProduction;
  }

  required(type: ConsentKey): number {
    return type === 'CAPTURE' ? this.captureRequired : this.policy.required[type];
  }

  /** Is there an active row of `type` whose text version reaches the required one? */
  async isCurrent(userId: string, type: ConsentKey, db: Db = this.prisma): Promise<boolean> {
    const rows = await db.userConsent.findMany({ where: { userId, type, withdrawnAt: null }, select: { textVersion: true, withdrawnAt: true } });
    return rows.some((row) => isConsentRowCurrent(type, row, this.required(type)));
  }

  /**
   * The gate decision: true = allowed. A current consent is allowed. A missing one is refused only when enforcement is on; when it
   * is off the would-be refusal is counted and logged (type only, no ids) and the call is allowed.
   */
  async allows(userId: string, type: ConsentKey, db: Db = this.prisma): Promise<boolean> {
    if (await this.isCurrent(userId, type, db)) return true;
    if (this.enforced) return false;
    this.count('would_block', type);
    return true;
  }

  /** Records `n` of `event` (for `type`) in the counter and the log. No ids. */
  count(event: string, type: string, n = 1): void {
    const key = `${event}:${type}`;
    this.counters.set(key, (this.counters.get(key) ?? 0) + n);
    this.log.log({ event: `consent.${event}`, type, n, enforced: this.enforced });
  }

  /** The counters so far (tests and diagnostics). */
  counts(): Record<string, number> {
    return Object.fromEntries(this.counters);
  }
}
