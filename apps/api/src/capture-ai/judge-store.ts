import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { StoredJudgement } from './judge-answer';
import { refineTablesPresent } from './refine-tables';
import {
  JUDGE_PRODUCT_DAILY, JUDGE_VENDOR_BUDGET_CODE, JUDGE_VENDOR_DAILY, underAdminCap, underDailyCaps, type JudgeLineage, type JudgeSkipReason,
} from './judge-rules';

/** Who enrolled a row: the runner (AUTO), an admin (ADMIN), or the score gate's one confirming judgement (CONFIRM, OC-11 A). */
export type JudgeTrigger = 'AUTO' | 'ADMIN' | 'CONFIRM';

/** A row as the runner holds it after its claim. */
export interface ClaimedJudgement {
  id: string;
  assetId: string;
  rootAssetId: string;
  evidenceId: string | null;
  trigger: JudgeTrigger;
  /** After the claim's increment: 1 or 2. */
  attempts: number;
  leaseToken: string;
  createdAt: Date;
  /** Computed by the database at the claim: the row was enrolled at least 20 minutes ago (a root stops waiting for its child). */
  childWaitOver: boolean;
}

/** Where the last enrolment pass stopped (the keyset of `candidates`); null = from the start. */
export type CandidateCursor = string | null;

/** What the vendor projection needs of an asset's lineage: its status, who decided it, and its repair children's statuses. */
export interface VendorLineageFacts {
  status: string;
  reviewedById: string | null;
  childStatuses: string[];
}

/** What the projections read of a row. */
export interface JudgementRow {
  id: string;
  assetId: string;
  trigger: JudgeTrigger;
  status: 'PENDING' | 'DONE' | 'SKIPPED' | 'FAILED';
  skipReason: JudgeSkipReason | null;
  failureCode: string | null;
  promptVersion: string;
  attempts: number;
  nextAttemptAt: Date | null;
  score: number | null;
  layout: number | null;
  detail: number | null;
  materials: number | null;
  flaws: unknown;
  advice: unknown;
  noteTr: string | null;
  model: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

/**
 * OC-09 A1: what the admin's "why no judgement" needs from this table, for one asset (`enrolmentFacts`).
 */
export interface JudgeEnrolmentFacts {
  /** The evidence set of the asset's PENDING row (at most one exists); null when there is none or its set's row is gone. */
  pendingEvidenceId: string | null;
  /** Whether the asset already has an AUTO row for the set asked about and this prompt version (it is then not enrolled again). */
  hasAutoRow: boolean;
  /** The vendor's and the product's AUTO rows of today that are not skipped, as `enrol` counts them against the daily caps. */
  today: { vendor: number; product: number };
  /** The next UTC midnight: when the daily caps start again. */
  nextUtcDay: Date;
  /** Set while a row of this vendor is deferred to the next UTC month at the vendor's own ceiling: that month's start. */
  vendorBudgetUntil: Date | null;
}

export type EnrolOutcome = { kind: 'INSERTED'; id: string } | { kind: 'CAPPED' } | { kind: 'CONFLICT' };

/** The start of the current UTC day, as a timestamptz (rows' `created_at` are written with `now()`). */
const UTC_DAY_START = Prisma.sql`(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
/** The start of the next UTC month, as a timestamptz. */
const UTC_NEXT_MONTH_START = Prisma.sql`((date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC')`;
/** Serialises enrolments across API processes, so two cannot both pass a daily cap on the same count. */
const ENROL_LOCK = Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended('capture-judge:enrol', 0))`;

interface LineageRow {
  id: string; status: string; tier: string; repair_source_asset_id: string | null; repair_metadata: unknown; reviewed_by_id: string | null;
  product_id: string; product_kind: string; product_deleted: boolean; product_name: string; width: number; depth: number; height: number;
  category_id: string; category_name: string | null; vendor_id: string | null; vendor_status: string | null;
}

/**
 * OC-08 08b-1: every statement on `capture_judgements`. Each write after a claim is guarded by the row's id, its lease token
 * and `status = 'PENDING'`, so a runner that lost its lease changes nothing. Enum values are SQL literals or cast parameters
 * (a text parameter does not compare with an enum column).
 */
@Injectable()
export class CaptureJudgeStore {
  constructor(private readonly prisma: PrismaService) {}

  /** The facts `judgeTarget` needs: the asset, its product, category and vendor, and (for a root) its repair children. */
  async lineage(assetId: string): Promise<JudgeLineage | null> {
    const [row] = await this.prisma.$queryRaw<LineageRow[]>`
      SELECT a.id, a.status::text AS status, a.tier::text AS tier, a.repair_source_asset_id, a.repair_metadata, a.reviewed_by_id,
             a.product_id, p.kind::text AS product_kind, (p.deleted_at IS NOT NULL) AS product_deleted, p.name AS product_name,
             p.width, p.depth, p.height, p.category_id, c.name AS category_name, p.vendor_id, v.status::text AS vendor_status
      FROM assets_3d a
      JOIN products p ON p.id = a.product_id
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN vendor_profiles v ON v.id = p.vendor_id
      WHERE a.id = ${assetId}`;
    if (!row) return null;
    const children = row.repair_source_asset_id !== null ? [] : await this.prisma.$queryRaw<{ id: string; status: string; repair_source_asset_id: string; repair_metadata: unknown }[]>`
      SELECT id, status::text AS status, repair_source_asset_id, repair_metadata FROM assets_3d WHERE repair_source_asset_id = ${row.id}`;
    // OC-11 slice 2a (R7.4): whether the lineage's refinement run is active and its wait (deadline + 10 minutes) not over,
    // decided by the database against now(); not read on a database without the refine tables.
    const [refine] = row.repair_source_asset_id !== null || !(await refineTablesPresent(this.prisma)) ? [] : await this.prisma.$queryRaw<{ waiting: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM capture_refine_runs WHERE root_asset_id = ${row.id} AND status <> 'DONE'
        AND deadline_at + interval '10 minutes' > (now() AT TIME ZONE 'UTC')) AS waiting`;
    return {
      asset: {
        id: row.id, status: row.status, tier: row.tier, repairSourceAssetId: row.repair_source_asset_id, repairMetadata: row.repair_metadata,
        reviewedById: row.reviewed_by_id, productId: row.product_id, productKind: row.product_kind, productDeleted: row.product_deleted,
        productName: row.product_name, width: Number(row.width), depth: Number(row.depth), height: Number(row.height),
        categoryId: row.category_id, categoryName: row.category_name ?? '', vendorId: row.vendor_id, vendorStatus: row.vendor_status,
      },
      children: children.map((child) => ({ id: child.id, status: child.status, repairSourceAssetId: child.repair_source_asset_id, repairMetadata: child.repair_metadata })),
      refineWaiting: refine?.waiting === true,
    };
  }

  /**
   * A cheap first cut of the enrolment rules, so a tick does not re-read every judged scan: vendor scans in review of a live
   * object product of an approved vendor, with the render manifest they need present, no PENDING row, no repair child that is
   * processing, approved or in review with renders (for a root), and a live evidence set at the required consent version
   * without an AUTO row for this prompt version. `judgeTarget` and `judgeEvidence` decide; this only narrows.
   *
   * Owner review of 08b-1 (M3, M1): it also leaves out what would only be refused later, so it cannot fill the page and starve
   * the rest: vendors and products at their AUTO cap of today (counted exactly as `enrol` counts: AUTO rows of today that are
   * not SKIPPED; `underDailyCaps`), and vendors with a row deferred to next month because their own capture ceiling would be
   * crossed (that row's `next_attempt_at` ends the exclusion when the month turns). What the JS rules still refuse cannot
   * starve the rest either: the page is a keyset over `a.id` (uuid v7, so creation order) that starts `after` the last id of
   * the previous pass and goes back to the start when a pass comes back short.
   */
  candidates(promptVersion: string, requiredConsentVersion: number, limit: number, after: CandidateCursor = null): Promise<{ id: string }[]> {
    return this.prisma.$queryRaw<{ id: string }[]>`
      WITH today AS (
        SELECT p2.vendor_id, a2.product_id FROM capture_judgements j2
        JOIN assets_3d a2 ON a2.id = j2.asset_id JOIN products p2 ON p2.id = a2.product_id
        WHERE j2."trigger" = 'AUTO' AND j2.status <> 'SKIPPED' AND j2.created_at >= ${UTC_DAY_START}
      ),
      capped_vendors AS (SELECT vendor_id FROM today GROUP BY vendor_id HAVING count(*) >= ${JUDGE_VENDOR_DAILY}::int),
      capped_products AS (SELECT product_id FROM today GROUP BY product_id HAVING count(*) >= ${JUDGE_PRODUCT_DAILY}::int),
      vendors_at_ceiling AS (
        SELECT DISTINCT p3.vendor_id FROM capture_judgements j3
        JOIN assets_3d a3 ON a3.id = j3.asset_id JOIN products p3 ON p3.id = a3.product_id
        WHERE j3.status = 'PENDING' AND j3.failure_code = ${JUDGE_VENDOR_BUDGET_CODE} AND j3.next_attempt_at > now()
      )
      SELECT a.id FROM assets_3d a
      JOIN products p ON p.id = a.product_id
      JOIN vendor_profiles v ON v.id = p.vendor_id
      WHERE a.status = 'ADMIN_REVIEW' AND a.tier = 'TIER3_VENDOR_SCAN' AND p.kind = 'OBJECT' AND p.deleted_at IS NULL AND v.status = 'APPROVED'
        AND jsonb_typeof(a.repair_metadata -> (CASE WHEN a.repair_source_asset_id IS NULL THEN 'before' ELSE 'after' END)) = 'object'
        AND NOT EXISTS (SELECT 1 FROM capture_judgements j WHERE j.asset_id = a.id AND j.status = 'PENDING')
        AND NOT EXISTS (
          SELECT 1 FROM assets_3d c WHERE a.repair_source_asset_id IS NULL AND c.repair_source_asset_id = a.id
            AND (c.status IN ('PENDING', 'CONVERTING', 'VALIDATING', 'VALIDATED')
              OR (c.status = 'ADMIN_REVIEW' AND jsonb_typeof(c.repair_metadata -> 'after') = 'object')))
        AND EXISTS (
          SELECT 1 FROM capture_evidence e
          WHERE e.asset_id = COALESCE(a.repair_source_asset_id, a.id) AND e.purged_at IS NULL AND e.expires_at > now()
            AND e.consent_version >= ${requiredConsentVersion}
            AND NOT EXISTS (SELECT 1 FROM capture_judgements j WHERE j.asset_id = a.id AND j."trigger" = 'AUTO' AND j.evidence_id = e.id AND j.prompt_version = ${promptVersion}))
        AND NOT EXISTS (SELECT 1 FROM capped_vendors cv WHERE cv.vendor_id = p.vendor_id)
        AND NOT EXISTS (SELECT 1 FROM capped_products cp WHERE cp.product_id = a.product_id)
        AND NOT EXISTS (SELECT 1 FROM vendors_at_ceiling vc WHERE vc.vendor_id = p.vendor_id)
        ${after === null ? Prisma.empty : Prisma.sql`AND a.id > ${after}`}
      ORDER BY a.id
      LIMIT ${limit}`;
  }

  async hasAutoRow(assetId: string, evidenceId: string, promptVersion: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM capture_judgements WHERE asset_id = ${assetId} AND evidence_id = ${evidenceId} AND prompt_version = ${promptVersion} AND "trigger" = 'AUTO' LIMIT 1`;
    return rows.length > 0;
  }

  /**
   * OC-09 A1: one statement, read only. `evidenceId` is the newest usable live set of the asset (null when there is none).
   * The counts are `enrol`'s own (AUTO rows of today that are not SKIPPED, by the vendor of the row's product), the deferred
   * row is `candidates`' own `vendors_at_ceiling`, so the admin is told what the enrolment will do.
   */
  async enrolmentFacts(input: { assetId: string; vendorId: string | null; productId: string; evidenceId: string | null; promptVersion: string }): Promise<JudgeEnrolmentFacts> {
    const [row] = await this.prisma.$queryRaw<{
      pending_evidence_id: string | null; has_auto_row: boolean; vendor_today: number; product_today: number; next_utc_day: Date; vendor_budget_until: Date | null;
    }[]>`
      SELECT
        (SELECT j.evidence_id FROM capture_judgements j WHERE j.asset_id = ${input.assetId} AND j.status = 'PENDING'
          ORDER BY j.created_at DESC, j.id DESC LIMIT 1) AS pending_evidence_id,
        EXISTS (SELECT 1 FROM capture_judgements j WHERE j.asset_id = ${input.assetId} AND j."trigger" = 'AUTO'
          AND j.evidence_id = ${input.evidenceId} AND j.prompt_version = ${input.promptVersion}) AS has_auto_row,
        (SELECT count(*)::int FROM capture_judgements j JOIN assets_3d a ON a.id = j.asset_id JOIN products p ON p.id = a.product_id
          WHERE p.vendor_id = ${input.vendorId} AND j."trigger" = 'AUTO' AND j.status <> 'SKIPPED' AND j.created_at >= ${UTC_DAY_START}) AS vendor_today,
        (SELECT count(*)::int FROM capture_judgements j JOIN assets_3d a ON a.id = j.asset_id JOIN products p ON p.id = a.product_id
          WHERE p.vendor_id = ${input.vendorId} AND p.id = ${input.productId} AND j."trigger" = 'AUTO' AND j.status <> 'SKIPPED' AND j.created_at >= ${UTC_DAY_START}) AS product_today,
        (${UTC_DAY_START} + interval '1 day') AS next_utc_day,
        (SELECT min(j.next_attempt_at) FROM capture_judgements j JOIN assets_3d a ON a.id = j.asset_id JOIN products p ON p.id = a.product_id
          WHERE p.vendor_id = ${input.vendorId} AND j.status = 'PENDING' AND j.failure_code = ${JUDGE_VENDOR_BUDGET_CODE} AND j.next_attempt_at > now()) AS vendor_budget_until`;
    return {
      pendingEvidenceId: row?.pending_evidence_id ?? null,
      hasAutoRow: row?.has_auto_row === true,
      today: { vendor: row?.vendor_today ?? 0, product: row?.product_today ?? 0 },
      nextUtcDay: row?.next_utc_day ?? new Date(new Date().setUTCHours(24, 0, 0, 0)),
      vendorBudgetUntil: row?.vendor_budget_until ?? null,
    };
  }

  /**
   * Inserts one PENDING row under the enrolment lock, after the caps of its trigger: AUTO rows count against the vendor's and
   * the product's AUTO rows enrolled today and not skipped (10 and 3), an ADMIN row against the asset's ADMIN rows of today (3).
   * A conflict with either partial unique index (a PENDING row of the asset, the AUTO row of this set and prompt) inserts
   * nothing. A repair child's row supersedes its root's PENDING row unless that one is under a live lease (it then finishes).
   * `onInserted` runs in the same transaction (the admin's audit row).
   *
   * OC-11 A: a CONFIRM row is not under the daily caps (the AUTO row it confirms was); it is refused (CAPPED) when the lineage
   * has a CONFIRM row already, whatever its state: one confirming judgement per lineage, ever, checked under the lock.
   */
  async enrol(input: {
    assetId: string; rootAssetId: string; evidenceId: string; trigger: JudgeTrigger; promptVersion: string;
    vendorId: string; productId: string; requestedById?: string;
    onInserted?: (tx: Prisma.TransactionClient, id: string) => Promise<void>;
  }): Promise<EnrolOutcome> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(ENROL_LOCK);
      if (input.trigger === 'CONFIRM') {
        const [existing] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM capture_judgements WHERE root_asset_id = ${input.rootAssetId} AND "trigger" = 'CONFIRM'::"CaptureJudgementTrigger"`;
        if ((existing?.n ?? 0) > 0) return { kind: 'CAPPED' } as const;
      } else if (input.trigger === 'AUTO') {
        const [today] = await tx.$queryRaw<{ vendor: number; product: number }[]>`
          SELECT count(*)::int AS vendor, count(*) FILTER (WHERE p.id = ${input.productId})::int AS product
          FROM capture_judgements j JOIN assets_3d a ON a.id = j.asset_id JOIN products p ON p.id = a.product_id
          WHERE p.vendor_id = ${input.vendorId} AND j."trigger" = 'AUTO' AND j.status <> 'SKIPPED' AND j.created_at >= ${UTC_DAY_START}`;
        if (!underDailyCaps({ vendor: today?.vendor ?? 0, product: today?.product ?? 0 })) return { kind: 'CAPPED' } as const;
      } else {
        const [today] = await tx.$queryRaw<{ admin: number }[]>`
          SELECT count(*)::int AS admin FROM capture_judgements
          WHERE asset_id = ${input.assetId} AND "trigger" = 'ADMIN' AND status <> 'SKIPPED' AND created_at >= ${UTC_DAY_START}`;
        if (!underAdminCap(today?.admin ?? 0)) return { kind: 'CAPPED' } as const;
      }
      const id = randomUUID();
      const inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO capture_judgements (id, asset_id, root_asset_id, evidence_id, "trigger", requested_by_id, status, prompt_version, operation_id, attempts, created_at)
        VALUES (${id}, ${input.assetId}, ${input.rootAssetId}, ${input.evidenceId}, ${input.trigger}::"CaptureJudgementTrigger", ${input.requestedById ?? null},
                'PENDING', ${input.promptVersion}, ${`judge-${id}`}, 0, now())
        ON CONFLICT DO NOTHING
        RETURNING id`;
      if (inserted.length === 0) return { kind: 'CONFLICT' } as const;
      if (input.rootAssetId !== input.assetId) {
        await tx.$executeRaw`
          UPDATE capture_judgements SET status = 'SKIPPED', skip_reason = 'SUPERSEDED', finished_at = now(), next_attempt_at = NULL, lease_until = NULL, lease_token = NULL
          WHERE asset_id = ${input.rootAssetId} AND status = 'PENDING' AND (lease_until IS NULL OR lease_until < now())`;
      }
      await input.onInserted?.(tx, id);
      return { kind: 'INSERTED', id } as const;
    });
  }

  /** A PENDING row whose lease lapsed after its second attempt (the process died mid-call) becomes FAILED/INTERRUPTED. */
  failInterrupted(): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE capture_judgements SET status = 'FAILED', failure_code = 'INTERRUPTED', finished_at = now(), lease_until = NULL, lease_token = NULL, next_attempt_at = NULL
      WHERE status = 'PENDING' AND attempts >= 2 AND (lease_until IS NULL OR lease_until < now())`;
  }

  /**
   * The claim, one statement: the oldest due PENDING row that is not leased (or whose lease lapsed) and has an attempt left gets
   * the lease (300 seconds), the token and `attempts + 1` before anything is read or spent. SKIP LOCKED keeps two runners apart;
   * the locking SELECT is a MATERIALIZED CTE so that it runs exactly once (see `PhotoModelRunStore.claim`).
   * Whether the row's 20 minutes of waiting for a repair child are over is computed here, on the database's clock (m9).
   */
  async claim(): Promise<ClaimedJudgement | null> {
    const token = randomUUID();
    const [row] = await this.prisma.$queryRaw<{
      id: string; asset_id: string; root_asset_id: string; evidence_id: string | null; trigger: JudgeTrigger; attempts: number; created_at: Date;
      child_wait_over: boolean;
    }[]>`
      WITH due AS MATERIALIZED (
        SELECT id FROM capture_judgements
        WHERE status = 'PENDING' AND attempts < 2 AND (next_attempt_at IS NULL OR next_attempt_at <= now())
          AND (lease_until IS NULL OR lease_until < now())
        ORDER BY created_at, id
        LIMIT 1
        FOR UPDATE SKIP LOCKED)
      UPDATE capture_judgements j SET lease_until = now() + interval '300 seconds', lease_token = ${token}, attempts = attempts + 1
      FROM due
      WHERE j.id = due.id AND j.status = 'PENDING'
      RETURNING j.id, asset_id, root_asset_id, evidence_id, "trigger"::text AS trigger, attempts, created_at,
        (created_at <= now() - interval '20 minutes') AS child_wait_over`;
    return row
      ? {
        id: row.id, assetId: row.asset_id, rootAssetId: row.root_asset_id, evidenceId: row.evidence_id, trigger: row.trigger, attempts: row.attempts,
        leaseToken: token, createdAt: row.created_at, childWaitOver: row.child_wait_over === true,
      }
      : null;
  }

  /**
   * M1: back to PENDING without the lease and with the claim's attempt given back, due at the start of the next UTC month
   * (computed by the database), with `VENDOR_BUDGET`: the vendor's own capture ceiling would be crossed this month.
   */
  async deferToNextMonth(row: ClaimedJudgement): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_judgements SET attempts = attempts - 1, lease_until = NULL, lease_token = NULL,
        next_attempt_at = ${UTC_NEXT_MONTH_START}, failure_code = ${JUDGE_VENDOR_BUDGET_CODE}
      WHERE id = ${row.id} AND lease_token = ${row.leaseToken} AND status = 'PENDING'`;
    return count === 1;
  }

  /** Back to PENDING without the lease, next attempt after `afterMs`; `countAttempt: false` gives the claim's attempt back. */
  async release(row: ClaimedJudgement, change: { countAttempt: boolean; afterMs: number; code: string }): Promise<boolean> {
    const seconds = Math.max(1, Math.ceil(change.afterMs / 1000));
    const count = await this.prisma.$executeRaw`
      UPDATE capture_judgements SET attempts = attempts - ${change.countAttempt ? 0 : 1}::int, lease_until = NULL, lease_token = NULL,
        next_attempt_at = now() + (${seconds}::int * interval '1 second'), failure_code = ${change.code}
      WHERE id = ${row.id} AND lease_token = ${row.leaseToken} AND status = 'PENDING'`;
    return count === 1;
  }

  async fail(row: ClaimedJudgement, code: string): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_judgements SET status = 'FAILED', failure_code = ${code}, finished_at = now(), lease_until = NULL, lease_token = NULL, next_attempt_at = NULL
      WHERE id = ${row.id} AND lease_token = ${row.leaseToken} AND status = 'PENDING'`;
    return count === 1;
  }

  async skip(row: ClaimedJudgement, reason: JudgeSkipReason): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_judgements SET status = 'SKIPPED', skip_reason = ${reason}::"CaptureJudgementSkipReason", failure_code = NULL, finished_at = now(),
        lease_until = NULL, lease_token = NULL, next_attempt_at = NULL
      WHERE id = ${row.id} AND lease_token = ${row.leaseToken} AND status = 'PENDING'`;
    return count === 1;
  }

  /**
   * Keeps the inputs' fingerprint and renews the lease (300 seconds from now) right before the call (m1): only while the lease
   * is still live, so a runner whose lease lapsed while it read the images (another one may have claimed the row since) gets
   * false and discards without calling.
   */
  async setInputsHash(row: ClaimedJudgement, inputsHash: string): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_judgements SET inputs_hash = ${inputsHash}, lease_until = now() + interval '300 seconds'
      WHERE id = ${row.id} AND lease_token = ${row.leaseToken} AND status = 'PENDING' AND lease_until > now()`;
    return count === 1;
  }

  /** Stores the answer; false when the lease was lost (the answer is then discarded, the ledger keeps the spend). */
  async finish(row: ClaimedJudgement, answer: StoredJudgement, model: string, aiCallId: string): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_judgements SET status = 'DONE', score = ${answer.score}::int, layout = ${answer.layout}::int, detail = ${answer.detail}::int,
        materials = ${answer.materials}::int, flaws = ${JSON.stringify(answer.flaws)}::jsonb, advice = ${JSON.stringify(answer.advice)}::jsonb,
        note_tr = ${answer.noteTr}, model = ${model}, ai_call_id = ${aiCallId}, failure_code = NULL, finished_at = now(),
        lease_until = NULL, lease_token = NULL, next_attempt_at = NULL
      WHERE id = ${row.id} AND lease_token = ${row.leaseToken} AND status = 'PENDING'`;
    return count === 1;
  }

  /**
   * The status page's figure: rows still PENDING ten minutes after their enrolment that the runner should have taken by now,
   * i.e. due (no next attempt set, or it has passed) and not under a live lease (m10). A row delayed on purpose (a budget, a
   * busy vendor, a passing condition, next month) or being judged right now is not stale.
   */
  async stalePendingCount(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM capture_judgements
      WHERE status = 'PENDING' AND created_at < now() - interval '10 minutes'
        AND (next_attempt_at IS NULL OR next_attempt_at <= now()) AND (lease_until IS NULL OR lease_until < now())`;
    return row?.n ?? 0;
  }

  /**
   * The vendor projection's view of each asset's lineage, in one query (m3, m11): its status, whether an admin decided it, and
   * the statuses of its repair children.
   */
  async vendorLineages(assetIds: readonly string[]): Promise<Map<string, VendorLineageFacts>> {
    const facts = new Map<string, VendorLineageFacts>();
    if (assetIds.length === 0) return facts;
    const rows = await this.prisma.$queryRaw<{ id: string; status: string; reviewed_by_id: string | null; child_statuses: string[] | null }[]>`
      SELECT a.id, a.status::text AS status, a.reviewed_by_id,
             array_remove(array_agg(c.status::text), NULL) AS child_statuses
      FROM assets_3d a
      LEFT JOIN assets_3d c ON c.repair_source_asset_id = a.id
      WHERE a.id IN (${Prisma.join([...assetIds])})
      GROUP BY a.id, a.status, a.reviewed_by_id`;
    for (const row of rows) facts.set(row.id, { status: row.status, reviewedById: row.reviewed_by_id, childStatuses: row.child_statuses ?? [] });
    return facts;
  }

  /**
   * One query for a page of assets: per asset its newest row, its newest DONE row and any PENDING row, newest first. Older rows
   * are never read, however many re-judges an asset collected.
   */
  async forAssets(assetIds: readonly string[]): Promise<Map<string, JudgementRow[]>> {
    const byAsset = new Map<string, JudgementRow[]>();
    if (assetIds.length === 0) return byAsset;
    const rows = await this.prisma.$queryRaw<{
      id: string; asset_id: string; trigger: JudgeTrigger; status: JudgementRow['status']; skip_reason: JudgeSkipReason | null; failure_code: string | null;
      prompt_version: string; attempts: number; next_attempt_at: Date | null; score: number | null; layout: number | null; detail: number | null;
      materials: number | null; flaws: unknown; advice: unknown; note_tr: string | null; model: string | null; created_at: Date; finished_at: Date | null;
    }[]>`
      SELECT x.id, x.asset_id, x."trigger"::text AS trigger, x.status::text AS status, x.skip_reason::text AS skip_reason, x.failure_code,
             x.prompt_version, x.attempts, x.next_attempt_at, x.score, x.layout, x.detail, x.materials, x.flaws, x.advice, x.note_tr, x.model,
             x.created_at, x.finished_at
      FROM (
        SELECT j.*,
               row_number() OVER (PARTITION BY j.asset_id ORDER BY j.created_at DESC, j.id DESC) AS newest,
               row_number() OVER (PARTITION BY j.asset_id, (j.status = 'DONE') ORDER BY j.created_at DESC, j.id DESC) AS newest_of_kind
        FROM capture_judgements j
        WHERE j.asset_id IN (${Prisma.join([...assetIds])})
      ) x
      WHERE x.newest = 1 OR x.status = 'PENDING' OR (x.status = 'DONE' AND x.newest_of_kind = 1)
      ORDER BY x.created_at DESC, x.id DESC`;
    for (const row of rows) {
      const list = byAsset.get(row.asset_id) ?? [];
      list.push({
        id: row.id, assetId: row.asset_id, trigger: row.trigger, status: row.status, skipReason: row.skip_reason, failureCode: row.failure_code,
        promptVersion: row.prompt_version, attempts: row.attempts, nextAttemptAt: row.next_attempt_at, score: row.score, layout: row.layout,
        detail: row.detail, materials: row.materials, flaws: row.flaws, advice: row.advice, noteTr: row.note_tr, model: row.model,
        createdAt: row.created_at, finishedAt: row.finished_at,
      });
      byAsset.set(row.asset_id, list);
    }
    return byAsset;
  }
}
