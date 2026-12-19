import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JUDGE_FLAW_CODES, type JudgeFlawCode } from './codes';
import { refineTablesPresent } from './refine-tables';
import { REVIEW_GATE_RULE_VERSION, type GateJudgement, type ReviewHold, type ReviewHoldMode } from './review-gate';

interface HoldRow {
  id: string; root_asset_id: string; judgement_id: string | null; confirm_judgement_id: string | null; rule_version: string; mode: string;
  score: number; confirm_score: number | null; flaws: unknown; created_at: Date; released_at: Date | null; release_reason: string | null;
}

const holdOf = (row: HoldRow): ReviewHold => ({
  id: row.id, rootAssetId: row.root_asset_id, judgementId: row.judgement_id, confirmJudgementId: row.confirm_judgement_id, ruleVersion: row.rule_version,
  mode: row.mode === 'ENFORCED' ? 'ENFORCED' : 'WATCH', score: row.score, confirmScore: row.confirm_score,
  flaws: (Array.isArray(row.flaws) ? row.flaws : []).filter((code): code is JudgeFlawCode => (JUDGE_FLAW_CODES as readonly unknown[]).includes(code)),
  createdAt: row.created_at, releasedAt: row.released_at,
  releaseReason: row.release_reason === 'ADMIN_PULLED_IN' || row.release_reason === 'ADMIN_DECIDED' ? row.release_reason : null,
});

/**
 * OC-11 part A: every statement on `capture_review_holds`, and the gate's reads of `capture_judgements`. A lineage is keyed by
 * its root scan (`COALESCE(repair_source_asset_id, id)`); at most one hold per root (the unique index), so two runners that
 * decide the same lineage write one row (`ON CONFLICT DO NOTHING`).
 */
@Injectable()
export class ReviewGateStore {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Writes the hold of a lineage, only while the judged asset is still in review and no admin decided the lineage (an
   * approved version, or one rejected by an admin). Returns the new row's id, or null when nothing was written (a hold of
   * the lineage exists already, or the lineage left review meanwhile).
   */
  async insertHold(input: {
    rootAssetId: string; assetId: string; judgementId: string; confirmJudgementId: string | null; mode: ReviewHoldMode;
    score: number; confirmScore: number | null; flaws: readonly JudgeFlawCode[];
  }): Promise<string | null> {
    const id = randomUUID();
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO capture_review_holds (id, root_asset_id, judgement_id, confirm_judgement_id, rule_version, mode, score, confirm_score, flaws, created_at)
      SELECT ${id}, ${input.rootAssetId}, ${input.judgementId}, ${input.confirmJudgementId}, ${REVIEW_GATE_RULE_VERSION}, ${input.mode},
             ${input.score}::int, ${input.confirmScore}::int, ${JSON.stringify(input.flaws)}::jsonb, now()
      WHERE EXISTS (SELECT 1 FROM assets_3d a WHERE a.id = ${input.assetId} AND a.status = 'ADMIN_REVIEW')
        AND NOT EXISTS (
          SELECT 1 FROM assets_3d m WHERE (m.id = ${input.rootAssetId} OR m.repair_source_asset_id = ${input.rootAssetId})
            AND (m.status = 'VALIDATED' OR (m.status = 'REJECTED' AND m.reviewed_by_id IS NOT NULL)))
      ON CONFLICT (root_asset_id) DO NOTHING
      RETURNING id`;
    return rows[0]?.id ?? null;
  }

  /** Whether the lineage has a hold row (any mode, ended or not): the gate decides a lineage once. */
  async hasHold(rootAssetId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`SELECT id FROM capture_review_holds WHERE root_asset_id = ${rootAssetId} LIMIT 1`;
    return rows.length > 0;
  }

  /** The newest DONE AUTO judgement of an asset: what a confirming judgement of the same asset is read against. */
  async firstJudgement(assetId: string): Promise<(GateJudgement & { id: string }) | null> {
    const [row] = await this.prisma.$queryRaw<{ id: string; score: number; flaws: unknown }[]>`
      SELECT id, score, flaws FROM capture_judgements
      WHERE asset_id = ${assetId} AND "trigger" = 'AUTO' AND status = 'DONE' AND score IS NOT NULL
      ORDER BY created_at DESC, id DESC LIMIT 1`;
    return row ? { id: row.id, score: row.score, flaws: row.flaws } : null;
  }

  /** The holds of these roots, by root id. */
  async holdsFor(rootAssetIds: readonly string[]): Promise<Map<string, ReviewHold>> {
    const holds = new Map<string, ReviewHold>();
    if (rootAssetIds.length === 0) return holds;
    const rows = await this.prisma.$queryRaw<HoldRow[]>`
      SELECT id, root_asset_id, judgement_id, confirm_judgement_id, rule_version, mode, score, confirm_score, flaws, created_at, released_at, release_reason
      FROM capture_review_holds WHERE root_asset_id IN (${Prisma.join([...new Set(rootAssetIds)])})`;
    for (const row of rows) holds.set(row.root_asset_id, holdOf(row));
    return holds;
  }

  /** One root's hold, read inside the caller's transaction. */
  async holdIn(tx: Prisma.TransactionClient, rootAssetId: string): Promise<ReviewHold | null> {
    const [row] = await tx.$queryRaw<HoldRow[]>`
      SELECT id, root_asset_id, judgement_id, confirm_judgement_id, rule_version, mode, score, confirm_score, flaws, created_at, released_at, release_reason
      FROM capture_review_holds WHERE root_asset_id = ${rootAssetId}`;
    return row ? holdOf(row) : null;
  }

  /**
   * The vendor scans in review whose lineage the gate has not decided yet and whose judgement is expected soon (the admin
   * list's `waiting` queue; spec part A "Never blocking"). A lineage without any hold row waits while either
   *  - a judgement row of the lineage is PENDING and is under a live lease (a call in flight) or was enrolled less than
   *    `waitMinutes` ago (this also covers the confirming row, enrolled right after the first judgement); or
   *  - the lineage has no judgement row yet, its root has the `before` renders the judge needs (none with Blender off), a live
   *    evidence set at the required consent version, and a version of the lineage changed less than `waitMinutes` ago
   *    (`updated_at`: the table keeps no "reached review at"; the worker writes it when it puts a version in review).
   * Everything else is open: a failed, skipped or capped judgement, no frames, no consent, the wait over. Bounded: no
   * lineage waits longer than `waitMinutes` after its last enrolment, or the lease of a call in flight.
   */
  async waitingAssetIds(waitMinutes: number, requiredConsentVersion: number): Promise<string[]> {
    // OC-11 slice 2a: the refine table is named only once it exists (`refine-tables.ts`).
    const refining = await refineTablesPresent(this.prisma)
      ? Prisma.sql`EXISTS (
            SELECT 1 FROM capture_refine_runs rr WHERE rr.root_asset_id = l.root_id AND rr.status <> 'DONE'
              AND rr.deadline_at + interval '10 minutes' > (now() AT TIME ZONE 'UTC'))`
      : Prisma.sql`false`;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH lineage AS (
        SELECT a.id, COALESCE(a.repair_source_asset_id, a.id) AS root_id
        FROM assets_3d a JOIN products p ON p.id = a.product_id
        WHERE a.status = 'ADMIN_REVIEW' AND a.tier = 'TIER3_VENDOR_SCAN' AND p.kind = 'OBJECT'
      )
      SELECT l.id FROM lineage l
      WHERE NOT EXISTS (SELECT 1 FROM capture_review_holds h WHERE h.root_asset_id = l.root_id)
        AND (
          -- OC-11 slice 2a (R7.4 4): the lineage's refinement run is active (until its deadline + 10 minutes).
          ${refining}
          OR EXISTS (
            SELECT 1 FROM capture_judgements j WHERE j.root_asset_id = l.root_id AND j.status = 'PENDING'
              AND (j.lease_until > now() OR j.created_at > now() - (${waitMinutes}::int * interval '1 minute')))
          OR (
            NOT EXISTS (SELECT 1 FROM capture_judgements j WHERE j.root_asset_id = l.root_id)
            AND EXISTS (SELECT 1 FROM assets_3d r WHERE r.id = l.root_id AND jsonb_typeof(r.repair_metadata -> 'before') = 'object')
            AND EXISTS (
              SELECT 1 FROM assets_3d m WHERE (m.id = l.root_id OR m.repair_source_asset_id = l.root_id)
                AND m.updated_at > now() - (${waitMinutes}::int * interval '1 minute'))
            AND EXISTS (
              SELECT 1 FROM capture_evidence e WHERE e.asset_id = l.root_id AND e.purged_at IS NULL AND e.expires_at > now()
                AND e.consent_version >= ${requiredConsentVersion}::int)))`;
    return rows.map((row) => row.id);
  }

  /**
   * Ends the lineage's open hold (any mode) inside the caller's transaction: an admin pulled it in, or decided a version of it.
   * Returns the ended hold's id, or null when the lineage had no open hold.
   */
  async release(tx: Prisma.TransactionClient, rootAssetId: string, adminId: string, reason: 'ADMIN_PULLED_IN' | 'ADMIN_DECIDED'): Promise<string | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE capture_review_holds SET released_at = now(), released_by_id = ${adminId}, release_reason = ${reason}
      WHERE root_asset_id = ${rootAssetId} AND released_at IS NULL
      RETURNING id`;
    return rows[0]?.id ?? null;
  }
}
