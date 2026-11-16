import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export const CONSENT_EVIDENCE_EVENTS = [
  'grant', 'withdraw', 'purge_request', 'purge_done', 'purge_pending',
  'training_purge_request', 'training_purge_done', 'training_purge_pending', 'account_deleted',
] as const;
export type ConsentEvidenceEvent = (typeof CONSENT_EVIDENCE_EVENTS)[number];

/** HMAC-SHA256 of the user id with a server secret, lower-case hex: the only link between an evidence row and a person. */
export function hashUserId(key: string, userId: string): string {
  return createHmac('sha256', key).update(userId).digest('hex');
}

export interface ConsentEvidenceEntry {
  userId: string;
  event: ConsentEvidenceEvent;
  /** Consent type (`CAPTURE`, ...) when the event is about one; null for account-level events. */
  type?: string | null;
  version?: number | null;
  textSha256?: string | null;
  locale?: string | null;
}

/** A Prisma client or an interactive-transaction client: the entry is written in the same transaction as the step it records. */
export type ConsentEvidenceDb = Pick<Prisma.TransactionClient, 'consentEvidence'>;

/**
 * M9-3D (§8.3): writes the append-only `consent_evidence` rows. A row carries no e-mail, name, IP or device id: only the
 * pseudonymous `user_hash`, the consent type/version/text hash/locale and the event. There is no read path in the API on purpose
 * (evidence is produced by an operator query when a person or an authority asks for it).
 */
@Injectable()
export class ConsentEvidenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  /** The hash new rows carry (current key). */
  userHash(userId: string): string {
    return hashUserId(this.config.consentEvidenceKeys.current.key, userId);
  }

  /** Every hash a person's rows may carry: the current key and, after a rotation, the previous one. Use it to look rows up. */
  userHashes(userId: string): string[] {
    const { current, previous } = this.config.consentEvidenceKeys;
    return [hashUserId(current.key, userId), ...(previous ? [hashUserId(previous.key, userId)] : [])];
  }

  record(entry: ConsentEvidenceEntry, db: ConsentEvidenceDb = this.prisma) {
    const { current } = this.config.consentEvidenceKeys;
    return db.consentEvidence.create({
      data: {
        userHash: hashUserId(current.key, entry.userId),
        keyId: current.id,
        event: entry.event,
        type: entry.type ?? null,
        version: entry.version ?? null,
        textSha256: entry.textSha256 ?? null,
        locale: entry.locale ?? null,
      },
    });
  }
}
