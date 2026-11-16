import type { Queue } from 'bullmq';
import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AssetJob } from '@keyif/jobs';
import { AdminAssetsController } from '../admin/admin-assets.controller';
import { AdminCostsController } from '../admin/admin-costs.controller';
import { AdminSettingsController } from '../admin/admin-settings.controller';
import type { AiUsageService } from '../ai/ai-usage.service';
import { VendorAssetsController } from '../assets/vendor-assets.controller';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { AppConfigService } from '../config/app-config.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { SettingsService } from '../settings/settings.service';
import type { StorageService } from '../storage/storage.service';
import type { TenantService } from '../tenancy/tenant.service';
import { FakeJudgeStore } from './__fixtures__/fake-store';
import { evidenceSet, rootLineage, ROOT, VENDOR } from './__fixtures__/judge';
import { CaptureJudgeService } from './capture-judge.service';

/** OC-08 08b-1: what the admin and vendor asset responses carry of a judgement, and the costs and status additions. */
const ANSWER = {
  score: 34, layout: 40, detail: 30, materials: 28, flaws: [{ code: 'HOLE' as const, view: 'back' as const, severity: 'major' as const }],
  advice: [{ code: 'RESHOOT_SIDE_PASS' as const, params: { part: 'TOP' as const } }], noteTr: 'Arka açık.',
};

function service(store: FakeJudgeStore, captureJudgeBandLimits: { reshootBelow: number; goodFrom: number } | null = null) {
  const config = { captureJudgeBandLimits, captureJudgeEnabled: true, ai: { leaseTtlSeconds: 120 }, aiCapture: { monthlyBudgetMicroUsd: 1n, vendorMonthlyBudgetMicroUsd: 1n } };
  return new CaptureJudgeService(store as never, { enabled: true, forAsset: vi.fn(async () => [evidenceSet()]) } as never,
    { reviewStorageConfigured: true } as never, config as never, { required: { OBJECT_CAPTURE: 1 } } as never, { record: vi.fn() } as never);
}

async function storeWithDone(assetId: string) {
  const store = new FakeJudgeStore();
  await store.enrol({ assetId, rootAssetId: assetId, evidenceId: 'e', trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
  Object.assign(store.rows[0]!, { status: 'DONE', answer: ANSWER, model: 'claude-opus-5-5', finishedAt: Date.now() });
  return store;
}

const asset = (id: string, status: string) => ({ id, productId: 'p', status, repairSourceAssetId: null, repairMetadata: null });

describe('vendor asset responses', () => {
  function controller(store: FakeJudgeStore, assets: ReturnType<typeof asset>[], limits: { reshootBelow: number; goodFrom: number } | null = null) {
    const prisma = {
      product: { findFirst: vi.fn(async () => ({ id: 'p', kind: 'OBJECT' })) },
      asset3D: { findMany: vi.fn(async () => assets), findFirst: vi.fn(async ({ where }: { where: { id?: string } }) => (where.id ? assets.find((a) => a.id === where.id) : null)) },
    };
    const tenant = { assertOwned: vi.fn(async () => ({ id: 'p', kind: 'OBJECT' })) };
    return new VendorAssetsController(prisma as unknown as PrismaService, tenant as unknown as TenantService, {} as StorageService, { assetBudget: {} } as unknown as AppConfigService,
      {} as Queue<AssetJob>, {} as AuditService, service(store, limits));
  }
  const user = { id: 'u' } as AuthUser;
  const req = { method: 'GET', originalUrl: '/' } as Request;

  it('carry advice codes only, never a score, flaw, note or reason; nothing once approved', async () => {
    const store = await storeWithDone('a1');
    await store.enrol({ assetId: 'a2', rootAssetId: 'a2', evidenceId: 'e', trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
    const vendor = controller(store, [asset('a1', 'ADMIN_REVIEW'), asset('a2', 'ADMIN_REVIEW'), asset('a3', 'ADMIN_REVIEW')]);
    const list = await vendor.list(VENDOR, 'p', user, req);
    expect(list.assets.map((a) => (a as { aiReview: unknown }).aiReview)).toStrictEqual([
      { status: 'DONE', advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'TOP' } }] }, { status: 'PENDING' }, null,
    ]);
    // No band while no limits are set: not even an undefined one.
    expect(list.assets[0]!.aiReview).not.toHaveProperty('band');
    const json = JSON.stringify(list);
    for (const secret of ['score', 'HOLE', 'flaws', 'noteTr', 'Arka', 'skipReason', 'failureCode', 'claude-opus']) expect(json).not.toContain(secret);
    expect((await vendor.one(VENDOR, 'p', 'a1', user, req)).aiReview).toStrictEqual({ status: 'DONE', advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'TOP' } }] });
    const approved = controller(store, [asset('a1', 'VALIDATED')]);
    expect((await approved.one(VENDOR, 'p', 'a1', user, req)).aiReview).toBeNull();
  });

  it('08b-2: with band limits set, carry the band beside the advice and still no score, flaw, note or limit', async () => {
    const store = await storeWithDone('a1');
    const vendor = controller(store, [asset('a1', 'ADMIN_REVIEW'), asset('a3', 'ADMIN_REVIEW')], { reshootBelow: 45, goodFrom: 70 });
    const list = await vendor.list(VENDOR, 'p', user, req);
    expect(list.assets.map((a) => (a as { aiReview: unknown }).aiReview)).toStrictEqual([
      { status: 'DONE', advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'TOP' } }], band: 'RESHOOT' }, null,
    ]);
    const json = JSON.stringify(list);
    for (const secret of ['score', 'HOLE', 'flaws', 'noteTr', 'Arka', 'skipReason', 'failureCode', 'claude-opus', '34', 'reshootBelow', 'goodFrom']) expect(json).not.toContain(secret);
    expect((await vendor.one(VENDOR, 'p', 'a1', user, req)).aiReview).toMatchObject({ band: 'RESHOOT' });
    // Approved: nothing, the band included.
    expect((await controller(store, [asset('a1', 'VALIDATED')], { reshootBelow: 45, goodFrom: 70 }).one(VENDOR, 'p', 'a1', user, req)).aiReview).toBeNull();
  });

  it('read the judgements of the whole list in one query', async () => {
    const store = await storeWithDone('a1');
    const forAssets = vi.spyOn(store, 'forAssets');
    await controller(store, [asset('a1', 'ADMIN_REVIEW'), asset('a2', 'ADMIN_REVIEW'), asset('a3', 'REJECTED')]).list(VENDOR, 'p', user, req);
    expect(forAssets).toHaveBeenCalledOnce();
  });
});

describe('OC-09 A1: aiReviewInfo is on the admin detail only', () => {
  const INFO_WORDS = ['aiReviewInfo', 'ENROLMENT', 'NO_EVIDENCE', 'NOT_A_SCAN', 'REPAIR_CHILD', 'judgedAssetId', '"gate"', '"reason"'];

  function adminDetail(store: FakeJudgeStore, judgements: CaptureJudgeService | undefined, id = ROOT) {
    const row = { ...asset(id, 'ADMIN_REVIEW'), rawObjectKey: null, glbObjectKey: null, glbUrl: null, mobileGlbUrl: null, boundsWidth: null, boundsDepth: null, boundsHeight: null,
      product: { id: 'p', kind: 'OBJECT', name: 'Gardırop', slug: 'g', width: 1, depth: 1, height: 1, anchorType: 'FLOOR', fixtureType: null, vendor: { id: VENDOR, companyName: 'V' } } };
    const prisma = { asset3D: { findUnique: vi.fn(async () => row), findMany: vi.fn(async () => []) }, modelRequest: { findUnique: vi.fn(async () => null) } } as unknown as PrismaService;
    return new AdminAssetsController(prisma, {} as AuditService, {} as StorageService, undefined, judgements).detail(id) as Promise<Record<string, unknown>>;
  }

  it('the admin detail says a judgement is expected, why there is none, and nothing once one is done', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, rootLineage());
    expect(await adminDetail(store, service(store))).toMatchObject({ aiReview: null, aiReviewInfo: { state: 'EXPECTED', reason: 'ENROLMENT' } });
    store.lineages.set(ROOT, rootLineage([], { tier: 'TIER1_TEAM_MODEL' }));
    expect(await adminDetail(store, service(store))).toMatchObject({ aiReview: null, aiReviewInfo: { state: 'NONE', reason: 'NOT_A_SCAN' } });
    const judged = await storeWithDone(ROOT);
    judged.lineages.set(ROOT, rootLineage());
    expect(await adminDetail(judged, service(judged))).toMatchObject({ aiReview: { status: 'DONE' }, aiReviewInfo: null });
    // Without the judge wired in (hand-built controllers of older tests) neither field is sent.
    const bare = await adminDetail(store, undefined);
    expect(bare).not.toHaveProperty('aiReview');
    expect(bare).not.toHaveProperty('aiReviewInfo');
  });

  it('the admin list does not carry it (a page would cost two reads per row)', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, rootLineage());
    const prisma = { asset3D: { findMany: vi.fn(async () => [asset(ROOT, 'ADMIN_REVIEW')]), count: vi.fn(async () => 1) } } as unknown as PrismaService;
    const page = await new AdminAssetsController(prisma, {} as AuditService, {} as StorageService, undefined, service(store)).list({});
    expect(page.items[0]).not.toHaveProperty('aiReviewInfo');
  });

  it('no vendor asset route carries it or any of its words: an expected judgement is PENDING there, a missing one null', async () => {
    const store = new FakeJudgeStore();
    // ROOT is expected (the admin reads EXPECTED / ENROLMENT); `a2` is not a scan (the admin reads NONE / NOT_A_SCAN).
    store.lineages.set(ROOT, rootLineage());
    store.lineages.set('a2', { ...rootLineage([], { tier: 'TIER1_TEAM_MODEL' }), asset: { ...rootLineage([], { tier: 'TIER1_TEAM_MODEL' }).asset, id: 'a2' } });
    const assets = [asset(ROOT, 'ADMIN_REVIEW'), asset('a2', 'ADMIN_REVIEW')];
    const prisma = {
      product: { findFirst: vi.fn(async () => ({ id: 'p', kind: 'OBJECT' })) },
      asset3D: { findMany: vi.fn(async () => assets), findFirst: vi.fn(async ({ where }: { where: { id?: string } }) => assets.find((a) => a.id === where.id) ?? null) },
    };
    const judgements = service(store);
    const info = vi.spyOn(judgements, 'adminReviewInfo');
    const vendor = new VendorAssetsController(prisma as unknown as PrismaService, { assertOwned: vi.fn(async () => ({ id: 'p', kind: 'OBJECT' })) } as unknown as TenantService,
      {} as StorageService, { assetBudget: {} } as unknown as AppConfigService, {} as Queue<AssetJob>, {} as AuditService, judgements);
    const user = { id: 'u' } as AuthUser;
    const req = { method: 'GET', originalUrl: '/' } as Request;
    const list = await vendor.list(VENDOR, 'p', user, req);
    expect(list.assets.map((a) => (a as { aiReview: unknown }).aiReview)).toStrictEqual([{ status: 'PENDING' }, null]);
    const json = JSON.stringify([list, await vendor.one(VENDOR, 'p', ROOT, user, req), await vendor.one(VENDOR, 'p', 'a2', user, req)]);
    for (const word of INFO_WORDS) expect(json, word).not.toContain(word);
    expect(info).not.toHaveBeenCalled();
  });
});

describe('admin asset responses', () => {
  it('the list carries the admin projection, read in one query per page', async () => {
    const store = await storeWithDone('a1');
    const forAssets = vi.spyOn(store, 'forAssets');
    const prisma = { asset3D: { findMany: vi.fn(async () => [asset('a1', 'ADMIN_REVIEW'), asset('a2', 'ADMIN_REVIEW')]), count: vi.fn(async () => 2) } } as unknown as PrismaService;
    const admin = new AdminAssetsController(prisma, {} as AuditService, {} as StorageService, undefined, service(store));
    const page = await admin.list({});
    expect(forAssets).toHaveBeenCalledOnce();
    const [first, second] = page.items as { aiReview: unknown }[];
    expect(first!.aiReview).toMatchObject({ status: 'DONE', result: { score: 34, flaws: [{ code: 'HOLE' }], noteTr: 'Arka açık.' } });
    expect(second!.aiReview).toBeNull();
  });

  it('08b-2: the admin sees the band the vendor is shown: null without limits, under a newer PENDING row, and once approved', async () => {
    const LIMITS = { reshootBelow: 30, goodFrom: 70 };
    const bandOf = async (store: FakeJudgeStore, status: string, limits: typeof LIMITS | null) => {
      const prisma = { asset3D: { findMany: vi.fn(async () => [asset('a1', status)]), count: vi.fn(async () => 1) } } as unknown as PrismaService;
      const page = await new AdminAssetsController(prisma, {} as AuditService, {} as StorageService, undefined, service(store, limits)).list({});
      return (page.items as { aiReview: { result: { score: number; band: string | null } } }[])[0]!.aiReview.result;
    };
    const lineage = (status: string) => ({ ...rootLineage(), asset: { ...rootLineage().asset, id: 'a1', status } });
    const store = await storeWithDone('a1');
    store.lineages.set('a1', lineage('ADMIN_REVIEW'));
    expect(await bandOf(store, 'ADMIN_REVIEW', LIMITS)).toMatchObject({ score: 34, band: 'NEEDS_WORK' });
    expect(await bandOf(store, 'ADMIN_REVIEW', null)).toMatchObject({ score: 34, band: null });
    // Approved: the vendor sees nothing, so the admin is told no band.
    store.lineages.set('a1', lineage('VALIDATED'));
    expect(await bandOf(store, 'VALIDATED', LIMITS)).toMatchObject({ score: 34, band: null });
    // A re-judge waits above the older answer: the vendor sees PENDING.
    store.lineages.set('a1', lineage('ADMIN_REVIEW'));
    await store.enrol({ assetId: 'a1', rootAssetId: 'a1', evidenceId: 'e', trigger: 'ADMIN', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
    expect(await bandOf(store, 'ADMIN_REVIEW', LIMITS)).toMatchObject({ score: 34, band: null });
  });

  it('POST :id/judge enrols an ADMIN row through the service', async () => {
    const store = new FakeJudgeStore();
    store.lineages.set(ROOT, rootLineage());
    const judgements = service(store);
    const admin = new AdminAssetsController({} as PrismaService, {} as AuditService, {} as StorageService, undefined, judgements);
    expect(await admin.judge(ROOT, { id: 'admin-1' } as AuthUser)).toMatchObject({ aiReview: { status: 'PENDING', trigger: 'ADMIN' } });
    expect(store.rows[0]).toMatchObject({ trigger: 'ADMIN', assetId: ROOT });
  });
});

describe('costs and system status', () => {
  it('the costs endpoint gains the month\'s capture spend per feature', async () => {
    const spend = vi.fn(async (scope?: unknown) => {
      const features = (scope as { features?: string[] } | undefined)?.features;
      return !features ? 9_000_000n : features[0] === 'capture-judge' ? 1_200_000n : features[0] === 'capture-precheck' ? 30_000n : 0n;
    });
    const prisma = {
      asset3D: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0), groupBy: vi.fn(async () => []), aggregate: vi.fn(async () => ({ _avg: { processingMs: null } })) },
      interactionEvent: { count: vi.fn(async () => 0) }, vendorAiUsage: { count: vi.fn(async () => 0) },
    } as unknown as PrismaService;
    const settings = { all: vi.fn(async () => ({ 'cost.visualSearchPer1000': 0, 'cost.aiPer1000': 0, 'cost.modelJob': 0, 'budget.aiMonthly': 0 })) };
    const costs = new AdminCostsController(prisma, settings as unknown as SettingsService, {} as AuditService, {} as Queue<AssetJob>, { monthlySpendMicroUsd: spend } as unknown as AiUsageService,
      { ai: { monthlyBudgetMicroUsd: 20_000_000n } } as unknown as AppConfigService);
    const overview = await costs.overview({ month: '2026-11' });
    expect(overview.captureLedger).toEqual({
      spendMicroUsd: '1230000',
      // OC-11 slice 2a: the refinement layer has its own line (R7.3).
      byFeatureMicroUsd: { 'capture-precheck': '30000', 'capture-build': '0', 'capture-review': '0', 'capture-judge': '1200000', 'capture-refine': '0' },
    });
    // Each feature summed for the requested month.
    expect(spend).toHaveBeenCalledWith({ features: ['capture-judge'] }, new Date(Date.UTC(2026, 10, 1)));
  });

  it('the system status counts judgements PENDING for more than 10 minutes', async () => {
    const store = new FakeJudgeStore();
    await store.enrol({ assetId: 'a1', rootAssetId: 'a1', evidenceId: 'e', trigger: 'AUTO', promptVersion: 'judge-v1', vendorId: VENDOR, productId: 'p' });
    store.rows[0]!.createdAt = Date.now() - 11 * 60_000;
    const prisma = { $queryRaw: vi.fn(async () => [{ n: 0 }]) } as unknown as PrismaService;
    const queue = { getJobCounts: vi.fn(async () => ({})), getWorkersCount: vi.fn(async () => 1) };
    const settings = new AdminSettingsController({} as never, {} as never, prisma, { ping: vi.fn(async () => true), bucket: 'b' } as unknown as StorageService,
      { get: vi.fn(() => 'noop') } as unknown as AppConfigService, {} as never, queue as never, service(store));
    const { services } = await settings.status();
    expect(services.find((s) => s.key === 'captureJudge')).toEqual({ key: 'captureJudge', state: 'degraded', metrics: { gate: 'ON', stalePending: 1 } });
  });
});
