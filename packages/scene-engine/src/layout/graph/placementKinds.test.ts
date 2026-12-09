import { RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { CanonicalDestinationSchema, destinationInconsistency, type CanonicalDestination, type LayoutRelation } from '../relations';
import { destinationCandidates, evaluateDestination } from './intent';
import { blocksDoor, cornersOf, openingGeo } from './openingTarget';
import { convexCorners } from './placementKinds';
import { dims, item, scene } from './testKit';
import type { ObjectiveContext } from './types';
import type { ProductDims } from '../../validation';

/**
 * FIX-01 Part 9: in_front_of / corner / opposite and `beside both`, on the T-shaped living fixture of intent.openings.test.ts (window on wall 0 offset
 * 2.9 width 1.4 sill 0.9, door on wall 4). Vertices 3 and 6 are reflex (concave) corners.
 */
const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  floorPolygon: [[0, 0], [7, 0], [7, 2.6], [4.6, 2.6], [4.6, 5.4], [2.4, 5.4], [2.4, 2.6], [0, 2.6]],
  openings: [
    { id: 'win', type: 'WINDOW', wallIndex: 0, offset: 2.9, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
    { id: 'door', type: 'DOOR', wallIndex: 4, offset: 0.65, width: 0.9, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' },
  ],
});
const PRODUCTS = new Map<string, ProductDims>([['lamp', dims('lamp', 0.377, 0.377, 1.6, 'lambader')], ['stool', dims('stool', 0.4, 0.4, 0.45, 'puf')],
  ['sofa', dims('sofa', 2, 0.9, 0.85, 'kanepe')], ['table', dims('table', 1, 0.6, 0.4, 'sehpa')], ['tv', dims('tv', 1.6, 0.4, 0.5, 'tv-unitesi')], ['chair', dims('chair', 0.8, 0.8, 0.9, 'berjer')]]);
const ctxOf = (items: PlacedItem[], destination: CanonicalDestination[], targets = ['moved']): ObjectiveContext => ({
  room, products: PRODUCTS, baseline: scene(items), completeness: { required: new Set(targets), optional: new Map() },
  targetRelations: targets.map(id => ({ item: id, destination } as LayoutRelation)), targetZones: [],
});
const place = (s: SceneDocument, id: string, x: number, z: number, rotationY: number): SceneDocument =>
  ({ ...s, items: s.items.map(i => i.id === id ? { ...i, position: { ...i.position, x, z }, rotationY } : i) });
const verdict = (ctx: ObjectiveContext, s: SceneDocument, id = 'moved') => evaluateDestination(ctx, s, id).status;
/** The scene after applying candidate `index` (offset + relative turn) to `id`. */
const applyFirst = (ctx: ObjectiveContext, id: string, which = (_: { offset: [number, number]; rotation?: number }, _i: number) => true): SceneDocument => {
  const base = ctx.baseline.items.find(i => i.id === id)!;
  const c = destinationCandidates(ctx, base).find(which)!;
  return place(ctx.baseline, id, base.position.x + c.offset[0], base.position.z + c.offset[1], base.rotationY + (c.rotation ?? 0));
};

describe('schema', () => {
  it('the canonical schema carries the new kinds; in_front_of names exactly one of item / opening; the plan schema does not', () => {
    for (const d of [{ kind: 'in_front_of', referenceId: 'a' }, { kind: 'in_front_of', openingId: 'win', gapM: 0.3 }, { kind: 'corner' }, { kind: 'corner', cornerIndex: 2 }, { kind: 'opposite', referenceId: 'a' }, { kind: 'beside', referenceId: 'a', side: 'both' }])
      expect(CanonicalDestinationSchema.safeParse(d).success, JSON.stringify(d)).toBe(true);
    expect(CanonicalDestinationSchema.safeParse({ kind: 'corner', cornerIndex: 1.5 }).success).toBe(false);
    expect(destinationInconsistency({ kind: 'in_front_of' } as CanonicalDestination)).toBe('REFERENCE_XOR_OPENING');
    expect(destinationInconsistency({ kind: 'in_front_of', referenceId: 'a', openingId: 'win' } as CanonicalDestination)).toBe('REFERENCE_XOR_OPENING');
    expect(destinationInconsistency({ kind: 'in_front_of', referenceId: 'a' } as CanonicalDestination)).toBeUndefined();
  });
  it('convexCorners lists the convex vertices of the T plan (3 and 6 are reflex)', () => {
    expect(convexCorners(room.floorPolygon as never)).toEqual([0, 1, 2, 4, 5, 7]);
  });
});

describe('opposite ("karşısına")', () => {
  const tv = item('tv', 'tv', 3.5, 0.3, 0); // front +z
  const items = (x: number, z: number) => [tv, item('moved', 'chair', x, z, 0)];
  it('the generated pose is on the TV front axis at viewing distance, facing it', () => {
    const ctx = ctxOf(items(5.5, 1.5), [{ kind: 'opposite', referenceId: 'tv' }]);
    const s = applyFirst(ctx, 'moved');
    const moved = s.items.find(i => i.id === 'moved')!;
    expect(Math.abs(moved.position.x - 3.5)).toBeLessThan(0.05);
    expect(moved.position.z).toBeGreaterThan(1.5 + 0.2);
    expect(Math.abs(Math.sin(moved.rotationY))).toBeLessThan(0.05); // faces -z (back to the TV)
    expect(Math.cos(moved.rotationY)).toBeLessThan(-0.95);
    expect(verdict(ctx, s)).toBe('satisfied');
  });
  it('off the axis, too close, behind the TV or turned away is not satisfied', () => {
    const ctx = ctxOf(items(5.5, 1.5), [{ kind: 'opposite', referenceId: 'tv' }]);
    expect(verdict(ctx, place(ctx.baseline, 'moved', 5.0, 2.3, Math.PI))).toBe('unmet'); // lateral 1.5 m
    expect(verdict(ctx, place(ctx.baseline, 'moved', 3.5, 1.2, Math.PI))).toBe('unmet'); // gap under 1.5 m
    expect(verdict(ctx, place(ctx.baseline, 'moved', 3.5, 2.7, 0))).toBe('unmet'); // faces away
  });
});

describe('in_front_of an item ("önüne")', () => {
  const sofa = item('sofa', 'sofa', 3.0, 0.5, 0);
  const ctx = ctxOf([sofa, item('moved', 'table', 6, 1.8, 0)], [{ kind: 'in_front_of', referenceId: 'sofa' }]);
  it('the coffee table lands on the sofa front axis at the coffee-table gap', () => {
    const s = applyFirst(ctx, 'moved');
    const moved = s.items.find(i => i.id === 'moved')!;
    expect(Math.abs(moved.position.x - 3.0)).toBeLessThan(0.05);
    expect(moved.position.z - (0.5 + 0.45 + 0.45 + 0.3)).toBeCloseTo(0, 1);
    expect(verdict(ctx, s)).toBe('satisfied');
  });
  it('behind the sofa, off its axis or too far is not satisfied; a stated gapM is held', () => {
    expect(verdict(ctx, place(ctx.baseline, 'moved', 3.0, 0.1, 0))).toBe('unmet');
    expect(verdict(ctx, place(ctx.baseline, 'moved', 4.6, 1.7, 0))).toBe('unmet');
    expect(verdict(ctx, place(ctx.baseline, 'moved', 3.0, 2.6, 0))).toBe('unmet');
    const gapped = ctxOf([sofa, item('moved', 'table', 6, 1.8, 0)], [{ kind: 'in_front_of', referenceId: 'sofa', gapM: 0.3 }]);
    expect(verdict(gapped, applyFirst(gapped, 'moved'))).toBe('satisfied');
    expect(verdict(gapped, place(gapped.baseline, 'moved', 3.0, 0.5 + 0.45 + 0.5 + 0.3, 0))).toBe('unmet'); // gap 0.5, not 0.3
  });
});

describe('in_front_of a wall opening', () => {
  it('a tall item (lamp, 1.6 m) in front of the window is unmet; a low one (stool) is satisfied', () => {
    const tall = ctxOf([item('moved', 'lamp', 5.5, 1.5, 0)], [{ kind: 'in_front_of', openingId: 'win' }]);
    expect(verdict(tall, place(tall.baseline, 'moved', 3.6, 0.25, 0))).toBe('unmet');
    expect(destinationCandidates(tall, tall.baseline.items[0]!)).toEqual([]);
    const low = ctxOf([item('moved', 'stool', 5.5, 1.5, 0)], [{ kind: 'in_front_of', openingId: 'win' }]);
    expect(verdict(low, place(low.baseline, 'moved', 3.6, 0.25, 0))).toBe('satisfied');
    expect(verdict(low, applyFirst(low, 'moved'))).toBe('satisfied');
    expect(verdict(low, place(low.baseline, 'moved', 6, 0.25, 0))).toBe('unmet'); // beside the span, not in front
    // beside the window overlapping the span by only 3 cm (centre outside it, under half the item): not in front
    expect(verdict(low, place(low.baseline, 'moved', 4.3 + 0.2 - 0.03, 0.25, 0))).toBe('unmet');
    expect(verdict(low, place(low.baseline, 'moved', 4.3 - 0.1, 0.25, 0))).toBe('satisfied'); // centre inside the span
  });
  it('a door is never "in front of": always unmet', () => {
    const ctx = ctxOf([item('moved', 'stool', 5.5, 1.5, 0)], [{ kind: 'in_front_of', openingId: 'door' }]);
    expect(verdict(ctx, place(ctx.baseline, 'moved', 3.5, 4.9, 0))).toBe('unmet');
  });
});

describe('corner ("köşeye")', () => {
  it('without an index the nearest convex corner is tried first; every pose is flush and satisfied', () => {
    const ctx = ctxOf([item('moved', 'lamp', 6.2, 0.9, 0)], [{ kind: 'corner' }]);
    const s = applyFirst(ctx, 'moved');
    const moved = s.items.find(i => i.id === 'moved')!;
    expect(moved.position.x).toBeGreaterThan(6.6); // the north-east corner (7, 0) is the nearest
    expect(moved.position.z).toBeLessThan(0.4);
    expect(verdict(ctx, s)).toBe('satisfied');
    for (let i = 0; i < 3; i++) expect(verdict(ctx, applyFirst(ctx, 'moved', (_c, n) => n === i)), `pose ${i}`).toBe('satisfied');
  });
  it('a named corner is used; a reflex or unknown corner is unsupported; mid-wall is unmet', () => {
    const ctx = ctxOf([item('moved', 'lamp', 6.2, 0.9, 0)], [{ kind: 'corner', cornerIndex: 7 }]);
    const s = applyFirst(ctx, 'moved');
    expect(s.items[0]!.position.x).toBeLessThan(0.4);
    expect(s.items[0]!.position.z).toBeGreaterThan(2.2);
    expect(verdict(ctx, s)).toBe('satisfied');
    const reflex = ctxOf([item('moved', 'lamp', 6.2, 0.9, 0)], [{ kind: 'corner', cornerIndex: 3 }]);
    expect(verdict(reflex, reflex.baseline)).toBe('unsupported');
    expect(destinationCandidates(reflex, reflex.baseline.items[0]!)).toEqual([]);
    expect(verdict(ctx, ctx.baseline)).toBe('unmet');
  });
  it('never in front of the door swing: the corner by the door is judged with the Part 7 door rule', () => {
    const ctx = ctxOf([item('moved', 'lamp', 6.2, 0.9, 0)], [{ kind: 'corner', cornerIndex: 5 }]);
    const geo = openingGeo(room, 'door')!;
    const satisfied = [0, 1, 2].map((n) => applyFirst(ctx, 'moved', (_c, i) => i === n)).filter((s) => verdict(ctx, s) === 'satisfied');
    expect(satisfied.length).toBeGreaterThanOrEqual(1);
    for (const s of satisfied) { const moved = s.items[0]!; expect(blocksDoor(moved, cornersOf(ctx, moved, PRODUCTS.get('lamp')!), geo)).toBe(false); }
  });
});

describe('beside both ("iki yanına")', () => {
  const both: CanonicalDestination[] = [{ kind: 'beside', openingId: 'win', side: 'both' }];
  const lamps = [item('a', 'lamp', 5.8, 1.5, 0), item('b', 'lamp', 1.0, 1.5, 0)];
  it('the two targets are assigned opposite sides, the nearer lamp to the nearer side, both outside the span', () => {
    const ctx = ctxOf(lamps, both, ['a', 'b']);
    let s = ctx.baseline;
    for (const id of ['a', 'b']) {
      const base = ctx.baseline.items.find(i => i.id === id)!, c = destinationCandidates(ctx, base)[0]!;
      s = place(s, id, base.position.x + c.offset[0], base.position.z + c.offset[1], base.rotationY + (c.rotation ?? 0));
    }
    const [xa, xb] = ['a', 'b'].map(id => s.items.find(i => i.id === id)!.position.x) as [number, number];
    expect(xa).toBeGreaterThan(4.3);
    expect(xb).toBeLessThan(2.9);
    expect(verdict(ctx, s, 'a')).toBe('satisfied');
    expect(verdict(ctx, s, 'b')).toBe('satisfied');
  });
  it('both on the same side, or a count other than two, is not satisfied', () => {
    const ctx = ctxOf(lamps, both, ['a', 'b']);
    const same = place(place(ctx.baseline, 'a', 4.7, 0.3, 0), 'b', 5.4, 0.3, 0);
    expect(['partial', 'unmet']).toContain(verdict(ctx, same, 'a'));
    const three = ctxOf([...lamps, item('c', 'lamp', 6, 2, 0)], both, ['a', 'b', 'c']);
    expect(verdict(three, three.baseline, 'a')).toBe('unsupported');
  });
});
