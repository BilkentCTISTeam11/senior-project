import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';

const TICK_MS = 60_000;
const BATCH = 20;

interface DueNotice {
  kind: 'READY' | 'ROUND_FAILED' | 'FAILED';
  status: 'SENT' | 'SKIPPED';
  product_id: string | null;
  product_name: string | null;
  email: string | null;
  name: string | null;
  locale: string | null;
}

/**
 * OC-37 §6: hands the notices of ended rounds (`photo_model_notices`, written by `PhotoModelRunStore` in the transaction that ends
 * a round) to the mailer, each at most once: the row is marked in the statement that takes it, before the mail goes out, so a
 * crash in between loses that one mail and never doubles it. On its own timer (60 s; off under NODE_ENV=test and while
 * `PHOTO_MODEL_VENDOR_MAIL` or the feature itself is off).
 *
 * A notice is skipped when the run is no longer where the notice left it (another round, accepted, cancelled, its files due), when
 * the product is gone, when it is a day old (the switch or the mailer was off), when the feature is not open for the
 * vendor, or when there is nobody to tell. Told is whoever
 * asked for the round (the correction's or the answer's author), else who started the run, else an owner of the vendor; always an
 * active member of that vendor now with a verified address, the vendor approved.
 */
@Injectable()
export class VendorNoticeSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(VendorNoticeSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<{ sent: number; skipped: number }> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest || this.config.photoModel.vendorMail !== true || !this.config.photoModel.enabled) return;
    this.timer = setInterval(() => void this.runOnce().catch((error: unknown) => this.log.error(`Photo model notices failed: ${(error as Error)?.name ?? 'error'}`)), TICK_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  /** One pass; a call while one runs joins it. */
  runOnce(): Promise<{ sent: number; skipped: number }> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<{ sent: number; skipped: number }> {
    const result = { sent: 0, skipped: 0 };
    for (let i = 0; i < BATCH; i++) {
      const notice = await this.take();
      if (!notice) break;
      if (notice.status !== 'SENT') {
        result.skipped += 1;
        continue;
      }
      // `MailService` never throws; a refused mail is logged there without its address.
      await this.mail.sendVendorPhotoModel(notice.email!, notice.name ?? '', { kind: notice.kind, productId: notice.product_id!, productName: notice.product_name ?? '' }, notice.locale ?? 'tr');
      result.sent += 1;
    }
    return result;
  }

  /** The oldest pending notice, marked SENT or SKIPPED; null without one. */
  private async take(): Promise<DueNotice | null> {
    const open = [...this.config.photoModel.allowedVendorIds];
    const [notice] = await this.prisma.$queryRaw<DueNotice[]>`
      WITH due AS MATERIALIZED (
        SELECT n.round_id FROM photo_model_notices n WHERE n.status = 'PENDING' ORDER BY n.created_at LIMIT 1 FOR UPDATE SKIP LOCKED),
      told AS (
        SELECT n.round_id, p.id AS product_id, p.name AS product_name, u.email, u.name, u.locale,
          (n.created_at > now() - interval '1 day' AND r.round_id IS NULL
            AND CASE n.kind WHEN 'FAILED' THEN r.status = 'FAILED' ELSE r.status = 'READY' AND r.purge_due_at > now() END
            AND NOT EXISTS (SELECT 1 FROM photo_model_notices later WHERE later.run_id = n.run_id AND later.created_at > n.created_at)
            AND NOT EXISTS (SELECT 1 FROM photo_model_runs other WHERE other.product_id = r.product_id AND other.created_at > r.created_at)
            AND r.vendor_id = ANY(${open}::text[]) AND p.id IS NOT NULL AND u.email IS NOT NULL) AS send
        FROM due JOIN photo_model_notices n ON n.round_id = due.round_id JOIN photo_model_runs r ON r.id = n.run_id
        LEFT JOIN products p ON p.id = r.product_id AND p.vendor_id = r.vendor_id AND p.deleted_at IS NULL
        LEFT JOIN LATERAL (
          SELECT m.email, m.name, m.locale FROM (
            SELECT u.email, u.name, u.locale, vm.created_at, CASE
              WHEN vm.user_id = n.asked_by_id THEN 0
              WHEN vm.user_id = r.started_by_id THEN 1
              WHEN vm.role = 'OWNER' THEN 2 END AS rank
            FROM vendor_members vm JOIN users u ON u.id = vm.user_id JOIN vendor_profiles v ON v.id = vm.vendor_id
            WHERE vm.vendor_id = r.vendor_id AND v.status = 'APPROVED' AND u.status = 'ACTIVE' AND u.email_verified AND u.deleted_at IS NULL) m
          WHERE m.rank IS NOT NULL ORDER BY m.rank, m.created_at LIMIT 1) u ON true)
      UPDATE photo_model_notices n SET status = CASE WHEN told.send THEN 'SENT' ELSE 'SKIPPED' END, handled_at = now()
      FROM told WHERE n.round_id = told.round_id
      RETURNING n.kind, n.status, told.product_id, told.product_name, told.email, told.name, told.locale`;
    return notice ?? null;
  }
}
