import { Injectable } from '@nestjs/common';
import { type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { type ReasonCode } from './reason-codes';

/** A Prisma client or an interactive-transaction client: the entry is written with the decision it records. */
export type AuditDb = Pick<Prisma.TransactionClient, 'adminAuditLog'>;

export interface AuditEntry {
  actorId: string;
  /** Dotted verb, e.g. `vendor.suspend`. */
  action: string;
  targetType: string;
  targetId: string;
  /** Display snapshot (store or product name); never an e-mail or phone number. */
  targetLabel?: string | null;
  reasonCode?: ReasonCode | null;
  note?: string | null;
  metadata?: Prisma.InputJsonValue;
}

/**
 * FR-ADM-07: every admin decision leaves an append-only record. Callers pass the transaction client of the
 * decision itself, so a decision without its record (or the reverse) cannot be committed.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  record(entry: AuditEntry, db: AuditDb = this.prisma) {
    return db.adminAuditLog.create({
      data: {
        actorId: entry.actorId,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        targetLabel: entry.targetLabel ?? null,
        reasonCode: entry.reasonCode ?? null,
        note: entry.note?.trim() || null,
        metadata: entry.metadata,
      },
    });
  }
}
