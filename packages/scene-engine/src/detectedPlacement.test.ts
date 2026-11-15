import { describe, expect, it } from 'vitest';
import type { CapturedObject, RoomDocument, RoomOpening } from '@keyif/scene-schema';
import {
  DETECTED_CURTAIN_OVERHANG,
  DETECTED_HINTS_VERSION,
  DETECTED_REASON_ORDER,
  capturedAxisMask,
  detectedCurtainQuestions,
  detectedOpeningRuns,
  detectedPlacementHints,
  detectorAxisMask,
  levelFromShares,
} from './detectedPlacement';

/**
 * Synthetic numeric fixtures only. Room: a 6 x 5 m rectangle, ceiling 2.6 m. Wall 0 runs along +x at z = 0 and faces +z (yaw 0); wall 1 runs
 * along +z at x = 6 and faces -x (yaw -pi/2); wall 2 at z = 5 faces -z (yaw pi); wall 3 at x = 0 faces +x (yaw pi/2).
 */
const CEILING = 2.6;
function room(overrides: Partial<RoomDocument> = {}): RoomDocument {
  return {
    schemaVersion: 1, source: 'CAPTURE', originClass: 'C', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: CEILING,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...overrides,
  } as RoomDocument;
}
function obj(id: string, category: string, size: [number, number, number], at: [number, number, number], extra: Partial<CapturedObject> = {}): CapturedObject {
  return {
    id, category, source: 'DETECTOR', width: size[0], height: size[1], depth: size[2], position: { x: at[0], y: at[1], z: at[2] },
    rotationY: 0, visible: true, userCorrected: false, ...extra,
  } as CapturedObject;
}
/** A box on wall 0 (z = 0): its centre sits half a depth into the room, facing +z. */
const onWall0 = (id: string, category: string, w: number, h: number, d: number, along: number, bottom: number, extra: Partial<CapturedObject> = {}) =>
  obj(id, category, [w, h, d], [along, bottom, d / 2], { anchor: 'WALL', rotationY: 0, ...extra });
const curtain = (id: string, w: number, along: number, bottom = 0, h = 2.4) => onWall0(id, 'textiles.curtain', w, h, 0.15, along, bottom);
const opening = (id: string, type: RoomOpening['type'], offset: number, width: number, wallIndex = 0): RoomOpening =>
  ({ id, wallIndex, type, width, height: 1.2, sillHeight: 0.9, offset, swing: 'NONE' }) as RoomOpening;
const plantAt = (id: string, x: number, z: number, extra: Partial<CapturedObject> = {}) =>
  obj(id, 'decor.plant', [0.5, 1, 0.5], [x, 0, z], { anchor: 'FLOOR', ...extra });
const podium = (x: number, z: number, width: number, depth: number, elevation = 0.35) => ({ id: `pod-${x}-${z}`, x, z, width, depth, elevation });
const reasonsOf = (r: RoomDocument, id: string) => detectedPlacementHints(r).get(id)?.reasons;

describe('detectedPlacementHints: who is hinted', () => {
  it('hints only visible, uncorrected DETECTOR objects', () => {
    const r = room({
      capturedObjects: [
        plantAt('d-ok', 3, 2.5), plantAt('d-hidden', 1, 1, { visible: false }), plantAt('d-corrected', 2, 1, { userCorrected: true }),
        plantAt('rp', 4, 2, { source: 'ROOMPLAN' }), plantAt('man', 5, 2, { source: 'MANUAL' }), plantAt('legacy', 5, 4, { source: undefined }),
      ],
    });
    expect([...detectedPlacementHints(r).keys()]).toEqual(['d-ok']);
  });

  it('gives an untroubled object an OK hint with no reasons', () => {
    const hint = detectedPlacementHints(room({ capturedObjects: [plantAt('p', 3, 2.5)] })).get('p');
    expect(hint).toEqual({ hintQuality: 'OK', reasons: [] });
  });

  it('skips SURFACE items (the surface lane is not in scope)', () => {
    const r = room({ capturedObjects: [obj('s', 'decor', [0.2, 0.2, 0.2], [3, 0.7, 2], { anchor: 'SURFACE' })] });
    expect(detectedPlacementHints(r).size).toBe(0);
  });

  it('keeps LOW exactly when there are reasons, and orders reasons by DETECTED_REASON_ORDER', () => {
    const r = room({
      openings: [],
      capturedObjects: [curtain('c-frag', 0.4, 2, 0.8, 0.9), curtain('c-whole', 1.6, 4), plantAt('p', 3, 2.5)],
    });
    const hints = detectedPlacementHints(r);
    for (const hint of hints.values()) {
      expect(hint.hintQuality === 'LOW').toBe(hint.reasons.length > 0);
      expect(hint.reasons).toEqual(DETECTED_REASON_ORDER.filter((reason) => hint.reasons.includes(reason)));
    }
    expect(hints.get('c-frag')!.reasons).toEqual(['FRAGMENT', 'NO_OPENING', 'CLAMPED_W']);
  });
});

describe('rule 1: the level of a floor item', () => {
  it('a plant fully on a 0.35 m podium stands on it, and stays a box (LOW, LIFTED_TO_LEVEL)', () => {
    const r = room({ raisedAreas: [podium(2, 1, 3, 2)], capturedObjects: [plantAt('p', 3.5, 2)] });
    const hint = detectedPlacementHints(r).get('p')!;
    expect(hint.level).toEqual({ levelId: 'pod-2-1', y: 0.35 });
    expect(hint.reasons).toEqual(['LIFTED_TO_LEVEL']);
    expect(hint.hintQuality).toBe('LOW');
  });

  it('models the ray bias: a podium plant saved H/(H - e) too far from the camera stays on the podium by area share', () => {
    // Camera at z = 0.75, true plant centre at z = 2.75; H = 1.4 m, e = 0.35 m: the saved centre lies 2 * H / (H - e) from the camera.
    const saved = (trueZ: number, e: number) => 0.75 + (trueZ - 0.75) * (1.4 / (1.4 - e));
    const savedZ = saved(2.75, 0.35);
    expect(savedZ).toBeCloseTo(3.4167, 3);
    // The biased footprint spans z 3.167 to 3.667. Podium ends at 3.6567 (98 %), 3.5 (67 %), 3.3 (27 %).
    const roomEndingAt = (end: number) => room({ raisedAreas: [podium(3, 2, 1.5, end - 2)], capturedObjects: [plantAt('p', 3.75, savedZ)] });
    expect(detectedPlacementHints(roomEndingAt(savedZ + 0.25 - 0.01)).get('p')).toMatchObject({ reasons: ['LIFTED_TO_LEVEL'], level: { y: 0.35 } });
    expect(reasonsOf(roomEndingAt(3.5), 'p')).toEqual(['LIFTED_TO_LEVEL']);
    // 27 % on the podium and the centre off it: the room floor, no level, no reason.
    expect(detectedPlacementHints(roomEndingAt(3.3)).get('p')).toEqual({ hintQuality: 'OK', reasons: [] });
  });

  it('a plant straddling a level edge (half on, centre on the edge) is LOW (STRADDLES_LEVEL) and gets no level', () => {
    const r = room({ raisedAreas: [podium(2, 1, 3, 2)], capturedObjects: [plantAt('p', 5, 2)] });
    const hint = detectedPlacementHints(r).get('p')!;
    expect(hint.reasons).toEqual(['STRADDLES_LEVEL']);
    expect(hint.level).toBeUndefined();
  });

  it('area-share boundaries: 0.8 on one level, centre-on with 0.6, and the 0.2 floor rule', () => {
    // A 1 m x 1 m plant at x 3..4: a podium from x = 0 to `edge` covers (edge - 3) of it, its centre (3.5) is on the podium when edge >= 3.5.
    const share = (edge: number) => detectedPlacementHints(room({
      raisedAreas: [podium(0, 0, edge, 5)], capturedObjects: [plantAt('p', 3.5, 2.5, { width: 1, depth: 1 })],
    })).get('p')!.reasons;
    expect(share(3.8)).toEqual(['LIFTED_TO_LEVEL']);
    expect(share(3.79)).toEqual(['LIFTED_TO_LEVEL']); // centre on the podium with 0.79 >= 0.6
    expect(share(3.6)).toEqual(['LIFTED_TO_LEVEL']);
    expect(share(3.59)).toEqual(['STRADDLES_LEVEL']); // centre on it with 0.59
    expect(share(3.4)).toEqual([]); // centre off it, floor share 0.6
    expect(share(3.2)).toEqual([]);
  });

  it('levelFromShares: 0.79 / 0.8, centre 0.59 / 0.6, raised 0.19 / 0.2', () => {
    const lv = (id: string | null, y: number, share: number) => ({ levelId: id, y, share });
    const pick = (shares: ReturnType<typeof lv>[], centre: string | null) => levelFromShares({ shares, centre: { levelId: centre, y: centre ? 0.3 : 0 } });
    // 0.8 on one level wins whatever the centre says.
    expect(pick([lv(null, 0, 0.2), lv('a', 0.3, 0.8)], null)).toMatchObject({ fit: 'one', levelId: 'a' });
    expect(pick([lv(null, 0, 0.21), lv('a', 0.3, 0.79)], null)).toMatchObject({ fit: 'straddle' });
    // Centre on a level with 0.6.
    expect(pick([lv(null, 0, 0.4), lv('a', 0.3, 0.6)], 'a')).toMatchObject({ fit: 'one', levelId: 'a' });
    expect(pick([lv(null, 0, 0.41), lv('a', 0.3, 0.59)], 'a')).toMatchObject({ fit: 'straddle' });
    // No raised level holds 0.2: the room floor; a raised level holding 0.2 (and nothing decisive) straddles.
    expect(pick([lv(null, 0, 0.58), lv('a', 0.3, 0.19), lv('b', 0.2, 0.19), lv('c', 0.1, 0.04)], 'b')).toMatchObject({ fit: 'one', levelId: null });
    expect(pick([lv(null, 0, 0.59), lv('a', 0.3, 0.2), lv('b', 0.2, 0.19), lv('c', 0.1, 0.02)], 'b')).toMatchObject({ fit: 'straddle' });
  });

  it('a plant on the room floor of a room with a raised area gets no level and no reason', () => {
    const r = room({ raisedAreas: [podium(2, 1, 1, 1)], capturedObjects: [plantAt('p', 5, 4)] });
    expect(detectedPlacementHints(r).get('p')).toEqual({ hintQuality: 'OK', reasons: [] });
  });

  it('a flat room has no level at all, and wall and ceiling items are never levelled', () => {
    const r = room({ capturedObjects: [plantAt('p', 3, 2.5), onWall0('w', 'decor.wall_art', 0.6, 0.5, 0.05, 3, 1.2)] });
    for (const hint of detectedPlacementHints(r).values()) expect(hint.level).toBeUndefined();
    const raised = room({ raisedAreas: [podium(0, 0, 6, 5)], capturedObjects: [onWall0('w', 'decor.wall_art', 0.6, 0.5, 0.05, 3, 1.2)] });
    expect(detectedPlacementHints(raised).get('w')!.level).toBeUndefined();
  });

  it('accepts a prebuilt level index', async () => {
    const { createLevelIndex } = await import('./floorPlacement');
    const r = room({ raisedAreas: [podium(2, 1, 3, 2)], capturedObjects: [plantAt('p', 3.5, 2)] });
    expect(detectedPlacementHints(r, { index: createLevelIndex(r) }).get('p')).toEqual(detectedPlacementHints(r).get('p'));
  });
});

describe('rule 2: the wall end', () => {
  it('reports the wall and the centre along it', () => {
    const r = room({ capturedObjects: [onWall0('a', 'decor.wall_art', 0.6, 0.5, 0.05, 2.5, 1.2)] });
    expect(detectedPlacementHints(r).get('a')!.along).toEqual({ wallIndex: 0, clamped: 2.5 });
  });

  it('clamps a box that spills past a wall end to [w/2, L - w/2]; it fits, so it is not LOW', () => {
    const r = room({ capturedObjects: [onWall0('a', 'decor.mirror', 1, 1.2, 0.05, 5.8, 0.8), onWall0('b', 'decor.mirror', 1, 1.2, 0.05, 0.1, 0.8)] });
    const hints = detectedPlacementHints(r);
    expect(hints.get('a')!.along).toEqual({ wallIndex: 0, clamped: 5.5 });
    expect(hints.get('b')!.along).toEqual({ wallIndex: 0, clamped: 0.5 });
    expect(hints.get('a')!.reasons).toEqual([]);
  });

  it('leaves a box wider than its wall as it is and marks it PAST_WALL_END', () => {
    const r = room({ capturedObjects: [onWall0('a', 'textiles.curtain', 6.4, 2.4, 0.15, 3.1, 0)] });
    const hint = detectedPlacementHints(r).get('a')!;
    expect(hint.along).toEqual({ wallIndex: 0, clamped: 3.1 });
    expect(hint.reasons).toContain('PAST_WALL_END');
    expect(hint.hintQuality).toBe('LOW');
  });

  it('finds the wall by the back face, on every wall', () => {
    // Wall 1 (x = 6) faces -x: a box at x = 6 - d/2 with yaw -pi/2.
    const onWall1 = obj('w1', 'decor.wall_art', [0.6, 0.5, 0.05], [6 - 0.025, 1.2, 2], { anchor: 'WALL', rotationY: -Math.PI / 2 });
    const hint = detectedPlacementHints(room({ capturedObjects: [onWall1] })).get('w1')!;
    expect(hint.along).toEqual({ wallIndex: 1, clamped: 2 });
  });

  it('gives no wall to a box further than 0.3 m from every wall', () => {
    const r = room({ capturedObjects: [obj('far', 'decor.wall_art', [0.6, 0.5, 0.05], [3, 1.2, 2.5], { anchor: 'WALL' })] });
    expect(detectedPlacementHints(r).get('far')!.along).toBeUndefined();
  });
});

describe('rule 3: curtains and openings', () => {
  it('two fragments of different sizes on one window bind to it, are not LOW, and make one run of window + 2 x overhang', () => {
    const r = room({
      openings: [opening('win', 'WINDOW', 2, 1.6)],
      capturedObjects: [curtain('frag', 0.4, 2.3, 0.9, 0.8), curtain('panel', 0.9, 3.1)],
    });
    const hints = detectedPlacementHints(r);
    for (const id of ['frag', 'panel']) {
      expect(hints.get(id)!.opening).toEqual({ wallIndex: 0, openingId: 'win', from: 2, to: 3.6 });
      expect(hints.get(id)!.reasons).toEqual([]);
      expect(hints.get(id)!.hintQuality).toBe('OK');
    }
    const [run, ...rest] = detectedOpeningRuns(r, hints);
    expect(rest).toEqual([]);
    expect(run).toMatchObject({ openingId: 'win', wallIndex: 0, leaderId: 'panel', memberIds: ['frag', 'panel'], centreAlong: 2.8, h: 2.4, d: 0.15 });
    expect(run!.width).toBeCloseTo(1.6 + 2 * DETECTED_CURTAIN_OVERHANG, 6);
    // The run is centred on the opening (not on the members) and sits half its depth into the room.
    expect(run!.x).toBeCloseTo(2.8, 6);
    expect(run!.z).toBeCloseTo(0.075, 6);
    expect(run!.rotationY).toBeCloseTo(0, 9);
  });

  it('a single bound curtain is a run of one; a 2.6 m window gives a 2.9 m run that nothing splits', () => {
    const r = room({ openings: [opening('big', 'WINDOW', 1.5, 2.6)], capturedObjects: [curtain('c', 1.2, 2.8)] });
    const hints = detectedPlacementHints(r);
    const runs = detectedOpeningRuns(r, hints);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ leaderId: 'c', memberIds: ['c'] });
    expect(runs[0]!.width).toBeCloseTo(2.9, 6);
    expect(runs[0]!.width).toBeGreaterThan(2.8);
  });

  it('the run is at least as wide as its members when they exceed the opening', () => {
    const r = room({ openings: [opening('win', 'WINDOW', 2, 1)], capturedObjects: [curtain('l', 1.5, 1.45), curtain('r', 1.5, 3.55)] });
    const [run] = detectedOpeningRuns(r, detectedPlacementHints(r));
    expect(run!.width).toBeCloseTo(3.6, 6);
    expect(run!.centreAlong).toBe(2.5);
  });

  it('a curtain 0.4 m beside a window still binds, 0.5 m does not', () => {
    const rBound = room({ openings: [opening('win', 'WINDOW', 2, 1)], capturedObjects: [curtain('c', 0.6, 3.7)] });
    expect(detectedPlacementHints(rBound).get('c')!.opening?.openingId).toBe('win');
    const rFar = room({ openings: [opening('win', 'WINDOW', 2, 1)], capturedObjects: [curtain('c', 0.6, 3.8)] });
    expect(detectedPlacementHints(rFar).get('c')!.reasons).toEqual(['NO_OPENING']);
  });

  it('binds a curtain to a door or an opening too, and ignores openings on other walls', () => {
    const r = room({
      openings: [opening('door', 'DOOR', 2, 1), opening('other-wall', 'WINDOW', 2, 2, 2)],
      capturedObjects: [curtain('c', 1, 2.5)],
    });
    expect(detectedPlacementHints(r).get('c')!.opening?.openingId).toBe('door');
    const open = room({ openings: [opening('arch', 'OPENING', 2, 1)], capturedObjects: [curtain('c', 1, 2.5)] });
    expect(detectedPlacementHints(open).get('c')!.opening?.openingId).toBe('arch');
  });

  it('picks the larger overlap when two openings qualify, then window before door, then id', () => {
    const r = room({
      openings: [opening('left', 'WINDOW', 0.5, 1), opening('right', 'WINDOW', 2, 1)],
      capturedObjects: [curtain('c', 1.2, 2.4)],
    });
    expect(detectedPlacementHints(r).get('c')!.opening?.openingId).toBe('right');
    const tie = room({ openings: [opening('b', 'DOOR', 2, 1), opening('a', 'WINDOW', 2, 1), opening('c', 'WINDOW', 2, 1)], capturedObjects: [curtain('x', 1, 2.5)] });
    expect(detectedPlacementHints(tie).get('x')!.opening?.openingId).toBe('a');
  });

  it('a whole curtain with no opening keeps its width and is NO_OPENING (LOW); an unbound fragment is FRAGMENT + NO_OPENING', () => {
    const r = room({ capturedObjects: [curtain('whole', 1.4, 3), curtain('frag', 0.9, 5, 0.9, 1.0)] });
    const hints = detectedPlacementHints(r);
    expect(hints.get('whole')!.reasons).toEqual(['NO_OPENING']);
    expect(hints.get('whole')!.opening).toBeUndefined();
    expect(hints.get('frag')!.reasons).toEqual(['FRAGMENT', 'NO_OPENING']);
    expect(hints.get('frag')!.hintQuality).toBe('LOW');
  });

  it('a curtain resting on the floor with a short height is not a fragment', () => {
    expect(reasonsOf(room({ capturedObjects: [curtain('c', 1, 3, 0, 1.2)] }), 'c')).toEqual(['NO_OPENING']);
  });

  it('opening runs skip excluded objects (R3 and friends run first in the worker) and objects without an opening hint', () => {
    const r = room({ openings: [opening('win', 'WINDOW', 2, 1.6)], capturedObjects: [curtain('a', 0.9, 2.5), curtain('b', 0.9, 3.2), curtain('free', 1, 5)] });
    const hints = detectedPlacementHints(r);
    const [run] = detectedOpeningRuns(r, hints, { exclude: new Set(['a']) });
    expect(run!.memberIds).toEqual(['b']);
    expect(detectedOpeningRuns(r, hints, { exclude: new Set(['a', 'b']) })).toEqual([]);
  });

  it('an unbound curtain keeps the width it was saved with (no hint field overrides it)', () => {
    const hint = detectedPlacementHints(room({ capturedObjects: [curtain('c', 1.4, 3)] })).get('c')!;
    expect(Object.keys(hint).sort()).toEqual(['along', 'hintQuality', 'reasons']);
  });
});

describe('rule 4: duplicates (R5)', () => {
  const chandelier = (id: string, x: number, z: number, size = 0.6, drop = 0.6) =>
    obj(id, 'lighting.chandelier', [size, drop, size], [x, CEILING - drop, z], { anchor: 'CEILING' });

  it('two chandeliers 0.2 m apart are one item: the larger is kept, the other is its twin', () => {
    const r = room({ capturedObjects: [chandelier('big', 3, 2.5, 0.8, 0.7), chandelier('small', 3.2, 2.5, 0.5, 0.5)] });
    const hints = detectedPlacementHints(r);
    expect(hints.get('big')!.duplicateOf).toBeUndefined();
    expect(hints.get('big')!.reasons).toEqual([]);
    expect(hints.get('small')).toMatchObject({ duplicateOf: 'big', reasons: ['DUPLICATE'], hintQuality: 'LOW' });
  });

  it('equal boxes: the lower id is kept', () => {
    const r = room({ capturedObjects: [chandelier('b', 3.1, 2.5), chandelier('a', 3, 2.5)] });
    expect(detectedPlacementHints(r).get('b')!.duplicateOf).toBe('a');
  });

  it('a pendant pair 0.3 m apart over a table is not a duplicate', () => {
    const pendant = (id: string, x: number) => obj(id, 'lighting.pendant', [0.35, 0.5, 0.35], [x, CEILING - 0.5, 2.5], { anchor: 'CEILING' });
    const r = room({ capturedObjects: [pendant('p1', 3), pendant('p2', 3.3)] });
    for (const hint of detectedPlacementHints(r).values()) expect(hint.duplicateOf).toBeUndefined();
  });

  it('two plants that are related but overlap under half are not duplicates; one inside the other is', () => {
    const apart = room({ capturedObjects: [plantAt('a', 3, 2.5), plantAt('b', 3.4, 2.5)] });
    expect(detectedPlacementHints(apart).get('b')!.duplicateOf).toBeUndefined();
    // Same size, 0.2 m apart: the smaller (equal, higher id) centre is inside and the overlap is 60 %.
    const close = room({ capturedObjects: [plantAt('a', 3, 2.5), plantAt('b', 3.2, 2.5)] });
    expect(detectedPlacementHints(close).get('b')!.duplicateOf).toBe('a');
  });

  it('a small plant whose centre is inside a big one but overlaps it under half is not a duplicate (the overlap test, not the distance)', () => {
    const big = plantAt('big', 3, 2.5, { width: 1, depth: 1 });
    const small = plantAt('small', 3.45, 2.95);
    expect(detectedPlacementHints(room({ capturedObjects: [big, small] })).get('small')!.duplicateOf).toBeUndefined();
    const deeper = plantAt('small', 3.3, 2.7);
    expect(detectedPlacementHints(room({ capturedObjects: [big, deeper] })).get('small')!.duplicateOf).toBe('big');
  });

  it('a gallery wall of frames and a run of curtains are never duplicates (WALL anchors)', () => {
    const frame = (id: string, along: number) => onWall0(id, 'decor.wall_art', 0.3, 0.3, 0.05, along, 1.4);
    const r = room({ capturedObjects: [frame('f1', 2), frame('f2', 2.1), frame('f3', 2.2), curtain('c1', 1, 4), curtain('c2', 1.05, 4.05)] });
    for (const hint of detectedPlacementHints(r).values()) expect(hint.duplicateOf).toBeUndefined();
  });

  it('objects of different keys, different anchors or different levels (> 0.5 m) are not duplicates', () => {
    const r = room({
      capturedObjects: [
        chandelier('ch', 3, 2.5),
        obj('fan', 'climate.ceiling_fan', [0.6, 0.3, 0.6], [3, CEILING - 0.3, 2.5], { anchor: 'CEILING' }),
        obj('hung', 'lighting.chandelier', [0.6, 0.6, 0.6], [3, 0.2, 2.5], { anchor: 'FLOOR' }),
      ],
    });
    expect(detectedPlacementHints(r).get('hung')!.duplicateOf).toBeUndefined();
    const tall = room({ capturedObjects: [chandelier('a', 3, 2.5, 0.6, 0.6), obj('b', 'lighting.chandelier', [0.6, 0.6, 0.6], [3, 1.0, 2.5], { anchor: 'CEILING' })] });
    expect(detectedPlacementHints(tall).get('b')!.duplicateOf).toBeUndefined();
  });

  it('a union over the per-key cap is not one item (air conditioner cap 0.8 m)', () => {
    const ac = (id: string, x: number) => obj(id, 'climate.air_conditioner', [0.6, 1.7, 0.4], [x, 0, 2], { anchor: 'FLOOR' });
    const r = room({ capturedObjects: [ac('a', 3), ac('b', 3.3)] });
    expect(detectedPlacementHints(r).get('b')!.duplicateOf).toBeUndefined();
    // 0.2 m apart the union is exactly 0.8 m: within the cap, so the same pair is one item.
    expect(detectedPlacementHints(room({ capturedObjects: [ac('a', 3), ac('b', 3.2)] })).get('b')!.duplicateOf).toBe('a');
  });

  it('builds components: three boxes of one item keep the largest', () => {
    const r = room({ capturedObjects: [chandelier('a', 3, 2.5, 0.7, 0.6), chandelier('b', 3.1, 2.5, 0.6, 0.6), chandelier('c', 3.15, 2.55, 0.5, 0.5)] });
    const hints = detectedPlacementHints(r);
    expect(hints.get('a')!.duplicateOf).toBeUndefined();
    expect(hints.get('b')!.duplicateOf).toBe('a');
    expect(hints.get('c')!.duplicateOf).toBe('a');
  });

  it('a pair with a userCorrected, hidden or non-detector member is never demoted', () => {
    for (const extra of [{ userCorrected: true }, { visible: false }, { source: 'MANUAL' as const }, { source: 'ROOMPLAN' as const }]) {
      const r = room({ capturedObjects: [chandelier('big', 3, 2.5, 0.8, 0.7), { ...chandelier('twin', 3.1, 2.5, 0.5, 0.5), ...extra }] });
      expect(detectedPlacementHints(r).get('big')!.duplicateOf).toBeUndefined();
      expect(detectedPlacementHints(r).get('twin')?.duplicateOf).toBeUndefined();
    }
    // The kept box of a pair whose other member is corrected is not touched either.
    const r = room({ capturedObjects: [{ ...chandelier('big', 3, 2.5, 0.8, 0.7), userCorrected: true }, chandelier('twin', 3.1, 2.5, 0.5, 0.5)] });
    expect(detectedPlacementHints(r).get('twin')!.duplicateOf).toBeUndefined();
  });

  it('a twin that belongs to an R2 pair (fan and chandelier within 0.4 m) is not demoted: the question wins', () => {
    const r = room({
      capturedObjects: [
        chandelier('big', 3, 2.5, 0.8, 0.7), chandelier('twin', 3.1, 2.5, 0.5, 0.5),
        obj('fan', 'climate.ceiling_fan', [0.9, 0.3, 0.9], [3.1, CEILING - 0.3, 2.9], { anchor: 'CEILING', source: 'ROOMPLAN' }),
      ],
    });
    expect(detectedPlacementHints(r).get('twin')!.duplicateOf).toBeUndefined();
  });
});

describe('rule 5: inside a RoomPlan box', () => {
  const sideboard = obj('sb', 'storage.sideboard', [1.6, 0.8, 0.5], [3, 0, 0.45], { source: 'ROOMPLAN', anchor: 'FLOOR' });

  it('a plant whose centre is inside a sideboard box but not wholly is INSIDE_ROOMPLAN (3D)', () => {
    const r = room({ capturedObjects: [sideboard, plantAt('p', 3.6, 0.45, { position: { x: 3.6, y: 0.3, z: 0.45 } })] });
    expect(reasonsOf(r, 'p')).toEqual(['INSIDE_ROOMPLAN']);
  });

  it('wall art hanging above the sideboard is not (the 2D footprint overlaps, the height does not)', () => {
    const art = onWall0('art', 'decor.wall_art', 0.6, 0.5, 0.05, 3, 1.4);
    expect(reasonsOf(room({ capturedObjects: [sideboard, art] }), 'art')).toEqual([]);
  });

  it('a box wholly inside (R4 demotes it in the worker) gets no hint reason', () => {
    const small = plantAt('p', 3, 0.45, { position: { x: 3, y: 0.1, z: 0.45 }, width: 0.3, depth: 0.3, height: 0.5 });
    expect(reasonsOf(room({ capturedObjects: [sideboard, small] }), 'p')).toEqual([]);
  });

  it('boxes of the same category, structure boxes and non-RoomPlan boxes are not hosts', () => {
    const p = (extra: Partial<CapturedObject>) => plantAt('p', 3.6, 0.45, { position: { x: 3.6, y: 0.3, z: 0.45 }, ...extra });
    expect(reasonsOf(room({ capturedObjects: [{ ...sideboard, category: 'decor.plant' }, p({})] }), 'p')).toEqual([]);
    expect(reasonsOf(room({ capturedObjects: [{ ...sideboard, category: 'structure.wall' }, p({})] }), 'p')).toEqual([]);
    expect(reasonsOf(room({ capturedObjects: [{ ...sideboard, source: 'MANUAL' }, p({})] }), 'p')).toEqual([]);
    expect(reasonsOf(room({ capturedObjects: [{ ...sideboard, visible: false }, p({})] }), 'p')).toEqual([]);
  });

  it('a rug under a sofa or a coffee table is not inside it (flat floor boxes are skipped)', () => {
    const sofa = obj('sofa', 'seating.sofa', [2, 0.9, 0.9], [3, 0, 2.5], { source: 'ROOMPLAN', anchor: 'FLOOR' });
    const rug = obj('rug', 'textiles.rug', [1.7, 0.01, 1.3], [3, 0, 2.5], { anchor: 'FLOOR' });
    expect(reasonsOf(room({ capturedObjects: [sofa, rug] }), 'rug')).toEqual([]);
    // A plant in the same place is.
    expect(reasonsOf(room({ capturedObjects: [sofa, plantAt('p', 3.9, 2.5, { position: { x: 3.9, y: 0.2, z: 2.5 } })] }), 'p')).toEqual(['INSIDE_ROOMPLAN']);
  });

  it('a ceiling item above a tall cabinet is skipped; a ceiling fixture never gets the reason', () => {
    const tall = obj('tall', 'storage.cabinet', [1, 2.6, 0.6], [3, 0, 2.5], { source: 'ROOMPLAN', anchor: 'FLOOR' });
    const lamp = obj('lamp', 'lighting.chandelier', [0.5, 0.4, 0.5], [3.2, CEILING - 0.4, 2.5], { anchor: 'CEILING' });
    expect(reasonsOf(room({ capturedObjects: [tall, lamp] }), 'lamp')).toEqual([]);
  });

  it('a range hood against a wall cabinet is the normal case, but another wall item against it still counts', () => {
    const cabinet = obj('wc', 'kitchen.wall_cabinet', [1.2, 0.7, 0.35], [3, 1.4, 0.175], { source: 'ROOMPLAN', anchor: 'WALL' });
    const hood = onWall0('hood', 'appliances.range_hood', 0.6, 0.5, 0.45, 3.2, 1.5);
    expect(reasonsOf(room({ capturedObjects: [cabinet, hood] }), 'hood')).toEqual([]);
    const art = onWall0('art', 'decor.wall_art', 0.4, 0.9, 0.05, 3.2, 1.5, { position: { x: 3.2, y: 1.5, z: 0.1 } });
    expect(reasonsOf(room({ capturedObjects: [cabinet, art] }), 'art')).toEqual(['INSIDE_ROOMPLAN']);
  });

  it('a curtain over a window box of RoomPlan is not penalised', () => {
    const windowBox = obj('wb', 'openings.window', [1.6, 1.2, 0.2], [3, 0.9, 0.1], { source: 'ROOMPLAN', anchor: 'WALL' });
    const r = room({ openings: [opening('win', 'WINDOW', 2.2, 1.6)], capturedObjects: [windowBox, curtain('c', 1.2, 3)] });
    expect(reasonsOf(r, 'c')).toEqual([]);
  });
});

describe('rule 6: clamp inference', () => {
  it('an air conditioner at the 0.5 m width bound is CLAMPED_W', () => {
    const ac = onWall0('ac', 'climate.air_conditioner', 0.5, 0.35, 0.25, 3, 2);
    const hint = detectedPlacementHints(room({ capturedObjects: [ac] })).get('ac')!;
    expect(hint.reasons).toEqual(['CLAMPED_W']);
    expect(hint.hintQuality).toBe('LOW');
  });

  it('a wall air conditioner at the 1.4 m width bound or the 0.5 m height bound is clamped too; 0.9 x 0.3 is not', () => {
    expect(reasonsOf(room({ capturedObjects: [onWall0('ac', 'climate.air_conditioner', 1.4, 0.5, 0.25, 3, 2)] }), 'ac')).toEqual(['CLAMPED_W', 'CLAMPED_H']);
    expect(reasonsOf(room({ capturedObjects: [onWall0('ac', 'climate.air_conditioner', 0.9, 0.3, 0.25, 3, 2)] }), 'ac')).toEqual([]);
  });

  it('uses the anchor-specific range (a floor air conditioner has a 0.3 to 0.8 m width range)', () => {
    const floorAc = obj('ac', 'climate.air_conditioner', [0.3, 1.2, 0.4], [3, 0, 2], { anchor: 'FLOOR' });
    expect(reasonsOf(room({ capturedObjects: [floorAc] }), 'ac')).toEqual(['CLAMPED_W']);
    // 0.3 m wide is not a bound of the wall range (0.5 to 1.4).
    expect(reasonsOf(room({ capturedObjects: [onWall0('w', 'climate.air_conditioner', 0.3, 0.3, 0.25, 3, 2)] }), 'w')).toEqual([]);
  });

  it('an upright item as tall as the ceiling is CLAMPED_H', () => {
    const tall = plantAt('p', 3, 2.5, { height: CEILING });
    expect(reasonsOf(room({ capturedObjects: [tall] }), 'p')).toEqual(['CLAMPED_H']);
  });

  it('a plant 0.15 m wide (the width minimum) is CLAMPED_W', () => {
    expect(reasonsOf(room({ capturedObjects: [plantAt('p', 3, 2.5, { width: 0.15 })] }), 'p')).toEqual(['CLAMPED_W']);
  });

  it('a full-height curtain is not clamped; a curtain at the 0.4 m or 4 m width bound is', () => {
    const r = room({ openings: [], capturedObjects: [curtain('full', 1.4, 2, 0, CEILING), curtain('top', 1.4, 4, 0.2, CEILING - 0.2)] });
    expect(reasonsOf(r, 'full')).toEqual(['NO_OPENING']);
    expect(reasonsOf(r, 'top')).toEqual(['NO_OPENING']);
    const wide = room({ capturedObjects: [obj('w', 'textiles.curtain', [4, 2.4, 0.15], [3, 0, 0.075], { anchor: 'WALL' })] });
    expect(reasonsOf(wide, 'w')).toEqual(['NO_OPENING', 'CLAMPED_W']);
  });

  it('a bound curtain is not LOW from a clamped width or a fragment (the opening gives the width)', () => {
    const r = room({ openings: [opening('win', 'WINDOW', 2, 1.6)], capturedObjects: [curtain('c', 0.4, 2.3, 0.9, 0.8)] });
    expect(detectedPlacementHints(r).get('c')).toMatchObject({ reasons: [], hintQuality: 'OK' });
  });

  it('a flat key measures width and depth: a rug at its depth bound is CLAMPED_D, never CLAMPED_H', () => {
    const rug = (id: string, w: number, d: number) => obj(id, 'textiles.rug', [w, 0.01, d], [3, 0, 2.5], { anchor: 'FLOOR' });
    expect(reasonsOf(room({ capturedObjects: [rug('r', 2, 2.8)] }), 'r')).toEqual(['CLAMPED_D']);
    expect(reasonsOf(room({ capturedObjects: [rug('r', 1, 0.7)] }), 'r')).toEqual(['CLAMPED_W', 'CLAMPED_D']);
    expect(reasonsOf(room({ capturedObjects: [rug('r', 1.7, 1.3)] }), 'r')).toEqual([]);
  });

  it('is equality, not nearness: a width 1 mm off the bound is not clamped', () => {
    expect(reasonsOf(room({ capturedObjects: [onWall0('ac', 'climate.air_conditioner', 0.501, 0.35, 0.25, 3, 2)] }), 'ac')).toEqual([]);
  });
});

describe('purity', () => {
  const messy = (): RoomDocument => room({
    raisedAreas: [podium(2, 1, 3, 2)],
    openings: [opening('win', 'WINDOW', 2, 1.6), opening('door', 'DOOR', 4.5, 0.9)],
    capturedObjects: [
      plantAt('p1', 3.5, 2), plantAt('p2', 3.6, 2.1), plantAt('p3', 5, 4), curtain('c1', 0.4, 2.3, 0.9, 0.8), curtain('c2', 0.9, 3.1), curtain('c3', 1.3, 5.5),
      onWall0('ac', 'climate.air_conditioner', 0.5, 0.35, 0.25, 1, 2),
      obj('ch1', 'lighting.chandelier', [0.8, 0.7, 0.8], [3, CEILING - 0.7, 2.5], { anchor: 'CEILING' }),
      obj('ch2', 'lighting.chandelier', [0.5, 0.5, 0.5], [3.2, CEILING - 0.5, 2.5], { anchor: 'CEILING' }),
      obj('rp', 'storage.sideboard', [1.6, 0.8, 0.5], [3, 0, 0.45], { source: 'ROOMPLAN', anchor: 'FLOOR' }),
      obj('man', 'decor.plant', [0.5, 1, 0.5], [1, 0, 1], { source: 'MANUAL', anchor: 'FLOOR' }),
    ],
  });

  it('never changes the room, is idempotent and ignores the order of the objects', () => {
    const r = messy();
    const before = structuredClone(r);
    const first = detectedPlacementHints(r);
    expect(r).toEqual(before);
    expect(detectedPlacementHints(r)).toEqual(first);
    const shuffled = { ...r, capturedObjects: [...r.capturedObjects].reverse() };
    expect(detectedPlacementHints(shuffled)).toEqual(first);
    expect([...first.keys()].sort()).toEqual([...first.keys()]);
  });

  it('never hints a non-DETECTOR object, over seeded random rooms', () => {
    let seed = 12345;
    const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    const categories = ['decor.plant', 'textiles.curtain', 'lighting.chandelier', 'climate.air_conditioner', 'decor.wall_art', 'textiles.rug', 'decor.mirror'];
    const sources = ['DETECTOR', 'ROOMPLAN', 'MANUAL', undefined] as const;
    for (let n = 0; n < 60; n++) {
      const objects: CapturedObject[] = [];
      for (let i = 0; i < 12; i++) {
        const category = categories[Math.floor(rand() * categories.length)]!;
        const anchor = category === 'lighting.chandelier' ? 'CEILING' : /curtain|air_conditioner|wall_art|mirror/.test(category) ? 'WALL' : 'FLOOR';
        const w = 0.2 + rand() * 1.8;
        const h = 0.2 + rand() * 1.8;
        objects.push(obj(`o${i}`, category, [w, h, 0.05 + rand() * 0.5], [rand() * 6, anchor === 'CEILING' ? CEILING - h : rand() * 1.5, rand() * 5], {
          anchor, rotationY: (Math.floor(rand() * 4) * Math.PI) / 2, source: sources[Math.floor(rand() * sources.length)],
          visible: rand() > 0.1, userCorrected: rand() > 0.9,
        }));
      }
      const r = room({ raisedAreas: rand() > 0.5 ? [podium(1, 1, 2, 2)] : [], openings: [opening('win', 'WINDOW', 1, 2)], capturedObjects: objects });
      const hints = detectedPlacementHints(r);
      for (const [id, hint] of hints) {
        const o = objects.find((x) => x.id === id)!;
        expect(o.source).toBe('DETECTOR');
        expect(o.visible && !o.userCorrected).toBe(true);
        expect(hint.hintQuality === 'LOW').toBe(hint.reasons.length > 0);
        if (hint.duplicateOf) expect(hints.get(hint.duplicateOf)?.duplicateOf).toBeUndefined();
      }
      expect(detectedPlacementHints(r)).toEqual(hints);
    }
  });

  it('exports its version and a reason order that lists every reason once', () => {
    expect(DETECTED_HINTS_VERSION).toBe(2);
    expect(new Set(DETECTED_REASON_ORDER).size).toBe(DETECTED_REASON_ORDER.length);
  });
});

describe('rejectOpening (the worker passes R3)', () => {
  const narrowDoor = (opening: RoomOpening) => opening.type === 'DOOR' && opening.width < 1.2;
  it('binds to the next-best opening when the best is rejected, and to nothing when none is left', () => {
    const r = room({ openings: [opening('door', 'DOOR', 2, 0.9), opening('win', 'WINDOW', 3, 1.2)], capturedObjects: [curtain('c', 1.4, 2.7)] });
    expect(detectedPlacementHints(r).get('c')!.opening?.openingId).toBe('door');
    expect(detectedPlacementHints(r, { rejectOpening: narrowDoor }).get('c')!.opening?.openingId).toBe('win');
    const only = room({ openings: [opening('door', 'DOOR', 2, 0.9)], capturedObjects: [curtain('c', 1.4, 2.5)] });
    const hint = detectedPlacementHints(only, { rejectOpening: narrowDoor }).get('c')!;
    expect(hint.opening).toBeUndefined();
    expect(hint.reasons).toEqual(['NO_OPENING']);
  });
  it('passes the curtain span to the predicate', () => {
    const seen: number[][] = [];
    const r = room({ openings: [opening('win', 'WINDOW', 2, 1)], capturedObjects: [curtain('c', 1, 2.5)] });
    detectedPlacementHints(r, { rejectOpening: (_o, span) => { seen.push([span.start, span.end]); return false; } });
    expect(seen).toEqual([[2, 3]]);
  });
});


describe('captureQuality (M9-7b S2)', () => {
  const q = (over: Record<string, unknown> = {}) => ({ v: 1 as const, score: 0.9, n: 12, size: { w: 'MEASURED', h: 'MEASURED', d: 'DEFAULT' } as const, facing: 'NONE' as const, ...over });
  const withQ = (id: string, quality: unknown, extra: Partial<CapturedObject> = {}) => plantAt(id, 3, 2.5, { captureQuality: quality as never, ...extra });
  it('a healthy quality adds no reason', () => {
    expect(detectedPlacementHints(room({ capturedObjects: [withQ('p', q())] })).get('p')).toEqual({ hintQuality: 'OK', reasons: [] });
  });
  it('a best score under 0.6 is LOW_SCORE, fewer than 5 observations FEW_OBS, and both are LOW', () => {
    expect(reasonsOf(room({ capturedObjects: [withQ('p', q({ score: 0.59 }))] }), 'p')).toEqual(['LOW_SCORE']);
    expect(reasonsOf(room({ capturedObjects: [withQ('p', q({ n: 4 }))] }), 'p')).toEqual(['FEW_OBS']);
    expect(reasonsOf(room({ capturedObjects: [withQ('p', q({ score: 0.3, n: 2 }))] }), 'p')).toEqual(['LOW_SCORE', 'FEW_OBS']);
    expect(reasonsOf(room({ capturedObjects: [withQ('p', q({ score: 0.6, n: 5 }))] }), 'p')).toEqual([]); // the bars are inclusive
  });
  it('the stored size status beats the inference from the saved size: CLAMPED says so even for a size on no bound, and MEASURED overrides a size that sits on one', () => {
    expect(reasonsOf(room({ capturedObjects: [withQ('p', q({ size: { w: 'CLAMPED', h: 'MEASURED', d: 'DEFAULT' } }))] }), 'p')).toEqual(['CLAMPED_W']);
    // A plant 0.15 m wide is on the lower bound of its width range: inferred CLAMPED_W without a quality, not with a MEASURED one.
    const narrow = plantAt('n', 3, 2.5, { width: 0.15 });
    expect(reasonsOf(room({ capturedObjects: [narrow] }), 'n')).toContain('CLAMPED_W');
    expect(reasonsOf(room({ capturedObjects: [{ ...narrow, captureQuality: q() as never }] }), 'n')).toEqual([]);
  });
  it('the axis mask follows the stored statuses: only MEASURED axes count', () => {
    expect(detectorAxisMask('DETECTOR', 'decor.plant', [], q() as never)).toEqual([true, true, false]);
    expect(detectorAxisMask('DETECTOR', 'decor.plant', [], q({ size: { w: 'CLAMPED', h: 'MEASURED', d: 'MEASURED' } }) as never)).toEqual([false, true, true]); // a P2 measured depth
    expect(detectorAxisMask('ROOMPLAN', 'decor.plant', [], q() as never)).toBeUndefined();
    expect(capturedAxisMask(withQ('p', q({ size: { w: 'MEASURED', h: 'DEFAULT', d: 'MEASURED' } })), CEILING)).toEqual([true, false, true]);
  });
  it('a corrected box is not hinted at all, whatever its quality says', () => {
    expect(detectedPlacementHints(room({ capturedObjects: [withQ('p', q({ score: 0.1 }), { userCorrected: true })] })).size).toBe(0);
  });
});

describe('detectedCurtainQuestions (S1c)', () => {
  const asked = (r: RoomDocument, ids: string[]) => detectedCurtainQuestions(r, detectedPlacementHints(r), new Set(ids));
  it('one question per wall: the widest leads, all are members from the wall start, the span is first start to last end, centred between them', () => {
    const r = room({ capturedObjects: [curtain('a', 0.6, 1), curtain('b', 1.2, 2.4), curtain('c', 0.4, 3)] });
    const [q] = asked(r, ['a', 'b', 'c']);
    expect(q).toMatchObject({ wallIndex: 0, leaderId: 'b', memberIds: ['a', 'b', 'c'], width: 2.5, centreAlong: 1.95, x: 1.95, z: 0.075, rotationY: 0, h: 2.4, d: 0.15 });
  });
  it('curtains of different walls are different questions, sorted by wall; a curtain with no wall in reach is not asked', () => {
    const east = obj('e', 'textiles.curtain', [1, 2.4, 0.15], [5.925, 0, 2], { anchor: 'WALL', rotationY: -Math.PI / 2 });
    const stray = obj('s', 'textiles.curtain', [1, 2.4, 0.15], [3, 0, 2.5], { anchor: 'WALL' }); // 2.5 m from every wall
    const r = room({ capturedObjects: [curtain('a', 1, 2), east, stray] });
    const qs = asked(r, ['a', 'e', 's']);
    expect(qs.map((q) => [q.wallIndex, q.leaderId])).toEqual([[0, 'a'], [1, 'e']]);
  });
  it('only the ids asked are in a question, and the span never exceeds the wall', () => {
    const r = room({ capturedObjects: [curtain('a', 0.5, 0.5), curtain('far', 0.5, 5.5), curtain('other', 1, 3)] });
    const [q] = asked(r, ['a', 'far']);
    expect(q!.memberIds).toEqual(['a', 'far']);
    expect(q!.width).toBeLessThanOrEqual(6);
    expect(q!.centreAlong).toBeCloseTo(3, 6);
  });
  it('is deterministic and asks nothing for an empty set', () => {
    const r = room({ capturedObjects: [curtain('a', 1, 2)] });
    expect(asked(r, [])).toEqual([]);
    expect(asked(r, ['a'])).toEqual(asked(r, ['a']));
  });
});
