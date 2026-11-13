import { describe, expect, it, vi } from 'vitest';
import { noTrainingStore, TrainingPurgeService } from './training-purge';

const USER = '0198f1a2-0000-7000-8000-000000000001';
function service(opts: { consented: boolean; hashes?: string[]; hook?: (hash: string) => Promise<'done' | 'pending'> }) {
  const events: string[] = [];
  const prisma = {
    userConsent: { count: vi.fn(async () => (opts.consented ? 1 : 0)) },
    consentEvidence: { findFirst: vi.fn(async () => { const e = events.at(-1); return e ? { event: e } : null; }) },
  };
  const evidence = { record: vi.fn(async (e: { event: string }) => { events.push(e.event); }), userHashes: () => opts.hashes ?? ['h-current'] };
  const hook = { purgeTrainingItems: vi.fn(opts.hook ?? (async () => 'done' as const)) };
  return { events, hook, s: new TrainingPurgeService(prisma as never, evidence as never, hook) };
}

describe('TrainingPurgeService', () => {
  it('asks the hook for every hash of the person, with the reason, and records request and result when TRAINING was ever held', async () => {
    const t = service({ consented: true, hashes: ['h-current', 'h-previous'] });
    expect(await t.s.purge(USER, 'account_deleted')).toBe('done');
    expect(t.hook.purgeTrainingItems.mock.calls).toEqual([['h-current', { reason: 'account_deleted' }], ['h-previous', { reason: 'account_deleted' }]]);
    expect(t.events).toEqual(['training_purge_request', 'training_purge_done']);
  });
  it('is pending when any hash answers pending or the hook throws', async () => {
    expect(await service({ consented: true, hashes: ['a', 'b'], hook: async (h) => (h === 'b' ? 'pending' : 'done') }).s.purge(USER, 'training_withdrawn')).toBe('pending');
    const t = service({ consented: true, hook: async () => { throw new Error('down'); } });
    expect(await t.s.purge(USER, 'training_withdrawn')).toBe('pending');
    expect(t.events).toEqual(['training_purge_request', 'training_purge_pending']);
  });
  it('writes the request once: a retry after pending adds only the new result; a later removal after done is a new request', async () => {
    let answer: 'done' | 'pending' = 'pending';
    const t = service({ consented: true, hook: async () => answer });
    await t.s.purge(USER, 'account_deleted');
    await t.s.purge(USER, 'account_deleted');
    answer = 'done';
    await t.s.purge(USER, 'account_deleted');
    expect(t.events).toEqual(['training_purge_request', 'training_purge_pending', 'training_purge_pending', 'training_purge_done']);
    await t.s.purge(USER, 'training_withdrawn');
    expect(t.events.slice(4)).toEqual(['training_purge_request', 'training_purge_done']);
  });
  it('calls the hook but records nothing for a person who never held TRAINING', async () => {
    const t = service({ consented: false });
    expect(await t.s.purge(USER, 'account_deleted')).toBe('done');
    expect(t.hook.purgeTrainingItems).toHaveBeenCalledTimes(1);
    expect(t.events).toEqual([]);
  });
  it('the default store has nothing to remove', async () => {
    expect(await noTrainingStore.purgeTrainingItems('h', { reason: 'training_withdrawn' })).toBe('done');
  });
});
