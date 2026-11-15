import { ConflictException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import type { AssetJob } from '@keyif/jobs';
import type { AiUsageService } from '../ai/ai-usage.service';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { SettingsService } from '../settings/settings.service';
import { AdminCostsController } from './admin-costs.controller';

const admin = { id: 'admin' } as AuthUser;
const product = { id: 'p', kind: 'OBJECT', name: 'Sofa', width: 1, depth: 2, height: 3, anchorType: 'FLOOR', images: [] };
const root = { id: 'root', productId: 'p', version: 1, tier: 'TIER3_VENDOR_SCAN', sourceFormat: 'FBX', rawObjectKey: 'raw/sofa.fbx', rejectionReason: 'old reason', status: 'FAILED', repairSourceAssetId: null, product };
// A repair child copies the source's raw key and is stored as GLB (see createRepairChild), so it looks retryable.
const child = { ...root, id: 'child', version: 2, sourceFormat: 'GLB', repairSourceAssetId: 'root', rejectionReason: 'Scan repair infrastructure failed.' };

function fixture(asset: typeof root | typeof child, claimed = 1) {
  const updateMany = vi.fn(async () => ({ count: claimed }));
  const tx = { asset3D: { updateMany, count: vi.fn(async () => 1) } };
  const prisma = {
    asset3D: { findUnique: vi.fn(async () => asset), findMany: vi.fn(async () => [{ ...root, product: undefined }, { ...child, product: undefined }]), count: vi.fn(async () => 0), groupBy: vi.fn(async () => []), aggregate: vi.fn(async () => ({ _avg: { processingMs: null } })) },
    interactionEvent: { count: vi.fn(async () => 0) },
    vendorAiUsage: { count: vi.fn(async () => 0) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaService;
  const record = vi.fn(async () => undefined);
  const queue = { add: vi.fn(async () => undefined) };
  const aiUsage = { monthlySpendMicroUsd: vi.fn(async () => 5_000_000n) };
  const settings = { all: vi.fn(async () => ({ 'cost.visualSearchPer1000': 0, 'cost.aiPer1000': 0, 'cost.modelJob': 0, 'budget.aiMonthly': 0 })) };
  const controller = new AdminCostsController(prisma, settings as unknown as SettingsService, { record } as unknown as AuditService, queue as unknown as Queue<AssetJob>, aiUsage as unknown as AiUsageService, { ai: { monthlyBudgetMicroUsd: 20_000_000n } } as unknown as AppConfigService);
  return { controller, updateMany, record, queue };
}

describe('AI-08: admin retry of repair children', () => {
  it('refuses to retry a repair child: no claim, no audit entry, never a process-asset job', async () => {
    const f = fixture(child);
    await expect(f.controller.retry('child', admin)).rejects.toBeInstanceOf(ConflictException);
    await expect(f.controller.retry('child', admin)).rejects.toMatchObject({ response: { code: 'ASSET_NOT_RETRYABLE' } });
    expect(f.updateMany).not.toHaveBeenCalled();
    expect(f.record).not.toHaveBeenCalled();
    expect(f.queue.add).not.toHaveBeenCalled();
  });

  it('still retries a failed root upload as process-asset, and the claim cannot match a child row', async () => {
    const f = fixture(root);
    expect(await f.controller.retry('root', admin)).toEqual({ id: 'root', status: 'PENDING' });
    expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'root', repairSourceAssetId: null, status: 'FAILED' }) }));
    expect(f.queue.add).toHaveBeenCalledWith('process-asset', expect.objectContaining({ type: 'process-asset', assetId: 'root', rawObjectKey: 'raw/sofa.fbx', sourceFormat: 'FBX' }), expect.anything());
  });

  it('a child that is retried by a stale client cannot be claimed even if the early check were skipped', async () => {
    const f = fixture(root, 0); // the claim matches nothing: e.g. the row turned out to be a child between read and write
    await expect(f.controller.retry('root', admin)).rejects.toMatchObject({ response: { code: 'ASSET_NOT_FAILED' } });
    expect(f.queue.add).not.toHaveBeenCalled();
  });

  it('lists a failed child as not retryable and a failed root as retryable', async () => {
    const f = fixture(root);
    const overview = await f.controller.overview({});
    const byId = Object.fromEntries(overview.failed.map((a) => [a.id, a]));
    expect(byId.root!.retryable).toBe(true);
    expect(byId.child!.retryable).toBe(false);
    expect(byId.child).toMatchObject({ repairSourceAssetId: 'root' });
    expect(JSON.stringify(overview)).not.toContain('raw/sofa.fbx');
    // AI-04: measured spend against the ceiling, next to (not instead of) the legacy TRY estimate.
    expect(overview.aiLedger).toEqual({ spendMicroUsd: '5000000', budgetMicroUsd: '20000000', usedPercent: 25 });
    expect(overview).toHaveProperty('aiBudgetUsedPercent');
  });
});

describe('OC-10a review M1 (a): admin retry of a failed photo model', () => {
  const model = { ...root, id: 'model', tier: 'TIER3_PHOTO_MODEL', sourceFormat: 'GLB', rawObjectKey: 'products/p/raw/x-0123456789ab.glb' };
  const withHooks = (hooks: Record<string, unknown> | undefined) => {
    const f = fixture(model as typeof root);
    const controller = new AdminCostsController(
      (f.controller as unknown as { prisma: PrismaService }).prisma, {} as SettingsService, { record: f.record } as unknown as AuditService, f.queue as unknown as Queue<AssetJob>,
      {} as AiUsageService, {} as AppConfigService, hooks as never,
    );
    return { ...f, controller };
  };

  /** The photo-model hooks of the retry, each call recorded in `order` with the step it belongs to. */
  const hooksWith = (order: string[], over: Record<string, unknown> = {}) => ({
    assertRetryable: vi.fn(async () => { order.push('assertRetryable'); }),
    requeueForRetry: vi.fn(async (_tx: unknown, _asset: unknown, jobId: string) => { order.push(`requeue:${jobId}`); }),
    retryQueued: vi.fn(async () => { order.push('retryQueued'); }),
    retryNotQueued: vi.fn(async () => { order.push('retryNotQueued'); }),
    ...over,
  });

  it('goes back to the queue only when the run\'s rules allow it, asked in the retry\'s transaction before the claim', async () => {
    const order: string[] = [];
    const hooks = hooksWith(order);
    const f = withHooks(hooks);
    expect(await f.controller.retry('model', admin)).toEqual({ id: 'model', status: 'PENDING' });
    expect(hooks.assertRetryable).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'model', tier: 'TIER3_PHOTO_MODEL' }));
    expect(f.queue.add).toHaveBeenCalledWith('process-asset', expect.objectContaining({ assetId: 'model', sourceFormat: 'GLB' }), expect.anything());
  });

  it('after f4e04259: the accept row waits for the retry\'s OWN job id in the retry\'s transaction (after the claim), and is confirmed once the job is queued', async () => {
    const order: string[] = [];
    const hooks = hooksWith(order);
    const f = withHooks(hooks);
    f.updateMany.mockImplementation(async () => { order.push('claim'); return { count: 1 }; });
    f.queue.add.mockImplementation(async () => { order.push('queue.add'); });
    await f.controller.retry('model', admin);
    const jobId = (f.queue.add.mock.calls[0] as unknown[])[2] as { jobId: string };
    expect(jobId.jobId).toMatch(/^asset-model-retry-\d+$/);
    expect(order).toEqual(['assertRetryable', 'claim', `requeue:${jobId.jobId}`, 'queue.add', 'retryQueued']);
    expect(hooks.requeueForRetry).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'model', tier: 'TIER3_PHOTO_MODEL' }), jobId.jobId);
  });

  it('after f4e04259: the queue refuses: the asset goes back to FAILED and the row\'s wait ends in that transaction; when that put-back fails too, the row is left waiting for the sweep', async () => {
    const order: string[] = [];
    const hooks = hooksWith(order);
    const f = withHooks(hooks);
    f.queue.add.mockImplementation(async () => { throw new Error('redis down'); });
    await expect(f.controller.retry('model', admin)).rejects.toMatchObject({ response: { code: 'QUEUE_UNAVAILABLE' } });
    expect(hooks.retryNotQueued).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'model' }));
    expect(hooks.retryQueued).not.toHaveBeenCalled();
    // The put-back's transaction fails (its asset write throws): nothing ends the row's wait, so the sweep re-sends the job.
    const order2: string[] = [];
    const hooks2 = hooksWith(order2);
    const g = withHooks(hooks2);
    g.queue.add.mockImplementation(async () => { throw new Error('redis down'); });
    let call = 0;
    g.updateMany.mockImplementation(async () => { if (call++ === 0) return { count: 1 }; throw new Error('db down'); });
    await expect(g.controller.retry('model', admin)).rejects.toThrow('db down');
    expect(hooks2.requeueForRetry).toHaveBeenCalledTimes(1);
    expect(hooks2.retryNotQueued).not.toHaveBeenCalled();
  });

  it('refused (409 ASSET_NOT_RETRYABLE, "accept the version again") when no version names it, its run or set ended, or another model of the run is on its way; and without the hooks', async () => {
    const refusing = withHooks({ assertRetryable: vi.fn(async () => { throw new ConflictException({ code: 'ASSET_NOT_RETRYABLE', message: 'the vendor must accept the version again' }); }) });
    await expect(refusing.controller.retry('model', admin)).rejects.toMatchObject({ response: { code: 'ASSET_NOT_RETRYABLE' } });
    expect(refusing.updateMany).not.toHaveBeenCalled();
    expect(refusing.queue.add).not.toHaveBeenCalled();
    const bare = withHooks(undefined);
    await expect(bare.controller.retry('model', admin)).rejects.toMatchObject({ response: { code: 'ASSET_NOT_RETRYABLE' } });
    expect(bare.updateMany).not.toHaveBeenCalled();
  });
});
