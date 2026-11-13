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
import { OBJECT_CAPTURE_CONSENT_LATEST_VERSION } from '../users/consent';
import { VendorCaptureEvidenceController, VendorCaptureEvidenceWithdrawController } from './capture-evidence.controller';
import { CaptureEvidenceService, EVIDENCE_PRODUCT_LIMIT } from './capture-evidence.service';
import { LIVE_EVIDENCE } from './evidence-sql';

// ───────────────────────────── an in-memory stand-in for the SQL the service sends ─────────────────────────────
type Ev = {
  id: string; vendor_id: string | null; product_id: string | null; asset_id: string | null; uploaded_by_id: string | null;
  frame_count: number; frames: unknown[]; consent_version: number; created_at: number; expires_at: number;
  purge_lease_until: number | null; purged_at: number | null;
};
type Product = { id: string; kind: string; vendor_id: string; deleted_at: Date | null; name: string };
type Asset = { id: string; product_id: string; status: string; tier: string; repair_source_asset_id: string | null };
const DAY = 86_400_000;

function fakeDb() {
  let clock = Date.parse('2026-11-13T10:00:00Z');
  const products: Product[] = [];
  const assets: Asset[] = [];
  let evidence: Ev[] = [];
  let consents: { userId: string; type: string; textVersion: number | null; withdrawnAt: Date | null }[] = [];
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
  const sqlOf = (strings: TemplateStringsArray) => strings.join('?').replace(/\s+/g, ' ').trim();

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
    if (sql.includes('AS live')) return [{ live: evidence.filter(e => e.product_id === v[0] && e.purged_at === null && e.expires_at > clock).length }];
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
    if (sql.includes('WHERE asset_id = ?')) {
      events.push('db:expire-asset');
      const rows = evidence.filter(e => e.asset_id === v[0] && e.purged_at === null && e.expires_at > clock); rows.forEach(expire); return rows.length;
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
    findMany: vi.fn(async (q: { where: { userId: string; type: string } }) => consents.filter(c => c.userId === q.where.userId && c.type === q.where.type && c.withdrawnAt === null)),
    create: vi.fn(async (q: { data: { userId: string; type: string; textVersion: number } }) => { events.push('db:consent'); consents.push({ ...q.data, withdrawnAt: null }); return q.data; }),
    updateMany: vi.fn(async (q: { where: { userId: string; type: string }; data: { withdrawnAt: Date } }) => { const rows = consents.filter(c => c.userId === q.where.userId && c.type === q.where.type && c.withdrawnAt === null); rows.forEach(c => { c.withdrawnAt = q.data.withdrawnAt; }); return { count: rows.length }; }),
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
    prisma, products, assets, audits, events, sqlLog, vendors, hooks,
    get evidence() { return evidence; }, get consents() { return consents; },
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

function setup(options: { enabled?: boolean } = {}) {
  const db = fakeDb();
  const s = fakeStorage(options.enabled ?? true);
  const audit = { record: vi.fn((entry: { actorId: string; action: string; targetType: string; targetId: string; metadata?: unknown }, tx: { adminAuditLog: { create: (q: { data: unknown }) => Promise<unknown> } }) => tx.adminAuditLog.create({ data: entry })) };
  const service = new CaptureEvidenceService(db.prisma as unknown as PrismaService, s.storage as unknown as EvidenceStorage, audit as unknown as AuditService);
  const product = db.product();
  const asset = db.asset(product.id);
  const user = { id: 'user-a', role: 'VENDOR_USER' } as AuthUser;
  const upload = (over: Partial<Parameters<CaptureEvidenceService['upload']>[0]> = {}) =>
    service.upload({ vendorId: 'vendor-a', productId: product.id, assetId: asset.id, userId: user.id, consentVersion: OBJECT_CAPTURE_CONSENT_LATEST_VERSION, frames: [jpeg, png], ...over });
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
    expect(f.db.events).toEqual(['precheck:product', 'precheck:asset', 'lock:product', 'lock:asset', 'db:expire-asset', 'db:consent', 'db:insert', 'db:fill']);
    expect(f.storage.putEvidence.mock.invocationCallOrder[0]).toBeGreaterThan(f.db.prisma.$transaction.mock.invocationCallOrder[0]!);
    expect(f.writes.map(w => [w.evidenceId, w.frame])).toEqual([[result.id, 0], [result.id, 1]]);
    const row = f.db.evidence[0]!;
    expect(row).toMatchObject({ id: result.id, vendor_id: 'vendor-a', product_id: f.product.id, asset_id: f.asset.id, uploaded_by_id: 'user-a', frame_count: 2, consent_version: OBJECT_CAPTURE_CONSENT_LATEST_VERSION, purge_lease_until: null });
    expect(row.frames).toEqual([
      { width: 320, height: 240, bytes: f.writes[0]!.bytes, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
      { width: 200, height: 100, bytes: f.writes[1]!.bytes, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ]);
    expect(result).toEqual({ id: row.id, frames: 2, expiresAt: new Date(row.expires_at).toISOString() });
    expect(Object.keys(result).sort()).toEqual(['expiresAt', 'frames', 'id']);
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

describe('OC-05 upload: consent', () => {
  it.each([
    ['missing', undefined, 'OBJECT_CAPTURE_CONSENT_REQUIRED'],
    ['too old', 0, 'OBJECT_CAPTURE_CONSENT_OUTDATED'],
    ['too new', OBJECT_CAPTURE_CONSENT_LATEST_VERSION + 1, 'OBJECT_CAPTURE_CONSENT_OUTDATED'],
  ])('refuses a consent version that is %s', async (_label, version, code) => {
    const f = setup();
    expect(await rejection(f.upload({ consentVersion: version as number }))).toMatchObject({ status: 400, response: { code } });
    expect(f.db.evidence).toEqual([]);
    expect(f.db.consents).toEqual([]);
  });

  it('writes the OBJECT_CAPTURE consent once and copies the version to the row', async () => {
    const f = setup();
    await f.upload();
    await f.upload();
    expect(f.db.consents).toEqual([{ userId: 'user-a', type: 'OBJECT_CAPTURE', textVersion: OBJECT_CAPTURE_CONSENT_LATEST_VERSION, withdrawnAt: null }]);
    expect(f.db.evidence.map(e => e.consent_version)).toEqual([OBJECT_CAPTURE_CONSENT_LATEST_VERSION, OBJECT_CAPTURE_CONSENT_LATEST_VERSION]);
  });

  it('withdrawing the consent expires every unpurged set of that user', async () => {
    const f = setup();
    const a = await f.upload();
    const other = f.db.asset(f.product.id);
    const b = await f.upload({ assetId: other.id });
    expect(await f.service.withdrawConsent('user-a')).toEqual({ expired: 2 });
    expect(f.db.consents[0]!.withdrawnAt).toBeInstanceOf(Date);
    await expect(f.service.readFrames(a.id)).rejects.toMatchObject({ status: 404 });
    await expect(f.service.readFrames(b.id)).rejects.toMatchObject({ status: 404 });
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

  it(`refuses the ${EVIDENCE_PRODUCT_LIMIT + 1}st unexpired set of a product (409 EVIDENCE_LIMIT)`, async () => {
    const f = setup();
    for (let i = 0; i < EVIDENCE_PRODUCT_LIMIT; i++) await f.upload({ assetId: f.db.asset(f.product.id).id, frames: [jpeg] });
    const error = await rejection(f.upload({ assetId: f.db.asset(f.product.id).id, frames: [jpeg] }));
    expect(error).toMatchObject({ status: 409, response: { code: 'EVIDENCE_LIMIT' } });
    expect(f.db.evidence).toHaveLength(EVIDENCE_PRODUCT_LIMIT);
    // A replacement of an existing asset's set still goes through: the earlier set expires first.
    await expect(f.upload({ assetId: f.db.evidence[0]!.asset_id!, frames: [jpeg] })).resolves.toMatchObject({ frames: 1 });
  });
});

describe('OC-05 review fixes: cheap checks first, locked re-checks, honest answers', () => {
  it('checks the asset before decoding any frame (an approved scan with a broken frame is 409, not 400)', async () => {
    const f = setup();
    f.asset.status = 'VALIDATED';
    const error = await rejection(f.upload({ frames: [Buffer.from('not a jpeg')] }));
    expect(error).toMatchObject({ status: 409, response: { code: 'EVIDENCE_ASSET_APPROVED' } });
    expect(f.db.events).toEqual(['precheck:product', 'precheck:asset']);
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

describe('OC-05 no key, link or image byte leaves the service', () => {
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
    const error = await rejection(controller(f).upload('vendor-a', foreign.id, { assetId: f.asset.id, consentVersion: 1 }, files(1), f.user, req));
    expect(error).toMatchObject({ status: 404 });
    expect(f.db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 400 for a SURFACE product and 404 for a deleted one', async () => {
    const f = setup();
    const surface = f.db.product({ kind: 'SURFACE' });
    expect(await rejection(controller(f).upload('vendor-a', surface.id, { assetId: f.asset.id, consentVersion: 1 }, files(1), f.user, req))).toMatchObject({ status: 400, response: { code: 'SURFACE_SPEC_INVALID' } });
    const gone = f.db.product({ deleted_at: new Date() });
    expect(await rejection(controller(f).upload('vendor-a', gone.id, { assetId: f.asset.id, consentVersion: 1 }, files(1), f.user, req))).toMatchObject({ status: 404 });
    expect(f.db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('uploads for an owned OBJECT product', async () => {
    const f = setup();
    const result = await controller(f).upload('vendor-a', f.product.id, { assetId: f.asset.id, consentVersion: 1 }, files(3), f.user, req);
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
