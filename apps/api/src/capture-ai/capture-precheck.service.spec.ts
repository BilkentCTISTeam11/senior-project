import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import sharp from 'sharp';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiHttpException } from '../ai/ai-http';
import { AiError, AiInvalidOutputError } from '../ai/ai.errors';
import type { AiRequest } from '../ai/ai.types';
import { realConsentCheck } from '../capture-evidence/__fixtures__/consent-check';
import { DRAFT_ERA_SHA, objectCaptureTextSha } from '../../test/helpers/object-capture-texts';
import { CapturePrecheckService, type PrecheckRequest } from './capture-precheck.service';
import type { StoredPrecheck } from './precheck-answer';
import { PRECHECK_SYSTEM } from './precheck-prompt';
import type { PrecheckRow } from './precheck-rules';
import { PRECHECK_SCHEMA } from './precheck-schema';
import type { PrecheckInsert } from './precheck-store';

/** OC-08c: the pre-check service with a fake model, a fake store and real photo decoding. No database, no paid call. */
const VENDOR = '019a0000-0000-7000-8000-000000000001';
const NOW = new Date('2026-11-14T10:00:00.000Z');
const ANSWER = {
  route: 'SCAN', complexity: 'COMPLEX', reflective: 'NONE', blockers: ['THIN_PARTS', 'SEE_THROUGH'], frontal: true, frontRatio: 1.2,
  conditions: ['CLEAR_SURROUNDINGS'], photoSlots: ['FRONT', 'OTHER'],
};

let jpeg: Buffer;
beforeAll(async () => {
  jpeg = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#a49482' } }).jpeg().toBuffer();
});

function setup(over: { enabled?: boolean; captureBudget?: bigint; calls?: number; answer?: unknown; ttl?: number } = {}) {
  const requests: AiRequest<StoredPrecheck>[] = [];
  const generate = vi.fn(async (request: AiRequest<StoredPrecheck>) => {
    requests.push(request);
    const data = request.parse(over.answer ?? ANSWER);
    if (data === undefined) throw new AiInvalidOutputError();
    return { data, callId: 'call-1', model: 'claude-haiku-5-5', durationMs: 900 };
  });
  const rows: PrecheckInsert[] = [];
  const store = {
    callsSince: vi.fn(async () => over.calls ?? 0),
    insert: vi.fn(async (input: PrecheckInsert): Promise<PrecheckRow> => {
      rows.push(input);
      return { id: 'row-1', source: input.source, ...input.answer, createdAt: NOW };
    }),
    latest: vi.fn(async (): Promise<PrecheckRow | null> => null),
  };
  const evidence = { assertObjectCaptureConsent: vi.fn(async (_userId: string, _purpose?: 'SCAN_FRAMES' | 'PRODUCT_PHOTOS'): Promise<number> => 1) };
  const config = {
    capturePrecheckEnabled: over.enabled ?? true, ai: { leaseTtlSeconds: over.ttl ?? 120 },
    aiCapture: { monthlyBudgetMicroUsd: over.captureBudget ?? 5_000_000n, vendorMonthlyBudgetMicroUsd: 5_000_000n },
  };
  const sleep = vi.fn(async () => undefined);
  const service = new CapturePrecheckService(store as never, { generate } as never, evidence as never, config as never, sleep);
  return { service, generate, store, evidence, sleep, requests, rows };
}

const request = (over: Partial<PrecheckRequest> = {}): PrecheckRequest => ({
  vendorId: VENDOR, userId: 'user-1', product: { id: 'product-1', width: 1, depth: 0.5, height: 1 }, source: 'PHOTOS', photos: [jpeg, jpeg], ...over,
});

describe('a pre-check that answers', () => {
  it('a string chair (OC-00 rule 17): the photo route is proposed with a warning and the blockers; the answer is stored as read', async () => {
    const t = setup();
    const view = await t.service.run(request(), NOW);
    expect(view).toStrictEqual({
      id: 'row-1', createdAt: NOW.toISOString(), source: 'PHOTOS', route: 'PHOTO', scanWarning: true, blockers: ['THIN_PARTS', 'SEE_THROUGH'],
      size: 'UNKNOWN', advice: [{ code: 'USE_PHOTO_ROUTE', params: {} }, { code: 'CLEAR_SURROUNDINGS', params: {} }],
      photos: { slots: ['FRONT', null], missingFromThese: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']] },
    });
    // Complexity and reflectivity are kept for the build job (OC-10) and not sent to the vendor.
    expect(t.rows[0]!.answer).toMatchObject({ complexity: 'COMPLEX', reflective: 'NONE' });
    // Stored: what the model read (its own route SCAN), not what code derived from it.
    expect(t.rows[0]).toMatchObject({
      productId: 'product-1', vendorId: VENDOR, requestedById: 'user-1', source: 'PHOTOS', promptVersion: 'precheck-v2', model: 'claude-haiku-5-5', aiCallId: 'call-1',
      answer: { route: 'SCAN', blockers: ['THIN_PARTS', 'SEE_THROUGH'], frontRatio: 1.2, photoSlots: ['FRONT', null] },
    });
    expect(t.rows[0]!.operationId).toMatch(/^precheck-[0-9a-f-]{36}$/);
  });

  it('calls capture-precheck once: Haiku\'s feature, effort low, 20 s, the vendor\'s own lease, the closed schema', async () => {
    const t = setup();
    await t.service.run(request({ photos: [jpeg] }), NOW);
    expect(t.generate).toHaveBeenCalledOnce();
    const sent = t.requests[0]!;
    expect(sent).toMatchObject({ feature: 'capture-precheck', vendorId: VENDOR, effort: 'low', maxTokens: 2048, timeoutMs: 20_000, systemPrefix: PRECHECK_SYSTEM, schema: PRECHECK_SCHEMA });
    expect(sent.operationId).toBe(t.rows[0]!.operationId);
    expect(sent).not.toHaveProperty('userId');
    expect(sent).not.toHaveProperty('leaseScope');
    expect(setup({ ttl: 20 }).service.gate()).toBe('ON');
  });

  it('sends the re-encoded photos and nothing else about the product: no size, nothing a vendor wrote', async () => {
    const t = setup();
    await t.service.run(request({ photos: [jpeg], product: { id: 'product-1', width: 2.064, depth: 0.6, height: 2.16 } }), NOW);
    const content = t.requests[0]!.messages[0]!.content;
    expect(content.map((block) => block.type)).toEqual(['text', 'image', 'text']);
    const image = content[1] as { data: string; mediaType: string };
    expect(image.mediaType).toBe('image/jpeg');
    expect(Buffer.from(image.data, 'base64').subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const said = JSON.stringify([t.requests[0]!.systemPrefix, content.filter((block) => block.type === 'text')]);
    // The declared size would only pull the ratio toward itself; the comparison happens in code afterwards.
    expect(said).not.toMatch(/2064|2160|\b600\b|\d mm|declared/i);
    expect(JSON.stringify(content.filter((block) => block.type === 'text'))).not.toMatch(/product-1|user-1|name|category/i);
  });

  it('the owner\'s first product: a declared size that does not fit the frontal photo is asked back (CHECK_SIZE)', async () => {
    const t = setup({ answer: { ...ANSWER, blockers: [], route: 'PHOTO', conditions: [], photoSlots: ['FRONT'] } });
    const view = await t.service.run(request({ photos: [jpeg], product: { id: 'product-1', width: 2.064, depth: 0.6, height: 2.16 } }), NOW);
    expect(view).toMatchObject({ size: 'MISMATCH', scanWarning: false, route: 'PHOTO' });
    expect(view.advice.map((a) => a.code)).toEqual(['USE_PHOTO_ROUTE', 'CHECK_SIZE']);
  });

  it('the first frames of a scan are checked the same way, without the frontal-photo advice', async () => {
    const t = setup({ answer: { ...ANSWER, frontal: false, frontRatio: null } });
    const view = await t.service.run(request({ source: 'SCAN_FRAMES' }), NOW);
    expect(view).toMatchObject({ source: 'SCAN_FRAMES', route: 'PHOTO', scanWarning: true, size: 'UNKNOWN' });
    expect(view.advice.map((a) => a.code)).not.toContain('PHOTO_NOT_FRONTAL');
    expect((t.requests[0]!.messages[0]!.content.at(-1) as { text: string }).text).toMatch(/phone scan/);
  });

  it('the vendor JSON has no ratio, model, cost, call id or prompt version', async () => {
    const json = JSON.stringify(await setup().service.run(request(), NOW));
    for (const secret of ['1.2', 'frontRatio', 'frontal', 'haiku', 'call-1', 'precheck-v', 'operationId', 'Usd', 'COMPLEX', 'complexity', 'reflective', VENDOR]) expect(json).not.toContain(secret);
  });

  it('a paid answer that cannot be stored is still returned, with id null', async () => {
    const t = setup();
    t.store.insert.mockRejectedValueOnce(new Error('db down'));
    const view = await t.service.run(request(), NOW);
    expect(view).toMatchObject({ id: null, route: 'PHOTO', scanWarning: true, createdAt: NOW.toISOString() });
  });
});

describe('what is refused before anything is spent', () => {
  it('503 while switched off or while a capture budget is 0: nothing is read, counted or sent', async () => {
    for (const t of [setup({ enabled: false }), setup({ captureBudget: 0n }), setup({ ttl: 12 })]) {
      await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ response: { code: 'CAPTURE_PRECHECK_UNAVAILABLE' }, status: 503 });
      expect(t.evidence.assertObjectCaptureConsent).not.toHaveBeenCalled();
      expect(t.store.callsSince).not.toHaveBeenCalled();
      expect(t.generate).not.toHaveBeenCalled();
    }
    expect(setup({ enabled: false }).service.gate()).toBe('DISABLED');
  });

  it('400 FRAMES_COUNT without a photo or with three', async () => {
    for (const photos of [[], [jpeg, jpeg, jpeg]]) {
      const t = setup();
      await expect(t.service.run(request({ photos }), NOW)).rejects.toMatchObject({ response: { code: 'FRAMES_COUNT' } });
      expect(t.generate).not.toHaveBeenCalled();
    }
  });

  it('the caller\'s OBJECT_CAPTURE consent is required: without it nothing is decoded or sent', async () => {
    const t = setup();
    t.evidence.assertObjectCaptureConsent.mockRejectedValueOnce(new BadRequestException({ code: 'OBJECT_CAPTURE_CONSENT_REQUIRED', message: 'x' }));
    await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ response: { code: 'OBJECT_CAPTURE_CONSENT_REQUIRED' } });
    expect(t.evidence.assertObjectCaptureConsent).toHaveBeenCalledWith('user-1');
    expect(t.store.callsSince).not.toHaveBeenCalled();
    expect(t.generate).not.toHaveBeenCalled();
  });

  it('OC-08d consent review (the real check): a grant of another wording (a draft-era sha) or of the other locale\'s sha is OUTDATED; nothing is decoded or sent', async () => {
    for (const rows of [[{ textVersion: 2, textSha256: DRAFT_ERA_SHA }], [{ textVersion: 2, locale: 'en' as const, textSha256: objectCaptureTextSha(2, 'tr') }]]) {
      const t = setup();
      t.evidence.assertObjectCaptureConsent.mockImplementation(realConsentCheck({ 'user-1': rows }).assertObjectCaptureConsent);
      await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ status: 400, response: { code: 'OBJECT_CAPTURE_CONSENT_OUTDATED' } });
      expect(t.store.callsSince).not.toHaveBeenCalled();
      expect(t.generate).not.toHaveBeenCalled();
    }
    const ok = setup();
    ok.evidence.assertObjectCaptureConsent.mockImplementation(realConsentCheck({ 'user-1': [{ textVersion: 2 }] }).assertObjectCaptureConsent);
    await ok.service.run(request(), NOW);
    expect(ok.generate).toHaveBeenCalledOnce();
  });

  it('429 CAPTURE_PRECHECK_DAILY_LIMIT at 30 ledger rows of the vendor since UTC midnight, with Retry-After to the next day', async () => {
    const t = setup({ calls: 30 });
    const error = await t.service.run(request(), NOW).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiHttpException);
    expect(error).toMatchObject({ publicCode: 'CAPTURE_PRECHECK_DAILY_LIMIT', retryAfterSeconds: 14 * 3600 });
    expect((error as AiHttpException).getStatus()).toBe(429);
    // The client builds "when" from Retry-After; the sentence names no day.
    expect(JSON.stringify((error as AiHttpException).getResponse())).not.toMatch(/tomorrow|today'?s? .*again/i);
    expect(t.store.callsSince).toHaveBeenCalledWith(VENDOR, new Date('2026-11-14T00:00:00.000Z'));
    expect(t.generate).not.toHaveBeenCalled();
    // One below the cap goes through.
    const under = setup({ calls: 29 });
    await under.service.run(request(), NOW);
    expect(under.generate).toHaveBeenCalledOnce();
  });

  it('a photo that is not a JPEG is a 400 naming the photo; nothing is sent', async () => {
    const t = setup();
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).png().toBuffer();
    await expect(t.service.run(request({ photos: [jpeg, png] }), NOW)).rejects.toMatchObject({ response: { code: 'IMAGE_FORMAT', details: { frame: 1 } } });
    expect(t.generate).not.toHaveBeenCalled();
  });

  it('a vendor id the client would refuse is "not available", not a 500', async () => {
    const t = setup();
    await expect(t.service.run(request({ vendorId: 'not-a-uuid' }), NOW)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(t.generate).not.toHaveBeenCalled();
  });
});

describe('a client that goes away', () => {
  it('the request\'s signal reaches the model call, so the client cuts it off and books it', async () => {
    const t = setup();
    const gone = new AbortController();
    await t.service.run(request({ signal: gone.signal }), NOW);
    expect(t.requests[0]!.signal).toBe(gone.signal);
    // Without one, none is invented.
    const plain = setup();
    await plain.service.run(request(), NOW);
    expect(plain.requests[0]).not.toHaveProperty('signal');
  });

  it('gone before the call: nothing is sent; gone while waiting for the vendor\'s lease: no further try', async () => {
    const before = setup();
    const gone = new AbortController();
    gone.abort();
    await expect(before.service.run(request({ signal: gone.signal }), NOW)).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(before.generate).not.toHaveBeenCalled();

    const waiting = setup();
    const leaving = new AbortController();
    waiting.generate.mockRejectedValue(new AiError('AI_BUSY'));
    waiting.sleep.mockImplementationOnce(async () => { leaving.abort(); });
    await expect(waiting.service.run(request({ signal: leaving.signal }), NOW)).rejects.toMatchObject({ code: 'AI_ABORTED' });
    expect(waiting.generate).toHaveBeenCalledOnce();
    expect(waiting.store.insert).not.toHaveBeenCalled();
  });
});

describe('failures of the call', () => {
  it('AI_BUSY (the vendor\'s lease is taken) is tried again a few times, a second apart, then answers', async () => {
    const t = setup();
    t.generate.mockRejectedValueOnce(new AiError('AI_BUSY')).mockRejectedValueOnce(new AiError('AI_BUSY'));
    const view = await t.service.run(request(), NOW);
    expect(view.route).toBe('PHOTO');
    expect(t.generate).toHaveBeenCalledTimes(3);
    expect(t.sleep).toHaveBeenCalledTimes(2);
    expect(t.sleep).toHaveBeenCalledWith(1000);
    // Every try is the same operation: one ledger operation id, one row.
    expect(new Set(t.requests.map((r) => r.operationId)).size).toBe(1);
    expect(t.rows).toHaveLength(1);
  });

  it('after four busy tries the error is passed on (429 by the AI error filter) and nothing is stored', async () => {
    const t = setup();
    t.generate.mockRejectedValue(new AiError('AI_BUSY'));
    await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ code: 'AI_BUSY' });
    expect(t.generate).toHaveBeenCalledTimes(4);
    expect(t.sleep).toHaveBeenCalledTimes(3);
    expect(t.store.insert).not.toHaveBeenCalled();
  });

  it.each(['AI_BUDGET_EXCEEDED', 'AI_TIMEOUT', 'AI_UNAVAILABLE', 'AI_REFUSAL', 'AI_RATE_LIMITED', 'AI_PROVIDER_AUTH'] as const)(
    '%s is passed on at once, without a retry and without a row', async (code) => {
      const t = setup();
      t.generate.mockRejectedValueOnce(new AiError(code));
      await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ code });
      expect(t.generate).toHaveBeenCalledOnce();
      expect(t.sleep).not.toHaveBeenCalled();
      expect(t.store.insert).not.toHaveBeenCalled();
    });

  it('an answer without a usable route is an invalid output (booked by the client), not a guess', async () => {
    const t = setup({ answer: { ...ANSWER, route: 'TELEPORT' } });
    await expect(t.service.run(request(), NOW)).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT' });
    expect(t.store.insert).not.toHaveBeenCalled();
  });
});

describe('reading the latest pre-check', () => {
  beforeEach(() => vi.clearAllMocks());
  it('is null without one, and calls no model', async () => {
    const t = setup();
    expect(await t.service.latest({ id: 'product-1', width: 1, depth: 1, height: 1 })).toBeNull();
    expect(t.generate).not.toHaveBeenCalled();
  });
  it('compares with the size declared now, and works while the pre-check is switched off', async () => {
    const t = setup({ enabled: false });
    t.store.latest.mockResolvedValue({
      id: 'row-9', source: 'PHOTOS', route: 'PHOTO', complexity: 'SIMPLE', reflective: 'NONE', blockers: [], frontal: true, frontRatio: 1.2, conditions: [],
      photoSlots: ['FRONT'], createdAt: NOW,
    });
    expect(await t.service.latest({ id: 'product-1', width: 2.064, depth: 0.6, height: 2.16 })).toMatchObject({ id: 'row-9', size: 'MISMATCH' });
    expect(await t.service.latest({ id: 'product-1', width: 2.592, depth: 0.6, height: 2.16 })).toMatchObject({ id: 'row-9', size: 'OK' });
    expect(t.store.latest).toHaveBeenCalledWith('product-1');
  });
});
