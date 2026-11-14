import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { EvidenceStorage } from '../storage/evidence-storage.service';
import { type ConsentTexts, DEFAULT_CONSENT_POLICY, legalConsentTexts } from '../users/consent';
import { CaptureEvidenceService } from './capture-evidence.service';
import { startsWithFrames } from './evidence-purpose';
import { LIVE_EVIDENCE } from './evidence-sql';
import { NO_PHOTO_SET_RUNS, type PhotoSetRunSeam } from './photo-set-run.seam';
import { ProductPhotoSetService } from './product-photo-set.service';

// ───────────────────────────── an in-memory stand-in for the SQL the service sends ─────────────────────────────
type Ev = {
  id: string; vendor_id: string | null; product_id: string | null; asset_id: string | null; uploaded_by_id: string | null; purpose: string;
  frame_count: number; frames: { sha256: string; width: number; height: number; bytes: number }[]; slots: string[]; consent_version: number;
  created_at: number; expires_at: number; purge_lease_until: number | null; purged_at: number | null;
};
type ConsentRow = { userId: string; textVersion: number; withdrawnAt: Date | null };
const DAY = 86_400_000;

function fakeDb() {
  let clock = Date.parse('2026-11-14T10:00:00Z');
  const products = [{ id: randomUUID(), kind: 'OBJECT', vendor_id: 'vendor-a', deleted_at: null as Date | null }];
  let evidence: Ev[] = [];
  let consents: ConsentRow[] = [{ userId: 'user-a', textVersion: 2, withdrawnAt: null }, { userId: 'user-b', textVersion: 2, withdrawnAt: null }];
  const vendors = new Map([['vendor-a', { status: 'APPROVED', members: ['user-a', 'user-b'] }]]);
  const events: string[] = [];
  const sqlOf = (strings: TemplateStringsArray) => strings.join('?').replace(/\s+/g, ' ').trim();
  const complete = (e: Ev) => e.frames.length === e.frame_count;
  // LIVE_EVIDENCE for a product set, as evidence-sql.ts states it: no asset is needed.
  const live = (e: Ev) => e.purged_at === null && e.expires_at > clock && e.vendor_id !== null && e.product_id !== null
    && (e.asset_id !== null || e.purpose === 'PRODUCT_PHOTOS') && products.some(p => p.id === e.product_id && p.deleted_at === null) && complete(e);
  const fullTerm = (e: Ev) => e.expires_at === e.created_at + 30 * DAY;
  /** The CHECKs and the partial unique index of migration 20261114200000_capture_evidence_purpose. */
  const constraints = () => {
    for (const e of evidence.filter(x => x.purpose === 'PRODUCT_PHOTOS')) {
      if (e.slots.length !== e.frame_count) throw new Error('capture_evidence_slots_check');
      if (e.asset_id !== null) throw new Error('capture_evidence_product_photos_asset_check');
      if (e.consent_version < 2) throw new Error('capture_evidence_product_photos_consent_check');
      if (e.expires_at > e.created_at + 30 * DAY) throw new Error('capture_evidence_expiry_check');
    }
    const keys = evidence.filter(e => e.purpose === 'PRODUCT_PHOTOS' && e.purged_at === null && fullTerm(e)).map(e => e.product_id);
    if (new Set(keys).size !== keys.length) throw new Error('capture_evidence_product_photos_key');
  };

  async function queryRaw(strings: TemplateStringsArray, ...v: unknown[]): Promise<unknown[]> {
    const sql = sqlOf(strings);
    if (sql.startsWith('SELECT kind FROM products')) { events.push('lock:product'); return products.filter(p => p.id === v[0]).map(p => ({ kind: p.kind })); }
    if (sql.startsWith('SELECT vendor_id, deleted_at, kind FROM products')) { events.push('precheck:product'); return products.filter(p => p.id === v[0]); }
    if (sql.startsWith('SELECT vendor_id, deleted_at FROM products')) return products.filter(p => p.id === v[0]);
    if (sql.includes('FROM vendor_profiles v')) { const vendor = vendors.get(v[1] as string); return vendor ? [{ status: vendor.status, member: vendor.members.includes(v[0] as string) }] : []; }
    if (sql.startsWith('SELECT e.id, e.uploaded_by_id')) {
      expect(sql).toContain("e.purpose = 'PRODUCT_PHOTOS'");
      expect(v[1]).toBe(LIVE_EVIDENCE);
      if (sql.endsWith('LIMIT 1 ?') && (v[2] as { strings?: string[] }).strings?.join('').includes('FOR UPDATE')) events.push('lock:set');
      return evidence.filter(e => e.product_id === v[0] && e.purpose === 'PRODUCT_PHOTOS' && live(e)).sort((a, b) => b.created_at - a.created_at).slice(0, 1)
        .map(e => ({ ...structuredClone(e), created_at: new Date(e.created_at), expires_at: new Date(e.expires_at), leased: e.purge_lease_until !== null && e.purge_lease_until > clock }));
    }
    if (sql.startsWith('SELECT id FROM capture_evidence WHERE product_id = ?')) {
      return evidence.filter(e => e.product_id === v[0] && e.purpose === 'PRODUCT_PHOTOS' && e.purged_at === null && e.expires_at > clock
        && (complete(e) || (e.purge_lease_until !== null && e.purge_lease_until > clock))).map(e => ({ id: e.id }));
    }
    if (sql.startsWith('INSERT INTO capture_evidence')) {
      expect(sql).toContain(`NULL, ?, 'PRODUCT_PHOTOS'::"CaptureEvidencePurpose"`);
      events.push('db:insert');
      const [id, vendor_id, product_id, uploaded_by_id, frame_count, slots, consent_version] = v as [string, string, string, string, number, string, number];
      evidence.push({ id, vendor_id, product_id, asset_id: null, uploaded_by_id, purpose: 'PRODUCT_PHOTOS', frame_count, frames: [], slots: JSON.parse(slots) as string[], consent_version,
        created_at: clock, expires_at: clock + 30 * DAY, purge_lease_until: clock + 600_000, purged_at: null });
      constraints();
      return [{ id }];
    }
    if (sql.startsWith('UPDATE capture_evidence SET frames = ?::jsonb, purge_lease_until = NULL')) {
      events.push('db:fill');
      const row = evidence.find(e => e.id === v[1] && e.purged_at === null); if (!row) return [];
      row.frames = JSON.parse(v[0] as string) as Ev['frames']; row.purge_lease_until = null;
      return [{ live: row.expires_at > clock }];
    }
    if (sql.startsWith('UPDATE capture_evidence SET frames = frames || ?::jsonb, slots = slots || ?::jsonb')) {
      events.push('db:append');
      const [frames, slots, added, id, count, length] = v as [string, string, number, string, number, number];
      const row = evidence.find(e => e.id === id && e.purged_at === null && e.frame_count === count && e.frames.length === length); if (!row) return [];
      row.frames.push(...(JSON.parse(frames) as Ev['frames'])); row.slots.push(...(JSON.parse(slots) as string[])); row.frame_count += added; row.purge_lease_until = null;
      constraints();
      return [{ live: row.expires_at > clock }];
    }
    throw new Error(`unexpected query: ${sql}`);
  }
  async function executeRaw(strings: TemplateStringsArray, ...v: unknown[]): Promise<number> {
    const sql = sqlOf(strings);
    if (sql.startsWith('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))')) { events.push('lock:consent'); return 1; }
    if (sql.includes("LEAST(expires_at - interval '1 millisecond', now()) WHERE product_id = ?")) {
      events.push('db:expire-earlier');
      const rows = evidence.filter(e => e.product_id === v[0] && e.purpose === 'PRODUCT_PHOTOS' && e.purged_at === null && fullTerm(e));
      rows.forEach(e => { e.expires_at = Math.min(e.expires_at - 1, clock); }); return rows.length;
    }
    if (sql.includes("SET purge_lease_until = now() + interval '600 seconds' WHERE id = ?")) { events.push('db:lease'); evidence.find(e => e.id === v[0])!.purge_lease_until = clock + 600_000; return 1; }
    if (sql.includes("LEAST(expires_at - interval '1 millisecond', now()), purge_lease_until = NULL WHERE id = ?")) {
      events.push('db:expire-failed'); const row = evidence.find(e => e.id === v[0])!; row.expires_at = Math.min(row.expires_at - 1, clock); row.purge_lease_until = null; return 1;
    }
    if (sql.includes('SET purge_lease_until = NULL WHERE id = ? AND frame_count = ?')) {
      events.push('db:release'); const row = evidence.find(e => e.id === v[0] && e.frame_count === v[1]); if (row) row.purge_lease_until = null; return row ? 1 : 0;
    }
    throw new Error(`unexpected statement: ${sql}`);
  }
  const userConsent = {
    findMany: vi.fn(async (q: { where: { userId: string; textSha256?: { not: null } } }) => {
      expect(q.where.textSha256).toEqual({ not: null });
      return structuredClone(consents.filter(c => c.userId === q.where.userId && c.withdrawnAt === null));
    }),
    create: vi.fn(async () => { throw new Error('the photo set wrote a consent row'); }),
  };
  const client = { $queryRaw: vi.fn(queryRaw), $executeRaw: vi.fn(executeRaw), userConsent };
  const prisma = {
    ...client,
    $transaction: vi.fn(async <T>(fn: (tx: typeof client) => Promise<T>) => {
      const snapshot = structuredClone(evidence);
      try { return await fn(client); } catch (error) { evidence = snapshot; throw error; }
    }),
  };
  return {
    prisma, products, vendors, events,
    get evidence() { return evidence; },
    setConsents(rows: ConsentRow[]) { consents = rows; },
    advance(ms: number) { clock += ms; },
    expire(id: string) { const row = evidence.find(e => e.id === id)!; row.expires_at = Math.min(row.expires_at, clock); },
  };
}

/** Texts as they will be once part 2c has written version 2: it exists; `released` says whether the lawyer has released it. */
const textsWithV2 = (released: boolean): ConsentTexts => ({ sha256: (_type, version) => (version <= 2 ? 'a'.repeat(64) : undefined), approved: (_type, version) => version < 2 || released });

let photos: Buffer[];
beforeAll(async () => {
  // Six different photos, the first two larger than the edge kept.
  const sizes: [number, number][] = [[3000, 2000], [1500, 2600], [800, 600], [640, 480], [500, 500], [320, 240]];
  photos = await Promise.all(sizes.map(([width, height], index) =>
    sharp({ create: { width, height, channels: 3, background: { r: 40 * index + 20, g: 90, b: 200 - 30 * index } } }).jpeg().toBuffer()));
});

function setup(options: { enabled?: boolean; production?: boolean; texts?: ConsentTexts; storage?: boolean; runs?: PhotoSetRunSeam } = {}) {
  const db = fakeDb();
  const objects = new Map<string, Buffer>();
  const failPut = { at: -1 };
  const storage = {
    enabled: options.storage ?? true,
    putEvidence: vi.fn(async (id: string, frame: number, body: Buffer) => { if (frame === failPut.at) throw new Error('put refused'); objects.set(`${id}/${frame}`, body); }),
  };
  const evidence = new CaptureEvidenceService(db.prisma as unknown as PrismaService, storage as unknown as EvidenceStorage, {} as AuditService, DEFAULT_CONSENT_POLICY);
  const config = { photoModel: { enabled: options.enabled ?? true }, isProduction: options.production ?? false } as unknown as AppConfigService;
  const service = new ProductPhotoSetService(db.prisma as unknown as PrismaService, storage as unknown as EvidenceStorage, evidence, config, DEFAULT_CONSENT_POLICY,
    options.texts ?? textsWithV2(true), options.runs ?? NO_PHOTO_SET_RUNS);
  const base = { vendorId: 'vendor-a', productId: db.products[0]!.id, userId: 'user-a' };
  const create = (over: Partial<Parameters<ProductPhotoSetService['create']>[0]> = {}) =>
    service.create({ ...base, photos: photos.slice(0, 3), slots: 'FRONT,DIAGONAL_LEFT,SIDE', replace: false, ...over });
  const append = (over: Partial<Parameters<ProductPhotoSetService['append']>[0]> = {}) =>
    service.append({ ...base, photos: [photos[3]!], slots: 'CLOSEUP', ...over });
  return { db, storage, objects, failPut, service, base, create, append };
}

async function rejection(promise: Promise<unknown>) {
  try { await promise; } catch (error) { return error as { status: number; response: { code: string; details?: Record<string, unknown> } }; }
  throw new Error('expected a rejection');
}

describe('OC-10a product photo set: create', () => {
  it('stores a set without an asset, one slot per photo, under the uploader\'s version-2 consent, photos kept at 2048 px', async () => {
    const f = setup();
    const view = await f.create();
    expect(f.db.events).toEqual(['precheck:product', 'lock:product', 'lock:consent', 'db:expire-earlier', 'db:insert', 'db:fill']);
    const row = f.db.evidence[0]!;
    expect(row).toMatchObject({ purpose: 'PRODUCT_PHOTOS', asset_id: null, uploaded_by_id: 'user-a', frame_count: 3, slots: ['FRONT', 'DIAGONAL_LEFT', 'SIDE'], consent_version: 2, purge_lease_until: null });
    expect(row.expires_at - row.created_at).toBe(30 * DAY);
    // 3000 × 2000 → 2048 on the long side; a portrait 1500 × 2600 → 2048 high; a small photo is not enlarged.
    expect(row.frames.map(frame => [frame.width, frame.height])).toEqual([[2048, 1365], [1182, 2048], [800, 600]]);
    expect([...f.objects.keys()]).toEqual([0, 1, 2].map(n => `${row.id}/${n}`));
    const stored = await sharp(f.objects.get(`${row.id}/0`)!).metadata();
    expect(stored).toMatchObject({ format: 'jpeg', width: 2048, isProgressive: false });
    expect(view).toEqual({
      id: row.id, createdAt: new Date(row.created_at).toISOString(), expiresAt: new Date(row.expires_at).toISOString(), maxPhotos: 12, missing: [],
      photos: [{ index: 0, slot: 'FRONT', width: 2048, height: 1365 }, { index: 1, slot: 'DIAGONAL_LEFT', width: 1182, height: 2048 }, { index: 2, slot: 'SIDE', width: 800, height: 600 }],
    });
    // Nothing a client could address a photo with.
    expect(JSON.stringify(view)).not.toMatch(/sha256|evidence\/|https?:|\.jpg/);
  });

  it('refuses a count outside 3–12, slots that do not name one known view per photo, and a set without the required views, before anything is read or decoded', async () => {
    const f = setup();
    expect((await rejection(f.create({ photos: photos.slice(0, 2), slots: 'FRONT,SIDE' }))).response.code).toBe('FRAMES_COUNT');
    expect((await rejection(f.create({ photos: Array.from({ length: 13 }, () => photos[0]!), slots: 'FRONT' }))).response.code).toBe('FRAMES_COUNT');
    for (const slots of [undefined, '', 'FRONT,SIDE', 'FRONT,SIDE,TOP', 'FRONT,DIAGONAL_LEFT,SIDE,BACK', 'front,diagonal_left,side']) {
      expect(await rejection(f.create({ slots }))).toMatchObject({ status: 400, response: { code: 'PHOTO_SLOTS_INVALID' } });
    }
    expect(await rejection(f.create({ slots: 'FRONT,BACK,SIDE' }))).toMatchObject({ status: 400, response: { code: 'PHOTO_SLOTS_MISSING', details: { missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT']] } } });
    expect(f.db.events).toEqual([]);
    expect(f.db.evidence).toEqual([]);
  });

  it('review B2: a grant of version 1 is OUTDATED for product photos, no grant is REQUIRED; nothing is decoded or stored', async () => {
    const f = setup();
    f.db.setConsents([{ userId: 'user-a', textVersion: 1, withdrawnAt: null }]);
    expect(await rejection(f.create())).toMatchObject({ status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_OUTDATED', details: { requiredVersion: 2 } } });
    f.db.setConsents([]);
    expect(await rejection(f.create())).toMatchObject({ status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_REQUIRED', details: { requiredVersion: 2 } } });
    f.db.setConsents([{ userId: 'user-a', textVersion: 2, withdrawnAt: new Date() }]);
    expect((await rejection(f.create())).response.code).toBe('OBJECT_CAPTURE_CONSENT_REQUIRED');
    expect(f.db.evidence).toEqual([]);
    expect(f.storage.putEvidence).not.toHaveBeenCalled();
    // The same person may still upload scan frames with version 1 (the scan route's requirement is unchanged).
    f.db.setConsents([{ userId: 'user-a', textVersion: 1, withdrawnAt: null }]);
    const evidence = new CaptureEvidenceService(f.db.prisma as unknown as PrismaService, f.storage as unknown as EvidenceStorage, {} as AuditService, DEFAULT_CONSENT_POLICY);
    await expect(evidence.assertObjectCaptureConsent('user-a')).resolves.toBe(1);
    await expect(evidence.assertObjectCaptureConsent('user-a', 'SCAN_FRAMES')).resolves.toBe(1);
  });

  it('a consent withdrawn between the unlocked check and the lock refuses the create inside the transaction', async () => {
    const f = setup();
    const original = f.db.prisma.$transaction.getMockImplementation()!;
    f.db.prisma.$transaction.mockImplementationOnce(async (fn) => { f.db.setConsents([]); return original(fn); });
    expect((await rejection(f.create())).response.code).toBe('OBJECT_CAPTURE_CONSENT_REQUIRED');
    expect(f.db.evidence).toEqual([]);
  });

  it('another vendor\'s product is 404; a removed member and a suspended vendor are refused under the lock', async () => {
    const f = setup();
    expect(await rejection(f.create({ vendorId: 'vendor-b' }))).toMatchObject({ status: 404 });
    f.db.vendors.get('vendor-a')!.members = ['user-b'];
    expect((await rejection(f.create())).response.code).toBe('VENDOR_MEMBERSHIP_ENDED');
    f.db.vendors.get('vendor-a')!.members = ['user-a'];
    f.db.vendors.get('vendor-a')!.status = 'SUSPENDED';
    expect((await rejection(f.create())).response.code).toBe('VENDOR_NOT_APPROVED');
    f.db.products[0]!.deleted_at = new Date();
    expect(await rejection(f.create())).toMatchObject({ status: 404 });
    expect(f.db.evidence).toEqual([]);
  });

  it('a product that has a set answers 409 PHOTO_SET_EXISTS; replace=true asks the run seam, expires the old set and stores the new one', async () => {
    const order: string[] = [];
    const runs: PhotoSetRunSeam = { beforeReplace: vi.fn(async (_tx, set) => { order.push(`seam:${set.evidenceId}`); }), beforeAppend: vi.fn(async () => undefined) };
    const f = setup({ runs });
    const first = await f.create();
    expect(await rejection(f.create({ photos: photos.slice(3, 6) }))).toMatchObject({ status: 409, response: { code: 'PHOTO_SET_EXISTS' } });
    expect(runs.beforeReplace).not.toHaveBeenCalled();
    expect(f.db.evidence).toHaveLength(1);

    f.db.advance(1000);
    const second = await f.create({ photos: photos.slice(3, 6), replace: true });
    expect(order).toEqual([`seam:${first.id}`]);
    expect(runs.beforeReplace).toHaveBeenCalledWith(expect.anything(), { productId: f.base.productId, evidenceId: first.id });
    const [old, fresh] = f.db.evidence;
    expect(old!.expires_at).toBeLessThan(old!.created_at + 30 * DAY);
    expect(fresh!.id).toBe(second.id);
    expect((await f.service.view(f.base.productId))!.id).toBe(second.id);
  });

  it('a seam that refuses the replacement leaves the old set as it was', async () => {
    const runs: PhotoSetRunSeam = { beforeReplace: async () => { throw new Error('run under review'); }, beforeAppend: async () => undefined };
    const f = setup({ runs });
    const first = await f.create();
    await expect(f.create({ photos: photos.slice(3, 6), replace: true })).rejects.toThrow('run under review');
    expect(f.db.evidence).toHaveLength(1);
    expect((await f.service.view(f.base.productId))!.id).toBe(first.id);
  });

  it('a set whose 30 days lapsed but which is not purged yet does not block a new one (it leaves the unique index)', async () => {
    const f = setup();
    await f.create();
    f.db.advance(30 * DAY + 1);
    expect(await f.service.view(f.base.productId)).toBeNull();
    const fresh = await f.create();
    expect(f.db.evidence.map(e => e.id)).toContain(fresh.id);
  });

  it('a storage failure expires the row (the sweep removes what was written) and answers 503; a retry then succeeds', async () => {
    const f = setup();
    f.failPut.at = 1;
    expect(await rejection(f.create())).toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
    expect(f.db.events.at(-1)).toBe('db:expire-failed');
    expect(await f.service.view(f.base.productId)).toBeNull();
    f.failPut.at = -1;
    await expect(f.create()).resolves.toMatchObject({ photos: expect.any(Array) });
  });

  it('the same photo twice in one request is refused (409 PHOTO_DUPLICATE, with its number)', async () => {
    const f = setup();
    expect(await rejection(f.create({ photos: [photos[0]!, photos[1]!, photos[0]!] }))).toMatchObject({ status: 409, response: { code: 'PHOTO_DUPLICATE', details: { frame: 2 } } });
    expect(f.db.evidence).toEqual([]);
  });

  it('a photo that is not a baseline JPEG refuses the whole request with its number, as the evidence upload does', async () => {
    const f = setup();
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).png().toBuffer();
    const progressive = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#123' } }).jpeg({ progressive: true }).toBuffer();
    expect(await rejection(f.create({ photos: [photos[0]!, png, photos[2]!] }))).toMatchObject({ status: 400, response: { code: 'IMAGE_FORMAT', details: { frame: 1, reason: 'FORMAT' } } });
    expect(await rejection(f.create({ photos: [photos[0]!, photos[1]!, progressive] }))).toMatchObject({ status: 400, response: { code: 'IMAGE_INVALID', details: { frame: 2, reason: 'PROGRESSIVE' } } });
    expect(f.db.evidence).toEqual([]);
  });
});

describe('OC-10a product photo set: append (review M7)', () => {
  it('adds behind the last photo: earlier numbers, hashes and objects do not move, and the old hash list stays a prefix', async () => {
    const f = setup();
    const set = await f.create();
    const before = structuredClone(f.db.evidence[0]!);
    const builtFrom = before.frames.map(frame => frame.sha256);
    const objectsBefore = [0, 1, 2].map(n => f.objects.get(`${set.id}/${n}`));
    f.db.events.length = 0;

    f.db.advance(5 * DAY);
    const view = await f.append({ photos: [photos[3]!, photos[4]!], slots: 'CLOSEUP,BACK' });
    expect(f.db.events).toEqual(['precheck:product', 'lock:product', 'lock:consent', 'lock:set', 'db:lease', 'db:append']);
    const row = f.db.evidence[0]!;
    expect(row.frame_count).toBe(5);
    expect(row.frames.slice(0, 3)).toEqual(before.frames);
    expect(row.slots).toEqual(['FRONT', 'DIAGONAL_LEFT', 'SIDE', 'CLOSEUP', 'BACK']);
    expect([0, 1, 2].map(n => f.objects.get(`${set.id}/${n}`))).toEqual(objectsBefore);
    expect(f.storage.putEvidence.mock.calls.slice(3).map(call => call[1])).toEqual([3, 4]);
    expect(row.purge_lease_until).toBeNull();
    // Appending does not extend the 30 days.
    expect(row.expires_at).toBe(before.expires_at);
    expect(view.photos.map(photo => [photo.index, photo.slot])).toEqual([[0, 'FRONT'], [1, 'DIAGONAL_LEFT'], [2, 'SIDE'], [3, 'CLOSEUP'], [4, 'BACK']]);

    const current = (await f.service.liveSetOfProduct(f.base.productId))!.frameShas;
    expect(startsWithFrames(current, builtFrom)).toBe(true);
    expect(startsWithFrames(current, [...builtFrom].reverse())).toBe(false);
  });

  it('asks the run seam inside the transaction, before the lease and before any object is written; a refusal writes nothing', async () => {
    const runs: PhotoSetRunSeam = { beforeReplace: async () => undefined, beforeAppend: vi.fn(async () => { throw new Error('run is working'); }) };
    const f = setup({ runs });
    const set = await f.create();
    const before = structuredClone(f.db.evidence[0]!);
    await expect(f.append()).rejects.toThrow('run is working');
    expect(runs.beforeAppend).toHaveBeenCalledWith(expect.anything(), { productId: f.base.productId, evidenceId: set.id, frameCount: 3, added: 1 });
    expect(f.db.evidence[0]).toEqual(before);
    expect(f.storage.putEvidence).toHaveBeenCalledTimes(3);
  });

  it('404 without a live set; 403 for another member of the vendor; 409 when it would pass 12, while another append writes, and for a photo already in the set', async () => {
    const f = setup();
    expect(await rejection(f.append())).toMatchObject({ status: 404, response: { code: 'PHOTO_SET_NOT_FOUND' } });
    await f.create({ photos: photos.slice(0, 5), slots: 'FRONT,DIAGONAL_LEFT,SIDE,BACK,CLOSEUP' });
    expect(await rejection(f.append({ userId: 'user-b', photos: [photos[5]!] }))).toMatchObject({ status: 403, response: { code: 'PHOTO_SET_NOT_UPLOADER' } });
    expect(await rejection(f.append({ photos: [photos[2]!] }))).toMatchObject({ status: 409, response: { code: 'PHOTO_DUPLICATE', details: { frame: 0 } } });
    expect(await rejection(f.append({ photos: Array.from({ length: 8 }, () => photos[5]!), slots: Array.from({ length: 8 }, () => 'CLOSEUP').join(',') })))
      .toMatchObject({ status: 409, response: { code: 'PHOTO_SET_FULL', details: { limit: 12, photos: 5 } } });
    f.db.evidence[0]!.purge_lease_until = Date.parse('2026-11-14T10:05:00Z');
    expect(await rejection(f.append({ photos: [photos[5]!] }))).toMatchObject({ status: 409, response: { code: 'PHOTO_SET_BUSY' } });
    expect(f.db.evidence[0]!.frame_count).toBe(5);
    expect(f.storage.putEvidence).toHaveBeenCalledTimes(5);
  });

  it('the other member may read the set, and may replace it under their own consent', async () => {
    const f = setup();
    const first = await f.create();
    expect((await f.service.view(f.base.productId))!.id).toBe(first.id);
    const second = await f.create({ userId: 'user-b', photos: photos.slice(3, 6), replace: true });
    expect(f.db.evidence.find(e => e.id === second.id)!.uploaded_by_id).toBe('user-b');
  });

  it('a storage failure leaves the set exactly as it was, releases the lease and answers 503; the append can be repeated', async () => {
    const f = setup();
    await f.create();
    const before = structuredClone(f.db.evidence[0]!);
    f.failPut.at = 4;
    expect(await rejection(f.append({ photos: [photos[3]!, photos[4]!], slots: 'CLOSEUP,BACK' }))).toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
    expect(f.db.events.at(-1)).toBe('db:release');
    expect(f.db.evidence[0]).toEqual(before);
    f.failPut.at = -1;
    await expect(f.append({ photos: [photos[3]!, photos[4]!], slots: 'CLOSEUP,BACK' })).resolves.toMatchObject({ photos: expect.objectContaining({ length: 5 }) });
  });

  it('a set that expired while its photos were written (approval, withdrawal) answers 409 EVIDENCE_EXPIRED', async () => {
    const f = setup();
    const set = await f.create();
    f.storage.putEvidence.mockImplementationOnce(async () => { f.db.expire(set.id); });
    expect(await rejection(f.append())).toMatchObject({ status: 409, response: { code: 'EVIDENCE_EXPIRED' } });
    expect(await f.service.view(f.base.productId)).toBeNull();
  });

  it('the consent is required for an append too', async () => {
    const f = setup();
    await f.create();
    f.db.setConsents([{ userId: 'user-a', textVersion: 1, withdrawnAt: null }]);
    expect((await rejection(f.append())).response.code).toBe('OBJECT_CAPTURE_CONSENT_OUTDATED');
  });
});

describe('OC-10a product photo set: read', () => {
  it('lists the photos with their slots and the required views still missing; a slot the list no longer knows reads as null', async () => {
    const f = setup();
    expect(await f.service.view(f.base.productId)).toBeNull();
    await f.create();
    f.db.evidence[0]!.slots = ['FRONT', 'TOP', 'BACK'];
    const view = (await f.service.view(f.base.productId))!;
    expect(view.photos.map(photo => photo.slot)).toEqual(['FRONT', null, 'BACK']);
    expect(view.missing).toEqual([['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']]);
  });
});

describe('OC-10a product photo set: the two locks (spec D3, D11)', () => {
  it('PHOTO_MODEL_ENABLED=false: every route answers 503 PHOTO_MODEL_UNAVAILABLE and reads nothing', async () => {
    const f = setup({ enabled: false });
    for (const call of [f.create(), f.append(), f.service.view(f.base.productId)]) {
      expect(await rejection(call)).toMatchObject({ status: 503, response: { code: 'PHOTO_MODEL_UNAVAILABLE' } });
    }
    expect(f.db.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(f.db.prisma.userConsent.findMany).not.toHaveBeenCalled();
  });

  it('the shipped texts have no OBJECT_CAPTURE version 2: uploads are refused in production and outside it, even for a person whose row says 2', async () => {
    for (const production of [true, false]) {
      const f = setup({ texts: legalConsentTexts, production });
      expect(await rejection(f.create())).toMatchObject({ status: 503, response: { code: 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED' } });
      expect(await rejection(f.append())).toMatchObject({ status: 503, response: { code: 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED' } });
      expect(f.db.prisma.$queryRaw).not.toHaveBeenCalled();
      expect(f.storage.putEvidence).not.toHaveBeenCalled();
      // Reading stays possible: there is nothing to read.
      await expect(f.service.view(f.base.productId)).resolves.toBeNull();
    }
  });

  it('a version 2 that exists only as a draft keeps production dark and opens development', async () => {
    const dark = setup({ texts: textsWithV2(false), production: true });
    expect(await rejection(dark.create())).toMatchObject({ status: 503, response: { code: 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED' } });
    expect(dark.db.evidence).toEqual([]);
    const dev = setup({ texts: textsWithV2(false), production: false });
    await expect(dev.create()).resolves.toMatchObject({ missing: [] });
    const released = setup({ texts: textsWithV2(true), production: true });
    await expect(released.create()).resolves.toMatchObject({ missing: [] });
  });

  it('evidence storage off: 503 EVIDENCE_STORAGE_UNAVAILABLE, nothing read', async () => {
    const f = setup({ storage: false });
    expect(await rejection(f.create())).toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
    expect(f.db.prisma.$queryRaw).not.toHaveBeenCalled();
  });
});
