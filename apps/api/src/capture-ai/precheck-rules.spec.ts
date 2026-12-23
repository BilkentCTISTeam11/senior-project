import { CAPTURE_SCAN_BLOCKERS } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { StoredPrecheck } from './precheck-answer';
import {
  PRECHECK_VENDOR_DAILY, precheckAdvice, precheckCallTimeoutMs, precheckFrontRead, precheckGate, precheckMessage, precheckRoute, precheckSizeVerdict, secondsToNextUtcDay,
  storedPrecheckOf, utcDayStart, vendorPrecheck, type PrecheckRow,
} from './precheck-rules';

/** OC-08c: the pre-check's rules, each on its own. */
const read = (over: Partial<StoredPrecheck> = {}): StoredPrecheck => ({
  route: 'EITHER', complexity: 'MEDIUM', reflective: 'NONE', blockers: [], frontal: true, frontRatio: 1, conditions: [], photoSlots: ['FRONT'], ...over,
});
const row = (over: Partial<PrecheckRow> = {}): PrecheckRow => ({
  id: 'p1', source: 'PHOTOS', route: 'EITHER', complexity: 'MEDIUM', reflective: 'NONE', blockers: [], frontal: true, frontRatio: 1, conditions: [], photoSlots: ['FRONT'],
  createdAt: new Date(Date.UTC(2026, 10, 14, 12)), ...over,
});
/** Every key anywhere in a JSON value. */
function keys(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keys(item, into));
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { into.add(key); keys(item, into); }
  return into;
}

describe('gate and limits', () => {
  const on = { enabled: true, captureBudgetMicroUsd: 1n, vendorBudgetMicroUsd: 1n, leaseTtlSeconds: 120 };
  it('is off by default, without either capture budget, or when the lease is too short for the call', () => {
    expect(precheckGate(on)).toBe('ON');
    expect(precheckGate({ ...on, enabled: false })).toBe('DISABLED');
    expect(precheckGate({ ...on, captureBudgetMicroUsd: 0n })).toBe('BUDGET_ZERO');
    expect(precheckGate({ ...on, vendorBudgetMicroUsd: 0n })).toBe('BUDGET_ZERO');
    expect(precheckGate({ ...on, leaseTtlSeconds: 14 })).toBe('TIMEOUT_TOO_SHORT');
    expect(precheckGate({ ...on, leaseTtlSeconds: 15 })).toBe('ON');
  });
  it('the call gets 20 s, or the lease TTL less 5 s when that is shorter', () => {
    expect(precheckCallTimeoutMs(120)).toBe(20_000);
    expect(precheckCallTimeoutMs(20)).toBe(15_000);
  });
  it('the daily cap counts from UTC midnight and says when it ends', () => {
    expect(PRECHECK_VENDOR_DAILY).toBe(30);
    expect(utcDayStart(new Date('2026-11-14T23:59:59.500Z')).toISOString()).toBe('2026-11-14T00:00:00.000Z');
    expect(secondsToNextUtcDay(new Date('2026-11-14T23:59:59.500Z'))).toBe(1);
    expect(secondsToNextUtcDay(new Date('2026-11-14T00:00:00.000Z'))).toBe(86_400);
  });
});

describe('size check (in code)', () => {
  const size = (width: number, depth: number, height: number) => ({ width, depth, height });
  it('the owner\'s first product: declared 2064 x 2160 mm, every photo 1.2 times as wide as high: MISMATCH', () => {
    expect(precheckSizeVerdict(read({ frontRatio: 1.2 }), size(2.064, 0.6, 2.16))).toBe('MISMATCH');
    // The same product with its size corrected (2592 wide) is fine: the verdict is derived at read, so nothing stale is kept.
    expect(precheckSizeVerdict(read({ frontRatio: 1.2 }), size(2.592, 0.6, 2.16))).toBe('OK');
  });
  it('within 12 % OK, between 12 and 20 % UNKNOWN, beyond 20 % MISMATCH, on a log scale in both directions', () => {
    const declared = size(1, 0.4, 1); // width over height 1
    for (const ratio of [1, 1.11, 1 / 1.11]) expect(precheckSizeVerdict(read({ frontRatio: ratio }), declared)).toBe('OK');
    for (const ratio of [1.13, 1.19, 1 / 1.13, 1 / 1.19]) expect(precheckSizeVerdict(read({ frontRatio: ratio }), declared)).toBe('UNKNOWN');
    for (const ratio of [1.21, 1 / 1.21, 2, 0.4 * 1.3]) expect(precheckSizeVerdict(read({ frontRatio: ratio }), declared)).toBe('MISMATCH');
    // Exactly on a limit falls on the milder side.
    expect(precheckSizeVerdict(read({ frontRatio: 1.2 }), declared)).toBe('UNKNOWN');
    expect(precheckSizeVerdict(read({ frontRatio: 1.12 }), declared)).toBe('OK');
  });
  it('vendors swap width and depth: the nearer of width over height and depth over height counts', () => {
    // Declared 600 wide, 1800 deep, 900 high; the photo shows the 1800 side as the front (2:1).
    expect(precheckSizeVerdict(read({ frontRatio: 2 }), size(0.6, 1.8, 0.9))).toBe('OK');
    expect(precheckSizeVerdict(read({ frontRatio: 0.667 }), size(0.6, 1.8, 0.9))).toBe('OK');
    expect(precheckSizeVerdict(read({ frontRatio: 1.2 }), size(0.6, 1.8, 0.9))).toBe('MISMATCH');
  });
  it('is UNKNOWN when nothing was compared: not frontal, no ratio, or no usable declared size', () => {
    expect(precheckSizeVerdict(read({ frontal: false, frontRatio: null }), size(1, 1, 1))).toBe('UNKNOWN');
    expect(precheckSizeVerdict(read({ frontal: null, frontRatio: 3 }), size(1, 1, 1))).toBe('UNKNOWN');
    expect(precheckSizeVerdict(read({ frontRatio: 3, photoSlots: ['DIAGONAL_RIGHT'] }), size(1, 1, 1))).toBe('UNKNOWN');
    expect(precheckSizeVerdict(read({ frontRatio: 3, photoSlots: [] }), size(1, 1, 1))).toBe('UNKNOWN');
    expect(precheckSizeVerdict(read({ frontRatio: null }), size(1, 1, 1))).toBe('UNKNOWN');
    for (const bad of [size(0, 1, 1), size(1, 1, 0), size(1, -1, 1), size(Number.NaN, 1, 1)]) expect(precheckSizeVerdict(read({ frontRatio: 3 }), bad)).toBe('UNKNOWN');
  });
});

describe('route rule (OC-00 rule 17, owner 2026-11-14)', () => {
  it('every scan blocker, alone, makes the proposal PHOTO with a warning, whatever route the model named', () => {
    for (const blocker of CAPTURE_SCAN_BLOCKERS) {
      for (const route of ['SCAN', 'EITHER', 'PHOTO'] as const) {
        expect(precheckRoute(read({ route, blockers: [blocker] }))).toEqual({ route: 'PHOTO', scanWarning: true });
      }
    }
  });
  it('a main surface that reflects does the same; small shiny parts do not', () => {
    expect(precheckRoute(read({ route: 'SCAN', reflective: 'MAIN_SURFACE' }))).toEqual({ route: 'PHOTO', scanWarning: true });
    expect(precheckRoute(read({ route: 'SCAN', reflective: 'PARTS' }))).toEqual({ route: 'SCAN', scanWarning: false });
  });
  it('without a blocker the proposal is the model\'s own route and there is no warning', () => {
    for (const route of ['SCAN', 'EITHER', 'PHOTO'] as const) expect(precheckRoute(read({ route }))).toEqual({ route, scanWarning: false });
  });
});

describe('advice (built by code)', () => {
  const base = { route: 'SCAN' as const, size: 'OK' as const, frontal: true, frontRead: true, source: 'PHOTOS' as const, conditions: [] };
  it('USE_PHOTO_ROUTE for a photo proposal, CHECK_SIZE for a mismatch, PHOTO_NOT_FRONTAL for a vendor photo that is not frontal, then the conditions', () => {
    expect(precheckAdvice(base)).toEqual([]);
    expect(precheckAdvice({ ...base, route: 'PHOTO', size: 'MISMATCH', conditions: ['MORE_LIGHT', 'CLEAR_SURROUNDINGS'] }).map((a) => a.code))
      .toEqual(['USE_PHOTO_ROUTE', 'CHECK_SIZE', 'MORE_LIGHT', 'CLEAR_SURROUNDINGS']);
    expect(precheckAdvice({ ...base, size: 'UNKNOWN', frontal: false, frontRead: false }).map((a) => a.code)).toEqual(['PHOTO_NOT_FRONTAL']);
    expect(precheckAdvice({ ...base, route: 'EITHER' })).toEqual([]);
  });
  it('says nothing about a frame of a running scan not being frontal, nor when the answer did not say', () => {
    expect(precheckAdvice({ ...base, size: 'UNKNOWN', frontal: false, frontRead: false, source: 'SCAN_FRAMES' })).toEqual([]);
    expect(precheckAdvice({ ...base, size: 'UNKNOWN', frontal: null, frontRead: false })).toEqual([]);
  });
  it('says why the size was not checked when the photo is called frontal but gave no reading (no ratio, or not sorted as FRONT)', () => {
    expect(precheckAdvice({ ...base, size: 'UNKNOWN', frontal: true, frontRead: false }).map((a) => a.code)).toEqual(['PHOTO_NOT_FRONTAL']);
    // With a reading that is only uncertain (12 to 20 % apart) nothing is said: the photo was fine.
    expect(precheckAdvice({ ...base, size: 'UNKNOWN', frontal: true, frontRead: true })).toEqual([]);
  });
  it('each entry is { code, params: {} }, each code once', () => {
    expect(precheckAdvice({ ...base, conditions: ['MORE_LIGHT', 'MORE_LIGHT'] })).toEqual([{ code: 'MORE_LIGHT', params: {} }]);
  });
});

describe('vendor projection', () => {
  const declared = { width: 1, depth: 0.4, height: 1 };
  it('a string chair: warning, PHOTO, the blockers, and the photo views still to take', () => {
    const view = vendorPrecheck(row({ route: 'SCAN', complexity: 'COMPLEX', blockers: ['THIN_PARTS', 'SEE_THROUGH'], photoSlots: ['FRONT', 'DIAGONAL_LEFT'] }), declared);
    expect(view).toStrictEqual({
      id: 'p1', createdAt: '2026-11-14T12:00:00.000Z', source: 'PHOTOS', route: 'PHOTO', scanWarning: true, blockers: ['THIN_PARTS', 'SEE_THROUGH'],
      size: 'OK', advice: [{ code: 'USE_PHOTO_ROUTE', params: {} }],
      photos: { slots: ['FRONT', 'DIAGONAL_LEFT'], missingFromThese: [['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']] },
    });
  });
  it('carries codes and booleans only: no ratio, model, cost, prompt version or call id', () => {
    const stored = { ...row({ frontRatio: 1.2345 }), model: 'claude-haiku-5-5', promptVersion: 'precheck-v1', aiCallId: 'call-1', operationId: 'precheck-x', vendorId: 'v' };
    const view = vendorPrecheck(stored, declared);
    expect([...keys(JSON.parse(JSON.stringify(view)))].sort()).toEqual(
      ['advice', 'blockers', 'code', 'createdAt', 'id', 'missingFromThese', 'params', 'photos', 'route', 'scanWarning', 'size', 'slots', 'source'],
    );
    // Stored for the build job (OC-10), not sent to a vendor.
    expect(view).not.toHaveProperty('complexity');
    expect(view).not.toHaveProperty('reflective');
    const json = JSON.stringify(view);
    for (const secret of ['1.2345', 'frontRatio', 'frontal', 'haiku', 'precheck-v1', 'call-1', 'precheck-x', 'vendorId', 'MEDIUM', 'NONE']) expect(json).not.toContain(secret);
  });
  it('derives the size at read from the size declared now', () => {
    const stored = row({ frontRatio: 1.2 });
    expect(vendorPrecheck(stored, { width: 2.064, depth: 0.6, height: 2.16 })).toMatchObject({ size: 'MISMATCH', advice: [{ code: 'CHECK_SIZE' }] });
    expect(vendorPrecheck(stored, { width: 2.592, depth: 0.6, height: 2.16 })).toMatchObject({ size: 'OK', advice: [] });
  });
  it('the size is compared only when the first photo is frontal, sorted as FRONT and has a ratio; otherwise the vendor is told why', () => {
    const wrong = { width: 2.064, depth: 0.6, height: 2.16 };
    expect(vendorPrecheck(row({ frontRatio: 1.2 }), wrong)).toMatchObject({ size: 'MISMATCH' });
    for (const noReading of [row({ frontRatio: 1.2, photoSlots: ['DIAGONAL_LEFT'] }), row({ frontRatio: null }), row({ frontal: false, frontRatio: null }), row({ frontRatio: 1.2, photoSlots: [null, 'FRONT'] })]) {
      const view = vendorPrecheck(noReading, wrong)!;
      expect(view.size).toBe('UNKNOWN');
      expect(view.advice.map((a) => a.code)).toEqual(['PHOTO_NOT_FRONTAL']);
    }
    // The answer did not say whether the photo is frontal: nothing is claimed.
    expect(vendorPrecheck(row({ frontal: null, frontRatio: null }), wrong)).toMatchObject({ size: 'UNKNOWN', advice: [] });
    expect(precheckFrontRead({ frontal: true, frontRatio: 1.2, photoSlots: ['FRONT'] })).toBe(true);
    expect(precheckFrontRead({ frontal: true, frontRatio: 1.2, photoSlots: [] })).toBe(false);
  });
  it('photos.missingFromThese is about the photos of this check only', () => {
    expect(vendorPrecheck(row({ photoSlots: ['SIDE'] }), declared)!.photos).toEqual({ slots: ['SIDE'], missingFromThese: [['FRONT'], ['DIAGONAL_LEFT', 'DIAGONAL_RIGHT']] });
  });
  it('nothing in it refuses a scan: a warning leaves the route a proposal and adds no state', () => {
    const view = vendorPrecheck(row({ blockers: ['MIRROR'] }), declared)!;
    expect(view.scanWarning).toBe(true);
    for (const key of keys(view)) expect(key).not.toMatch(/block(?!ers)|disabled|forbid|locked|allowed/i);
  });
  it('rebuilds a stored row from the lists: unknown codes are left out, an unknown route gives no answer', () => {
    expect(storedPrecheckOf(row({ blockers: ['CHROME', 'NEW'], conditions: ['MORE_LIGHT', 'NEW', 'MORE_LIGHT'], complexity: 'HUGE', photoSlots: ['FRONT', 'ABOVE', 'SIDE'] })))
      .toMatchObject({ blockers: ['CHROME'], conditions: ['MORE_LIGHT'], complexity: null, photoSlots: ['FRONT', null] });
    expect(vendorPrecheck(row({ route: 'VIDEO' }), declared)).toBeNull();
    expect(storedPrecheckOf(row({ frontal: false, frontRatio: 1.2 }))!.frontRatio).toBeNull();
    expect(vendorPrecheck(row({ source: 'SCAN_FRAMES', frontal: false, frontRatio: null }), declared)).toMatchObject({ source: 'SCAN_FRAMES', size: 'UNKNOWN', advice: [] });
  });
});

describe('message', () => {
  it('each photo after its label, then the task; JPEG, no cache flag', () => {
    const message = precheckMessage([Buffer.from('a'), Buffer.from('b')], 'PHOTOS', 'TASK');
    expect(message.role).toBe('user');
    expect(message.content.map((block) => block.type)).toEqual(['text', 'image', 'text', 'image', 'text']);
    expect(message.content[1]).toEqual({ type: 'image', mediaType: 'image/jpeg', data: Buffer.from('a').toString('base64') });
    expect(message.content.at(-1)).toEqual({ type: 'text', text: 'TASK' });
    expect(JSON.stringify(message)).not.toContain('cache');
  });
});
