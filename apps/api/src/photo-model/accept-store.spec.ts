import { describe, expect, it } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { ACCEPT_BOUNDS, PhotoModelAcceptStore } from './accept-store';
import { PhotoModelStoreError, type PhotoModelDb } from './run-store';

/** Review of part 10: the accept rows' statements against a recording fake client (the real statements run in the db-check). */
type Call = { text: string; values: unknown[] };
function fake(respond: (call: Call) => unknown = () => undefined) {
  const calls: Call[] = [];
  const run = (kind: 'query' | 'execute') => async (first: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
    const query = Array.isArray(first) ? Prisma.sql(first as unknown as TemplateStringsArray, ...values) : (first as Prisma.Sql);
    const call = { text: query.text.replace(/\s+/g, ' ').trim(), values: query.values };
    calls.push(call);
    const answer = respond(call);
    return answer === undefined ? (kind === 'query' ? [] : 1) : answer;
  };
  const client = { $queryRaw: run('query'), $executeRaw: run('execute') };
  const prisma = { ...client, $transaction: async (work: (tx: typeof client) => unknown) => work(client) } as unknown as PrismaService;
  return { store: new PhotoModelAcceptStore(prisma), calls, tx: client as unknown as PhotoModelDb };
}

describe('OC-10a review: PhotoModelAcceptStore', () => {
  it('beginCopy records the intended key as COPYING before any asset exists; complete names the asset and the outbox flag only from COPYING', async () => {
    const f = fake();
    await f.store.beginCopy({ productId: 'p1', runId: 'r1', versionId: 'v1', rawKey: 'products/p1/raw/x-0123456789ab.glb', acceptedById: 'u1' });
    expect(f.calls[0]!.text).toContain("INSERT INTO photo_model_accepts");
    expect(f.calls[0]!.text).toContain("'COPYING'");
    await f.store.complete({ id: 'a', assetId: 'asset-1', acceptance: { schemaVersion: 1 } }, f.tx);
    expect(f.calls[1]!.text).toContain("state = 'ENQUEUE_PENDING'");
    expect(f.calls[1]!.text).toContain("WHERE id = $6 AND state = 'COPYING' AND asset_id IS NULL");
    expect(f.calls[1]!.text).toContain('asset_id = $1, asset_ref = $2');
    const stale = fake((call) => (call.text.startsWith('UPDATE photo_model_accepts SET asset_id') ? 0 : undefined));
    await expect(stale.store.complete({ id: 'a', assetId: 'x', acceptance: {} }, stale.tx)).rejects.toThrow(PhotoModelStoreError);
    const scored = fake();
    await expect(scored.store.complete({ id: 'a', assetId: 'x', acceptance: { fails: [{ score: 1 }] } }, scored.tx)).rejects.toThrow(/SCORE_KEY/);
    expect(scored.calls).toEqual([]);
  });

  it('decisionFacts: null for an asset no accept made; the run locked when asked; linked, live, set, uploader and anything else on its way', async () => {
    expect(await fake().store.decisionFacts('asset-1')).toBeNull();
    const f = fake((call) => {
      if (call.text.startsWith('SELECT id, run_id, version_id, accepted_by_id FROM photo_model_accepts')) return [{ id: 'a', run_id: 'r1', version_id: 'v1', accepted_by_id: 'u2' }];
      if (call.text.includes('AS linked')) return [{ evidence_id: 'e1', linked: true, run_live: true, set_live: false, uploader_id: 'u1', other: true }];
      return undefined;
    });
    expect(await f.store.decisionFacts('asset-1', f.tx, true)).toEqual({
      acceptId: 'a', runId: 'r1', evidenceId: 'e1', linked: true, runLive: true, setLive: false, uploaderId: 'u1', acceptedById: 'u2', otherOnItsWay: true,
      // Review of 82ad7418 (m2): without the required version the grants are not asked, and read as not holding.
      consentsHold: false,
    });
    expect(f.calls[1]!.text).toBe('SELECT id FROM photo_model_runs WHERE id = $1 FOR UPDATE');
    // Read again under the consent locks: the set's liveness by the clock, not by the transaction's start.
    expect(f.calls[2]!.text).toContain("e.expires_at > (clock_timestamp() + interval '1 millisecond')) AS set_live");
    expect(f.calls[2]!.text).toContain("a.status IN ('PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW')");
    expect(f.calls[2]!.text).toContain('v.asset_id = $');
    expect(f.calls[2]!.text).toContain('false AS consents');
  });

  it('review of 82ad7418 (m2): decisionFacts with the required version asks both grants (the uploader\'s and the accepting user\'s) in the same read', async () => {
    const f = fake((call) => {
      if (call.text.startsWith('SELECT id, run_id, version_id, accepted_by_id FROM photo_model_accepts')) return [{ id: 'a', run_id: 'r1', version_id: 'v1', accepted_by_id: 'u2' }];
      if (call.text.includes('AS linked')) return [{ evidence_id: 'e1', linked: true, run_live: true, set_live: true, uploader_id: 'u1', other: false, consents: true }];
      return undefined;
    });
    expect((await f.store.decisionFacts('asset-1', f.tx, false, 2))?.consentsHold).toBe(true);
    const text = f.calls[1]!.text;
    expect(text.match(/c\.type = 'OBJECT_CAPTURE' AND c\.withdrawn_at IS NULL AND c\.text_sha256 IS NOT NULL AND c\.text_version >= \$\d+::int/g)).toHaveLength(2);
    expect(text).toContain('c.user_id = e.uploaded_by_id');
    expect(f.calls[1]!.values).toEqual(expect.arrayContaining(['u2', 2]));
  });

  it('review of 82ad7418 (M-A, M-B): a failed accept\'s row is claimed only while COPYING; a committed row is reported, never taken; abandon on enqueue failure only for a FAILED asset', async () => {
    const claimed = fake((call) => (call.text.startsWith('UPDATE photo_model_accepts SET state = \'ABANDONED\'') ? [{ id: 'a' }] : undefined));
    expect(await claimed.store.abandonIfCopying('a')).toBe('CLAIMED');
    expect(claimed.calls[0]!.text).toContain("WHERE id = $1 AND state = 'COPYING' AND asset_id IS NULL AND asset_ref IS NULL RETURNING id");
    const committed = fake((call) => (call.text.startsWith('SELECT state, asset_ref') ? [{ state: 'ENQUEUE_PENDING', asset_ref: 'asset-1' }] : undefined));
    expect(await committed.store.abandonIfCopying('a')).toBe('COMMITTED');
    const swept = fake((call) => (call.text.startsWith('SELECT state, asset_ref') ? [{ state: 'ABANDONED', asset_ref: null }] : undefined));
    expect(await swept.store.abandonIfCopying('a')).toBe('ABANDONED');
    // An ABANDONED row that has an asset (its enqueue failed) is the asset's: not ours to delete.
    const failedAsset = fake((call) => (call.text.startsWith('SELECT state, asset_ref') ? [{ state: 'ABANDONED', asset_ref: 'asset-1' }] : undefined));
    expect(await failedAsset.store.abandonIfCopying('a')).toBe('COMMITTED');
    await expect(fake().store.abandonIfCopying('a')).rejects.toThrow(PhotoModelStoreError);

    const f = fake();
    await f.store.abandonIfAssetFailed('a');
    expect(f.calls[0]!.text).toContain("WHERE p.id = $1 AND p.state = 'ENQUEUE_PENDING' AND EXISTS (SELECT 1 FROM assets_3d a WHERE a.id = p.asset_id AND a.status = 'FAILED')");
    await f.store.markCopyDeleted('a');
    expect(f.calls[1]!.text).toContain("WHERE id = $1 AND state = 'ABANDONED' AND asset_ref IS NULL");
    await f.store.claimOrphanCopies(5);
    expect(f.calls[2]!.text).toContain('FOR UPDATE SKIP LOCKED');
    expect(f.calls[2]!.text).toContain("UPDATE photo_model_accepts p SET state = 'ABANDONED'");
    expect(f.calls[2]!.text).toContain("WHERE p.id = orphan.id AND p.state = 'COPYING' AND p.asset_id IS NULL RETURNING p.id, p.raw_key");
  });

  it('M3 consentGone: only ADMIN_REVIEW models of the tier; the set not live, or the uploader\'s or the accepter\'s grant not holding at the required version', async () => {
    const f = fake();
    await f.store.consentGone(2, 10);
    const text = f.calls[0]!.text;
    expect(text).toContain("WHERE a.status = 'ADMIN_REVIEW' AND a.tier = 'TIER3_PHOTO_MODEL'");
    // db-check of the review: the clock now (not the transaction's start) and a millisecond's margin for the rounded expiry.
    expect(text).toContain("e.id IS NULL OR e.purged_at IS NOT NULL OR e.expires_at <= (clock_timestamp() + interval '1 millisecond')");
    expect(text.match(/c\.type = 'OBJECT_CAPTURE' AND c\.withdrawn_at IS NULL AND c\.text_sha256 IS NOT NULL AND c\.text_version >= \$\d+::int/g)).toHaveLength(2);
    expect(f.calls[0]!.values).toContain(2);
  });

  it('M2 the outbox: a taken asset is confirmed first; re-sends only for PENDING assets within the bounds; the stuck ones failed and abandoned together', async () => {
    const f = fake();
    await f.store.dueResends(10);
    expect(f.calls[0]!.text).toContain("SET state = 'ENQUEUED'");
    expect(f.calls[0]!.text).toContain("a.status <> 'PENDING'");
    expect(f.calls[1]!.text).toContain("p.state = 'ENQUEUE_PENDING' AND a.status = 'PENDING' AND p.enqueue_after <= now()");
    expect(f.calls[1]!.values).toEqual(expect.arrayContaining([ACCEPT_BOUNDS.maxResends, ACCEPT_BOUNDS.abandonAfterSeconds]));
    await f.store.abandonStuck('reason');
    expect(f.calls[2]!.text).toContain("UPDATE assets_3d a SET status = 'FAILED'");
    expect(f.calls[2]!.text).toContain("a.status = 'PENDING' RETURNING");
    expect(f.calls[2]!.text).toContain("SET state = 'ABANDONED'");
    // After f4e04259: both bounds count from the start of the current wait, not from the accept; the re-send uses its job id.
    expect(f.calls[1]!.text).toContain("p.enqueue_since > now() - ($");
    expect(f.calls[1]!.text).toContain('p.job_id');
    expect(f.calls[2]!.text).toContain("p.enqueue_since <= now() - ($");
    expect(`${f.calls[1]!.text} ${f.calls[2]!.text}`).not.toContain('created_at');
  });

  it('after f4e04259: complete records the accept\'s job id and the wait\'s start; an admin retry makes the row wait for the retry\'s job; a failed put-back is not needed for that', async () => {
    const f = fake();
    await f.store.complete({ id: 'a', assetId: 'asset-1', acceptance: {} }, f.tx);
    expect(f.calls[0]!.text).toContain('enqueue_since = now(), job_id = $');
    expect(f.calls[0]!.values).toContain('asset-asset-1');
    await f.store.requeueForRetry('asset-1', 'asset-asset-1-retry-5', f.tx);
    const requeue = f.calls[1]!;
    expect(requeue.text).toContain("SET state = 'ENQUEUE_PENDING', job_id = $1, enqueue_since = now(), enqueue_tries = 0");
    expect(requeue.text).toContain("WHERE asset_id = $3 AND state <> 'COPYING' AND files_deleted_at IS NULL");
    expect(requeue.values).toEqual(['asset-asset-1-retry-5', ACCEPT_BOUNDS.resendAfterSeconds, 'asset-1']);
    const none = fake((call) => (call.text.startsWith('UPDATE photo_model_accepts SET state = \'ENQUEUE_PENDING\'') ? 0 : undefined));
    await expect(none.store.requeueForRetry('asset-1', 'j', none.tx)).rejects.toThrow(PhotoModelStoreError);
    await f.store.retryNotQueued('asset-1', f.tx);
    expect(f.calls[2]!.text).toContain("SET state = 'ABANDONED'");
    expect(f.calls[2]!.text).toContain("p.state = 'ENQUEUE_PENDING' AND EXISTS (SELECT 1 FROM assets_3d a WHERE a.id = p.asset_id AND a.status = 'FAILED')");
  });

  it('M4 filesToDelete: refused accepts, REJECTED assets, FAILED assets only once unlinked or their run is not live; never VALIDATED or on its way; after the grace', async () => {
    const f = fake();
    await f.store.filesToDelete(10);
    const text = f.calls[0]!.text;
    expect(text).toContain("(p.state = 'ABANDONED' AND p.asset_ref IS NULL)");
    // A row whose product or asset row was deleted outright: its files go too, found by the raw key and `asset_ref`.
    // Review of 82ad7418 (m6): after the grace since the row changed (the trigger stamps the product's or asset's delete).
    expect(text).toMatch(/\(p\.state <> 'COPYING' AND \(p\.product_id IS NULL OR p\.asset_id IS NULL\) AND p\.updated_at <= now\(\) - \(\$\d+::int \* interval '1 second'\)\)/);
    expect(text).toContain("split_part(p.raw_key, '/', 2) AS product_id, p.asset_ref AS asset_id");
    expect(text).toContain("a.status = 'REJECTED'");
    expect(text).toContain("a.status = 'FAILED' AND (r.id IS NULL OR r.status NOT IN");
    expect(text).toContain('NOT EXISTS (SELECT 1 FROM photo_model_versions v WHERE v.id = p.version_id AND v.asset_id = a.id)');
    expect(text).not.toMatch(/VALIDATED|ADMIN_REVIEW/);
    expect(f.calls[0]!.values).toContain(ACCEPT_BOUNDS.deleteGraceSeconds);
    // Review of 82ad7418 (m7): claimed in the same statement; a row claimed within the claim time is not offered again.
    expect(text).toContain('FOR UPDATE OF p SKIP LOCKED) UPDATE photo_model_accepts p SET updated_at = now() FROM due WHERE p.id = due.id AND p.files_deleted_at IS NULL RETURNING');
    expect(text).toMatch(/p\.files_deleted_at IS NULL AND p\.updated_at <= now\(\) - \(\$\d+::int \* interval '1 second'\)/);
    expect(f.calls[0]!.values).toContain(ACCEPT_BOUNDS.deleteClaimSeconds);
    await f.store.markFilesDeleted('r1', 'asset-1');
    expect(f.calls[2]!.text).toContain('SET raw_object_key = NULL, glb_object_key = NULL, glb_url = NULL, mobile_glb_url = NULL, usdz_url = NULL');
    expect(f.calls[2]!.text).toContain("status IN ('REJECTED', 'FAILED')");
  });
});
