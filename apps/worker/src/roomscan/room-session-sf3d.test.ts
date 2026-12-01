import { describe, expect, it } from 'vitest';
import type { RoomObject } from './dedupe';
import { FalBillingBreaker, FalCallError } from './fal-errors';
import type { Vec3 } from './gen-align';
import type { Generator, GenView } from './gen-chain';
import { genChainConfig } from './gen-config';
import { contributorRef, InMemoryModelCache } from './model-cache';
import { PreviewUnavailable, type Sf3dLocalClient, sf3dLocalPreview } from './preview';
import { LEGACY_ROOM, roomConfig, type RoomConfig } from './room-config';
import { roomMetricsEvent, type RoomScanMetrics } from './room-metrics';
import { RoomGenSession } from './room-session';
import { embedding, generatedBox, syntheticObject } from './__fixtures__/synthetic-room';

/**
 * RS-05 (PR-4): SF3D background previews and the fal billing fallback, on synthetic rooms. No model, no network, no FAL_KEY: the SAM 3D
 * generator and the SF3D service are fakes. The fal error bodies are the shapes documented in fal-errors.ts.
 */
const CHAIN = genChainConfig({});
const HULL = 48;
const DEFAULT = roomConfig({});
/** RS-05 switched on for the behaviour tests (the shipped default is OFF, asserted below). */
const ON = roomConfig({ ROOMSCAN_SF3D_FALLBACK: 'billing' });
const BG: RoomConfig = { ...ON, sf3dPreview: true };
const EAGER: RoomConfig = { ...ON, onDemand: false };
const LOCKED = () => new FalCallError(403, { detail: 'User is locked. Reason: Exhausted balance. Top up your balance at fal.ai/dashboard/billing.' });

function room(opts: { depth?: boolean } = {}): RoomObject[] {
  const chairs = [0, 1, 2, 3].map((i) => syntheticObject({
    id: `chair-${i + 1}`, category: 'chair', size: [0.5, 0.9, 0.55], at: [i * 0.9, 0], yaw: 0.1 + i * 0.7,
    embeddings: [embedding(0, 10 + i, 0.06)], colourLab: [40, 5, 10], depth: opts.depth,
  }));
  const table = syntheticObject({ id: 'table-1', category: 'table', size: [1.4, 0.75, 0.9], at: [1.3, 1.6], yaw: 0.05, embeddings: [embedding(3)], depth: opts.depth });
  return [...chairs, table];
}

function sizes(objects: readonly RoomObject[]) {
  const m = new Map<GenView, Vec3>();
  for (const o of objects) for (const v of o.views) m.set(v, o.box.size as Vec3);
  return m;
}

/** Fake SAM 3D on fal: `fail(n)` decides what the n-th call (0-based) does. */
function falGen(objects: readonly RoomObject[], log: GenView[], fail: (n: number) => Error | null = () => null): Generator {
  const owner = sizes(objects);
  return async (v) => {
    const e = fail(log.length);
    log.push(v);
    if (e) throw e;
    return generatedBox(owner.get(v)!);
  };
}

/** Fake SF3D service: a levelled shape of the object (as the service returns after its gravity correction). */
function sf3dClient(objects: readonly RoomObject[], opts: { log?: GenView[]; delayMs?: number; busy?: boolean } = {}): Sf3dLocalClient {
  const owner = sizes(objects);
  return {
    async reconstruct(v) {
      opts.log?.push(v);
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (opts.busy) throw new PreviewUnavailable('GPU_BUSY');
      return { points: generatedBox(owner.get(v)!), tiltAxis: [-1, 0, 0], levelled: true, glb: new Uint8Array([1, 2, 3]), dimensions: [1, 1, 1] };
    },
  };
}

function invariant(m: RoomScanMetrics) {
  expect(m.baselineCalls).toBe(m.calledBaselineCalls + m.dedupeSavedCalls + m.cacheSavedCalls + m.deferredCalls);
  expect(m.costUsd).toBeCloseTo(m.sam3dCalls * 0.02, 6);
  expect(Object.values(m.outcomes).reduce((a, b) => a + b, 0)).toBe(m.objects);
  expect(m.fallbacks.objects).toBe(m.fallbacks.toSf3d + m.fallbacks.toHull + m.fallbacks.toBox);
}

describe('RS-05 config', () => {
  it('SF3D previews and the billing fallback both default OFF (no env set = PR-3 behaviour); the legacy rollback turns both off', () => {
    expect(DEFAULT).toMatchObject({ sf3dPreview: false, sf3dFallback: 'off', falBreakerCooldownMs: 1_800_000 });
    expect(roomConfig({ ROOMSCAN_SF3D_FALLBACK: '' }).sf3dFallback).toBe('off');
    expect(roomConfig({ ROOMSCAN_SF3D_PREVIEW: '1', ROOMSCAN_SF3D_FALLBACK: 'any', ROOMSCAN_FAL_BREAKER_COOLDOWN_S: '60' }))
      .toMatchObject({ sf3dPreview: true, sf3dFallback: 'any', falBreakerCooldownMs: 60_000 });
    expect(roomConfig({ ROOMSCAN_GEN_ALIGN: 'legacy', ROOMSCAN_SF3D_PREVIEW: '1', ROOMSCAN_SF3D_FALLBACK: 'bogus' })).toEqual(LEGACY_ROOM);
    expect(() => roomConfig({ ROOMSCAN_SF3D_PREVIEW: 'yes' })).toThrow();
    expect(() => roomConfig({ ROOMSCAN_FAL_BREAKER_COOLDOWN_S: '5' })).toThrow();
  });
});

describe('RS-05 fal billing fallback', () => {
  for (const depth of [false, true]) {
    it(`a balance failure costs ONE call for the whole room, alerts once, and every object falls back to SF3D (${depth ? 'depth: 4 views' : '1 view'})`, async () => {
      const objs = room({ depth });
      const calls: GenView[] = [];
      const events: Record<string, unknown>[] = [];
      const s = await RoomGenSession.start(objs, {
        generate: falGen(objs, calls, () => LOCKED()), preview: sf3dLocalPreview(sf3dClient(objs), { hullCells: HULL }), hullCells: HULL, onEvent: (e) => events.push(e),
      }, EAGER, CHAIN);
      expect(calls).toHaveLength(1);
      for (const st of s.states()) expect(st.outcome).toMatchObject({ status: 'generated', source: 'sf3d', fallbackReason: 'FAL_PAYMENT' });
      const m = s.metrics();
      expect(m.fal).toEqual({ failedCalls: 1, blockedCalls: depth ? 3 + 4 : 1, billingReason: 'FAL_PAYMENT' });
      expect(m.fallbacks).toMatchObject({ objects: 5, toSf3d: 5, toBox: 0, reasons: { FAL_PAYMENT: 5 } });
      expect(m).toMatchObject({ sam3dCalls: 1, outcomes: { sf3d: 5 }, sf3d: { models: 5 } });
      expect(events).toEqual([{ event: 'roomscan.fal_billing_alert', mode: 'alert', reason: 'FAL_PAYMENT', breakerTrips: 1 }]);
      invariant(m);
      // The metrics line carries counts and the enum only: no fal text, no ids.
      const line = JSON.stringify(roomMetricsEvent(() => s.metrics()));
      expect(line).not.toMatch(/Exhausted|User is locked|chair-|table-/);
    });
  }

  it('without an SF3D service the objects keep the box, with the reason recorded', async () => {
    const objs = room();
    const calls: GenView[] = [];
    const s = await RoomGenSession.start(objs, { generate: falGen(objs, calls, () => new FalCallError(402, { detail: 'Payment Required' })), hullCells: HULL }, EAGER, CHAIN);
    expect(calls).toHaveLength(1);
    for (const st of s.states()) expect(st.outcome).toEqual({ status: 'box', reason: 'FAL_PAYMENT' });
    expect(s.metrics().fallbacks).toMatchObject({ objects: 5, toSf3d: 0, toBox: 5 });
    invariant(s.metrics());
  });

  it('on demand: the room stays latched after a quota failure, even when the worker breaker would allow a probe', async () => {
    const objs = room();
    const calls: GenView[] = [];
    let now = 0;
    const breaker = new FalBillingBreaker(60_000, () => now);
    const s = await RoomGenSession.start(objs, {
      generate: falGen(objs, calls, (n) => (n === 0 ? new FalCallError(403, { detail: 'Monthly spending limit exceeded' }) : null)),
      preview: sf3dLocalPreview(sf3dClient(objs), { hullCells: HULL }), hullCells: HULL, falBreaker: breaker,
    }, ON, CHAIN);
    await s.onUserAction('chair-1', 'edit');
    expect(s.state('chair-1').outcome).toMatchObject({ source: 'sf3d', fallbackReason: 'FAL_QUOTA' });
    now = 120_000; // the worker-wide cooldown is over
    await s.onUserAction('table-1', 'place');
    expect(calls).toHaveLength(1);
    expect(s.state('table-1').outcome).toMatchObject({ source: 'sf3d', fallbackReason: 'FAL_QUOTA' });
    expect(s.metrics().fal).toMatchObject({ failedCalls: 1, blockedCalls: 1, billingReason: 'FAL_QUOTA' });
    invariant(s.metrics());
  });

  it('the shared breaker: another room makes no call during the cooldown, then exactly one probe; a success reopens the tap', async () => {
    const objs = room();
    let now = 0;
    const breaker = new FalBillingBreaker(60_000, () => now);
    const first: GenView[] = [];
    await RoomGenSession.start(objs, { generate: falGen(objs, first, () => LOCKED()), hullCells: HULL, falBreaker: breaker }, EAGER, CHAIN);
    const second: GenView[] = [];
    const s2 = await RoomGenSession.start(objs, { generate: falGen(objs, second), hullCells: HULL, falBreaker: breaker }, EAGER, CHAIN);
    expect(second).toHaveLength(0);
    expect(s2.metrics().fal).toMatchObject({ failedCalls: 0, blockedCalls: 2, billingReason: null });
    now = 61_000;
    const third: GenView[] = [];
    const s3 = await RoomGenSession.start(objs, { generate: falGen(objs, third), hullCells: HULL, falBreaker: breaker }, EAGER, CHAIN);
    expect(third).toHaveLength(2); // the probe succeeded, so the second cluster may call too
    expect(breaker.open).toBe(false);
    expect(s3.metrics().sam3dCalls).toBe(2);
    // A probe that fails again re-opens for a new cooldown: still one call, not a loop.
    breaker.trip('FAL_PAYMENT');
    now += 61_000;
    const fourth: GenView[] = [];
    await RoomGenSession.start(objs, { generate: falGen(objs, fourth, () => LOCKED()), hullCells: HULL, falBreaker: breaker }, EAGER, CHAIN);
    expect(fourth).toHaveLength(1);
    expect(breaker.open).toBe(true);
  });

  it('other failures keep PR-3 behaviour (box) unless ROOMSCAN_SF3D_FALLBACK=any; a 429 rate limit is not billing', async () => {
    const objs = room({ depth: false }).slice(0, 1);
    for (const [cfg, expected] of [
      [EAGER, { status: 'box', reason: 'GENERATOR_FAILED' }],
      [{ ...EAGER, sf3dFallback: 'any' } as RoomConfig, { status: 'generated', source: 'sf3d', fallbackReason: 'GENERATOR_FAILED' }],
    ] as const) {
      for (const err of [new FalCallError(500, { detail: 'internal_server_error' }), new FalCallError(429, { detail: 'Too many requests' })]) {
        const calls: GenView[] = [];
        const events: unknown[] = [];
        const s = await RoomGenSession.start(objs, {
          generate: falGen(objs, calls, () => err), preview: sf3dLocalPreview(sf3dClient(objs), { hullCells: HULL }), hullCells: HULL, onEvent: (e) => events.push(e),
        }, cfg, CHAIN);
        expect(s.state('chair-1').outcome).toMatchObject(expected);
        expect(s.metrics().fal.billingReason).toBeNull();
        expect(events).toHaveLength(0);
      }
    }
  });

  it("under ROOMSCAN_SF3D_FALLBACK=any an object without a GEN view keeps PR-3's box (no SF3D, no bogus reason)", async () => {
    const objs = [syntheticObject({ id: 'lamp-1', category: 'lamp', size: [0.3, 1.5, 0.3], at: [0, 0], yaw: 0, embeddings: [embedding(5)], noGen: true })];
    const s = await RoomGenSession.start(objs, { generate: falGen(objs, []), preview: sf3dLocalPreview(sf3dClient(objs), { hullCells: HULL }), hullCells: HULL }, { ...EAGER, sf3dFallback: 'any' }, CHAIN);
    expect(s.state('lamp-1').outcome).toEqual({ status: 'box', reason: 'NO_GEN_VIEW' });
    expect(Object.values(s.metrics().fallbacks.reasons).every((n) => Number.isFinite(n))).toBe(true);
    expect(s.metrics().fallbacks.objects).toBe(0);
  });

  it('a busy GPU during a fallback is asked once, not once per member', async () => {
    const objs = room();
    const log: GenView[] = [];
    const s = await RoomGenSession.start(objs, { generate: falGen(objs, [], () => LOCKED()), preview: sf3dLocalPreview(sf3dClient(objs, { log, busy: true }), { hullCells: HULL }), hullCells: HULL }, EAGER, CHAIN);
    expect(log).toHaveLength(2); // one per cluster: the chairs, the table
    expect(s.states().every((x) => x.outcome.status === 'box')).toBe(true);
    expect(s.metrics().fallbacks).toMatchObject({ objects: 5, toBox: 5 });
  });

  it('a fallback while the background job for the same object is in flight shares that job', async () => {
    const objs = room().slice(4);
    const log: GenView[] = [];
    const s = await RoomGenSession.start(objs, { generate: falGen(objs, [], () => LOCKED()), preview: sf3dLocalPreview(sf3dClient(objs, { log, delayMs: 40 }), { hullCells: HULL }), hullCells: HULL }, BG, CHAIN);
    await s.onUserAction('table-1', 'edit');
    await s.idle();
    expect(log).toHaveLength(1);
    expect(s.state('table-1').outcome).toMatchObject({ source: 'sf3d', fallbackReason: 'FAL_PAYMENT' });
  });

  it('an SF3D fallback model is never contributed to the cross-user cache', async () => {
    const objs = room().slice(0, 1);
    const store = new InMemoryModelCache();
    const s = await RoomGenSession.start(objs, {
      generate: falGen(objs, [], () => LOCKED()), preview: sf3dLocalPreview(sf3dClient(objs), { hullCells: HULL }), hullCells: HULL,
      cache: { store, loadModel: async () => null },
    }, { ...EAGER, cache: { minScore: 0.85 } }, CHAIN);
    expect(s.state('chair-1').outcome).toMatchObject({ source: 'sf3d' });
    const ctx = { contributor: contributorRef('user-a', 'test-secret-not-a-real-one'), consented: true, at: new Date(), entryId: '00000000-0000-4000-8000-000000000009', assetKey: 'gen-cache/x.glb' };
    expect(s.approve('chair-1', ctx)).toBeNull();
  });

  it('the legacy rollback records the reason but never uses SF3D', async () => {
    const objs = room().slice(0, 1);
    const s = await RoomGenSession.start(objs, { generate: falGen(objs, [], () => LOCKED()), preview: sf3dLocalPreview(sf3dClient(objs)), hullCells: HULL }, LEGACY_ROOM, genChainConfig({ ROOMSCAN_GEN_ALIGN: 'legacy' }));
    expect(s.state('chair-1').outcome).toEqual({ status: 'box', reason: 'FAL_PAYMENT' });
  });
});

describe('RS-05 background SF3D previews', () => {
  it('box first, then every untouched object gets an SF3D mesh in the background; no paid call', async () => {
    const objs = room();
    const calls: GenView[] = [];
    const s = await RoomGenSession.start(objs, { generate: falGen(objs, calls), preview: sf3dLocalPreview(sf3dClient(objs, { delayMs: 5 }), { hullCells: HULL }), hullCells: HULL }, BG, CHAIN);
    expect(s.states().every((x) => x.outcome.status === 'preview' && x.outcome.preview.kind === 'box')).toBe(true);
    await s.idle();
    for (const st of s.states()) {
      expect(st.outcome).toMatchObject({ status: 'preview', preview: { kind: 'mesh', source: 'sf3d-local', alignMode: 'measured' } });
      const p = st.outcome.status === 'preview' && st.outcome.preview.kind === 'mesh' ? st.outcome.preview : null;
      expect(Number.isFinite(p!.bakeYaw)).toBe(true);
      expect(p!.glb).toBeInstanceOf(Uint8Array);
    }
    const m = s.metrics();
    expect(m).toMatchObject({ sam3dCalls: 0, sf3d: { models: 5, background: 5 }, previews: { box: 5, mesh: 5 }, deferredCalls: 5 });
    expect(calls).toHaveLength(0);
    invariant(m);
  });

  it('an edit during the background pass wins: the late SF3D result never overwrites the generated model', async () => {
    const objs = room();
    const s = await RoomGenSession.start(objs, { generate: falGen(objs, []), preview: sf3dLocalPreview(sf3dClient(objs, { delayMs: 40 }), { hullCells: HULL }), hullCells: HULL }, BG, CHAIN);
    await s.onUserAction('chair-1', 'edit');
    await s.idle();
    for (const id of ['chair-1', 'chair-2', 'chair-3', 'chair-4']) expect(s.state(id).outcome.status).toBe('generated');
    expect(s.state('table-1').outcome).toMatchObject({ status: 'preview', preview: { kind: 'mesh' } });
    invariant(s.metrics());
  });

  it('a busy GPU ends the pass at once (no retry loop): the rest keep the box', async () => {
    const objs = room();
    const log: GenView[] = [];
    const s = await RoomGenSession.start(objs, { generate: falGen(objs, []), preview: sf3dLocalPreview(sf3dClient(objs, { log, busy: true }), { hullCells: HULL }), hullCells: HULL }, BG, CHAIN);
    await s.idle();
    expect(log).toHaveLength(1);
    expect(s.metrics()).toMatchObject({ sf3d: { models: 0, background: 0, skipped: { busy: 1 } } });
    expect(s.states().every((x) => x.outcome.status === 'preview' && x.outcome.preview.kind === 'box')).toBe(true);
  });

  it('the flag decides: no background pass when ROOMSCAN_SF3D_PREVIEW=0, in eager mode, or under the legacy rollback', async () => {
    const objs = room();
    for (const cfg of [ON, { ...BG, onDemand: false }, LEGACY_ROOM]) {
      const log: GenView[] = [];
      const s = await RoomGenSession.start(objs, { generate: falGen(objs, []), preview: sf3dLocalPreview(sf3dClient(objs, { log }), { hullCells: HULL }), hullCells: HULL }, cfg, CHAIN);
      await s.idle();
      expect(log).toHaveLength(0);
    }
  });

  it('a billing fallback reuses the background mesh: no second GPU job', async () => {
    const objs = room().slice(4);
    const log: GenView[] = [];
    const s = await RoomGenSession.start(objs, { generate: falGen(objs, [], () => LOCKED()), preview: sf3dLocalPreview(sf3dClient(objs, { log }), { hullCells: HULL }), hullCells: HULL }, BG, CHAIN);
    await s.idle();
    expect(log).toHaveLength(1);
    await s.onUserAction('table-1', 'edit');
    expect(log).toHaveLength(1);
    expect(s.state('table-1').outcome).toMatchObject({ source: 'sf3d', fallbackReason: 'FAL_PAYMENT' });
  });

  it('stopBackground ends the pass after the current object', async () => {
    const objs = room();
    const log: GenView[] = [];
    const s = await RoomGenSession.start(objs, { generate: falGen(objs, []), preview: sf3dLocalPreview(sf3dClient(objs, { log, delayMs: 20 }), { hullCells: HULL }), hullCells: HULL }, BG, CHAIN);
    s.stopBackground();
    await s.idle();
    expect(log.length).toBeLessThanOrEqual(1);
  });
});
