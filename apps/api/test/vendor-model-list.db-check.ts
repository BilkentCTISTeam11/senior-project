/**
 * OC-37 §3 against a real PostgreSQL: the vendor's model list (`VendorModelListStore`): one row per product, whose rows,
 * their order and pages, every state from stored rows, and the number of statements; and §6: the notices of ended rounds and
 * whom the sweep tells (`VendorNoticeSweep`). No AppModule, no Redis, no storage.
 *
 * Runs only against a disposable local database whose name holds `_tmp_`, migrated to head:
 *   DATABASE_URL=postgresql://…@127.0.0.1:5467/oc37_tmp_checks pnpm --filter @keyif/api exec vitest run --config test/vitest.vendor-model-list-db.config.ts
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfigService } from '../src/config/app-config.service';
import { PhotoModelRoundStore } from '../src/photo-model/round-store';
import type { MailService } from '../src/mail/mail.service';
import { type ClaimedRun, PhotoModelRunStore } from '../src/photo-model/run-store';
import { PHOTO_MODEL_VIEWS, photoModelGlbKey, photoModelRenderKey } from '../src/photo-model/storage-keys';
import { CONSENT_GONE_REJECTION } from '../src/photo-model/turned-down';
import { VendorModelListStore } from '../src/photo-model/vendor-model-list.store';
import { VendorNoticeSweep } from '../src/photo-model/vendor-notice.sweep';
import { PrismaService } from '../src/prisma/prisma.service';

const url = new URL(process.env.DATABASE_URL ?? 'postgresql://refused/');
if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !url.pathname.includes('_tmp_')) throw new Error('vendor-model-list.db-check: refused, not a disposable local database');

type Row = Record<string, unknown>;
const SHA = 'ab'.repeat(32);
let db: pg.Client;
let prisma: PrismaService;
let models: VendorModelListStore;
let vendorId: string;
const made = { plan: randomUUID(), category: randomUUID(), users: [] as string[] };

async function insert(table: string, row: Row): Promise<string> {
  const keys = Object.keys(row);
  await db.query(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_key, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return row.id as string;
}
async function vendor(): Promise<string> {
  const userId = randomUUID(), id = randomUUID();
  made.users.push(userId);
  await insert('users', { id: userId, email: `oc37-${userId}@example.test`, password_hash: 'x', role: 'VENDOR_USER', name: 'OC-37', updated_at: new Date() });
  return insert('vendor_profiles', { id, user_id: userId, company_name: 'OC-37', slug: `oc37-${id}`, tax_id: '1', plan_id: made.plan, status: 'APPROVED', updated_at: new Date() });
}
const product = (owner: string, name: string, over: Row = {}) => {
  const id = randomUUID();
  return insert('products', { id, vendor_id: owner, category_id: made.category, name, slug: `oc37-${id}`, price: 1, width: 1, depth: 1, height: 1, kind: 'OBJECT', status: 'DRAFT', updated_at: new Date(), ...over });
};
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute));
const IDLE = { status: 'READY', step: 'READY', round_id: null, round_origin: null };
const run = (owner: string, productId: string, over: Row = {}) => {
  const id = randomUUID();
  return insert('photo_model_runs', {
    id, product_id: productId, vendor_id: owner, status: 'PENDING', step: 'PREPARE', prompt_version: 'pm-test', operation_id: `pm-${id}`, round_id: randomUUID(), round_origin: 'FIRST',
    purge_due_at: new Date(Date.UTC(2099, 0, 1)), created_at: at(0), ...over,
  });
};
async function version(runId: string, n: number, over: Row = {}): Promise<string> {
  return insert('photo_model_versions', {
    id: randomUUID(), run_id: runId, n, round_id: randomUUID(), origin: 'FIRST', draft: '{}', build_report: '{}', checks: '[]', frame_shas: JSON.stringify([SHA, SHA, SHA]), status: 'READY',
    glb_key: photoModelGlbKey(runId, n, SHA), renders: JSON.stringify(PHOTO_MODEL_VIEWS.map((view) => ({ view, key: photoModelRenderKey(runId, n, SHA, view), bytes: 10 }))),
    validation: '{}', created_at: at(4), rendered_at: at(5), ...over,
  });
}
let assetVersion = 0;
/** An accepted version: its asset in `status`, linked to the version, and the accept's row. */
async function accept(owner: { runId: string; productId: string; versionId: string }, status: string, asset: Row = {}, minute = 10): Promise<string> {
  const assetId = await insert('assets_3d', { id: randomUUID(), product_id: owner.productId, tier: 'TIER3_PHOTO_MODEL', source_format: 'GLB', status, version: ++assetVersion, updated_at: new Date(), ...asset });
  await db.query(`UPDATE photo_model_versions SET asset_id = $2, accepted_at = $3, acceptance = '{}' WHERE id = $1`, [owner.versionId, assetId, at(minute)]);
  await insert('photo_model_accepts', { id: randomUUID(), product_id: owner.productId, run_id: owner.runId, version_id: owner.versionId, asset_id: assetId, asset_ref: assetId, raw_key: `products/${owner.productId}/raw/1700000000000-${assetId.replaceAll('-', '').slice(-12)}.glb`, acceptance: '{}', state: 'ENQUEUED', job_id: `asset-${assetId}`, created_at: at(minute) });
  return assetId;
}
const list = (input: { page?: number; pageSize?: number; productIds?: string[]; vendorId?: string } = {}) => models.page({ vendorId, page: 1, pageSize: 20, ...input });
const only = async (productId: string) => (await list({ productIds: [productId] })).items[0];

beforeAll(async () => {
  db = new pg.Client({ connectionString: url.href });
  await db.connect();
  prisma = new PrismaService({ get: () => url.href, isProduction: false, isTest: true } as unknown as AppConfigService);
  await prisma.$connect();
  models = new VendorModelListStore(prisma, new PhotoModelRoundStore(prisma, {} as PhotoModelRunStore));
  await insert('plan_definitions', { id: made.plan, code: `oc37-${made.plan.slice(0, 8)}`, name: 'OC-37', audience: 'VENDOR', period: 'MONTHLY', price: 0, currency: 'TRY' });
  await insert('categories', { id: made.category, name: 'OC-37', slug: `oc37-${made.category}` });
});
beforeEach(async () => { vendorId = await vendor(); });
afterAll(async () => {
  await db.query('DELETE FROM photo_model_accepts WHERE product_id IN (SELECT p.id FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id WHERE v.user_id = ANY($1))', [made.users]);
  await db.query('DELETE FROM photo_model_runs WHERE vendor_id IN (SELECT id FROM vendor_profiles WHERE user_id = ANY($1))', [made.users]);
  await db.query('DELETE FROM products WHERE vendor_id IN (SELECT id FROM vendor_profiles WHERE user_id = ANY($1))', [made.users]);
  await db.query('DELETE FROM vendor_profiles WHERE user_id = ANY($1)', [made.users]);
  await db.query('DELETE FROM users WHERE id = ANY($1)', [made.users]);
  await db.query('DELETE FROM categories WHERE id = $1', [made.category]);
  await db.query('DELETE FROM plan_definitions WHERE id = $1', [made.plan]);
  await prisma.$disconnect();
  await db.end();
});

describe('OC-37: whose rows, and which', () => {
  it('another vendor\'s product gives nothing, by the list or by its id; a deleted product is left out', async () => {
    const other = await vendor();
    const theirs = await product(other, 'Theirs');
    await run(other, theirs);
    const gone = await product(vendorId, 'Gone', { deleted_at: new Date() });
    await run(vendorId, gone);
    expect(await list()).toEqual({ items: [], total: 0 });
    expect(await list({ productIds: [theirs, gone] })).toEqual({ items: [], total: 0 });
  });

  it('a product counts once: its live run, though an ended one is newer; without a live run the newest', async () => {
    const a = await product(vendorId, 'A'), b = await product(vendorId, 'B');
    const live = await run(vendorId, a, { ...IDLE, created_at: at(1) });
    await run(vendorId, a, { ...IDLE, status: 'CANCELLED', failure_code: 'CANCELLED_BY_VENDOR', finished_at: at(9), created_at: at(8) });
    await run(vendorId, b, { ...IDLE, status: 'CANCELLED', failure_code: 'CANCELLED_BY_VENDOR', finished_at: at(3), created_at: at(2) });
    const newest = await run(vendorId, b, { ...IDLE, status: 'FAILED', failure_code: 'DRAFT_UNUSABLE', finished_at: at(6), created_at: at(5) });
    const { items, total } = await list();
    expect(total).toBe(2);
    expect(items.map((item) => [item.runId, item.state, item.reason])).toEqual([[live, 'READY', null], [newest, 'FAILED', 'COULD_NOT_BUILD']]);
    expect(items[1]).toMatchObject({ productName: 'B', finishedAt: at(6).toISOString(), expiresAt: null, renderPath: null });
  });

  it('what works or waits for the vendor first (a turned-down model too), then the newest start; pages keep the order and the total', async () => {
    const ids: Record<string, string> = {};
    for (const [index, name] of ['working', 'review', 'down', 'failed'].entries()) {
      ids[name] = await product(vendorId, name);
      const over = name === 'working' ? {} : name === 'failed' ? { ...IDLE, status: 'FAILED', failure_code: 'DRAFT_UNUSABLE', finished_at: at(50) } : { ...IDLE, status: 'ACCEPTED' };
      const runId = await run(vendorId, ids[name], { ...over, created_at: at(index * 10) });
      if (name === 'review' || name === 'down') await accept({ runId, productId: ids[name], versionId: await version(runId, 1) }, name === 'review' ? 'ADMIN_REVIEW' : 'FAILED');
    }
    const names = async (page: number, pageSize: number) => { const got = await list({ page, pageSize }); return [got.items.map((item) => item.productName), got.total]; };
    expect(await names(1, 20)).toEqual([['down', 'working', 'failed', 'review'], 4]);
    expect(await names(1, 3)).toEqual([['down', 'working', 'failed'], 4]);
    expect(await names(2, 3)).toEqual([['review'], 4]);
    expect(await names(3, 3)).toEqual([[], 4]);
  });

  it('a page costs four statements, for one row or thirty', async () => {
    const counted = async (rows: number) => {
      const owner = await vendor();
      for (let i = 0; i < rows; i++) await version(await run(owner, await product(owner, `P${i}`), IDLE), 1);
      let statements = 0;
      const spy = new Proxy(prisma, { get: (target, key) => {
        const value = Reflect.get(target, key) as unknown;
        if (key !== '$queryRaw') return value;
        return (...args: unknown[]) => { statements++; return (value as (...all: unknown[]) => unknown).apply(target, args); };
      } });
      const got = await new VendorModelListStore(spy, new PhotoModelRoundStore(spy, {} as PhotoModelRunStore)).page({ vendorId: owner, page: 1, pageSize: 50 });
      expect(got.items).toHaveLength(rows);
      return statements;
    };
    expect([await counted(1), await counted(30)]).toEqual([4, 4]);
  });
});

describe('OC-37: the state of a row', () => {
  it('working, with the time its round was sent: the start, the correction, or nothing for added photos', async () => {
    const p = await product(vendorId, 'P'), round = randomUUID();
    const id = await run(vendorId, p, { created_at: at(1) });
    expect(await only(p)).toMatchObject({ state: 'WORKING', step: 'PREPARING', roundStartedAt: at(1).toISOString(), versionN: null, renderPath: null });
    const base = await version(id, 1);
    await db.query(`UPDATE photo_model_runs SET round_id = $2, round_origin = 'CORRECTION', round_layer = 'PARTS', round_base_version_id = $3, step = 'REVISE' WHERE id = $1`, [id, round, base]);
    await insert('photo_model_corrections', { id: randomUUID(), run_id: id, round_id: round, base_version_id: base, position: 0, layer: 'PARTS', text: 'Ayaklar ince', created_at: at(7) });
    expect(await only(p)).toMatchObject({ state: 'WORKING', step: 'DRAFTING', roundStartedAt: at(7).toISOString(), versionN: 1, renderPath: `/api/v1/vendor/products/${p}/photo-model/versions/${base}/renders/front` });
    await db.query(`UPDATE photo_model_runs SET round_id = $2, round_origin = 'PHOTOS_ADDED', round_layer = NULL WHERE id = $1`, [id, randomUUID()]);
    expect(await only(p)).toMatchObject({ state: 'WORKING', roundStartedAt: null });
  });

  it('paused with its date; a failed later round leaves READY with the reason', async () => {
    const a = await product(vendorId, 'A'), b = await product(vendorId, 'B');
    await run(vendorId, a, { status: 'WAITING_BUDGET', failure_code: 'AI_BUDGET_VENDOR', resume_at: at(59) });
    expect(await only(a)).toMatchObject({ state: 'PAUSED', resumeAt: at(59).toISOString(), reason: null });
    await version(await run(vendorId, b, { ...IDLE, failure_code: 'WORKER_TIMEOUT' }), 1);
    expect(await only(b)).toMatchObject({ state: 'READY', reason: 'COULD_NOT_RENDER', versionN: 1 });
  });

  it('accepted: in review, turned down with its cause (also while the row still says ACCEPTED), its asset gone, approved', async () => {
    const rows: [string, Row, string, string | null][] = [
      ['CONVERTING', {}, 'IN_REVIEW', null], ['ADMIN_REVIEW', {}, 'IN_REVIEW', null],
      ['REJECTED', { reviewed_at: at(20) }, 'READY', 'MODEL_TURNED_DOWN_BY_TEAM'],
      ['REJECTED', { rejection_reason: JSON.stringify({ issues: [{ code: 'X' }] }) }, 'READY', 'MODEL_TURNED_DOWN_BY_CHECKS'],
      ['REJECTED', { rejection_reason: CONSENT_GONE_REJECTION }, 'READY', 'MODEL_TURNED_DOWN_CONSENT_GONE'],
      ['FAILED', {}, 'READY', 'MODEL_NOT_PROCESSED'], ['VALIDATED', {}, 'APPROVED', null],
    ];
    for (const [status, asset, state, reason] of rows) {
      const p = await product(vendorId, status), runId = await run(vendorId, p, { ...IDLE, status: 'ACCEPTED' });
      await accept({ runId, productId: p, versionId: await version(runId, 1) }, status, asset);
      expect(await only(p), `${status} ${JSON.stringify(asset)}`).toMatchObject({ state, reason });
    }
    const p = await product(vendorId, 'gone'), runId = await run(vendorId, p, { ...IDLE, status: 'ACCEPTED' });
    await db.query('DELETE FROM assets_3d WHERE id = $1', [await accept({ runId, productId: p, versionId: await version(runId, 1) }, 'REJECTED')]);
    expect(await only(p)).toMatchObject({ state: 'READY', reason: null });
    const done = await product(vendorId, 'done');
    await run(vendorId, done, { ...IDLE, status: 'EXPIRED', failure_code: 'MODEL_APPROVED', finished_at: at(30) });
    expect(await only(done)).toMatchObject({ state: 'APPROVED', renderPath: null });
  });

  it('a version made after a turned-down one does not carry its turn-down', async () => {
    const p = await product(vendorId, 'P'), runId = await run(vendorId, p, IDLE);
    const first = await version(runId, 1);
    await accept({ runId, productId: p, versionId: first }, 'REJECTED', { reviewed_at: at(20) });
    expect(await only(p)).toMatchObject({ reason: 'MODEL_TURNED_DOWN_BY_TEAM', versionN: 1 });
    const second = await version(runId, 2, { origin: 'CORRECTION', layer: 'PARTS', parent_version_id: first, created_at: at(5) });
    // v1 was accepted though v2 stood already: the turn-down is the news.
    expect(await only(p)).toMatchObject({ reason: 'MODEL_TURNED_DOWN_BY_TEAM', versionN: 2 });
    await db.query('ALTER TABLE photo_model_versions DISABLE TRIGGER USER');
    await db.query('UPDATE photo_model_versions SET created_at = $2 WHERE id = $1', [second, at(30)]);
    await db.query('ALTER TABLE photo_model_versions ENABLE TRIGGER USER');
    expect(await only(p)).toMatchObject({ state: 'READY', reason: null, versionN: 2 });
  });

  it('open questions of the newest version are counted, and never asked of a DETAILED run', async () => {
    for (const [engine, expected] of [['FAST', 1], ['DETAILED', 0]] as const) {
      const p = await product(vendorId, engine), runId = await run(vendorId, p, { ...IDLE, engine });
      const versionId = await version(runId, 1, engine === 'DETAILED' ? { engine, script: 'x' } : {});
      await insert('photo_model_questions', { id: randomUUID(), run_id: runId, version_id: versionId, position: 0, source: 'CHECK', code: 'COUNT_DIFFERS', kind: 'COUNT', created_at: at(6) });
      expect(await only(p)).toMatchObject({ state: 'READY', openQuestions: expected });
    }
  });
});

describe('OC-37 §6: telling the vendor', () => {
  type Told = [to: string, name: string, model: { kind: string; productId: string; productName: string }, locale: string];
  let mails: Told[];
  const config = (vendorMail: boolean, allowedVendorIds: string[] = [vendorId]) => ({ isTest: true, photoModel: { vendorMail, enabled: true, allowedVendorIds } }) as unknown as AppConfigService;
  const charge = { refund: async () => undefined, take: async () => undefined } as never;
  const store = (vendorMail = true) => new PhotoModelRunStore(prisma, charge, config(vendorMail));
  const sweep = (open?: string[]) => new VendorNoticeSweep(prisma, { sendVendorPhotoModel: async (...mail: Told) => { mails.push(mail); } } as unknown as MailService, config(true, open));
  const notices = async (runId: string) => (await db.query('SELECT kind, status FROM photo_model_notices WHERE run_id = $1 ORDER BY created_at', [runId])).rows as { kind: string; status: string }[];
  const member = async (role: 'OWNER' | 'MEMBER', over: Row = {}, vendorOf = vendorId) => {
    const id = randomUUID();
    made.users.push(id);
    await insert('users', { id, email: `oc37-${role.toLowerCase()}-${id}@example.test`, password_hash: 'x', role: 'VENDOR_USER', name: role, email_verified: true, updated_at: new Date(), ...over });
    await insert('vendor_members', { id: randomUUID(), vendor_id: vendorOf, user_id: id, role });
    return id;
  };
  /** A run whose three claims are used up: `failInterrupted` ends its round. */
  const spent = (productId: string, over: Row = {}) => run(vendorId, productId, { attempts: 3, ...over });
  const mailed = (userId: string) => mails.filter(([to]) => to.includes(userId)).map(([, , model]) => model.kind);

  beforeEach(async () => { mails = []; await db.query('DELETE FROM photo_model_notices'); });

  it('a round that ends with a version, with an earlier one, or with nothing: one notice each, told once', async () => {
    const owner = await member('OWNER');
    const [a, b, c] = [await product(vendorId, 'A'), await product(vendorId, 'B'), await product(vendorId, 'C')];
    const roundId = randomUUID(), leaseToken = randomUUID();
    const done = await run(vendorId, a, { status: 'RUNNING', step: 'RENDER', round_id: roundId, lease_token: leaseToken, lease_until: new Date(Date.now() + 3_600_000), attempts: 1 });
    await version(done, 1, { round_id: roundId });
    expect(await store().finishRound({ id: done, leaseToken } as ClaimedRun)).not.toBeNull();
    const later = await run(vendorId, b, { ...IDLE });
    const first = await version(later, 1);
    await db.query(`UPDATE photo_model_runs SET status = 'PENDING', step = 'PREPARE', round_id = $2, round_origin = 'PHOTOS_ADDED', round_base_version_id = $3, attempts = 3 WHERE id = $1`, [later, randomUUID(), first]);
    const failed = await spent(c);
    await store().failInterrupted();
    expect([await notices(done), await notices(later), await notices(failed)]).toEqual([[{ kind: 'READY', status: 'PENDING' }], [{ kind: 'ROUND_FAILED', status: 'PENDING' }], [{ kind: 'FAILED', status: 'PENDING' }]]);
    // Two sweeps at once (two API processes): each notice goes out once.
    await Promise.all([sweep().runOnce(), sweep().runOnce()]);
    await sweep().runOnce();
    expect(mailed(owner).sort()).toEqual(['FAILED', 'READY', 'ROUND_FAILED']);
    expect(mails.find(([, , model]) => model.kind === 'READY')!.slice(1)).toEqual(['OWNER', { kind: 'READY', productId: a, productName: 'A' }, 'tr']);
  });

  it('writes nothing while the switch is off', async () => {
    const id = await spent(await product(vendorId, 'Off'));
    await store(false).failInterrupted();
    expect(await notices(id)).toEqual([]);
  });

  it('tells who started the run while still a member, else the owner; nobody outside the vendor, closed, or of a store not approved', async () => {
    const owner = await member('OWNER');
    const starter = await member('MEMBER');
    const suspended = await member('MEMBER', { status: 'SUSPENDED' });
    const outsider = await member('OWNER', {}, await vendor());
    for (const startedBy of [starter, suspended, outsider]) {
      await spent(await product(vendorId, 'P'), { started_by_id: startedBy });
    }
    await store().failInterrupted();
    await sweep().runOnce();
    expect([mailed(starter), mailed(owner), mailed(suspended), mailed(outsider)]).toEqual([['FAILED'], ['FAILED', 'FAILED'], [], []]);

    mails = [];
    const id = await spent(await product(vendorId, 'Q'));
    await store().failInterrupted();
    await db.query(`UPDATE vendor_profiles SET status = 'SUSPENDED' WHERE id = $1`, [vendorId]);
    await sweep().runOnce();
    expect(mails).toEqual([]);
    expect(await notices(id)).toEqual([{ kind: 'FAILED', status: 'SKIPPED' }]);
  });

  it('a failed answers round tells who answered, though the answers are taken back; an unverified address is passed over', async () => {
    const [owner, starter, answerer] = [await member('OWNER'), await member('MEMBER', { email_verified: false }), await member('MEMBER')];
    const productId = await product(vendorId, 'Answers');
    const id = await run(vendorId, productId, { ...IDLE, started_by_id: starter });
    const first = await version(id, 1);
    const roundId = randomUUID();
    await insert('photo_model_questions', { id: randomUUID(), run_id: id, version_id: first, position: 0, code: 'COUNT_DIFFERS', source: 'CHECK', kind: 'COUNT', status: 'ANSWERED', answer: '{}', answered_at: at(6), answered_by_id: answerer, answer_round_id: roundId });
    await db.query(`UPDATE photo_model_runs SET status = 'PENDING', step = 'PREPARE', round_id = $2, round_origin = 'ANSWER', round_base_version_id = $3, attempts = 3 WHERE id = $1`, [id, roundId, first]);
    await spent(await product(vendorId, 'Start'), { started_by_id: starter });
    await store().failInterrupted();
    await sweep().runOnce();
    expect([mailed(answerer), mailed(starter), mailed(owner)]).toEqual([['ROUND_FAILED'], [], ['FAILED']]);
  });

  it('tells nobody of a vendor the feature is no longer open for', async () => {
    await member('OWNER');
    const id = await spent(await product(vendorId, 'Closed'));
    await store().failInterrupted();
    expect(await sweep([]).runOnce()).toEqual({ sent: 0, skipped: 1 });
    expect(await notices(id)).toEqual([{ kind: 'FAILED', status: 'SKIPPED' }]);
  });

  it('says nothing that is no longer so: another round, an accept, a newer run, a deleted product, a day-old notice', async () => {
    await member('OWNER');
    const ready = async (name: string, over: Row = {}) => {
      const productId = await product(vendorId, name);
      const id = await run(vendorId, productId, { ...IDLE, ...over });
      await insert('photo_model_notices', { round_id: randomUUID(), run_id: id, kind: 'READY', created_at: new Date() });
      return { id, productId };
    };
    await ready('working', { status: 'PENDING', step: 'PREPARE', round_id: randomUUID(), round_origin: 'FIRST' });
    await ready('accepted', { status: 'ACCEPTED' });
    const newer = await ready('newer', { status: 'CANCELLED', failure_code: 'CANCELLED_BY_VENDOR', finished_at: new Date() });
    await run(vendorId, newer.productId, { created_at: at(30) });
    const gone = await ready('gone');
    await db.query('UPDATE products SET deleted_at = now() WHERE id = $1', [gone.productId]);
    const old = await ready('old');
    await db.query(`UPDATE photo_model_notices SET created_at = now() - interval '25 hours' WHERE run_id = $1`, [old.id]);
    expect(await sweep().runOnce()).toEqual({ sent: 0, skipped: 5 });
    await ready('fresh');
    expect(await sweep().runOnce()).toEqual({ sent: 1, skipped: 0 });
    expect(mails.map(([, , model]) => model.productName)).toEqual(['fresh']);
  });
});
