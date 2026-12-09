import { RoomDocumentSchema, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CanonicalDestinationSchema, DestinationSchema, makeDestinationSchema, itemReferences, type LayoutRelation, type CanonicalDestination } from '../relations';
import { adaptiveDestinationCandidates, adaptiveDestinationOffsets, destinationCandidates, destinationOffsets, evaluateDestination, type DestinationCandidate } from './intent';
import { PRODUCTS, item, room, scene } from './testKit';
import type { ObjectiveContext } from './types';

/**
 * FIX-01 Part 5: the canonical kinds `facing` / `beside` / `against_wall` / `rotate` on a plain rectangular room (6 x 5 m, wall 0 = north z = 0,
 * inward normal +z, an item with rotationY r faces (sin r, cos r)) and on one T-shaped plan. Every kind: satisfied, unmet, and a generated
 * candidate that satisfies it. The verdict must be the verdict of the item-level relation it reuses.
 */
const ctxOf = (items: PlacedItem[], destination: CanonicalDestination[], r = room(6, 5)): ObjectiveContext => ({
  room: r, products: PRODUCTS, baseline: scene(items), completeness: { required: new Set(['moved']), optional: new Map() },
  targetRelations: [{ item: 'moved', destination } as LayoutRelation], targetZones: [],
});
/** The scene after applying a candidate to the target (rotate about its own centre, then translate). */
const applied = (ctx: ObjectiveContext, c: DestinationCandidate): SceneDocument => ({
  ...ctx.baseline,
  items: ctx.baseline.items.map(i => i.id !== 'moved' ? i
    : { ...i, position: { ...i.position, x: i.position.x + c.offset[0], z: i.position.z + c.offset[1] }, rotationY: i.rotationY + (c.rotation ?? 0) }),
});
const status = (ctx: ObjectiveContext, s: SceneDocument) => evaluateDestination(ctx, s, 'moved').status;
const baselineStatus = (ctx: ObjectiveContext) => status(ctx, ctx.baseline);
const movedIn = (ctx: ObjectiveContext) => ctx.baseline.items.find(i => i.id === 'moved')!;
const withPose = (ctx: ObjectiveContext, x: number, z: number, rotationY: number): SceneDocument =>
  ({ ...ctx.baseline, items: ctx.baseline.items.map(i => i.id === 'moved' ? { ...i, position: { ...i.position, x, z }, rotationY } : i) });
const satisfying = (ctx: ObjectiveContext) => destinationCandidates(ctx, movedIn(ctx)).filter(c => status(ctx, applied(ctx, c)) === 'satisfied');

describe('schemas: the plan vocabulary is unchanged, the canonical one adds four kinds', () => {
  const ref = z.string().min(1);
  const kinds = (schema: unknown) => (schema as { options: { shape: { kind: { value: string } } }[] }).options.map(o => o.shape.kind.value);
  it('the default makeDestinationSchema / DestinationSchema keep exactly the six pre-existing kinds', () => {
    const six = ['closer', 'farther', 'near', 'distance', 'displacement', 'between'];
    expect(kinds(makeDestinationSchema(ref))).toEqual(six);
    expect(kinds(DestinationSchema)).toEqual(six);
    expect(DestinationSchema.safeParse({ kind: 'facing', referenceId: 'tv' }).success).toBe(false);
    expect(DestinationSchema.safeParse({ kind: 'rotate', deg: 90 }).success).toBe(false);
  });
  it('the canonical schema adds facing / beside / against_wall / rotate', () => {
    expect([...kinds(CanonicalDestinationSchema)].sort()).toEqual(['closer', 'farther', 'near', 'distance', 'displacement', 'between', 'facing', 'beside', 'against_wall', 'rotate', 'in_front_of', 'corner', 'opposite'].sort());
    for (const ok of [{ kind: 'facing', referenceId: 'tv' }, { kind: 'beside', referenceId: 'sofa', side: 'left' }, { kind: 'beside', referenceId: 'sofa', side: 'right', gapM: 0.2 },
      { kind: 'against_wall', wallIndex: 2 }, { kind: 'rotate', deg: 90 }, { kind: 'rotate', deg: -180 }, { kind: 'rotate', deg: 1 }, { kind: 'rotate', deg: -359.5 }])
      expect(CanonicalDestinationSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    for (const bad of [{ kind: 'beside', referenceId: 'sofa' }, { kind: 'beside', referenceId: 'sofa', side: 'front' }, { kind: 'against_wall' }, { kind: 'against_wall', wallIndex: -1 },
      { kind: 'rotate', deg: 0 }, { kind: 'rotate', deg: 0.5 }, { kind: 'rotate', deg: -0.99 }, { kind: 'rotate', deg: 360 }, { kind: 'rotate', deg: -360 }, { kind: 'rotate', deg: 361 }, { kind: 'rotate', deg: Number.NaN }, { kind: 'rotate', deg: Number.POSITIVE_INFINITY }, { kind: 'rotate' }, { kind: 'facing' }])
      expect(CanonicalDestinationSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
  it('itemReferences reads the reference of facing / beside and none from against_wall / rotate', () => {
    const refs = (d: CanonicalDestination) => itemReferences({ item: 'moved', destination: [d] } as LayoutRelation);
    expect(refs({ kind: 'facing', referenceId: 'tv' })).toEqual(['tv']);
    expect(refs({ kind: 'beside', referenceId: 'sofa', side: 'left' })).toEqual(['sofa']);
    expect(refs({ kind: 'against_wall', wallIndex: 1 })).toEqual([]);
    expect(refs({ kind: 'rotate', deg: 90 })).toEqual([]);
  });
});

describe('facing', () => {
  // The armchair at (2, 2) looks along +z; the shelf is due east, so facing it needs rotationY = +PI/2.
  const ctx = ctxOf([item('moved', 'armchair', 2, 2, 0), item('ref', 'shelf', 4.5, 2, 0)], [{ kind: 'facing', referenceId: 'ref' }]);
  it('is unmet at the start, satisfied when turned to the reference, unmet when turned away', () => {
    expect(baselineStatus(ctx)).toBe('unmet');
    expect(status(ctx, withPose(ctx, 2, 2, Math.PI / 2))).toBe('satisfied');
    expect(status(ctx, withPose(ctx, 2, 2, -Math.PI / 2))).toBe('unmet');
  });
  it('is unsupported without the reference item', () => {
    expect(evaluateDestination(ctxOf([item('moved', 'armchair', 2, 2, 0)], [{ kind: 'facing', referenceId: 'ghost' }]), ctx.baseline, 'moved').status).toBe('unsupported');
  });
  it('generates a rotation-only candidate that satisfies it and leaves the position alone', () => {
    const c = satisfying(ctx);
    expect(c.length).toBeGreaterThan(0);
    expect(c[0]!.offset).toEqual([0, 0]);
    expect(c[0]!.rotation).toBeCloseTo(Math.PI / 2, 6);
    expect(destinationOffsets(ctx, movedIn(ctx))).toEqual([]); // a turn-free consumer gets nothing
  });
  it('keeps the turn aimed at the NEW position when another clause moves the item', () => {
    const both = ctxOf([item('moved', 'armchair', 2, 2, 0), item('ref', 'shelf', 4.5, 2, 0), item('far', 'sofa', 2, 4.5, 0)],
      [{ kind: 'near', referenceId: 'far' }, { kind: 'facing', referenceId: 'ref' }]);
    const ok = satisfying(both);
    expect(ok.some(c => c.offset[1] > 0.1)).toBe(true); // moved toward the sofa AND faces the shelf from there
  });
});

describe('rotate', () => {
  const ctx = (deg: number, rotationY = 0.3) => ctxOf([item('moved', 'armchair', 2, 2, rotationY)], [{ kind: 'rotate', deg }]);
  it('is a RELATIVE turn: satisfied at start + deg (mod 360), unmet at the start and at the wrong turn', () => {
    const c = ctx(90);
    expect(baselineStatus(c)).toBe('unmet');
    expect(status(c, withPose(c, 2, 2, 0.3 + Math.PI / 2))).toBe('satisfied');
    expect(status(c, withPose(c, 2, 2, Math.PI / 2))).toBe('partial'); // the absolute angle is not what was asked (a 72 degree turn is a partial 90)
    expect(status(c, withPose(c, 2, 2, 0.3 - Math.PI / 2))).toBe('unmet');
    expect(status(ctx(-90), withPose(c, 2, 2, 0.3 - Math.PI / 2))).toBe('satisfied');
    expect(status(ctx(180), withPose(c, 2, 2, 0.3 + Math.PI + 4 * Math.PI))).toBe('satisfied'); // mod 360
  });
  it('is satisfied within one degree and not at two', () => {
    const c = ctx(90);
    expect(status(c, withPose(c, 2, 2, 0.3 + Math.PI / 2 + 0.9 * Math.PI / 180))).toBe('satisfied');
    expect(status(c, withPose(c, 2, 2, 0.3 + Math.PI / 2 + 2 * Math.PI / 180))).not.toBe('satisfied');
  });
  it.each([90, -90, 180])('generates the %i degree turn in place', deg => {
    const c = ctx(deg);
    const found = satisfying(c);
    expect(found.length).toBeGreaterThan(0);
    expect(found[0]!.offset).toEqual([0, 0]);
    expect(Math.cos(found[0]!.rotation!)).toBeCloseTo(Math.cos(deg * Math.PI / 180), 6);
    expect(Math.sin(found[0]!.rotation!)).toBeCloseTo(Math.sin(deg * Math.PI / 180), 6);
  });
  it('adds the turn to a translation requested by another clause', () => {
    const c = ctxOf([item('moved', 'armchair', 2, 2, 0), item('ref', 'shelf', 4.5, 2, 0)], [{ kind: 'closer', referenceId: 'ref' }, { kind: 'rotate', deg: 90 }]);
    const cands = destinationCandidates(c, movedIn(c));
    expect(cands.length).toBeGreaterThan(1);
    expect(cands.every(x => Math.abs((x.rotation ?? 0) - Math.PI / 2) < 1e-9)).toBe(true);
    expect(satisfying(c).length).toBeGreaterThan(0);
  });
});

describe('against_wall', () => {
  const sofaCtx = (wallIndex: number, x = 3, z = 2.5, r = 0) => ctxOf([item('moved', 'sofa', x, z, r)], [{ kind: 'against_wall', wallIndex }]);
  it('north wall: unmet in the room, satisfied flush with the back to the wall', () => {
    const c = sofaCtx(0);
    expect(baselineStatus(c)).toBe('unmet');
    expect(status(c, withPose(c, 3, 0.45 + 0.0005, 0))).toBe('satisfied');
    expect(status(c, withPose(c, 3, 0.45 + 0.0005, Math.PI))).toBe('unmet'); // back to the room
    expect(status(c, withPose(c, 3, 0.45 + 0.4, 0))).toBe('unmet'); // not flush
  });
  it('an unknown wall is unsupported; an item wider than the wall is infeasible', () => {
    expect(baselineStatus(sofaCtx(9))).toBe('unsupported');
    expect(baselineStatus(ctxOf([item('moved', 'wardrobe', 2, 2, 0)], [{ kind: 'against_wall', wallIndex: 0 }], room(2.0, 5)))).toBe('infeasible');
  });
  it.each([0, 1, 2, 3])('generates a position AND the rotation for wall %i', wallIndex => {
    const c = sofaCtx(wallIndex);
    const found = satisfying(c);
    expect(found.length).toBeGreaterThan(0);
    const wall = [[0, 1], [-1, 0], [0, -1], [1, 0]][wallIndex]!; // inward normals of walls 0..3 of the rectangle
    const rot = found[0]!.rotation!;
    expect(Math.sin(rot)).toBeCloseTo(wall[0]!, 6);
    expect(Math.cos(rot)).toBeCloseTo(wall[1]!, 6);
    expect(Math.hypot(...found[0]!.offset)).toBeGreaterThan(0.1);
  });
  it('an adaptive pass slides along the wall and still turns', () => {
    const c = sofaCtx(1);
    const all = [...adaptiveDestinationCandidates(c, movedIn(c), () => true)];
    expect(all.length).toBeGreaterThanOrEqual(4);
    expect(all.every(x => x.rotation !== undefined)).toBe(true);
    expect(all.filter(x => status(c, applied(c, x)) === 'satisfied').length).toBe(all.length);
    expect([...adaptiveDestinationOffsets(c, movedIn(c), () => true)]).toEqual([]); // the turn-free wrapper yields none
  });
  it('T-shaped plan: the stem wall (x = 4, z 2..5) takes the sofa with the right turn', () => {
    const t = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
      floorPolygon: [[0, 0], [6, 0], [6, 2], [4, 2], [4, 5], [2, 5], [2, 2], [0, 2]],
    });
    const c = ctxOf([item('moved', 'sofa', 3, 3.5, 0)], [{ kind: 'against_wall', wallIndex: 3 }], t);
    expect(baselineStatus(c)).toBe('unmet');
    const found = satisfying(c);
    expect(found.length).toBeGreaterThan(0);
    const end = applied(c, found[0]!).items.find(i => i.id === 'moved')!;
    expect(end.position.x).toBeCloseTo(4 - 0.45, 2);
    expect(end.position.z).toBeGreaterThanOrEqual(3 - 1e-6);
    expect(Math.sin(end.rotationY)).toBeCloseTo(-1, 6);
  });
});

describe('beside', () => {
  const sofa = item('ref', 'sofa', 3, 2.5, 0);
  const ctxSide = (side: 'left' | 'right', gapM?: number) =>
    ctxOf([item('moved', 'ns', 1, 4, 0), sofa], [{ kind: 'beside', referenceId: 'ref', side, ...(gapM !== undefined ? { gapM } : {}) }]);
  it('right of a sofa that looks along +z is world +x (Relation.beside convention); left is -x', () => {
    const r = ctxSide('right');
    // width 2.0 / 0.48, default gap 0.15; the back-line offset is (0.9 - 0.4) / 2 along -z.
    const x = 3 + (2.0 + 0.48) / 2 + 0.15, z = 2.5 - (0.9 - 0.4) / 2;
    expect(baselineStatus(r)).toBe('unmet');
    expect(status(r, withPose(r, x, z, 0))).toBe('satisfied');
    expect(status(r, withPose(r, 6 - x, z, 0))).toBe('unmet'); // the other side
    expect(status(ctxSide('left'), withPose(r, 6 - x, z, 0))).toBe('satisfied');
    expect(status(ctxSide('right', 0.3), withPose(r, x, z, 0))).toBe('unmet'); // a different gap
    expect(status(ctxSide('right', 0.3), withPose(r, x + 0.15, z, 0))).toBe('satisfied');
  });
  it.each(['left', 'right'] as const)('generates a satisfying candidate for side %s', side => {
    const c = ctxSide(side);
    const found = satisfying(c);
    expect(found.length).toBeGreaterThan(0);
    const end = applied(c, found[0]!).items.find(i => i.id === 'moved')!;
    expect(side === 'right' ? end.position.x > 3 : end.position.x < 3).toBe(true);
  });
  it('offers the item turned like the reference when it stands turned differently', () => {
    const c = ctxOf([item('moved', 'ns', 1, 4, Math.PI), sofa], [{ kind: 'beside', referenceId: 'ref', side: 'right' }]);
    const cands = destinationCandidates(c, movedIn(c));
    expect(cands.some(x => x.rotation === undefined)).toBe(true);
    expect(cands.some(x => Math.abs(Math.abs(x.rotation!) - Math.PI) < 1e-9)).toBe(true);
  });
});

describe('the new kinds reuse the item-level evaluators (one rule, not two)', () => {
  /** A clause and the matching relation field must give the same verdict on a grid of poses. */
  const poses: [number, number, number][] = [[3, 2.5, 0], [3, 0.4505, 0], [3, 0.5, 0.05], [3, 0.9, 0], [0.4505 + 0.0, 2, Math.PI / 2], [5.5, 2, -Math.PI / 2], [1, 1, 1], [2, 2, 2.4],
    // SATISFYING poses of the 0.4-deep `ns` (so the grid cannot agree only by being unmet everywhere): flush to the north wall, and beside the sofa.
    [3, 0.2005, 0], [1, 0.2005, 0.01], [4.39, 2.25, 0], [1.61, 2.25, 0]];
  const verdictOf = (rel: Partial<LayoutRelation>, p: [number, number, number], items: PlacedItem[]) => {
    const ctx: ObjectiveContext = { room: room(6, 5), products: PRODUCTS, baseline: scene(items), completeness: { required: new Set(['moved']), optional: new Map() },
      targetRelations: [{ item: 'moved', ...rel } as LayoutRelation], targetZones: [] };
    return evaluateDestination(ctx, withPose(ctx, ...p), 'moved').status;
  };
  const items = [item('moved', 'ns', 1, 4, 0), item('ref', 'sofa', 3, 2.5, 0)];
  it('the grid really contains satisfied verdicts of the field path (not a vacuous agreement)', () => {
    // The relation FIELDS (`against` / `beside`) are the pre-refactor verdict path; the clause must reproduce their positives, not only their negatives.
    expect(verdictOf({ against: { wallIndex: 0 } }, [3, 0.2005, 0], items)).toBe('satisfied');
    expect(verdictOf({ destination: [{ kind: 'against_wall', wallIndex: 0 }] }, [3, 0.2005, 0], items)).toBe('satisfied');
    expect(verdictOf({ beside: { itemId: 'ref', side: 'right', gapM: 0.15 } }, [4.39, 2.25, 0], items)).toBe('satisfied');
    expect(verdictOf({ destination: [{ kind: 'beside', referenceId: 'ref', side: 'right' }] }, [4.39, 2.25, 0], items)).toBe('satisfied');
    expect(verdictOf({ destination: [{ kind: 'beside', referenceId: 'ref', side: 'left' }] }, [1.61, 2.25, 0], items)).toBe('satisfied');
  });
  it('against_wall == against', () => { for (const p of poses) for (const w of [0, 1, 2, 3]) expect(verdictOf({ destination: [{ kind: 'against_wall', wallIndex: w }] }, p, items)).toBe(verdictOf({ against: { wallIndex: w } }, p, items)); });
  it('facing == facing', () => { for (const p of poses) expect(verdictOf({ destination: [{ kind: 'facing', referenceId: 'ref' }] }, p, items)).toBe(verdictOf({ facing: 'ref' }, p, items)); });
  it('beside == beside', () => {
    const beside = poses.concat([[4.4, 2.3, 0], [1.6, 2.3, 0], [4.4, 2.3, 1]]);
    for (const p of beside) for (const side of ['left', 'right'] as const)
      expect(verdictOf({ destination: [{ kind: 'beside', referenceId: 'ref', side }] }, p, items)).toBe(verdictOf({ beside: { itemId: 'ref', side, gapM: 0.15 } }, p, items));
  });
});
