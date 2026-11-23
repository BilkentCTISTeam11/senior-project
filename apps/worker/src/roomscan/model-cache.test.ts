import { describe, expect, it } from 'vitest';
import { bounds } from './geometry-metrics';
import {
  cacheEntrySchema, cacheOffer, canonicalModel, contentKey, contributeModel, contributorRef, InMemoryModelCache, placeCanonical, purgeLog,
} from './model-cache';
import { boxSurface, embedding, pose } from './__fixtures__/synthetic-room';

const SECRET = 'test-secret-not-a-real-one';
const alice = contributorRef('user-alice', SECRET);
const bob = contributorRef('user-bob', SECRET);
const carol = contributorRef('user-carol', SECRET);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = new Date('2026-11-23T10:00:00.000Z');
const chairDims: [number, number, number] = [0.5, 0.9, 0.55];

function contribute(store: InMemoryModelCache, n: number, who: string, over: Partial<Parameters<typeof contributeModel>[1]> = {}) {
  return contributeModel(store, {
    entryId: uuid(n), assetKey: `gen-cache/${uuid(n)}.glb`, category: 'chair', dims: chairDims, embeddings: [embedding(n, n + 1, 0.05)],
    colourLab: [40, 5, 10], contributor: who, consented: true, at, ...over,
  });
}

describe('RS-04 cross-user model cache', () => {
  it('contributor reference is a keyed hash: stable, never the account id, secret-dependent', () => {
    expect(alice).toMatch(/^[0-9a-f]{64}$/);
    expect(contributorRef('user-alice', SECRET)).toBe(alice);
    expect(alice).not.toContain('alice');
    expect(contributorRef('user-alice', `${SECRET}-2`)).not.toBe(alice);
    expect(() => contributorRef('user-alice', 'short')).toThrow();
  });

  it('the shared entry is geometry only: unknown keys (room/object ids, matrices, images) and room asset keys are refused', () => {
    const store = new InMemoryModelCache();
    contribute(store, 1, alice);
    const e = store.get(uuid(1))!;
    expect(Object.keys(e).sort()).toEqual(['category', 'colourLab', 'contentKey', 'createdAt', 'dims', 'embedding', 'embeddingModel', 'id', 'model', 'v']);
    for (const extra of [{ roomId: uuid(9) }, { objectId: 'o1' }, { boxToWorld: pose(0, [1, 0, 1]) }, { image: 'data:image/jpeg;base64,' }, { contributor: alice }]) {
      expect(cacheEntrySchema.safeParse({ ...e, ...extra }).success).toBe(false);
    }
    expect(cacheEntrySchema.safeParse({ ...e, model: { ...e.model, assetKey: `gen/${uuid(2)}/${uuid(3)}.glb` } }).success).toBe(false);
    expect(cacheEntrySchema.safeParse({ ...e, model: { ...e.model, cameraToWorld: pose(0, [0, 0, 0]) } }).success).toBe(false);
    expect(e.contentKey).toMatch(/^chair:-?\d+\.-?\d+\.-?\d+:[0-9a-f]{4}$/);
  });

  it('canonical frame: a model placed anywhere in a room becomes a unit box with no room coordinate; placing it back fits any box', () => {
    const box = { size: chairDims, boxToWorld: pose(1.1, [4.2, 0.45, -7.5]) };
    const world = placeCanonical(boxSurface([1, 1, 1]), box);
    const canon = canonicalModel(world, box);
    const b = bounds(canon);
    for (let k = 0; k < 3; k++) { expect(b.min[k]).toBeCloseTo(-0.5, 3); expect(b.max[k]).toBeCloseTo(0.5, 3); }
    const other = { size: [0.52, 0.88, 0.56] as [number, number, number], boxToWorld: pose(-0.4, [-1, 0.44, 2]) };
    const placed = bounds(canonicalModel(placeCanonical(canon, other), other));
    expect(placed.max[0]! - placed.min[0]!).toBeCloseTo(1, 3);
  });

  it('a second account scanning the same product (perturbed embedding, +-3 % size) is ASKED, never accepted, even at score 1', () => {
    const store = new InMemoryModelCache();
    contribute(store, 1, alice, { embeddings: [embedding(0, 1, 0.05)] });
    const offer = cacheOffer(store, { embeddings: [embedding(0, 2, 0.08)], dims: [0.515, 0.875, 0.56], category: 'chair', colourLab: [41, 5, 9] }, { minScore: 0.85 })!;
    expect(offer.kind).toBe('ask');
    expect(offer.none).toBe('generate');
    expect(offer.candidates.map((c) => c.entryId)).toEqual([uuid(1)]);
    expect(offer.candidates[0]!.score).toBeGreaterThan(0.9);
    // The offer carries the breakdown but no provenance.
    expect(Object.keys(offer.candidates[0]!).sort()).toEqual(['breakdown', 'entryId', 'rank', 'score']);
    expect(JSON.stringify(offer)).not.toContain(alice);
    const exact = cacheOffer(store, { embeddings: [embedding(0, 1, 0.05)], dims: chairDims, category: 'chair', colourLab: [40, 5, 10] }, { minScore: 0.85 })!;
    expect(exact.candidates[0]!.score).toBe(1);
    expect(exact.kind).toBe('ask');
    // Other category, other embedding model, a different product or no embedding: no offer.
    expect(cacheOffer(store, { embeddings: [embedding(0)], dims: chairDims, category: 'sofa', colourLab: null }, { minScore: 0.85 })).toBeNull();
    expect(cacheOffer(store, { embeddings: [embedding(0)], dims: chairDims, category: 'chair', colourLab: null }, { minScore: 0.85, model: 'dinov2' })).toBeNull();
    expect(cacheOffer(store, { embeddings: [embedding(9)], dims: chairDims, category: 'chair', colourLab: null }, { minScore: 0.85 })).toBeNull();
    expect(cacheOffer(store, { embeddings: [], dims: chairDims, category: 'chair', colourLab: null }, { minScore: 0.85 })).toBeNull();
  });

  it('at most 5 candidates, ranked', () => {
    const store = new InMemoryModelCache();
    for (let i = 1; i <= 7; i++) contribute(store, i, alice, { embeddings: [embedding(0, i, 0.05 * i)], dims: [0.5 + i * 0.001, 0.9, 0.55] });
    expect(store.query('chair', chairDims, 0.25)).toHaveLength(7);
    const offer = cacheOffer(store, { embeddings: [embedding(0)], dims: chairDims, category: 'chair', colourLab: [40, 5, 10] }, { minScore: 0.5 })!;
    expect(offer.candidates).toHaveLength(5);
    expect(offer.candidates.map((c) => c.rank)).toEqual([1, 2, 3, 4, 5]);
    for (let i = 1; i < 5; i++) expect(offer.candidates[i - 1]!.score).toBeGreaterThanOrEqual(offer.candidates[i]!.score);
  });

  it('contribution needs consent; another account approving a similar model (even a look-alike) never confirms an entry automatically', () => {
    const store = new InMemoryModelCache();
    expect(contribute(store, 1, alice, { consented: false })).toBeNull();
    expect(store.query('chair', chairDims, 0.25)).toEqual([]);
    expect(contribute(store, 1, alice)).toEqual({ entryId: uuid(1), created: true });
    // Same embedding, or a same-size look-alike at cos 0.85: a separate entry, Alice's entry keeps only her origin.
    expect(contribute(store, 2, bob, { embeddings: [embedding(1, 2, 0.05)] })).toEqual({ entryId: uuid(2), created: true });
    const lookAlike = new Float32Array(32); lookAlike[1] = 0.85; lookAlike[7] = Math.sqrt(1 - 0.85 ** 2);
    expect(contribute(store, 3, bob, { embeddings: [lookAlike] })).toEqual({ entryId: uuid(3), created: true });
    expect(store.contributions(uuid(1)).map((c) => [c.contributor, c.kind])).toEqual([[alice, 'origin']]);
    expect(store.purgeContributor(alice)).toMatchObject({ entriesDeleted: 1, entriesKept: 0 });
    // Confirmations come only from an explicit choice; an own re-confirmation is ignored.
    expect(store.confirm(uuid(2), { contributor: bob, kind: 'confirmation', at: at.toISOString() })).toBe(false);
    expect(store.confirm(uuid(2), { contributor: carol, kind: 'confirmation', at: at.toISOString() })).toBe(true);
    expect(store.confirm(uuid(2), { contributor: carol, kind: 'confirmation', at: at.toISOString() })).toBe(false);
  });

  it('consent withdrawal: purged unless confirmed by another account; idempotent; counts only in the log', () => {
    const store = new InMemoryModelCache();
    contribute(store, 1, alice);
    contribute(store, 3, alice, { embeddings: [embedding(3)] });
    store.confirm(uuid(3), { contributor: alice, kind: 'confirmation', at: at.toISOString() }); // own: does not count
    contribute(store, 5, carol, { embeddings: [embedding(5)] });
    store.confirm(uuid(1), { contributor: bob, kind: 'confirmation', at: at.toISOString() });
    const r = store.purgeContributor(alice);
    expect(r).toEqual({ entriesDeleted: 1, contributionsRemoved: 2, entriesKept: 1, assetKeys: [`gen-cache/${uuid(3)}.glb`] });
    expect(store.get(uuid(3))).toBeNull();
    expect(store.contributions(uuid(1)).map((c) => c.contributor)).toEqual([bob]);
    expect(store.purgeContributor(alice)).toEqual({ entriesDeleted: 0, contributionsRemoved: 0, entriesKept: 0, assetKeys: [] });
    // The confirmer withdraws later: nobody stands behind the entry any more.
    expect(store.purgeContributor(bob)).toMatchObject({ entriesDeleted: 1, assetKeys: [`gen-cache/${uuid(1)}.glb`] });
    expect(store.get(uuid(5))).not.toBeNull();
    // A confirmer withdrawing while the origin remains: the entry stays with its origin only.
    store.confirm(uuid(5), { contributor: bob, kind: 'confirmation', at: at.toISOString() });
    expect(store.purgeContributor(bob)).toEqual({ entriesDeleted: 0, contributionsRemoved: 1, entriesKept: 1, assetKeys: [] });
    expect(store.contributions(uuid(5)).map((c) => c.contributor)).toEqual([carol]);
    expect(Object.keys(purgeLog(r)).sort()).toEqual(['contributionsRemoved', 'entriesDeleted', 'entriesKept', 'event']);
  });

  it('retention: an entry no other account confirmed expires; a confirmed one stays', () => {
    const store = new InMemoryModelCache();
    contribute(store, 1, alice);
    contribute(store, 3, alice, { embeddings: [embedding(3)] });
    store.confirm(uuid(3), { contributor: bob, kind: 'confirmation', at: at.toISOString() });
    expect(store.sweepRetention(new Date('2027-03-01T00:00:00Z')).entriesDeleted).toBe(0);
    const r = store.sweepRetention(new Date('2027-06-01T00:00:00Z'));
    expect(r).toMatchObject({ entriesDeleted: 1, assetKeys: [`gen-cache/${uuid(1)}.glb`] });
    expect(store.get(uuid(3))).not.toBeNull();
    // After the origin withdrew, the entry another account confirmed is still not swept (it has a confirmation).
    store.purgeContributor(alice);
    expect(store.sweepRetention(new Date('2028-01-01T00:00:00Z')).entriesDeleted).toBe(0);
    expect(store.contributions(uuid(3)).map((c) => c.kind)).toEqual(['confirmation']);
  });

  it('content key: category, swap-invariant size bucket and a 16-bit embedding hash', () => {
    expect(contentKey(embedding(0), [0.5, 0.9, 0.55], 'chair')).toBe(contentKey(embedding(0), [0.55, 0.9, 0.5], 'chair'));
    expect(contentKey(embedding(0), [0.5, 0.9, 0.55], 'chair')).not.toBe(contentKey(embedding(0), [0.5, 0.9, 0.55], 'sofa'));
    expect(contentKey(embedding(0), [0.5, 0.9, 0.55], 'chair')).not.toBe(contentKey(embedding(0), [1, 0.9, 1.1], 'chair'));
  });
});
