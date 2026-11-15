import { describe, expect, it } from 'vitest';
import type { StairEvidence, StairParams, Vec2 } from '@keyif/scene-schema';
import evimStairBoxes from './__fixtures__/evimStairBoxes.json';
import golden from './__fixtures__/stairScanNoEvidence.golden.json';
import { fixtureBox, stairEvidenceFixture } from './stairEvidenceFixture';
import { STAIR_EVIDENCE_APPLY_DERIVED, stairEvidenceSummary } from './stairEvidence';
import { seedStairParams } from './stairSeed';
import { homeOf, space as seedSpace, rect as seedRect } from './roomStairTestKit';
import { pickStairEvidence, stairFromScanObjects, stairScanEvidenceOf, stairScanNotes, stairSuggestionForSpace, type StairScanEvidence, type StairScanObject } from './stairFromScan';

/** LV-6a: the evidence in the reading (`stairFromScanObjects`), its binding to a stair (`pickStairEvidence`) and the seed. Synthetic only. */
const HALF_PI = Math.PI / 2;
const box = (width: number, depth: number, height: number, x: number, y: number, z: number, rotationY = 0): StairScanObject => ({ category: 'structure.stairs', width, depth, height, position: { x, y, z }, rotationY });
const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];
const codes = (r: { reasons: { code: string }[] }) => r.reasons.map((x) => x.code);
const L_LONG = [box(1, 2, 1.4, 0.6, 0, 1), box(1, 2, 1.4, 2.1, 1.4, 2, -HALF_PI)];
const L_LONG_HALL = rect(3.2, 2.5);
const straightBase = (riserCount: number): StairParams => ({ version: 1, type: 'STRAIGHT', origin: [5, 5], direction: 0, width: 1, riserCount, treadDepth: 0.27 });
const STORED: StairParams = {
  version: 2, type: 'U', turn: 'LEFT', width: 1, riserCount: 15, treadDepth: 0.15, flightSplit: 3, landingDepth: 1.01, flightGap: 0.5,
  origin: [0.6196899494476068, 0.013173604105267328], direction: -Math.PI / 2,
  landing: { kind: 'WINDERS', winderCount: 4 }, well: { mode: 'COLUMN', column: { size: 0.4, shape: 'ROUND' } },
};
const evimObjects = evimStairBoxes.stairs as StairScanObject[];
const evimHall = evimStairBoxes.hallPolygon as Vec2[];
const json = <T,>(v: T): unknown => JSON.parse(JSON.stringify(v));

describe('no evidence: the results are those of before LV-6 (golden file recorded from the code before the change)', () => {
  const straight = [box(1, 3.2, 2, 1, 0, 2)];
  const ownerLike = [box(1.1, 1.6, 1.3, 0.55, 0, 0.8, Math.PI), box(1, 1.7, 1.3, 1.8, 1.3, 1.15, -HALF_PI), box(1.1, 0.6, 0.7, 2.1, 2.2, 0.8, 0)];
  const ownerLikeHall: Vec2[] = [[0, 0], [3, 0], [3, 1.6], [0, 1.6]];
  const space = { x: 10, z: 5, rotationY: HALF_PI, elevation: 0, room: { floorPolygon: L_LONG_HALL, stairObjects: L_LONG } };
  const cases: Record<string, () => unknown> = {
    straightNoBase: () => stairFromScanObjects({ objects: straight, hallPolygon: rect(2, 4), rise: 2 }),
    straightBase12: () => stairFromScanObjects({ objects: straight, hallPolygon: rect(2, 4), rise: 2, base: straightBase(12) }),
    straightObservedFalse: () => stairFromScanObjects({ objects: straight, hallPolygon: rect(2, 4), rise: 2, evidence: { observed: false } }),
    lLongNoBase: () => stairFromScanObjects({ objects: L_LONG, hallPolygon: L_LONG_HALL, rise: 2.8 }),
    lLongBase14: () => stairFromScanObjects({ objects: L_LONG, hallPolygon: L_LONG_HALL, rise: 2.8, base: straightBase(14) }),
    evimStored: () => stairFromScanObjects({ objects: evimObjects, hallPolygon: evimHall, rise: evimStairBoxes.rise, base: STORED }),
    evimNoBase: () => stairFromScanObjects({ objects: evimObjects, hallPolygon: evimHall, rise: evimStairBoxes.rise }),
    ownerLike15: () => stairFromScanObjects({ objects: ownerLike, hallPolygon: ownerLikeHall, rise: 3.2, base: { ...STORED, origin: [0.55, 0.1] } }),
    ownerLikeNoBase: () => stairFromScanObjects({ objects: ownerLike, hallPolygon: ownerLikeHall, rise: 3.2 }),
    spaceL: () => stairSuggestionForSpace(space, 0, 2.8),
    spaceLBase: () => stairSuggestionForSpace(space, 0, 2.8, straightBase(14)),
    spaceEvim: () => stairSuggestionForSpace({ x: -1.407, z: -0.963, rotationY: -1.286, elevation: 0, room: { floorPolygon: evimHall, stairObjects: evimObjects } }, 0, evimStairBoxes.rise, STORED),
  };
  it.each(Object.keys(cases))('%s', (name) => {
    expect(json(cases[name]!())).toEqual((golden as Record<string, unknown>)[name]);
  });
  it('an empty evidence list and no evidence are the same for a space', () => {
    const empty = { ...space, room: { ...space.room, stairEvidence: [] } };
    expect(json(stairSuggestionForSpace(empty, 0, 2.8))).toEqual((golden as Record<string, unknown>).spaceL);
  });
});

describe('evidence in the reading', () => {
  const objects = [box(1, 3.2, 2, 1, 0, 2)]; // one flight, 2 m: the box tread is 0.32, the estimate 11 risers
  const read = (evidence?: StairScanEvidence, base?: StairParams) => stairFromScanObjects({ objects, hallPolygon: rect(2, 4), rise: 2, ...(base ? { base } : {}), ...(evidence ? { evidence } : {}) });

  it('a measured going replaces the box tread of a STRAIGHT stair, said as information (not a warning)', () => {
    const plain = read();
    expect(plain.params!.treadDepth).toBeCloseTo(0.32, 2);
    const r = read({ observed: true, going: 0.27, goingTreads: 8 });
    expect(r.params!.treadDepth).toBe(0.27);
    expect(r.reasons).toContainEqual({ code: 'EVIDENCE_GOING_USED', value: 0.27 });
    expect(r.confidence).toBe('high');
    expect(stairScanNotes(r).map((x) => x.code)).not.toContain('EVIDENCE_GOING_USED');
  });

  it('going spread over 3 cm lowers the confidence to medium; 3 cm or less does not', () => {
    expect(read({ observed: true, going: 0.27, goingSpread: 0.05 }).confidence).toBe('medium');
    expect(read({ observed: true, going: 0.27, goingSpread: 0.03 }).confidence).toBe('high');
    expect(read({ observed: true, goingSpread: 0.05 }).confidence).toBe('high'); // no going used: nothing to doubt
  });

  it('a going outside the editor limits is clamped, as the box tread is (a tread under the usability limit is then not offered)', () => {
    const wide = read({ observed: true, going: 0.6 });
    expect(wide.params!.treadDepth).toBe(0.5);
    expect(wide.reasons).toContainEqual({ code: 'TREAD_CLAMPED', value: 0.6 });
    expect(wide.reasons).toContainEqual({ code: 'EVIDENCE_GOING_USED', value: 0.6 });
    const steep = read({ observed: true, going: 0.12 });
    expect(steep.params).toBeNull();
    expect(steep.reasons).toContainEqual({ code: 'TREAD_TOO_SHORT', value: 0.15 });
  });

  it('an unobserved evidence changes nothing but its reasons', () => {
    const plain = read();
    const r = read({ observed: false, riserCount: 5, going: 0.2, reasons: [{ code: 'EVIDENCE_NOT_OBSERVED' }] });
    expect(r.params).toEqual(plain.params);
    expect(codes(r)).toEqual(['EVIDENCE_NOT_OBSERVED', ...codes(plain)]);
  });

  it('a count whose riser would not be buildable (outside 0.10 to 0.25 m) is not taken, like a draft\'s', () => {
    // rise 2 m: 6 risers are 33 cm, 30 are 6.7 cm, 41 is over the limit; 10 (20 cm) is taken.
    const plain = read();
    for (const riserCount of [6, 30, 41, 2]) expect(read({ observed: true, riserCount }).params!.riserCount).toBe(plain.params!.riserCount);
    expect(read({ observed: true, riserCount: 10 }).params!.riserCount).toBe(10);
  });

  it('a raised platform box is not a flight box when the evidence is bound', () => {
    const flight = box(1, 3.2, 2, 1, 0, 2);
    const platform = box(2, 2, 0.6, 5, 0, 5);
    const roi: Vec2[] = [[0.2, 0.2], [1.8, 0.2], [1.8, 3.8], [0.2, 3.8]];
    const e: StairEvidence = { version: 1, roi, patches: [], cells: 0, roiCells: 0, extractor: 'lv6-test' };
    // With the platform counted the ROI holds 3.2 of 7.2 m2 (under half); without it, all of the flight.
    expect(pickStairEvidence([flight, platform], [e]).evidence).toBeNull();
    expect(pickStairEvidence([flight, platform], [e], [{ x: 4, z: 4, width: 2, depth: 2, elevation: 0.6 }]).evidence).toBe(e);
  });

  it('an L or U takes the going when the runs hold at least half of its treads (the number of runs says nothing)', () => {
    const l = (e: StairScanEvidence) => stairFromScanObjects({ objects: L_LONG, hallPolygon: L_LONG_HALL, rise: 2.8, base: straightBase(14), evidence: e });
    // 14 risers, an L with a landing: 12 treads.
    expect(l({ observed: true, going: 0.3, goingTreads: 5 }).params!.treadDepth).not.toBe(0.3);
    expect(codes(l({ observed: true, going: 0.3, goingTreads: 5 }))).not.toContain('EVIDENCE_GOING_USED');
    for (const e of [{ goingTreads: 6 }, { goingTreads: 10 }, {}]) {
      const r = l({ observed: true, going: 0.3, ...e });
      expect(r.params!.treadDepth).toBe(0.3);
      expect(r.reasons).toContainEqual({ code: 'EVIDENCE_GOING_USED', value: 0.3 });
    }
  });

  it('a winder layout keeps its guess: no going, TREAD_ESTIMATED stays, the params are the same', () => {
    const run = (evidence?: StairScanEvidence) => stairFromScanObjects({ objects: evimObjects, hallPolygon: evimHall, rise: evimStairBoxes.rise, base: STORED, ...(evidence ? { evidence } : {}) });
    const plain = run();
    const r = run({ observed: true, going: 0.3, goingTreads: 12 });
    expect(r.params).toEqual(plain.params);
    expect(codes(r)).toContain('TREAD_ESTIMATED');
    expect(codes(r)).not.toContain('EVIDENCE_GOING_USED');
  });

  it('an observed count replaces the estimate and the draft; the draft is kept without it', () => {
    expect(read({ observed: true, riserCount: 14, reasons: [{ code: 'EVIDENCE_RISERS_DERIVED', value: 14 }] }).params!.riserCount).toBe(14);
    expect(read({ observed: true, riserCount: 14 }, straightBase(12)).params!.riserCount).toBe(14);
    expect(read({ observed: true, meanRiser: 0.2 }, straightBase(12)).params!.riserCount).toBe(12);
  });

  it('the notes: derived, ambiguous, rise differs, end riser, top uncertain and poor fit are shown at any confidence; counted and going never', () => {
    const shown = ['EVIDENCE_RISERS_DERIVED', 'EVIDENCE_RISERS_AMBIGUOUS', 'EVIDENCE_RISE_DIFFERS', 'EVIDENCE_END_RISER_DIFFERS', 'EVIDENCE_TOP_UNCERTAIN', 'EVIDENCE_FIT_POOR'] as const;
    const high = read({ observed: true, reasons: [...shown.map((code) => ({ code, value: 1 })), { code: 'EVIDENCE_RISERS_COUNTED' as const, value: 11 }] });
    expect(high.confidence).toBe('high');
    expect(stairScanNotes(high).map((x) => x.code)).toEqual(expect.arrayContaining([...shown]));
    expect(stairScanNotes(high).map((x) => x.code)).not.toContain('EVIDENCE_RISERS_COUNTED');
    const low = stairFromScanObjects({ objects, hallPolygon: rect(1, 1), rise: 2, evidence: { observed: true, going: 0.3, reasons: [{ code: 'EVIDENCE_RISERS_COUNTED', value: 11 }] } });
    expect(stairScanNotes(low).map((x) => x.code)).not.toContain('EVIDENCE_RISERS_COUNTED');
    expect(stairScanNotes(low).map((x) => x.code)).not.toContain('EVIDENCE_GOING_USED');
  });
});

describe('stairScanEvidenceOf: the summary as the reading takes it', () => {
  const S14: StairParams = { version: 1, type: 'STRAIGHT', origin: [0.8, 0.8], direction: 0, width: 1, riserCount: 14, treadDepth: 0.3 };
  const RISE = 2.8;
  it('a counted count is applied; a derived one only when allowed (off until the probe, STAIR_EVIDENCE_APPLY_DERIVED); ambiguous only reasons; not observed only its reasons', () => {
    const derived = stairEvidenceSummary(stairEvidenceFixture(S14, RISE, { seed: 5, seen: (i) => i.rung <= 9 }), RISE);
    expect(derived.count).toEqual({ kind: 'derived', value: 14 });
    expect(STAIR_EVIDENCE_APPLY_DERIVED).toBe(false);
    expect(stairScanEvidenceOf(derived).riserCount).toBeUndefined();
    expect(stairScanEvidenceOf(derived).reasons).toContainEqual({ code: 'EVIDENCE_RISERS_DERIVED', value: 14 });
    expect(stairScanEvidenceOf(derived, true).riserCount).toBe(14);
    const counted = stairEvidenceSummary(stairEvidenceFixture(S14, RISE, { seed: 1, floorPatch: true, upperFloor: true, elevSigma: 0 }), RISE);
    expect(counted.count.kind).toBe('counted');
    expect(stairScanEvidenceOf(counted)).toMatchObject({ observed: true, riserCount: 14, going: expect.any(Number), goingTreads: expect.any(Number) });
    const ambiguous = stairEvidenceSummary(stairEvidenceFixture(S14, RISE, { seed: 1, seen: (i) => i.rung <= 9, elevSigma: 0, scale: 0.97 }), RISE);
    expect(ambiguous.count.kind).toBe('ambiguous');
    const e = stairScanEvidenceOf(ambiguous);
    expect(e.riserCount).toBeUndefined();
    expect(e.meanRiser).toBeCloseTo(ambiguous.meanRiser!, 9);
    const none = stairEvidenceSummary(stairEvidenceFixture(S14, RISE, { seed: 1, seen: (i) => i.rung <= 3 }), RISE);
    expect(stairScanEvidenceOf(none)).toEqual({ observed: false, reasons: [{ code: 'EVIDENCE_NOT_OBSERVED' }] });
  });
});

describe('pickStairEvidence: the evidence of a stair is bound by its ROI', () => {
  const stairAt = (z: number): StairParams => ({ version: 1, type: 'STRAIGHT', origin: [0.8, z], direction: 0, width: 1, riserCount: 14, treadDepth: 0.3 });
  const A = stairAt(0.8);
  const B = stairAt(6.8);
  const RISE = 2.8;
  const eA = stairEvidenceFixture(A, RISE, { seed: 1, seen: (i) => i.rung <= 9 });
  const eB = stairEvidenceFixture(B, RISE, { seed: 2, seen: (i) => i.rung <= 9 });
  const boxA = fixtureBox(A, RISE);
  const boxB = fixtureBox(B, RISE);

  it('two stairs in one room: each box set takes its own evidence, whatever the list order', () => {
    expect(pickStairEvidence([boxA], [eB, eA]).evidence).toBe(eA);
    expect(pickStairEvidence([boxB], [eA, eB]).evidence).toBe(eB);
    expect(pickStairEvidence([boxA], [eA, eB]).overlap).toBeCloseTo(1, 6);
    expect(pickStairEvidence([boxA], [eB]).evidence).toBeNull(); // the only evidence is elsewhere
  });

  it('under half of the boxes inside the ROI binds nothing; at least half does', () => {
    const away = (b: StairScanObject, dz: number): StairScanObject => ({ ...b, position: { ...b.position, z: b.position.z + dz } });
    const half = pickStairEvidence([boxA, away(boxA, 40)], [eA]);
    expect(half.overlap).toBeCloseTo(0.5, 6);
    expect(half.evidence).toBe(eA);
    const third = pickStairEvidence([boxA, away(boxA, 40), away(boxA, 80)], [eA]);
    expect(third.overlap).toBeCloseTo(1 / 3, 6);
    expect(third.evidence).toBeNull();
  });

  it('a hidden box, a retyped box, a low box and an empty list bind nothing', () => {
    expect(pickStairEvidence([{ ...boxA, visible: false }], [eA]).evidence).toBeNull();
    expect(pickStairEvidence([{ ...boxA, category: 'seating.sofa' }], [eA]).evidence).toBeNull();
    expect(pickStairEvidence([{ ...boxA, height: 0.3 }], [eA]).evidence).toBeNull();
    expect(pickStairEvidence([boxA], []).evidence).toBeNull();
    expect(pickStairEvidence([boxA], undefined).evidence).toBeNull();
    // A hidden box next to a visible one: only the visible one counts.
    expect(pickStairEvidence([{ ...boxA, visible: false }, boxB], [eA, eB]).evidence).toBe(eB);
  });

  it('a poor fit: bound when it is the only evidence and its ROI still touches the boxes, refused (and said) otherwise', () => {
    const poor = (e: StairEvidence): StairEvidence => ({ ...e, fit: { wallPeak: 0.08, wallMad: 0.01, floorDelta: 0 } });
    expect(pickStairEvidence([boxA], [poor(eA)])).toMatchObject({ evidence: poor(eA), poorUnbound: false });
    // The only evidence, poor, and nowhere near the boxes: another stair's, not bound, and the poor fit is said.
    expect(pickStairEvidence([boxA], [poor(eB)])).toMatchObject({ evidence: null, overlap: 0, poorUnbound: true });
    const two = pickStairEvidence([boxA], [poor(eA), eB]);
    expect(two.evidence).toBeNull();
    expect(two.poorUnbound).toBe(true);
    // A good candidate next to a poor one that does not match is unaffected.
    expect(pickStairEvidence([boxA], [eA, poor(eB)])).toMatchObject({ evidence: eA, poorUnbound: false });
    // A poor best candidate is said whenever it is not bound, also under the overlap limit.
    expect(pickStairEvidence([boxA], [poor(eB), eB])).toMatchObject({ evidence: null, poorUnbound: true });
    // More than two evidences: only the first two are looked at.
    expect(pickStairEvidence([boxA], [eB, eB, eA]).evidence).toBeNull();
  });
});

describe('stairSuggestionForSpace with evidence', () => {
  const S14: StairParams = { version: 1, type: 'STRAIGHT', origin: [0.8, 0.8], direction: 0, width: 1, riserCount: 14, treadDepth: 0.3 };
  const RISE = 2.8;
  const hall = rect(6, 1.6);
  const objects = [fixtureBox(S14, RISE)];
  const evidence = stairEvidenceFixture(S14, RISE, { seed: 5, seen: (i) => i.rung <= 9 });
  const space = (stairEvidence?: readonly StairEvidence[]) => ({ x: 0, z: 0, rotationY: 0, elevation: 0, room: { floorPolygon: hall, stairObjects: objects, ...(stairEvidence ? { stairEvidence } : {}) } });

  it('a derived count is a note, not applied (until the probe allows it); a counted one replaces the estimate; the summary is exposed for the UI', () => {
    const plain = stairSuggestionForSpace(space(), 0, RISE)!;
    expect(plain.params!.riserCount).toBe(16); // 2.8 / 0.175
    expect(plain.evidence).toBeUndefined();
    const whole = stairSuggestionForSpace(space([stairEvidenceFixture(S14, RISE, { seed: 5, floorPatch: true, upperFloor: true })]), 0, RISE)!;
    expect(whole.evidence!.count).toEqual({ kind: 'counted', value: 14 });
    expect(whole.params!.riserCount).toBe(14);
    const s = stairSuggestionForSpace(space([evidence]), 0, RISE)!;
    expect(s.params!.riserCount).toBe(16); // the estimate stays
    expect(s.reasons).toContainEqual({ code: 'EVIDENCE_RISERS_DERIVED', value: 14 });
    expect(s.evidence).toMatchObject({ observed: true, treadsSeen: 9, count: { kind: 'derived', value: 14 } });
    expect(Math.abs(s.evidence!.meanRiser! - 0.2)).toBeLessThan(0.005);
    expect(stairScanNotes(s).map((x) => x.code)).toContain('EVIDENCE_RISERS_DERIVED'); // always shown: the person counts to verify
    expect(Math.abs(s.params!.treadDepth - 0.3)).toBeLessThan(0.03);
  });

  it('an unknown rise: no count from the evidence, the mean riser is still there', () => {
    const s = stairSuggestionForSpace(space([evidence]), 0, null)!;
    expect(s.evidence!.count.kind).toBe('none');
    expect(s.evidence!.meanRiser).toBeDefined();
    expect(codes(s)).not.toContain('EVIDENCE_RISERS_DERIVED');
  });

  it('a poor fit with two evidences is not used and says so; the single poor one is used', () => {
    const poor = { ...stairEvidenceFixture(S14, RISE, { seed: 5, floorPatch: true, upperFloor: true }), fit: { wallPeak: 0.1, wallMad: 0, floorDelta: 0 } };
    const other = stairEvidenceFixture({ ...S14, origin: [0.8, 9] }, RISE, { seed: 6, seen: (i) => i.rung <= 9 });
    const refused = stairSuggestionForSpace(space([poor, other]), 0, RISE)!;
    expect(refused.params!.riserCount).toBe(16);
    expect(refused.reasons).toContainEqual({ code: 'EVIDENCE_FIT_POOR' });
    expect(refused.evidence).toBeUndefined();
    expect(stairScanNotes(refused).map((x) => x.code)).toContain('EVIDENCE_FIT_POOR');
    const single = stairSuggestionForSpace(space([poor]), 0, RISE)!;
    expect(single.params!.riserCount).toBe(14);
    expect(single.evidence!.fitPoor).toBe(true);
  });

  it('evidence that is not a stair changes nothing but the information line', () => {
    const flat = stairEvidenceFixture(S14, RISE, { seed: 5, seen: (i) => i.rung <= 3 });
    const s = stairSuggestionForSpace(space([flat]), 0, RISE)!;
    const plain = stairSuggestionForSpace(space(), 0, RISE)!;
    expect(s.params).toEqual(plain.params);
    expect(codes(s)).toContain('EVIDENCE_NOT_OBSERVED');
    expect(s.evidence!.observed).toBe(false);
  });
});

describe('seedStairParams with evidence', () => {
  // 15 risers of 18.7 cm and a 27 cm going (the seed's comfort guards refuse 20 cm risers and Blondel misses); the rise / 0.175 estimate is 16.
  const S15: StairParams = { version: 1, type: 'STRAIGHT', origin: [1.2, 1.1], direction: 0, width: 1, riserCount: 15, treadDepth: 0.27 };
  const RISE = 2.8;
  const scene = (stairEvidence?: StairEvidence[]) =>
    homeOf([
      seedSpace('a', 'L0', { kind: 'STAIR_HALL', room: { floorPolygon: seedRect(6, 2.2), hasCapturedStairs: true, stairObjects: [fixtureBox(S15, RISE)], ...(stairEvidence ? { stairEvidence } : {}) } }),
      seedSpace('n0', 'L0', { x: 20, room: { floorPolygon: seedRect(3, 3) } }),
      seedSpace('n1', 'L1', { x: 20, room: { floorPolygon: seedRect(3, 3) } }),
      seedSpace('b', 'L1', { kind: 'STAIR_HALL', room: { floorPolygon: seedRect(7, 2.2) } }),
    ]);
  const ids = { spaceAId: 'a', spaceBId: 'b' };

  it('a counted count replaces the rise / 0.175 estimate in the seeded stair; without evidence the estimate stays', () => {
    const plain = seedStairParams(scene(), ids)!;
    expect(plain).not.toBeNull();
    const seeded = seedStairParams(scene([stairEvidenceFixture(S15, RISE, { seed: 5, floorPatch: true, upperFloor: true })]), ids)!;
    expect(seeded).not.toBeNull();
    expect(seeded.type).toBe('STRAIGHT');
    expect(seeded.riserCount).toBe(15);
    expect(plain.riserCount).not.toBe(15);
    expect(Math.abs(seeded.treadDepth - 0.27)).toBeLessThan(0.03); // the going measured along the run
  });
});
