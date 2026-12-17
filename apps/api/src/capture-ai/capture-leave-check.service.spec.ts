import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AiHttpException } from '../ai/ai-http';
import type { AiLease } from '../ai/ai-lease.service';
import { AiError, AiInvalidOutputError } from '../ai/ai.errors';
import type { AiRequest } from '../ai/ai.types';
import type { EvidenceSet } from '../capture-evidence/capture-evidence.service';
import { CaptureLeaveCheckService, type LeaveCheckRequest } from './capture-leave-check.service';
import { LEAVE_CHECK_SYSTEM } from './leave-check-prompt';
import { DEFAULT_CONSENT_POLICY, legalConsentTexts, type ConsentTexts } from '../users/consent';
import { LEAVE_CHECK_CONSENT_VERSION, type LeaveCheckConsentRow, type LeaveCheckRead } from './leave-check-rules';
import { LEAVE_CHECK_SCHEMA } from './leave-check-schema';

/** OC-08d: the leave-check service with a stand-in model, a fake lease, fake stores and fake evidence. No database, no paid call. */
const VENDOR = '019a0000-0000-7000-8000-000000000001';
const ASSET = '019a0000-0000-7000-8000-0000000000a1';
const SET = '019a0000-0000-7000-8000-0000000000e1';
const NOW = new Date('2026-11-15T10:00:00.000Z');
const ANSWER = { productSeen: true, sidesMissing: ['BACK'], blur: 'NONE', closeups: ['HANDLE'], conditions: ['MORE_LIGHT'], placement: 'FREE_STANDING' };

const set = (over: Partial<EvidenceSet> = {}): EvidenceSet => ({
  id: SET, productId: 'product-1', assetId: ASSET, frameCount: 3,
  frames: Array.from({ length: 3 }, (_, i) => ({ width: 1280, height: 960, bytes: 1000 + i, sha256: `s${i}` })),
  consentVersion: 1, uploadedById: 'user-1', createdAt: NOW, expiresAt: NOW, ...over,
});

function setup(over: {
  enabled?: boolean; storage?: boolean; asset?: unknown; sets?: EvidenceSet[]; uploader?: { uploadedById: string | null } | null;
  assetCalls?: number; dayCalls?: number; answer?: unknown; required?: number;
  /** The caller's active OBJECT_CAPTURE rows that name a text. Default: version 2, `tr`, the shipped stand-in sha `sha`. */
  consents?: LeaveCheckConsentRow[];
  /** `latest.OBJECT_CAPTURE` of the policy. */
  latest?: number;
  /** Whether a text is released (`approved`); with `production` a draft cannot be granted. */
  released?: boolean; production?: boolean; noText?: boolean;
  /** Per text `version:locale`: its sha256 (absent = no such text) and whether it is released. Overrides the three above. */
  textShas?: Record<string, string>; releasedKeys?: string[];
  /** The real table instead of the stand-in. */
  texts?: ConsentTexts;
  readFrames?: (id: string, only?: readonly number[]) => Promise<Buffer[]>;
} = {}) {
  const order: string[] = [];
  const requests: AiRequest<LeaveCheckRead>[] = [];
  const generate = vi.fn(async (request: AiRequest<LeaveCheckRead>) => {
    order.push('generate');
    requests.push(request);
    const data = request.parse(over.answer ?? ANSWER);
    if (data === undefined) throw new AiInvalidOutputError();
    return { data, callId: 'call-1', model: 'claude-haiku-5-5', durationMs: 900 };
  });
  const lease: AiLease & { release: ReturnType<typeof vi.fn> } = {
    subject: `vendor:${VENDOR}`, ttlMs: 120_000, renew: vi.fn(async () => undefined), release: vi.fn(async () => { order.push('release'); }),
  };
  const leases = { acquire: vi.fn(async (_subject: string) => { order.push('lease'); return lease; }) };
  const store = {
    asset: vi.fn(async () => (over.asset === undefined ? { id: ASSET, tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null } : over.asset)),
    scanSetUploader: vi.fn(async () => (over.uploader === undefined ? { uploadedById: 'user-1' } : over.uploader)),
    assetCalls: vi.fn(async (_v: string, _a: string, _since: Date) => { order.push('assetCalls'); return over.assetCalls ?? 0; }),
    objectCaptureConsents: vi.fn(async (_userId: string): Promise<LeaveCheckConsentRow[]> => over.consents ?? [{ textVersion: 2, locale: 'tr', textSha256: 'sha' }]),
  };
  const prechecks = { callsSince: vi.fn(async (_v: string, _since: Date) => { order.push('dayCalls'); return over.dayCalls ?? 0; }) };
  const frames = [Buffer.from('f0'), Buffer.from('f1'), Buffer.from('f2')];
  const evidence = {
    enabled: over.storage ?? true,
    assertObjectCaptureConsent: vi.fn(async (_userId: string, _purpose?: string) => 2),
    // Review M1: the leave check reads the scan's sets through `forScan` (its newest version after a size re-check).
    forScan: vi.fn(async (_assetId: string) => over.sets ?? [set()]),
    readFrames: vi.fn(async (id: string, only?: readonly number[]) => {
      order.push('read');
      return over.readFrames ? over.readFrames(id, only) : (only ?? [0, 1, 2]).map((index) => frames[index]!);
    }),
  };
  const config = {
    captureLeaveCheckEnabled: over.enabled ?? true, ai: { leaseTtlSeconds: 120 },
    aiCapture: { monthlyBudgetMicroUsd: 5_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n },
    isProduction: over.production ?? false,
  };
  const policy = { required: { OBJECT_CAPTURE: over.required ?? 1 }, latest: { OBJECT_CAPTURE: over.latest ?? 2 } };
  const shas = over.textShas;
  const texts = over.texts ?? {
    sha256: vi.fn((_type: string, version: number, locale: string) => (shas ? shas[`${version}:${locale}`] : over.noText ? undefined : 'sha')),
    approved: vi.fn((_type: string, version: number, locale: string) => (over.releasedKeys ? over.releasedKeys.includes(`${version}:${locale}`) : over.released ?? true)),
  };
  const sleep = vi.fn(async (_ms: number): Promise<void> => undefined);
  const service = new CaptureLeaveCheckService(
    store as never, prechecks as never, { generate } as never, leases as never, evidence as never, config as never, policy as never, sleep, texts as ConsentTexts,
  );
  return { service, generate, lease, leases, store, prechecks, evidence, sleep, requests, frames, order, texts };
}

const request = (over: Partial<LeaveCheckRequest> = {}): LeaveCheckRequest => ({ vendorId: VENDOR, userId: 'user-1', productId: 'product-1', assetId: ASSET, ...over });

describe('a leave check that answers', () => {
  it('sends the chosen stored frames once to capture-precheck under the vendor lease, and answers with codes only', async () => {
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
    expect(sent.lease).toBe(t.lease);
    expect(t.leases.acquire).toHaveBeenCalledWith(`vendor:${VENDOR}`);
    expect(sent.operationId).toMatch(new RegExp(`^leave-${ASSET}-[0-9a-f-]{36}$`));
    const content = sent.messages[0]!.content as unknown as { type: string; data?: string }[];
    expect(content.filter((block) => block.type === 'image').map((block) => block.data)).toEqual(t.frames.map((frame) => frame.toString('base64')));
    expect(JSON.stringify(sent.messages)).not.toContain('product-1');
    // Only the planned frames are read; the consent checked is the caller's (the uploader's) for scan frames.
    expect(t.evidence.readFrames).toHaveBeenCalledWith(SET, [0, 1, 2]);
    expect(t.evidence.assertObjectCaptureConsent).toHaveBeenCalledWith('user-1', 'SCAN_FRAMES');
    expect(t.prechecks.callsSince).toHaveBeenCalledWith(VENDOR, new Date('2026-11-15T00:00:00.000Z'));
    // The per-asset count is bounded to the evidence window (review m9).
    expect(t.store.assetCalls).toHaveBeenCalledWith(VENDOR, ASSET, new Date('2026-10-16T10:00:00.000Z'));
    // Review M1: the sets of the scan the phone names (its newest version after a size re-check); the cap on the id it sends.
    expect(t.evidence.forScan).toHaveBeenCalledExactlyOnceWith(ASSET);
  });

  it('lease first, then both counts, then the read, then the call, then the release (review M1, m3)', async () => {
    const t = setup();
    await t.service.run(request(), NOW);
    expect(t.order).toEqual(['lease', 'assetCalls', 'dayCalls', 'read', 'generate', 'release']);
  });

  it('a set over 8 MB: only the planned frames are read', async () => {
    const big = set({ frameCount: 12, frames: Array.from({ length: 12 }, (_, i) => ({ width: 1280, height: 960, bytes: 1_000_000, sha256: `s${i}` })) });
    const t = setup({ sets: [big], readFrames: async (_id, only) => (only ?? []).map(() => Buffer.from('x')) });
    const view = await t.service.run(request(), NOW);
    const only = t.evidence.readFrames.mock.calls[0]![1]!;
    expect(only).toHaveLength(8);
    expect(view.frames).toBe(8);
  });

  it('an answer that cannot make out the product is not readable and carries no advice', async () => {
    const view = await setup({ answer: { ...ANSWER, productSeen: false } }).service.run(request(), NOW);
    expect(view).toMatchObject({ readable: false, advice: [] });
  });

  it('writes nothing: the store only reads, and the view holds no model, cost or prompt version', async () => {
    const t = setup();
    const view = await t.service.run(request(), NOW);
    expect(Object.keys(view).sort()).toEqual(['advice', 'checkedAt', 'evidenceId', 'frames', 'readable']);
    expect(JSON.stringify(view)).not.toMatch(/haiku|call-1|leave-v/);
    expect(Object.keys(t.store).sort()).toEqual(['asset', 'assetCalls', 'objectCaptureConsents', 'scanSetUploader']);
  });

  it('an invalid answer is the client\'s AI_INVALID_OUTPUT, logged by operation and code only; the lease is released', async () => {
    const t = setup({ answer: { sidesMissing: ['BACK'] } });
    const warn = vi.spyOn((t.service as unknown as { log: { warn: (m: string) => void } }).log, 'warn').mockImplementation(() => undefined);
    await expect(t.service.run(request(), NOW)).rejects.toBeInstanceOf(AiInvalidOutputError);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toMatch(/^Capture leave check leave-.* failed: AI_INVALID_OUTPUT$/);
    expect(t.lease.release).toHaveBeenCalledOnce();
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

  const outdated = async (t: ReturnType<typeof setup>, latestVersion = 2) => {
    await expect(t.service.run(request(), NOW)).rejects.toMatchObject({
      status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_OUTDATED', details: { requiredVersion: 2, latestVersion } },
    });
    expect(t.store.objectCaptureConsents).toHaveBeenCalledWith('user-1');
    expect(t.evidence.forScan).not.toHaveBeenCalled();
    expect(t.leases.acquire).not.toHaveBeenCalled();
    expect(t.evidence.readFrames).not.toHaveBeenCalled();
    expect(t.generate).not.toHaveBeenCalled();
  };

  it('OC-00 rule 25 (a): a caller whose consent is current for scan frames but only of version 1 gets 400 OUTDATED, before the set', async () => {
    const t = setup({ consents: [{ textVersion: 1, locale: 'tr', textSha256: 'sha' }] });
    await outdated(t);
    expect(LEAVE_CHECK_CONSENT_VERSION).toBe(2);
    expect(t.evidence.assertObjectCaptureConsent).toHaveBeenCalledWith('user-1', 'SCAN_FRAMES');
    // Version 2 and, once it is the latest, version 3 go on.
    await expect(setup().service.run(request(), NOW)).resolves.toMatchObject({ readable: true });
    await expect(setup({ latest: 3, consents: [{ textVersion: 3, locale: 'en', textSha256: 'sha' }] }).service.run(request(), NOW)).resolves.toMatchObject({ readable: true });
  });

  it('second review: a row with the draft\'s sha after the release (same version, wording changed) is OUTDATED', async () => {
    const released = { textShas: { '2:tr': 'released-sha', '2:en': 'released-sha-en' }, releasedKeys: ['2:tr', '2:en'], production: true };
    const t = setup({ ...released, consents: [{ textVersion: 2, locale: 'tr', textSha256: 'draft-sha' }] });
    expect(t.service.gate()).toBe('ON');
    await outdated(t);
    // A row of the released wording goes on.
    await expect(setup({ ...released, consents: [{ textVersion: 2, locale: 'tr', textSha256: 'released-sha' }] }).service.run(request(), NOW))
      .resolves.toMatchObject({ readable: true });
    // The sha must belong to the row's own locale.
    await outdated(setup({ ...released, consents: [{ textVersion: 2, locale: 'en', textSha256: 'released-sha' }] }));
  });

  it('second review: a row in a locale whose text is not grantable here (a draft in production) is OUTDATED', async () => {
    const onlyTr = { textShas: { '2:tr': 'sha-tr', '2:en': 'sha-en' }, releasedKeys: ['2:tr'], production: true };
    expect(setup(onlyTr).service.gate()).toBe('ON');
    await outdated(setup({ ...onlyTr, consents: [{ textVersion: 2, locale: 'en', textSha256: 'sha-en' }] }));
    await expect(setup({ ...onlyTr, consents: [{ textVersion: 2, locale: 'tr', textSha256: 'sha-tr' }] }).service.run(request(), NOW))
      .resolves.toMatchObject({ readable: true });
  });

  it('second review: v3 released while v2 never was: the route is on, a v3 grant goes on, a v2 (draft) grant is OUTDATED', async () => {
    const v3 = { latest: 3, textShas: { '2:tr': 'sha-v2', '3:tr': 'sha-v3' }, releasedKeys: ['3:tr'], production: true };
    expect(setup(v3).service.gate()).toBe('ON');
    await expect(setup({ ...v3, consents: [{ textVersion: 3, locale: 'tr', textSha256: 'sha-v3' }] }).service.run(request(), NOW))
      .resolves.toMatchObject({ readable: true });
    await outdated(setup({ ...v3, consents: [{ textVersion: 2, locale: 'tr', textSha256: 'sha-v2' }] }), 3);
    // Neither released: dark.
    expect(setup({ ...v3, releasedKeys: [] }).service.gate()).toBe('CONSENT_TEXT_UNRELEASED');
  });

  it('as shipped (the real legal texts, production, the default policy): the route is unavailable', async () => {
    const t = setup({ texts: legalConsentTexts, production: true, latest: DEFAULT_CONSENT_POLICY.latest.OBJECT_CAPTURE });
    expect(t.service.gate()).toBe('CONSENT_TEXT_UNRELEASED');
    await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ status: 503, response: { code: 'CAPTURE_LEAVE_CHECK_UNAVAILABLE' } });
    expect(t.store.asset).not.toHaveBeenCalled();
    expect(t.generate).not.toHaveBeenCalled();
  });

  it('503 while the version-2 text cannot be granted here: a draft in production, no such text, or latest below 2; nothing is read', async () => {
    for (const t of [setup({ production: true, released: false }), setup({ noText: true }), setup({ latest: 1 })]) {
      expect(t.service.gate()).toBe('CONSENT_TEXT_UNRELEASED');
      await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ status: 503, response: { code: 'CAPTURE_LEAVE_CHECK_UNAVAILABLE' } });
      expect(t.store.asset).not.toHaveBeenCalled();
      expect(t.evidence.assertObjectCaptureConsent).not.toHaveBeenCalled();
      expect(t.generate).not.toHaveBeenCalled();
    }
    // The text asked about is OBJECT_CAPTURE version 2.
    const draft = setup({ production: true, released: false });
    draft.service.gate();
    expect(draft.texts.approved).toHaveBeenCalledWith('OBJECT_CAPTURE', 2, expect.any(String));
    // A draft outside production, and a released text in production, are grantable.
    expect(setup({ production: false, released: false }).service.gate()).toBe('ON');
    expect(setup({ production: true, released: true }).service.gate()).toBe('ON');
  });

  it('the caller\'s consent is checked before the set (400 from the evidence service)', async () => {
    const t = setup();
    t.evidence.assertObjectCaptureConsent.mockRejectedValueOnce(new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_REQUIRED' }));
    await refuses(t, BadRequestException);
    expect(t.evidence.forScan).not.toHaveBeenCalled();
  });

  it('409 LEAVE_CHECK_NO_FRAMES without a live set, below the required consent version, half recorded, not a scan-frame set, or no frame to send', async () => {
    const tooBig = set({ frameCount: 1, frames: [{ width: 1, height: 1, bytes: 9_000_000, sha256: 's' }] });
    for (const t of [
      setup({ sets: [] }), setup({ sets: [set({ consentVersion: 1 })], required: 2 }), setup({ sets: [set({ frameCount: 4 })] }), setup({ uploader: null }),
      setup({ sets: [tooBig] }),
    ]) {
      await refuses(t, ConflictException);
      expect(t.evidence.readFrames).not.toHaveBeenCalled();
      expect(t.leases.acquire).not.toHaveBeenCalled();
    }
  });

  it('403 LEAVE_CHECK_NOT_UPLOADER when a teammate asks about frames someone else uploaded; nothing is read', async () => {
    for (const uploadedById of ['user-2', null]) {
      const t = setup({ uploader: { uploadedById } });
      await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ response: { code: 'LEAVE_CHECK_NOT_UPLOADER' } });
      expect(t.evidence.readFrames).not.toHaveBeenCalled();
      expect(t.leases.acquire).not.toHaveBeenCalled();
      await refuses(setup({ uploader: { uploadedById } }), ForbiddenException);
    }
  });

  it('429 at 3 billed checks of the asset (no Retry-After) and at 30 billed calls of the vendor today (Retry-After to midnight); the lease is released', async () => {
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
      expect(t.lease.release).toHaveBeenCalledOnce();
    }
    await setup({ assetCalls: 2, dayCalls: 29 }).service.run(request(), NOW);
  });

  it('a set that died between the look-up and the read is 409, not 404 or 500', async () => {
    await refuses(setup({ readFrames: async () => { throw new NotFoundException(); } }), ConflictException);
  });

  it('a storage failure stays 503; a hash mismatch or a short read becomes 503 EVIDENCE_STORAGE_UNAVAILABLE, logged by name only (review m4, m7)', async () => {
    const t = setup({ readFrames: async () => { throw new ServiceUnavailableException({ code: 'EVIDENCE_STORAGE_UNAVAILABLE' }); } });
    await refuses(t, ServiceUnavailableException);
    const u = setup({ readFrames: async () => { throw Object.assign(new Error('capture evidence: a frame does not match its record (bucket/key)'), { name: 'Error' }); } });
    const warn = vi.spyOn((u.service as unknown as { log: { warn: (m: string) => void } }).log, 'warn').mockImplementation(() => undefined);
    await expect(u.service.run(request(), NOW)).rejects.toMatchObject({ status: 503, response: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } });
    expect(warn.mock.calls[0]![0]).not.toMatch(/bucket|key|match/);
    expect(u.generate).not.toHaveBeenCalled();
    expect(u.lease.release).toHaveBeenCalledOnce();
    const short = setup({ readFrames: async () => [Buffer.from('only one')] });
    await expect(short.service.run(request(), NOW)).rejects.toMatchObject({ status: 503 });
    expect(short.generate).not.toHaveBeenCalled();
  });
});

describe('the vendor lease (review M1, m3)', () => {
  it('AI_BUSY on the lease is tried 4 times, 1 s apart, then passed on; nothing was counted, read or sent', async () => {
    const t = setup();
    t.leases.acquire.mockRejectedValue(new AiError('AI_BUSY'));
    await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ code: 'AI_BUSY' });
    expect(t.leases.acquire).toHaveBeenCalledTimes(4);
    expect(t.sleep).toHaveBeenCalledTimes(3);
    expect(t.sleep).toHaveBeenCalledWith(1000);
    expect(t.store.assetCalls).not.toHaveBeenCalled();
    expect(t.evidence.readFrames).not.toHaveBeenCalled();
    expect(t.generate).not.toHaveBeenCalled();
  });

  it('a withdrawal while the leave check waits for the lease: the read after it sees the expired set; no call is made', async () => {
    const t = setup();
    const state = { live: true };
    t.leases.acquire.mockRejectedValueOnce(new AiError('AI_BUSY'));
    // The withdrawal (expireLiveSetsOfUser) commits while the check sleeps.
    t.sleep.mockImplementationOnce(async () => { state.live = false; });
    t.evidence.readFrames.mockImplementation(async () => { if (!state.live) throw new NotFoundException(); return t.frames; });
    await expect(t.service.run(request(), NOW)).rejects.toBeInstanceOf(ConflictException);
    expect(t.generate).not.toHaveBeenCalled();
    expect(t.lease.release).toHaveBeenCalledOnce();
  });

  it('an overlapping check of the same asset counts after the first one\'s ledger row exists: the third billed check is refused', async () => {
    // The first request holds the lease; its call writes a costed row before it releases. The second waits, then counts.
    const t = setup();
    let billed = 2;
    t.store.assetCalls.mockImplementation(async () => billed);
    t.generate.mockImplementationOnce(async (req: AiRequest<LeaveCheckRead>) => {
      billed += 1;
      return { data: req.parse(ANSWER)!, callId: 'c', model: 'm', durationMs: 1 };
    });
    // A real pause between lease tries, so the first request finishes while the second waits.
    t.sleep.mockImplementation((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms / 100)));
    let held = false;
    t.leases.acquire.mockImplementation(async () => {
      if (held) throw new AiError('AI_BUSY');
      held = true;
      return { ...t.lease, release: vi.fn(async () => { held = false; }) };
    });
    const first = t.service.run(request(), NOW);
    const second = t.service.run(request(), NOW);
    await expect(first).resolves.toMatchObject({ readable: true });
    await expect(second).rejects.toMatchObject({ publicCode: 'CAPTURE_LEAVE_CHECK_ASSET_LIMIT' });
    expect(t.generate).toHaveBeenCalledOnce();
  });

  it('the call is not retried: AI_BUSY from the client (a lost lease) or a timeout is passed on at once', async () => {
    for (const code of ['AI_BUSY', 'AI_TIMEOUT'] as const) {
      const t = setup();
      t.generate.mockRejectedValueOnce(new AiError(code));
      await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ code });
      expect(t.generate).toHaveBeenCalledOnce();
      expect(t.lease.release).toHaveBeenCalledOnce();
    }
  });

  it('a client that went away: the signal goes to the call; aborted before the lease or after the read, nothing is sent', async () => {
    const t = setup();
    const gone = new AbortController();
    await t.service.run(request({ signal: gone.signal }), NOW);
    expect(t.requests[0]!.signal).toBe(gone.signal);
    gone.abort();
    const u = setup();
    await expect(u.service.run(request({ signal: gone.signal }), NOW)).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(u.leases.acquire).not.toHaveBeenCalled();
    const late = new AbortController();
    const v = setup({ readFrames: async () => { late.abort(); return [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')]; } });
    await expect(v.service.run(request({ signal: late.signal }), NOW)).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(v.generate).not.toHaveBeenCalled();
    expect(v.lease.release).toHaveBeenCalledOnce();
  });
});
