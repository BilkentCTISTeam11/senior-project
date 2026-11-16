import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, emptyScene, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { capturedAxisMask } from './detectedPlacement';
import {
  candidateOrientation,
  frontVeto,
  matchYawClass,
  matchYawContext,
  matchYawContexts,
  matcherDims,
  placedSize,
  resolveMatchYaw,
  sameYaw,
  type CandidateOrientation,
  type MatchYawContext,
} from './matchYaw';

/** The CCW rectangle [[0,0],[5,0],[5,4],[0,4]]: wall 0 runs along z = 0 with inward normal +z, so yaw 0 means +Z points into the room. */
const POLY: [number, number][] = [[0, 0], [5, 0], [5, 4], [0, 4]];

interface RawBox {
  id: string;
  category: string;
  width: number;
  depth: number;
  height: number;
  x: number;
  z: number;
  yaw: number;
  source?: 'ROOMPLAN' | 'DETECTOR' | 'MANUAL';
  anchor?: 'FLOOR' | 'WALL' | 'CEILING';
}
const box = (id: string, category: string, width: number, depth: number, x: number, z: number, yaw = 0, extra: Partial<RawBox> = {}): RawBox => ({
  id, category, width, depth, height: 0.9, x, z, yaw, ...extra,
});
function roomOf(boxes: RawBox[], extra: Record<string, unknown> = {}): RoomDocument {
  return RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CAPTURE',
    originClass: 'A',
    floorPolygon: POLY,
    ceilingHeight: 2.7,
    capturedObjects: boxes.map((b) => ({
      id: b.id, category: b.category, width: b.width, depth: b.depth, height: b.height,
      position: { x: b.x, y: 0, z: b.z }, rotationY: b.yaw,
      ...(b.source ? { source: b.source } : {}), ...(b.anchor ? { anchor: b.anchor } : {}),
    })),
    ...extra,
  });
}
const sceneOf = (patch: Partial<SceneDocument> = {}): SceneDocument => ({ ...emptyScene('room'), ...patch });
const ctxOf = (boxes: RawBox[], id: string, scene: SceneDocument = sceneOf(), extra: Record<string, unknown> = {}): MatchYawContext => {
  const ctx = matchYawContext(roomOf(boxes, extra), scene, id);
  if (!ctx) throw new Error('no context');
  return ctx;
};
const product = (slug: string, width: number, depth: number, height = 0.9, extra: Record<string, unknown> = {}) => ({
  id: `p-${slug}`, anchorType: 'FLOOR' as const, categorySlug: slug, width, depth, height, ...extra,
});
const DEG = Math.PI / 180;

describe('matchYawContext', () => {
  it('is undefined for a missing or hidden box', () => {
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: POLY, ceilingHeight: 2.7,
      capturedObjects: [{ id: 'h', category: 'seating.sofa', width: 1, depth: 1, height: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: false }],
    });
    expect(matchYawContext(room, sceneOf(), 'h')).toBeUndefined();
    expect(matchYawContext(room, sceneOf(), 'nope')).toBeUndefined();
  });
  it('applies the design move to the pose and reports its yaw as the user turn', () => {
    const boxes = [box('a', 'seating.sofa', 2, 0.9, 2.5, 0.45)];
    const scene = sceneOf({ capturedEdits: [{ capturedId: 'a', move: { dx: 0.5, dz: 0.1, dRotationY: 0.3 } }] });
    const ctx = ctxOf(boxes, 'a', scene);
    expect(ctx.userTurn).toBeCloseTo(0.3, 9);
    expect(ctx.box.rotationY).toBeCloseTo(0.3, 9);
    expect(ctx.box.position.x).toBeCloseTo(3.0, 9);
  });
});

describe('resolveMatchYaw (spec 7.1)', () => {
  it('T1: a sofa with its back on the wall keeps its yaw', () => {
    const y = resolveMatchYaw(ctxOf([box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45, 0)], 's'), product('kanepe', 2, 0.9), 'direct');
    expect(y).toMatchObject({ turn: 0, confidence: 'high', reason: 'BACK_TO_WALL', cls: 'SEAT' });
  });
  it('T2: a sofa with its front on the wall and its back free is turned 180', () => {
    const y = resolveMatchYaw(ctxOf([box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45, Math.PI)], 's'), product('kanepe', 2, 0.9), 'direct');
    expect(y).toMatchObject({ turn: 180, confidence: 'medium', reason: 'FRONT_TO_WALL' });
    expect(sameYaw(y.rotationY, 0)).toBe(true);
  });
  it('T3: a chair facing a wall is never turned', () => {
    const y = resolveMatchYaw(ctxOf([box('c', 'seating.chair', 0.45, 0.52, 2.5, 0.26, Math.PI)], 'c'), product('sandalye', 0.45, 0.52), 'direct');
    expect(y).toMatchObject({ turn: 0, confidence: 'low', reason: 'NO_EVIDENCE' });
  });
  it('T4: a front-less product the geometry says is sideways is turned 90 (fallback)', () => {
    const y = resolveMatchYaw(ctxOf([box('t', 'tables.coffee', 1.2, 0.6, 2.5, 2.0)], 't'), product('sehpa', 0.6, 1.2), 'unknown');
    expect(y).toMatchObject({ turn: 90, reason: 'FOOTPRINT_SWAP', confidence: 'high' });
    expect(y.rotationY).toBeCloseTo(Math.PI / 2, 9);
  });
  it('T5: a product close to the box is not turned', () => {
    const y = resolveMatchYaw(ctxOf([box('t', 'tables.coffee', 1.2, 0.6, 2.5, 2.0)], 't'), product('sehpa', 1.15, 0.62), 'unknown');
    expect(y).toMatchObject({ turn: 0, reason: 'FOOTPRINT_DIRECT' });
  });
  it('T6: the swap needs a 3 cm margin', () => {
    const y = resolveMatchYaw(ctxOf([box('t', 'tables.coffee', 0.6, 0.58, 2.5, 2.0)], 't'), product('sehpa', 0.58, 0.6), 'unknown');
    expect(y.turn).toBe(0);
  });
  it('T7: a fronted product is never swapped, whatever the matcher scored', () => {
    const y = resolveMatchYaw(ctxOf([box('f', 'appliances.refrigerator', 0.6, 0.7, 4.0, 0.35, 0)], 'f'), product('buzdolabi', 0.7, 0.6, 1.8), 'swapped');
    expect(y).toMatchObject({ turn: 0, confidence: 'high', reason: 'BACK_TO_WALL', cls: 'FRONTED' });
  });
  it('T8: a dining chair facing its table is high confidence', () => {
    const boxes = [box('c', 'seating.chair', 0.45, 0.5, 2.5, 1.5, 0), box('t', 'tables.dining', 1.2, 0.8, 2.5, 2.2)];
    expect(resolveMatchYaw(ctxOf(boxes, 'c'), product('sandalye', 0.45, 0.5), 'direct')).toMatchObject({ turn: 0, confidence: 'high', reason: 'SEAT_FACES_PARTNER' });
  });
  it('T9: a chair with its back to the table is never turned, only low', () => {
    const boxes = [box('c', 'seating.chair', 0.45, 0.5, 2.5, 1.5, Math.PI), box('t', 'tables.dining', 1.2, 0.8, 2.5, 2.2)];
    expect(resolveMatchYaw(ctxOf(boxes, 'c'), product('sandalye', 0.45, 0.5), 'direct')).toMatchObject({ turn: 0, confidence: 'low', reason: 'SEAT_FACES_PARTNER' });
  });
  it('T10: an armchair with the TV unit in its front half is high (the unit is on its left)', () => {
    const boxes = [box('a', 'seating.armchair', 0.8, 0.8, 1.0, 2.0, 0), box('tv', 'storage.tv_unit', 1.6, 0.4, 3.0, 3.75)];
    expect(resolveMatchYaw(ctxOf(boxes, 'a'), product('berjer', 0.8, 0.8), 'direct')).toMatchObject({ turn: 0, confidence: 'high', reason: 'SEAT_FACES_PARTNER' });
  });
  it('T11: a user pose wins for a fronted product', () => {
    const scene = sceneOf({ capturedEdits: [{ capturedId: 's', move: { dx: 0, dz: 0, dRotationY: 0.3 } }] });
    const y = resolveMatchYaw(ctxOf([box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45, Math.PI)], 's', scene), product('kanepe', 2, 0.9), 'direct');
    expect(y).toMatchObject({ turn: 0, confidence: 'high', reason: 'USER_POSE' });
    expect(y.rotationY).toBeCloseTo(normalised(Math.PI + 0.3), 9);
  });
  it('T12: a detector box away from every wall carries no facing', () => {
    const y = resolveMatchYaw(ctxOf([box('w', 'utilities.water_dispenser', 0.3, 0.3, 2.5, 2.0, 0, { source: 'DETECTOR' })], 'w'), product('su-sebili', 0.3, 0.3, 1.0), 'direct');
    expect(y).toMatchObject({ turn: 0, confidence: 'low', reason: 'NO_FACING' });
  });
  it('T13: a wall item is snapped by the placement, nothing to decide', () => {
    const y = resolveMatchYaw(ctxOf([box('m', 'decor.mirror', 0.8, 0.05, 2.5, 0.05, 0, { anchor: 'WALL' })], 'm'), product('ayna', 0.8, 0.05, 1), 'direct');
    expect(y).toMatchObject({ turn: 0, reason: 'WALL_SNAP', cls: 'WALL' });
  });
  it('T14: the back-to-wall test has a 0.30 m gap and a 10 degree alignment limit', () => {
    const at = (z: number, yaw = 0) => resolveMatchYaw(ctxOf([box('s', 'seating.sofa', 2, 0.9, 2.5, z, yaw)], 's'), product('kanepe', 2, 0.9), 'direct').reason;
    expect(at(0.45 + 0.29)).toBe('BACK_TO_WALL');
    expect(at(0.45 + 0.31)).toBe('NO_EVIDENCE');
    // The back midpoint of a rotated box moves; keep it 5 cm off the wall at its centre line (inside the gap) and vary the angle.
    const tilted = (deg: number) => resolveMatchYaw(ctxOf([box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45 + 0.05, deg * DEG)], 's'), product('kanepe', 2, 0.9), 'direct').reason;
    expect(tilted(9)).toBe('BACK_TO_WALL');
    expect(tilted(11)).not.toBe('BACK_TO_WALL');
  });
  it('T15: a structure face behind the back counts as a wall (R2 before R3)', () => {
    const structure = { id: 's1', kind: 'WALL', shape: 'RECT', x: 2.5, z: 1.2, width: 3, depth: 0.2, rotationY: 0 };
    const y = resolveMatchYaw(ctxOf([box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45, Math.PI)], 's', sceneOf(), { structures: [structure] }), product('kanepe', 2, 0.9), 'direct');
    expect(y).toMatchObject({ turn: 0, reason: 'BACK_TO_WALL' });
  });
  it('T16: a rectangular chandelier the matcher scored sideways is turned 90', () => {
    const y = resolveMatchYaw(ctxOf([box('l', 'lighting.chandelier', 0.9, 0.3, 2.5, 2.0, 0)], 'l'), product('avize-sarkit', 0.3, 0.9, 0.5), 'swapped');
    expect(y).toMatchObject({ turn: 90, reason: 'FOOTPRINT_SWAP', cls: 'FRONTLESS' });
  });
  it('T17: the result is normalised to (-pi, pi]', () => {
    const y = resolveMatchYaw(ctxOf([box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45, 3.0)], 's'), product('kanepe', 2, 0.9), 'direct');
    expect(y.turn).toBe(180);
    expect(y.rotationY).toBeGreaterThan(-Math.PI);
    expect(y.rotationY).toBeLessThanOrEqual(Math.PI);
    expect(y.rotationY).toBeCloseTo(3.0 - Math.PI, 9);
  });
  it('T18: a corner cabinet (back on one wall, side on another) is R2 and stable under a 1 mm jitter', () => {
    const at = (j: number) => resolveMatchYaw(ctxOf([box('c', 'storage.cabinet', 0.6, 0.6, 0.3 + j, 0.3 + j, 0)], 'c'), product('dolap', 0.6, 0.6, 1.8), 'direct');
    for (const j of [0, 0.001, -0.001]) expect(at(j)).toMatchObject({ turn: 0, reason: 'BACK_TO_WALL' });
  });
  it('T26: a ceiling-anchored range hood keeps the worker rule (wall key: never front-less, never turned 90)', () => {
    const c = ctxOf([box('h', 'appliances.range_hood', 0.9, 0.5, 2.5, 0.25, 0, { anchor: 'CEILING' })], 'h');
    const p = product('davlumbaz', 0.5, 0.9, 0.5);
    expect(matchYawClass(c.box, p)).toBe('FRONTED');
    expect(resolveMatchYaw(c, p, 'swapped').turn).not.toBe(90);
  });
  it('T28: a user turn of a front-less box does not stop the footprint swap', () => {
    const scene = sceneOf({ capturedEdits: [{ capturedId: 't', move: { dx: 0, dz: 0, dRotationY: 0.2 } }] });
    const y = resolveMatchYaw(ctxOf([box('t', 'tables.coffee', 1.2, 0.6, 2.5, 2.0)], 't', scene), product('sehpa', 0.6, 1.2), 'swapped');
    expect(y).toMatchObject({ turn: 90, reason: 'FOOTPRINT_SWAP' });
    expect(y.rotationY).toBeCloseTo(0.2 + Math.PI / 2, 9);
  });
  it('T29: a detector chair with no facing is low whatever the table position (R5 before R4)', () => {
    for (const tz of [1.4, 2.6]) {
      const boxes = [box('c', 'seating.chair', 0.45, 0.5, 2.5, 2.0, 0, { source: 'DETECTOR' }), box('t', 'tables.dining', 1.2, 0.8, 2.5, tz)];
      expect(resolveMatchYaw(ctxOf(boxes, 'c'), product('sandalye', 0.45, 0.5), 'direct')).toMatchObject({ turn: 0, confidence: 'low', reason: 'NO_FACING' });
    }
    // A manual mark takes the same path.
    expect(resolveMatchYaw(ctxOf([box('c', 'seating.chair', 0.45, 0.5, 2.5, 2.0, 0, { source: 'MANUAL' })], 'c'), product('sandalye', 0.45, 0.5), 'direct').reason).toBe('NO_FACING');
  });
  it('T30: wall 1 (x = 5) uses the wall facing yaw atan2(n.x, n.z)', () => {
    const good = resolveMatchYaw(ctxOf([box('f', 'appliances.refrigerator', 0.6, 0.7, 4.65, 2.0, -Math.PI / 2)], 'f'), product('buzdolabi', 0.6, 0.7, 1.8), 'direct');
    expect(good).toMatchObject({ turn: 0, reason: 'BACK_TO_WALL' });
    const flipped = resolveMatchYaw(ctxOf([box('f', 'appliances.refrigerator', 0.6, 0.7, 4.65, 2.0, Math.PI / 2)], 'f'), product('buzdolabi', 0.6, 0.7, 1.8), 'direct');
    expect(flipped).toMatchObject({ turn: 180, reason: 'FRONT_TO_WALL' });
    expect(sameYaw(flipped.rotationY, -Math.PI / 2)).toBe(true);
  });
  it('T31: scan boxes may poke 10 cm into a wall', () => {
    const at = (z: number) => resolveMatchYaw(ctxOf([box('s', 'seating.sofa', 2, 0.9, 2.5, z, 0)], 's'), product('kanepe', 2, 0.9), 'direct').reason;
    expect(at(0.37)).toBe('BACK_TO_WALL'); // 8 cm into the wall
    expect(at(0.33)).not.toBe('BACK_TO_WALL'); // 12 cm into the wall
  });
  it('T32: a wall behind an L-corner fails the projection test', () => {
    const l: [number, number][] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 5], [0, 5]];
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: l, ceilingHeight: 2.7,
      capturedObjects: [{ id: 'c', category: 'storage.cabinet', width: 0.6, depth: 0.6, height: 1.8, position: { x: 1.5, y: 0, z: 1.5 }, rotationY: Math.PI }],
    });
    // The back (z = 1.8) is 0.2 m from the extension of the segment (6,2)-(3,2), projected 3 m outside it.
    const y = resolveMatchYaw(matchYawContext(room, sceneOf(), 'c')!, product('dolap', 0.6, 0.6, 1.8), 'direct');
    expect(y.reason).not.toBe('BACK_TO_WALL');
  });
  it('T33: the same yaw before and after a partner was replaced by a MATCH item', () => {
    const boxes = [box('c', 'seating.chair', 0.45, 0.5, 2.5, 1.5, 0), box('t', 'tables.dining', 1.2, 0.8, 2.5, 2.2)];
    const before = resolveMatchYaw(ctxOf(boxes, 'c'), product('sandalye', 0.45, 0.5), 'direct');
    const item = { id: 'i1', productId: 'pt', assetVersion: 1, variantId: null, position: { x: 2.5, y: 0, z: 2.2 }, rotationY: 0, anchor: 'FLOOR' as const, origin: 'MATCH' as const };
    const replaced = sceneOf({ items: [item], capturedEdits: [{ capturedId: 't', replacedByItemId: 'i1' }] });
    const after = resolveMatchYaw(ctxOf(boxes, 'c', replaced), product('sandalye', 0.45, 0.5), 'direct');
    expect(after).toEqual(before);
    expect(after.confidence).toBe('high');
  });
  it('T34: yaw equality is modulo 2 pi', () => {
    expect(sameYaw(-Math.PI, Math.PI)).toBe(true);
    expect(sameYaw(0.1, 0.1 + 2 * Math.PI)).toBe(true);
    expect(sameYaw(0, 0.01)).toBe(false);
  });
  it('classes: front-less beats seating (puf), a rug is front-less by kind, an unknown slug is fronted', () => {
    const c = ctxOf([box('p', 'seating.armchair', 0.8, 0.8, 2.5, 2.0, 0)], 'p');
    expect(matchYawClass(c.box, product('puf', 0.5, 0.5, 0.4))).toBe('FRONTLESS');
    expect(matchYawClass(c.box, product('kilim', 2, 1.2, 0.02))).toBe('FRONTLESS');
    expect(matchYawClass(c.box, product('mystery', 1, 0.5, 0.6))).toBe('FRONTED');
    expect(matchYawClass(c.box, product('berjer', 0.8, 0.8, 0.9))).toBe('SEAT');
  });
});

const normalised = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

describe('front-less slugs (review L1, owner decision)', () => {
  it('stools, floor lamps, vases / objects and baskets have no front; a chair still has one', () => {
    const c = ctxOf([box('x', 'seating.chair', 0.4, 0.4, 2.5, 2.0)], 'x');
    for (const slug of ['tabure', 'lambader', 'vazo-obje', 'kutu-sepet', 'puf', 'bitki', 'sehpa']) expect(matchYawClass(c.box, product(slug, 0.4, 0.4, 0.5)), slug).toBe('FRONTLESS');
    expect(matchYawClass(c.box, product('sandalye', 0.4, 0.4, 0.9))).toBe('SEAT');
  });
});

describe('matcherDims, candidateOrientation, placedSize, frontVeto (spec 4.1, 4.4)', () => {
  const withBounds = (bw: number | null, bh: number | null, bd: number | null) => ({
    width: 0.6, height: 0.7, depth: 0.7, asset: { glbUrl: 'x.glb', boundsWidth: bw, boundsHeight: bh, boundsDepth: bd },
  });
  it('T24: declared dims unless the bounds disagree by more than 5 %', () => {
    expect(matcherDims(withBounds(0.61, 0.69, 0.69))).toEqual({ width: 0.6, height: 0.7, depth: 0.7 });
    expect(matcherDims(withBounds(0.5, 0.7, 0.7))).toEqual({ width: 0.5, height: 0.7, depth: 0.7 });
    expect(matcherDims({ width: 0.6, height: 0.7, depth: 0.7 })).toEqual({ width: 0.6, height: 0.7, depth: 0.7 });
    // A bound that is missing keeps the declared size (the worker's boundsAgree).
    expect(matcherDims(withBounds(0.5, null, 0.7))).toEqual({ width: 0.6, height: 0.7, depth: 0.7 });
    // A fallback asset (no model) is ignored like geometricSize does.
    expect(matcherDims({ ...withBounds(0.5, 0.7, 0.7), asset: { glbUrl: null, boundsWidth: 0.5, boundsHeight: 0.7, boundsDepth: 0.7 } })).toEqual({ width: 0.6, height: 0.7, depth: 0.7 });
  });
  it('T25: unknown when neither orientation matches within 1.5 mm, or both do', () => {
    const p = { width: 0.7, height: 0.9, depth: 0.6 };
    const b = { width: 0.6, depth: 0.7 };
    expect(candidateOrientation(b, { w: 0, d: 0 }, p)).toBe('swapped');
    expect(candidateOrientation(b, { w: 10, d: -10 }, p)).toBe('direct');
    expect(candidateOrientation(b, { w: 2, d: 0 }, p)).toBe('unknown');
    expect(candidateOrientation({ width: 0.6, depth: 0.6 }, { w: 0, d: 0 }, { width: 0.6, height: 0.9, depth: 0.6 })).toBe('unknown');
  });
  it('T19: a swapped fridge that does not fit direct is vetoed, and its row shows the direct delta', () => {
    const b = { width: 0.6, depth: 0.7, height: 1.8 };
    const p = { width: 0.7, height: 1.8, depth: 0.6 };
    const o = candidateOrientation(b, { w: 0, d: 0 }, p);
    expect(o).toBe('swapped');
    expect(frontVeto({ tier: 'AUTO', autoBasis: 'size' }, 'FRONTED', o, b, p)).toBe(true);
    expect(placedSize('FRONTED', o, b, { sizeDeltaCm: { w: 0, d: 0, h: 0 }, fits: true }, p)).toEqual({ sizeDeltaCm: { w: 10, d: -10, h: 0 }, fits: false });
  });
  it('T20: the same entry for a front-less product is not vetoed (it is turned)', () => {
    const b = { width: 1.2, depth: 0.6, height: 0.4 };
    const p = { width: 0.6, height: 0.4, depth: 1.2 };
    expect(frontVeto({ tier: 'AUTO', autoBasis: 'size' }, 'FRONTLESS', 'swapped', b, p)).toBe(false);
    const y = resolveMatchYaw(ctxOf([box('t', 'tables.coffee', 1.2, 0.6, 2.5, 2.0)], 't'), product('sehpa', 0.6, 1.2, 0.4), 'swapped');
    expect(y.turn).toBe(90);
  });
  it('T21: a near-square swap that passes the exact bar direct is not vetoed', () => {
    const b = { width: 0.6, depth: 0.62, height: 1.8 };
    const p = { width: 0.62, height: 1.8, depth: 0.6 };
    expect(candidateOrientation(b, { w: 0, d: 0 }, p)).toBe('swapped');
    expect(frontVeto({ tier: 'AUTO', autoBasis: 'size' }, 'FRONTED', 'swapped', b, p)).toBe(false);
  });
  it('T22: autoLoose uses the fits bar', () => {
    const entry = { tier: 'AUTO', autoBasis: 'size' as const, autoLoose: true as const };
    expect(frontVeto(entry, 'FRONTED', 'swapped', { width: 0.6, depth: 0.7, height: 1.8 }, { width: 0.7, height: 1.8, depth: 0.6 })).toBe(true);
    expect(frontVeto(entry, 'FRONTED', 'swapped', { width: 0.6, depth: 0.66, height: 1.8 }, { width: 0.66, height: 1.8, depth: 0.6 })).toBe(false);
  });
  it('T23: photo basis is not vetoed in S1', () => {
    const b = { width: 0.6, depth: 0.7, height: 1.8 };
    const p = { width: 0.7, height: 1.8, depth: 0.6 };
    expect(frontVeto({ tier: 'AUTO', autoBasis: 'photo' }, 'FRONTED', 'swapped', b, p)).toBe(false);
    expect(frontVeto({ tier: 'CHOOSE', autoBasis: 'size' }, 'FRONTED', 'swapped', b, p)).toBe(false);
    expect(frontVeto({ tier: 'AUTO', autoBasis: 'size' }, 'FRONTED', 'direct', b, p)).toBe(false);
    expect(frontVeto({ tier: 'AUTO', autoBasis: 'size' }, 'FRONTED', 'unknown', b, p)).toBe(false);
    expect(frontVeto({ tier: 'AUTO', autoBasis: 'size' }, 'SEAT', 'swapped', b, p)).toBe(true);
  });
  it('placedSize keeps the worker numbers for front-less, direct, unknown and wall candidates', () => {
    const b = { width: 1.2, depth: 0.6, height: 0.4 };
    const p = { width: 0.6, height: 0.4, depth: 1.2 };
    const cand = { sizeDeltaCm: { w: -60, d: 60, h: 0 }, fits: false };
    expect(placedSize('FRONTLESS', 'swapped', b, cand, p)).toEqual(cand);
    expect(placedSize('FRONTED', 'direct', b, cand, p)).toEqual(cand);
    expect(placedSize('FRONTED', 'unknown', b, cand, p)).toEqual(cand);
    expect(placedSize('WALL', 'swapped', b, cand, p)).toEqual(cand);
    // A fronted swapped candidate whose direct size does not fit says so.
    const direct = placedSize('SEAT', 'swapped', b, { sizeDeltaCm: { w: 0, d: 0, h: 0 }, fits: true }, p);
    expect(direct.sizeDeltaCm).toEqual({ w: -60, d: 60, h: 0 });
    expect(direct.fits).toBe(false);
  });
});

describe('every result is a pure function of its inputs', () => {
  it('does not mutate the context', () => {
    const c = ctxOf([box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45, Math.PI)], 's');
    const snapshot = JSON.stringify(c);
    resolveMatchYaw(c, product('kanepe', 2, 0.9), 'direct');
    expect(JSON.stringify(c)).toBe(snapshot);
  });
  it('orientation only matters for front-less products', () => {
    const c = ctxOf([box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45, 0)], 's');
    const os: CandidateOrientation[] = ['direct', 'swapped', 'unknown'];
    const results = os.map((o) => resolveMatchYaw(c, product('kanepe', 2, 0.9), o));
    expect(results[0]).toEqual(results[1]);
    expect(results[1]).toEqual(results[2]);
  });
});

// M9-7b review A1: an unmeasured axis (a detector box's default depth, a clamped size) is never compared, never evidence for a w/d swap and never locates a face.
describe('axis mask (M9-7b review A1)', () => {
  const NO_DEPTH = [true, true, false] as const;
  const NO_W_NO_D = [false, true, false] as const;
  it('R3 does not turn a box whose depth was not measured (the front face is a guess): low, no evidence, turn 0', () => {
    // The T2 sofa: front face on wall 0, back free. With the depth measured it is turned 180; with a default depth it must not be.
    const boxes = [box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45, Math.PI, { source: 'DETECTOR' })];
    expect(resolveMatchYaw(ctxOf(boxes, 's'), product('kanepe', 2, 0.9), 'direct')).toMatchObject({ turn: 180, reason: 'FRONT_TO_WALL' });
    expect(resolveMatchYaw(ctxOf(boxes, 's'), product('kanepe', 2, 0.9), 'direct', NO_DEPTH)).toMatchObject({ turn: 0, confidence: 'low', reason: 'NO_EVIDENCE' });
  });
  it('R2 does not claim "back to wall, high" from a default depth either; a seat falls through to its partner (R4)', () => {
    const boxes = [box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45, 0, { source: 'DETECTOR' })];
    expect(resolveMatchYaw(ctxOf(boxes, 's'), product('kanepe', 2, 0.9), 'direct')).toMatchObject({ reason: 'BACK_TO_WALL', confidence: 'high' });
    expect(resolveMatchYaw(ctxOf(boxes, 's'), product('kanepe', 2, 0.9), 'direct', NO_DEPTH)).toMatchObject({ turn: 0, reason: 'NO_EVIDENCE', confidence: 'low' });
    const withTv = [...boxes, box('tv', 'storage.tv_unit', 1.6, 0.4, 2.5, 3.5)];
    expect(resolveMatchYaw(ctxOf(withTv, 's'), product('kanepe', 2, 0.9), 'direct', NO_DEPTH)).toMatchObject({ turn: 0, reason: 'SEAT_FACES_PARTNER', confidence: 'high' });
  });
  it('a front-less box with no measured depth keeps the worker\'s orientation (it chose on the measured width) and the geometric fallback ignores the depth', () => {
    const c = ctxOf([box('t', 'tables.coffee', 0.6, 1.2, 2.5, 2.0, 0, { source: 'DETECTOR' })], 't');
    expect(resolveMatchYaw(c, product('sehpa', 1.2, 0.6, 0.4), 'swapped', NO_DEPTH)).toMatchObject({ turn: 90, reason: 'FOOTPRINT_SWAP' });
    // Fallback: product 0.6 x 0.3 against a box 0.6 wide with a default depth of 1.2. Both axes: eD 0.9, eS 0.6 -> swapped (0.03 margin). Width only: 0 vs 0.3 -> direct.
    expect(resolveMatchYaw(c, product('sehpa', 0.6, 0.3, 0.4), 'unknown')).toMatchObject({ turn: 90 });
    expect(resolveMatchYaw(c, product('sehpa', 0.6, 0.3, 0.4), 'unknown', NO_DEPTH)).toMatchObject({ turn: 0, reason: 'FOOTPRINT_DIRECT' });
    // Nothing measured to swap on: never turned.
    expect(resolveMatchYaw(c, product('sehpa', 1.2, 0.6, 0.4), 'unknown', NO_W_NO_D)).toMatchObject({ turn: 0 });
  });
  it('candidateOrientation does not compare an unmeasured axis (a catalogue edit of the depth is no evidence)', () => {
    const p = { width: 0.7, height: 0.9, depth: 0.55 }; // the depth changed from 0.6 since the run
    const b = { width: 0.6, depth: 0.7 };
    expect(candidateOrientation(b, { w: 0, d: 0 }, p)).toBe('unknown');
    expect(candidateOrientation(b, { w: 0, d: 0 }, p, NO_DEPTH)).toBe('unknown'); // width 0.6 + 0 = neither 0.7 nor 0.55
    expect(candidateOrientation(b, { w: 10, d: -15 }, p, NO_DEPTH)).toBe('direct'); // width 0.7 = the product's width; the depth 0.55 is not looked at
    expect(candidateOrientation(b, { w: -5, d: 0 }, p, NO_DEPTH)).toBe('swapped'); // width 0.55 = the product's depth
    expect(candidateOrientation(b, { w: 10, d: -15 }, { ...p, depth: 0.7 }, NO_DEPTH)).toBe('unknown'); // square product
  });
  it('placedSize: `fits` ignores the unmeasured depth, the delta keeps all three axes', () => {
    const b = { width: 0.6, depth: 0.5, height: 1.8 }; // 0.5 = a default depth
    const p = { width: 0.62, height: 1.8, depth: 0.9 }; // 0.4 m deeper than the default
    const cand = { sizeDeltaCm: { w: 0, d: 0, h: 0 }, fits: true };
    expect(placedSize('FRONTED', 'swapped', b, cand, p)).toMatchObject({ sizeDeltaCm: { w: 2, d: 40, h: 0 }, fits: false });
    expect(placedSize('FRONTED', 'swapped', b, cand, p, NO_DEPTH)).toMatchObject({ sizeDeltaCm: { w: 2, d: 40, h: 0 }, fits: true });
  });
  it('frontVeto: no veto for a fronted box with an unmeasured width or depth; with them measured it still vetoes', () => {
    const entry = { tier: 'AUTO', autoBasis: 'size' as const, autoLoose: true as const };
    const b = { width: 0.6, depth: 0.7, height: 1.8 };
    const p = { width: 0.9, height: 1.8, depth: 0.6 };
    expect(frontVeto(entry, 'FRONTED', 'swapped', b, p)).toBe(true);
    expect(frontVeto(entry, 'FRONTED', 'swapped', b, p, [true, true, true])).toBe(true);
    expect(frontVeto(entry, 'FRONTED', 'swapped', b, p, NO_DEPTH)).toBe(false);
    expect(frontVeto(entry, 'SEAT', 'swapped', b, p, [false, true, true])).toBe(false);
  });
  it('capturedAxisMask: detector boxes only; depth out for an upright key, height for a flat one, clamps out, a corrected box none', () => {
    const room = (o: Record<string, unknown>) => RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: POLY, ceilingHeight: 2.7,
      capturedObjects: [{ id: 'x', width: 0.6, depth: 0.5, height: 0.9, position: { x: 1, y: 0, z: 1 }, rotationY: 0, ...o }],
    }).capturedObjects[0]!;
    expect(capturedAxisMask(room({ category: 'seating.sofa', source: 'ROOMPLAN' }), 2.7)).toBeUndefined();
    expect(capturedAxisMask(room({ category: 'decor.plant', source: 'DETECTOR' }), 2.7)).toEqual([true, true, false]);
    expect(capturedAxisMask(room({ category: 'textiles.rug', source: 'DETECTOR' }), 2.7)).toEqual([true, false, true]);
    expect(capturedAxisMask(room({ category: 'decor.plant', source: 'DETECTOR', userCorrected: true }), 2.7)).toBeUndefined();
    // An air conditioner at the 0.5 m width bound was clamped.
    expect(capturedAxisMask(room({ category: 'climate.air_conditioner', source: 'DETECTOR', anchor: 'WALL', width: 0.5, height: 0.35, depth: 0.25 }), 2.7)?.[0]).toBe(false);
  });
});

// Review C4 (LOW): the rectangle's other walls. Wall 2 (z = 4) faces -z, so its facing yaw is +-pi (the +-pi wrap); wall 3 (x = 0) faces +x (yaw +pi/2).
describe('walls 2 and 3 (review C4)', () => {
  const fridgeP = product('buzdolabi', 0.7, 0.6, 1.8);
  const fridgeAt = (x: number, z: number, yaw: number) => ctxOf([box('f', 'appliances.refrigerator', 0.6, 0.7, x, z, yaw, { source: 'ROOMPLAN' })], 'f');
  it('wall 2 (z = 4): the back on the wall is R2 at yaw pi and at yaw -pi (the wrap); the front on the wall is R3 and turns to +-pi', () => {
    for (const yaw of [Math.PI, -Math.PI]) {
      expect(resolveMatchYaw(fridgeAt(2.5, 3.65, yaw), fridgeP, 'direct'), `yaw ${yaw}`).toMatchObject({ turn: 0, confidence: 'high', reason: 'BACK_TO_WALL' });
    }
    // Facing the wall (yaw 0): front face on z = 4, back free at z = 3.30.
    const flipped = resolveMatchYaw(fridgeAt(2.5, 3.65, 0), fridgeP, 'direct');
    expect(flipped).toMatchObject({ turn: 180, confidence: 'medium', reason: 'FRONT_TO_WALL' });
    expect(sameYaw(flipped.rotationY, Math.PI)).toBe(true);
    expect(Math.abs(flipped.rotationY)).toBeCloseTo(Math.PI, 9);
  });
  it('wall 3 (x = 0): the back on the wall at yaw +pi/2 is R2; the front on it (yaw -pi/2) is R3 and turns to +pi/2', () => {
    expect(resolveMatchYaw(fridgeAt(0.35, 2, Math.PI / 2), fridgeP, 'direct')).toMatchObject({ turn: 0, confidence: 'high', reason: 'BACK_TO_WALL' });
    const flipped = resolveMatchYaw(fridgeAt(0.35, 2, -Math.PI / 2), fridgeP, 'direct');
    expect(flipped).toMatchObject({ turn: 180, reason: 'FRONT_TO_WALL' });
    expect(flipped.rotationY).toBeCloseTo(Math.PI / 2, 9);
  });
  it('a wrong-facing box in the middle of the room is not mistaken for a wall box', () => {
    expect(resolveMatchYaw(fridgeAt(2.5, 2, Math.PI), fridgeP, 'direct')).toMatchObject({ turn: 0, confidence: 'low', reason: 'NO_EVIDENCE' });
  });
});

// Review C5 (LOW): one batch of contexts per sheet render instead of one per row or entry.
describe('matchYawContexts (review C5)', () => {
  const boxes = [
    box('s', 'seating.sofa', 2, 0.9, 2.5, 0.45, 0, { source: 'ROOMPLAN' }),
    box('c', 'seating.chair', 0.45, 0.5, 2.5, 1.5, 0),
    box('t', 'tables.dining', 1.2, 0.8, 2.5, 2.2, 0, { source: 'ROOMPLAN' }),
    box('f', 'appliances.refrigerator', 0.6, 0.7, 4.65, 2, -Math.PI / 2, { source: 'ROOMPLAN' }),
  ];
  const room = roomOf(boxes, { structures: [{ id: 'st', kind: 'COLUMN', x: 1, z: 1, width: 0.4, depth: 0.4, height: 2.7, rotationY: 0 }] });
  const scene = sceneOf({ capturedEdits: [{ capturedId: 'c', move: { dx: 0.1, dz: 0, dRotationY: 0.3 } }, { capturedId: 't', replacedByItemId: 'item-1' }] });
  it('gives, for every id, exactly what matchYawContext gives (walls, structure faces, moves, neighbours in room order)', () => {
    const batch = matchYawContexts(room, scene);
    for (const b of boxes) expect(batch(b.id), b.id).toEqual(matchYawContext(room, scene, b.id));
    expect(batch('nope')).toBeUndefined();
  });
  it('builds a context once and hands the same object back; the walls are shared by every context', () => {
    const batch = matchYawContexts(room, scene);
    expect(batch('s')).toBe(batch('s'));
    expect(batch('s')!.walls).toBe(batch('c')!.walls);
    expect(batch('s')!.neighbours.map((n) => n.id)).toEqual(['c', 't', 'f']);
  });
  it('a hidden box has no context and is not a neighbour', () => {
    const r = RoomDocumentSchema.parse({ ...roomOf(boxes), capturedObjects: roomOf(boxes).capturedObjects.map((o) => (o.id === 't' ? { ...o, visible: false } : o)) });
    const batch = matchYawContexts(r, sceneOf());
    expect(batch('t')).toBeUndefined();
    expect(batch('c')!.neighbours.map((n) => n.id)).toEqual(['s', 'f']);
  });
});

// M9-7b S2: `captureQuality.facing` replaces the yaw-0 heuristic at the `boxCarriesNoFacing` seam.
describe('captureQuality.facing at the NO_FACING seam (M9-7b S2)', () => {
  const quality = (facing: 'WALL' | 'VIEW' | 'NONE') => ({ v: 1, score: 0.9, n: 9, size: { w: 'MEASURED', h: 'MEASURED', d: 'DEFAULT' }, facing });
  const detChair = (facing?: 'WALL' | 'VIEW' | 'NONE', yaw = 0, x = 2.5, z = 2.0) => {
    const room = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: POLY, ceilingHeight: 2.7,
      capturedObjects: [{ id: 'c', category: 'seating.chair', source: 'DETECTOR', anchor: 'FLOOR', width: 0.45, depth: 0.5, height: 0.9, position: { x, y: 0, z }, rotationY: yaw, ...(facing ? { captureQuality: quality(facing) } : {}) }],
    });
    return matchYawContext(room, sceneOf(), 'c')!;
  };
  it('NONE is no facing even at a non-zero yaw; WALL and VIEW are a facing even at yaw 0 far from every wall; absent keeps the old inference', () => {
    expect(resolveMatchYaw(detChair('NONE', 1.2), product('sandalye', 0.45, 0.5), 'direct')).toMatchObject({ reason: 'NO_FACING', confidence: 'low' });
    for (const facing of ['WALL', 'VIEW'] as const) expect(resolveMatchYaw(detChair(facing), product('sandalye', 0.45, 0.5), 'direct').reason, facing).not.toBe('NO_FACING');
    expect(resolveMatchYaw(detChair(), product('sandalye', 0.45, 0.5), 'direct')).toMatchObject({ reason: 'NO_FACING' }); // yaw 0, away from walls: the inference
    expect(resolveMatchYaw(detChair(undefined, 1.2), product('sandalye', 0.45, 0.5), 'direct').reason).not.toBe('NO_FACING'); // a real yaw
  });
  it('a RoomPlan box never reads the field (the yaw is the scan\'s)', () => {
    const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: POLY, ceilingHeight: 2.7, capturedObjects: [{ id: 'c', category: 'seating.chair', source: 'ROOMPLAN', width: 0.45, depth: 0.5, height: 0.9, position: { x: 2.5, y: 0, z: 2 }, rotationY: 1.2, captureQuality: quality('NONE') }] });
    expect(matchYawContext(room, sceneOf(), 'c')!.box).not.toHaveProperty('facing');
  });
});
