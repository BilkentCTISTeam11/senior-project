/**
 * OC-11 part A (the score gate) against a real PostgreSQL: the hold store's SQL (`ReviewGateStore`), the one confirming row
 * per lineage (`CaptureJudgeStore.enrol` with CONFIRM), the admin list's three queues, the pull-in route and the approve and
 * reject handlers ending a hold (`AdminAssetsController`), and the publish lock with a held scan (`VendorProductsController`).
 * Real SQL and real services; the review storage is a stand-in, the judge's own gate is a stub saying ON. No model call: the
 * judgements are inserted as rows, nothing is sent anywhere.
 *
 * Covered (spec 8.2): the queues over seeded lineages (root only, root and child, held, waiting, wait over, released); one hold
 * per root (two writers, one row); a hold refused for a version no longer in review or a decided lineage; one CONFIRM row per
 * lineage under the enrolment lock, also for two at once; the pull-in with its audit row, and a second pull-in refused; approve
 * and reject ending the hold in their own transaction; the publish lock leaving a held scan out while the gate is on.
 *
 * Runs only against a disposable local database named in CAPTURE_REVIEW_GATE_DB_CHECK_DATABASE (and equal to DATABASE_URL's),
 * migrated to head (20261116150000_capture_review_gate), never one of the shared development databases:
 *   CAPTURE_REVIEW_GATE_DB_CHECK_DATABASE=oc11_tmp_xxxx DATABASE_URL=postgresql://…@localhost:5432/oc11_tmp_xxxx \
 *     pnpm --filter @keyif/api test:capture-review-gate-db:reviewed
 * It creates its own users, plan, vendor, products, assets, sets and judgements and deletes them afterwards.
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminAssetsController } from '../src/admin/admin-assets.controller';
import { AuditService } from '../src/audit/audit.service';
import type { AuthUser } from '../src/auth/auth.types';
import { CaptureJudgeStore } from '../src/capture-ai/judge-store';
import type { ReviewGateSettings } from '../src/capture-ai/review-gate';
import { ReviewGateStore } from '../src/capture-ai/review-gate-store';
import { CaptureReviewGate } from '../src/capture-ai/review-gate.service';
import { VendorProductsController } from '../src/catalog/vendor-products.controller';
import type { AppConfigService } from '../src/config/app-config.service';
import type { EntitlementsService } from '../src/entitlements/entitlements.service';
import { PrismaService } from '../src/prisma/prisma.service';
import type { StorageService } from '../src/storage/storage.service';
import type { TenantService } from '../src/tenancy/tenant.service';

const SHARED = ['keyif', 'keyif_mobile', 'keyif_mobile_e2e', 'keyif_editor', 'keyif_catalog', 'keyif_catalog_e2e', 'postgres', 'oc_test_1115'];
const run = randomUUID().slice(0, 8);
const application = `oc11-gate-db-check-${run}`;
let observer: pg.Client;
const pools: PrismaService[] = [];
let holds: ReviewGateStore;
let judges: CaptureJudgeStore;
let gate: CaptureReviewGate;
let admin: AdminAssetsController;
let vendorProducts: VendorProductsController;
const ids = { user: randomUUID(), admin: randomUUID(), plan: randomUUID(), vendor: randomUUID(), products: [] as string[] };
let categoryId: string;
const settings: ReviewGateSettings = { mode: 'on', scoreLine: 50, waitMinutes: 15 };
const adminUser = () => ({ id: ids.admin, role: 'ADMIN' }) as AuthUser;

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const q = async (text: string, values: unknown[] = []): Promise<Row[]> => (await observer.query(text, values)).rows;

/** A product with a root scan in review (with the judge's `before` renders), updated `ageMinutes` ago, and a live evidence set. */
async function scan(options: { ageMinutes?: number; evidence?: boolean; status?: string } = {}): Promise<{ productId: string; root: string; evidenceId: string | null }> {
  const productId = randomUUID();
  ids.products.push(productId);
  await q(`INSERT INTO products(id, vendor_id, category_id, name, slug, price, width, depth, height, kind, status, updated_at)
    VALUES ($1, $2, $3, 'Gate fixture', $4, 1, 0.5, 0.5, 0.9, 'OBJECT', 'DRAFT', now())`, [productId, ids.vendor, categoryId, `oc11-gate-${productId}`]);
  const root = randomUUID();
  await q(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, repair_metadata, created_at, updated_at)
    VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'USDZ', $3, 1, '{"before": {}}'::jsonb, now() - ($4::int * interval '1 minute'), now() - ($4::int * interval '1 minute'))`,
  [root, productId, options.status ?? 'ADMIN_REVIEW', options.ageMinutes ?? 60]);
  let evidenceId: string | null = null;
  if (options.evidence !== false) {
    evidenceId = randomUUID();
    await q(`INSERT INTO capture_evidence(id, vendor_id, product_id, asset_id, uploaded_by_id, frame_count, consent_version, created_at, expires_at)
      VALUES ($1, $2, $3, $4, $5, 2, 1, now(), now() + interval '30 days')`, [evidenceId, ids.vendor, productId, root, ids.user]);
  }
  return { productId, root, evidenceId };
}
async function child(productId: string, root: string): Promise<string> {
  const id = randomUUID();
  await q(`INSERT INTO assets_3d(id, product_id, tier, source_format, status, version, repair_source_asset_id, repair_input_hash, repair_algorithm_version, repair_metadata, updated_at)
    VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'GLB', 'ADMIN_REVIEW', 2, $3, $4, 'v2', '{"after": {}}'::jsonb, now() - interval '60 minutes')`, [id, productId, root, `h-${id}`]);
  return id;
}
/** A judgement row of a lineage: DONE (with a score), or PENDING enrolled `ageMinutes` ago, optionally under a live lease. */
async function judgement(assetId: string, rootId: string, evidenceId: string | null, over: { status?: string; trigger?: string; score?: number; ageMinutes?: number; leased?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  const status = over.status ?? 'DONE';
  const done = status === 'DONE';
  const leased = over.leased === true;
  await q(`INSERT INTO capture_judgements(id, asset_id, root_asset_id, evidence_id, "trigger", status, prompt_version, operation_id, attempts, created_at, finished_at,
      score, layout, detail, materials, flaws, advice, note_tr, lease_until, lease_token, failure_code)
    VALUES ($1, $2, $3, $4, $5::"CaptureJudgementTrigger", $6::"CaptureJudgementStatus", 'judge-v2', $7, 1, now() - ($8::int * interval '1 minute'),
      CASE WHEN $9::boolean THEN NULL ELSE now() END, $10::int, $10::int, $10::int, $10::int, $11::jsonb, $11::jsonb, $12::text,
      CASE WHEN $13::boolean THEN now() + interval '5 minutes' END, $14::text, $15::text)`,
  [id, assetId, rootId, evidenceId, over.trigger ?? 'AUTO', status, `judge-${id}`, over.ageMinutes ?? 30, status === 'PENDING',
    done ? over.score ?? 48 : null, done ? '[]' : null, done ? 'not' : null, leased, leased ? 'token' : null, status === 'FAILED' ? 'AI_REFUSAL' : null]);
  return id;
}
const hold = (root: string, assetId: string, judgementId: string, mode: 'WATCH' | 'ENFORCED' = 'ENFORCED') =>
  holds.insertHold({ rootAssetId: root, assetId, judgementId, confirmJudgementId: null, mode, score: 30, confirmScore: null, flaws: ['HOLE'] });
const listed = async (queue: 'open' | 'held' | 'waiting'): Promise<string[]> =>
  ((await admin.list({ vendorId: ids.vendor, queue, limit: 100, offset: 0 } as never)) as { items: { id: string }[] }).items.map((item) => item.id).sort();

beforeAll(async () => {
  const name = process.env.CAPTURE_REVIEW_GATE_DB_CHECK_DATABASE ?? '';
  const url = new URL(process.env.DATABASE_URL ?? 'invalid:');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('STOP: a local PostgreSQL is required');
  if (!name || url.pathname !== `/${name}` || SHARED.includes(name) || !/^[a-z0-9_]+$/.test(name)) throw new Error('STOP: DATABASE_URL must name the disposable database given in CAPTURE_REVIEW_GATE_DB_CHECK_DATABASE');
  Object.assign(process.env, { PGAPPNAME: application, PGOPTIONS: '-c lock_timeout=5000' });
  observer = new pg.Client({ connectionString: url.href, application_name: `${application}-observer` });
  await observer.connect();
  expect((await q('SELECT current_database() AS db'))[0]!.db).toBe(name);
  expect((await q(`SELECT to_regclass('public.capture_review_holds') IS NOT NULL AS ok`))[0]!.ok).toBe(true);

  categoryId = (await q(`SELECT c.id FROM categories c WHERE NOT EXISTS (SELECT 1 FROM categories ch WHERE ch.parent_id = c.id)
    AND EXISTS (SELECT 1 FROM category_placement_rules r WHERE r.category_id = c.id) ORDER BY c.slug LIMIT 1`))[0]!.id;
  await q(`INSERT INTO users(id, email, password_hash, role, name, updated_at) VALUES ($1, $2, 'x', 'VENDOR_USER', 'Gate', now()), ($3, $4, 'x', 'ADMIN', 'Gate admin', now())`,
    [ids.user, `oc11-gate-${run}@test.local`, ids.admin, `oc11-gate-admin-${run}@test.local`]);
  await q(`INSERT INTO plan_definitions(id, audience, code, name) VALUES ($1, 'VENDOR', $2, 'Gate')`, [ids.plan, `oc11_gate_${run}`]);
  await q(`INSERT INTO vendor_profiles(id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, 'Gate', $3, '1', $4, 'APPROVED', now())`,
    [ids.vendor, ids.user, `oc11-gate-${run}`, ids.plan]);

  const config = { get: () => url.href, isProduction: true, isTest: true, captureReviewGate: settings } as unknown as AppConfigService;
  for (let i = 0; i < 3; i++) { const p = new PrismaService(config); await p.$connect(); pools.push(p); }
  holds = new ReviewGateStore(pools[0]!);
  judges = new CaptureJudgeStore(pools[0]!);
  const judgeService = { gate: () => 'ON', requiredConsentVersion: 1 };
  gate = new CaptureReviewGate(pools[1]!, holds, judges, judgeService as never, config, new AuditService(pools[1]!));
  const storage = { presignReviewGet: async () => 'unused', presignGet: async () => 'unused' } as unknown as StorageService;
  admin = new AdminAssetsController(pools[1]!, new AuditService(pools[1]!), storage, undefined, undefined, undefined, gate);
  const tenant = { assertOwned: async (row: unknown) => row } as unknown as TenantService;
  const entitlements = { assertVendor: async () => undefined } as unknown as EntitlementsService;
  vendorProducts = new VendorProductsController(pools[2]!, tenant, storage, entitlements, config);
});

beforeEach(() => { settings.mode = 'on'; });

afterAll(async () => {
  for (const p of pools) await p.$disconnect().catch(() => undefined);
  if (!observer) return;
  await q('BEGIN');
  await q(`SET LOCAL keyif.audit_maintenance = 'on'`);
  await q('DELETE FROM admin_audit_logs WHERE actor_id = ANY($1::text[])', [[ids.admin, ids.user]]);
  await q('DELETE FROM capture_evidence WHERE vendor_id = $1 OR product_id = ANY($2::text[])', [ids.vendor, ids.products]);
  // Judgements and holds go with their assets, the assets with their products (ON DELETE CASCADE); children before roots.
  await q('DELETE FROM assets_3d WHERE product_id = ANY($1::text[]) AND repair_source_asset_id IS NOT NULL', [ids.products]);
  await q('DELETE FROM products WHERE id = ANY($1::text[])', [ids.products]);
  await q('DELETE FROM vendor_profiles WHERE id = $1', [ids.vendor]);
  await q('DELETE FROM plan_definitions WHERE id = $1', [ids.plan]);
  await q('DELETE FROM users WHERE id = ANY($1::text[])', [[ids.user, ids.admin]]);
  await q('COMMIT');
  const left = (await q('SELECT (SELECT count(*)::int FROM products WHERE id = ANY($1::text[])) + (SELECT count(*)::int FROM capture_review_holds h JOIN assets_3d a ON a.id = h.root_asset_id WHERE a.product_id = ANY($1::text[])) AS n', [ids.products]))[0]!.n;
  await observer.end();
  expect(left).toBe(0);
});

describe('the hold store', () => {
  it('one hold per root: two writers at once write one row; a version out of review or a decided lineage is not held', async () => {
    const a = await scan();
    const j = await judgement(a.root, a.root, a.evidenceId, { score: 30 });
    const both = await Promise.all([hold(a.root, a.root, j), holds.insertHold({ rootAssetId: a.root, assetId: a.root, judgementId: j, confirmJudgementId: null, mode: 'ENFORCED', score: 30, confirmScore: null, flaws: ['HOLE'] })]);
    expect(both.filter((id) => id !== null)).toHaveLength(1);
    expect((await q('SELECT count(*)::int AS n FROM capture_review_holds WHERE root_asset_id = $1', [a.root]))[0]!.n).toBe(1);

    const b = await scan({ status: 'REJECTED' });
    expect(await hold(b.root, b.root, await judgement(b.root, b.root, b.evidenceId))).toBeNull();
    const c = await scan();
    const cChild = await child(c.productId, c.root);
    await q(`UPDATE assets_3d SET status = 'VALIDATED' WHERE id = $1`, [cChild]);
    expect(await hold(c.root, c.root, await judgement(c.root, c.root, c.evidenceId))).toBeNull();
  });

  it('the CHECKs refuse a mode, a score or a release outside the closed lists', async () => {
    const a = await scan();
    const insert = (mode: string, score: number) => q(`INSERT INTO capture_review_holds(id, root_asset_id, rule_version, mode, score, flaws) VALUES ($1, $2, 'gate-v1', $3, $4, '[]')`, [randomUUID(), a.root, mode, score]);
    await expect(insert('SHADOW', 30)).rejects.toThrow(/capture_review_holds_mode_check/);
    await expect(insert('ENFORCED', 101)).rejects.toThrow(/capture_review_holds_scores_check/);
    await insert('ENFORCED', 30);
    await expect(q(`UPDATE capture_review_holds SET released_at = now() WHERE root_asset_id = $1`, [a.root])).rejects.toThrow(/capture_review_holds_release_check/);
    await expect(q(`UPDATE capture_review_holds SET released_at = now(), release_reason = 'VENDOR_ASKED' WHERE root_asset_id = $1`, [a.root])).rejects.toThrow(/capture_review_holds_release_check/);
  });

  it('one CONFIRM row per lineage, ever, also for two enrolments at once; a CONFIRM row is not under the daily caps', async () => {
    const a = await scan();
    await judgement(a.root, a.root, a.evidenceId, { score: 48 });
    const enrol = () => judges.enrol({ assetId: a.root, rootAssetId: a.root, evidenceId: a.evidenceId!, trigger: 'CONFIRM', promptVersion: 'judge-v2', vendorId: ids.vendor, productId: a.productId });
    const outcomes = await Promise.all([enrol(), enrol()]);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['CAPPED', 'INSERTED']);
    await q(`UPDATE capture_judgements SET status = 'FAILED', failure_code = 'AI_REFUSAL', finished_at = now() WHERE root_asset_id = $1 AND "trigger" = 'CONFIRM'`, [a.root]);
    expect((await enrol()).kind).toBe('CAPPED');
    expect((await q(`SELECT count(*)::int AS n FROM capture_judgements WHERE root_asset_id = $1 AND "trigger" = 'CONFIRM'`, [a.root]))[0]!.n).toBe(1);
  });

  it('firstJudgement reads the newest DONE AUTO row of the asset', async () => {
    const a = await scan();
    // The older row carries no evidence id: `capture_judgements_auto_key` allows one AUTO row per asset, evidence set and prompt.
    await judgement(a.root, a.root, null, { score: 40, ageMinutes: 40 });
    const newer = await judgement(a.root, a.root, a.evidenceId, { score: 44, ageMinutes: 20 });
    await judgement(a.root, a.root, a.evidenceId, { score: 90, ageMinutes: 10, trigger: 'ADMIN' });
    expect(await holds.firstJudgement(a.root)).toMatchObject({ id: newer, score: 44 });
  });
});

describe('the admin list\'s three queues (gate on)', () => {
  it('held, waiting and open over seeded lineages', async () => {
    // Held: root only, and root with its child (both versions leave the default list).
    const heldRoot = await scan();
    await hold(heldRoot.root, heldRoot.root, await judgement(heldRoot.root, heldRoot.root, heldRoot.evidenceId, { score: 30 }));
    const heldPair = await scan();
    const heldChild = await child(heldPair.productId, heldPair.root);
    await hold(heldPair.root, heldChild, await judgement(heldChild, heldPair.root, heldPair.evidenceId, { score: 30 }));
    // Waiting: just reached review with frames and no row yet; a PENDING row enrolled 2 minutes ago; an old row under a live lease.
    const fresh = await scan({ ageMinutes: 2 });
    const pending = await scan();
    await judgement(pending.root, pending.root, pending.evidenceId, { status: 'PENDING', ageMinutes: 2 });
    const leased = await scan();
    await judgement(leased.root, leased.root, leased.evidenceId, { status: 'PENDING', ageMinutes: 40, leased: true });
    // Open: the wait is over (no row after 20 minutes; a PENDING row deferred 40 minutes ago), no frames, a failed judgement,
    // a judged scan the gate let through, a watch-mode hold, a released hold.
    const over = await scan({ ageMinutes: 20 });
    const deferred = await scan();
    await judgement(deferred.root, deferred.root, deferred.evidenceId, { status: 'PENDING', ageMinutes: 40 });
    const noFrames = await scan({ ageMinutes: 2, evidence: false });
    const failed = await scan({ ageMinutes: 2 });
    await judgement(failed.root, failed.root, failed.evidenceId, { status: 'FAILED' });
    const passed = await scan({ ageMinutes: 2 });
    await judgement(passed.root, passed.root, passed.evidenceId, { score: 80 });
    const watched = await scan();
    await hold(watched.root, watched.root, await judgement(watched.root, watched.root, watched.evidenceId), 'WATCH');
    const released = await scan();
    await hold(released.root, released.root, await judgement(released.root, released.root, released.evidenceId));
    await q(`UPDATE capture_review_holds SET released_at = now(), release_reason = 'ADMIN_PULLED_IN' WHERE root_asset_id = $1`, [released.root]);

    // Earlier cases of this file seed the same vendor: only this case's own versions are compared.
    const mine = new Set([heldRoot.root, heldPair.root, heldChild, fresh.root, pending.root, leased.root, over.root, deferred.root, noFrames.root,
      failed.root, passed.root, watched.root, released.root]);
    const own = async (queue: 'open' | 'held' | 'waiting'): Promise<string[]> => (await listed(queue)).filter((id) => mine.has(id));
    expect(await own('held')).toEqual([heldRoot.root, heldPair.root, heldChild].sort());
    expect(await own('waiting')).toEqual([fresh.root, pending.root, leased.root].sort());
    const open = await own('open');
    expect(open).toEqual([over.root, deferred.root, noFrames.root, failed.root, passed.root, watched.root, released.root].sort());
    const counts = await admin.reviewQueues();
    expect(counts.mode).toBe('on');
    expect(counts.held).toBeGreaterThanOrEqual(3);

    // Off and watch: nothing hidden, nothing waits; the held list still names the enforced holds.
    for (const mode of ['off', 'watch'] as const) {
      settings.mode = mode;
      expect(await own('waiting')).toEqual([]);
      expect(await own('open')).toEqual([...open, heldRoot.root, heldPair.root, heldChild, fresh.root, pending.root, leased.root].sort());
    }
  });
});

describe('pull-in and decisions', () => {
  it('pull-in ends the hold with its audit row; the scan is open again; a second pull-in is refused', async () => {
    const a = await scan();
    await hold(a.root, a.root, await judgement(a.root, a.root, a.evidenceId, { score: 30 }));
    const box = await admin.releaseHold(a.root, adminUser());
    expect(box.reviewHold).toMatchObject({ state: 'RELEASED', releaseReason: 'ADMIN_PULLED_IN' });
    const [audit] = await q(`SELECT action, metadata FROM admin_audit_logs WHERE target_id = $1 AND action = 'asset.release_hold'`, [a.root]);
    expect(audit!.metadata).toMatchObject({ rootAssetId: a.root, productId: a.productId });
    expect(await listed('open')).toContain(a.root);
    await expect(admin.releaseHold(a.root, adminUser())).rejects.toMatchObject({ status: 409, response: { code: 'REVIEW_HOLD_NOT_FOUND' } });
    // A watch-mode hold has nothing to pull in.
    const w = await scan();
    await hold(w.root, w.root, await judgement(w.root, w.root, w.evidenceId), 'WATCH');
    await expect(admin.releaseHold(w.root, adminUser())).rejects.toMatchObject({ status: 409, response: { code: 'REVIEW_HOLD_NOT_FOUND' } });
  });

  it('approving the held child ends the root\'s hold in the same transaction; rejecting a held root does too', async () => {
    const a = await scan();
    const c = await child(a.productId, a.root);
    await hold(a.root, c, await judgement(c, a.root, a.evidenceId, { score: 30 }));
    await admin.approve(c, adminUser());
    expect((await q('SELECT release_reason, released_by_id FROM capture_review_holds WHERE root_asset_id = $1', [a.root]))[0]).toEqual({ release_reason: 'ADMIN_DECIDED', released_by_id: ids.admin });
    const [approved] = await q(`SELECT metadata FROM admin_audit_logs WHERE target_id = $1 AND action = 'asset.approve'`, [c]);
    expect(approved!.metadata.reviewHoldEnded).toEqual(expect.any(String));

    const b = await scan();
    await hold(b.root, b.root, await judgement(b.root, b.root, b.evidenceId, { score: 30 }));
    await admin.reject(b.root, { reason: 'Not good enough' } as never, adminUser());
    expect((await q('SELECT release_reason FROM capture_review_holds WHERE root_asset_id = $1', [b.root]))[0]!.release_reason).toBe('ADMIN_DECIDED');
  });

  it('a rejection that fails rolls the hold\'s end back with it', async () => {
    const a = await scan();
    await hold(a.root, a.root, await judgement(a.root, a.root, a.evidenceId, { score: 30 }));
    await q(`UPDATE assets_3d SET status = 'VALIDATED' WHERE id = $1`, [a.root]);
    await expect(admin.reject(a.root, { reason: 'Too late' } as never, adminUser())).rejects.toMatchObject({ status: 409 });
    expect((await q('SELECT released_at FROM capture_review_holds WHERE root_asset_id = $1', [a.root]))[0]!.released_at).toBeNull();
  });
});

describe('the publish lock', () => {
  it('a scan the gate holds does not keep the listing a draft while the gate is on; off, it does as before', async () => {
    const a = await scan();
    await q(`INSERT INTO product_images(id, product_id, object_key, url, sort_order) VALUES ($1, $2, $3, 'https://example.test/p.jpg', 0)`, [randomUUID(), a.productId, `products/${a.productId}/images/p.jpg`]);
    await hold(a.root, a.root, await judgement(a.root, a.root, a.evidenceId, { score: 30 }));
    const req = { method: 'POST', originalUrl: '/' } as Request;
    const user = { id: ids.user, role: 'VENDOR_USER' } as AuthUser;
    settings.mode = 'off';
    await expect(vendorProducts.activate(ids.vendor, a.productId, user, req)).rejects.toMatchObject({ status: 409, response: { code: 'ASSET_IN_REVIEW' } });
    settings.mode = 'on';
    await expect(vendorProducts.activate(ids.vendor, a.productId, user, req)).resolves.toMatchObject({ status: 'ACTIVE' });
  });
});
