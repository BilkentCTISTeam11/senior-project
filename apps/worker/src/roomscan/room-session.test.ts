import { describe, expect, it } from 'vitest';
import type { RoomObject } from './dedupe';
import { transformPoints, type Vec3 } from './gen-align';
import type { Generator, GenView } from './gen-chain';
import { genChainConfig } from './gen-config';
import { pointMetrics } from './geometry-metrics';
import { contributorRef, InMemoryModelCache } from './model-cache';
import { sf3dLocalPreview } from './preview';
import { LEGACY_ROOM, roomConfig, type RoomConfig } from './room-config';
import { roomMetricsEvent, type RoomScanMetrics } from './room-metrics';
import { RoomGenSession } from './room-session';
import { loadBench } from './__fixtures__/bench-fixture';
import { benchCopy, boxSurface, embedding, generatedBox, syntheticObject } from './__fixtures__/synthetic-room';

const CHAIN = genChainConfig({});
const ON = roomConfig({});
const EAGER: RoomConfig = { ...ON, onDemand: false };
const HULL = 48;

/** Generator over synthetic objects: the generated mesh of the object whose view it is (a box surface in an arbitrary frame). */
function synthGen(objects: readonly RoomObject[], log: GenView[] = [], fail = false): Generator {
  const owner = new Map<GenView, Vec3>();
  for (const o of objects) for (const v of o.views) owner.set(v, o.box.size as Vec3);
  return async (v) => {
    log.push(v);
    if (fail) return null;
    const size = owner.get(v);
    if (!size) throw new Error('unknown view');
    return generatedBox(size);
  };
}

const chairSize: Vec3 = [0.5, 0.9, 0.55];
const chairEmb = (i: number) => [embedding(0, 10 + i, 0.06)];
function room(opts: { depth?: boolean; chairs?: number } = {}): RoomObject[] {
  const n = opts.chairs ?? 4;
  const chairs = Array.from({ length: n }, (_, i) => syntheticObject({
    id: `chair-${i + 1}`, category: 'chair', size: [chairSize[0] * (1 + 0.02 * ((i % 3) - 1)), chairSize[1], chairSize[2] * (1 - 0.015 * (i % 2))],
    at: [i * 0.9, 0], yaw: 0.1 + i * 0.7, embeddings: chairEmb(i), colourLab: [40, 5, 10], depth: opts.depth,
  }));
  const table = syntheticObject({ id: 'table-1', category: 'table', size: [1.4, 0.75, 0.9], at: [1.3, 1.6], yaw: 0.05, embeddings: [embedding(3)], depth: opts.depth });
  return [...chairs, table];
}

/** The one invariant of the metrics: every object's baseline is in exactly one bucket. */
function invariant(m: RoomScanMetrics) {
  expect(m.baselineCalls).toBe(m.calledBaselineCalls + m.dedupeSavedCalls + m.cacheSavedCalls + m.deferredCalls);
  expect(m.costUsd).toBeCloseTo(m.sam3dCalls * 0.02, 6);
  expect(m.savedUsd).toBeCloseTo((m.baselineCalls - m.sam3dCalls) * 0.02, 6);
  expect(Object.values(m.outcomes).reduce((a, b) => a + b, 0)).toBe(m.objects);
}

describe('RS-04 room config', () => {
  it('defaults: dedupe and on-demand ON, cache OFF (CLO), box preview; each switch has its off; legacy turns all of PR-3 off', () => {
    expect(ON).toEqual({
      dedupe: { minCos: 0.9, maxDimErr: 0.08, maxColourDE: 10 }, onDemand: true, preview: 'box', cache: false,
      sf3dPreview: false, sf3dFallback: 'off', falBreakerCooldownMs: 1_800_000, // RS-05 (PR-4): both OFF by default
    });
    expect(roomConfig({ ROOMSCAN_DEDUPE: '0', ROOMSCAN_ON_DEMAND: '0', ROOMSCAN_SF3D_FALLBACK: 'off' })).toEqual(LEGACY_ROOM);
    expect(roomConfig({ ROOMSCAN_MODEL_CACHE: 'offer' }).cache).toEqual({ minScore: 0.85 });
    expect(roomConfig({ ROOMSCAN_PREVIEW: 'sf3d' }).preview).toBe('sf3d');
    expect(() => roomConfig({ ROOMSCAN_ON_DEMAND: 'yes' })).toThrow();
    expect(() => roomConfig({ ROOMSCAN_DEDUPE_MIN_COS: '2' })).toThrow();
    // PR-2's rollback wins even over a bad PR-3 value.
    expect(roomConfig({ ROOMSCAN_GEN_ALIGN: 'legacy', ROOMSCAN_ON_DEMAND: 'yes', ROOMSCAN_MODEL_CACHE: 'offer' })).toEqual(LEGACY_ROOM);
  });
});

describe('RS-04 room session: dedupe', () => {
  it('4 identical chairs -> ONE SAM 3D call (no depth); every chair gets the mesh in its own box, with its cluster id', async () => {
    const objs = room();
    const log: GenView[] = [];
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs, log), hullCells: HULL }, EAGER, CHAIN);
    const states = s.states();
    const chairs = states.filter((x) => x.objectId.startsWith('chair'));
    expect(new Set(chairs.map((c) => c.clusterId)).size).toBe(1);
    expect(chairs.map((c) => c.role).sort()).toEqual(['member', 'member', 'member', 'representative']);
    expect(chairs.map((c) => c.outcome.status === 'generated' && c.outcome.source).sort()).toEqual(['copy', 'copy', 'copy', 'sam3d']);
    const m = s.metrics();
    expect(m.sam3dCalls).toBe(2); // 1 for the 4 chairs + 1 for the table
    expect(log.filter((v) => objs.slice(0, 4).some((o) => o.views.includes(v)))).toHaveLength(1);
    expect(m).toMatchObject({ objects: 5, clusters: 2, dedupedObjects: 4, baselineCalls: 5, dedupeSavedCalls: 3, deferredCalls: 0, detachedByQa: 0 });
    invariant(m);
    // Each copy lies in ITS box: close to that box's measured points (QA residual) and to its true surface.
    for (const c of chairs) {
      if (c.outcome.status !== 'generated') throw new Error('expected generated');
      expect(c.outcome.residual).toBeLessThan(0.05);
      const o = objs.find((x) => x.id === c.objectId)!;
      expect(pointMetrics(c.outcome.world, transformPoints(o.box.boxToWorld, boxSurface(o.box.size as Vec3))).chamfer).toBeLessThan(0.02);
    }
  });

  it('with depth (auto = best of 4): one chain of 4 calls for the chairs instead of 16; dedupe off restores one chain per object', async () => {
    const objs = room({ depth: true });
    const on = await RoomGenSession.start(objs, { generate: synthGen(objs), hullCells: HULL }, EAGER, CHAIN);
    expect(on.metrics()).toMatchObject({ sam3dCalls: 8, baselineCalls: 20, dedupeSavedCalls: 12 });
    invariant(on.metrics());
    const off = await RoomGenSession.start(objs, { generate: synthGen(objs), hullCells: HULL }, { ...EAGER, dedupe: false }, CHAIN);
    expect(off.metrics()).toMatchObject({ sam3dCalls: 20, baselineCalls: 20, dedupeSavedCalls: 0, clusters: 5 });
    invariant(off.metrics());
  });

  it('a member whose copy fails QA leaves the cluster and gets its own call (counted); its own chain then falls back', async () => {
    const objs = room({ chairs: 3 });
    // chair-9: RoomPlan says a chair-sized box, the cameras see something 35 cm tall: the copied chair is far from the measured points.
    const wrong = syntheticObject({ id: 'chair-9', category: 'chair', size: chairSize, at: [4, 0], yaw: 0.3, embeddings: chairEmb(9), colourLab: [40, 5, 10], solid: [0.5, 0.35, 0.55] });
    const all = [...objs, wrong];
    const s = await RoomGenSession.start(all, { generate: synthGen(all), hullCells: HULL }, EAGER, CHAIN);
    const st = s.state('chair-9');
    expect(st.role).toBe('representative');
    expect(st.clusterId).not.toBe(s.state('chair-1').clusterId);
    expect(st.outcome).toMatchObject({ status: 'box', reason: 'QA_REJECTED' });
    const m = s.metrics();
    expect(m).toMatchObject({ detachedByQa: 1, sam3dCalls: 3, clusters: 3 });
    invariant(m);
  });

  it('a member without GEN photos gets the copy (turn not measurable: flagged); a failed representative never spreads a hull', async () => {
    const objs = room({ chairs: 2 });
    const bare = syntheticObject({ id: 'chair-3', category: 'chair', size: chairSize, at: [3, 0], yaw: 0, embeddings: chairEmb(3), colourLab: [40, 5, 10], noGen: true });
    const all = [...objs, bare];
    const s = await RoomGenSession.start(all, { generate: synthGen(all), hullCells: HULL }, EAGER, CHAIN);
    expect(s.state('chair-3').outcome).toMatchObject({ status: 'generated', source: 'copy', alignFallback: true, residual: null });
    invariant(s.metrics());
    const deep = room({ chairs: 2, depth: true });
    const failing = await RoomGenSession.start(deep, { generate: synthGen(deep, [], true), hullCells: HULL }, EAGER, { ...CHAIN, hullFallback: 'always' });
    const rep = failing.states().find((x) => x.objectId.startsWith('chair') && x.role === 'representative')!;
    const member = failing.states().find((x) => x.objectId.startsWith('chair') && x.role === 'member')!;
    expect(rep.outcome.status).toBe('hull');
    expect(member.outcome).toEqual({ status: 'box', reason: 'REPRESENTATIVE_GENERATOR_FAILED' });
  });

  it('the user can split a wrongly grouped object: it gets its own preview and its own call', async () => {
    const objs = room({ chairs: 3 });
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs), hullCells: HULL }, ON, CHAIN);
    await s.onUserAction('chair-2', 'edit');
    expect(s.metrics().sam3dCalls).toBe(1);
    const split = await s.split('chair-3');
    expect(split.outcome.status).toBe('preview');
    expect(split.role).toBe('representative');
    await s.onUserAction('chair-3', 'place');
    expect(s.metrics()).toMatchObject({ sam3dCalls: 2, splitByUser: 1 });
    invariant(s.metrics());
  });
});

describe('RS-04 room session: split and races', () => {
  it('splitting the representative re-forms the rest around a new representative; the old work stays with the one that left', async () => {
    const objs = room({ chairs: 3 });
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs), hullCells: HULL }, ON, CHAIN);
    await s.onUserAction('chair-2', 'edit');
    const repId = s.states().find((x) => x.objectId.startsWith('chair') && x.role === 'representative')!.objectId;
    const left = await s.split(repId);
    expect(left).toMatchObject({ role: 'representative', outcome: { status: 'generated', source: 'sam3d' } });
    const rest = s.states().filter((x) => x.objectId.startsWith('chair') && x.objectId !== repId);
    expect(new Set(rest.map((x) => x.clusterId)).size).toBe(1);
    expect(rest.filter((x) => x.role === 'representative')).toHaveLength(1);
    expect(rest.every((x) => x.outcome.status === 'preview')).toBe(true);
    await s.onUserAction(rest[0]!.objectId, 'edit');
    expect(s.metrics()).toMatchObject({ sam3dCalls: 2, splitByUser: 1 });
    invariant(s.metrics());
  });

  it('a late preview never overwrites a finished result (split, then an immediate edit with a slow preview and a failing generator)', async () => {
    const objs = room({ chairs: 2 });
    const slow = sf3dLocalPreview({ reconstruct: () => new Promise((r) => setTimeout(() => r({ points: boxSurface([0.4, 0.7, 0.4]), tiltAxis: [1, 0, 0] }), 30)) });
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs, [], true), preview: slow, hullCells: HULL }, { ...ON, preview: 'sf3d' }, CHAIN);
    const member = s.states().find((x) => x.objectId.startsWith('chair') && x.role === 'member')!.objectId;
    const split = s.split(member);
    const edit = s.onUserAction(member, 'edit');
    await Promise.all([split, edit]);
    await s.onUserAction(member, 'edit');
    expect(s.state(member).outcome.status).toBe('box');
    invariant(s.metrics());
  });

  it('the preview switch decides: an injected SF3D adapter is ignored when ROOMSCAN_PREVIEW=box (and under the legacy rollback)', async () => {
    const objs = room({ chairs: 1 });
    const client = { reconstruct: async () => ({ points: boxSurface([0.4, 0.7, 0.4]), tiltAxis: [1, 0, 0] as Vec3 }) };
    for (const cfg of [ON, LEGACY_ROOM]) {
      const s = await RoomGenSession.start(objs, { generate: synthGen(objs), preview: sf3dLocalPreview(client), hullCells: HULL }, cfg, CHAIN);
      expect(s.metrics().previews).toEqual({ box: 2, mesh: 0 });
    }
  });
});

describe('RS-04 room session: on demand', () => {
  it('previews first, no call; the first edit/place of any member generates the cluster once; concurrent edits share the call', async () => {
    const objs = room();
    const log: GenView[] = [];
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs, log), hullCells: HULL }, ON, CHAIN);
    expect(log).toHaveLength(0);
    expect(s.states().every((x) => x.outcome.status === 'preview' && x.outcome.preview.kind === 'box')).toBe(true);
    let m = s.metrics();
    expect(m).toMatchObject({ sam3dCalls: 0, deferredCalls: 5, previews: { box: 5, mesh: 0 } });
    invariant(m);
    const [a, b] = await Promise.all([s.onUserAction('chair-2', 'edit'), s.onUserAction('chair-4', 'place')]);
    expect(log).toHaveLength(1);
    expect(a.outcome.status).toBe('generated');
    expect(b.outcome.status).toBe('generated');
    expect(s.state('chair-1').outcome.status).toBe('generated'); // the whole cluster got its copy
    await s.onUserAction('chair-3', 'edit');
    m = s.metrics();
    expect(m).toMatchObject({ sam3dCalls: 1, deferredCalls: 1, dedupeSavedCalls: 3, onDemandTriggers: 3, outcomes: { preview: 1, sam3d: 1, copy: 3 } });
    invariant(m);
  });

  it('a failed generation is not retried on every edit', async () => {
    const objs = room({ chairs: 1 });
    const log: GenView[] = [];
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs, log, true), hullCells: HULL }, ON, CHAIN);
    await s.onUserAction('chair-1', 'edit');
    await s.onUserAction('chair-1', 'edit');
    expect(log).toHaveLength(1);
    expect(s.state('chair-1').outcome).toMatchObject({ status: 'box', reason: 'GENERATOR_FAILED' });
  });

  it('SF3D preview: the adapter without a client falls back to the box (counted); with a client the mesh is shown', async () => {
    const objs = room({ chairs: 1 });
    const none = await RoomGenSession.start(objs, { generate: synthGen(objs), preview: sf3dLocalPreview(), hullCells: HULL }, { ...ON, preview: 'sf3d' }, CHAIN);
    expect(none.metrics()).toMatchObject({ previewFallbacks: 2, previews: { box: 2, mesh: 0 } });
    const client = { reconstruct: async () => ({ points: boxSurface([0.4, 0.7, 0.4]), tiltAxis: [1, 0, 0] as Vec3 }) };
    const withClient = await RoomGenSession.start(objs, { generate: synthGen(objs), preview: sf3dLocalPreview(client), hullCells: HULL }, { ...ON, preview: 'sf3d' }, CHAIN);
    expect(withClient.state('chair-1').outcome).toMatchObject({ status: 'preview', preview: { kind: 'mesh', source: 'sf3d-local' } });
    expect(withClient.metrics().sam3dCalls).toBe(0);
  });
});

describe('RS-04 room session: cross-user cache (ask only)', () => {
  const SECRET = 'test-secret-not-a-real-one';
  const alice = contributorRef('user-alice', SECRET);
  const bob = contributorRef('user-bob', SECRET);
  const entryId = '00000000-0000-4000-8000-000000000001';
  const CACHE_ON: RoomConfig = { ...ON, cache: { minScore: 0.85 } };

  async function aliceContributes(store: InMemoryModelCache) {
    const objs = room();
    const models = new Map<string, Float64Array>();
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs), cache: { store, loadModel: async (e) => models.get(e.model.assetKey) ?? null }, hullCells: HULL }, CACHE_ON, CHAIN);
    await s.onUserAction('chair-1', 'place');
    expect(s.approve('chair-1', { contributor: alice, consented: false, entryId, assetKey: `gen-cache/${entryId}.glb`, at: new Date('2026-11-23T10:00:00Z') })).toBeNull();
    const res = s.approve('chair-1', { contributor: alice, consented: true, entryId, assetKey: `gen-cache/${entryId}.glb`, at: new Date('2026-11-23T10:00:00Z') })!;
    expect(res.created).toBe(true);
    models.set(`gen-cache/${entryId}.glb`, res.canonical);
    return models;
  }

  it("another account's room is offered the cached chair once per cluster; choosing it costs no call and confirms the entry", async () => {
    const store = new InMemoryModelCache();
    const models = await aliceContributes(store);
    // Bob's room: the same chair model, other photos (perturbed embeddings), other sizes within RoomPlan noise, other places.
    const objs = room().map((o, i) => (o.category === 'chair' ? { ...o, id: `b-${o.id}`, embeddings: [embedding(0, 20 + i, 0.09)] } : { ...o, id: `b-${o.id}` }));
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs), cache: { store, loadModel: async (e) => models.get(e.model.assetKey) ?? null }, hullCells: HULL }, { ...CACHE_ON, onDemand: false }, CHAIN);
    const chairs = s.states().filter((x) => x.objectId.includes('chair'));
    expect(chairs.every((c) => c.cacheOffer?.kind === 'ask' && c.cacheOffer.candidates[0]!.entryId === entryId)).toBe(true);
    expect(chairs.every((c) => c.outcome.status === 'preview')).toBe(true); // eager mode waits for the answer, no auto-accept
    expect(s.metrics().sam3dCalls).toBe(1); // the table only
    await s.chooseCache('b-chair-2', { kind: 'entry', entryId }, { contributor: bob, consented: true, at: new Date('2026-11-24T10:00:00Z') });
    const after = s.states().filter((x) => x.objectId.includes('chair'));
    expect(after.every((c) => c.outcome.status === 'generated' && c.outcome.source === 'cache' && c.cacheOffer === null)).toBe(true);
    for (const c of after) if (c.outcome.status === 'generated') expect(c.outcome.residual).toBeLessThan(0.05);
    const m = s.metrics();
    expect(m).toMatchObject({ sam3dCalls: 1, cacheOffers: 1, cacheAccepted: 1, cacheSavedCalls: 4, dedupeSavedCalls: 0 });
    invariant(m);
    expect(store.contributions(entryId).map((c) => c.kind)).toEqual(['origin', 'confirmation']);
    // Alice withdraws: Bob's confirmation keeps the entry.
    expect(store.purgeContributor(alice)).toMatchObject({ entriesDeleted: 0, entriesKept: 1 });
  });

  it('"none of these" closes the offer and SAM 3D generates on demand; an offer alone saves nothing', async () => {
    const store = new InMemoryModelCache();
    const models = await aliceContributes(store);
    const objs = room().map((o) => ({ ...o, id: `b-${o.id}` }));
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs), cache: { store, loadModel: async (e) => models.get(e.model.assetKey) ?? null }, hullCells: HULL }, CACHE_ON, CHAIN);
    await expect(s.chooseCache('b-chair-1', { kind: 'entry', entryId: '00000000-0000-4000-8000-000000000999' })).rejects.toThrow();
    await s.chooseCache('b-chair-1', { kind: 'none' });
    expect(s.state('b-chair-3').cacheOffer).toBeNull();
    expect(s.metrics().sam3dCalls).toBe(0);
    await s.onUserAction('b-chair-3', 'edit');
    const m = s.metrics();
    expect(m).toMatchObject({ sam3dCalls: 1, cacheOffers: 1, cacheAccepted: 0, cacheSavedCalls: 0 });
    invariant(m);
  });

  it('a cache choice cannot race a running call: the edit closes the offer, the choice is refused, nothing is confirmed', async () => {
    const store = new InMemoryModelCache();
    const models = await aliceContributes(store);
    const objs = room().map((o) => ({ ...o, id: `b-${o.id}` }));
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs), cache: { store, loadModel: async (e) => models.get(e.model.assetKey) ?? null }, hullCells: HULL }, CACHE_ON, CHAIN);
    expect(s.state('b-chair-2').cacheOffer).not.toBeNull();
    const edit = s.onUserAction('b-chair-1', 'edit');
    expect(s.state('b-chair-2').cacheOffer).toBeNull();
    await expect(s.chooseCache('b-chair-2', { kind: 'entry', entryId }, { contributor: bob, consented: true, at: new Date('2026-11-24T10:00:00Z') })).rejects.toThrow();
    await edit;
    expect(s.states().filter((x) => x.objectId.includes('chair')).map((x) => x.outcome.status === 'generated' && x.outcome.source).sort()).toEqual(['copy', 'copy', 'copy', 'sam3d']);
    expect(store.contributions(entryId).map((c) => c.kind)).toEqual(['origin']);
    expect(s.metrics()).toMatchObject({ cacheAccepted: 0, cacheOffers: 1, sam3dCalls: 1 });
    invariant(s.metrics());
  });

  it('a cached model that fails QA in the box of the representative: the representative leaves, the rest keeps one representative', async () => {
    const store = new InMemoryModelCache();
    const models = await aliceContributes(store);
    const objs = room({ chairs: 3 }).map((o) => ({ ...o, id: `b-${o.id}` }));
    const wrong = syntheticObject({ id: 'b-chair-0', category: 'chair', size: chairSize, at: [5, 0], yaw: 0.3, embeddings: chairEmb(0), colourLab: [40, 5, 10], solid: [0.5, 0.35, 0.55] });
    // Make the wrong one the representative: the best GEN input.
    const all = [wrong, ...objs.map((o) => ({ ...o, views: o.views.map((v) => ({ ...v, meta: { ...v.meta, sharpness: (v.meta.sharpness ?? 1) * 0.5 } })) }))];
    const s = await RoomGenSession.start(all, { generate: synthGen(all), cache: { store, loadModel: async (e) => models.get(e.model.assetKey) ?? null }, hullCells: HULL }, CACHE_ON, CHAIN);
    expect(s.state('b-chair-0').role).toBe('representative');
    await s.chooseCache('b-chair-1', { kind: 'entry', entryId }, { contributor: bob, consented: true, at: new Date('2026-11-24T10:00:00Z') });
    expect(s.state('b-chair-0').outcome.status).toBe('preview');
    const reps = s.clusters().map((c) => c.representativeId);
    expect(new Set(reps).size).toBe(reps.length);
    for (const c of s.clusters()) expect(c.memberIds).toContain(c.representativeId);
    expect(['b-chair-1', 'b-chair-2', 'b-chair-3'].map((id) => s.state(id).outcome.status === 'generated' && s.state(id).outcome)).not.toContain(false);
    expect(s.metrics()).toMatchObject({ detachedByQa: 1, cacheAccepted: 1 });
    invariant(s.metrics());
  });

  it('a cached model that fits none of the objects is not confirmed; a malformed contribution is refused before anything changes', async () => {
    const store = new InMemoryModelCache();
    const models = await aliceContributes(store);
    const wrong = syntheticObject({ id: 'b-chair-0', category: 'chair', size: chairSize, at: [5, 0], yaw: 0.3, embeddings: chairEmb(0), colourLab: [40, 5, 10], solid: [0.5, 0.35, 0.55] });
    const s = await RoomGenSession.start([wrong], { generate: synthGen([wrong]), cache: { store, loadModel: async (e) => models.get(e.model.assetKey) ?? null }, hullCells: HULL }, CACHE_ON, CHAIN);
    await expect(s.chooseCache('b-chair-0', { kind: 'entry', entryId }, { contributor: 'not-a-ref', consented: true, at: new Date() })).rejects.toThrow();
    expect(s.state('b-chair-0').cacheOffer).not.toBeNull();
    await s.chooseCache('b-chair-0', { kind: 'entry', entryId }, { contributor: bob, consented: true, at: new Date('2026-11-24T10:00:00Z') });
    expect(store.contributions(entryId).map((c) => c.kind)).toEqual(['origin']);
    expect(s.state('b-chair-0').outcome.status).toBe('preview');
    expect(s.metrics()).toMatchObject({ cacheAccepted: 0, detachedByQa: 1, sam3dCalls: 0 });
    await s.onUserAction('b-chair-0', 'edit');
    expect(s.metrics().sam3dCalls).toBe(1);
    invariant(s.metrics());
  });

  it('approve stores nothing for a copy whose turn was not measured (no GEN photo)', async () => {
    const store = new InMemoryModelCache();
    const objs = room({ chairs: 1 });
    const bare = syntheticObject({ id: 'chair-3', category: 'chair', size: chairSize, at: [3, 0], yaw: 0, embeddings: chairEmb(3), colourLab: [40, 5, 10], noGen: true });
    const all = [...objs, bare];
    const s = await RoomGenSession.start(all, { generate: synthGen(all), cache: { store, loadModel: async () => null }, hullCells: HULL }, { ...CACHE_ON, onDemand: false }, CHAIN);
    expect(s.state('chair-3').outcome).toMatchObject({ source: 'copy', alignFallback: true });
    expect(s.approve('chair-3', { contributor: alice, consented: true, entryId, assetKey: `gen-cache/${entryId}.glb`, at: new Date() })).toBeNull();
    expect(store.query('chair', chairSize, 0.25)).toEqual([]);
  });

  it('the metrics event is counts only: no object, cluster, room or cache ids', async () => {
    const store = new InMemoryModelCache();
    await aliceContributes(store);
    const objs = room().map((o) => ({ ...o, id: `secret-${o.id}` }));
    const s = await RoomGenSession.start(objs, { generate: synthGen(objs), cache: { store, loadModel: async () => null }, hullCells: HULL }, CACHE_ON, CHAIN);
    const ev = roomMetricsEvent(() => s.metrics());
    const text = JSON.stringify(ev);
    expect(ev.event).toBe('roomscan.room_metrics');
    for (const leak of ['secret-', 'cl-', entryId, alice]) expect(text).not.toContain(leak);
    expect(roomMetricsEvent(() => { throw new Error('boom'); })).toEqual({ event: 'roomscan.room_metrics_failed' });
  });
});

describe('RS-04 on the recorded bench chair (real SAM 3D output, no call)', () => {
  it.each([[false, 1], [true, 4]])('4 rigid copies of the bench chair (other yaw/place, +-3 %% box jitter), depth %s -> %i call(s) instead of 4x; each copy is as good as the representative', async (depth, calls) => {
    const chair = loadBench({ depth }).find((o) => o.cls === 'chair')!;
    const copies = [
      benchCopy(chair, 'c1', 0, [0, 0, 0]),
      benchCopy(chair, 'c2', 0.9, [1.2, 0, 0.3], [0.03, -0.02, 0.01]),
      benchCopy(chair, 'c3', 2.2, [-0.8, 0, 1.5], [-0.02, 0.01, 0.03]),
      benchCopy(chair, 'c4', -1.4, [0.4, 0, -1.7], [0.01, 0.03, -0.03]),
    ];
    const objs = copies.map((c) => ({ ...c.object, embeddings: [embedding(0, 4 + Number(c.object.id[1]), 0.05)] }));
    const log: GenView[] = [];
    const recorded: Generator = async (v) => {
      log.push(v);
      const tag = Object.keys(chair.raw).find((t) => t === `correct-gen${v.index}`) ?? Object.keys(chair.raw).find((t) => t.endsWith(`-gen${v.index}`));
      return tag ? chair.raw[tag]! : null;
    };
    const s = await RoomGenSession.start(objs, { generate: recorded, hullCells: 64 }, EAGER, CHAIN);
    expect(log).toHaveLength(calls);
    expect(s.metrics()).toMatchObject({ sam3dCalls: calls, baselineCalls: 4 * calls, dedupeSavedCalls: 3 * calls });
    const ch = copies.map((c) => {
      const out = s.state(c.object.id).outcome;
      if (out.status !== 'generated') throw new Error(`expected generated for ${c.object.id}`);
      return pointMetrics(out.world, c.gt).chamfer;
    });
    const repIdx = copies.findIndex((c) => s.state(c.object.id).role === 'representative');
    for (const v of ch) expect(Math.abs(v - ch[repIdx]!)).toBeLessThan(0.006);
    expect(Math.max(...ch)).toBeLessThan(0.06); // box proxy for this chair is ~10 cm in the bench
    invariant(s.metrics());
  });
});

/**
 * Savings estimate for the PR (synthetic rooms; the per-object call counts follow PR-2's rules on the bench's capture profile: 4 posed GEN
 * views per object with masks; `depth` = LiDAR sceneDepth stored (#186, not in production yet) so `auto` sends 4 views). The user's
 * on-demand touches are an ASSUMPTION per room (listed); the real share is what the metrics will measure.
 */
describe('RS-04 savings scenarios (estimate, synthetic)', () => {
  type Item = [category: string, count: number, size: Vec3];
  const scenarios: Array<{ name: string; items: Item[]; touched: string[]; expect: { objects: number; clusters: number } }> = [
    { name: 'dining', items: [['chair', 6, [0.45, 0.9, 0.52]], ['table', 1, [1.8, 0.75, 0.9]], ['storage', 1, [1.6, 0.85, 0.45]], ['lamp', 2, [0.4, 0.5, 0.4]]], touched: ['chair-0', 'table-0'], expect: { objects: 10, clusters: 4 } },
    { name: 'bedroom', items: [['bed', 1, [1.7, 0.9, 2.1]], ['storage', 2, [0.5, 0.55, 0.4]], ['lamp', 2, [0.3, 0.55, 0.3]], ['wardrobe', 1, [1.8, 2.2, 0.6]], ['armchair', 1, [0.8, 0.85, 0.8]]], touched: ['bed-0', 'wardrobe-0'], expect: { objects: 7, clusters: 5 } },
    { name: 'living', items: [['sofa', 1, [2.2, 0.85, 0.95]], ['armchair', 2, [0.8, 0.85, 0.8]], ['table', 1, [1.1, 0.45, 0.6]], ['storage', 1, [1.8, 0.5, 0.4]], ['lamp', 1, [0.4, 1.6, 0.4]]], touched: ['sofa-0', 'armchair-0'], expect: { objects: 6, clusters: 5 } },
    { name: 'bench mix (20 distinct products)', items: Array.from({ length: 20 }, (_, i) => [`p${i}`, 1, [0.6 + i * 0.03, 0.8, 0.5]] as Item), touched: ['p0-0', 'p1-0', 'p2-0', 'p3-0', 'p4-0'], expect: { objects: 20, clusters: 20 } },
  ];
  function build(items: Item[], depth: boolean): RoomObject[] {
    let k = 0;
    return items.flatMap(([cat, n, size], j) => Array.from({ length: n }, (_, i) => syntheticObject({
      id: `${cat}-${i}`, category: cat, size: [size[0] * (1 + 0.01 * i), size[1], size[2]], at: [(k++ % 5) * 2.5, Math.floor(k / 5) * 2.5], yaw: 0.3 * i,
      embeddings: [embedding(j, 40 + i, 0.05)], colourLab: [45, 0, 10], depth,
    })));
  }

  it.each(scenarios.flatMap((sc) => [false, true].map((depth) => ({ ...sc, depth }))))('$name, depth $depth', async ({ items, touched, expect: ex, depth }) => {
    const objs = build(items, depth);
    const per = depth ? 4 : 1;
    const pr2 = await RoomGenSession.start(objs, { generate: synthGen(objs), hullCells: 32 }, { ...EAGER, dedupe: false }, CHAIN);
    const dd = await RoomGenSession.start(objs, { generate: synthGen(objs), hullCells: 32 }, EAGER, CHAIN);
    const od = await RoomGenSession.start(objs, { generate: synthGen(objs), hullCells: 32 }, ON, CHAIN);
    for (const id of touched) await od.onUserAction(id, 'place');
    expect(pr2.metrics()).toMatchObject({ objects: ex.objects, sam3dCalls: ex.objects * per });
    expect(dd.metrics()).toMatchObject({ clusters: ex.clusters, sam3dCalls: ex.clusters * per, dedupeSavedCalls: (ex.objects - ex.clusters) * per });
    expect(od.metrics().sam3dCalls).toBe(touched.length * per);
    for (const s of [pr2, dd, od]) invariant(s.metrics());
  });
});
