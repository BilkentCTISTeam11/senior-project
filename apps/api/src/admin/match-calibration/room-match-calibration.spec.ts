import { describe, expect, it } from 'vitest';
import {
  approxSizeBands, CALIBRATION_EXCLUDED_REASON_CODES, isCalibrationReason, clopperPearsonLower, dedupeObjects, deriveFamily, deriveThresholds, exportRow, familyOf, isAutoPopulationRow, isMatchOnlyKey, MIN_N, populationOf,
  r1MarginSweep, r1TermTable, rankingStats, smallestThreshold, thresholdDigest, type CalibrationLabel, type LabelRow,
} from './room-match-calibration';

let seq = 0;
const row = (score: number, label: CalibrationLabel, over: Partial<LabelRow> = {}): LabelRow => {
  seq++;
  return {
    id: `l${String(seq).padStart(4, '0')}`, matcherVersion: 'v1', roomId: 'room1', runId: 'run1', capturedId: `o${seq}`, groupId: null, category: 'seating.chair', family: 'seating', productId: 'p1', rank: 1, score,
    basis: 'photo', appearanceScored: true, fits: true, approximate: false, tier: 'CHOOSE', label, labelledAt: '2026-11-14T10:00:00.000Z', components: { size: 0.9, appearance: 0.7 }, sizeDeltaCm: { w: 1, d: 2, h: 3 }, ...over,
  };
};
const many = (specs: [number, CalibrationLabel][], over: Partial<LabelRow> = {}) => specs.map(([s, l]) => row(s, l, over));

describe('familyOf / isMatchOnlyKey', () => {
  it('takes the first segment and refuses odd input', () => {
    expect(familyOf('seating.chair')).toBe('seating');
    expect(familyOf('Tables')).toBe('tables');
    expect(familyOf('')).toBe('unknown');
    expect(familyOf('../x.y')).toBe('unknown');
  });
  it('marks kitchen, decor and cushions as match-only', () => {
    for (const k of ['kitchen.sink', 'kitchen', 'decor.candle', 'textiles.cushion']) expect(isMatchOnlyKey(k)).toBe(true);
    for (const k of ['seating.chair', 'tables.side', 'textiles.curtain']) expect(isMatchOnlyKey(k)).toBe(false);
  });
});

describe('smallestThreshold', () => {
  const pts = (arr: [number, boolean][]) => arr.map(([score, positive]) => ({ score, positive }));
  it('is the smallest observed score with precision >= 0.9 and n >= 5', () => {
    // 0.50 F, 0.60 F, then five positives from 0.70 up: T = 0.70 (precision 1.0, n 5); 0.60 would give 5/6 = 0.83
    expect(smallestThreshold(pts([[0.5, false], [0.6, false], [0.7, true], [0.75, true], [0.8, true], [0.85, true], [0.9, true]]))).toBe(0.7);
  });
  it('accepts exactly minN and refuses minN - 1', () => {
    expect(smallestThreshold(pts([[0.7, true], [0.71, true], [0.72, true], [0.73, true], [0.74, true]]))).toBe(0.7);
    expect(smallestThreshold(pts([[0.7, true], [0.71, true], [0.72, true], [0.73, true]]))).toBeNull();
  });
  it('allows one miss in ten (precision exactly 0.9) and not two', () => {
    const ten = (misses: number) => pts(Array.from({ length: 10 }, (_, i) => [0.7 + i * 0.01, i >= misses] as [number, boolean]));
    expect(smallestThreshold(ten(1))).toBe(0.7);
    expect(smallestThreshold(ten(2))).toBeGreaterThan(0.7); // skips the low pocket
  });
  it('handles non-monotone precision: the smallest qualifying score, not the best one', () => {
    // 0.60 T, 0.65 T, 0.70 F, 0.75 T, 0.80 T, 0.85 T, 0.90 T, 0.95 T, 0.99 T: at 0.60 precision 8/9 = 0.889 fails; at 0.65 8/8 = 1 is wrong (0.70 is F): 7/8 = 0.875; at 0.70 6/7; at 0.75 6/6
    expect(smallestThreshold(pts([[0.6, true], [0.65, true], [0.7, false], [0.75, true], [0.8, true], [0.85, true], [0.9, true], [0.95, true], [0.99, true]]))).toBe(0.75);
  });
  it('is null when everything is DIFFERENT', () => {
    expect(smallestThreshold(pts(Array.from({ length: 8 }, (_, i) => [0.7 + i * 0.01, false] as [number, boolean])))).toBeNull();
  });
  it('is fast enough for thousands of labels (suffix scan)', () => {
    const big = Array.from({ length: 4000 }, (_, i) => ({ score: i / 4000, positive: i % 7 !== 0 }));
    const t0 = Date.now();
    smallestThreshold(big);
    expect(Date.now() - t0).toBeLessThan(200);
  });
  it('treats equal scores as one step (a tie is taken or left together)', () => {
    expect(smallestThreshold(pts([[0.7, true], [0.7, true], [0.7, true], [0.7, true], [0.7, false]]), 5, 0.9)).toBeNull();
  });
});

describe('clopperPearsonLower', () => {
  it('matches the closed form for k = n and known tables', () => {
    expect(clopperPearsonLower(29, 29)).toBeCloseTo(Math.pow(0.05, 1 / 29), 6);
    expect(clopperPearsonLower(29, 29)).toBeGreaterThanOrEqual(0.9);
    expect(clopperPearsonLower(28, 28)).toBeLessThan(0.9); // 28 straight successes are not enough
    expect(clopperPearsonLower(0, 10)).toBe(0);
    expect(clopperPearsonLower(5, 5)).toBeCloseTo(0.5493, 3);
    // exact one-sided 95 % lower bound for 9 of 10 is 0.6058 (tables)
    expect(clopperPearsonLower(9, 10)).toBeCloseTo(0.6058, 3);
    expect(clopperPearsonLower(45, 50)).toBeCloseTo(0.80117, 3); // independent exact binomial bisection
  });
});

describe('deriveFamily: threshold, leave-one-out, status', () => {
  it('insufficient under minN, no-threshold when precision never reaches 0.9', () => {
    expect(deriveFamily('seating', many([[0.8, 'SAME'], [0.9, 'SAME']])).status).toBe('insufficient');
    const bad = deriveFamily('seating', many(Array.from({ length: 8 }, (_, i) => [0.7 + i * 0.01, i % 2 ? 'SAME' : 'DIFFERENT'] as [number, CalibrationLabel])));
    expect(bad.status).toBe('no-threshold');
    expect(bad.tAuto).toBeNull();
  });
  it('ok with a threshold, coverage, precision and LOO numbers', () => {
    const rows = many([[0.5, 'DIFFERENT'], [0.6, 'DIFFERENT'], [0.7, 'SAME'], [0.75, 'SIMILAR'], [0.8, 'SAME'], [0.85, 'SAME'], [0.9, 'SIMILAR'], [0.95, 'SAME']]);
    const rep = deriveFamily('seating', rows);
    expect(rep).toMatchObject({ status: 'ok', tAuto: 0.7, n: 8, nAtT: 6, precisionAtT: 1, coverage: 0.75, same: 4, similar: 2, different: 2 });
    expect(rep.precisionSameOnlyAtT).toBeCloseTo(4 / 6, 3);
    expect(rep.looN).toBeGreaterThan(0);
    expect(rep.looPrecision).toBe(1);
    expect(rep.publicEligible).toBe(false); // 6 of 6 is far from the 29 successes the bound needs
  });
  it('exactly minN straight successes is unconfirmed: nothing is left to check leave-one-out, so no threshold; minN + 1 is enough', () => {
    const rep = deriveFamily('seating', many(Array.from({ length: MIN_N }, (_, i) => [0.7 + i * 0.01, 'SAME'] as [number, CalibrationLabel])));
    expect(rep.status).toBe('unconfirmed');
    expect(rep.tAuto).toBeNull();
    const six = deriveFamily('seating', many(Array.from({ length: MIN_N + 1 }, (_, i) => [0.7 + i * 0.01, 'SAME'] as [number, CalibrationLabel])));
    expect(six).toMatchObject({ status: 'ok', tAuto: 0.7, looN: MIN_N });
  });
  it('a single wrong object at the top leaves too little held-out evidence: unconfirmed, no threshold', () => {
    const rows = many(Array.from({ length: 10 }, (_, i) => [0.7 + i * 0.01, i === 9 ? 'DIFFERENT' : 'SAME'] as [number, CalibrationLabel]));
    expect(deriveFamily('seating', rows)).toMatchObject({ status: 'unconfirmed', tAuto: null, precisionAtT: 0.9, looN: 1, looPrecision: 0 });
  });
  it('unstable: the point rule passes at exactly 0.9, but held-out decisions are only 0.857 right', () => {
    const rows = many(Array.from({ length: 20 }, (_, i) => [0.7 + i * 0.01, i === 5 || i === 19 ? 'DIFFERENT' : 'SAME'] as [number, CalibrationLabel]));
    expect(deriveFamily('seating', rows)).toMatchObject({ status: 'unstable', tAuto: null, precisionAtT: 0.9, looN: 14, looPrecision: 0.8571 });
  });
});

describe('population: what may enter a T_auto derivation', () => {
  const good = () => row(0.8, 'SAME');
  it('keeps the gate population and excludes each other kind', () => {
    expect(isAutoPopulationRow(good(), 'v1')).toBe(true);
    expect(isAutoPopulationRow(row(0.8, 'SAME', { matcherVersion: 'v0' }), 'v1')).toBe(false);
    expect(isAutoPopulationRow(row(0.8, 'SAME', { rank: 2 }), 'v1')).toBe(false);
    expect(isAutoPopulationRow(row(0.8, 'SAME', { basis: 'size' }), 'v1')).toBe(false);
    expect(isAutoPopulationRow(row(0.8, 'SAME', { fits: false }), 'v1')).toBe(false);
    expect(isAutoPopulationRow(row(0.8, 'SAME', { appearanceScored: false }), 'v1')).toBe(false); // a vendor product without a vector
    expect(isAutoPopulationRow(row(0.8, 'SAME', { approximate: true }), 'v1')).toBe(false);
    expect(isAutoPopulationRow(row(0.8, 'SAME', { tier: 'GENERIC' }), 'v1')).toBe(false);
    expect(isAutoPopulationRow(row(0.8, 'SAME', { category: 'kitchen.sink', family: 'kitchen' }), 'v1')).toBe(false);
    expect(isAutoPopulationRow(row(0.8, 'SKIP'), 'v1')).toBe(false);
    expect(isAutoPopulationRow(row(Number.NaN, 'SAME'), 'v1')).toBe(false);
  });
  it('reports the embedders of the population so a mixed set can be refused', () => {
    const rows = [...many(Array.from({ length: 6 }, (_, i) => [0.7 + i * 0.01, 'SAME'] as [number, CalibrationLabel]), { embedder: 'siglip2-base@a' }), row(0.9, 'SAME', { embedder: 'siglip2-base@b' })];
    expect(deriveThresholds(rows, 'v1').scoring.embedders).toEqual(['siglip2-base@a', 'siglip2-base@b']);
  });
  it('counts an object once even when two runs of one version labelled it (newest label wins)', () => {
    const a = row(0.8, 'DIFFERENT', { capturedId: 'x', runId: 'r1', labelledAt: '2026-11-14T10:00:00.000Z' });
    const b = row(0.82, 'SAME', { capturedId: 'x', runId: 'r2', labelledAt: '2026-11-14T11:00:00.000Z' });
    const out = dedupeObjects([a, b]);
    expect(out).toHaveLength(1);
    expect(out[0]!.label).toBe('SAME');
  });
  it('the newest label decides: a newer SKIP or a newer ineligible row removes the object, an older eligible one is not kept', () => {
    const six = many(Array.from({ length: 6 }, (_, i) => [0.7 + i * 0.01, 'SAME'] as [number, CalibrationLabel]));
    const target = six[0]!;
    const newerSkip = row(0.7, 'SKIP', { roomId: target.roomId, capturedId: target.capturedId, labelledAt: '2026-11-14T12:00:00.000Z' });
    expect(deriveThresholds([...six, newerSkip], 'v1').overall.n).toBe(5);
    const newerApprox = row(0.7, 'DIFFERENT', { roomId: target.roomId, capturedId: target.capturedId, approximate: true, labelledAt: '2026-11-14T12:00:00.000Z' });
    expect(deriveThresholds([...six, newerApprox], 'v1').overall.n).toBe(5);
    expect(populationOf([...six, newerSkip], 'v1')).toHaveLength(5);
  });
  it('never mixes matcher versions and proposes nothing from SIZE-basis rows', () => {
    const rows = [...many(Array.from({ length: 12 }, (_, i) => [0.7 + i * 0.01, 'SAME'] as [number, CalibrationLabel]), { basis: 'size' }), ...many(Array.from({ length: 12 }, (_, i) => [0.7 + i * 0.01, 'SAME'] as [number, CalibrationLabel]), { matcherVersion: 'v0' })];
    const rep = deriveThresholds(rows, 'v1');
    expect(rep.tAuto).toEqual({});
    expect(rep.photoRows).toBe(0);
    expect(rep.excluded.sizeBasis).toBe(12);
    expect(rep.overall).toEqual({ n: 0, autoN: 0, coverage: null, precision: null });
  });
});

describe('deriveThresholds: families, pooled coverage, digest', () => {
  const rows = [
    ...many(Array.from({ length: 10 }, (_, i) => [0.7 + i * 0.02, i < 1 ? 'DIFFERENT' : 'SAME'] as [number, CalibrationLabel]), { category: 'seating.chair', family: 'seating' }),
    ...many(Array.from({ length: 7 }, (_, i) => [0.7 + i * 0.02, 'DIFFERENT'] as [number, CalibrationLabel]), { category: 'tables.coffee', family: 'tables' }),
    ...many([[0.9, 'SAME']], { category: 'storage.shelf', family: 'storage' }),
  ];
  it('derives per family, counts SKIP apart, pools coverage over families with a threshold', () => {
    const withSkip = [...rows, row(0.9, 'SKIP', { category: 'storage.shelf', family: 'storage' })];
    const rep = deriveThresholds(withSkip, 'v1');
    expect(rep.families.map((f) => [f.family, f.status])).toEqual([['seating', 'ok'], ['storage', 'insufficient'], ['tables', 'no-threshold']]);
    expect(rep.families.find((f) => f.family === 'storage')!.skipped).toBe(1);
    expect(Object.keys(rep.tAuto)).toEqual(['seating']);
    expect(rep.overall.n).toBe(18);
    expect(rep.overall.autoN).toBeGreaterThan(0);
    expect(rep.overall.precision).toBe(0.9);
  });
  it('the digest is stable, order independent and changes with a label, a score or the params', () => {
    const d1 = thresholdDigest('v1', populationOf(rows, 'v1'));
    expect(thresholdDigest('v1', populationOf([...rows].reverse(), 'v1'))).toBe(d1);
    expect(deriveThresholds(rows, 'v1').digest).toBe(d1);
    const flipped = rows.map((r, i) => (i === 3 ? { ...r, label: 'DIFFERENT' as const } : r));
    expect(deriveThresholds(flipped, 'v1').digest).not.toBe(d1);
    expect(thresholdDigest('v1', populationOf(rows, 'v1'), 6)).not.toBe(d1);
  });
});

describe('ranking, approximate bands and tuning sweeps', () => {
  it('top-1, best-of-3 and bands', () => {
    const o1 = [row(0.8, 'SAME', { capturedId: 'a', rank: 1 }), row(0.7, 'DIFFERENT', { capturedId: 'a', rank: 2 })];
    const o2 = [row(0.65, 'DIFFERENT', { capturedId: 'b', rank: 1 }), row(0.6, 'SIMILAR', { capturedId: 'b', rank: 2 })];
    const s = rankingStats([...o1, ...o2], 'v1');
    expect(s.families[0]).toMatchObject({ family: 'seating', objects: 2, top1Positive: 0.5, bestOf3Positive: 1, meanFirstPositiveRank: 1.5 });
    const band = s.bands.find((b) => b.basis === 'photo' && b.from === 0.8)!;
    expect(band).toMatchObject({ n: 1, positive: 1, precision: 1 });
  });
  it('approximate size bands count positives and DIFFERENT by the size component', () => {
    const rows = [row(0.5, 'SAME', { approximate: true, components: { size: 0.52 } }), row(0.5, 'DIFFERENT', { approximate: true, components: { size: 0.55 } }), row(0.5, 'DIFFERENT', { approximate: true, components: { size: 0.31 } })];
    const bands = approxSizeBands(rows, 'v1');
    expect(bands.find((b) => b.from === 0.5)).toMatchObject({ n: 1, positive: 1 });
    expect(bands.find((b) => b.from === 0.55)).toMatchObject({ n: 1, different: 1 });
    expect(bands.find((b) => b.from === 0.3)).toMatchObject({ n: 1, different: 1 });
  });
  it('B5: a LOW_QUALITY entry is kept out of the calibration tasks (its size is a guess); every other reason is kept', () => {
    expect(CALIBRATION_EXCLUDED_REASON_CODES).toEqual(['LOW_QUALITY']);
    expect(isCalibrationReason('LOW_QUALITY')).toBe(false);
    for (const code of ['MATCH', 'BELOW_THRESHOLD', 'DOES_NOT_FIT', 'AUTO', 'AUTO_SIZE', undefined, null, 7]) expect(isCalibrationReason(code), String(code)).toBe(true);
  });
  it('R1 margin sweep and term table', () => {
    const H = 'appliances.range_hood' as const;
    const AC = 'climate.air_conditioner' as const;
    const samples = [
      { score: 2.5, answer: AC, evidence: [{ term: 'acObject', value: 1 }, { term: 'noCooktop', value: 1 }] },
      { score: -2, answer: H, evidence: [{ term: 'noCooktop', value: -1 }] },
      { score: 2.2, answer: H, evidence: [{ term: 'noCooktop', value: 1 }] },
      { score: 0.4, answer: AC, evidence: [] },
    ];
    const sweep = r1MarginSweep(samples, [1, 2, 3]);
    expect(sweep[0]).toEqual({ margin: 1, decided: 3, correct: 2, wrong: 1, stillAsked: 1 });
    expect(sweep[1]).toEqual({ margin: 2, decided: 3, correct: 2, wrong: 1, stillAsked: 1 });
    expect(sweep[2]).toEqual({ margin: 3, decided: 0, correct: 0, wrong: 0, stillAsked: 4 });
    expect(r1TermTable(samples).find((t) => t.term === 'noCooktop')).toEqual({ term: 'noCooktop', hoodN: 2, hoodMean: 0, acN: 1, acMean: 1 });
  });
});

describe('exportRow', () => {
  it('holds ids, numbers and enums only', () => {
    const r = exportRow({ ...row(0.8, 'SAME'), pass: 'PHOTO' }, { state: 'accepted', source: 'design' });
    expect(Object.keys(r)).not.toContain('name');
    expect(r).toMatchObject({ pass: 'PHOTO', score: 0.8, size: 0.9, appearance: 0.7, sizeDeltaWCm: 1, label: 'SAME', reviewState: 'accepted', matchOnly: false });
    for (const v of Object.values(r)) expect(typeof v === 'string' ? !/https?:|u\/[0-9a-f-]{8}/.test(v) : true).toBe(true);
  });
});
