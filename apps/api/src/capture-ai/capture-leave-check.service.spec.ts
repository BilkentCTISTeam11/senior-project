import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AiHttpException } from '../ai/ai-http';
import { AiError, AiInvalidOutputError } from '../ai/ai.errors';
import type { AiRequest } from '../ai/ai.types';
import type { EvidenceSet } from '../capture-evidence/capture-evidence.service';
import { CaptureLeaveCheckService, type LeaveCheckRequest } from './capture-leave-check.service';
import { LEAVE_CHECK_SYSTEM } from './leave-check-prompt';
import type { LeaveCheckRead } from './leave-check-rules';
import { LEAVE_CHECK_SCHEMA } from './leave-check-schema';

/** OC-08d: the leave-check service with a stand-in model, fake stores and fake evidence. No database, no paid call. */
const VENDOR = '019a0000-0000-7000-8000-000000000001';
const ASSET = '019a0000-0000-7000-8000-0000000000a1';
const SET = '019a0000-0000-7000-8000-0000000000e1';
const NOW = new Date('2026-11-15T10:00:00.000Z');
const ANSWER = { productSeen: true, sidesMissing: ['BACK'], blur: 'NONE', closeups: ['HANDLE'], conditions: ['MORE_LIGHT'], againstWall: false };

const set = (over: Partial<EvidenceSet> = {}): EvidenceSet => ({
  id: SET, productId: 'product-1', assetId: ASSET, frameCount: 3,
  frames: Array.from({ length: 3 }, (_, i) => ({ width: 1280, height: 960, bytes: 1000 + i, sha256: `s${i}` })),
  consentVersion: 1, createdAt: NOW, expiresAt: NOW, ...over,
});

function setup(over: {
  enabled?: boolean; storage?: boolean; asset?: unknown; sets?: EvidenceSet[]; uploader?: { uploadedById: string | null } | null;
  assetCalls?: number; dayCalls?: number; answer?: unknown; required?: number; readFrames?: () => Promise<Buffer[]>;
} = {}) {
  const requests: AiRequest<LeaveCheckRead>[] = [];
  const generate = vi.fn(async (request: AiRequest<LeaveCheckRead>) => {
    requests.push(request);
    const data = request.parse(over.answer ?? ANSWER);
    if (data === undefined) throw new AiInvalidOutputError();
    return { data, callId: 'call-1', model: 'claude-haiku-5-5', durationMs: 900 };
  });
  const store = {
    asset: vi.fn(async () => (over.asset === undefined ? { id: ASSET, tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null } : over.asset)),
    scanSetUploader: vi.fn(async () => (over.uploader === undefined ? { uploadedById: 'user-1' } : over.uploader)),
    assetCalls: vi.fn(async () => over.assetCalls ?? 0),
  };
  const prechecks = { callsSince: vi.fn(async () => over.dayCalls ?? 0) };
  const frames = [Buffer.from('f0'), Buffer.from('f1'), Buffer.from('f2')];
  const evidence = {
    enabled: over.storage ?? true,
    assertObjectCaptureConsent: vi.fn(async () => 1),
    forAsset: vi.fn(async () => over.sets ?? [set()]),
    readFrames: vi.fn(over.readFrames ?? (async () => frames)),
  };
  const config = {
    captureLeaveCheckEnabled: over.enabled ?? true, ai: { leaseTtlSeconds: 120 },
    aiCapture: { monthlyBudgetMicroUsd: 5_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n },
  };
  const policy = { required: { OBJECT_CAPTURE: over.required ?? 1 } };
  const sleep = vi.fn(async () => undefined);
  const service = new CaptureLeaveCheckService(store as never, prechecks as never, { generate } as never, evidence as never, config as never, policy as never, sleep);
  return { service, generate, store, prechecks, evidence, sleep, requests, frames };
}

const request = (over: Partial<LeaveCheckRequest> = {}): LeaveCheckRequest => ({ vendorId: VENDOR, userId: 'user-1', productId: 'product-1', assetId: ASSET, ...over });

describe('a leave check that answers', () => {
  it('sends the stored frames once to capture-precheck and answers with codes only', async () => {
    const t = setup();
    const view = await t.service.run(request(), NOW);
    expect(view).toEqual({
      evidenceId: SET, checkedAt: NOW.toISOString(), frames: 3, readable: true,
      advice: [{ code: 'RESHOOT_SIDE_PASS', params: { part: 'BACK' } }, { code: 'MORE_LIGHT', params: {} }, { code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } }],
    });
    expect(t.generate).toHaveBeenCalledOnce();
    const sent = t.requests[0]!;
    expect(sent).toMatchObject({ feature: 'capture-precheck', vendorId: VENDOR, effort: 'low', maxTokens: 2048, timeoutMs: 30_000, systemPrefix: LEAVE_CHECK_SYSTEM });
    expect(sent.schema).toBe(LEAVE_CHECK_SCHEMA);
    expect(sent.operationId).toMatch(new RegExp(`^leave-${ASSET}-[0-9a-f-]{36}$`));
    // The frames in order, each after its label, then the task; nothing about the product.
    const content = sent.messages[0]!.content as { type: string; text?: string; data?: string }[];
    expect(content.filter((block) => block.type === 'image').map((block) => block.data)).toEqual(t.frames.map((frame) => frame.toString('base64')));
    expect(JSON.stringify(sent.messages)).not.toContain('product-1');
    expect(t.evidence.readFrames).toHaveBeenCalledWith(SET);
    expect(t.prechecks.callsSince).toHaveBeenCalledWith(VENDOR, new Date('2026-11-15T00:00:00.000Z'));
    expect(t.store.assetCalls).toHaveBeenCalledWith(VENDOR, ASSET);
  });

  it('an answer that cannot make out the product is not readable and carries no advice', async () => {
    const view = await setup({ answer: { ...ANSWER, productSeen: false } }).service.run(request(), NOW);
    expect(view).toMatchObject({ readable: false, advice: [] });
  });

  it('writes nothing: the service has no store write, and its view holds no model, cost or prompt version', async () => {
    const t = setup();
    const view = await t.service.run(request(), NOW);
    expect(Object.keys(view).sort()).toEqual(['advice', 'checkedAt', 'evidenceId', 'frames', 'readable']);
    expect(JSON.stringify(view)).not.toMatch(/haiku|call-1|leave-v1/);
    expect(Object.keys(t.store).sort()).toEqual(['asset', 'assetCalls', 'scanSetUploader']);
  });

  it('an invalid answer (no productSeen) is the client\'s AI_INVALID_OUTPUT, logged by operation and code only', async () => {
    const t = setup({ answer: { sidesMissing: ['BACK'] } });
    const warn = vi.spyOn((t.service as unknown as { log: { warn: (m: string) => void } }).log, 'warn').mockImplementation(() => undefined);
    await expect(t.service.run(request(), NOW)).rejects.toBeInstanceOf(AiInvalidOutputError);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toMatch(/^Capture leave check leave-.* failed: AI_INVALID_OUTPUT$/);
  });
});

describe('refusals cost nothing: no frame read, no call', () => {
  const refuses = async (t: ReturnType<typeof setup>, expected: new (...args: never[]) => Error, req = request()) => {
    await expect(t.service.run(req, NOW)).rejects.toBeInstanceOf(expected);
    expect(t.generate).not.toHaveBeenCalled();
  };

  it('503 while switched off or without evidence storage, before anything is read', async () => {
    for (const t of [setup({ enabled: false }), setup({ storage: false })]) {
      await refuses(t, ServiceUnavailableException);
      expect(t.store.asset).not.toHaveBeenCalled();
    }
    await refuses(setup(), ServiceUnavailableException, request({ vendorId: 'not-a-v7-id' }));
  });

  it('404 for an asset that is not a root vendor scan of this product', async () => {
    for (const asset of [null, { id: ASSET, tier: 'TIER1_PARAMETRIC', repairSourceAssetId: null }, { id: ASSET, tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: 'root' }]) {
      const t = setup({ asset });
      await refuses(t, NotFoundException);
      expect(t.evidence.assertObjectCaptureConsent).not.toHaveBeenCalled();
    }
  });

  it('the caller\'s consent is checked before the set (400 from the evidence service)', async () => {
    const t = setup();
    t.evidence.assertObjectCaptureConsent.mockRejectedValueOnce(new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_REQUIRED' }));
    await refuses(t, BadRequestException);
    expect(t.evidence.forAsset).not.toHaveBeenCalled();
  });

  it('409 LEAVE_CHECK_NO_FRAMES without a live set, below the required consent version, half recorded, or not a scan-frame set', async () => {
    for (const t of [
      setup({ sets: [] }), setup({ sets: [set({ consentVersion: 1 })], required: 2 }), setup({ sets: [set({ frameCount: 4 })] }), setup({ uploader: null }),
    ]) {
      await refuses(t, ConflictException);
      expect(t.evidence.readFrames).not.toHaveBeenCalled();
    }
  });

  it('403 LEAVE_CHECK_NOT_UPLOADER when a teammate asks about frames someone else uploaded', async () => {
    const t = setup({ uploader: { uploadedById: 'user-2' } });
    await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ response: { code: 'LEAVE_CHECK_NOT_UPLOADER' } });
    expect(t.generate).not.toHaveBeenCalled();
    await refuses(setup({ uploader: { uploadedById: null } }), ForbiddenException);
  });

  it('429 at 3 billed checks of the asset (no Retry-After) and at 30 billed calls of the vendor today (Retry-After to midnight)', async () => {
    const asset = setup({ assetCalls: 3 });
    await expect(asset.service.run(request(), NOW)).rejects.toMatchObject({ publicCode: 'CAPTURE_LEAVE_CHECK_ASSET_LIMIT', retryAfterSeconds: undefined });
    expect(asset.prechecks.callsSince).not.toHaveBeenCalled();
    const day = setup({ dayCalls: 30 });
    const error = await day.service.run(request(), NOW).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiHttpException);
    expect(error).toMatchObject({ publicCode: 'CAPTURE_LEAVE_CHECK_DAILY_LIMIT', retryAfterSeconds: 14 * 3600 });
    for (const t of [asset, day]) {
      expect(t.evidence.readFrames).not.toHaveBeenCalled();
      expect(t.generate).not.toHaveBeenCalled();
    }
    await setup({ assetCalls: 2, dayCalls: 29 }).service.run(request(), NOW);
  });

  it('a set that died between the look-up and the read is 409, not 404 or 500', async () => {
    await refuses(setup({ readFrames: async () => { throw new NotFoundException(); } }), ConflictException);
  });
});

describe('the call', () => {
  it('AI_BUSY is tried 4 times, 1 s apart, then passed on; other errors at once', async () => {
    const t = setup();
    t.generate.mockRejectedValue(new AiError('AI_BUSY'));
    await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ code: 'AI_BUSY' });
    expect(t.generate).toHaveBeenCalledTimes(4);
    expect(t.sleep).toHaveBeenCalledTimes(3);
    expect(t.sleep).toHaveBeenCalledWith(1000);
    const u = setup();
    u.generate.mockRejectedValueOnce(new AiError('AI_TIMEOUT'));
    await expect(u.service.run(request(), NOW)).rejects.toMatchObject({ code: 'AI_TIMEOUT' });
    expect(u.generate).toHaveBeenCalledOnce();
  });

  it('a client that went away: the signal goes to the model call, and an aborted one sends nothing', async () => {
    const t = setup();
    const gone = new AbortController();
    await t.service.run(request({ signal: gone.signal }), NOW);
    expect(t.requests[0]!.signal).toBe(gone.signal);
    gone.abort();
    const u = setup();
    await expect(u.service.run(request({ signal: gone.signal }), NOW)).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(u.generate).not.toHaveBeenCalled();
  });
});
