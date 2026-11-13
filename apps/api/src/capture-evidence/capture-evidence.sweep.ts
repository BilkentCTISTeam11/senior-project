import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { EVIDENCE_MAX_FRAMES, EvidenceStorage } from '../storage/evidence-storage.service';

export const SWEEP_BATCH = 50;
export const SWEEP_INTERVAL_MS = 15 * 60_000;
/** A claimed row is skipped by other sweeps (and by later batches of the same run) until this lapses. */
export const SWEEP_LEASE_SECONDS = 300; // literal in the claim below

export interface SweepResult {
  purged: number;
  failed: number;
  overdue: number;
}

/**
 * OC-05 §5, the one path that deletes evidence objects. A due row (expired, or its vendor, product or asset gone, or its product
 * soft-deleted) is claimed in one short statement (lease + attempt time, FOR UPDATE SKIP LOCKED, oldest attempt first); its fixed
 * keys 00 … 11 are deleted outside any transaction; then the row is marked purged and its frame list emptied. A row whose deletion
 * fails keeps its lease (it is not retried in the same run) and goes behind the others by its attempt time. Batches repeat until
 * one comes back empty.
 *
 * Timer: every 15 minutes and once at start, only when evidence storage passed its boot probe, never under NODE_ENV=test (tests
 * call `runOnce`). Runs never overlap in this process (one in-flight promise); across processes the lease and SKIP LOCKED keep
 * two sweeps off the same row.
 */
@Injectable()
export class CaptureEvidenceSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(CaptureEvidenceSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<SweepResult> | null = null;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: EvidenceStorage,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    void this.storage.whenReady().then((on) => {
      if (!on || this.stopped) return;
      this.timer = setInterval(() => void this.tick(), SWEEP_INTERVAL_MS);
      this.timer.unref();
      void this.tick();
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  /** One sweep; a call while one runs joins it instead of starting a second. */
  runOnce(): Promise<SweepResult> {
    this.running ??= this.sweep().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async tick(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      // Database errors only (storage errors are counted per row); the message names no key.
      this.log.error(`Capture evidence sweep failed: ${(error as Error)?.name ?? 'error'}`);
    }
  }

  private async sweep(): Promise<SweepResult> {
    let purged = 0;
    let failed = 0;
    if (this.storage.enabled) {
      for (;;) {
        const claimed = await this.claim();
        if (claimed.length === 0) break;
        for (const { id } of claimed) {
          if (await this.purge(id)) purged++;
          else failed++;
        }
      }
    }
    if (failed > 0) this.log.warn(`Capture evidence sweep: ${failed} set(s) could not be deleted this run; they are retried after their lease.`);
    const [late] = await this.prisma.$queryRaw<{ overdue: number }[]>`
      SELECT count(*)::int AS overdue FROM capture_evidence WHERE purged_at IS NULL AND expires_at < now() - interval '1 day'`;
    const overdue = late?.overdue ?? 0;
    if (overdue > 0) this.log.error(`Capture evidence: ${overdue} set(s) are more than a day past their deletion time.`);
    return { purged, failed, overdue };
  }

  /** The short claim: one statement, so its transaction is exactly as long as the UPDATE. */
  claim(): Promise<{ id: string }[]> {
    return this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE capture_evidence SET purge_lease_until = now() + interval '300 seconds', purge_attempt_at = clock_timestamp()
      WHERE id IN (
        SELECT e.id FROM capture_evidence e
        LEFT JOIN products p ON p.id = e.product_id
        WHERE e.purged_at IS NULL
          AND (e.purge_lease_until IS NULL OR e.purge_lease_until < now())
          AND (e.expires_at <= now() OR e.vendor_id IS NULL OR e.product_id IS NULL OR e.asset_id IS NULL OR p.deleted_at IS NOT NULL)
        ORDER BY e.purge_attempt_at ASC NULLS FIRST, e.expires_at ASC, e.id
        LIMIT ${SWEEP_BATCH}
        FOR UPDATE OF e SKIP LOCKED)
      RETURNING id`;
  }

  /** Deletes all twelve fixed keys (a crash may have left any of them), then marks the row. False when a delete failed. */
  private async purge(id: string): Promise<boolean> {
    try {
      for (let frame = 0; frame < EVIDENCE_MAX_FRAMES; frame++) await this.storage.deleteEvidence(id, frame);
    } catch {
      return false;
    }
    await this.prisma.$executeRaw`
      UPDATE capture_evidence SET purged_at = now(), frames = '[]'::jsonb, purge_lease_until = NULL WHERE id = ${id} AND purged_at IS NULL`;
    return true;
  }
}
