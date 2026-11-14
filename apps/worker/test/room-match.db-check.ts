import { embedderKey, MATCHER_EMBEDDING, MATCHER_VERSION, roomMatchJobId } from '@keyif/jobs';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { claimRun, ensureRun, failRun, finishWithProposal, getDetectionSummary, getRoom, getRun, listApprovedConfigs, listCrops, reopenRun, stuckRuns, supersedeOlder } from '../src/room-match/db.js';
import { runMatch, type RunMatch } from '../src/room-match/engine.js';
import { makeCatalogueReader } from '../src/room-match/catalogue.js';
import { backfill, countPending, embeddingSourceOfImage, insertVector, pendingImages, SIGLIP2_BASE_MODEL } from '../src/room-match/vectors.js';
import { processMatchJob, readAutoThresholds } from '../src/room-match/run.js';
import { rerunAfterVersionBump, sweepStuckRuns } from '../src/room-match/sweep.js';

/** Runs only through test/run-room-match.cjs (it pins the isolated e2e database). */
if (process.env.KEYIF_ROOM_MATCH_DB_CHECK !== '1') throw new Error('run this through test/run-room-match.cjs');

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const userId = randomUUID();
const document = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], ceilingHeight: 2.6 });
const log = { info: vi.fn(), warn: vi.fn() };
const rooms: string[] = [];

async function newRoom(opts: { source?: string } = {}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO rooms (id, user_id, name, source, floor_polygon, ceiling_height, document, updated_at) VALUES ($1, $2, 'db-check', $3::"RoomSource", '[]', 2.6, $4::jsonb, now())`,
    [id, userId, opts.source ?? 'CAPTURE', JSON.stringify(document)],
  );
  rooms.push(id);
  return id;
}
const key = async (roomId: string, over: Record<string, string> = {}) => ({
  id: randomUUID(), roomId, userId, pass: 'SIZE' as const, docHash: (await getRoom(pool, roomId))!.doc_hash, cropHash: 'none', version: MATCHER_VERSION, ...over,
});
const status = async (id: string) => (await getRun(pool, id))!.status;
const ok: RunMatch = async () => ({ kind: 'proposal', proposal: { version: 1, entries: [] }, counts: { objects: 0 }, params: {} });
const deps = (runMatch: RunMatch) => ({ db: pool, runMatch, ctx: { crops: undefined, catalogue: makeCatalogueReader(pool, { model: SIGLIP2_BASE_MODEL, revision: 'check' }) }, log });

beforeAll(async () => {
  const db = (await pool.query('SELECT current_database() AS db')).rows[0].db as string;
  if (!db.endsWith('_e2e')) throw new Error(`refusing: ${db} is not an e2e database`);
  await pool.query(`INSERT INTO users (id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'END_USER', 'db-check', now())`, [userId, `${userId}@room-match.test`]);
});
afterAll(async () => {
  await pool.query('DELETE FROM users WHERE id = $1', [userId]); // rooms and runs cascade
  await pool.end();
});

describe('room-match SQL against the real schema', () => {
  it('ensureRun is idempotent on the run identity; claim, finish and the 256 KB / READY CHECKs hold', async () => {
    const roomId = await newRoom();
    const a = await ensureRun(pool, await key(roomId));
    const b = await ensureRun(pool, await key(roomId));
    expect(b.id).toBe(a.id);
    expect(a.status).toBe('QUEUED');
    expect(await claimRun(pool, a.id)).toBe(true);
    expect(await claimRun(pool, a.id)).toBe(true); // RUNNING may be claimed again (a retry)
    expect(await finishWithProposal(pool, a.id, { status: 'READY', proposal: { version: 1, entries: [] }, counts: { objects: 0 }, params: { t: 0.6 }, catalogueVersion: 'cat-1' })).toBe(true);
    expect(await getRun(pool, a.id)).toMatchObject({ status: 'READY' });
    expect(await claimRun(pool, a.id)).toBe(false); // final
    expect(await failRun(pool, a.id, 'STUCK')).toBe(false);
    const row = (await pool.query('SELECT proposal, counts, params, catalogue_version, finished_at, error_code FROM room_match_runs WHERE id = $1', [a.id])).rows[0];
    expect(row).toMatchObject({ proposal: { version: 1, entries: [] }, counts: { objects: 0 }, params: { t: 0.6 }, catalogue_version: 'cat-1', error_code: null });
    expect(row.finished_at).toBeInstanceOf(Date);
    const c = await ensureRun(pool, await key(roomId, { pass: 'PHOTO', cropHash: 'c1' }));
    await claimRun(pool, c.id);
    await expect(finishWithProposal(pool, c.id, { status: 'READY', proposal: { blob: 'x'.repeat(262_200) }, counts: {}, params: {}, catalogueVersion: null })).rejects.toThrow(/proposal_size/);
  });
  it('supersedeOlder replaces older READY/PARTIAL runs of the room and nothing created later', async () => {
    const roomId = await newRoom();
    const oldRun = await ensureRun(pool, await key(roomId, { docHash: 'd1' }));
    await claimRun(pool, oldRun.id);
    await finishWithProposal(pool, oldRun.id, { status: 'PARTIAL', proposal: {}, counts: {}, params: {}, catalogueVersion: null });
    await new Promise((r) => setTimeout(r, 15));
    const newRun = await ensureRun(pool, await key(roomId, { docHash: 'd2' }));
    await claimRun(pool, newRun.id);
    await finishWithProposal(pool, newRun.id, { status: 'READY', proposal: {}, counts: {}, params: {}, catalogueVersion: null });
    expect(await supersedeOlder(pool, roomId, newRun.id)).toBe(1);
    expect(await status(oldRun.id)).toBe('SUPERSEDED');
    expect(await status(newRun.id)).toBe('READY');
    expect(await supersedeOlder(pool, roomId, oldRun.id)).toBe(0); // an older run never supersedes a newer one
    expect(await status(newRun.id)).toBe('READY');
  });
  it('the doc hash is Postgres md5(document::text), the value the API wrote, and crops list is empty without rows', async () => {
    const roomId = await newRoom();
    expect((await getRoom(pool, roomId))!.doc_hash).toBe((await pool.query('SELECT md5(document::text) h FROM rooms WHERE id = $1', [roomId])).rows[0].h);
    expect(await listCrops(pool, roomId)).toEqual([]);
  });

  it('M9-4 P3: the detection summary is its own query (NULL by default, the stored jsonb back), not part of getRoom, and the 16 KB CHECK refuses a larger value', async () => {
    const roomId = await newRoom();
    expect(await getDetectionSummary(pool, roomId)).toBeNull();
    expect(Object.keys((await getRoom(pool, roomId))!)).not.toContain('detection_summary');
    const summary = { version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', count: 1, approx: false, items: [{ id: randomUUID(), size: [0.4, 0.4] }] }] };
    await pool.query('UPDATE rooms SET detection_summary = $2::jsonb WHERE id = $1', [roomId, JSON.stringify(summary)]);
    expect(await getDetectionSummary(pool, roomId)).toEqual(summary);
    await expect(pool.query('UPDATE rooms SET detection_summary = $2::jsonb WHERE id = $1', [roomId, JSON.stringify({ pad: 'x'.repeat(17_000) })])).rejects.toThrow();
  });
});

describe('processMatchJob and the sweep against the real schema', () => {
  it('the real engine ends a run on an empty room READY with a proposal; a duplicate is skipped; a changed document supersedes', async () => {
    const roomId = await newRoom();
    const run = await ensureRun(pool, await key(roomId));
    const job = { type: 'match-room' as const, roomId, pass: 'SIZE' as const, runId: run.id };
    expect(await processMatchJob(job, deps(runMatch))).toBe('READY');
    const done = (await pool.query('SELECT status, error_code, proposal, params, catalogue_version FROM room_match_runs WHERE id = $1', [run.id])).rows[0];
    expect(done).toMatchObject({ status: 'READY', error_code: null, proposal: { version: 1, pass: 'SIZE', entries: [] }, params: { rankBy: 'raw', tAuto: null } });
    expect(done.catalogue_version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(await processMatchJob(job, deps(ok))).toBe('SKIPPED'); // a duplicate job for a final run

    const run2 = await ensureRun(pool, await key(roomId, { docHash: 'e'.repeat(32) })); // a run for a document that is no longer the room's
    expect(await processMatchJob({ ...job, runId: run2.id }, deps(ok))).toBe('SUPERSEDED');

    const room2 = await newRoom();
    const run3 = await ensureRun(pool, await key(room2));
    expect(await processMatchJob({ type: 'match-room', roomId: room2, pass: 'SIZE', runId: run3.id }, deps(ok))).toBe('READY');
    await pool.query(`UPDATE rooms SET deleted_at = now() WHERE id = $1`, [room2]);
    const run4 = await ensureRun(pool, await key(room2, { docHash: 'f'.repeat(32) }));
    expect(await processMatchJob({ type: 'match-room', roomId: room2, pass: 'SIZE', runId: run4.id }, deps(ok))).toBe('FAILED');
    expect((await getRun(pool, run4.id))!.status).toBe('FAILED');
  });
  it('the sweep opens stuck runs again, ends exhausted ones STUCK, and leaves fresh runs alone', async () => {
    // The e2e database is shared with the API's e2e runs, which leave old QUEUED rows of this version behind: the sweep takes the oldest 50, so clear them first.
    await pool.query("DELETE FROM room_match_runs WHERE status IN ('QUEUED', 'RUNNING') AND user_id <> $1", [userId]);
    const roomId = await newRoom();
    const stuck = await ensureRun(pool, await key(roomId, { docHash: 's1' }));
    const exhausted = await ensureRun(pool, await key(roomId, { docHash: 's2' }));
    const fresh = await ensureRun(pool, await key(roomId, { docHash: 's3' }));
    await pool.query(`UPDATE room_match_runs SET status = 'RUNNING', updated_at = now() - interval '20 minutes' WHERE id = $1`, [stuck.id]);
    await pool.query(`UPDATE room_match_runs SET updated_at = now() - interval '20 minutes', attempts = 3 WHERE id = $1`, [exhausted.id]);
    expect((await stuckRuns(pool, MATCHER_VERSION, 15 * 60_000)).map((r) => r.id)).toEqual(expect.arrayContaining([stuck.id, exhausted.id]));
    const queue = { getJob: vi.fn(async () => undefined), add: vi.fn(async () => ({})) };
    await sweepStuckRuns(pool, queue as never);
    const stuckJobId = roomMatchJobId({ roomId, pass: 'SIZE', docHash: 's1', cropHash: 'none' });
    expect(queue.add).toHaveBeenCalledWith('match-room', { type: 'match-room', roomId, pass: 'SIZE', runId: stuck.id }, expect.objectContaining({ jobId: stuckJobId }));
    expect((await pool.query('SELECT status, attempts FROM room_match_runs WHERE id = $1', [stuck.id])).rows[0]).toEqual({ status: 'QUEUED', attempts: 1 });
    expect((await pool.query('SELECT status, error_code FROM room_match_runs WHERE id = $1', [exhausted.id])).rows[0]).toEqual({ status: 'FAILED', error_code: 'STUCK' });
    expect(await status(fresh.id)).toBe('QUEUED');
    expect(await reopenRun(pool, exhausted.id)).toBe(false); // FAILED stays failed
  });
});

describe('BullMQ counts against the real Redis (the re-run back-pressure gate)', () => {
  it('a job added with a priority is counted under `prioritized`, not `wait`, and a job without one is in `wait`', async () => {
    const q = new Queue(`room-match-dbcheck-${randomUUID()}`, { connection: { url: process.env.REDIS_URL } as never });
    try {
      await q.add('x', {}, { priority: 10 });
      await q.add('y', {});
      expect(await q.getJobCounts('wait', 'prioritized')).toEqual({ wait: 1, prioritized: 1 });
      expect(await q.getWaitingCount()).toBe(1); // the count a gate on getWaitingCount alone would see: it misses the prioritized re-run
    } finally {
      await q.obliterate({ force: true }).catch(() => undefined);
      await q.close();
    }
  });
});

describe('the re-run after a matcher version bump against the real schema', () => {
  const old = (roomId: string, pass: string, over: Record<string, string> = {}) => pool.query(
    `INSERT INTO room_match_runs (id, room_id, user_id, pass, doc_hash, crop_hash, matcher_version) VALUES ($1, $2, $3, $4, $5, $6, 'old.0')`,
    [randomUUID(), roomId, userId, pass, over.docHash ?? 'o'.repeat(32), over.cropHash ?? 'none'],
  );
  it('opens the current version for rooms that have older runs, once, for the room\'s current document, and skips deleted rooms and PHOTO without crops', async () => {
    const live = await newRoom();
    const deleted = await newRoom();
    const photoNoCrops = await newRoom();
    const stranger = await newRoom(); // never had a run: the API gate never let it in, so the matcher must not start one
    await old(live, 'SIZE');
    await old(deleted, 'SIZE');
    await old(photoNoCrops, 'PHOTO', { cropHash: 'c'.repeat(32) });
    await pool.query('UPDATE rooms SET deleted_at = now() WHERE id = $1', [deleted]);
    const queue = { getJob: vi.fn(async () => undefined), add: vi.fn(async () => ({})), getJobCounts: vi.fn(async () => ({ wait: 0, prioritized: 0 })) };
    const before = queue.add.mock.calls.length;
    await rerunAfterVersionBump(pool, queue as never, { limit: 500 });
    const mine = queue.add.mock.calls.filter(([, data]) => [live, deleted, photoNoCrops, stranger].includes((data as { roomId: string }).roomId));
    expect(queue.add.mock.calls.length).toBeGreaterThanOrEqual(before);
    expect(mine).toHaveLength(1);
    const hash = (await getRoom(pool, live))!.doc_hash;
    const row = (await pool.query('SELECT id, status, doc_hash, crop_hash FROM room_match_runs WHERE room_id = $1 AND matcher_version = $2', [live, MATCHER_VERSION])).rows;
    expect(row).toEqual([{ id: expect.any(String), status: 'QUEUED', doc_hash: hash, crop_hash: 'none' }]);
    expect(mine[0]).toEqual(['match-room', { type: 'match-room', roomId: live, pass: 'SIZE', runId: row[0].id }, expect.objectContaining({ jobId: roomMatchJobId({ roomId: live, pass: 'SIZE', docHash: hash, cropHash: 'none' }) })]);
    for (const other of [deleted, photoNoCrops, stranger]) {
      expect((await pool.query('SELECT 1 FROM room_match_runs WHERE room_id = $1 AND matcher_version = $2', [other, MATCHER_VERSION])).rowCount).toBe(0);
    }
    const again = { getJob: vi.fn(async () => undefined), add: vi.fn(async () => ({})), getJobCounts: vi.fn(async () => ({ wait: 0, prioritized: 0 })) };
    await rerunAfterVersionBump(pool, again as never, { limit: 500 });
    expect(again.add.mock.calls.filter(([, data]) => (data as { roomId: string }).roomId === live)).toHaveLength(0); // the pair now has a current run
  });
});

describe('catalogue vectors against the real schema', () => {
  const productId = randomUUID();
  const imageId = randomUUID();
  const assetId = randomUUID();
  const REV = 'abc1234';
  const imageProduct = () => productId;
  /**
   * Provenance of the borrowed product's image, written with foreign keys off (a throw-away session: no batch or model rows are needed for the
   * licence SQL, which only reads csp.source and csi.licence). `null` source = a vendor upload (no source product row).
   */
  async function provenance(source: string | null, licence: Record<string, string> | null): Promise<void> {
    const c = await pool.connect();
    try {
      await c.query('SET session_replication_role = replica');
      await c.query('DELETE FROM catalog_source_images WHERE product_image_id = $1', [imageId]);
      await c.query('DELETE FROM catalog_source_products WHERE product_id = $1', [productId]);
      if (source) {
        await c.query(`INSERT INTO catalog_source_products (id, batch_id, source, product_key, product_id) VALUES ($1, $2, $3, $4, $5)`, [randomUUID(), randomUUID(), source, ['abo', 'renoda-fixture', 'renoda-sam3d'].includes(source) ? `${source}:family:${'a'.repeat(32)}` : `${source}:dbcheck`, productId]);
      }
      if (licence) {
        await c.query(
          `INSERT INTO catalog_source_images (id, source_model_id, sha256, role, product_image_id, licence, author, source_url, changes) VALUES ($1, $2, $3, 'front', $4, $5::jsonb, 'a', 'https://example.test/x', 'none')`,
          [randomUUID(), randomUUID(), 'a'.repeat(64), imageId, JSON.stringify(licence)],
        );
      }
    } finally {
      await c.query('RESET session_replication_role');
      c.release();
    }
  }
  const vec = (n: number) => Array.from({ length: 768 }, (_, i) => (i === n ? 1 : 0));
  let haveCatalogue = false;

  beforeAll(async () => {
    // Borrow a vendor and a category from any existing product (the e2e database is seeded); everything created here is removed again.
    const base = (await pool.query<{ vendor_id: string; category_id: string }>("SELECT p.vendor_id, p.category_id FROM products p JOIN vendor_profiles vp ON vp.id = p.vendor_id WHERE vp.status = 'APPROVED' LIMIT 1")).rows[0];
    if (!base) return;
    haveCatalogue = true;
    await pool.query(
      `INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, status, updated_at)
       VALUES ($1, $2, $3, 'db-check', $4, 1, 1, 1, 1, 'ACTIVE', now())`, [productId, base.vendor_id, base.category_id, `dbcheck-${productId}`]);
    await pool.query(
      `INSERT INTO assets_3d (id, product_id, tier, source_format, status, is_current, updated_at) VALUES ($1, $2, 'TIER1_TEAM', 'GLB', 'VALIDATED', true, now())`, [assetId, productId]);
    await pool.query(`INSERT INTO product_images (id, product_id, object_key, url) VALUES ($1, $2, 'k', 'http://localhost:9000/e2e/dbcheck.png')`, [imageId, productId]);
    await provenance('abo', { spdx: 'CC-BY-4.0' }); // an ABO image under CC-BY-4.0: the allowed case the tests below run on
  });
  afterAll(async () => {
    await provenance(null, null); // the source rows reference the product (RESTRICT)
    await pool.query('DELETE FROM products WHERE id = $1', [productId]); // images, assets and vectors cascade
  });

  it('the pending query finds a validated product image once, the vector insert is idempotent per revision, and the 768-d cosine search works', async () => {
    expect(haveCatalogue, 'the e2e database needs a seeded product of an approved vendor').toBe(true);
    expect((await pendingImages(pool, SIGLIP2_BASE_MODEL, REV, 100)).map((r) => r.id)).toContain(imageId);
    expect(await insertVector(pool, { imageId, model: SIGLIP2_BASE_MODEL, revision: REV, source: 'abo', vec: vec(0), lab: [50, 10, -10] })).toBe(true);
    expect(await insertVector(pool, { imageId, model: SIGLIP2_BASE_MODEL, revision: REV, source: 'abo', vec: vec(1) })).toBe(false); // kept
    expect((await pendingImages(pool, SIGLIP2_BASE_MODEL, REV, 100)).map((r) => r.id)).not.toContain(imageId);
    expect((await pendingImages(pool, SIGLIP2_BASE_MODEL, 'def5678', 100)).map((r) => r.id)).toContain(imageId); // a new revision is new rows
    expect((await countPending(pool, SIGLIP2_BASE_MODEL, REV)).total).toBeGreaterThanOrEqual(1);
    const row = (await pool.query('SELECT lab, vec <=> $1::vector AS d FROM product_image_vectors WHERE image_id = $2', [`[${vec(0).join(',')}]`, imageId])).rows[0];
    expect(row.lab).toEqual([50, 10, -10]);
    expect(Number(row.d)).toBeCloseTo(0, 5);
    // The partial HNSW index is usable by a query that repeats its predicate.
    const nearest = await pool.query(`SELECT image_id FROM product_image_vectors WHERE model = 'siglip2-base' AND revision = $2 ORDER BY vec <=> $1::vector LIMIT 1`, [`[${vec(0).join(',')}]`, REV]);
    expect(nearest.rows.map((r) => r.image_id)).toContain(imageId);
    await expect(pool.query(`INSERT INTO product_image_vectors (image_id, model, revision, vec, lab) VALUES ($1, 'm', 'r', $2::vector, '{1,2}')`, [imageId, `[${vec(0).join(',')}]`])).rejects.toThrow(/lab_check/);
    await expect(pool.query(`INSERT INTO product_image_vectors (image_id, model, revision, vec) VALUES ($1, 'm', 'r', '[1,2]')`, [imageId])).rejects.toThrow(/dimensions/);
  });
  it('the licence decision runs on the real schema: abo and our renders under CC-BY-4.0 / CC0-1.0 only; vendor uploads, swatch sources, other licences and missing licence rows are NO; the matcher reads allowed sources only', async () => {
    expect(haveCatalogue).toBe(true);
    const decision = () => embeddingSourceOfImage(pool, imageId);
    expect(await decision()).toBe('abo'); // set up in beforeAll
    expect((await pendingImages(pool, SIGLIP2_BASE_MODEL, 'lic0001', 5000)).find((r) => r.id === imageId)?.source).toBe('abo');
    await provenance('renoda-blender', { id: 'CC0-1.0' }); // the licence key may be `id` as well as `spdx`
    expect(await decision()).toBe('renoda-blender');
    for (const [source, licence, why] of [
      ['abo', { spdx: 'CC-BY-NC-4.0' }, 'a licence outside the list'],
      ['abo', null, 'no licence row'],
      ['ambientcg', { spdx: 'CC0-1.0' }, 'a swatch source'],
      ['polyhaven', { spdx: 'CC0-1.0' }, 'a swatch source'],
      ['renoda-paint', { spdx: 'LicenseRef-Renoda' }, 'paint'],
      ['some-new-source', { spdx: 'CC0-1.0' }, 'an unknown source'],
      [null, null, 'a vendor upload (no source product row)'],
    ] as const) {
      try {
        await provenance(source, licence);
      } catch {
        continue; // a CHECK of the real schema refuses that source key shape: nothing to allow either
      }
      expect(await decision(), why).toBeNull();
      expect((await pendingImages(pool, SIGLIP2_BASE_MODEL, 'lic0001', 5000)).some((r) => r.id === imageId), why).toBe(false);
    }
    await provenance('abo', { spdx: 'CC-BY-4.0' });
    // A vector row of a source outside the allowlist exists but is never read by the matcher.
    await pool.query(`INSERT INTO product_image_vectors (image_id, model, revision, source, vec, lab) VALUES ($1, $2, 'lic0002', 'ambientcg', $3::vector, '{1,2,3}')`, [imageId, SIGLIP2_BASE_MODEL, `[${vec(7).join(',')}]`]);
    const reader = makeCatalogueReader(pool, { model: SIGLIP2_BASE_MODEL, revision: 'lic0002' });
    expect((await reader.gallery([imageProduct()], SIGLIP2_BASE_MODEL, 'lic0002')).size).toBe(0);
    await pool.query(`UPDATE product_image_vectors SET source = 'abo' WHERE image_id = $1 AND revision = 'lic0002'`, [imageId]);
    expect((await reader.gallery([imageProduct()], SIGLIP2_BASE_MODEL, 'lic0002')).size).toBe(1);
    // Deleting one source's vectors is one statement.
    expect((await pool.query(`DELETE FROM product_image_vectors WHERE source = 'abo' AND revision = 'lic0002' AND image_id = $1`, [imageId])).rowCount).toBe(1);
  });
  it('backfill writes through the same SQL and a second run has nothing pending', async () => {
    expect(haveCatalogue, 'the e2e database needs a seeded product of an approved vendor').toBe(true);
    const embedder = { model: SIGLIP2_BASE_MODEL, revision: 'fed9876', embed: async () => Float32Array.from(vec(5)) };
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const first = await backfill(pool, embedder, { limit: 5000, assetPublicUrl: 'http://localhost:9000/e2e', fetchImage: async () => png });
    expect(first.written).toBeGreaterThanOrEqual(1);
    expect(first.failed).toBe(0);
    expect((await pool.query('SELECT 1 FROM product_image_vectors WHERE image_id = $1 AND revision = $2', [imageId, 'fed9876'])).rowCount).toBe(1);
    const again = await backfill(pool, embedder, { limit: 5000, assetPublicUrl: 'http://localhost:9000/e2e', fetchImage: async () => png });
    expect(again.written).toBe(0);
  });
  it('the P1b catalogue reader returns the product with its size, slug, anchor, colour and gallery vector (as the matcher role would read them)', async () => {
    expect(haveCatalogue, 'the e2e database needs a seeded product of an approved vendor').toBe(true);
    const REV2 = 'cat0001';
    await pool.query('UPDATE products SET width = 0.5, height = 0.9, depth = 0.5 WHERE id = $1', [productId]);
    await insertVector(pool, { imageId, model: SIGLIP2_BASE_MODEL, revision: REV2, source: 'abo', vec: vec(3), lab: [60, 5, -5] });
    const slug = (await pool.query<{ slug: string }>('SELECT c.slug FROM categories c JOIN products p ON p.category_id = c.id WHERE p.id = $1', [productId])).rows[0]!.slug;
    const vendor = (await pool.query<{ status: string }>('SELECT vp.status::text FROM vendor_profiles vp JOIN products p ON p.vendor_id = vp.id WHERE p.id = $1', [productId])).rows[0]!;
    const reader = makeCatalogueReader(pool, { model: SIGLIP2_BASE_MODEL, revision: REV2 });
    const data = await reader.load(() => new Set([slug]));
    const mine = data.products.find((p) => p.productId === productId);
    expect(vendor.status).toBe('APPROVED');
    {
      expect(mine).toMatchObject({ slug, anchor: 'FLOOR', dims: [0.5, 0.9, 0.5], boundsOk: true, familyId: null });
      expect(data.colours.get(productId)).toEqual([60, 5, -5]);
      const gal = await reader.gallery([productId], SIGLIP2_BASE_MODEL, REV2);
      expect(gal.size).toBe(1);
      expect(gal.best(Float32Array.from(vec(3))).get(productId)).toEqual([1, imageId]);
      expect((await reader.gallery([productId], SIGLIP2_BASE_MODEL, 'nope')).size).toBe(0);
    }
    expect(data.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect((await reader.load(() => new Set())).products).toEqual([]);
    await pool.query("UPDATE products SET taken_down_at = now() WHERE id = $1", [productId]);
    expect((await reader.load(() => new Set([slug]))).products.find((p) => p.productId === productId)).toBeUndefined(); // an A11 takedown hides it
  });
  it('M9-4 P1c: the matcher role holds no privilege at all on the review state table (apply claims and choices are the API\'s)', async () => {
    const r = await pool.query(
      "SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keyif_matcher') THEN has_table_privilege('keyif_matcher', 'room_match_design_state', 'SELECT,INSERT,UPDATE,DELETE') ELSE false END AS p",
    );
    expect(r.rows[0].p).toBe(false);
  });
  it('M9-4 P1d-2: the approved threshold query returns APPROVED rows only, newest decision first, and the worker resolves the one for its version and embedder', async () => {
    const mk = async (status: string, version: string, params: unknown, decided: string | null) => {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO room_match_threshold_configs (id, status, matcher_version, params, evidence, digest, decided_at) VALUES ($1, $2, $3, $4::jsonb, '{}'::jsonb, $5, $6::timestamp)`,
        [id, status, version, JSON.stringify(params), 'a'.repeat(64), decided],
      );
      return id;
    };
    const live = (over: Record<string, unknown> = {}) => ({ version: 1, basis: 'photo', autoApply: true, embedder: embedderKey(MATCHER_EMBEDDING), tAuto: { seating: 0.7 }, sourceUserIds: [userId], ...over });
    const ids = [
      await mk('APPROVED', 'old-version-x', live(), '2026-11-14 10:00:00'),
      await mk('PROPOSED', MATCHER_VERSION, live(), null),
      await mk('REJECTED', MATCHER_VERSION, live(), '2026-11-14 11:00:00'),
      await mk('APPROVED', MATCHER_VERSION, live({ tAuto: { seating: 0.8 } }), '2026-11-14 12:00:00'),
    ];
    try {
      const rows = await listApprovedConfigs(pool);
      const mine = rows.filter((r) => ids.includes(r.id));
      expect(mine.map((r) => r.matcher_version)).toEqual([MATCHER_VERSION, 'old-version-x']); // APPROVED only, newest decision first
      const warn = vi.fn();
      const found = await readAutoThresholds(pool, MATCHER_VERSION, { info: vi.fn(), warn });
      expect(found?.thresholds.tAuto).toEqual({ seating: 0.8 });
      expect(found?.thresholds.sourceUserIds).toEqual([userId]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      await pool.query('DELETE FROM room_match_threshold_configs WHERE id = ANY($1::text[])', [ids]);
    }
  });
  it('M9-4 P1d-2: the matcher role reads exactly five columns of the threshold table and nothing of the labels', async () => {
    const r = await pool.query(
      `SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keyif_matcher') THEN
         (SELECT bool_and(has_column_privilege('keyif_matcher', 'room_match_threshold_configs', c, 'SELECT')) FROM unnest(ARRAY['id','status','matcher_version','params','decided_at']) AS c) ELSE NULL END AS cols,
       CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keyif_matcher') THEN
         (has_column_privilege('keyif_matcher', 'room_match_threshold_configs', 'evidence', 'SELECT') OR has_table_privilege('keyif_matcher', 'room_match_threshold_configs', 'INSERT,UPDATE,DELETE')) ELSE NULL END AS extra,
       CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keyif_matcher') THEN has_table_privilege('keyif_matcher', 'room_match_calibration_labels', 'SELECT,INSERT,UPDATE,DELETE') ELSE NULL END AS labels`,
    );
    if (r.rows[0].cols === null) return; // the matcher role is not installed on this database: nothing to assert (the SQL file is reviewed, the probe covers a live host)
    expect(r.rows[0]).toEqual({ cols: true, extra: false, labels: false }); // needs the re-applied infra/matcher-db-role.sql
  });
});
