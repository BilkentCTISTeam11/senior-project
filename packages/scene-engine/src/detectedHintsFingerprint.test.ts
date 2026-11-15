import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CapturedObject, RoomDocument, RoomOpening } from '@keyif/scene-schema';
import { DETECTED_HINTS_VERSION, detectedCurtainQuestions, detectedOpeningRuns, detectedPlacementHints } from './detectedPlacement';

/**
 * M9-7b review B7. `DETECTED_HINTS_VERSION` is written into every run's params and says which hint rules produced a proposal. The rules live in
 * `detectedPlacementHints` / `detectedOpeningRuns`; nothing else ties the number to them. This fixture exercises every rule (clamp, wall end, curtain
 * binding and runs, level, inside a RoomPlan box, duplicates) and pins a fingerprint of the output PER VERSION:
 *  - change a rule without bumping the version: the fingerprint of the current version no longer matches, this test fails;
 *  - bump the version without a fingerprint: this test fails;
 *  - a bump needs a new entry here (keep the old ones) and the worker's `matcher version` pin (apps/worker detected-hints.test.ts) must name the matcher
 *    version that ships with it.
 */
/** Version 1 is the hint set of p1b.4 (its fixture is gone: S2 added objects, so only the CURRENT version is verified); keep the old entries as the record. */
const FINGERPRINTS: Readonly<Record<number, string>> = {
  1: '368cb32da0c79b52',
  2: '64ed8f17bd443801',
};

const CEILING = 2.6;
const obj = (id: string, category: string, size: [number, number, number], at: [number, number, number], extra: Partial<CapturedObject> = {}): CapturedObject =>
  ({ id, category, source: 'DETECTOR', width: size[0], height: size[1], depth: size[2], position: { x: at[0], y: at[1], z: at[2] }, rotationY: 0, visible: true, userCorrected: false, ...extra }) as CapturedObject;
const wall0 = (id: string, category: string, w: number, h: number, d: number, along: number, bottom: number) => obj(id, category, [w, h, d], [along, bottom, d / 2], { anchor: 'WALL' });
const opening = (id: string, type: RoomOpening['type'], offset: number, width: number): RoomOpening => ({ id, wallIndex: 0, type, width, height: 1.2, sillHeight: 0.9, offset, swing: 'NONE' }) as RoomOpening;
const room = {
  schemaVersion: 1, source: 'CAPTURE', originClass: 'C', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: CEILING,
  openings: [opening('win', 'WINDOW', 2, 1.6), opening('door', 'DOOR', 4.6, 0.9)],
  raisedAreas: [{ id: 'pod', x: 3.6, z: 2, width: 2.4, depth: 2, elevation: 0.35 }], ceilingAreas: [],
  capturedObjects: [
    // curtains: a whole panel and a fragment on the window (one run), one at the narrow door, one beside nothing
    wall0('c-panel', 'textiles.curtain', 0.9, 2.4, 0.15, 3.1, 0), wall0('c-frag', 'textiles.curtain', 0.4, 0.8, 0.15, 2.3, 0.9), wall0('c-door', 'textiles.curtain', 0.8, 2.4, 0.15, 4.9, 0), wall0('c-far', 'textiles.curtain', 1.2, 2.4, 0.15, 5.5, 0), wall0('c-float', 'textiles.curtain', 0.4, 0.8, 0.15, 0.6, 0.9),
    // wall item past a wall end, clamped sizes
    wall0('ac-clamped', 'climate.air_conditioner', 0.5, 0.2, 0.25, 0.1, 2), wall0('mirror-long', 'decor.mirror', 6.4, 1, 0.05, 3, 0.5),
    // floor items: on the podium, straddling its edge, on the floor, inside a RoomPlan box, two boxes of one plant
    obj('plant-pod', 'decor.plant', [0.5, 1, 0.5], [4.8, 0, 3], { anchor: 'FLOOR' }), obj('plant-edge', 'decor.plant', [0.5, 1, 0.5], [3.6, 0, 3], { anchor: 'FLOOR' }),
    obj('plant-floor', 'decor.plant', [0.5, 1, 0.5], [1, 0, 4], { anchor: 'FLOOR' }), obj('plant-in', 'decor.plant', [0.5, 1, 0.5], [1.6, 0.4, 1.2], { anchor: 'FLOOR' }),
    obj('twin-a', 'decor.plant', [0.8, 1.2, 0.8], [1.5, 0, 3.5], { anchor: 'FLOOR' }), obj('twin-b', 'decor.plant', [0.5, 1, 0.5], [1.6, 0, 3.4], { anchor: 'FLOOR' }),
    obj('chand', 'lighting.chandelier', [0.8, 0.7, 0.8], [3, CEILING - 0.7, 2.5], { anchor: 'CEILING' }),
    // S2: stored capture quality: a low best score, few observations, a CLAMPED width on a size on no bound, a healthy one
    obj('q-score', 'decor.plant', [0.5, 1, 0.5], [5.4, 0, 4.4], { anchor: 'FLOOR', captureQuality: { v: 1, score: 0.4, n: 20, size: { w: 'MEASURED', h: 'MEASURED', d: 'DEFAULT' }, facing: 'NONE' } }),
    obj('q-obs', 'decor.plant', [0.5, 1, 0.5], [0.4, 0, 4.6], { anchor: 'FLOOR', captureQuality: { v: 1, score: 0.9, n: 2, size: { w: 'MEASURED', h: 'MEASURED', d: 'DEFAULT' }, facing: 'WALL' } }),
    obj('q-clamp', 'decor.plant', [0.6, 1, 0.5], [5.2, 0, 0.6], { anchor: 'FLOOR', captureQuality: { v: 1, score: 0.9, n: 20, size: { w: 'CLAMPED', h: 'MEASURED', d: 'DEFAULT' } } }),
    { ...obj('cab', 'storage.cabinet', [0.9, 1.6, 0.6], [1.2, 0, 1.2], { anchor: 'FLOOR' }), source: 'ROOMPLAN' },
  ],
} as unknown as RoomDocument;

const fingerprint = (): string => {
  const hints = detectedPlacementHints(room, { rejectOpening: (op) => op.type === 'DOOR' && op.width < 1.2 });
  const runs = detectedOpeningRuns(room, hints);
  // S1c: the unbound curtains the worker asks about (unbound, NO_OPENING, not inside a RoomPlan box), one question per wall.
  const asked = new Set([...hints].filter(([id, h]) => id.startsWith('c-') && !h.opening && h.reasons.includes('NO_OPENING') && !h.reasons.includes('INSIDE_ROOMPLAN')).map(([id]) => id));
  const questions = detectedCurtainQuestions(room, hints, asked);
  const body = JSON.stringify({ hints: [...hints.entries()].sort(([a], [b]) => (a < b ? -1 : 1)), runs, questions });
  return createHash('sha256').update(body).digest('hex').slice(0, 16);
};

describe('DETECTED_HINTS_VERSION is tied to the rules (review B7)', () => {
  it('the fixture exercises every kind of hint', () => {
    const hints = detectedPlacementHints(room, { rejectOpening: (op) => op.type === 'DOOR' && op.width < 1.2 });
    const reasons = new Set([...hints.values()].flatMap((h) => h.reasons));
    for (const r of ['CLAMPED_W', 'CLAMPED_H', 'PAST_WALL_END', 'NO_OPENING', 'FRAGMENT', 'LIFTED_TO_LEVEL', 'STRADDLES_LEVEL', 'INSIDE_ROOMPLAN', 'DUPLICATE', 'LOW_SCORE', 'FEW_OBS'] as const) expect(reasons.has(r), r).toBe(true);
    expect([...hints.values()].some((h) => h.opening)).toBe(true);
    expect(detectedOpeningRuns(room, hints).length).toBeGreaterThan(0);
    expect(detectedCurtainQuestions(room, hints, new Set(['c-far', 'c-float'])).length).toBeGreaterThan(0);
  });

  it('the current version has a fingerprint and the rules still produce it: a rule change needs a version bump (and a new entry)', () => {
    expect(Object.keys(FINGERPRINTS).map(Number)).toContain(DETECTED_HINTS_VERSION);
    expect(fingerprint(), `hint rules changed without bumping DETECTED_HINTS_VERSION (${DETECTED_HINTS_VERSION}): bump it, bump MATCHER_VERSION if the proposal changes, and add the new fingerprint`).toBe(FINGERPRINTS[DETECTED_HINTS_VERSION]);
  });
});
