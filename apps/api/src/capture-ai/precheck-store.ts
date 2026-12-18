import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { StoredPrecheck } from './precheck-answer';
import type { PrecheckSource } from './precheck-prompt';
import type { AdminPrecheckRow, PrecheckRow } from './precheck-rules';

export interface PrecheckInsert {
  productId: string;
  vendorId: string;
  requestedById: string;
  source: PrecheckSource;
  answer: StoredPrecheck;
  promptVersion: string;
  model: string;
  aiCallId: string;
  operationId: string;
}

const COLUMNS = {
  id: true, source: true, route: true, complexity: true, reflective: true, blockers: true, frontal: true, frontRatio: true, conditions: true, photoSlots: true,
  createdAt: true,
} as const;

/** OC-09 A3: what the admin history reads on top (never selected for a vendor read). */
const ADMIN_COLUMNS = { ...COLUMNS, promptVersion: true, model: true } as const;

/** OC-08c: the database side of the pre-check: the day's count from the ledger, the insert, the latest row of a product. */
@Injectable()
export class CapturePrecheckStore {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One vendor's `capture-precheck` ledger rows since `since` (the start of the UTC day) that carry a cost: every call that
   * was billed or booked at its worst case, answered or not. A row without a cost (nothing was sent) does not use up the day;
   * a call that fails in the token-count step writes no row at all. The in-memory throttle forgets on deploy; the ledger does
   * not. The count is read before the call and nothing is reserved, so requests of one vendor that run at the same moment can
   * pass the cap by one or two; the vendor's monthly ceiling still bounds the spend.
   */
  callsSince(vendorId: string, since: Date): Promise<number> {
    return this.prisma.aiCall.count({ where: { vendorId, feature: 'capture-precheck', createdAt: { gte: since }, costMicroUsd: { not: null } } });
  }

  insert(input: PrecheckInsert): Promise<PrecheckRow> {
    const { answer } = input;
    return this.prisma.capturePrecheck.create({
      data: {
        productId: input.productId, vendorId: input.vendorId, requestedById: input.requestedById, source: input.source,
        route: answer.route, complexity: answer.complexity, reflective: answer.reflective, blockers: answer.blockers, frontal: answer.frontal,
        frontRatio: answer.frontRatio, conditions: answer.conditions, photoSlots: answer.photoSlots,
        promptVersion: input.promptVersion, model: input.model, aiCallId: input.aiCallId, operationId: input.operationId,
      },
      select: COLUMNS,
    });
  }

  /** The newest pre-check of a product, or null. */
  latest(productId: string): Promise<PrecheckRow | null> {
    return this.prisma.capturePrecheck.findFirst({ where: { productId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: COLUMNS });
  }

  /** OC-09 A3: the newest pre-checks of one product, newest first, at most `limit`. Rows of another product never match. */
  list(productId: string, limit: number): Promise<AdminPrecheckRow[]> {
    return this.prisma.capturePrecheck.findMany({ where: { productId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit, select: ADMIN_COLUMNS });
  }
}
