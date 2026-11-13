import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { StoredJudgement } from './judge-answer';
import { underAdminCap, underDailyCaps, type JudgeLineage, type JudgeSkipReason } from './judge-rules';

/** A row as the runner holds it after its claim. */
export interface ClaimedJudgement {
  id: string;
  assetId: string;
  rootAssetId: string;
  evidenceId: string | null;
  trigger: 'AUTO' | 'ADMIN';
  /** After the claim's increment: 1 or 2. */
  attempts: number;
  leaseToken: string;
  createdAt: Date;
}

/** What the projections read of a row. */
export interface JudgementRow {
  id: string;
  assetId: string;
  trigger: 'AUTO' | 'ADMIN';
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

export type EnrolOutcome = { kind: 'INSERTED'; id: string } | { kind: 'CAPPED' } | { kind: 'CONFLICT' };

/** The start of the current UTC day, as a timestamptz (rows' `created_at` are written with `now()`). */
const UTC_DAY_START = Prisma.sql`(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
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
    return {
      asset: {
        id: row.id, status: row.status, tier: row.tier, repairSourceAssetId: row.repair_source_asset_id, repairMetadata: row.repair_metadata,
        reviewedById: row.reviewed_by_id, productId: row.product_id, productKind: row.product_kind, productDeleted: row.product_deleted,
        productName: row.product_name, width: Number(row.width), depth: Number(row.depth), height: Number(row.height),
        categoryId: row.category_id, categoryName: row.category_name ?? '', vendorId: row.vendor_id, vendorStatus: row.vendor_status,
      },
      children: children.map((child) => ({ id: child.id, status: child.status, repairSourceAssetId: child.repair_source_asset_id, repairMetadata: child.repair_metadata })),
    };
  }

  /**
   * A cheap first cut of the enrolment rules, so a tick does not re-read every judged scan: vendor scans in review of a live
   * object product of an approved vendor, with the render manifest they need present, no PENDING row, no repair child that is
   * processing, approved or in review with renders (for a root), and a live evidence set at the required consent version
   * without an AUTO row for this prompt version. `judgeTarget` and `judgeEvidence` decide; this only narrows.
   */
  candidates(promptVersion: string, requiredConsentVersion: number, limit: number): Promise<{ id: string }[]> {
    return this.prisma.$queryRaw<{ id: string }[]>`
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
      ORDER BY a.created_at, a.id
      LIMIT ${limit}`;
  }

  async hasAutoRow(assetId: string, evidenceId: string, promptVersion: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM capture_judgements WHERE asset_id = ${assetId} AND evidence_id = ${evidenceId} AND prompt_version = ${promptVersion} AND "trigger" = 'AUTO' LIMIT 1`;
    return rows.length > 0;
  }

  /**
   * Inserts one PENDING row under the enrolment lock, after the caps of its trigger: AUTO rows count against the vendor's and
   * the product's AUTO rows enrolled today and not skipped (10 and 3), an ADMIN row against the asset's ADMIN rows of today (3).
   * A conflict with either partial unique index (a PENDING row of the asset, the AUTO row of this set and prompt) inserts
   * nothing. A repair child's row supersedes its root's PENDING row unless that one is under a live lease (it then finishes).
   * `onInserted` runs in the same transaction (the admin's audit row).
   */
  async enrol(input: {
    assetId: string; rootAssetId: string; evidenceId: string; trigger: 'AUTO' | 'ADMIN'; promptVersion: string;
    vendorId: string; productId: string; requestedById?: string;
    onInserted?: (tx: Prisma.TransactionClient, id: string) => Promise<void>;
  }): Promise<EnrolOutcome> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(ENROL_LOCK);
      if (input.trigger === 'AUTO') {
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
   * the lease (300 seconds), the token and `attempts + 1` before anything is read or spent. SKIP LOCKED keeps two runners apart.
   */
  async claim(): Promise<ClaimedJudgement | null> {
    const token = randomUUID();
    const [row] = await this.prisma.$queryRaw<{ id: string; asset_id: string; root_asset_id: string; evidence_id: string | null; trigger: 'AUTO' | 'ADMIN'; attempts: number; created_at: Date }[]>`
      UPDATE capture_judgements SET lease_until = now() + interval '300 seconds', lease_token = ${token}, attempts = attempts + 1
      WHERE status = 'PENDING' AND id IN (
        SELECT id FROM capture_judgements
        WHERE status = 'PENDING' AND attempts < 2 AND (next_attempt_at IS NULL OR next_attempt_at <= now())
          AND (lease_until IS NULL OR lease_until < now())
        ORDER BY created_at, id
        LIMIT 1
        FOR UPDATE SKIP LOCKED)
      RETURNING id, asset_id, root_asset_id, evidence_id, "trigger"::text AS trigger, attempts, created_at`;
    return row
      ? { id: row.id, assetId: row.asset_id, rootAssetId: row.root_asset_id, evidenceId: row.evidence_id, trigger: row.trigger, attempts: row.attempts, leaseToken: token, createdAt: row.created_at }
      : null;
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

  async setInputsHash(row: ClaimedJudgement, inputsHash: string): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE capture_judgements SET inputs_hash = ${inputsHash} WHERE id = ${row.id} AND lease_token = ${row.leaseToken} AND status = 'PENDING'`;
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

  /** The status page's figure: rows still PENDING ten minutes after their enrolment. */
  async stalePendingCount(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM capture_judgements WHERE status = 'PENDING' AND created_at < now() - interval '10 minutes'`;
    return row?.n ?? 0;
  }

  /**
   * One query for a page of assets: per asset its newest row, its newest DONE row and any PENDING row, newest first. Older rows
   * are never read, however many re-judges an asset collected.
   */
  async forAssets(assetIds: readonly string[]): Promise<Map<string, JudgementRow[]>> {
    const byAsset = new Map<string, JudgementRow[]>();
    if (assetIds.length === 0) return byAsset;
    const rows = await this.prisma.$queryRaw<{
      id: string; asset_id: string; trigger: 'AUTO' | 'ADMIN'; status: JudgementRow['status']; skip_reason: JudgeSkipReason | null; failure_code: string | null;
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
