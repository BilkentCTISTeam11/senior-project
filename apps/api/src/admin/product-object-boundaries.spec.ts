import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import type { AuthUser } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { MailService } from '../mail/mail.service';
import type { StorageService } from '../storage/storage.service';
import type { AdminProductModerationService } from './admin-product-moderation.service';
import { AdminProductsController } from './admin-products.controller';

const admin = { id: 'admin', email: 'admin@example.test', role: 'ADMIN' } as AuthUser;
const decision = { reasonCode: 'QUALITY' as const, note: 'Please fix the listing.' };
const row = (id = 'object', kind: unknown = 'OBJECT') => ({
  id, kind, vendorId: 'vendor', name: id, slug: id, status: 'ACTIVE', vendorStatus: 'APPROVED',
  deletedAt: null as Date | null, takenDownAt: null as Date | null,
  contentVersion: 2, moderatedVersion: null as number | null,
  width: 1 as number | null, depth: 0.5 as number | null, height: 0.5 as number | null, anchorType: 'FLOOR' as string | null,
  price: 12, averageScore: 0, assets: [] as { id: string; glbObjectKey: string }[], images: [], category: {}, vendor: {}, _count: { variants: 0 },
});
function setup(rows = [row()]) {
  const events: string[] = [];
  const audits: { action: string; targetId: string }[] = [];
  // Narrow controlled adapter for the four actual atomic predicates. This is not PostgreSQL proof.
  function mutate(sql: Prisma.Sql) {
    const query = sql.sql;
    const where = query.slice(query.indexOf('WHERE'));
    const array = sql.values.find(Array.isArray) as string[] | undefined;
    const ids = array ?? sql.values.filter((value): value is string => typeof value === 'string' && rows.some(p => p.id === value));
    const claim = query.includes('taken_down_at = now()') ? 'down' : query.includes('taken_down_at = NULL') ? 'restore' : 'review';
    const eligible = rows.filter(p => ids.includes(p.id) && p.deletedAt === null &&
      (!/\bkind\s*=\s*'OBJECT'/.test(where) || p.kind === 'OBJECT') &&
      (!/\bstatus\s*=\s*'ACTIVE'/.test(where) || p.status === 'ACTIVE') &&
      (!where.includes("v.status = 'APPROVED'") || p.vendorStatus === 'APPROVED') &&
      (claim === 'restore' ? p.takenDownAt !== null : p.takenDownAt === null) &&
      (claim !== 'review' || p.moderatedVersion === null || p.moderatedVersion < p.contentVersion));
    for (const p of eligible) {
      p.moderatedVersion = p.contentVersion;
      if (claim === 'down') p.takenDownAt = new Date();
      if (claim === 'restore') p.takenDownAt = null;
    }
    return eligible;
  }
  const prisma = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => mutate(Prisma.sql(strings, ...values)).map(p => ({ id: p.id, name: p.name, vendor_id: p.vendorId }))),
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => mutate(Prisma.sql(strings, ...values)).length),
    product: {
      // Defensive detail results intentionally bypass WHERE; claims/counts honor their predicates.
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) => rows.find(p => p.id === where.id) ?? null),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => rows.find(p => p.id === where.id)!),
      count: vi.fn(async ({ where }: { where: { id?: string; kind?: unknown; vendorId?: string; status?: string; deletedAt?: null; takenDownAt?: null } }) => rows.filter(p =>
        (!where.id || p.id === where.id) && (where.kind === undefined || p.kind === where.kind) &&
        (!where.vendorId || p.vendorId === where.vendorId) && (!where.status || p.status === where.status) &&
        (!('deletedAt' in where) || p.deletedAt === null) && (!('takenDownAt' in where) || p.takenDownAt === null)).length),
    },
    adminAuditLog: { create: vi.fn(async ({ data }: { data: { action: string; targetId: string } }) => { events.push('audit'); audits.push(data); return data; }), count: vi.fn().mockResolvedValue(3) },
    asset3D: { count: vi.fn().mockResolvedValue(4) },
    vendorProfile: { findUnique: vi.fn(async () => { events.push('email lookup'); return { user: { email: 'vendor@example.test' } }; }) },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => {
      const snapshot = rows.map(p => ({ ...p })); events.push('begin');
      try { const result = await fn(prisma); events.push('commit'); return result; }
      catch (error) { rows.forEach((p, i) => Object.assign(p, snapshot[i])); events.push('rollback'); throw error; }
    }),
  };
  const mail = {
    sendProductChangesRequested: vi.fn(async () => { events.push('mail'); }),
    sendProductTakenDown: vi.fn(async () => { events.push('mail'); }), sendProductRestored: vi.fn(async () => { events.push('mail'); }),
  };
  const moderation = { checks: vi.fn().mockResolvedValue({ failedChecks: [], risk: 'LOW', kind: 'NEW', hasModel: false }) };
  const storage = { presignGet: vi.fn().mockResolvedValue('signed-preview') };
  const db = prisma as unknown as PrismaService;
  return { rows, events, audits, prisma, mail, moderation, storage,
    controller: new AdminProductsController(db, moderation as unknown as AdminProductModerationService,
      new AuditService(db), mail as unknown as MailService, storage as unknown as StorageService) };
}
function noDecisionEffects(s: ReturnType<typeof setup>) {
  expect(s.prisma.adminAuditLog.create).not.toHaveBeenCalled(); expect(s.prisma.vendorProfile.findUnique).not.toHaveBeenCalled();
  for (const fn of Object.values(s.mail)) expect(fn).not.toHaveBeenCalled();
}

describe('admin detail identity/geometry before checks, metadata queries and signing', () => {
  it.each([
    row('object', 'SURFACE'), { ...row(), kind: undefined }, { ...row(), width: null }, { ...row(), anchorType: null },
  ])('refuses unsupported or malformed detail with no downstream effects', async product => {
    const s = setup([product]);
    await expect(s.controller.detail('object')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(s.moderation.checks).not.toHaveBeenCalled(); expect(s.storage.presignGet).not.toHaveBeenCalled();
    expect(s.prisma.product.count).not.toHaveBeenCalled(); expect(s.prisma.adminAuditLog.count).not.toHaveBeenCalled();
    expect(s.prisma.asset3D.count).not.toHaveBeenCalled(); noDecisionEffects(s);
  });

  it.each(['DRAFT', 'INACTIVE'])('keeps %s OBJECT detail/signing and commercial vendor-summary counters', async status => {
    const current = { ...row(), status, assets: [{ id: 'asset', glbObjectKey: 'unit/preview.glb' }] };
    const s = setup([current, row('active-object'), row('commercial-surface', 'SURFACE')]);
    const result = await s.controller.detail('object');
    expect(result).toMatchObject({ id: 'object', width: 1, inQueue: false, model: { previewUrl: 'signed-preview' }, vendorSummary: { activeProducts: 2, previousTakedowns: 3, rejectedAssets: 4 } });
    expect(s.storage.presignGet).toHaveBeenCalledWith('unit/preview.glb');
    expect(s.prisma.product.count).toHaveBeenCalledWith({ where: { vendorId: 'vendor', status: 'ACTIVE', deletedAt: null, takenDownAt: null } });
  });
});

const actions = ['reviewed', 'requestChanges', 'takeDown', 'restore'] as const;
function decide(s: ReturnType<typeof setup>, action: typeof actions[number], id = 'object') {
  if (action === 'reviewed') return s.controller.reviewed(id, {}, admin);
  if (action === 'restore') return s.controller.restore(id, { note: 'Evidence received.' }, admin);
  return s.controller[action](id, decision, admin);
}
describe.each(actions)('atomic %s eligibility and claim-lost behavior', action => {
  it.each(['SURFACE', undefined])('rejects %s at the actual claim and returns 404, not a state conflict', async kind => {
    const current = { ...row(), kind, takenDownAt: action === 'restore' ? new Date() : null };
    const s = setup([current]); const before = { ...current };
    await expect(decide(s, action)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(current).toEqual(before); expect(s.events).toEqual(['begin', 'rollback']); noDecisionEffects(s);
  });

  it('keeps unknown/deleted target 404 without audit or vendor notification', async () => {
    for (const s of [setup([]), setup([{ ...row(), deletedAt: new Date() }])]) {
      await expect(decide(s, action)).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } }); noDecisionEffects(s);
    }
  });

  it('preserves OBJECT state-conflict 409 through identity-only fallback existence', async () => {
    const current = { ...row(), moderatedVersion: 2, takenDownAt: action === 'takeDown' ? new Date() : null, width: null };
    const s = setup([current]);
    const code = action === 'restore' ? 'PRODUCT_NOT_TAKEN_DOWN' : action === 'takeDown' ? 'PRODUCT_ALREADY_TAKEN_DOWN' : 'PRODUCT_NOT_IN_QUEUE';
    await expect(decide(s, action)).rejects.toMatchObject({ response: { code } }); noDecisionEffects(s);
  });

  it('retains DRAFT/inactive, unapproved and poor-geometry OBJECT metadata decisions; mail follows commit', async () => {
    const current = { ...row(), status: 'DRAFT', vendorStatus: 'PENDING', width: null, takenDownAt: action === 'restore' ? new Date() : null };
    const s = setup([current]);
    await decide(s, action);
    expect(current.moderatedVersion).toBe(current.contentVersion); expect(s.audits).toHaveLength(1);
    expect(s.events.indexOf('audit')).toBeLessThan(s.events.indexOf('commit'));
    if (action !== 'reviewed') {
      expect(s.events.indexOf('commit')).toBeLessThan(s.events.indexOf('email lookup'));
      expect(s.events.indexOf('email lookup')).toBeLessThan(s.events.indexOf('mail'));
    }
    expect(s.storage.presignGet).not.toHaveBeenCalled(); expect(s.moderation.checks).not.toHaveBeenCalled();
  });
});

describe('bulk partial eligibility and ordinary one-winner review state', () => {
  it('skips unsupported/missing/deleted/taken-down/current rows but reviews DRAFT/INACTIVE siblings without new queue policy', async () => {
    const s = setup([
      { ...row('draft'), status: 'DRAFT', vendorStatus: 'PENDING', width: null }, { ...row('inactive'), status: 'INACTIVE' },
      row('unsupported', 'SURFACE'), { ...row('gone'), deletedAt: new Date() },
      { ...row('down'), takenDownAt: new Date() }, { ...row('done'), moderatedVersion: 2 },
    ]);
    const result = await s.controller.bulkReviewed({ ids: ['draft', 'unsupported', 'missing', 'inactive', 'done', 'unsupported', 'gone', 'down', 'draft'] }, admin);
    expect(result.reviewed.sort()).toEqual(['draft', 'inactive']);
    expect(result.skipped).toEqual(['unsupported', 'missing', 'done', 'unsupported', 'gone', 'down']);
    expect(s.audits.map(a => a.targetId).sort()).toEqual(['draft', 'inactive']);
    expect(s.rows.find(p => p.id === 'unsupported')?.moderatedVersion).toBeNull();
    expect(s.prisma.vendorProfile.findUnique).not.toHaveBeenCalled();
  });

  it('preserves the ordinary winner followed by PRODUCT_NOT_IN_QUEUE without a second audit', async () => {
    const s = setup(); await s.controller.reviewed('object', {}, admin);
    await expect(s.controller.reviewed('object', {}, admin)).rejects.toMatchObject({ response: { code: 'PRODUCT_NOT_IN_QUEUE' } });
    expect(s.audits).toHaveLength(1);
  });
});
