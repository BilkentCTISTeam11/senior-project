import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { transitionOrder, VERIFIED_CARRIER_DELIVERY_REASON, VERIFIED_DELIVERY_TIMEOUT } from './order-state';

const POLL_MS = 60_000;
const MAX_PER_TICK = 20;

@Injectable()
export class DeliveryAutoConfirmationWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(DeliveryAutoConfirmationWorker.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopping = false;

  constructor(private readonly prisma: PrismaService, private readonly config: AppConfigService) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest || !this.config.commerceAutoConfirmHours) return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    await this.running;
  }

  tick(): Promise<void> {
    const hours = this.config.commerceAutoConfirmHours;
    if (!hours || this.stopping) return Promise.resolve();
    this.running ??= this.run(hours).catch(() => {
      this.log.error('Automatic delivery confirmation could not process pending orders.');
    }).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async run(hours: number) {
    for (let index = 0; index < MAX_PER_TICK && !this.stopping; index++) {
      if (!await this.confirmNext(hours)) break;
    }
  }

  private confirmNext(hours: number) {
    return this.prisma.$transaction(async (tx) => {
      const [order] = await tx.$queryRaw<{ id: string; revision: number }[]>`
        SELECT o.id, o.state_revision AS revision FROM commerce_orders o
        JOIN commerce_order_events e ON e.order_id = o.id AND e.sequence = o.state_revision
        JOIN commerce_shipments s ON s.order_id = o.id
        WHERE o.state = 'DELIVERED' AND o.buyer_id IS NOT NULL AND o.vendor_id IS NOT NULL
          AND o.state_revision < 2147483647
          AND e.state = 'DELIVERED' AND e.source = 'PROVIDER' AND e.reason = ${VERIFIED_CARRIER_DELIVERY_REASON}
          AND e.created_at >= s.shipped_at
          AND (statement_timestamp() AT TIME ZONE 'UTC') - e.created_at >= ${hours}::integer * INTERVAL '1 hour'
        ORDER BY e.created_at, o.id
        LIMIT 1 FOR UPDATE OF o SKIP LOCKED
      `;
      if (!order) return false;
      await transitionOrder(tx, order.id, order.revision, {
        state: 'CONFIRMED', source: 'SYSTEM', reason: VERIFIED_DELIVERY_TIMEOUT,
      });
      return true;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
