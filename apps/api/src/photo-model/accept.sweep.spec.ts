import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import { DEFAULT_CONSENT_POLICY } from '../users/consent';
import type { PhotoModelAcceptStore } from './accept-store';
import type { AuditService } from '../audit/audit.service';
import { CONSENT_GONE_CODE, CONSENT_GONE_REJECTION, ENQUEUE_ABANDONED_REASON, NOT_A_SYSTEM_REJECTION, PhotoModelAcceptSweep, SYSTEM_AUDIT_ACTOR } from './accept.sweep';
import type { PhotoModelRunStore } from './run-store';

/**
 * Review of part 10 (M2, M3, M4): one pass of the accept sweep against fake stores: what it rejects, re-sends, abandons and
 * deletes, and that a failure of one item does not stop the others.
 */
function sweepWith(over: Partial<Record<keyof PhotoModelAcceptStore, unknown>> = {}, storageOver: Record<string, unknown> = {}, withAudit = true) {
  const calls: string[] = [];
  const accepts = {
    consentGone: vi.fn(async () => [] as { assetId: string; productId: string }[]),
    dueResends: vi.fn(async () => [] as unknown[]),
    markEnqueued: vi.fn(async (id: string) => { calls.push(`enqueued:${id}`); }),
    noteResend: vi.fn(async (id: string) => { calls.push(`noted:${id}`); }),
    abandonStuck: vi.fn(async (_reason: string) => [] as string[]),
    claimOrphanCopies: vi.fn(async () => { calls.push('claim:orphans'); return [] as { id: string; rawKey: string }[]; }),
    markCopyDeleted: vi.fn(async (id: string) => { calls.push(`copy-deleted:${id}`); }),
    filesToDelete: vi.fn(async () => [] as unknown[]),
    markFilesDeleted: vi.fn(async (id: string, assetId: string | null) => { calls.push(`files:${id}:${assetId}`); }),
    ...over,
  };
  const audits: unknown[][] = [];
  const audit = { record: vi.fn(async (...args: unknown[]) => { audits.push(args); }) };
  const executed: { text: string; values: unknown[] }[] = [];
  const tx = { $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => { executed.push({ text: strings.join('?'), values }); return 1; }) };
  const prisma = { $transaction: async <T>(work: (t: typeof tx) => Promise<T>) => work(tx) } as unknown as PrismaService;
  const runs = { readyAfterRejection: vi.fn(async (_id: string, _tx: unknown) => 'run-1') };
  const storage = {
    deleteStrict: vi.fn(async (key: string) => { calls.push(`delete:${key}`); }),
    listKeys: vi.fn(async (_prefix: string) => ['products/p1/assets/a1.abc.glb', 'products/p1/assets/a1.mobile.def.glb', 'products/p1/assets/a10.abc.glb', 'products/p1/assets/a2.abc.usdz']),
    ...storageOver,
  };
  const queue = { add: vi.fn(async (_name: string, _job: unknown, _options: unknown) => { calls.push('queue.add'); }) };
  const sweep = new PhotoModelAcceptSweep(prisma, accepts as unknown as PhotoModelAcceptStore, runs as unknown as PhotoModelRunStore, storage as unknown as StorageService,
    { isTest: true } as AppConfigService, DEFAULT_CONSENT_POLICY, queue as never, withAudit ? (audit as unknown as AuditService) : undefined);
  return { sweep, accepts, runs, storage, queue, calls, executed, audit, audits, tx };
}

describe('OC-10a review: the accept sweep', () => {
  it('M3: a model in review whose photos or consent are gone is REJECTED with the system reason and its run READY again, in one transaction', async () => {
    const f = sweepWith({ consentGone: vi.fn(async () => [{ assetId: 'a1', productId: 'p1' }]) });
    expect(await f.sweep.runOnce()).toMatchObject({ rejected: 1 });
    expect(f.accepts.consentGone).toHaveBeenCalledWith(2, expect.any(Number));
    expect(f.executed[0]!.text).toContain("status = 'REJECTED'");
    expect(f.executed[0]!.text).toContain("WHERE id = ? AND status = 'ADMIN_REVIEW' AND tier = 'TIER3_PHOTO_MODEL'");
    expect(f.executed[0]!.values).toEqual([CONSENT_GONE_REJECTION, 'a1']);
    expect(f.runs.readyAfterRejection).toHaveBeenCalledWith('a1', expect.anything());
  });

  it('review of 82ad7418 (m1): the automatic rejection marks no person\'s review and writes a system audit entry with its reason code, in the same transaction', async () => {
    const f = sweepWith({ consentGone: vi.fn(async () => [{ assetId: 'a1', productId: 'p1' }]) });
    await f.sweep.runOnce();
    expect(f.executed[0]!.text).not.toMatch(/reviewed_at|reviewed_by_id/);
    expect(f.audits).toEqual([[{
      actorId: SYSTEM_AUDIT_ACTOR, action: 'asset.reject_auto', targetType: 'asset', targetId: 'a1', note: CONSENT_GONE_REJECTION,
      metadata: { productId: 'p1', reasonCode: 'PHOTO_MODEL_CONSENT_GONE', runId: 'run-1', by: 'system' },
    }, f.tx]]);
    expect(CONSENT_GONE_CODE).toBe('PHOTO_MODEL_CONSENT_GONE');
    // Without the audit service nothing is rejected silently: the pass fails loudly (the transaction rolls back).
    const bare = sweepWith({ consentGone: vi.fn(async () => [{ assetId: 'a1', productId: 'p1' }]) }, {}, false);
    await expect(bare.sweep.runOnce()).rejects.toThrow(/audit/);
  });

  it('review of 82ad7418 (m1): a count of a vendor\'s rejections leaves out only the photo-model rows with the automatic reason (and keeps rows with no reason)', () => {
    expect(NOT_A_SYSTEM_REJECTION).toEqual({ OR: [{ tier: { not: 'TIER3_PHOTO_MODEL' } }, { rejectionReason: null }, { rejectionReason: { not: CONSENT_GONE_REJECTION } }] });
  });

  it('M2: an unconfirmed job is sent again with its own job id and confirmed; a refused re-send is counted; stuck ones are failed with the reason', async () => {
    const due = { assetId: 'a1', productId: 'p1', rawKey: 'products/p1/raw/x-0123456789ab.glb', jobId: 'asset-a1', tries: 0, width: 1, depth: 0.5, height: 0.8 };
    const f = sweepWith({ dueResends: vi.fn(async () => [due]), abandonStuck: vi.fn(async () => ['a9']) });
    expect(await f.sweep.runOnce()).toMatchObject({ resent: 1, abandoned: 1 });
    expect(f.queue.add).toHaveBeenCalledWith('process-asset', {
      type: 'process-asset', assetId: 'a1', productId: 'p1', rawObjectKey: due.rawKey, sourceFormat: 'GLB', declared: { width: 1, depth: 0.5, height: 0.8 },
    }, expect.objectContaining({ jobId: 'asset-a1' }));
    expect(f.calls).toContain('enqueued:a1');
    expect(f.accepts.abandonStuck).toHaveBeenCalledWith(ENQUEUE_ABANDONED_REASON);

    const refused = sweepWith({ dueResends: vi.fn(async () => [due]) });
    refused.queue.add.mockImplementationOnce(async () => { throw new Error('redis down'); });
    expect(await refused.sweep.runOnce()).toMatchObject({ resent: 0 });
    expect(refused.calls).toContain('noted:a1');
    expect(refused.calls).not.toContain('enqueued:a1');
  });

  it('after f4e04259: a wait started by an admin retry is re-sent with the RETRY\'s job id (the accept\'s id may still be held by the failed job)', async () => {
    const due = { assetId: 'a1', productId: 'p1', rawKey: 'products/p1/raw/x-0123456789ab.glb', jobId: 'asset-a1-retry-1700000000000', tries: 1, width: 1, depth: 0.5, height: 0.8 };
    const f = sweepWith({ dueResends: vi.fn(async () => [due]) });
    expect(await f.sweep.runOnce()).toMatchObject({ resent: 1 });
    expect(f.queue.add).toHaveBeenCalledWith('process-asset', expect.objectContaining({ assetId: 'a1' }), expect.objectContaining({ jobId: 'asset-a1-retry-1700000000000' }));
  });

  it('M4: an orphan copy is deleted and its row abandoned; an asset\'s raw copy and ITS processed files (and no other asset\'s) are deleted, then the row says so', async () => {
    const f = sweepWith({
      claimOrphanCopies: vi.fn(async () => [{ id: 'o1', rawKey: 'products/p1/raw/o-0123456789ab.glb' }]),
      filesToDelete: vi.fn(async () => [{ id: 'r1', productId: 'p1', assetId: 'a1', rawKey: 'products/p1/raw/r-0123456789ab.glb' }, { id: 'r2', productId: 'p1', assetId: null, rawKey: 'products/p1/raw/s-0123456789ab.glb' }]),
    });
    expect(await f.sweep.runOnce()).toMatchObject({ orphans: 1, deleted: 2, failed: 0 });
    expect(f.calls).toEqual([
      'delete:products/p1/raw/o-0123456789ab.glb', 'copy-deleted:o1',
      'delete:products/p1/raw/r-0123456789ab.glb', 'delete:products/p1/assets/a1.abc.glb', 'delete:products/p1/assets/a1.mobile.def.glb', 'files:r1:a1',
      'delete:products/p1/raw/s-0123456789ab.glb', 'files:r2:null',
    ]);
    expect(f.storage.listKeys).toHaveBeenCalledWith('products/p1/assets/');
  });

  it('M4: a delete that fails leaves the row for a later pass and does not stop the others', async () => {
    const f = sweepWith({
      filesToDelete: vi.fn(async () => [{ id: 'r1', productId: 'p1', assetId: null, rawKey: 'bad' }, { id: 'r2', productId: 'p1', assetId: null, rawKey: 'good' }]),
    }, { deleteStrict: vi.fn(async (key: string) => { if (key === 'bad') throw new Error('storage down'); }) });
    expect(await f.sweep.runOnce()).toMatchObject({ deleted: 1, failed: 1 });
    expect(f.accepts.markFilesDeleted).toHaveBeenCalledTimes(1);
    expect(f.accepts.markFilesDeleted).toHaveBeenCalledWith('r2', null);
  });

  it('review of 82ad7418 (M-B): an orphan copy is deleted only when the claim returned its row; a failed delete leaves the claimed row for a later pass', async () => {
    // Nothing claimed (the row went on to ENQUEUE_PENDING, or another instance holds it): nothing deleted.
    const none = sweepWith({ claimOrphanCopies: vi.fn(async () => []) });
    expect(await none.sweep.runOnce()).toMatchObject({ orphans: 0 });
    expect(none.storage.deleteStrict).not.toHaveBeenCalled();
    // A claimed row whose delete fails: counted as failed, not marked deleted.
    const down = sweepWith({ claimOrphanCopies: vi.fn(async () => [{ id: 'o1', rawKey: 'k' }]) }, { deleteStrict: vi.fn(async () => { throw new Error('storage down'); }) });
    expect(await down.sweep.runOnce()).toMatchObject({ orphans: 0, failed: 1 });
    expect(down.accepts.markCopyDeleted).not.toHaveBeenCalled();
  });
});
