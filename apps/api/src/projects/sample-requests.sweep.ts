import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { type Prisma, SampleOutcome } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { closeSampleParts } from './sample-requests.close';
import { errorCode } from './sample-requests.rules';

export const SAMPLE_REQUESTS_SWEEP_INTERVAL_MS = 60 * 60_000;
const BATCH = 200;

export interface SampleSweepResult {
  expired: number;
  restricted: number;
  /** Addresses found on a part that was already closed (a restored backup). */
  leftovers: number;
  failed: number;
}

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md, section 6): the end of the requests nobody closed. Every hour it closes the
 * parts older than 90 days and those of conversations the team restricted, and deletes any address whose part is already closed. It
 * runs whatever SAMPLE_REQUESTS_ENABLED says: a flag must never keep personal data alive. The address endpoint checks the deadline and
 * the restriction itself, so a late run shows nothing. Never under NODE_ENV=test (tests call `runOnce`). Runs never overlap in this
 * process; two processes are harmless, because a part closes once.
 */
@Injectable()
export class SampleRequestsSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SampleRequestsSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<SampleSweepResult> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    this.timer = setInterval(() => void this.tick(), SAMPLE_REQUESTS_SWEEP_INTERVAL_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => undefined);
  }

  runOnce(now = new Date()): Promise<SampleSweepResult> {
    this.running ??= this.run(now).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(now: Date): Promise<SampleSweepResult> {
    const expired = await this.closeAll({ expiresAt: { lte: now } }, SampleOutcome.EXPIRED, now);
    const restricted = await this.closeAll(
      { thread: { restrictedAt: { not: null } } },
      SampleOutcome.RESTRICTED,
      now,
    );
    const leftovers = await this.prisma.sampleRequestAddress.deleteMany({
      where: { part: { closedAt: { not: null } } },
    });
    return {
      expired: expired.closed,
      restricted: restricted.closed,
      leftovers: leftovers.count,
      failed: expired.failed + restricted.failed,
    };
  }

  /** Each part in its own transaction, so one failure neither stops the others nor undoes them; the next run tries it again. */
  private async closeAll(
    where: Prisma.SampleRequestPartWhereInput,
    outcome: SampleOutcome,
    now: Date,
  ): Promise<{ closed: number; failed: number }> {
    let closed = 0;
    let failed = 0;
    let after = '';
    for (;;) {
      const parts = await this.prisma.sampleRequestPart.findMany({
        where: { AND: [where, { closedAt: null, id: { gt: after } }] },
        orderBy: { id: 'asc' },
        take: BATCH,
        select: { id: true },
      });
      for (const { id } of parts) {
        try {
          const r = await this.prisma.$transaction((tx) =>
            closeSampleParts(tx, { id }, outcome, now),
          );
          closed += r.parts.length;
        } catch (error) {
          failed += 1;
          this.log.warn({ event: 'sample_requests.close_failed', code: errorCode(error) });
        }
      }
      if (parts.length < BATCH) return { closed, failed };
      after = parts.at(-1)!.id;
    }
  }

  private async tick(): Promise<void> {
    try {
      const r = await this.runOnce();
      if (r.failed) this.log.error({ event: 'sample_requests.swept', ...r });
      else if (r.expired || r.restricted || r.leftovers)
        this.log.log({ event: 'sample_requests.swept', ...r });
    } catch (error) {
      this.log.error({ event: 'sample_requests.sweep_failed', code: errorCode(error) });
    }
  }
}
