import { describe, expect, it } from 'vitest';
import { clusterId, clusterRoom, pairEvidence, type RoomObject } from './dedupe';
import { DEFAULT_DEDUPE } from './room-config';
import { similarity } from './similarity';
import { embedding, syntheticObject } from './__fixtures__/synthetic-room';

/** A unit vector at `deg` degrees from axis 0 towards axis 1: cosines between two of them are cos(difference). */
const angle = (deg: number) => { const v = new Float32Array(32); v[0] = Math.cos((deg * Math.PI) / 180); v[1] = Math.sin((deg * Math.PI) / 180); return v; };
const chairSize: [number, number, number] = [0.5, 0.9, 0.55];
const chair = (id: string, over: Partial<RoomObject> = {}, at: [number, number] = [0, 0]): RoomObject => ({
  ...syntheticObject({ id, category: 'chair', size: chairSize, at, yaw: 0.2, embeddings: [embedding(0, 5, 0.05), embedding(0, 6, 0.08)], colourLab: [40, 5, 10] }),
  ...over,
});

describe('RS-04 in-room dedupe', () => {
  it('4 units of one chair form one cluster; another product stays apart', () => {
    const objs = [
      chair('c1'), chair('c2', { box: { ...chair('c2').box, size: [0.51, 0.89, 0.56] } }, [1, 0]), chair('c3', {}, [2, 0]), chair('c4', {}, [3, 0]),
      { ...syntheticObject({ id: 't1', category: 'table', size: [1.2, 0.75, 0.8], at: [1, 2], yaw: 0, embeddings: [embedding(3)] }) },
    ];
    const clusters = clusterRoom(objs, DEFAULT_DEDUPE);
    expect(clusters.map((c) => c.memberIds)).toEqual([['c1', 'c2', 'c3', 'c4'], ['t1']]);
    expect(clusters[0]!.id).toBe(clusterId(['c4', 'c3', 'c2', 'c1']));
    // Deterministic: the input order does not matter.
    expect(clusterRoom([...objs].reverse(), DEFAULT_DEDUPE)).toEqual(clusters);
    // Off: one cluster per object.
    expect(clusterRoom(objs, false).map((c) => c.memberIds)).toEqual([['c1'], ['c2'], ['c3'], ['c4'], ['t1']]);
  });

  it('a same-size look-alike (cos 0.85) is NOT grouped although its composite score is high', () => {
    const a = chair('a', { embeddings: [angle(0)] });
    const b = chair('b', { embeddings: [angle(31.8)] }); // cos 0.85
    const composite = similarity(
      { embeddings: a.embeddings, dims: a.box.size, category: 'chair', colourLab: a.colourLab },
      { productId: 'b', embeddings: b.embeddings, dims: b.box.size, category: 'chair', colourLab: b.colourLab },
      { compat: (x, y) => (x === y ? 1 : 0) },
    )!;
    expect(composite.score).toBeGreaterThan(0.95); // the trap: the matcher's mapped appearance saturates at cos 0.8
    const ev = pairEvidence(a, b, DEFAULT_DEDUPE);
    expect(ev).toMatchObject({ ok: false, reason: 'APPEARANCE' });
    expect(ev.cos).toBeCloseTo(0.85, 3);
    expect(clusterRoom([a, b], DEFAULT_DEDUPE)).toHaveLength(2);
  });

  it('every component must pass on its own: embeddings present, size, colour, exact category', () => {
    const a = chair('a');
    expect(pairEvidence(a, chair('b', { embeddings: [] }), DEFAULT_DEDUPE).reason).toBe('NO_EMBEDDING');
    expect(pairEvidence(a, chair('b', { box: { ...a.box, size: [0.5, 0.9, 0.7] } }), DEFAULT_DEDUPE).reason).toBe('DIMENSIONS');
    expect(pairEvidence(a, chair('b', { colourLab: [70, 5, 10] }), DEFAULT_DEDUPE).reason).toBe('COLOUR');
    expect(pairEvidence(a, chair('b', { category: 'armchair' }), DEFAULT_DEDUPE).reason).toBe('CATEGORY');
    // A missing colour on one side does not block (the embedding carries the appearance).
    expect(pairEvidence(a, chair('b', { colourLab: null }), DEFAULT_DEDUPE).ok).toBe(true);
    // A turned box (width/depth swapped) is the same product for a floor item.
    expect(pairEvidence(a, chair('b', { box: { ...a.box, size: [0.55, 0.9, 0.5] } }), DEFAULT_DEDUPE).ok).toBe(true);
  });

  it('complete linkage: A~B and B~C but A!~C never end in one cluster', () => {
    const a = chair('a', { embeddings: [angle(0)] });
    const b = chair('b', { embeddings: [angle(19)] }); // cos(a,b) 0.946
    const c = chair('c', { embeddings: [angle(38)] }); // cos(b,c) 0.946, cos(a,c) 0.788
    expect(pairEvidence(a, b, DEFAULT_DEDUPE).ok).toBe(true);
    expect(pairEvidence(b, c, DEFAULT_DEDUPE).ok).toBe(true);
    expect(pairEvidence(a, c, DEFAULT_DEDUPE).ok).toBe(false);
    expect(clusterRoom([a, b, c], DEFAULT_DEDUPE).map((x) => x.memberIds)).toEqual([['a', 'b'], ['c']]);
  });

  it('the representative is the member with the best GEN input; a member without GEN photos can still be grouped', () => {
    const weak = chair('a');
    const strong = chair('b');
    weak.views.forEach((v) => { (v.meta as { sharpness: number }).sharpness = 0.3; });
    const noPhoto = { ...chair('c'), views: [] };
    const [cl] = clusterRoom([weak, strong, noPhoto], DEFAULT_DEDUPE);
    expect(cl!.memberIds).toEqual(['a', 'b', 'c']);
    expect(cl!.representativeId).toBe('b');
    expect(() => clusterRoom([chair('x'), chair('x')], DEFAULT_DEDUPE)).toThrow();
  });
});
