import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { EVIDENCE_MAX_FRAMES, EvidenceStorage } from '../storage/evidence-storage.service';
import { DUE_EVIDENCE } from './evidence-sql';

export const SWEEP_BATCH = 50;
/** At most this many batches per run (2 500 sets); the rest waits for the next tick. */
export const SWEEP_MAX_BATCHES = 50;
/** No new batch is claimed after this long in one run; claimed rows keep their lease and are retried later. */
export const SWEEP_RUN_BUDGET_MS = 10 * 60_000;
export const SWEEP_INTERVAL_MS = 15 * 60_000;
/** A claimed row is skipped by other sweeps (and by later batches of the same run) until this lapses. */
export const SWEEP_LEASE_SECONDS = 300; // literal in the claim below

export interface SweepResult {
  purged: number;
  failed: number;
  overdue: number;
}

/**
 * OC-05 §5, the one path that deletes evidence objects. A due row (`DUE_EVIDENCE`: expired; vendor, product or asset gone;
 * product soft-deleted; or an upload that never finished and whose upload lease lapsed) is claimed in one short statement (lease +
 * attempt time, FOR UPDATE SKIP LOCKED, oldest attempt first); its fixed keys 00 … 11 are deleted outside any transaction; then
 * the row is marked purged and its frame list emptied. A row whose deletion fails keeps its lease (it is not retried in the same
 * run) and goes behind the others by its attempt time. Batches repeat until one comes back empty, the run budget or the batch cap
 * is reached, or the process stops.
 *
 * Deleting needs only the credentials, not a verdict on the bucket's privacy: the timer runs whenever the evidence settings exist,
 * whatever the start-up check found (never under NODE_ENV=test, where tests call `runOnce`). Each tick first repeats the start-up
 * check if it could not decide, so writes come back without a restart. Runs never overlap in this process (one in-flight
 * promise); across processes the lease and SKIP LOCKED keep two sweeps off the same row. Every storage call is bounded.
 */
@Injectable()
export class CaptureEvidenceSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(CaptureEvidenceSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<SweepResult> | null = null;
  private ticking: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: EvidenceStorage,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest || !this.storage.configured) return;
    this.timer = setInterval(() => void this.tick(), SWEEP_INTERVAL_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.ticking?.catch(() => undefined);
    await this.running?.catch(() => undefined);
  }

  /** One sweep; a call while one runs joins it instead of starting a second. */
  runOnce(): Promise<SweepResult> {
    this.running ??= this.sweep().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Timer body: repeat an undecided start-up check, then sweep. Never overlaps itself. */
  tick(): Promise<void> {
    this.ticking ??= (async () => {
      try {
        await this.storage.recheck();
        if (!this.stopped) await this.runOnce();
      } catch (error) {
        // Database errors only (storage errors are counted per row); the message names no key.
        this.log.error(`Capture evidence sweep failed: ${(error as Error)?.name ?? 'error'}`);
      }
    })().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  private async sweep(): Promise<SweepResult> {
    let purged = 0;
    let failed = 0;
    if (this.storage.configured) {
      const started = Date.now();
      for (let batch = 0; batch < SWEEP_MAX_BATCHES && !this.stopped && Date.now() - started < SWEEP_RUN_BUDGET_MS; batch++) {
        const claimed = await this.claim();
        if (claimed.length === 0) break;
        for (const { id } of claimed) {
          if (this.stopped) break; // the rest keeps its lease and is taken by a later run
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
          AND ${DUE_EVIDENCE}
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
