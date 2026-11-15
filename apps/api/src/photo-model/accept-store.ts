import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { hasScoreKey } from './run-state';
import { ASSET_ON_ITS_WAY, LIVE_RUN, PhotoModelStoreError, type PhotoModelDb } from './run-store';

/**
 * OC-10a part 10 review (M2, M3, M4, minor 1): the statements on `photo_model_accepts`, one row per accept (= per asset).
 *  - before the copy is written: `beginCopy` records the intended raw key (COPYING), so an orphan copy is findable;
 *  - in the accept's transaction: `complete` names the asset and stores THIS asset's acceptance record (ENQUEUE_PENDING);
 *  - after the commit: `markEnqueued`, or `abandon` (the accept was refused, or its enqueue failed and the asset is failed);
 *  - the accept sweep (`PhotoModelAcceptSweep`) re-sends a job left unconfirmed, fails the asset after a bound, rejects a
 *    model in review whose photos or consents are gone, and deletes the files of an asset that does not stand.
 */

/** A row as the readers need it. */
export interface PhotoModelAcceptRow {
  id: string;
  /** Null once the product row was deleted outright (the raw key still names it). */
  productId: string | null;
  runId: string | null;
  versionId: string | null;
  assetId: string | null;
  rawKey: string;
  acceptedById: string | null;
  acceptance: unknown;
  state: 'COPYING' | 'ENQUEUE_PENDING' | 'ENQUEUED' | 'ABANDONED';
  filesDeletedAt: Date | null;
  createdAt: Date;
}

interface AcceptDbRow {
  id: string; product_id: string | null; run_id: string | null; version_id: string | null; asset_id: string | null; raw_key: string; accepted_by_id: string | null;
  acceptance: unknown; state: PhotoModelAcceptRow['state']; files_deleted_at: Date | null; created_at: Date;
}
const ACCEPT_COLUMNS = Prisma.sql`p.id, p.product_id, p.run_id, p.version_id, p.asset_id, p.raw_key, p.accepted_by_id, p.acceptance, p.state, p.files_deleted_at, p.created_at`;
const rowOf = (row: AcceptDbRow): PhotoModelAcceptRow => ({
  id: row.id, productId: row.product_id, runId: row.run_id, versionId: row.version_id, assetId: row.asset_id, rawKey: row.raw_key, acceptedById: row.accepted_by_id,
  acceptance: row.acceptance, state: row.state, filesDeletedAt: row.files_deleted_at, createdAt: row.created_at,
});

/** The bounds of the outbox and of the deletes, in seconds. Literal-free: passed to the SQL. */
export const ACCEPT_BOUNDS = {
  /** A job is re-sent when it was not confirmed queued this long after the commit (a crash between commit and enqueue). */
  resendAfterSeconds: 120,
  /** After this many re-sends (or this long after the accept) a PENDING asset is failed, so the vendor may accept again. */
  maxResends: 3,
  abandonAfterSeconds: 30 * 60,
  /** A COPYING row this old has no transaction left that could complete it: its copy is an orphan. */
  orphanAfterSeconds: 15 * 60,
  /**
   * The files of a rejected or failed asset are deleted this long after its status changed: the worker writes the mobile
   * and USDZ derivatives after ADMIN_REVIEW, and the USDZ URL write has no status guard.
   */
  deleteGraceSeconds: 30 * 60,
} as const;

/**
 * "Now" for whether a photo set is still live, in the approve's and the retry's checks (db-check of the review of part 10).
 *  - `clock_timestamp()`, not `now()`: the facts are read again AFTER the consent locks are taken, and `now()` is frozen at
 *    the transaction's start, which may be before a withdrawal that committed while this transaction waited for the lock;
 *    the set would then still read live and the model would be published after the withdrawal.
 *  - plus one millisecond: `expires_at` is TIMESTAMP(3), so a withdrawal's `LEAST(expires_at, now())` can be stored up to half a
 *    millisecond AFTER the moment it was made; a check right after it would still see the set live. Failing towards "ended".
 */
const SET_LIVE_NOW = Prisma.sql`(clock_timestamp() + interval '1 millisecond')`;

/** A consent of `userId` that covers product photos (the evidence service's rule, in SQL): not withdrawn, from a grant, the version. */
export const consentHolds = (userColumn: Prisma.Sql, requiredVersion: number): Prisma.Sql => Prisma.sql`EXISTS (
  SELECT 1 FROM user_consents c WHERE c.user_id = ${userColumn} AND c.type = 'OBJECT_CAPTURE' AND c.withdrawn_at IS NULL
    AND c.text_sha256 IS NOT NULL AND c.text_version >= ${requiredVersion}::int)`;

@Injectable()
export class PhotoModelAcceptStore {
  constructor(private readonly prisma: PrismaService) {}

  // ------------------------------------------------------------------------------------------------------------- accept

  /** Before the copy is written, in a statement of its own that commits: the intended raw key. Returns the row's id. */
  async beginCopy(input: { productId: string; runId: string; versionId: string; rawKey: string; acceptedById: string }): Promise<string> {
    const id = randomUUID();
    await this.prisma.$executeRaw`
      INSERT INTO photo_model_accepts (id, product_id, run_id, version_id, raw_key, accepted_by_id, state, created_at, updated_at)
      VALUES (${id}, ${input.productId}, ${input.runId}, ${input.versionId}, ${input.rawKey}, ${input.acceptedById}, 'COPYING', now(), now())`;
    return id;
  }

  /** In the accept's transaction, after the asset row: the asset, this asset's acceptance record, and the outbox flag. Throws unless the row was COPYING. */
  async complete(input: { id: string; assetId: string; acceptance: Record<string, unknown> }, db: PhotoModelDb): Promise<void> {
    if (hasScoreKey(input.acceptance)) throw new PhotoModelStoreError('SCORE_KEY', 'the acceptance holds a "score" key (plan rule 21)');
    const done = await db.$executeRaw`
      UPDATE photo_model_accepts SET asset_id = ${input.assetId}, asset_ref = ${input.assetId}, acceptance = ${JSON.stringify(input.acceptance)}::jsonb, state = 'ENQUEUE_PENDING',
        enqueue_after = now() + (${ACCEPT_BOUNDS.resendAfterSeconds}::int * interval '1 second'), updated_at = now()
      WHERE id = ${input.id} AND state = 'COPYING' AND asset_id IS NULL`;
    if (done !== 1) throw new PhotoModelStoreError('INPUT_INVALID', 'the accept row is not COPYING; the accept is rolled back');
  }

  /** The job was queued (by the accept, or by the sweep). */
  async markEnqueued(assetId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE photo_model_accepts SET state = 'ENQUEUED', enqueue_after = NULL, updated_at = now() WHERE asset_id = ${assetId} AND state = 'ENQUEUE_PENDING'`;
  }

  /** The accept was refused (before or in its transaction) or its enqueue failed for good. `filesDeleted`: the copy is known gone. */
  async abandon(id: string, filesDeleted: boolean): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE photo_model_accepts SET state = 'ABANDONED', enqueue_after = NULL, updated_at = now(),
        files_deleted_at = CASE WHEN ${filesDeleted} THEN COALESCE(files_deleted_at, now()) ELSE files_deleted_at END
      WHERE id = ${id}`;
  }

  // ------------------------------------------------------------------------------------------------------------- reads

  /** The accept that made this asset, or null (not a photo model, or made before any record). */
  async ofAsset(assetId: string, db: PhotoModelDb = this.prisma): Promise<PhotoModelAcceptRow | null> {
    const [row] = await db.$queryRaw<AcceptDbRow[]>`SELECT ${ACCEPT_COLUMNS} FROM photo_model_accepts p WHERE p.asset_id = ${assetId}`;
    return row ? rowOf(row) : null;
  }

  /**
   * Minor 2: the newest accept of a run that made an asset, with the asset's status (the vendor is told when it was turned
   * down by the pipeline or the team). Null when the run made none.
   */
  async newestOfRun(runId: string, db: PhotoModelDb = this.prisma): Promise<{ assetId: string; status: string } | null> {
    const [row] = await db.$queryRaw<{ asset_id: string; status: string }[]>`
      SELECT p.asset_id, a.status::text AS status FROM photo_model_accepts p JOIN assets_3d a ON a.id = p.asset_id
      WHERE p.run_id = ${runId} ORDER BY p.created_at DESC, p.id DESC LIMIT 1`;
    return row ? { assetId: row.asset_id, status: row.status } : null;
  }

  /**
   * M1, M3: what the admin's approve and retry must know of a photo-model asset, read in their transaction: the accept, whether
   * its version still names the asset (`linked`), the run (locked FOR UPDATE when asked), whether the run is live and its set
   * live, who uploaded the set, and whether anything ELSE of the run is on its way to or in review.
   */
  async decisionFacts(assetId: string, db: PhotoModelDb = this.prisma, lockRun = false): Promise<{
    acceptId: string; runId: string | null; evidenceId: string | null; linked: boolean; runLive: boolean; setLive: boolean;
    uploaderId: string | null; acceptedById: string | null; otherOnItsWay: boolean;
  } | null> {
    const [accept] = await db.$queryRaw<{ id: string; run_id: string | null; version_id: string | null; accepted_by_id: string | null }[]>`
      SELECT id, run_id, version_id, accepted_by_id FROM photo_model_accepts WHERE asset_id = ${assetId}`;
    if (!accept) return null;
    if (accept.run_id !== null && lockRun) await db.$queryRaw`SELECT id FROM photo_model_runs WHERE id = ${accept.run_id} FOR UPDATE`;
    const [facts] = await db.$queryRaw<{ evidence_id: string | null; linked: boolean; run_live: boolean; set_live: boolean; uploader_id: string | null; other: boolean }[]>`
      SELECT r.evidence_id,
        EXISTS (SELECT 1 FROM photo_model_versions v WHERE v.id = ${accept.version_id} AND v.asset_id = ${assetId}) AS linked,
        (r.status IN ${LIVE_RUN}) AS run_live,
        (e.id IS NOT NULL AND e.purged_at IS NULL AND e.expires_at > ${SET_LIVE_NOW}) AS set_live,
        e.uploaded_by_id AS uploader_id,
        EXISTS (SELECT 1 FROM photo_model_versions o JOIN assets_3d a ON a.id = o.asset_id
          WHERE o.run_id = r.id AND a.id <> ${assetId} AND a.status IN ${ASSET_ON_ITS_WAY}) AS other
      FROM photo_model_runs r LEFT JOIN capture_evidence e ON e.id = r.evidence_id
      WHERE r.id = ${accept.run_id}`;
    return {
      acceptId: accept.id, runId: accept.run_id, evidenceId: facts?.evidence_id ?? null, linked: facts?.linked === true, runLive: facts?.run_live === true,
      setLive: facts?.set_live === true, uploaderId: facts?.uploader_id ?? null, acceptedById: accept.accepted_by_id, otherOnItsWay: facts?.other === true,
    };
  }

  // ------------------------------------------------------------------------------------------------------------- sweep

  /** M2: assets still PENDING whose job was not confirmed queued in time: to re-send, with what the job needs. */
  async dueResends(limit: number): Promise<{ assetId: string; productId: string; rawKey: string; tries: number; width: number; depth: number; height: number }[]> {
    // An asset the worker has already taken is no longer PENDING: its row is confirmed here first.
    await this.prisma.$executeRaw`
      UPDATE photo_model_accepts p SET state = 'ENQUEUED', enqueue_after = NULL, updated_at = now()
      FROM assets_3d a WHERE a.id = p.asset_id AND p.state = 'ENQUEUE_PENDING' AND a.status <> 'PENDING'`;
    const rows = await this.prisma.$queryRaw<{ asset_id: string; product_id: string; raw_key: string; enqueue_tries: number; width: number; depth: number; height: number }[]>`
      SELECT p.asset_id, p.product_id, p.raw_key, p.enqueue_tries, pr.width, pr.depth, pr.height
      FROM photo_model_accepts p JOIN assets_3d a ON a.id = p.asset_id JOIN products pr ON pr.id = p.product_id
      WHERE p.state = 'ENQUEUE_PENDING' AND a.status = 'PENDING' AND p.enqueue_after <= now()
        AND p.enqueue_tries < ${ACCEPT_BOUNDS.maxResends}::int AND p.created_at > now() - (${ACCEPT_BOUNDS.abandonAfterSeconds}::int * interval '1 second')
      ORDER BY p.enqueue_after, p.id LIMIT ${limit}`;
    return rows.map((row) => ({ assetId: row.asset_id, productId: row.product_id, rawKey: row.raw_key, tries: row.enqueue_tries, width: row.width, depth: row.depth, height: row.height }));
  }

  /** A re-send was tried: counted, and the next one later (whether it reached the queue or not; the asset's status tells). */
  async noteResend(assetId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE photo_model_accepts SET enqueue_tries = enqueue_tries + 1, updated_at = now(),
        enqueue_after = now() + (${ACCEPT_BOUNDS.resendAfterSeconds}::int * interval '1 second')
      WHERE asset_id = ${assetId} AND state = 'ENQUEUE_PENDING'`;
  }

  /**
   * M2, the second bound: an asset still PENDING after its re-sends (or half an hour) is FAILED with a readable reason, and
   * its row ABANDONED; nothing of the run is then on its way, so the vendor may accept again. Returns the assets failed.
   */
  async abandonStuck(reason: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH stuck AS (
        SELECT p.id AS accept_id, p.asset_id FROM photo_model_accepts p JOIN assets_3d a ON a.id = p.asset_id
        WHERE p.state = 'ENQUEUE_PENDING' AND a.status = 'PENDING'
          AND (p.enqueue_tries >= ${ACCEPT_BOUNDS.maxResends}::int OR p.created_at <= now() - (${ACCEPT_BOUNDS.abandonAfterSeconds}::int * interval '1 second'))
        FOR UPDATE OF p SKIP LOCKED),
      failed AS (
        UPDATE assets_3d a SET status = 'FAILED', rejection_reason = ${reason}, updated_at = now()
        FROM stuck WHERE a.id = stuck.asset_id AND a.status = 'PENDING' RETURNING a.id),
      abandoned AS (
        UPDATE photo_model_accepts p SET state = 'ABANDONED', enqueue_after = NULL, updated_at = now() FROM stuck WHERE p.id = stuck.accept_id RETURNING p.id)
      SELECT id FROM failed`;
    return rows.map((row) => row.id);
  }

  /**
   * M3: models in ADMIN_REVIEW whose photos or consents are gone: the run's set is not live (withdrawn, consent withdrawn,
   * expired after 30 days, purged), or the uploader's or the accepting user's OBJECT_CAPTURE grant no longer covers product
   * photos. Only ADMIN_REVIEW: the worker's write of an asset has no status guard, so a model still in process-asset is
   * taken at a later pass (the approve refuses it meanwhile).
   */
  async consentGone(requiredVersion: number, limit: number): Promise<{ assetId: string; productId: string }[]> {
    const rows = await this.prisma.$queryRaw<{ asset_id: string; product_id: string }[]>`
      SELECT p.asset_id, p.product_id FROM photo_model_accepts p
        JOIN assets_3d a ON a.id = p.asset_id
        LEFT JOIN photo_model_runs r ON r.id = p.run_id
        LEFT JOIN capture_evidence e ON e.id = r.evidence_id
      WHERE a.status = 'ADMIN_REVIEW' AND a.tier = 'TIER3_PHOTO_MODEL' AND (
        e.id IS NULL OR e.purged_at IS NOT NULL OR e.expires_at <= ${SET_LIVE_NOW}
        OR e.uploaded_by_id IS NULL OR NOT ${consentHolds(Prisma.sql`e.uploaded_by_id`, requiredVersion)}
        OR p.accepted_by_id IS NULL OR NOT ${consentHolds(Prisma.sql`p.accepted_by_id`, requiredVersion)})
      ORDER BY a.updated_at, a.id LIMIT ${limit}`;
    return rows.map((row) => ({ assetId: row.asset_id, productId: row.product_id }));
  }

  /** M4: COPYING rows past the bound: their copies are orphans (a crash between the put and the commit). */
  async orphanCopies(limit: number): Promise<{ id: string; rawKey: string }[]> {
    const rows = await this.prisma.$queryRaw<{ id: string; raw_key: string }[]>`
      SELECT id, raw_key FROM photo_model_accepts
      WHERE state = 'COPYING' AND asset_id IS NULL AND created_at <= now() - (${ACCEPT_BOUNDS.orphanAfterSeconds}::int * interval '1 second')
      ORDER BY created_at, id LIMIT ${limit}`;
    return rows.map((row) => ({ id: row.id, rawKey: row.raw_key }));
  }

  /**
   * M4: accepts whose files are to be deleted, and are not yet: a refused accept whose copy may remain; an asset REJECTED;
   * an asset FAILED that no version names any more or whose run is no longer live (while it is linked to a live run an
   * admin may still retry it). Never a VALIDATED asset, never one on its way or in review. After the grace since the
   * asset's last change. And (db-check review, delete rules) every row whose product or asset row was deleted outright: its
   * files have nothing left that stands. The product's id comes from the raw key (`products/<id>/raw/…`), the asset's from
   * `asset_ref`, so both survive the deletes.
   */
  async filesToDelete(limit: number): Promise<{ id: string; productId: string; assetId: string | null; rawKey: string }[]> {
    const rows = await this.prisma.$queryRaw<{ id: string; product_id: string; asset_id: string | null; raw_key: string }[]>`
      SELECT p.id, split_part(p.raw_key, '/', 2) AS product_id, p.asset_ref AS asset_id, p.raw_key FROM photo_model_accepts p
        LEFT JOIN assets_3d a ON a.id = p.asset_id
        LEFT JOIN photo_model_runs r ON r.id = p.run_id
      WHERE p.files_deleted_at IS NULL AND (
        (p.state = 'ABANDONED' AND p.asset_ref IS NULL)
        OR (p.state <> 'COPYING' AND (p.product_id IS NULL OR p.asset_id IS NULL))
        OR (a.tier = 'TIER3_PHOTO_MODEL' AND a.updated_at <= now() - (${ACCEPT_BOUNDS.deleteGraceSeconds}::int * interval '1 second') AND (
          a.status = 'REJECTED'
          OR (a.status = 'FAILED' AND (r.id IS NULL OR r.status NOT IN ${LIVE_RUN}
            OR NOT EXISTS (SELECT 1 FROM photo_model_versions v WHERE v.id = p.version_id AND v.asset_id = a.id))))))
      ORDER BY p.updated_at, p.id LIMIT ${limit}`;
    return rows.map((row) => ({ id: row.id, productId: row.product_id, assetId: row.asset_id, rawKey: row.raw_key }));
  }

  /**
   * The files are gone: the row says so, and a rejected or failed asset no longer names them (no key, no URL), so nothing
   * points at deleted objects and a retry answers "the source is gone".
   */
  async markFilesDeleted(id: string, assetId: string | null): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE photo_model_accepts SET files_deleted_at = now(), updated_at = now() WHERE id = ${id}`;
      if (assetId !== null) {
        await tx.$executeRaw`
          UPDATE assets_3d SET raw_object_key = NULL, glb_object_key = NULL, glb_url = NULL, mobile_glb_url = NULL, usdz_url = NULL, updated_at = now()
          WHERE id = ${assetId} AND tier = 'TIER3_PHOTO_MODEL' AND status IN ('REJECTED', 'FAILED')`;
      }
    });
  }
}
