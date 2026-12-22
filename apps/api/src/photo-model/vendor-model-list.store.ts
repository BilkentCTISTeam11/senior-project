import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PhotoModelRoundStore } from './round-store';
import { ASSET_ON_ITS_WAY, LIVE_RUN, RUN_COLUMNS, runOf, type RunDbRow, VERSION_COLUMNS, versionOf, type VersionDbRow } from './run-store';
import { turnedDownCauseOf } from './turned-down';
import { type VendorModelListItem, vendorModelItemOf } from './vendor-model-list';

/**
 * OC-37 §3: the reads of a vendor's model list. Every statement names the vendor; a page costs the same four statements
 * whatever its size. A product counts once: its live run (at most one, partial unique index), else its newest.
 */
@Injectable()
export class VendorModelListStore {
  constructor(private readonly prisma: PrismaService, private readonly rounds: PhotoModelRoundStore) {}

  /**
   * The runs that work or that the vendor must act on come first (every live run whose model is not on its way to or in our
   * review), then the newest start. That order does not move while a run works, so pages keep their rows.
   */
  async page(input: { vendorId: string; page: number; pageSize: number; productIds?: readonly string[] }): Promise<{ items: VendorModelListItem[]; total: number }> {
    const { vendorId, page, pageSize } = input;
    const only = input.productIds ? Prisma.sql`AND r.product_id = ANY(${[...input.productIds]}::text[])` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<(RunDbRow & { product_name: string; in_review: boolean; round_started_at: Date | null; total: number })[]>`
      WITH picked AS (
        SELECT DISTINCT ON (r.product_id) ${RUN_COLUMNS}, p.name AS product_name, (r.status IN ${LIVE_RUN}) AS live
        FROM photo_model_runs r JOIN products p ON p.id = r.product_id AND p.vendor_id = ${vendorId} AND p.deleted_at IS NULL
        WHERE r.vendor_id = ${vendorId} ${only}
        ORDER BY r.product_id, (r.status IN ${LIVE_RUN}) DESC, r.created_at DESC, r.id DESC),
      reviewed AS (
        SELECT picked.*, live AND EXISTS (
          SELECT 1 FROM photo_model_versions v JOIN assets_3d a ON a.id = v.asset_id WHERE v.run_id = picked.id AND a.status IN ${ASSET_ON_ITS_WAY}) AS in_review
        FROM picked),
      shown AS (
        SELECT reviewed.*, (count(*) OVER ())::int AS total FROM reviewed
        ORDER BY (live AND NOT in_review) DESC, created_at DESC, id DESC
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize})
      SELECT shown.*, CASE
          WHEN round_id IS NULL THEN NULL
          WHEN round_origin = 'FIRST' THEN created_at
          WHEN round_origin = 'CORRECTION' THEN (SELECT min(c.created_at) FROM photo_model_corrections c WHERE c.run_id = shown.id AND c.round_id = shown.round_id)
          WHEN round_origin = 'ANSWER' THEN (SELECT max(q.answered_at) FROM photo_model_questions q WHERE q.run_id = shown.id AND q.answer_round_id = shown.round_id)
        END AS round_started_at
      FROM shown ORDER BY (live AND NOT in_review) DESC, created_at DESC, id DESC`;
    if (rows.length === 0) return { items: [], total: page > 1 ? await this.count(vendorId, only) : 0 };
    const runIds = rows.map((row) => row.id);
    const [versions, questions, accepts] = await Promise.all([
      this.prisma.$queryRaw<VersionDbRow[]>`
        SELECT DISTINCT ON (v.run_id) ${VERSION_COLUMNS} FROM photo_model_versions v JOIN photo_model_runs r ON r.id = v.run_id
        WHERE v.run_id = ANY(${runIds}::text[]) AND r.vendor_id = ${vendorId} AND v.status = 'READY' ORDER BY v.run_id, v.n DESC`,
      this.rounds.openQuestionsForVendor(vendorId, runIds),
      // As `PhotoModelAcceptStore.newestOfRun`, for the page's runs at once.
      this.prisma.$queryRaw<{ run_id: string; version_id: string | null; status: string; reviewed_at: Date | null; reviewed_by_id: string | null; rejection_reason: string | null }[]>`
        SELECT DISTINCT ON (x.run_id) x.run_id, x.version_id, a.status::text AS status, a.reviewed_at, a.reviewed_by_id, a.rejection_reason
        FROM photo_model_accepts x JOIN photo_model_runs r ON r.id = x.run_id AND r.vendor_id = ${vendorId} JOIN assets_3d a ON a.id = x.asset_id
        WHERE x.run_id = ANY(${runIds}::text[]) ORDER BY x.run_id, x.created_at DESC, x.id DESC`,
    ]);
    const versionOfRun = new Map(versions.map((row) => [row.run_id, versionOf(row)]));
    const acceptOfRun = new Map(accepts.map((row) => [row.run_id, row]));
    return {
      total: rows[0]!.total,
      items: rows.map((row) => {
        const accept = acceptOfRun.get(row.id);
        return vendorModelItemOf({
          run: runOf(row), productId: row.product_id!, productName: row.product_name, roundStartedAt: row.round_started_at, inReview: row.in_review,
          version: versionOfRun.get(row.id) ?? null, questions: questions.filter((question) => question.runId === row.id),
          accepted: accept ? {
            status: accept.status, versionId: accept.version_id,
            turnedDownBy: turnedDownCauseOf({ status: accept.status, reviewedAt: accept.reviewed_at, reviewedById: accept.reviewed_by_id, rejectionReason: accept.rejection_reason }),
          } : null,
        });
      }),
    };
  }

  /** The total for a page past the end, where no row carries it. */
  private async count(vendorId: string, only: Prisma.Sql): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT r.product_id)::int AS n FROM photo_model_runs r JOIN products p ON p.id = r.product_id AND p.vendor_id = ${vendorId} AND p.deleted_at IS NULL
      WHERE r.vendor_id = ${vendorId} ${only}`;
    return row?.n ?? 0;
  }
}
