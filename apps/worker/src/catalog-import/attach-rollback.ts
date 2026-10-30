/**
 * CV2-05v-6c kill switch and rollback of the wave-2 attach (spec 9.6, architect finding A3).
 *
 * - `deactivate | reactivate` reuse `changeStatus` on `FAMILY_ATTACH` batches: only the siblings of the batch change status (the bound
 *   products are the products of the batch's model rows), never the anchors, the family or the member rows.
 * - `rollbackAttach` is one transaction per batch under the importer advisory lock. Ownership comes from persisted batch rows only
 *   (`catalog_source_models.batch_id`, `catalog_source_families.batch_id`), never from names or id guesses.
 * - The wave-level switch (`attachKillSwitch` without a batch id) walks every non-`ROLLED_BACK` `FAMILY_ATTACH` batch of one families
 *   file (`selection_sha256`), newest first, one transaction each; `wave` restricts it to one sub-wave.
 */
import type pg from 'pg';
import { transaction } from './apply.js';
import {
  clearAttachHalt,
  haltAttach,
  HALT_PREFIX,
  HALT_SCOPES,
  type HaltScope,
} from './attach-latch.js';
import {
  ATTACH_BATCH_KINDS,
  batch,
  changeStatus,
  childReferenced,
  loadReferences,
  referenced,
  scenesReferencing,
  type BatchMutation,
} from './rollback.js';

export interface AttachRollbackResult {
  removed: string[];
  retained: string[];
  /** Families deleted because they no longer have a member other than their anchor and the creating batch is done with them. */
  familiesRemoved: string[];
  noop: boolean;
}

export async function rollbackAttach(
  client: pg.Client,
  input: BatchMutation,
): Promise<AttachRollbackResult> {
  return transaction(client, input.target, async () => {
    const b = await batch(client, input, ATTACH_BATCH_KINDS);
    if (b.status === 'ROLLED_BACK')
      return { removed: [], retained: [], familiesRemoved: [], noop: true };
    const refs = await loadReferences(client);
    const models = await client.query(
      'SELECT id,product_id FROM catalog_source_models WHERE batch_id=$1 ORDER BY product_id',
      [b.id],
    );
    const ids: string[] = models.rows.map((r) => r.product_id);
    const modelOf = new Map<string, string>(models.rows.map((r) => [r.product_id, r.id]));
    // Lock the siblings (and remember their content versions: retained ones are set INACTIVE without a content edit).
    const locked = await client.query(
      'SELECT id,content_version,content_updated_at FROM products WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE',
      [ids],
    );
    // Families this batch's siblings are members of (decided BEFORE the memberships go).
    const touched = (
      await client.query(
        'SELECT DISTINCT family_id FROM product_family_members WHERE product_id=ANY($1::text[]) ORDER BY family_id',
        [ids],
      )
    ).rows.map((r) => r.family_id as string);
    // 2. The memberships of every sibling this batch created go first, the ones that stay standalone included: a retained sibling
    //    is no family member any more (and is made INACTIVE below), so it can never show up as a duplicate card.
    await client.query('DELETE FROM product_family_members WHERE product_id=ANY($1::text[])', [
      ids,
    ]);
    // 3. Anything else that references a sibling keeps it (the full FK scan; provenance, assets, images and memberships are ours).
    const inScenes = await scenesReferencing(client, ids);
    const removed: string[] = [];
    const retained: string[] = [];
    for (const id of ids) {
      if (
        inScenes.has(id) ||
        (await referenced(client, refs, 'products', id, [
          'catalog_source_models',
          'catalog_source_families',
          'assets_3d',
          'product_images',
          'product_family_members',
        ])) ||
        (await childReferenced(client, refs, 'assets_3d', id)) ||
        (await childReferenced(client, refs, 'product_images', id))
      ) {
        retained.push(id);
        continue;
      }
      await client.query('DELETE FROM catalog_source_images WHERE source_model_id=$1', [
        modelOf.get(id),
      ]);
      await client.query('DELETE FROM catalog_source_models WHERE id=$1', [modelOf.get(id)]);
      await client.query('DELETE FROM product_images WHERE product_id=$1', [id]);
      await client.query('DELETE FROM assets_3d WHERE product_id=$1', [id]);
      await client.query('DELETE FROM products WHERE id=$1', [id]);
      removed.push(id);
    }
    // A3: every retained sibling is INACTIVE in this very transaction (status is not a content edit: the version columns are restored
    // exactly as `changeStatus` does), so a rollback never leaves a standalone ACTIVE card and never relies on a prior `deactivate`.
    if (retained.length) {
      const before = locked.rows.filter((r) => retained.includes(r.id));
      const flipped = await client.query(
        "UPDATE products SET status='INACTIVE' WHERE id=ANY($1::text[]) AND status='ACTIVE' AND deleted_at IS NULL RETURNING id",
        [retained],
      );
      const changed = new Set<string>(flipped.rows.map((r) => r.id));
      for (const row of before)
        if (changed.has(row.id))
          await client.query(
            'UPDATE products SET content_version=$2,content_updated_at=$3 WHERE id=$1',
            [row.id, row.content_version, row.content_updated_at],
          );
    }
    // 4. A family this importer created and that has no member besides its anchor left is removed with its provenance row, but only when
    //    the creating batch is this one or already rolled back; a family of an otherwise active batch is never deleted because members
    //    became invisible, and a family without a `catalog_source_families` row (not ours) is never touched.
    const familiesRemoved: string[] = [];
    for (const familyId of touched) {
      const owner = (
        await client.query(
          'SELECT f.id,f.batch_id,f.anchor_product_id,ob.status FROM catalog_source_families f JOIN catalog_import_batches ob ON ob.id=f.batch_id WHERE f.family_id=$1 FOR UPDATE OF f',
          [familyId],
        )
      ).rows[0];
      if (!owner || (owner.batch_id !== b.id && owner.status !== 'ROLLED_BACK')) continue;
      const others = await client.query(
        'SELECT 1 FROM product_family_members WHERE family_id=$1 AND product_id<>$2 LIMIT 1',
        [familyId, owner.anchor_product_id],
      );
      if (others.rowCount) continue;
      await client.query('DELETE FROM catalog_source_families WHERE id=$1', [owner.id]);
      await client.query('DELETE FROM product_family_members WHERE family_id=$1', [familyId]);
      await client.query('DELETE FROM product_families WHERE id=$1', [familyId]);
      familiesRemoved.push(familyId);
    }
    const empty = await client.query(
      'SELECT f.id FROM product_families f WHERE f.id=ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM product_family_members m WHERE m.family_id=f.id)',
      [touched],
    );
    if (empty.rowCount) throw new Error('attach_rollback_zero_member_family');
    // 5. The batch row is kept. ROLLED_BACK only when nothing is retained (a repeat retries the retained ones); the outcome is recorded.
    const outcome = JSON.stringify({ rollback: { removed, retained, familiesRemoved } });
    if (retained.length)
      await client.query(
        'UPDATE catalog_import_batches SET counts = counts || $2::jsonb WHERE id=$1',
        [b.id, outcome],
      );
    else
      await client.query(
        "UPDATE catalog_import_batches SET status='ROLLED_BACK',rolled_back_at=now(),counts = counts || $2::jsonb WHERE id=$1",
        [b.id, outcome],
      );
    return { removed, retained, familiesRemoved, noop: false };
  });
}

export type AttachSwitchMode = 'deactivate' | 'reactivate' | 'rollback';
export interface AttachSwitchInput {
  target: BatchMutation['target'];
  yes: boolean;
  /** With `batchId`: that batch's `plan_sha256`; without: the families file's sha256 (`selection_sha256`). */
  planSha256: string;
  batchId?: string;
  wave?: 'seeded' | 'new';
  /** Called as each batch completes, so a failure on batch k still leaves a record of batches 1..k-1. */
  onBatch?: (batch: AttachSwitchBatch) => void;
}
export interface AttachSwitchBatch {
  batchId: string;
  wave: string | null;
  result: Record<string, unknown>;
}
export interface AttachSwitchResult {
  batches: AttachSwitchBatch[];
  /** Latch scopes this call set (deactivate, rollback) or removed (reactivate), and those that still stop `apply`. */
  halted: HaltScope[];
  cleared: HaltScope[];
  stillHalted: HaltScope[];
}

/** The batches the wave-level switch walks: not rolled back, one families file, optionally one sub-wave, newest first. */
export async function attachBatchesOf(
  client: pg.Client,
  familiesSha256: string,
  wave?: 'seeded' | 'new',
  options: { includeRolledBack?: boolean } = {},
) {
  const rows = await client.query(
    "SELECT id,plan_sha256,counts->>'wave' AS wave FROM catalog_import_batches WHERE kind='FAMILY_ATTACH' AND selection_sha256=$1 AND ($3::boolean OR status<>'ROLLED_BACK') AND ($2::text IS NULL OR counts->>'wave'=$2) ORDER BY created_at DESC,id DESC",
    [familiesSha256, wave ?? null, options.includeRolledBack ?? false],
  );
  return rows.rows.map((r) => ({
    id: r.id as string,
    planSha256: r.plan_sha256 as string,
    wave: (r.wave as string | null) ?? null,
  }));
}

/**
 * `deactivate | reactivate | rollback --kind attach`. With a batch id it acts on that one chunk (the digest is the batch's); without
 * one it is the wave-level kill switch over every matching batch (the digest is the families file's). Idempotent.
 *
 * R1: a digest that matches no batch at all, or (deactivate, reactivate) one with nothing left to walk, is `no_matching_batches`
 * (exit 2), never a silent success. R2: deactivate and rollback also set the latch (`attach-latch.ts`) BEFORE they walk; reactivate
 * removes it after the walk.
 */
export async function attachKillSwitch(
  client: pg.Client,
  mode: AttachSwitchMode,
  input: AttachSwitchInput,
): Promise<AttachSwitchResult> {
  if (!input.yes || !/^[a-f0-9]{64}$/.test(input.planSha256))
    throw new Error('mutation_ack_required');
  if (input.batchId && input.wave) throw new Error('invalid_arguments');
  const run = async (batchId: string, planSha256: string): Promise<Record<string, unknown>> => {
    const mutation: BatchMutation = { batchId, planSha256, yes: true, target: input.target };
    if (mode === 'rollback') return { ...(await rollbackAttach(client, mutation)) };
    try {
      return {
        ...(await changeStatus(
          client,
          mutation,
          mode === 'deactivate' ? 'DEACTIVATE' : 'REACTIVATE',
          ATTACH_BATCH_KINDS,
        )),
      };
    } catch (error) {
      // A batch without any model row (everything removed) has no kill switch to turn; the wave walk skips it.
      if (!input.batchId && error instanceof Error && error.message === 'batch_rolled_back')
        return { skipped: 'batch_rolled_back' };
      throw error;
    }
  };
  // Which families file and which latch scope this call is about.
  let sha = input.planSha256;
  let scope: HaltScope = input.wave ?? 'all';
  if (input.batchId) {
    const row = (
      await client.query(
        "SELECT selection_sha256,plan_sha256,counts->>'wave' AS wave FROM catalog_import_batches WHERE id=$1 AND kind='FAMILY_ATTACH'",
        [input.batchId],
      )
    ).rows[0];
    if (!row || row.plan_sha256 !== input.planSha256) throw new Error('batch_mismatch');
    sha = row.selection_sha256;
    scope = row.wave === 'seeded' || row.wave === 'new' ? row.wave : 'all';
  } else if (!(await attachBatchesOf(client, sha, input.wave, { includeRolledBack: true })).length)
    throw new Error('no_matching_batches');
  const out: AttachSwitchResult = { batches: [], halted: [], cleared: [], stillHalted: [] };
  if (mode !== 'reactivate') {
    await haltAttach(client, input.target, sha, scope, mode);
    out.halted = [scope];
  }
  const record = (b: AttachSwitchBatch) => {
    out.batches.push(b);
    input.onBatch?.(b);
  };
  if (input.batchId)
    record({
      batchId: input.batchId,
      wave: scope === 'all' ? null : scope,
      result: await run(input.batchId, input.planSha256),
    });
  else
    for (const row of await attachBatchesOf(client, sha, input.wave))
      record({ batchId: row.id, wave: row.wave, result: await run(row.id, row.planSha256) });
  if (mode === 'reactivate') {
    out.cleared = await clearAttachHalt(
      client,
      input.target,
      sha,
      input.batchId || input.wave ? [scope] : [...HALT_SCOPES],
    );
    const prefix = `${HALT_PREFIX}${sha}.`;
    out.stillHalted = (
      await client.query('SELECT key FROM system_settings WHERE key LIKE $1', [`${prefix}%`])
    ).rows.map((r) => String(r.key).slice(prefix.length) as HaltScope);
  }
  // R1: nothing walked and (for reactivate) nothing cleared either: the operator typed a digest or wave that does nothing.
  if (!out.batches.length && mode !== 'rollback' && !out.cleared.length)
    throw new Error('no_matching_batches');
  return out;
}
