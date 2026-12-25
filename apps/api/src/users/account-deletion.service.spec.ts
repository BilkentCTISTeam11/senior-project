import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountDeletionService } from './account-deletion.service';
import { PerUserRateCounter } from '../rate-limit/per-user-throttle';

const verifyPassword = vi.hoisted(() => vi.fn());
vi.mock('../auth/password', () => ({ verifyPassword }));
const lock = vi.hoisted(() => ({ locked: true, queries: [] as string[] }));
vi.mock('pg', () => ({
  Client: class {
    connect = async () => undefined;
    end = async () => undefined;
    query = async (sql: string) => { lock.queries.push(sql.split('(')[0]!.trim()); return { rows: [{ locked: lock.locked }] }; };
  },
}));

const USER = '0198f1a2-0000-7000-8000-000000000001';
const OTHER = '0198f1a2-0000-7000-8000-000000000002';
const NOW = new Date('2026-11-10T12:00:00Z');
type Marks = Partial<Record<'sessionsRevokedAt' | 'dataPurgedAt' | 'contentRemovedAt' | 'notifiedAt' | 'anonymisedAt', Date | null>>;

/** A recording stand-in for Prisma: every `model.op` call is logged; the few reads the service needs return canned rows. */
function harness(over: { role?: string; deletedAt?: Date | null; marks?: Marks; purge?: 'done' | 'pending'; training?: 'done' | 'pending'; purgeThrowsFor?: string; due?: string[]; stale?: string[]; overdueDays?: number; bakesFail?: boolean; pendingBakes?: string[] } = {}) {
  const calls: string[] = [];
  const roomUpdates: { data?: Record<string, unknown> }[] = [];
  const queries: { op: string; args: unknown }[] = []; // S9: the arguments of the bake-purge reads
  const raw: { sql: string; values: unknown[] }[] = [];
  const evidence: string[] = [];
  const marks = { sessionsRevokedAt: null, dataPurgedAt: null, contentRemovedAt: null, notifiedAt: null, anonymisedAt: null, ...over.marks };
  const user = { id: USER, role: over.role ?? 'END_USER', deletedAt: over.deletedAt ?? null, passwordHash: 'h', locale: 'tr', email: 'a@b.c', name: 'Ayşe' };
  const canned: Record<string, unknown> = {
    'user.findUnique': user,
    'user.findUniqueOrThrow': user,
    'accountDeletion.upsert': { userId: USER, hardDeleteAt: new Date(NOW.getTime() + 30 * 86_400_000), ...marks },
    'accountDeletion.findUniqueOrThrow': { userId: USER, hardDeleteAt: new Date(NOW.getTime() + 30 * 86_400_000), ...marks },
    'accountDeletion.updateMany': { count: 1 },
    'productReview.findMany': [{ productId: 'p1' }, { productId: 'p1' }],
    'storeReview.findMany': [{ vendorId: 'v1' }],
    // S9: the account's designs whose bake prefixes the purge lists (one design, one bake object).
    'design.findMany': [{ id: 'd1' }],
  };
  const seen = new Set<string>();
  const model = (name: string) => new Proxy({}, {
    get: (_t, op: string) => async (args?: { where?: { userId?: { gt?: string }; anonymisedAt?: unknown; dataPurgedAt?: unknown } }) => {
      calls.push(`${name}.${op}`);
      if ((name === 'design' && op === 'findMany') || (name === 'accountDeletion' && op === 'findMany' && args?.where && 'dataPurgedAt' in args.where)) {
        queries.push({ op: `${name}.${op}`, args });
      }
      if (name === 'accountDeletion' && op === 'update') queries.push({ op: 'accountDeletion.update', args });
      // S9: the daily retry of open bake purges (anonymised, data purge still open, not yet due).
      if (name === 'accountDeletion' && op === 'findMany' && args?.where && 'dataPurgedAt' in args.where) {
        const fresh = (over.pendingBakes ?? []).filter((id) => !seen.has(`bakes:${id}`));
        fresh.forEach((id) => seen.add(`bakes:${id}`));
        return fresh.map((userId) => ({ userId }));
      }
      if (name === 'room' && op === 'updateMany') roomUpdates.push(args as { data?: Record<string, unknown> });
      if (name === 'accountDeletion' && op === 'findMany') {
        const ids = args?.where?.anonymisedAt === null ? (over.stale ?? []) : (over.due ?? []);
        const fresh = ids.filter((id) => !seen.has(`${op}:${args?.where?.anonymisedAt === null}:${id}`));
        fresh.forEach((id) => seen.add(`${op}:${args?.where?.anonymisedAt === null}:${id}`));
        return fresh.map((userId) => ({ userId, hardDeleteAt: new Date(NOW.getTime() - (over.overdueDays ?? 0) * 86_400_000), user: { locale: 'tr' } }));
      }
      return canned[`${name}.${op}`] ?? { count: 1 };
    },
  });
  const prisma: Record<string, unknown> = new Proxy({}, {
    get: (_t, name: string) => {
      if (name === '$executeRaw') return async (strings: TemplateStringsArray, ...values: unknown[]) => { if (strings[0]!.includes('pg_advisory_xact_lock')) { calls.push('lock'); return 1; } raw.push({ sql: strings.join('?'), values }); calls.push('$executeRaw'); return 1; };
      if (name === '$transaction') return async (arg: unknown) => (typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as Promise<unknown>[]));
      return model(name);
    },
  });
  const crops = {
    purgeObjectData: vi.fn(async (id: string) => {
      calls.push('purge');
      if (id === over.purgeThrowsFor) throw new Error('boom');
      return { purge: over.purge ?? 'done', crops: 0, generated: { objects: 0, cleared: 0, kept: 0, failed: 0 } };
    }),
  };
  const ev = { record: vi.fn((e: { event: string }) => { evidence.push(e.event); calls.push(`evidence:${e.event}`); return Promise.resolve(); }) };
  const reviews = { recomputeProduct: vi.fn(async () => { calls.push('recomputeProduct'); }), recomputeVendor: vi.fn(async () => { calls.push('recomputeVendor'); }) };
  const mail = { sendAccountDeleted: vi.fn(async () => { calls.push('mail'); }) };
  const counter = new PerUserRateCounter();
  const training = { purge: vi.fn(async (_id: string, _reason: string) => over.training ?? 'done') };
  const config = { get: () => 'postgresql://u:p@localhost:5432/db?schema=public' };
  const professional = {
    purgeForAccount: vi.fn(async () => { calls.push('professional.purge'); }),
    purgeDocuments: vi.fn(async (_userId: string): Promise<'done' | 'pending'> => { calls.push('professional.documents'); return 'done'; }),
  };
  const projects = {
    purgeForAccount: vi.fn(async () => { calls.push('projects.purge'); }),
    purgePresentationFiles: vi.fn(async (_userId: string): Promise<'done' | 'pending'> => { calls.push('projects.files'); return 'done'; }),
    finishFileDeletions: vi.fn(async (_now: Date): Promise<void> => { calls.push('projects.pending'); }),
  };
  // S9: the public bake objects under `bakes/<designId>/`.
  const storage = {
    listKeys: vi.fn(async (prefix: string) => { calls.push(`bakes.list:${prefix}`); return [`${prefix}b1/day-shell.webp`]; }),
    deleteStrict: vi.fn(async () => { calls.push('bakes.delete'); if (over.bakesFail) throw new Error('storage down'); }),
  };
  const service = new AccountDeletionService(prisma as never, config as never, crops as never, ev as never, reviews as never, mail as never, counter, training as never, professional as never, projects as never, storage as never);
  return { service, calls, roomUpdates, raw, evidence, crops, reviews, mail, counter, training, storage, projects, professional, queries };
}
const idx = (calls: string[], name: string) => calls.indexOf(name);

beforeEach(() => {
  verifyPassword.mockReset();
  lock.locked = true;
  lock.queries.length = 0;
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

describe('AccountDeletionService.request', () => {
  it('refuses a wrong password without changing anything', async () => {
    verifyPassword.mockResolvedValue(false);
    const h = harness();
    await expect(h.service.request(USER, 'nope', NOW)).rejects.toMatchObject({ response: { code: 'PASSWORD_INCORRECT' } });
    expect(h.calls).toEqual(['user.findUnique']);
  });

  it('blocks the account after five wrong passwords (429), even for the right one, and a success starts the count again', async () => {
    verifyPassword.mockResolvedValue(false);
    const h = harness();
    for (let i = 0; i < 5; i++) await expect(h.service.request(USER, 'nope', NOW)).rejects.toMatchObject({ status: 400 });
    verifyPassword.mockResolvedValue(true);
    await expect(h.service.request(USER, 'right', NOW)).rejects.toMatchObject({ status: 429 });
    expect(verifyPassword).toHaveBeenCalledTimes(5); // the sixth attempt never reached the hash check
    const fresh = harness();
    verifyPassword.mockResolvedValueOnce(false);
    await expect(fresh.service.request(USER, 'nope', NOW)).rejects.toMatchObject({ status: 400 });
    verifyPassword.mockResolvedValueOnce(true);
    await fresh.service.request(USER, 'right', NOW);
    expect(fresh.counter.isBlocked(`account-delete-password:${USER}`, 5)).toBe(false);
  });

  it.each(['VENDOR_USER', 'ADMIN'])('refuses a %s account with 409 before asking for the password', async (role) => {
    const h = harness({ role });
    await expect(h.service.request(USER, 'x', NOW)).rejects.toMatchObject({ response: { code: 'ACCOUNT_DELETE_UNSUPPORTED' }, status: 409 });
    expect(verifyPassword).not.toHaveBeenCalled();
  });

  it('refuses an account that is already deleted', async () => {
    const h = harness({ deletedAt: NOW });
    await expect(h.service.request(USER, 'x', NOW)).rejects.toMatchObject({ status: 404 });
  });

  it('runs sessions, purge, content, mail, anonymisation in order and writes account_deleted only after the anonymisation', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    const result = await h.service.request(USER, 'pw', NOW);
    expect(result).toEqual({ status: 'scheduled', hardDeleteAt: '2026-12-10T00:00:00.000Z'.replace('00:00', '12:00'), purge: 'done' });
    const order = ['refreshToken.updateMany', 'purge', 'room.updateMany', 'mail', 'user.update', 'commerceClaimInspection.updateMany',
      'evidence:account_deleted'].map((c) => idx(h.calls, c));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(h.evidence).toEqual(['purge_done', 'account_deleted', 'purge_request']);
    expect(h.reviews.recomputeProduct).toHaveBeenCalledTimes(1); // two reviews of one product: counted once
    expect(h.reviews.recomputeVendor).toHaveBeenCalledTimes(1);
    for (const c of ['message.updateMany', 'tenantAccessLog.updateMany', 'productQuestion.updateMany', 'inquiryThread.updateMany', 'designShare.deleteMany']) expect(h.calls).toContain(c);
  });

  it('AI-30 O8: deletes the user\'s AI chat conversations (messages cascade) in the content step, once', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    await h.service.request(USER, 'pw', NOW);
    expect(h.calls.filter((c) => c === 'aiConversation.deleteMany')).toHaveLength(1);
    expect(idx(h.calls, 'aiConversation.deleteMany')).toBeLessThan(idx(h.calls, 'room.updateMany'));
    expect(idx(h.calls, 'aiConversation.deleteMany')).toBeGreaterThan(idx(h.calls, 'purge'));
    const resumed = harness({ marks: { sessionsRevokedAt: NOW, dataPurgedAt: NOW, contentRemovedAt: NOW } });
    await resumed.service.request(USER, 'pw', NOW);
    expect(resumed.calls).not.toContain('aiConversation.deleteMany');
  });

  it('the content step soft-deletes the rooms and clears their detection summary in the same write (M9-4 P3)', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    await h.service.request(USER, 'pw', NOW);
    expect(h.roomUpdates).toHaveLength(1);
    expect(h.roomUpdates[0]!.data).toMatchObject({ deletedAt: NOW });
    expect(h.roomUpdates[0]!.data).toHaveProperty('detectionSummary');
    expect(String(h.roomUpdates[0]!.data!.detectionSummary)).toContain('DbNull');
  });

  it('the content step also strips the lane copies from the match proposals and the s- review answers, before the content mark (M9-4 P3 review S2)', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    await h.service.request(USER, 'pw', NOW);
    expect(h.raw).toHaveLength(2);
    expect(h.raw[0]!.sql).toContain("proposal = proposal - 'surface'");
    expect(h.raw[0]!.sql).toContain('room_match_runs');
    expect(h.raw[1]!.sql).toContain('room_match_design_state');
    expect(h.raw[1]!.sql).toContain("NOT LIKE 's-%'");
    expect(h.raw.map((r) => r.values)).toEqual([[USER], [USER]]);
    expect(idx(h.calls, 'room.updateMany')).toBeLessThan(idx(h.calls, '$executeRaw'));
    expect(idx(h.calls, '$executeRaw')).toBeLessThan(h.calls.lastIndexOf('accountDeletion.update'));
  });

  it('hard-deletes the buildings in the content step (before the anonymisation), not again once the step is marked done (P3-8a)', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    await h.service.request(USER, 'pw', NOW);
    expect(h.calls).toContain('building.deleteMany');
    expect(idx(h.calls, 'building.deleteMany')).toBeLessThan(idx(h.calls, 'user.update'));
    const resumed = harness({ marks: { contentRemovedAt: NOW } });
    await resumed.service.request(USER, 'pw', NOW);
    expect(resumed.calls).not.toContain('building.deleteMany');
  });

  it('removes the professional profile in the content step and again with the anonymisation (PRO-V1-1, GENEL-10)', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    await h.service.request(USER, 'pw', NOW);
    expect(idx(h.calls, 'professional.purge')).toBeGreaterThan(idx(h.calls, 'building.deleteMany'));
    expect(idx(h.calls, 'professional.purge')).toBeLessThan(idx(h.calls, 'user.update'));
    expect(h.calls.filter((c) => c === 'professional.purge')).toHaveLength(2); // the second sweeps an application still in flight after step 3
    expect(h.calls.lastIndexOf('professional.purge')).toBeGreaterThan(idx(h.calls, 'user.update'));
    const resumed = harness({ marks: { contentRemovedAt: NOW } });
    await resumed.service.request(USER, 'pw', NOW);
    expect(resumed.calls.filter((c) => c === 'professional.purge')).toHaveLength(1); // the anonymisation's sweep only
  });

  it('removes clients, projects and project share links in the content step and again with the anonymisation (PRO-V1-2)', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    await h.service.request(USER, 'pw', NOW);
    expect(idx(h.calls, 'projects.purge')).toBeGreaterThan(idx(h.calls, 'building.deleteMany'));
    expect(idx(h.calls, 'projects.purge')).toBeLessThan(idx(h.calls, 'user.update'));
    expect(h.calls.filter((c) => c === 'projects.purge')).toHaveLength(2); // the second sweeps a write still in flight after step 3
    expect(h.calls.lastIndexOf('projects.purge')).toBeGreaterThan(idx(h.calls, 'user.update'));
    const resumed = harness({ marks: { contentRemovedAt: NOW } });
    await resumed.service.request(USER, 'pw', NOW);
    expect(resumed.calls.filter((c) => c === 'projects.purge')).toHaveLength(1); // the anonymisation's sweep only
  });

  it('clears the project files once more after the anonymisation: a photo of a request still in flight goes too (PRO-V1-8)', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness({ marks: { dataPurgedAt: NOW, contentRemovedAt: NOW } });
    expect((await h.service.request(USER, 'pw', NOW)).purge).toBe('done');
    expect(h.calls.filter((c) => c === 'projects.files')).toHaveLength(1);
    expect(h.calls.lastIndexOf('projects.files')).toBeGreaterThan(h.calls.lastIndexOf('projects.purge'));
    expect(h.evidence).not.toContain('purge_pending');
  });

  it('reopens the object-data step when those last files cannot be deleted (PRO-V1-8)', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness({ marks: { dataPurgedAt: NOW, contentRemovedAt: NOW } });
    h.projects.purgePresentationFiles.mockResolvedValueOnce('pending');
    expect((await h.service.request(USER, 'pw', NOW)).purge).toBe('pending');
    expect(h.evidence.at(-1)).toBe('purge_pending');
    expect(h.queries.filter((q) => q.op === 'accountDeletion.update').at(-1)!.args).toEqual({ where: { userId: USER }, data: { dataPurgedAt: null } });
  });

  it('asks the training-set hook for the person (account_deleted); a pending answer is a pending purge that keeps the marker open', async () => {
    verifyPassword.mockResolvedValue(true);
    const ok = harness();
    await ok.service.request(USER, 'pw', NOW);
    expect(ok.training.purge).toHaveBeenCalledWith(USER, 'account_deleted');
    const pending = harness({ training: 'pending' });
    expect((await pending.service.request(USER, 'pw', NOW)).purge).toBe('pending');
    expect(pending.evidence).toContain('purge_pending');
    expect(pending.evidence).not.toContain('purge_done');
    expect(pending.calls).toContain('user.update'); // the account is still anonymised
  });

  it('records purge_pending, keeps the purge marker unset, and still anonymises', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness({ purge: 'pending' });
    const result = await h.service.request(USER, 'pw', NOW);
    expect(result.purge).toBe('pending');
    expect(h.evidence).toContain('purge_pending');
    expect(h.evidence).not.toContain('purge_done');
    expect(h.calls).toContain('user.update');
  });

  it('a repeated request skips every finished step (purge included) and writes no second set of evidence once anonymised', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness({ marks: { sessionsRevokedAt: NOW, dataPurgedAt: NOW, contentRemovedAt: NOW, notifiedAt: NOW } });
    await h.service.request(USER, 'pw', NOW);
    expect(h.calls).not.toContain('accountDeletion.update'); // no step is marked again
    // GENEL-20: the last step closes what was opened since the first one, under the account's lock, before the account is anonymised.
    expect(idx(h.calls, 'lock')).toBeGreaterThanOrEqual(0);
    expect(idx(h.calls, 'lock')).toBeLessThan(idx(h.calls, 'refreshToken.updateMany'));
    expect(idx(h.calls, 'refreshToken.updateMany')).toBeLessThan(idx(h.calls, 'user.update'));
    expect(h.calls).not.toContain('purge');
    expect(h.calls).not.toContain('room.updateMany');
    expect(h.evidence).toEqual(['account_deleted', 'purge_request']); // the anonymisation step itself was still open
    const done = harness({ marks: { anonymisedAt: NOW, dataPurgedAt: NOW } });
    verifyPassword.mockResolvedValue(true);
    await done.service.request(USER, 'pw', NOW);
    expect(done.evidence).toEqual([]);
  });
});

describe('AccountDeletionService S9 bake purge (KVKK)', () => {
  it('purges the bake objects in the object-data step and once more after the content step soft-deleted the designs', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    const result = await h.service.request(USER, 'pw', NOW);
    expect(result.purge).toBe('done');
    const lists = h.calls.map((c, i) => (c === 'bakes.list:bakes/d1/' ? i : -1)).filter((i) => i >= 0);
    const softDelete = idx(h.calls, 'design.updateMany');
    expect(lists).toHaveLength(2);
    expect(lists[0]!).toBeLessThan(idx(h.calls, 'evidence:purge_done'));
    expect(lists[1]!).toBeGreaterThan(softDelete);
    expect(h.calls).toContain('designBake.deleteMany');
    // Every design of this account, live or soft-deleted (no deleted_at filter), paged by id.
    for (const q of h.queries.filter((x) => x.op === 'design.findMany')) {
      expect(q.args).toMatchObject({ where: { userId: USER }, select: { id: true }, orderBy: { id: 'asc' } });
      expect((q.args as { where: object }).where).not.toHaveProperty('deletedAt');
    }
  });

  it('a late upload whose objects fail after the content step reopens the object-data step (purge_pending, marker cleared)', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    let call = 0;
    h.storage.deleteStrict.mockImplementation(async () => { call++; if (call > 1) throw new Error('storage down'); });
    const result = await h.service.request(USER, 'pw', NOW);
    expect(result.purge).toBe('pending');
    expect(h.evidence).toEqual(expect.arrayContaining(['purge_done', 'purge_pending']));
    expect(h.evidence.indexOf('purge_pending')).toBeGreaterThan(h.evidence.indexOf('purge_done'));
  });

  it('a bake object that cannot be deleted makes the purge pending (marker stays open), keeps its rows and still anonymises', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness({ bakesFail: true });
    const result = await h.service.request(USER, 'pw', NOW);
    expect(result.purge).toBe('pending');
    expect(h.evidence).toContain('purge_pending');
    expect(h.evidence).not.toContain('purge_done');
    expect(h.calls).not.toContain('designBake.deleteMany');
    expect(h.calls).toContain('user.update');
  });
});

describe('AccountDeletionService.sweepHardDeletes', () => {
  it('finishes the recorded file deletions after the accounts, under the same lock', async () => {
    const h = harness({ due: [USER] });
    h.projects.finishFileDeletions.mockImplementation(async () => { h.calls.push('projects.pending'); expect(lock.queries).toHaveLength(1); });
    await h.service.sweepHardDeletes(NOW);
    expect(h.projects.finishFileDeletions.mock.calls).toEqual([[NOW]]);
    expect(idx(h.calls, 'projects.pending')).toBeGreaterThan(idx(h.calls, 'user.delete'));
    lock.locked = false;
    await h.service.sweepHardDeletes(NOW);
    expect(h.projects.finishFileDeletions).toHaveBeenCalledTimes(1);
  });

  it('deletes a due shell after a clean purge, evidence first, with no interactive transaction around the storage call', async () => {
    const h = harness({ due: [USER] });
    expect(await h.service.sweepHardDeletes(NOW)).toEqual({ deleted: 1, deferred: 0, failed: 0, resumed: 0 });
    expect(h.calls.filter((c) => c === 'purge' || c.startsWith('evidence') || c === 'user.delete')).toEqual(['purge', 'evidence:purge_done', 'user.delete']);
    expect(lock.queries).toEqual(['SELECT pg_try_advisory_lock', 'SELECT pg_advisory_unlock']);
  });

  it('keeps the shell when objects are still left, so nothing is orphaned', async () => {
    const h = harness({ due: [USER], purge: 'pending' });
    expect(await h.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 0, deferred: 1 });
    expect(h.calls).not.toContain('user.delete');
  });

  it('logs account_deletion.stuck at error level when the purge is still pending more than 7 days after the hard-delete date, and not before', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await harness({ due: [USER], purge: 'pending', overdueDays: 3 }).service.sweepHardDeletes(NOW);
    expect(error).not.toHaveBeenCalled();
    const h = harness({ due: [USER], purge: 'pending', overdueDays: 9 });
    expect(await h.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 0, deferred: 1 });
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ event: 'account_deletion.stuck', daysOverdue: 9 }));
    expect(JSON.stringify(error.mock.calls)).not.toContain(USER);
  });

  it('keeps the shell while the training-set hook is still pending, and deletes it once the hook is done', async () => {
    const pending = harness({ due: [USER], training: 'pending' });
    expect(await pending.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 0, deferred: 1 });
    expect(pending.calls).not.toContain('user.delete');
    const done = harness({ due: [USER] });
    expect(await done.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 1 });
    expect(done.training.purge).toHaveBeenCalledWith(USER, 'account_deleted');
  });

  it('a failing account is counted and logged and does not stop the next one', async () => {
    const h = harness({ due: [USER, OTHER], purgeThrowsFor: USER });
    expect(await h.service.sweepHardDeletes(NOW)).toEqual({ deleted: 1, deferred: 0, failed: 1, resumed: 0 });
    expect(h.calls.filter((c) => c === 'user.delete')).toHaveLength(1);
  });

  it('finishes a request that stopped before the anonymisation', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness({ stale: [USER] });
    expect(await h.service.sweepHardDeletes(NOW)).toMatchObject({ resumed: 1, failed: 0 });
    expect(h.calls).toContain('user.update');
    expect(h.evidence).toContain('account_deleted');
  });

  it('does nothing when another process holds the lock', async () => {
    lock.locked = false;
    const h = harness({ due: [USER] });
    expect(await h.service.sweepHardDeletes(NOW)).toBeNull();
    expect(h.crops.purgeObjectData).not.toHaveBeenCalled();
  });
});

describe('AccountDeletionService.sweepHardDeletes S9 bakes', () => {
  it('keeps a due shell while its bake objects cannot be deleted (the user cascade would orphan them for good)', async () => {
    const h = harness({ due: [USER], bakesFail: true });
    expect(await h.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 0, deferred: 1 });
    expect(h.calls).not.toContain('user.delete');
    const ok = harness({ due: [USER] });
    expect(await ok.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 1, deferred: 0 });
    expect(idx(ok.calls, 'bakes.list:bakes/d1/')).toBeLessThan(idx(ok.calls, 'user.delete'));
  });

  it('retries the bake purge daily for anonymised accounts whose data purge is still open, before the hard delete', async () => {
    const h = harness({ pendingBakes: [OTHER] });
    await h.service.sweepHardDeletes(NOW);
    expect(h.queries.find((q) => q.op === 'accountDeletion.findMany')?.args).toMatchObject({
      where: { anonymisedAt: { not: null }, dataPurgedAt: null, hardDeleteAt: { gt: NOW } },
    });
    expect(h.calls).toContain('bakes.list:bakes/d1/');
    expect(h.calls).toContain('designBake.deleteMany');
  });

  it('a failing daily retry is logged and does not skip that day\'s hard deletes', async () => {
    const h = harness({ due: [USER], pendingBakes: [OTHER] });
    vi.spyOn(h.service as unknown as { retryPendingBakes: () => Promise<void> }, 'retryPendingBakes').mockRejectedValueOnce(new Error('db down'));
    expect(await h.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 1 });
  });
});

describe('AccountDeletionService.sweepHardDeletes project files', () => {
  it('retries the project files daily for every account whose data purge is still open, also after one that fails again', async () => {
    const h = harness({ pendingBakes: [USER, OTHER] });
    h.projects.purgePresentationFiles.mockResolvedValueOnce('pending');
    await h.service.sweepHardDeletes(NOW);
    expect(h.projects.purgePresentationFiles.mock.calls).toEqual([[USER], [OTHER]]);
    expect(h.calls.filter((c) => c === 'designBake.deleteMany')).toHaveLength(2); // the bakes are retried for both as before
    expect(h.queries.filter((q) => q.op === 'accountDeletion.update')).toEqual([]); // the marker also stands for the crops and the training hook
  });

  it('keeps a due shell while its project files cannot be deleted; its other data and the next account are still handled', async () => {
    const h = harness({ due: [USER, OTHER] });
    h.projects.purgePresentationFiles.mockResolvedValueOnce('pending');
    expect(await h.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 1, deferred: 1, failed: 0 });
    expect(h.crops.purgeObjectData.mock.calls).toEqual([[USER], [OTHER]]);
    expect(h.calls.filter((c) => c === 'designBake.deleteMany')).toHaveLength(2);
    expect(h.evidence).toEqual(['purge_done']);
    expect(h.calls.filter((c) => c === 'user.delete')).toHaveLength(1);
  });

  it('tries the project files of a due shell even when its other object data is not gone yet', async () => {
    for (const blocked of [{ purge: 'pending' as const }, { purgeThrowsFor: USER }]) {
      const h = harness({ due: [USER], ...blocked });
      expect(await h.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 0 });
      expect(h.projects.purgePresentationFiles.mock.calls).toEqual([[USER]]);
    }
  });

  it('names the project files in the stuck line, without an id', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    error.mockClear();
    const h = harness({ due: [USER], overdueDays: 9 });
    h.projects.purgePresentationFiles.mockResolvedValueOnce('pending');
    await h.service.sweepHardDeletes(NOW);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ event: 'account_deletion.stuck', objectData: 'done', bakes: 'done', projectFiles: 'pending' }));
    expect(JSON.stringify(error.mock.calls)).not.toContain(USER);
  });
});

/** GENEL-10: the proof documents of a professional application (private bucket). */
describe('AccountDeletionService professional documents', () => {
  const documents = (calls: string[]) => calls.map((c, i) => (c === 'professional.documents' ? i : -1)).filter((i) => i >= 0);

  it('deletes them in the object-data step, after the rows are gone and after the anonymisation', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    expect((await h.service.request(USER, 'pw', NOW)).purge).toBe('done');
    const at = documents(h.calls);
    expect(at).toHaveLength(3);
    expect(at[0]!).toBeLessThan(idx(h.calls, 'evidence:purge_done'));
    expect(at[1]!).toBeGreaterThan(idx(h.calls, 'professional.purge'));
    expect(at[1]!).toBeLessThan(idx(h.calls, 'user.update'));
    expect(at[2]!).toBeGreaterThan(h.calls.lastIndexOf('professional.purge'));
    expect(h.professional.purgeDocuments.mock.calls).toEqual([[USER], [USER], [USER]]);
  });

  it('that cannot be deleted make the purge pending, leave the marker open and do not stop the anonymisation', async () => {
    verifyPassword.mockResolvedValue(true);
    const h = harness();
    h.professional.purgeDocuments.mockResolvedValue('pending');
    expect((await h.service.request(USER, 'pw', NOW)).purge).toBe('pending');
    expect(h.evidence).toContain('purge_pending');
    expect(h.evidence).not.toContain('purge_done');
    expect(h.queries.filter((q) => q.op === 'accountDeletion.update')).not.toContainEqual({ op: 'accountDeletion.update', args: { where: { userId: USER }, data: { dataPurgedAt: NOW } } });
    expect(h.calls).toContain('user.update');
  });

  it.each([
    { when: 'after the rows went', marks: { dataPurgedAt: NOW } },
    { when: 'after the anonymisation', marks: { dataPurgedAt: NOW, contentRemovedAt: NOW } },
  ])('reopen the object-data step when only the pass $when fails', async ({ marks }) => {
    verifyPassword.mockResolvedValue(true);
    const h = harness({ marks });
    h.professional.purgeDocuments.mockResolvedValueOnce('pending');
    expect((await h.service.request(USER, 'pw', NOW)).purge).toBe('pending');
    expect(h.evidence).toContain('purge_pending');
    expect(h.queries.filter((q) => q.op === 'accountDeletion.update')).toContainEqual({ op: 'accountDeletion.update', args: { where: { userId: USER }, data: { dataPurgedAt: null } } });
  });

  it('are tried also when the project files fail, and the other way round', async () => {
    const h = harness({ pendingBakes: [USER, OTHER] });
    h.projects.purgePresentationFiles.mockResolvedValue('pending');
    h.professional.purgeDocuments.mockResolvedValue('pending');
    await h.service.sweepHardDeletes(NOW);
    expect(h.professional.purgeDocuments.mock.calls).toEqual([[USER], [OTHER]]); // the daily retry
    expect(h.projects.purgePresentationFiles.mock.calls).toEqual([[USER], [OTHER]]);
  });

  it('keep a due shell, without holding back its other data or the next account', async () => {
    const h = harness({ due: [USER, OTHER] });
    h.professional.purgeDocuments.mockResolvedValueOnce('pending');
    expect(await h.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 1, deferred: 1, failed: 0 });
    expect(h.crops.purgeObjectData.mock.calls).toEqual([[USER], [OTHER]]);
    expect(h.calls.filter((c) => c === 'user.delete')).toHaveLength(1);
    for (const blocked of [{ purge: 'pending' as const }, { purgeThrowsFor: USER }]) {
      const b = harness({ due: [USER], ...blocked });
      expect(await b.service.sweepHardDeletes(NOW)).toMatchObject({ deleted: 0 });
      expect(b.professional.purgeDocuments.mock.calls).toEqual([[USER]]);
    }
  });

  it('are named in the stuck line, without an id', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    error.mockClear();
    const h = harness({ due: [USER], overdueDays: 9 });
    h.professional.purgeDocuments.mockResolvedValueOnce('pending');
    await h.service.sweepHardDeletes(NOW);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ event: 'account_deletion.stuck', objectData: 'done', bakes: 'done', projectFiles: 'done', professionalDocuments: 'pending' }));
    expect(JSON.stringify(error.mock.calls)).not.toContain(USER);
  });
});
