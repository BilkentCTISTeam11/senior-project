import { RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { itemReferences, layoutRelationErrors, openingReferences, destinationInconsistency, CanonicalDestinationSchema, DestinationSchema, type CanonicalDestination, type LayoutRelation } from '../relations';
import { adaptiveDestinationCandidates, destinationCandidates, evaluateDestination, prohibitionBreach, type DestinationCandidate } from './intent';
import { resolveOpeningSide } from './resolveSlots';
import { blocksDoor, cornersOf, openingGeo } from './openingTarget';
import { dims, item, scene } from './testKit';
import type { ObjectiveContext } from './types';
import type { ProductDims } from '../../validation';

/**
 * FIX-01 Part 7: a wall opening as the reference of near / beside / closer / farther / displacement toward-away, on the living fixture geometry
 * (T-shaped plan, window on wall 0 offset 2.9 width 1.4 sill 0.9, door on wall 4 offset 0.65 width 0.9). Wall 0 is north (z = 0), its inward
 * normal +z, so `right` seen from inside facing the window is +x.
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
  ['wardrobe', dims('wardrobe', 2, 0.6, 2.1, 'gardirop')], ['chair92', dims('chair92', 0.6, 0.6, 0.92, 'berjer')], ['chair98', dims('chair98', 0.6, 0.6, 0.98, 'berjer')]]);
const ctxOf = (items: PlacedItem[], destination: CanonicalDestination[]): ObjectiveContext => ({
  room, products: PRODUCTS, baseline: scene(items), completeness: { required: new Set(['moved']), optional: new Map() },
  targetRelations: [{ item: 'moved', destination } as LayoutRelation], targetZones: [],
});
const at = (ctx: ObjectiveContext, x: number, z: number, rotationY = 0): SceneDocument =>
  ({ ...ctx.baseline, items: ctx.baseline.items.map(i => i.id === 'moved' ? { ...i, position: { ...i.position, x, z }, rotationY } : i) });
const status = (ctx: ObjectiveContext, s: SceneDocument) => evaluateDestination(ctx, s, 'moved').status;
const applied = (ctx: ObjectiveContext, c: DestinationCandidate): SceneDocument => at(ctx, 5.5 + c.offset[0], 2.0 + c.offset[1], (ctx.baseline.items[0]!.rotationY) + (c.rotation ?? 0));
const lampAt = (x: number, z: number) => [item('moved', 'lamp', x, z, 0)];
const near = (openingId: string): CanonicalDestination[] => [{ kind: 'near', openingId }];

describe('schema and references', () => {
  it('the plan schema never sees openingId; the canonical one takes exactly one of referenceId / openingId', () => {
    expect(DestinationSchema.safeParse({ kind: 'near', openingId: 'win' }).success).toBe(false);
    expect(CanonicalDestinationSchema.safeParse({ kind: 'near', openingId: 'win' }).success).toBe(true);
    expect(CanonicalDestinationSchema.safeParse({ kind: 'beside', openingId: 'win', side: 'right' }).success).toBe(true);
    expect(CanonicalDestinationSchema.safeParse({ kind: 'distance', openingId: 'win', distanceM: 1 }).success).toBe(false);
    const inconsistent = (d: object) => destinationInconsistency(d as CanonicalDestination);
    expect(inconsistent({ kind: 'near' })).toBe('REFERENCE_XOR_OPENING');
    expect(inconsistent({ kind: 'near', referenceId: 'a', openingId: 'win' })).toBe('REFERENCE_XOR_OPENING');
    expect(inconsistent({ kind: 'beside', side: 'left' })).toBe('REFERENCE_XOR_OPENING');
    expect(inconsistent({ kind: 'near', openingId: 'win' })).toBeUndefined();
    expect(inconsistent({ kind: 'displacement', direction: 'toward', openingId: 'win', distanceM: 0.5 })).toBeUndefined();
    expect(inconsistent({ kind: 'displacement', direction: 'toward', referenceId: 'a', openingId: 'win', distanceM: 0.5 })).toBe('REFERENCE_XOR_OPENING');
    expect(inconsistent({ kind: 'displacement', direction: 'left', openingId: 'win', distanceM: 0.5 })).toBe('FRAME_REFERENCE_MISMATCH');
  });
  it('an opening is not an item reference (no UNKNOWN_ITEM) and is listed by openingReferences', () => {
    const relation = { item: 'moved', destination: [{ kind: 'near', openingId: 'win' }, { kind: 'closer', referenceId: 'sofa' }] } as LayoutRelation;
    expect(itemReferences(relation)).toEqual(['sofa']);
    expect(openingReferences(relation)).toEqual(['win']);
  });
  it('layoutRelationErrors: a known opening is no UNKNOWN_ITEM, an unknown one is UNKNOWN_OPENING', () => {
    const input = (openingId: string) => ({ room, scene: scene([]), products: PRODUCTS, fixtures: new Map(), requests: [{ itemId: 'moved', productId: 'lamp', anchor: 'FLOOR' }],
      relations: { items: [{ item: 'moved', destination: [{ kind: 'near', openingId }] }], zones: [] } });
    const codes = (openingId: string) => { const i = input(openingId); return layoutRelationErrors(i as never, i.relations as never).map(e => e.code); };
    expect(codes('win')).not.toContain('UNKNOWN_ITEM');
    expect(codes('win')).not.toContain('UNKNOWN_OPENING');
    expect(codes('ghost')).toContain('UNKNOWN_OPENING');
    expect(codes('ghost')).not.toContain('UNKNOWN_ITEM');
  });
  it('the side convention: right seen from inside facing the window is +x', () => {
    expect(openingGeo(room, 'win')!.rightSign).toBe(1);
  });
});

describe('window rule in the verdict (hand-placed poses)', () => {
  const tall = ctxOf(lampAt(5.5, 2), near('win'));
  it('a tall floor item in front of the glass is unmet; beside the span is satisfied (either side)', () => {
    expect(status(tall, at(tall, 3.6, 0.3))).toBe('unmet');
    expect(status(tall, at(tall, 4.6, 0.3))).toBe('satisfied');
    expect(status(tall, at(tall, 2.6, 0.3))).toBe('satisfied');
    expect(status(tall, at(tall, 5.5, 2))).toBe('unmet'); // too far
  });
  it('an item below the sill may stand in front of the window', () => {
    const low = ctxOf([item('moved', 'stool', 5.5, 2, 0)], near('win'));
    expect(status(low, at(low, 3.6, 0.3))).toBe('satisfied');
  });
  it('beside + side: right is x > 4.3, left is x < 2.9', () => {
    const right = ctxOf(lampAt(5.5, 2), [{ kind: 'beside', openingId: 'win', side: 'right' }]);
    expect(status(right, at(right, 4.6, 0.3))).toBe('satisfied');
    expect(status(right, at(right, 2.6, 0.3))).toBe('unmet');
    expect(status(right, at(right, 3.6, 0.3))).toBe('unmet');
    const left = ctxOf(lampAt(5.5, 2), [{ kind: 'beside', openingId: 'win', side: 'left' }]);
    expect(status(left, at(left, 2.6, 0.3))).toBe('satisfied');
    expect(status(left, at(left, 4.6, 0.3))).toBe('unmet');
  });
});

describe('generators (B1: the lamp goes beside the window span, never in front of it)', () => {
  const ctx = ctxOf(lampAt(5.5, 2), near('win'));
  const lamp = ctx.baseline.items[0]!;
  const alongX = (s: SceneDocument) => { const i = s.items[0]!; return [i.position.x - 0.1885, i.position.x + 0.1885]; };
  it('destinationCandidates offers satisfying poses and every one is outside [2.9, 4.3]', () => {
    const good = destinationCandidates(ctx, lamp).map(c => applied(ctx, c)).filter(s => status(ctx, s) === 'satisfied');
    expect(good.length).toBeGreaterThan(0);
    for (const s of good) { const [lo, hi] = alongX(s); expect(lo >= 4.3 - 0.02 || hi <= 2.9 + 0.02).toBe(true); }
  });
  it('adaptive candidates offer satisfying poses too', () => {
    const found = [...adaptiveDestinationCandidates(ctx, lamp, () => true)].map(c => applied(ctx, c)).filter(s => status(ctx, s) === 'satisfied');
    expect(found.length).toBeGreaterThan(0);
  });
  it('beside right never offers a pose on the left', () => {
    const right = ctxOf(lampAt(5.5, 2), [{ kind: 'beside', openingId: 'win', side: 'right' }]);
    const good = destinationCandidates(right, right.baseline.items[0]!).map(c => applied(right, c)).filter(s => status(right, s) === 'satisfied');
    expect(good.length).toBeGreaterThan(0);
    for (const s of good) expect(s.items[0]!.position.x).toBeGreaterThan(4.3);
  });
});

describe('closer / farther / displacement toward a window', () => {
  it('closer is satisfied by moving toward the frame, unmet away; farther the reverse', () => {
    const closer = ctxOf(lampAt(5.5, 2), [{ kind: 'closer', openingId: 'win', amount: 'little' }]);
    expect(status(closer, at(closer, 5.0, 1.5))).toBe('satisfied');
    expect(status(closer, at(closer, 6.2, 2.4))).toBe('unmet');
    const farther = ctxOf(lampAt(5.5, 1.0), [{ kind: 'farther', openingId: 'win', amount: 'little' }]);
    expect(status(farther, at(farther, 5.5, 1.6))).toBe('satisfied');
  });
  it('displacement toward the window measures along the line to the opening centre', () => {
    const ctx = ctxOf(lampAt(3.6, 2.0), [{ kind: 'displacement', direction: 'toward', openingId: 'win', distanceM: 0.5 }]);
    expect(status(ctx, at(ctx, 3.6, 1.5))).toBe('satisfied');
    expect(status(ctx, at(ctx, 3.6, 2.5))).toBe('unmet');
  });
  it('an unknown opening is unsupported, never a guess', () => {
    const ctx = ctxOf(lampAt(5.5, 2), near('ghost'));
    expect(status(ctx, at(ctx, 4.6, 0.3))).toBe('unsupported');
  });
});

describe('door rule in the verdict', () => {
  it('standing in the door swing / walkway strip is never near the door; beside it, clear of both, is', () => {
    const ctx = ctxOf(lampAt(5.5, 2), near('door'));
    expect(status(ctx, at(ctx, 3.5, 5.0))).toBe('unmet'); // in front of the door
    const geo = openingGeo(room, 'door')!;
    const good = destinationCandidates(ctx, ctx.baseline.items[0]!).map(c => applied(ctx, c)).filter(s => status(ctx, s) === 'satisfied');
    expect(good.length).toBeGreaterThan(0);
    for (const s of good) expect(blocksDoor(s.items[0]!, cornersOf(ctx, s.items[0]!, PRODUCTS.get('lamp')!), geo)).toBe(false);
  });
  it('closer to the door by standing in its way is unmet', () => {
    const ctx = ctxOf(lampAt(3.5, 3.5), [{ kind: 'closer', openingId: 'door', amount: 'significant' }]);
    expect(status(ctx, at(ctx, 3.5, 4.9))).toBe('unmet');
  });
});

describe('prohibition against an opening', () => {
  it('notCloser to a window breaches when the gap shrinks', () => {
    const ctx = { ...ctxOf(lampAt(5.5, 2), [{ kind: 'near', openingId: 'win' }]), };
    const safety = { prohibitions: [{ kind: 'notCloser', openingId: 'win' }] } as never;
    expect(prohibitionBreach(ctx, at(ctx, 5.0, 1.0), 'moved', safety, undefined, true)).toBe('notCloser:win');
    expect(prohibitionBreach(ctx, at(ctx, 5.5, 2.0), 'moved', safety, undefined, false)).toBeUndefined();
  });
});

describe('resolveOpeningSide (chat-time side of "pencerenin yanına")', () => {
  const sceneOf = (items: PlacedItem[]) => ({ room, items, products: PRODUCTS });
  it('a named side is kept; none: the free side nearest the item (ties right); a blocked side is skipped', () => {
    expect(resolveOpeningSide(sceneOf(lampAt(5.5, 2)), 'moved', 'win', 'left')).toBe('left');
    expect(resolveOpeningSide(sceneOf(lampAt(5.5, 2)), 'moved', 'win')).toBe('right');
    expect(resolveOpeningSide(sceneOf(lampAt(0.8, 1.5)), 'moved', 'win')).toBe('left');
    // a sofa takes the right side of the window: the lamp goes left although it stands on the right
    expect(resolveOpeningSide(sceneOf([...lampAt(5.5, 2), item('sofa', 'stool', 4.65, 0.2, 0)]), 'moved', 'win')).toBe('left');
    expect(resolveOpeningSide(sceneOf(lampAt(5.5, 2)), 'moved', 'ghost')).toBeUndefined();
  });
});

describe('closer / toward a window or door obey the same two rules (review fixes)', () => {
  it('displacement toward a door that ends in the walkway strip is unmet; a clear end is satisfied', () => {
    const ctx = ctxOf(lampAt(3.5, 3.9), [{ kind: 'displacement', direction: 'toward', frame: 'reference', openingId: 'door', distanceM: 1.0 }]);
    expect(status(ctx, at(ctx, 3.5, 4.9))).toBe('unmet');
    const clear = ctxOf(lampAt(3.5, 3.9), [{ kind: 'displacement', direction: 'toward', frame: 'reference', openingId: 'door', distanceM: 0.3 }]);
    expect(status(clear, at(clear, 3.5, 4.2))).toBe('satisfied');
    const vague = ctxOf(lampAt(3.5, 3.9), [{ kind: 'displacement', direction: 'toward', frame: 'reference', openingId: 'door', amount: 'little' }]);
    expect(status(vague, at(vague, 3.5, 4.9))).toBe('unmet');
  });
  it('closer / toward a window for a tall item is never in front of the span; away and farther are untouched', () => {
    const closer = ctxOf([item('moved', 'wardrobe', 3.6, 2.0, 0)], [{ kind: 'closer', openingId: 'win', amount: 'significant' }]);
    expect(status(closer, at(closer, 3.6, 0.31))).toBe('unmet');
    expect(status(closer, at(closer, 5.6, 0.31))).toBe('satisfied'); // closer, beside the span (x 4.6 to 6.6 clear of 2.9 to 4.3)
    const toward = ctxOf([item('moved', 'wardrobe', 3.6, 1.9, 0)], [{ kind: 'displacement', direction: 'toward', frame: 'reference', openingId: 'win', distanceM: 1.6 }]);
    expect(status(toward, at(toward, 3.6, 0.31))).toBe('unmet');
    const lowCloser = ctxOf([item('moved', 'stool', 3.6, 2.0, 0)], [{ kind: 'closer', openingId: 'win', amount: 'significant' }]);
    expect(status(lowCloser, at(lowCloser, 3.6, 0.31))).toBe('satisfied');
    const away = ctxOf([item('moved', 'wardrobe', 3.6, 0.31, 0)], [{ kind: 'farther', openingId: 'win', amount: 'little' }]);
    expect(status(away, at(away, 3.6, 0.9))).toBe('satisfied');
  });
  it('the sill tolerance: a 0.92 m armchair under the 0.9 m sill may stand in front, a 0.98 m one may not', () => {
    const near92 = ctxOf([item('moved', 'chair92', 5.5, 2, 0)], near('win'));
    expect(status(near92, at(near92, 3.6, 0.35))).toBe('satisfied');
    const near98 = ctxOf([item('moved', 'chair98', 5.5, 2, 0)], near('win'));
    expect(status(near98, at(near98, 3.6, 0.35))).toBe('unmet');
  });
});
