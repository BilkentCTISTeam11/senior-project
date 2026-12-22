import { Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import sharp from 'sharp';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';
import type { EvidenceStorage } from '../storage/evidence-storage.service';
import { TenantGuard } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import type { AppConfigService } from '../config/app-config.service';
import { type ConsentPolicy, type ConsentTexts, DEFAULT_CONSENT_POLICY, legalConsentTexts } from '../users/consent';
import { DRAFT_ERA_SHA, objectCaptureTextSha } from '../../test/helpers/object-capture-texts';
import { VendorCaptureEvidenceController, VendorCaptureEvidenceWithdrawController } from './capture-evidence.controller';
import { CaptureEvidenceService, EVIDENCE_PRODUCT_LIMIT } from './capture-evidence.service';
import { LIVE_EVIDENCE } from './evidence-sql';

// ───────────────────────────── an in-memory stand-in for the SQL the service sends ─────────────────────────────
type Ev = {
  id: string; vendor_id: string | null; product_id: string | null; asset_id: string | null; uploaded_by_id: string | null;
  frame_count: number; frames: unknown[]; consent_version: number; created_at: number; expires_at: number;
  purge_lease_until: number | null; purged_at: number | null; purpose?: string;
};
type Product = { id: string; kind: string; vendor_id: string; deleted_at: Date | null; name: string };
/** `raw_object_key` and `version`: the scan's versions (review M1); a fixture without them is its scan's only version. */
type Asset = { id: string; product_id: string; status: string; tier: string; repair_source_asset_id: string | null; raw_object_key?: string | null; version?: number };
/** `scanRootsOf`'s text, as the service must state it (review M1: the SQL's own conditions are pinned, not re-implemented). */
const SCAN_ROOTS_SQL = 'SELECT s.id FROM assets_3d h JOIN assets_3d s ON s.product_id = h.product_id AND s.repair_source_asset_id IS NULL AND (s.id = h.id OR s.raw_object_key = h.raw_object_key) WHERE h.id = ?';
const NEWEST_ROOT_SQL = 'SELECT n.id, n.status, n.tier, n.repair_source_asset_id FROM assets_3d o JOIN assets_3d n ON n.product_id = o.product_id AND n.raw_object_key = o.raw_object_key '
  + "WHERE o.id = ? AND o.repair_source_asset_id IS NULL AND n.repair_source_asset_id IS NULL AND n.status <> 'FAILED' AND n.version > o.version ORDER BY n.version DESC LIMIT 1";
const DAY = 86_400_000;
/** The version the shipped policy lets a vendor grant (OC-08 part 4); the fixtures' users hold an active row of it. */
const OC_VERSION = DEFAULT_CONSENT_POLICY.latest.OBJECT_CAPTURE;
/**
 * A granted row carries the hash of the text that was shown; one without it predates 08a and is not a grant. A fixture row that
 * names no hash gets the shipped text's of its version and locale (as a grant through the route would), since the OC-08d consent
 * review only rows matching a grantable text count; a version with no text gets a hash no text has.
 */
const GRANTED_SHA = 'a'.repeat(64);
type ConsentRow = { userId: string; type: string; textVersion: number | null; withdrawnAt: Date | null; textSha256?: string | null; locale?: string };
const shaOf = (row: ConsentRow): string | null => {
  if (row.textSha256 !== undefined) return row.textSha256;
  if (row.textVersion === null || row.type !== 'OBJECT_CAPTURE') return GRANTED_SHA;
  try { return objectCaptureTextSha(row.textVersion, (row.locale ?? 'tr') as 'tr' | 'en'); } catch { return GRANTED_SHA; }
};

function fakeDb() {
  let clock = Date.parse('2026-11-13T10:00:00Z');
  const products: Product[] = [];
  const assets: Asset[] = [];
  let evidence: Ev[] = [];
  // OC-08 part 4: both fixture users granted OBJECT_CAPTURE through the consent route; tests withdraw or replace these rows.
  let consents: ConsentRow[] = [
    { userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: OC_VERSION, withdrawnAt: null },
    { userId: 'user-b', type: 'OBJECT_CAPTURE', textVersion: OC_VERSION, withdrawnAt: null },
  ];
  const consentLocks: unknown[] = [];
  const audits: unknown[] = [];
  const events: string[] = [];
  const sqlLog: string[] = [];
  const vendors = new Map<string, { status: string; members: string[] }>([['vendor-a', { status: 'APPROVED', members: ['user-a'] }], ['vendor-b', { status: 'APPROVED', members: ['user-b'] }]]);
  // LIVE_EVIDENCE, as the readers' SQL states it.
  const hooks: { onProductLock?: () => void } = {};
  const live = (e: Ev) => {
    const product = products.find(p => p.id === e.product_id);
    return e.purged_at === null && e.expires_at > clock && e.vendor_id !== null && e.product_id !== null && e.asset_id !== null
      && product !== undefined && product.deleted_at === null && e.frames.length === e.frame_count;
  };
  const out = (e: Ev) => ({ ...e, created_at: new Date(e.created_at), expires_at: new Date(e.expires_at) });
  const expire = (e: Ev) => { e.expires_at = Math.min(e.expires_at, clock); };
  const sqlOf = (strings: TemplateStringsArray | readonly string[]) => strings.join('?').replace(/\s+/g, ' ').trim();
  /** The versions of the scan of root `id` (the fixtures' reading of SCAN_ROOTS_SQL). */
  const scanRoots = (id: string) => {
    const h = assets.find(a => a.id === id);
    if (!h) return [];
    return assets.filter(s => s.product_id === h.product_id && s.repair_source_asset_id === null
      && (s.id === h.id || (h.raw_object_key != null && s.raw_object_key === h.raw_object_key))).map(s => s.id);
  };
  /** A nested `scanRootsOf(id)`: its text is pinned, its id read. */
  const rootsArg = (value: unknown) => {
    const nested = value as { strings: readonly string[]; values: unknown[] };
    expect(sqlOf(nested.strings)).toBe(SCAN_ROOTS_SQL);
    return scanRoots(nested.values[0] as string);
  };

  async function queryRaw(strings: TemplateStringsArray, ...v: unknown[]): Promise<unknown[]> {
    const sql = sqlOf(strings); sqlLog.push(sql);
    if (sql.startsWith('SELECT kind FROM products')) { events.push('lock:product'); hooks.onProductLock?.(); return products.filter(p => p.id === v[0]).map(p => ({ kind: p.kind })); }
    if (sql.startsWith('SELECT vendor_id, deleted_at, kind FROM products')) { events.push('precheck:product'); return products.filter(p => p.id === v[0]); }
    if (sql.startsWith('SELECT vendor_id, deleted_at FROM products')) return products.filter(p => p.id === v[0]);
    if (sql.includes('FROM vendor_profiles v')) { const vendor = vendors.get(v[1] as string); return vendor ? [{ status: vendor.status, member: vendor.members.includes(v[0] as string) }] : []; }
    if (sql.startsWith('SELECT id, status, tier, repair_source_asset_id FROM assets_3d')) {
      events.push(sql.includes('FOR UPDATE') ? 'lock:asset' : 'precheck:asset');
      return assets.filter(a => a.id === v[0] && a.product_id === v[1]);
    }
    if (sql.includes('SET frames = ?')) {
      events.push('db:fill');
      const row = evidence.find(e => e.id === v[1] && e.purged_at === null); if (!row) return [];
      row.frames = JSON.parse(v[0] as string) as unknown[]; row.purge_lease_until = null;
      return [{ expires_at: new Date(row.expires_at), live: row.expires_at > clock }];
    }
    if (sql.startsWith('SELECT id FROM assets_3d WHERE repair_source_asset_id')) return assets.filter(a => a.repair_source_asset_id === v[0] && a.status === 'VALIDATED');
    if (sql.startsWith('SELECT n.id')) {
      expect(sql).toBe(NEWEST_ROOT_SQL);
      events.push('newest-root');
      const o = assets.find(a => a.id === v[0]);
      if (!o || o.repair_source_asset_id !== null || o.raw_object_key == null) return [];
      return assets.filter(n => n.product_id === o.product_id && n.raw_object_key === o.raw_object_key && n.repair_source_asset_id === null
        && n.status !== 'FAILED' && (n.version ?? 1) > (o.version ?? 1)).sort((a, b) => (b.version ?? 1) - (a.version ?? 1)).slice(0, 1);
    }
    if (sql.includes('AS live')) {
      // OC-10a: the 20-set limit is the scan sets' own.
      expect(sql).toContain("AND purpose = 'SCAN_FRAMES'");
      return [{ live: evidence.filter(e => e.product_id === v[0] && (e.purpose ?? 'SCAN_FRAMES') === 'SCAN_FRAMES' && e.purged_at === null && e.expires_at > clock).length }];
    }
    if (sql.startsWith('INSERT INTO capture_evidence')) {
      events.push('db:insert');
      const [id, vendor_id, product_id, asset_id, uploaded_by_id, frame_count, consent_version] = v as [string, string, string, string, string, number, number];
      const row: Ev = { id, vendor_id, product_id, asset_id, uploaded_by_id, frame_count, frames: [], consent_version, created_at: clock, expires_at: clock + 30 * DAY, purge_lease_until: clock + 600_000, purged_at: null };
      evidence.push(row); return [{ id, expires_at: new Date(row.expires_at) }];
    }
    if (sql.includes('RETURNING id, product_id, asset_id, frame_count')) {
      const row = evidence.find(e => e.id === v[0]); if (!row) return []; expire(row); return [row];
    }
    if (sql.includes('WHERE id = ? AND vendor_id = ? RETURNING id')) {
      const row = evidence.find(e => e.id === v[0] && e.vendor_id === v[1]); if (!row) return []; expire(row); events.push('db:withdraw'); return [{ id: row.id }];
    }
    if (sql.includes('FROM capture_evidence e LEFT JOIN products p') && sql.includes('COALESCE')) {
      expect(v[2]).toBe(LIVE_EVIDENCE);
      const root = assets.find(a => a.id === v[0])?.repair_source_asset_id ?? v[1];
      return evidence.filter(e => e.asset_id === root && live(e)).map(out);
    }
    if (sql.includes('FROM capture_evidence e LEFT JOIN products p') && sql.includes('WHERE e.id = ?')) {
      expect(v[1]).toBe(LIVE_EVIDENCE);
      return evidence.filter(e => e.id === v[0] && live(e)).map(out);
    }
    throw new Error(`unexpected query: ${sql}`);
  }
  async function executeRaw(strings: TemplateStringsArray, ...v: unknown[]): Promise<number> {
    const sql = sqlOf(strings); sqlLog.push(sql);
    if (sql.startsWith('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))')) { events.push('lock:consent'); consentLocks.push(v[0]); return 1; }
    if (sql.includes('WHERE asset_id IN (?)')) {
      // Review M1: every version of the scan; the statement's own filters are pinned.
      expect(sql).toBe("UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now())) WHERE asset_id IN (?) AND purged_at IS NULL AND expires_at > now()");
      events.push('db:expire-asset');
      const roots = rootsArg(v[0]);
      const rows = evidence.filter(e => e.asset_id !== null && roots.includes(e.asset_id) && e.purged_at === null && e.expires_at > clock); rows.forEach(expire); return rows.length;
    }
    if (sql.includes('WHERE uploaded_by_id = ?')) {
      const rows = evidence.filter(e => e.uploaded_by_id === v[0] && e.purged_at === null && e.expires_at > clock); rows.forEach(expire); return rows.length;
    }
    if (sql.includes('purge_lease_until = NULL WHERE id = ?')) {
      events.push('db:expire-id');
      const row = evidence.find(e => e.id === v[0]); if (!row) return 0; expire(row); row.purge_lease_until = null; return 1;
    }
    throw new Error(`unexpected statement: ${sql}`);
  }
  const userConsent = {
    findMany: vi.fn(async (q: { where: { userId: string; type: string; withdrawnAt: null; textSha256?: { not: null } } }) => {
      events.push('consent:read');
      expect(q.where.withdrawnAt).toBeNull();
      // The service must ask only for rows written by a grant.
      expect(q.where.textSha256).toEqual({ not: null });
      return structuredClone(consents.filter(c => c.userId === q.where.userId && c.type === q.where.type && c.withdrawnAt === null && shaOf(c) !== null))
        .map(c => ({ ...c, locale: c.locale ?? 'tr', textSha256: shaOf(c) }));
    }),
    // The upload must never write a consent row (OC-08 part 4): any write fails the test.
    create: vi.fn(async () => { throw new Error('the evidence upload wrote a consent row'); }),
    updateMany: vi.fn(async () => { throw new Error('the evidence service changed a consent row'); }),
  };
  const adminAuditLog = { create: vi.fn(async (q: { data: unknown }) => { audits.push(q.data); return q.data; }) };
  const client = {
    $queryRaw: vi.fn(queryRaw), $executeRaw: vi.fn(executeRaw), userConsent, adminAuditLog,
    product: { findFirst: vi.fn(async (q: { where: { id: string; deletedAt: null } }) => { const p = products.find(x => x.id === q.where.id && x.deleted_at === null); return p ? { id: p.id, vendorId: p.vendor_id, kind: p.kind, name: p.name, deletedAt: null } : null; }) },
    tenantAccessLog: { create: vi.fn(async () => undefined) },
  };
  const prisma = {
    ...client,
    $transaction: vi.fn(async <T>(fn: (tx: typeof client) => Promise<T>) => {
      const snapshot = { evidence: structuredClone(evidence), consents: structuredClone(consents), audits: audits.length };
      try { return await fn(client); }
      catch (error) { evidence = snapshot.evidence; consents = snapshot.consents; audits.splice(snapshot.audits); throw error; }
    }),
  };
  return {
    prisma, products, assets, audits, events, sqlLog, vendors, hooks, consentLocks,
    get evidence() { return evidence; }, get consents() { return consents; },
    setConsents(rows: ConsentRow[]) { consents = rows; },
    advance(ms: number) { clock += ms; },
    product(over: Partial<Product> = {}) { const p: Product = { id: randomUUID(), kind: 'OBJECT', vendor_id: 'vendor-a', deleted_at: null, name: 'Koltuk', ...over }; products.push(p); return p; },
    asset(productId: string, over: Partial<Asset> = {}) { const a: Asset = { id: randomUUID(), product_id: productId, status: 'ADMIN_REVIEW', tier: 'TIER3_VENDOR_SCAN', repair_source_asset_id: null, ...over }; assets.push(a); return a; },
  };
}

function fakeStorage(enabled = true) {
  const writes: { evidenceId: string; frame: number; bytes: number }[] = [];
  const objects = new Map<string, Buffer>();
  const storage = {
    enabled,
    putEvidence: vi.fn(async (evidenceId: string, frame: number, body: Buffer) => { writes.push({ evidenceId, frame, bytes: body.length }); objects.set(`${evidenceId}/${frame}`, body); }),
    getEvidence: vi.fn(async (evidenceId: string, frame: number) => { const data = objects.get(`${evidenceId}/${frame}`); if (!data) throw new Error('missing'); return data; }),
    deleteEvidence: vi.fn(async () => undefined),
  };
  return { storage, writes, objects };
}

let jpeg: Buffer;
let png: Buffer;
beforeAll(async () => {
  jpeg = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#a49482' } }).jpeg().toBuffer();
  // `png` names the second frame of the fixtures; frames are JPEG only now (review item 1).
  png = await sharp({ create: { width: 200, height: 100, channels: 3, background: '#556677' } }).jpeg().toBuffer();
});
afterEach(() => { vi.restoreAllMocks(); });

function setup(options: { enabled?: boolean; policy?: ConsentPolicy; texts?: ConsentTexts; production?: boolean } = {}) {
  const db = fakeDb();
  const s = fakeStorage(options.enabled ?? true);
  const audit = { record: vi.fn((entry: { actorId: string; action: string; targetType: string; targetId: string; metadata?: unknown }, tx: { adminAuditLog: { create: (q: { data: unknown }) => Promise<unknown> } }) => tx.adminAuditLog.create({ data: entry })) };
  const service = new CaptureEvidenceService(
    db.prisma as unknown as PrismaService, s.storage as unknown as EvidenceStorage, audit as unknown as AuditService, options.policy ?? DEFAULT_CONSENT_POLICY,
    options.texts ?? legalConsentTexts, { isProduction: options.production ?? false } as AppConfigService,
  );
  const product = db.product();
  const asset = db.asset(product.id);
  const user = { id: 'user-a', role: 'VENDOR_USER' } as AuthUser;
  const upload = (over: Partial<Parameters<CaptureEvidenceService['upload']>[0]> = {}) =>
    service.upload({ vendorId: 'vendor-a', productId: product.id, assetId: asset.id, userId: user.id, frames: [jpeg, png], ...over });
  return { db, ...s, audit, service, product, asset, user, upload };
}

async function rejection(promise: Promise<unknown>) {
  try { await promise; } catch (error) { return error as { status: number; response: { code: string } }; }
  throw new Error('expected a rejection');
}

/** Every string any logger received during `run`. */
async function logged(run: () => Promise<unknown>): Promise<string> {
  const lines: unknown[] = [];
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) {
    vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => { lines.push(args); });
    vi.spyOn(Logger, level).mockImplementation((...args: unknown[]) => { lines.push(args); });
  }
  const consoleSpy = (['log', 'warn', 'error', 'info', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args); }));
  try { await run().catch(() => undefined); } finally { consoleSpy.forEach(spy => spy.mockRestore()); }
  return JSON.stringify(lines, (_key, value: unknown) => (Buffer.isBuffer(value) ? `<buffer ${value.length}>` : value));
}

const LEAK = /evidence\/|https?:\/\/|\.jpg/;

describe('OC-05 upload: order of writes', () => {
  it('writes the row first (under the product, then the asset lock), then the objects, then the frame list', async () => {
    const f = setup();
    const result = await f.upload();
    // The consent is read (never written) unlocked before any decode, then again under the consent lock, after the asset lock
    // and before the first capture_evidence statement.
    // Review M1: the scan's newest version is looked up after the asset is read (unlocked) and after its lock.
    expect(f.db.events).toEqual(['precheck:product', 'precheck:asset', 'newest-root', 'consent:read', 'lock:product', 'lock:asset', 'newest-root', 'lock:consent', 'consent:read', 'db:expire-asset', 'db:insert', 'db:fill']);
    expect(result.assetId).toBe(f.asset.id);
    expect(f.db.consentLocks).toEqual(['consent:user-a']);
    expect(f.storage.putEvidence.mock.invocationCallOrder[0]).toBeGreaterThan(f.db.prisma.$transaction.mock.invocationCallOrder[0]!);
    expect(f.writes.map(w => [w.evidenceId, w.frame])).toEqual([[result.id, 0], [result.id, 1]]);
    const row = f.db.evidence[0]!;
    expect(row).toMatchObject({ id: result.id, vendor_id: 'vendor-a', product_id: f.product.id, asset_id: f.asset.id, uploaded_by_id: 'user-a', frame_count: 2, consent_version: OC_VERSION, purge_lease_until: null });
    expect(row.frames).toEqual([
      { width: 320, height: 240, bytes: f.writes[0]!.bytes, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
      { width: 200, height: 100, bytes: f.writes[1]!.bytes, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ]);
    expect(result).toEqual({ id: row.id, assetId: f.asset.id, frames: 2, expiresAt: new Date(row.expires_at).toISOString() });
    expect(Object.keys(result).sort()).toEqual(['assetId', 'expiresAt', 'frames', 'id']);
    // The insert takes both timestamps from the database clock in one statement.
    expect(f.db.sqlLog.find(sql => sql.startsWith('INSERT'))).toMatch(/now\(\), now\(\) \+ interval '30 days'/);
  });

  it('never writes an object when the row was refused, and no object before the row exists', async () => {
    const f = setup();
    f.asset.status = 'VALIDATED';
    await rejection(f.upload());
    expect(f.storage.putEvidence).not.toHaveBeenCalled();
    expect(f.db.evidence).toEqual([]);
  });

  it('a failed object write leaves an expired row (the sweep removes what was written) and answers 503', async () => {
    const f = setup();
    f.storage.putEvidence.mockImplementationOnce(async () => undefined).mockImplementationOnce(async () => { throw new Error('boom'); });
    const error = await rejection(f.upload());
    expect(error).toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
    const row = f.db.evidence[0]!;
    expect(row.expires_at).toBeLessThanOrEqual(row.created_at);
    expect(row.purge_lease_until).toBeNull();
    expect(row.frames).toEqual([]);
    expect(f.db.events.slice(-1)).toEqual(['db:expire-id']);
  });

  it('a failed frame-list write also expires the row', async () => {
    const f = setup();
    const original = f.db.prisma.$queryRaw.getMockImplementation()!;
    f.db.prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join('?').includes('SET frames')) throw new Error('db down');
      return original(strings, ...values);
    });
    expect(await rejection(f.upload())).toMatchObject({ status: 503 });
    expect(f.db.evidence[0]!.expires_at).toBeLessThanOrEqual(f.db.evidence[0]!.created_at);
  });

  it('answers 503 EVIDENCE_STORAGE_UNAVAILABLE when evidence is off, before decoding or writing anything', async () => {
    const f = setup({ enabled: false });
    expect(await rejection(f.upload())).toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
    expect(f.db.prisma.$transaction).not.toHaveBeenCalled();
    expect(f.storage.putEvidence).not.toHaveBeenCalled();
  });

  it('refuses the whole request when one frame is not an image (no row, no object)', async () => {
    const f = setup();
    const error = await rejection(f.upload({ frames: [jpeg, Buffer.from('not an image at all')] }));
    expect(error).toMatchObject({ status: 400, response: { code: 'IMAGE_FORMAT', details: { frame: 1 } } });
    const truncated = await rejection(f.upload({ frames: [jpeg.subarray(0, Math.floor(jpeg.length / 2))] }));
    expect(truncated).toMatchObject({ status: 400, response: { code: 'IMAGE_INVALID' } });
    expect(f.db.evidence).toEqual([]);
    expect(f.storage.putEvidence).not.toHaveBeenCalled();
  });

  it('needs 1-12 frames', async () => {
    const f = setup();
    expect(await rejection(f.upload({ frames: [] }))).toMatchObject({ status: 400, response: { code: 'FRAMES_COUNT' } });
    expect(await rejection(f.upload({ frames: Array.from({ length: 13 }, () => jpeg) }))).toMatchObject({ status: 400, response: { code: 'FRAMES_COUNT' } });
  });
});

describe('OC-08 part 4 upload: the consent is required, read and never written', () => {
  const noConsentWritten = (f: ReturnType<typeof setup>) => {
    expect(f.db.prisma.userConsent.create).not.toHaveBeenCalled();
    expect(f.db.prisma.userConsent.updateMany).not.toHaveBeenCalled();
  };

  it.each([
    ['no row at all', []],
    ['only a withdrawn row', [{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: OC_VERSION, withdrawnAt: new Date() }]],
    ['only another user\'s row', [{ userId: 'user-b', type: 'OBJECT_CAPTURE', textVersion: OC_VERSION, withdrawnAt: null }]],
    ['only a row of another type', [{ userId: 'user-a', type: 'OBJECT_PHOTOS', textVersion: OC_VERSION, withdrawnAt: null }]],
    // Written by the upload itself before 08a, from a number the client sent: never a grant.
    ['only a row without the text\'s hash', [{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: OC_VERSION, withdrawnAt: null, textSha256: null }]],
  ] as [string, ConsentRow[]][])('400 OBJECT_CAPTURE_CONSENT_REQUIRED with %s, before decoding a frame; no set, no object, no consent row', async (_label, rows) => {
    const f = setup();
    f.db.setConsents(rows);
    const error = await rejection(f.upload({ frames: [Buffer.from('not a jpeg')] }));
    expect(error).toMatchObject({ status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_REQUIRED', details: { requiredVersion: DEFAULT_CONSENT_POLICY.required.OBJECT_CAPTURE, latestVersion: DEFAULT_CONSENT_POLICY.latest.OBJECT_CAPTURE } } });
    expect(f.db.prisma.$transaction).not.toHaveBeenCalled();
    expect(f.db.evidence).toEqual([]);
    expect(f.storage.putEvidence).not.toHaveBeenCalled();
    expect(f.db.consents).toEqual(rows);
    noConsentWritten(f);
  });

  it('400 OBJECT_CAPTURE_CONSENT_OUTDATED when the only active row is below the required version', async () => {
    const policy: ConsentPolicy = { required: { ...DEFAULT_CONSENT_POLICY.required, OBJECT_CAPTURE: 2 }, latest: { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: 2 } };
    const f = setup({ policy });
    f.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 1, withdrawnAt: null }]);
    expect(await rejection(f.upload())).toMatchObject({ status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_OUTDATED', details: { requiredVersion: 2, latestVersion: 2 } } });
    f.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: null, withdrawnAt: null }]);
    expect(await rejection(f.upload())).toMatchObject({ status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_OUTDATED' } });
    expect(f.db.evidence).toEqual([]);
    noConsentWritten(f);
  });

  it('OC-10a part 2c: under the shipped policy (required 1, latest 3) a person who holds only version 1 still uploads scan frames, and the set records 1', async () => {
    expect(DEFAULT_CONSENT_POLICY).toMatchObject({ required: { OBJECT_CAPTURE: 1 }, latest: { OBJECT_CAPTURE: 3 } });
    const f = setup();
    f.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 1, withdrawnAt: null }]);
    await expect(f.upload()).resolves.toMatchObject({ frames: 2 });
    expect(f.db.evidence[0]!.consent_version).toBe(1);
    await expect(f.service.assertObjectCaptureConsent('user-a')).resolves.toBe(1);
    // The same grant is OUTDATED for product photos only, and the answer names the version to grant.
    expect(await rejection(f.service.assertObjectCaptureConsent('user-a', 'PRODUCT_PHOTOS')))
      .toMatchObject({ status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_OUTDATED', details: { requiredVersion: 2, latestVersion: 3 } } });
    // A version 2 grant (made before v3, OC-28 §10 way B) still satisfies both purposes: nobody is asked again.
    f.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 2, withdrawnAt: null }]);
    await expect(f.service.assertObjectCaptureConsent('user-a', 'SCAN_FRAMES')).resolves.toBe(2);
    await expect(f.service.assertObjectCaptureConsent('user-a', 'PRODUCT_PHOTOS')).resolves.toBe(2);
    // A new grant (version 3) satisfies both purposes too.
    f.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 3, withdrawnAt: null }]);
    await expect(f.service.assertObjectCaptureConsent('user-a', 'SCAN_FRAMES')).resolves.toBe(3);
    await expect(f.service.assertObjectCaptureConsent('user-a', 'PRODUCT_PHOTOS')).resolves.toBe(3);
    noConsentWritten(f);
  });

  it('copies the version of the newest current row to the set and writes no consent row, on every upload', async () => {
    const policy: ConsentPolicy = { required: { ...DEFAULT_CONSENT_POLICY.required, OBJECT_CAPTURE: 1 }, latest: { ...DEFAULT_CONSENT_POLICY.latest, OBJECT_CAPTURE: 2 } };
    const f = setup({ policy });
    const rows = [
      { userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 1, withdrawnAt: null },
      { userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 2, withdrawnAt: null },
    ];
    f.db.setConsents(structuredClone(rows));
    await f.upload();
    await f.upload();
    expect(f.db.evidence.map(e => e.consent_version)).toEqual([2, 2]);
    expect(f.db.consents).toEqual(rows);
    noConsentWritten(f);
  });

  describe('OC-08d consent review: only a grant of a text that can be granted now counts (version, locale and sha256)', () => {
    const outdated = { status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_OUTDATED' } };

    it('a row with a draft-era sha (same version, the wording changed at release) is OUTDATED for both purposes, and nothing is taken in', async () => {
      const f = setup();
      f.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 2, withdrawnAt: null, textSha256: DRAFT_ERA_SHA }]);
      expect(await rejection(f.upload({ frames: [Buffer.from('not a jpeg')] }))).toMatchObject(outdated);
      expect(f.db.prisma.$transaction).not.toHaveBeenCalled();
      expect(await rejection(f.service.assertObjectCaptureConsent('user-a', 'SCAN_FRAMES'))).toMatchObject(outdated);
      expect(await rejection(f.service.assertObjectCaptureConsent('user-a', 'PRODUCT_PHOTOS'))).toMatchObject(outdated);
      expect(f.db.evidence).toEqual([]);
      expect(f.storage.putEvidence).not.toHaveBeenCalled();
      // The shipped text's sha of the same version goes on.
      f.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 2, withdrawnAt: null, textSha256: objectCaptureTextSha(2, 'tr') }]);
      await expect(f.upload()).resolves.toMatchObject({ frames: 2 });
    });

    it('a sha of the other locale, or a locale whose text is not grantable, is OUTDATED', async () => {
      const f = setup();
      f.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 2, withdrawnAt: null, locale: 'en', textSha256: objectCaptureTextSha(2, 'tr') }]);
      expect(await rejection(f.service.assertObjectCaptureConsent('user-a'))).toMatchObject(outdated);
      // Only tr released, in production: an en grant does not count, a tr grant does.
      const texts: ConsentTexts = { sha256: legalConsentTexts.sha256, approved: (_type, _version, locale) => locale === 'tr' };
      const p = setup({ texts, production: true });
      p.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 2, withdrawnAt: null, locale: 'en' }]);
      expect(await rejection(p.service.assertObjectCaptureConsent('user-a', 'PRODUCT_PHOTOS'))).toMatchObject(outdated);
      p.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 2, withdrawnAt: null, locale: 'tr' }]);
      await expect(p.service.assertObjectCaptureConsent('user-a', 'PRODUCT_PHOTOS')).resolves.toBe(2);
    });

    it('as shipped in production (v3 released on 2026-12-20, v1 and v2 still drafts): a v3 grant counts, a v2 grant is OUTDATED', async () => {
      const f = setup({ production: true });
      f.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 3, withdrawnAt: null }]);
      await expect(f.service.assertObjectCaptureConsent('user-a', 'PRODUCT_PHOTOS')).resolves.toBe(3);
      f.db.setConsents([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: 2, withdrawnAt: null }]);
      expect(await rejection(f.service.assertObjectCaptureConsent('user-a'))).toMatchObject(outdated);
    });

    it('the locked re-check applies the same match (a row whose sha changes between the cheap check and the lock is refused)', async () => {
      const f = setup();
      f.db.hooks.onProductLock = () => { f.db.consents[0]!.textSha256 = DRAFT_ERA_SHA; };
      expect(await rejection(f.upload())).toMatchObject(outdated);
      expect(f.db.evidence).toEqual([]);
      expect(f.storage.putEvidence).not.toHaveBeenCalled();
    });
  });

  it('the locked re-check refuses a consent withdrawn between the cheap check and the lock (no set, no object)', async () => {
    const f = setup();
    f.db.hooks.onProductLock = () => { f.db.consents[0]!.withdrawnAt = new Date(); };
    expect(await rejection(f.upload())).toMatchObject({ status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_REQUIRED' } });
    expect(f.db.evidence).toEqual([]);
    expect(f.storage.putEvidence).not.toHaveBeenCalled();
    expect(f.db.events.indexOf('lock:consent')).toBeGreaterThan(f.db.events.indexOf('lock:asset'));
  });
});

describe('OC-08 part 4: expiring the live sets of a user (the OBJECT_CAPTURE withdrawal)', () => {
  it('expires every live set the user uploaded, inside the caller\'s transaction client, and no set of another user; a repeat expires none', async () => {
    const f = setup();
    const a = await f.upload();
    const other = f.db.asset(f.product.id);
    const b = await f.upload({ assetId: other.id });
    const productB = f.db.product({ vendor_id: 'vendor-b' });
    const assetB = f.db.asset(productB.id);
    const foreign = await f.service.upload({ vendorId: 'vendor-b', productId: productB.id, assetId: assetB.id, userId: 'user-b', frames: [jpeg] });
    const viaTx: string[] = [];
    const before = f.db.prisma.$executeRaw.mock.calls.length;
    const tx = { $executeRaw: (strings: TemplateStringsArray, ...v: unknown[]) => { viaTx.push(strings.join('?')); return f.db.prisma.$executeRaw(strings, ...v); } };
    expect(await f.service.expireLiveSetsOfUser(tx as never, 'user-a')).toBe(2);
    expect(viaTx).toHaveLength(1);
    expect(viaTx[0]).toMatch(/WHERE uploaded_by_id = \? AND purged_at IS NULL AND expires_at > now\(\)/);
    expect(f.db.prisma.$executeRaw.mock.calls.length - before).toBe(1); // the one statement, sent through the caller's client
    await expect(f.service.readFrames(a.id)).rejects.toMatchObject({ status: 404 });
    await expect(f.service.readFrames(b.id)).rejects.toMatchObject({ status: 404 });
    expect(await f.service.readFrames(foreign.id)).toHaveLength(1);
    expect(f.db.evidence.find(e => e.id === foreign.id)!.expires_at).toBeGreaterThan(Date.parse('2026-11-13T10:00:00Z'));
    expect(await f.service.expireLiveSetsOfUser(tx as never, 'user-a')).toBe(0);
    // Expiry only: the sweep deletes objects, this never does.
    expect(f.storage.deleteEvidence).not.toHaveBeenCalled();
    expect(f.db.consents.every(c => c.withdrawnAt === null)).toBe(true);
  });
});

describe('OC-05 upload: the asset re-check under the locks', () => {
  it('refuses an asset of another product (404) without a row', async () => {
    const f = setup();
    const elsewhere = f.db.asset(f.db.product().id);
    expect(await rejection(f.upload({ assetId: elsewhere.id }))).toMatchObject({ status: 404 });
    expect(f.db.evidence).toEqual([]);
  });

  it("refuses another vendor's product inside the transaction (404)", async () => {
    const f = setup();
    const foreign = f.db.product({ vendor_id: 'vendor-b' });
    const scan = f.db.asset(foreign.id);
    expect(await rejection(f.upload({ productId: foreign.id, assetId: scan.id }))).toMatchObject({ status: 404 });
    expect(f.db.evidence).toEqual([]);
  });

  it('refuses a product deleted after the controller looked (404)', async () => {
    const f = setup();
    f.product.deleted_at = new Date();
    expect(await rejection(f.upload())).toMatchObject({ status: 404 });
  });

  it('refuses a repair child and a non-scan tier (400 EVIDENCE_ASSET_INVALID)', async () => {
    const f = setup();
    const child = f.db.asset(f.product.id, { repair_source_asset_id: f.asset.id });
    expect(await rejection(f.upload({ assetId: child.id }))).toMatchObject({ status: 400, response: { code: 'EVIDENCE_ASSET_INVALID' } });
    const team = f.db.asset(f.product.id, { tier: 'TIER1_TEAM' });
    expect(await rejection(f.upload({ assetId: team.id }))).toMatchObject({ status: 400, response: { code: 'EVIDENCE_ASSET_INVALID' } });
    expect(f.db.evidence).toEqual([]);
  });

  it('refuses an approved scan, and a scan whose repair child was approved (409 EVIDENCE_ASSET_APPROVED)', async () => {
    const f = setup();
    f.asset.status = 'VALIDATED';
    expect(await rejection(f.upload())).toMatchObject({ status: 409, response: { code: 'EVIDENCE_ASSET_APPROVED' } });
    const root = f.db.asset(f.product.id, { status: 'REJECTED' });
    f.db.asset(f.product.id, { repair_source_asset_id: root.id, status: 'VALIDATED' });
    expect(await rejection(f.upload({ assetId: root.id }))).toMatchObject({ status: 409, response: { code: 'EVIDENCE_ASSET_APPROVED' } });
    expect(f.db.evidence).toEqual([]);
  });

  it.each(['PENDING', 'CONVERTING', 'VALIDATING', 'ADMIN_REVIEW', 'REJECTED', 'FAILED'])('accepts a root scan in %s', async (status) => {
    const f = setup();
    f.asset.status = status;
    await expect(f.upload()).resolves.toMatchObject({ frames: 2 });
  });

  it('replaces the earlier set of the same asset (one live set per asset)', async () => {
    const f = setup();
    const first = await f.upload();
    const second = await f.upload();
    expect((await f.service.forAsset(f.asset.id)).map(s => s.id)).toEqual([second.id]);
    await expect(f.service.readFrames(first.id)).rejects.toMatchObject({ status: 404 });
  });

  describe('review M1: photos of a scan a size re-check made a newer version of', () => {
    /** v1 rejected for its size, v2 its re-check from the same raw file (status `v2`), optionally v3 (status `v3`). */
    function rechecked(v2: string, v3?: string) {
      const f = setup();
      Object.assign(f.asset, { status: 'REJECTED', raw_object_key: 'raw/scan-1', version: 1 });
      const second = f.db.asset(f.product.id, { status: v2, raw_object_key: 'raw/scan-1', version: 2 });
      const third = v3 ? f.db.asset(f.product.id, { status: v3, raw_object_key: 'raw/scan-1', version: 3 }) : null;
      // Another upload of the product (another raw file) and a repair child sharing the key are not versions of the scan.
      f.db.asset(f.product.id, { status: 'ADMIN_REVIEW', raw_object_key: 'raw/other', version: 4 });
      f.db.asset(f.product.id, { status: 'ADMIN_REVIEW', raw_object_key: 'raw/scan-1', version: 5, repair_source_asset_id: f.asset.id });
      return { ...f, second, third };
    }

    it('an upload addressed to v1 is stored beside v2, which the response names; v1 holds nothing', async () => {
      const f = rechecked('ADMIN_REVIEW');
      const result = await f.upload();
      expect(result.assetId).toBe(f.second.id);
      expect(f.db.evidence.map(e => e.asset_id)).toEqual([f.second.id]);
      expect(await f.service.forAsset(f.asset.id)).toEqual([]);
      expect((await f.service.forAsset(f.second.id)).map(s => s.id)).toEqual([result.id]);
      expect((await f.service.forScan(f.asset.id)).map(s => s.id)).toEqual([result.id]);
    });

    it('an approved v2 refuses it (409 EVIDENCE_ASSET_APPROVED) before any frame is decoded, though v1 is REJECTED', async () => {
      const f = rechecked('VALIDATED');
      expect(await rejection(f.upload({ frames: [Buffer.from('not a jpeg')] }))).toMatchObject({ status: 409, response: { code: 'EVIDENCE_ASSET_APPROVED' } });
      expect(f.db.evidence).toEqual([]);
    });

    it('a FAILED v3 (refused enqueue) is passed over: the photos go to v2', async () => {
      const f = rechecked('REJECTED', 'FAILED');
      expect((await f.upload()).assetId).toBe(f.second.id);
    });

    it('one live set per scan: an upload that lands on v1 expires the set a refused re-check left on a FAILED v2', async () => {
      const f = rechecked('FAILED');
      const onFailed = await f.service.upload({ vendorId: 'vendor-a', productId: f.product.id, assetId: f.second.id, userId: 'user-a', frames: [jpeg] });
      expect(onFailed.assetId).toBe(f.second.id);
      const later = await f.upload();
      expect(later.assetId).toBe(f.asset.id);
      const live = f.db.evidence.filter(e => e.expires_at > Date.parse('2026-11-13T10:00:00Z'));
      expect(live.map(e => e.id)).toEqual([later.id]);
    });

    it('approving v2 expires every set of the scan, on any of its versions, and none of another scan', async () => {
      const f = rechecked('ADMIN_REVIEW', 'FAILED');
      const onV3 = await f.service.upload({ vendorId: 'vendor-a', productId: f.product.id, assetId: f.third!.id, userId: 'user-a', frames: [jpeg] });
      const other = f.db.assets.find(a => a.raw_object_key === 'raw/other')!;
      const otherSet = await f.service.upload({ vendorId: 'vendor-a', productId: f.product.id, assetId: other.id, userId: 'user-a', frames: [jpeg] });
      const onV2 = await f.upload();
      // The FAILED v3 kept its own; the later one went to v2 (one live set per scan expired v3's).
      expect([onV3.assetId, onV2.assetId]).toEqual([f.third!.id, f.second.id]);
      // Put v3's set back to live to show that the approval reaches it as well.
      f.db.evidence.find(e => e.id === onV3.id)!.expires_at = Date.parse('2026-12-13T10:00:00Z');
      const expired = await f.service.expireForApprovedAsset(f.db.prisma as never, { id: f.second.id, repairSourceAssetId: null });
      expect(expired).toBe(2);
      expect((await f.service.forAsset(other.id)).map(s => s.id)).toEqual([otherSet.id]);
    });
  });

  it(`refuses the ${EVIDENCE_PRODUCT_LIMIT + 1}st unexpired set of a product (409 EVIDENCE_LIMIT)`, async () => {
    const f = setup();
    for (let i = 0; i < EVIDENCE_PRODUCT_LIMIT; i++) await f.upload({ assetId: f.db.asset(f.product.id).id, frames: [jpeg] });
    const error = await rejection(f.upload({ assetId: f.db.asset(f.product.id).id, frames: [jpeg] }));
    expect(error).toMatchObject({ status: 409, response: { code: 'EVIDENCE_LIMIT' } });
    expect(f.db.evidence).toHaveLength(EVIDENCE_PRODUCT_LIMIT);
    // A replacement of an existing asset's set still goes through: the earlier set expires first.
    await expect(f.upload({ assetId: f.db.evidence[0]!.asset_id!, frames: [jpeg] })).resolves.toMatchObject({ frames: 1 });
  });

  it('OC-10a: the product\'s photo set does not count towards the scan sets\' limit', async () => {
    const f = setup();
    // A live PRODUCT_PHOTOS set of the product, as the photo-set route stores it (no asset).
    f.db.evidence.push({ id: randomUUID(), vendor_id: 'vendor-a', product_id: f.product.id, asset_id: null, uploaded_by_id: 'user-a', frame_count: 3, frames: [{}, {}, {}], consent_version: 2,
      created_at: Date.parse('2026-11-13T10:00:00Z'), expires_at: Date.parse('2026-12-13T10:00:00Z'), purge_lease_until: null, purged_at: null, purpose: 'PRODUCT_PHOTOS' });
    for (let i = 0; i < EVIDENCE_PRODUCT_LIMIT; i++) await f.upload({ assetId: f.db.asset(f.product.id).id, frames: [jpeg] });
    expect(f.db.evidence).toHaveLength(EVIDENCE_PRODUCT_LIMIT + 1);
    expect((await rejection(f.upload({ assetId: f.db.asset(f.product.id).id, frames: [jpeg] }))).response.code).toBe('EVIDENCE_LIMIT');
  });
});

describe('OC-05 review fixes: cheap checks first, locked re-checks, honest answers', () => {
  it('checks the asset before decoding any frame (an approved scan with a broken frame is 409, not 400)', async () => {
    const f = setup();
    f.asset.status = 'VALIDATED';
    const error = await rejection(f.upload({ frames: [Buffer.from('not a jpeg')] }));
    expect(error).toMatchObject({ status: 409, response: { code: 'EVIDENCE_ASSET_APPROVED' } });
    expect(f.db.events).toEqual(['precheck:product', 'precheck:asset', 'newest-root']);
  });

  it('the locked re-check still refuses an asset approved between the pre-check and the lock', async () => {
    const f = setup();
    f.db.hooks.onProductLock = () => { f.asset.status = 'VALIDATED'; };
    expect(await rejection(f.upload())).toMatchObject({ status: 409, response: { code: 'EVIDENCE_ASSET_APPROVED' } });
    expect(f.db.evidence).toEqual([]);
    expect(f.storage.putEvidence).not.toHaveBeenCalled();
  });

  it.each([
    ['suspended', (f: ReturnType<typeof setup>) => { f.db.vendors.get('vendor-a')!.status = 'SUSPENDED'; }, 'VENDOR_NOT_APPROVED'],
    ['removed from the team', (f: ReturnType<typeof setup>) => { f.db.vendors.get('vendor-a')!.members = []; }, 'VENDOR_MEMBERSHIP_ENDED'],
  ])('re-reads the vendor inside the locked transaction: a vendor %s since the guard ran is refused (403)', async (_label, change, code) => {
    const f = setup();
    f.db.hooks.onProductLock = () => change(f);
    expect(await rejection(f.upload())).toMatchObject({ status: 403, response: { code } });
    expect(f.db.evidence).toEqual([]);
    expect(f.storage.putEvidence).not.toHaveBeenCalled();
  });

  it('answers with the stored expiry; a set expired during the object writes (an approval) is 409 EVIDENCE_EXPIRED, not 201', async () => {
    const f = setup();
    f.storage.putEvidence.mockImplementationOnce(async (evidenceId: string) => {
      await f.service.expireForApprovedAsset(f.db.prisma as never, { id: f.asset.id, repairSourceAssetId: null });
      expect(f.db.evidence.find(e => e.id === evidenceId)!.expires_at).toBeLessThanOrEqual(Date.parse('2026-11-13T10:00:00Z'));
    });
    expect(await rejection(f.upload())).toMatchObject({ status: 409, response: { code: 'EVIDENCE_EXPIRED' } });
    const row = f.db.evidence[0]!;
    expect(row.purge_lease_until).toBeNull(); // the sweep takes it (and the objects written) at once
    expect(await f.service.forAsset(f.asset.id)).toEqual([]);
  });

  it('answers 503 EVIDENCE_BUSY when the decoder stays busy beyond its bound', async () => {
    const f = setup();
    const frames = await import('./evidence-frames');
    vi.spyOn(frames.frameDecoder, 'run').mockRejectedValueOnce(new frames.DecoderBusyError());
    expect(await rejection(f.upload())).toMatchObject({ status: 503, response: { code: 'EVIDENCE_BUSY' } });
    expect(f.db.evidence).toEqual([]);
  });

  it.each([
    ['its product is soft-deleted', (f: ReturnType<typeof setup>) => { f.product.deleted_at = new Date(); }],
    ['its vendor is gone', (f: ReturnType<typeof setup>) => { f.db.evidence[0]!.vendor_id = null; }],
    ['its product is gone', (f: ReturnType<typeof setup>) => { f.db.evidence[0]!.product_id = null; }],
    ['its asset is gone', (f: ReturnType<typeof setup>) => { f.db.evidence[0]!.asset_id = null; }],
  ])('readers return nothing once %s, before the sweep ran', async (_label, change) => {
    const f = setup();
    const set = await f.upload();
    expect(await f.service.forAsset(f.asset.id)).toHaveLength(1);
    change(f);
    expect(f.db.evidence[0]!.purged_at).toBeNull();
    if (f.db.evidence[0]!.asset_id !== null) expect(await f.service.forAsset(f.asset.id)).toEqual([]);
    await expect(f.service.readFrames(set.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe('OC-05 readers and expiry', () => {
  it('an expired set is unreadable through every method before the sweep ran', async () => {
    const f = setup();
    const set = await f.upload();
    expect(await f.service.readFrames(set.id)).toHaveLength(2);
    f.db.advance(30 * DAY);
    expect(f.db.evidence[0]!.purged_at).toBeNull();
    expect(await f.service.forAsset(f.asset.id)).toEqual([]);
    await expect(f.service.readFrames(set.id)).rejects.toMatchObject({ status: 404 });
  });

  it('forAsset of a repair child answers with its root scan\'s set; frames carry no key', async () => {
    const f = setup();
    const set = await f.upload();
    const child = f.db.asset(f.product.id, { repair_source_asset_id: f.asset.id });
    const sets = await f.service.forAsset(child.id);
    expect(sets.map(s => s.id)).toEqual([set.id]);
    expect(JSON.stringify(sets)).not.toMatch(LEAK);
  });

  it('readFrames checks each frame against its recorded hash', async () => {
    const f = setup();
    const set = await f.upload();
    f.objects.set(`${set.id}/1`, Buffer.from('swapped'));
    await expect(f.service.readFrames(set.id)).rejects.toThrow(/does not match/);
  });

  it('readFrames: a storage failure is 503 without the storage error; 404 when the set died meanwhile (OC-08d review m4)', async () => {
    const f = setup();
    const set = await f.upload();
    f.storage.getEvidence.mockRejectedValueOnce(Object.assign(new Error('GET https://bucket.example/evidence/x/00.jpg failed'), { Key: 'evidence/x/00.jpg' }));
    const failed = await rejection(f.service.readFrames(set.id));
    expect(failed).toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
    expect(JSON.stringify(failed)).not.toMatch(LEAK);
    expect((failed as unknown as Error).cause).toBeUndefined();
    f.storage.getEvidence.mockImplementationOnce(async () => { f.db.advance(31 * DAY); throw new Error('NoSuchKey evidence/x/00.jpg'); });
    await expect(f.service.readFrames(set.id)).rejects.toMatchObject({ status: 404 });
  });

  it('readFrames with `only` reads just those frames, in that order; an index the set does not have is 404 without a read', async () => {
    const f = setup();
    const set = await f.upload();
    f.storage.getEvidence.mockClear();
    const frames = await f.service.readFrames(set.id, [1]);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.equals(f.objects.get(`${set.id}/1`)!)).toBe(true);
    expect(f.storage.getEvidence.mock.calls).toEqual([[set.id, 1]]);
    f.storage.getEvidence.mockClear();
    for (const bad of [[2], [-1], [0.5]]) await expect(f.service.readFrames(set.id, bad)).rejects.toMatchObject({ status: 404 });
    expect(f.storage.getEvidence).not.toHaveBeenCalled();
  });

  it('withdrawal by the vendor expires the set; repeating it is fine; another vendor gets 404', async () => {
    const f = setup();
    const set = await f.upload();
    await f.service.withdrawByVendor('vendor-a', set.id);
    await f.service.withdrawByVendor('vendor-a', set.id);
    await expect(f.service.readFrames(set.id)).rejects.toMatchObject({ status: 404 });
    await expect(f.service.withdrawByVendor('vendor-b', set.id)).rejects.toMatchObject({ status: 404 });
  });

  it('expireByAdmin expires the set and records an audit entry without a key or link', async () => {
    const f = setup();
    const set = await f.upload();
    await f.service.expireByAdmin(set.id, 'admin-1');
    expect(f.db.audits).toEqual([{ actorId: 'admin-1', action: 'capture_evidence.expire', targetType: 'capture_evidence', targetId: set.id, metadata: { productId: f.product.id, assetId: f.asset.id, frameCount: 2 } }]);
    expect(JSON.stringify(f.db.audits)).not.toMatch(LEAK);
    await expect(f.service.forAsset(f.asset.id)).resolves.toEqual([]);
    await expect(f.service.expireByAdmin(randomUUID(), 'admin-1')).rejects.toMatchObject({ status: 404 });
  });
});

describe('OC-09 A2 readFrame: one frame of a live set (the admin evidence proxy)', () => {
  it('returns one frame as JPEG with one storage read, not the whole set', async () => {
    const f = setup();
    const set = await f.upload();
    f.storage.getEvidence.mockClear();
    const frame = await f.service.readFrame(set.id, 1);
    expect(frame).toMatchObject({ contentType: 'image/jpeg', width: 200, height: 100 });
    expect(frame.data.equals(f.objects.get(`${set.id}/1`)!)).toBe(true);
    expect(f.storage.getEvidence.mock.calls).toEqual([[set.id, 1]]);
    // Nothing but the bytes, their type and their size: no key, no link.
    expect(Object.keys(frame).sort()).toEqual(['contentType', 'data', 'height', 'width']);
  });

  it('is 404 for a frame number outside the set, without a storage read', async () => {
    const f = setup();
    const set = await f.upload();
    f.storage.getEvidence.mockClear();
    for (const index of [2, 12, -1, 0.5, Number.NaN]) await expect(f.service.readFrame(set.id, index)).rejects.toMatchObject({ status: 404 });
    await expect(f.service.readFrame(randomUUID(), 0)).rejects.toMatchObject({ status: 404 });
    expect(f.storage.getEvidence).not.toHaveBeenCalled();
  });

  it.each<[string, (f: ReturnType<typeof setup>, id: string) => void | Promise<void>]>([
    ['expired', (f) => f.db.advance(30 * DAY)],
    ['withdrawn by the vendor', (f, id) => f.service.withdrawByVendor('vendor-a', id)],
    ['approved (its evidence expired in the approve transaction)', async (f) => { await f.service.expireForApprovedAsset(f.db.prisma as never, { id: f.asset.id, repairSourceAssetId: null }); }],
    ['of a product that was deleted', (f) => { f.product.deleted_at = new Date(); }],
    ['expired by an admin', (f, id) => f.service.expireByAdmin(id, 'admin-1')],
  ])('is 404 for a set that is %s, before the sweep ran and without a storage read', async (_label, kill) => {
    const f = setup();
    const set = await f.upload();
    await kill(f, set.id);
    expect(f.db.evidence[0]!.purged_at).toBeNull();
    f.storage.getEvidence.mockClear();
    await expect(f.service.readFrame(set.id, 0)).rejects.toMatchObject({ status: 404 });
    expect(f.storage.getEvidence).not.toHaveBeenCalled();
  });

  it('a set that dies while its frame is read is 404: the bytes that were read are not returned', async () => {
    const f = setup();
    const set = await f.upload();
    const stored = f.objects.get(`${set.id}/0`)!;
    f.storage.getEvidence.mockImplementationOnce(async () => { await f.service.withdrawByVendor('vendor-a', set.id); return stored; });
    await expect(f.service.readFrame(set.id, 0)).rejects.toMatchObject({ status: 404 });
  });

  it('checks the frame against its recorded hash', async () => {
    const f = setup();
    const set = await f.upload();
    f.objects.set(`${set.id}/0`, Buffer.from('swapped'));
    await expect(f.service.readFrame(set.id, 0)).rejects.toThrow(/does not match/);
  });

  it('a storage failure is 503 without the storage error (it can name a key); 404 when the set died meanwhile; 503 while storage is off', async () => {
    const f = setup();
    const set = await f.upload();
    f.storage.getEvidence.mockRejectedValueOnce(Object.assign(new Error('GET https://bucket.example/evidence/x/00.jpg failed'), { Key: 'evidence/x/00.jpg' }));
    const failed = await rejection(f.service.readFrame(set.id, 0));
    expect(failed).toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
    expect(JSON.stringify(failed)).not.toMatch(LEAK);
    expect((failed as unknown as Error).cause).toBeUndefined();
    f.storage.getEvidence.mockImplementationOnce(async () => { f.db.advance(31 * DAY); throw new Error('NoSuchKey evidence/x/00.jpg'); });
    await expect(f.service.readFrame(set.id, 0)).rejects.toMatchObject({ status: 404 });
    const off = setup({ enabled: false });
    off.db.evidence.push({ ...f.db.evidence[0]!, id: randomUUID(), product_id: off.product.id, asset_id: off.asset.id, expires_at: Date.parse('2027-01-01T00:00:00Z') });
    await expect(off.service.readFrame(off.db.evidence[0]!.id, 0)).rejects.toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
  });
});

/**
 * OC-05's boundary, amended by OC-09 A2. Image bytes leave the service through exactly two methods: `readFrames` (in process,
 * for the API's own model calls) and `readFrame` (one frame, for the admin evidence proxy: the one route that sends a frame
 * to a client, see `admin/admin-asset-evidence.controller.spec.ts`). Nothing else returns a byte, and nothing at all returns
 * a key or a link.
 */
describe('OC-05 no key or link leaves the service, and image bytes only through readFrames and readFrame (OC-09 A2)', () => {
  it('the methods that return bytes are exactly readFrames and readFrame', async () => {
    const f = setup();
    const set = await f.upload();
    const holdsBytes = (value: unknown): boolean =>
      Buffer.isBuffer(value) || value instanceof Uint8Array
      || (Array.isArray(value) ? value.some(holdsBytes) : value !== null && typeof value === 'object' && Object.values(value).some(holdsBytes));
    const results: Record<string, unknown> = {
      upload: set,
      forAsset: await f.service.forAsset(f.asset.id),
      forScan: await f.service.forScan(f.asset.id),
      assertObjectCaptureConsent: await f.service.assertObjectCaptureConsent(f.user.id),
      readFrames: await f.service.readFrames(set.id),
      readFrame: await f.service.readFrame(set.id, 0),
      // The rest only expire rows.
      withdrawByVendor: await f.service.withdrawByVendor('vendor-a', set.id),
      expireLiveSetsOfUser: await f.service.expireLiveSetsOfUser(f.db.prisma as never, f.user.id),
      expireForApprovedAsset: await f.service.expireForApprovedAsset(f.db.prisma as never, { id: f.asset.id, repairSourceAssetId: null }),
      expireByAdmin: await f.service.expireByAdmin(set.id, 'admin-1'),
    };
    expect(Object.keys(results).filter((name) => holdsBytes(results[name])).sort()).toEqual(['readFrame', 'readFrames']);
    // Every public method is in the list above, so a new one cannot return bytes unseen.
    const methods = Object.getOwnPropertyNames(CaptureEvidenceService.prototype)
      .filter((name) => name !== 'constructor' && typeof Object.getOwnPropertyDescriptor(CaptureEvidenceService.prototype, name)?.value === 'function');
    const internal = ['objectCaptureConsentVersion', 'preCheck', 'insertUnderLocks', 'expireAfterFailedWrite', 'liveSet'];
    expect(methods.filter((name) => !internal.includes(name)).sort()).toEqual(Object.keys(results).sort());
    const { readFrames: _frames, readFrame, ...others } = results;
    expect(JSON.stringify(others)).not.toMatch(LEAK);
    expect(JSON.stringify({ ...(readFrame as object), data: undefined })).not.toMatch(LEAK);
  });

  it('in responses and log lines, on success and on every failure path', async () => {
    const f = setup();
    const responses: unknown[] = [];
    const text = await logged(async () => {
      responses.push(await f.upload());
      f.storage.putEvidence.mockRejectedValueOnce(Object.assign(new Error('PUT https://bucket.example/evidence/x/00.jpg failed'), { Key: 'evidence/x/00.jpg' }));
      responses.push(await rejection(f.upload()));
      responses.push(await rejection(f.upload({ frames: [Buffer.from('nope')] })));
      responses.push(await f.service.forAsset(f.asset.id));
    });
    expect(text).not.toMatch(LEAK);
    expect(JSON.stringify(responses)).not.toMatch(LEAK);
    expect(JSON.stringify(responses)).not.toContain('<buffer');
  });
});

describe('OC-05 controller guards', () => {
  const req = { method: 'POST', originalUrl: '/api/v1/vendor/products/x/capture-evidence' } as Request;
  function controller(f: ReturnType<typeof setup>) {
    return new VendorCaptureEvidenceController(f.db.prisma as unknown as PrismaService, new TenantService(f.db.prisma as unknown as PrismaService), f.service);
  }
  const files = (n: number) => Array.from({ length: n }, () => ({ buffer: jpeg }) as Express.Multer.File);

  it("answers 404 for another vendor's product and writes nothing", async () => {
    const f = setup();
    const foreign = f.db.product({ vendor_id: 'vendor-b' });
    const error = await rejection(controller(f).upload('vendor-a', foreign.id, { assetId: f.asset.id }, files(1), f.user, req));
    expect(error).toMatchObject({ status: 404 });
    expect(f.db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 400 for a SURFACE product and 404 for a deleted one', async () => {
    const f = setup();
    const surface = f.db.product({ kind: 'SURFACE' });
    expect(await rejection(controller(f).upload('vendor-a', surface.id, { assetId: f.asset.id }, files(1), f.user, req))).toMatchObject({ status: 400, response: { code: 'SURFACE_SPEC_INVALID' } });
    const gone = f.db.product({ deleted_at: new Date() });
    expect(await rejection(controller(f).upload('vendor-a', gone.id, { assetId: f.asset.id }, files(1), f.user, req))).toMatchObject({ status: 404 });
    expect(f.db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('uploads for an owned OBJECT product', async () => {
    const f = setup();
    const result = await controller(f).upload('vendor-a', f.product.id, { assetId: f.asset.id }, files(3), f.user, req);
    expect(result).toMatchObject({ frames: 3 });
  });

  async function guard(handler: 'upload' | 'withdraw', status: string) {
    const prisma = { vendorMember: { findUnique: vi.fn(async () => ({ vendorId: 'vendor-a', role: 'OWNER', vendor: { status } })) } };
    const target = handler === 'upload' ? VendorCaptureEvidenceController : VendorCaptureEvidenceWithdrawController;
    const request = { user: { id: 'user-a', role: 'VENDOR_USER' }, method: handler === 'upload' ? 'POST' : 'DELETE' } as unknown as Request;
    const context = { getHandler: () => target.prototype[handler as keyof typeof target.prototype], getClass: () => target, switchToHttp: () => ({ getRequest: () => request }) };
    return new TenantGuard(new Reflector(), prisma as unknown as PrismaService).canActivate(context as never);
  }

  it.each(['PENDING', 'REJECTED', 'SUSPENDED'])('refuses the upload for a %s vendor (VENDOR_NOT_APPROVED)', async (status) => {
    await expect(guard('upload', status)).rejects.toMatchObject({ status: 403, response: { code: 'VENDOR_NOT_APPROVED' } });
  });

  it.each(['APPROVED', 'SUSPENDED', 'REJECTED'])('lets a %s vendor withdraw a set', async (status) => {
    await expect(guard('withdraw', status)).resolves.toBe(true);
  });

  it('DELETE works for the owner, repeats as 204, is 404 for another vendor, and works for a deleted product', async () => {
    const f = setup();
    const set = await f.upload();
    const withdraw = new VendorCaptureEvidenceWithdrawController(f.service);
    f.product.deleted_at = new Date();
    await expect(withdraw.withdraw('vendor-a', set.id)).resolves.toBeUndefined();
    await expect(withdraw.withdraw('vendor-a', set.id)).resolves.toBeUndefined();
    await expect(withdraw.withdraw('vendor-b', set.id)).rejects.toMatchObject({ status: 404 });
    expect(f.db.evidence[0]!.expires_at).toBeLessThanOrEqual(Date.parse('2026-11-13T10:00:00Z'));
  });
});
