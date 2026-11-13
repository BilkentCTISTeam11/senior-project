import { describe, expect, it } from 'vitest';
import { StairEvidenceSchema, type StairEvidence, type StairEvidencePatch, type StairParams } from '@keyif/scene-schema';
import { fixtureItems, stairEvidenceFixture, type FixtureOptions } from './stairEvidenceFixture';
import {
  STAIR_EVIDENCE_RISE_UNCERTAINTY,
  STAIR_EVIDENCE_SCALE_BIAS,
  stairEvidenceFitPoor,
  stairEvidenceSummary,
  stairRiserCandidates,
  type StairEvidenceSummary,
} from './stairEvidence';

/**
 * LV-6a: the summary of synthetic evidence (`stairEvidenceFixture`: elevation noise sigma 5 mm, a rigid offset of +-5 cm per patch
 * and +-1 cm per hull vertex, seeded). Spec: docs/tasks/mobile/LV-6-stair-evidence.md section 5 and 11.
 */
const RISE = 3.258; // the owner's floor-to-floor; 15 risers of 21.72 cm
const straight = (n: number, tread = 0.25): StairParams => ({ version: 1, type: 'STRAIGHT', origin: [1, 5], direction: 0, width: 0.9, riserCount: n, treadDepth: tread });
const S15 = straight(15);
const U_LANDING: StairParams = { version: 2, type: 'U', turn: 'LEFT', width: 0.9, riserCount: 15, treadDepth: 0.25, flightSplit: 7, landingDepth: 0.9, flightGap: 0.1, origin: [1, 5], direction: 0, landing: { kind: 'LANDING' } };
const OWNER: StairParams = {
  version: 2, type: 'U', turn: 'LEFT', width: 1, riserCount: 15, treadDepth: 0.15, flightSplit: 3, landingDepth: 1.01, flightGap: 0.5,
  origin: [0.6, 0], direction: -Math.PI / 2, landing: { kind: 'WINDERS', winderCount: 4 }, well: { mode: 'COLUMN', column: { size: 0.4, shape: 'ROUND' } },
};
const ALL: FixtureOptions = { floorPatch: true, upperFloor: true };
const ev = (p: StairParams, rise: number, o: FixtureOptions = {}) => stairEvidenceFixture(p, rise, o);
const codes = (s: StairEvidenceSummary) => s.reasons.map((r) => r.code);
const seeds = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const upTo = (n: number): FixtureOptions['seen'] => (i) => i.rung <= n;
const patch = (elevation: number, centre: [number, number], area = 0.2): StairEvidencePatch => ({
  elevation, mad: 0.004, area, samples: 100, hull: [[centre[0] - 0.4, centre[1] - 0.1], [centre[0] + 0.4, centre[1] - 0.1], [centre[0] + 0.4, centre[1] + 0.1], [centre[0] - 0.4, centre[1] + 0.1]], centre,
});
const bare = (patches: StairEvidencePatch[], over: Partial<StairEvidence> = {}): StairEvidence => ({
  version: 1, roi: [[0, 0], [5, 0], [5, 5], [0, 5]], patches, cells: 10, roiCells: 100, extractor: 'lv6-test', ...over,
});
/** Numbers of the summary must be finite whatever the input. */
const allFinite = (s: StairEvidenceSummary) => {
  const nums = [s.z0, s.meanRiser, s.sigmaRiser, s.going, s.goingSpread, s.goingTreads, s.width, s.topDiffers, ...s.runs.flatMap((r) => [r.going, ...r.heading])].filter((v): v is number => v !== undefined);
  return nums.every(Number.isFinite);
};

describe('the synthetic fixtures are valid evidence', () => {
  it('pass the schema (at most 8 hull vertices, finite numbers)', () => {
    for (const p of [S15, U_LANDING, OWNER]) for (const seed of seeds(5)) expect(StairEvidenceSchema.safeParse(ev(p, RISE, { seed, ...ALL })).success).toBe(true);
  });
});

describe('stairEvidenceSummary: the ladder and the riser count', () => {
  it('floor, every tread and the top seen: counted, with the mean riser, z0 and the notes', () => {
    const s = stairEvidenceSummary(ev(S15, RISE, { seed: 3, ...ALL }), RISE);
    expect(s.observed).toBe(true);
    expect(s.floorSeen).toBe(true);
    expect(s.count).toEqual({ kind: 'counted', value: 15 });
    expect(s.meanRiser!).toBeCloseTo(RISE / 15, 2);
    expect(s.sigmaRiser!).toBeGreaterThan(0);
    expect(s.treadsSeen).toBe(14);
    expect(s.reasons).toContainEqual({ code: 'EVIDENCE_RISERS_COUNTED', value: 15 });
    expect(Math.abs(s.z0)).toBeLessThan(0.02);
    expect(allFinite(s)).toBe(true);
  });

  it('counted on at least 90 % of 60 seeds (a patch off by 1.5 cm drops a rung), and then always 15', () => {
    const kinds = seeds(60).map((seed) => stairEvidenceSummary(ev(S15, RISE, { seed, ...ALL }), RISE).count);
    const counted = kinds.filter((k) => k.kind === 'counted');
    expect(counted.length).toBeGreaterThanOrEqual(54);
    expect(counted.every((k) => k.value === 15)).toBe(true);
    expect(kinds.every((k) => k.kind !== 'derived' || k.value === 15)).toBe(true);
  });

  it('outliers break nothing: a bench top, a duplicate height, a cupboard, a second patch at a tread height', () => {
    const tread4 = RISE / 15 * 4;
    for (const seed of seeds(20)) {
      const plain = stairEvidenceSummary(ev(S15, RISE, { seed, ...ALL }), RISE);
      const noisy = stairEvidenceSummary(
        ev(S15, RISE, {
          seed,
          ...ALL,
          extra: [
            { elevation: 0.5, centre: [3, 3], half: [0.8, 0.3] }, // a bench top between rungs 2 and 3
            { elevation: tread4, centre: [4, 7], half: [0.1, 0.1] }, // a smaller patch at rung 4's height
            { elevation: 1.05, centre: [0, 0], half: [0.5, 0.3] }, // a cupboard
          ],
        }),
        RISE,
      );
      expect(noisy.count).toEqual(plain.count);
      expect(noisy.meanRiser).toBeCloseTo(plain.meanRiser!, 6);
      expect(noisy.observed).toBe(true);
    }
  });

  it('the half-height ladder is refused: the riser is 20 / 22 cm, never 10 / 11 cm', () => {
    for (const [riser, n] of [[0.2, 12], [0.22, 12]] as const) {
      for (const seed of seeds(10)) {
        const s = stairEvidenceSummary(ev(straight(n), riser * n, { seed, ...ALL }), riser * n);
        expect(s.meanRiser!).toBeCloseTo(riser, 2);
      }
    }
  });

  it('one empty rung does not break the chain; the going counts rung numbers, not patches; the count is not offered as counted', () => {
    for (const seed of seeds(15)) {
      const s = stairEvidenceSummary(ev(S15, RISE, { seed, ...ALL, seen: (i) => i.rung !== 5 }), RISE);
      expect(s.observed).toBe(true);
      expect(s.count.kind).not.toBe('counted'); // every rung 1 ... n must be occupied
      expect(s.meanRiser!).toBeCloseTo(RISE / 15, 2);
      expect(s.runs).toHaveLength(1);
      expect(Math.abs(s.going! - 0.25)).toBeLessThan(0.03);
    }
    // Two empty rungs in a row end the chain: the longer part (rungs 7 ... 14 and the top) is the ladder.
    const s = stairEvidenceSummary(ev(S15, RISE, { seed: 2, ...ALL, seen: (i) => i.rung !== 5 && i.rung !== 6 }), RISE);
    expect(s.count.kind).not.toBe('counted');
  });

  it('an off first and last riser stay in the chain (3 cm) and are noted', () => {
    const base = ev(S15, RISE, { seed: 4, ...ALL, elevSigma: 0 });
    const patches = base.patches.map((p) => ({ ...p, elevation: Math.abs(p.elevation - RISE / 15) < 0.01 ? p.elevation + 0.025 : Math.abs(p.elevation - RISE) < 0.01 ? p.elevation - 0.025 : p.elevation }));
    const s = stairEvidenceSummary({ ...base, patches }, RISE);
    expect(s.count).toEqual({ kind: 'counted', value: 15 });
    const note = s.reasons.find((r) => r.code === 'EVIDENCE_END_RISER_DIFFERS');
    expect(note).toBeDefined();
    expect(note!.value!).toBeGreaterThan(0.015);
    expect(note!.value!).toBeLessThan(0.035);
    // The interior ladder is not disturbed by the two ends.
    expect(s.meanRiser!).toBeCloseTo(RISE / 15, 3);
    // A clean ladder has no such note.
    expect(codes(stairEvidenceSummary(ev(S15, RISE, { seed: 4, ...ALL, elevSigma: 0 }), RISE))).not.toContain('EVIDENCE_END_RISER_DIFFERS');
  });

  it('a landing in the middle is one rung, exempt from the plan check and out of the going', () => {
    const items = fixtureItems(U_LANDING, RISE);
    const landingRung = items.find((i) => i.kind === 'landing')!.rung;
    expect(landingRung).toBe(7);
    for (const seed of seeds(30)) {
      const s = stairEvidenceSummary(ev(U_LANDING, RISE, { seed, ...ALL }), RISE);
      expect(s.observed).toBe(true);
      expect(s.runs.length).toBeGreaterThanOrEqual(1);
      expect(s.runs.every((r) => !r.rungs.includes(landingRung))).toBe(true);
      expect(Math.abs(s.going! - 0.25)).toBeLessThan(0.03);
      if (s.count.kind === 'counted') expect(s.count.value).toBe(15);
      // Counted or not, the landing is never a tread: at most 13 treads (rungs 1 ... 14 without the landing).
      expect(s.treadsSeen).toBeLessThanOrEqual(13);
    }
  });

  it('a U seen only up to its mid landing is not counted: EVIDENCE_TOP_UNCERTAIN', () => {
    for (const seed of seeds(20)) {
      const s = stairEvidenceSummary(ev(U_LANDING, RISE, { seed, floorPatch: true, seen: upTo(7) }), RISE);
      expect(s.observed).toBe(true);
      expect(s.count.kind).not.toBe('counted');
      expect(codes(s)).toContain('EVIDENCE_TOP_UNCERTAIN');
      expect(s.count.value).toBeUndefined();
    }
  });

  it('an unknown rise counts and derives nothing, the mean riser is still reported', () => {
    for (const rise of [null, Number.NaN, 0, -1, Infinity]) {
      const s = stairEvidenceSummary(ev(S15, RISE, { seed: 1, ...ALL }), rise);
      expect(s.observed).toBe(true);
      expect(s.count).toEqual({ kind: 'none' });
      expect(s.meanRiser!).toBeCloseTo(RISE / 15, 2);
      expect(codes(s).filter((c) => c.startsWith('EVIDENCE_RISERS'))).toEqual([]);
    }
  });

  it('a counted stair whose top differs from the home rise by more than 3 cm adds EVIDENCE_RISE_DIFFERS (the rise is not replaced)', () => {
    const s = stairEvidenceSummary(ev(S15, RISE, { seed: 1, ...ALL, elevSigma: 0 }), RISE + 0.08);
    expect(s.count).toEqual({ kind: 'counted', value: 15 });
    expect(s.reasons).toContainEqual({ code: 'EVIDENCE_RISE_DIFFERS', value: expect.closeTo(0.08, 2) });
    expect(s.topDiffers!).toBeCloseTo(-0.08, 2);
    const near = stairEvidenceSummary(ev(S15, RISE, { seed: 1, ...ALL, elevSigma: 0 }), RISE + 0.02);
    expect(codes(near)).not.toContain('EVIDENCE_RISE_DIFFERS');
    expect(near.topDiffers).toBeUndefined();
  });

  it('derived: 9 treads seen, exactly one count fits the home rise', () => {
    for (const seed of seeds(20)) {
      const s = stairEvidenceSummary(ev(S15, RISE, { seed, seen: upTo(9) }), RISE);
      expect(s.floorSeen).toBe(false);
      if (s.count.kind === 'derived') expect(s.count.value).toBe(15);
      expect(s.count.kind).not.toBe('counted');
    }
    const s = stairEvidenceSummary(ev(S15, RISE, { seed: 1, seen: upTo(9), elevSigma: 0 }), RISE);
    expect(s.count).toEqual({ kind: 'derived', value: 15 });
    expect(s.reasons).toContainEqual({ code: 'EVIDENCE_RISERS_DERIVED', value: 15 });
  });

  it('fewer than 6 interior risers derive nothing (mean riser only)', () => {
    const s = stairEvidenceSummary(ev(S15, RISE, { seed: 1, seen: upTo(7), elevSigma: 0 }), RISE);
    expect(s.observed).toBe(true);
    expect(s.count.kind).toBe('none');
    expect(s.meanRiser!).toBeCloseTo(RISE / 15, 3);
  });

  describe("the owner's band (rise 3.258, 15 risers of 21.7 cm, 9 treads seen, sigma floor 5 mm, k = 6)", () => {
    // Noise-free fixture scaled so that the mean riser takes the given value; u depends on the mean, so no point sits on an edge.
    const at = (meanCm: number) => stairEvidenceSummary(ev(S15, RISE, { seed: 1, seen: upTo(9), elevSigma: 0, posMax: 0.02, scale: meanCm / 100 / (RISE / 15) }), RISE);
    it.each([21.4, 21.6, 21.72, 21.9, 22.1])('%s cm: 15 is the only candidate (derived)', (cm) => {
      expect(at(cm).count).toEqual({ kind: 'derived', value: 15 });
    });
    it.each([21.0, 21.2, 22.3, 22.5])('%s cm: outside the band, ambiguous (or none), never a wrong derived count', (cm) => {
      const s = at(cm);
      expect(['ambiguous', 'none']).toContain(s.count.kind);
      if (s.count.kind === 'ambiguous') {
        expect(s.count.candidates).toContain(15);
        expect(s.count.candidates!.length).toBeGreaterThanOrEqual(2);
        expect(s.reasons).toContainEqual({ code: 'EVIDENCE_RISERS_AMBIGUOUS', value: expect.closeTo(cm / 100, 3) });
      }
    });
  });

  it('the candidates helper: u = 2 sigma + beta mean + delta / n, never below the seen rungs', () => {
    expect(STAIR_EVIDENCE_SCALE_BIAS).toBe(0.02);
    expect(STAIR_EVIDENCE_RISE_UNCERTAINTY).toBe(0.05);
    expect(stairRiserCandidates(RISE, 0.2172, 0.0012)).toEqual([15]);
    expect(stairRiserCandidates(RISE, 0.212, 0.0012)).toEqual([15, 16]);
    expect(stairRiserCandidates(RISE, 0.2172, 0.0012, 16)).toEqual([]);
    expect(stairRiserCandidates(0, 0.2, 0.001)).toEqual([]);
    expect(stairRiserCandidates(RISE, Number.NaN, 0.001)).toEqual([]);
  });
});

describe('stairEvidenceSummary: scale and rise perturbations (50 seeds x 9 stairs per case)', () => {
  const stairs: [StairParams, number][] = [12, 15, 18].map((n) => [straight(n), n * 0.2172]);
  const cases = [{ label: '9 treads', opts: { seen: upTo(9) } }, { label: '10 treads', opts: { seen: upTo(10) } }, { label: 'floor, all treads and top', opts: ALL }] as const;
  const run = (scale: number, riseError: number) => {
    const tally: Record<'counted' | 'derived' | 'ambiguous' | 'none', number> = { counted: 0, derived: 0, ambiguous: 0, none: 0 };
    const wrong: { kind: string; got: number; want: number }[] = [];
    for (const [p, rise] of stairs) for (const c of cases) for (const seed of seeds(50)) {
      const s = stairEvidenceSummary(ev(p, rise, { seed, scale, ...c.opts }), rise + riseError);
      tally[s.count.kind] += 1;
      if ((s.count.kind === 'counted' || s.count.kind === 'derived') && s.count.value !== p.riserCount) wrong.push({ kind: s.count.kind, got: s.count.value!, want: p.riserCount });
    }
    return { tally, wrong };
  };

  it('+-8 cm error of the home rise (no scale error): never a wrong counted or derived count', () => {
    for (const e of [-0.08, 0.08]) {
      const { tally, wrong } = run(1, e);
      expect(wrong).toEqual([]);
      expect(tally.counted + tally.derived).toBeGreaterThan(0);
    }
  });

  it('a scale error within the bound (+-2 %): never a wrong count', () => {
    for (const scale of [0.98, 1.02]) expect(run(scale, 0).wrong).toEqual([]);
  });

  it('+-5 % scale is beyond the bound beta = 2 % (spec 8): a counted count is never wrong, a derived one can be off by one riser', () => {
    // A 5 % scale error moves the mean riser by about one riser's worth of the home rise at 15 risers, so the neighbouring count fits
    // exactly: this is why derived counts are only allowed when the probe shows beta <= 2 % (gate G6-scale).
    for (const scale of [0.95, 1.05]) {
      const { tally, wrong } = run(scale, 0);
      expect(wrong.filter((w) => w.kind === 'counted')).toEqual([]);
      expect(wrong.every((w) => Math.abs(w.got - w.want) === 1)).toBe(true);
      expect(tally.counted + tally.derived + tally.ambiguous + tally.none).toBe(stairs.length * cases.length * 50);
    }
  });
});

describe('stairEvidenceSummary: the going of a straight run', () => {
  it.each([5, 6, 8])('%i treads, +-5 cm centre noise: within 3 cm of the true going (200 seeds)', (n) => {
    const errors: number[] = [];
    let noRun = 0;
    for (const seed of seeds(200)) {
      const s = stairEvidenceSummary(ev(S15, RISE, { seed, seen: upTo(n) }), RISE);
      if (s.going === undefined) noRun++;
      else errors.push(s.going - 0.25);
    }
    expect(Math.max(...errors.map(Math.abs))).toBeLessThanOrEqual(0.03);
    expect(noRun).toBeLessThanOrEqual(10); // the run rule can lose a flight to the noise: then the guess stays
    expect(Math.abs(errors.reduce((a, b) => a + b, 0) / errors.length)).toBeLessThan(0.005); // no bias
  });

  it('4 treads are no run', () => {
    const s = stairEvidenceSummary(ev(S15, RISE, { seed: 1, seen: upTo(4) }), RISE);
    expect(s.runs).toEqual([]);
    expect(s.going).toBeUndefined();
    expect(s.observed).toBe(false); // fewer than 5 treads: not a stair
  });

  it('two runs: the average weighted by tread count, the spread reported; the width is the median across the run', () => {
    const s = stairEvidenceSummary(ev(U_LANDING, RISE, { seed: 7, ...ALL, elevSigma: 0, posMax: 0.005, vertexMax: 0 }), RISE);
    expect(s.runs).toHaveLength(2);
    const total = s.runs.reduce((a, r) => a + r.rungs.length, 0);
    expect(s.going!).toBeCloseTo(s.runs.reduce((a, r) => a + r.going * r.rungs.length, 0) / total, 9);
    expect(s.goingSpread!).toBeCloseTo(Math.abs(s.runs[0]!.going - s.runs[1]!.going), 9);
    expect(s.goingTreads).toBe(total);
    expect(s.width!).toBeCloseTo(0.9, 1);
  });

  it('a stair of 40 cm goings is measured as such', () => {
    const s = stairEvidenceSummary(ev(straight(15, 0.4), RISE, { seed: 1, seen: upTo(8), vertexMax: 0 }), RISE);
    expect(Math.abs(s.going! - 0.4)).toBeLessThan(0.03);
  });

  it('unequal spacing is not a flight of equal treads: no going (the stair is still observed)', () => {
    const xs = [1, 1.14, 1.54, 1.68, 2.08, 2.22]; // inside the ROI, away from its boundary
    const e = bare(xs.map((x, i) => ({ ...patch(0.2 * (i + 1), [x, 1]), hull: [[x - 0.07, 0.5], [x + 0.07, 0.5], [x + 0.07, 1.5], [x - 0.07, 1.5]] as StairEvidencePatch['hull'] })));
    const s = stairEvidenceSummary(e, null);
    expect(s.observed).toBe(true);
    expect(s.runs).toEqual([]);
    expect(s.going).toBeUndefined();
  });
});

describe('stairEvidenceSummary: what is not a stair', () => {
  it('a 3-step podium and stacked shelves are not observed', () => {
    const podium = stairEvidenceSummary(ev(straight(4), 0.7, { seed: 1, ...ALL }), 0.7);
    expect(podium.observed).toBe(false);
    expect(codes(podium)).toEqual(['EVIDENCE_NOT_OBSERVED']);
    expect(podium.count.kind).toBe('none');
    const shelves = bare([0.2, 0.4, 0.6, 0.8, 1.0, 1.2].map((e, i) => patch(e + 0.002 * i, [2 + 0.02 * i, 2])));
    const s = stairEvidenceSummary(shelves, 2.4);
    expect(s.observed).toBe(false);
    expect(codes(s)).toEqual(['EVIDENCE_NOT_OBSERVED']);
  });

  it('a 5-tread terrace stair is observed (and counted at 6 risers); 4 treads are not', () => {
    const terrace = straight(6);
    const s = stairEvidenceSummary(ev(terrace, 1.05, { seed: 1, ...ALL }), 1.05);
    expect(s.observed).toBe(true);
    expect(s.treadsSeen).toBe(5);
    expect(s.count).toEqual({ kind: 'counted', value: 6 });
    expect(stairEvidenceSummary(ev(straight(5), 0.875, { seed: 1, ...ALL }), 0.875).observed).toBe(false);
  });

  it('garbage in, a summary out: empty, floor only, duplicate elevations, absurd and non-finite numbers', () => {
    const cases: StairEvidence[] = [
      bare([]),
      bare([patch(0, [1, 1], 1)]),
      bare([patch(0.2, [1, 1]), patch(0.2, [1, 1]), patch(0.2, [1, 1]), patch(0.2, [1, 1]), patch(0.2, [1, 1]), patch(0.2, [1, 1])]),
      bare([patch(1e9, [0, 0]), patch(-5, [0, 0]), patch(0.2, [1e9, -1e9]), patch(1e-12, [0, 0]), patch(0.3, [0, 0], 1e9)]),
      bare([patch(Number.NaN, [0, 0]), patch(0.2, [Number.NaN, 0]), { ...patch(0.4, [0, 0]), hull: [] }]),
      bare(Array.from({ length: 60 }, (_, i) => patch(0.1 + i * 0.013, [i * 0.1, (i * 7) % 3]))),
      bare([patch(0.217, [1, 1]), patch(0.434, [1.3, 1]), patch(0.651, [1.6, 1]), patch(0.868, [1.9, 1]), patch(1.085, [2.2, 1])], { fit: { wallPeak: Number.NaN, wallMad: 0, floorDelta: Number.NaN } }),
    ];
    for (const e of cases) {
      let s: StairEvidenceSummary | undefined;
      expect(() => (s = stairEvidenceSummary(e, RISE))).not.toThrow();
      expect(allFinite(s!)).toBe(true);
      expect(s!.reasons.every((r) => r.value === undefined || Number.isFinite(r.value))).toBe(true);
    }
    expect(stairEvidenceSummary(bare([]), RISE).observed).toBe(false);
    expect(stairEvidenceSummary(bare([]), RISE).floorSeen).toBe(false);
    expect(stairEvidenceSummary(bare([patch(0.001, [1, 1], 1)]), RISE).floorSeen).toBe(true);
  });
});

describe('stairEvidenceSummary: the fit flag and the vertical zero', () => {
  it('a poor fit is a flag, not a gate: the spacings are still read', () => {
    for (const fit of [{ wallPeak: 0.05, wallMad: 0.01, floorDelta: 0 }, { wallPeak: 0.01, wallMad: 0.05, floorDelta: 0 }, { wallPeak: 0, wallMad: 0, floorDelta: 0, degenerate: true }]) {
      const e = { ...ev(S15, RISE, { seed: 3, ...ALL }), fit };
      const s = stairEvidenceSummary(e, RISE);
      expect(s.fitPoor).toBe(true);
      expect(s.observed).toBe(true);
      expect(s.count).toEqual({ kind: 'counted', value: 15 });
      expect(codes(s)).not.toContain('EVIDENCE_FIT_POOR');
      expect(stairEvidenceFitPoor(e)).toBe(true);
    }
    // No floorDelta gate, no fit at all: not poor.
    const { fit: _fit, ...noFit } = ev(S15, RISE, { seed: 3, ...ALL });
    expect(stairEvidenceSummary(noFit, RISE).fitPoor).toBe(false);
    expect(stairEvidenceFitPoor({ fit: { wallPeak: 0.03, wallMad: 0.03, floorDelta: 0.5 } })).toBe(false);
  });

  it('all patches shifted by +3 cm with a floor patch at +3 cm give the same count and mean riser; z0 follows', () => {
    for (const seed of seeds(15)) {
      const a = stairEvidenceSummary(ev(S15, RISE, { seed, ...ALL, elevSigma: 0 }), RISE);
      const b = stairEvidenceSummary(ev(S15, RISE, { seed, ...ALL, elevSigma: 0, offset: 0.03 }), RISE);
      expect(b.count).toEqual(a.count);
      expect(b.meanRiser!).toBeCloseTo(a.meanRiser!, 9);
      expect(b.z0).toBeCloseTo(a.z0 + 0.03, 9);
      expect(b.floorSeen).toBe(true);
    }
  });

  it('without a floor patch, fit.floorDelta is the zero; without both it is 0', () => {
    const shifted = { ...ev(S15, RISE, { seed: 2, seen: upTo(9), elevSigma: 0, offset: 0.03 }), fit: { wallPeak: 0, wallMad: 0, floorDelta: 0.03 } };
    const plain = stairEvidenceSummary(ev(S15, RISE, { seed: 2, seen: upTo(9), elevSigma: 0 }), RISE);
    const s = stairEvidenceSummary(shifted, RISE);
    expect(s.floorSeen).toBe(false);
    expect(s.z0).toBe(0.03);
    expect(s.count).toEqual(plain.count);
    expect(s.meanRiser!).toBeCloseTo(plain.meanRiser!, 9);
    expect(plain.z0).toBe(0);
  });

  it('a floor patch up to 5 cm off counts as the floor', () => {
    const e = bare([patch(0.045, [0, 0], 0.5)]);
    expect(stairEvidenceSummary(e, RISE).floorSeen).toBe(true);
    expect(stairEvidenceSummary(e, RISE).z0).toBe(0.045);
    expect(stairEvidenceSummary(bare([patch(0.06, [0, 0], 0.5)]), RISE).floorSeen).toBe(false);
    expect(stairEvidenceSummary(bare([patch(0.0, [0, 0], 0.05)]), RISE).floorSeen).toBe(false); // under 0.10 m2
  });
});

describe("the owner's winder turn (U, 4 winders per quarter, round well 0.4, 15 risers)", () => {
  it('passes the plan check without position noise, and with +-1 cm noise on 95 % of 100 seeds', () => {
    const clean = stairEvidenceSummary(ev(OWNER, RISE, { seed: 1, ...ALL, elevSigma: 0, posMax: 0, vertexMax: 0 }), RISE);
    expect(clean.observed).toBe(true);
    expect(clean.treadsSeen).toBe(14);
    // The summary cannot tell winder wedges from flight treads (raw patches): rungs 1 to 5 may read as a run. The reading ignores a
    // going for a winder layout (stairEvidenceReading.test.ts).
    let ok = 0;
    for (const seed of seeds(100)) if (stairEvidenceSummary(ev(OWNER, RISE, { seed, ...ALL, posMax: 0.01 }), RISE).observed) ok++;
    expect(ok).toBeGreaterThanOrEqual(95);
  });

  it('passes with the full +-5 cm position noise too (the plan check is a mean step, so a 15 cm going with noise is not refused pair by pair), whole and seen up to rung 9; counted is 15 or nothing', () => {
    let whole = 0;
    let partial = 0;
    const counts = new Set<number>();
    for (const seed of seeds(100)) {
      const w = stairEvidenceSummary(ev(OWNER, RISE, { seed, ...ALL }), RISE);
      if (w.observed) whole++;
      if (w.count.kind === 'counted') counts.add(w.count.value!);
      if (stairEvidenceSummary(ev(OWNER, RISE, { seed, seen: upTo(9) }), RISE).observed) partial++;
    }
    expect(whole).toBeGreaterThanOrEqual(95);
    expect(partial).toBeGreaterThanOrEqual(95);
    expect([...counts].every((n) => n === 15)).toBe(true);
  });

  it('things stacked in one place are still refused: five shelf tops at stair-like heights over one spot', () => {
    for (const seed of seeds(50)) {
      let r = seed * 2654435761 % 4294967296;
      const rnd = () => ((r = (r * 1664525 + 1013904223) % 4294967296) / 4294967296 - 0.5) * 0.1;
      const shelves = [1, 2, 3, 4, 5, 6].map((i) => patch(i * 0.2, [2 + rnd(), 2 + rnd()]));
      expect(stairEvidenceSummary(bare(shelves), 2.8).observed).toBe(false);
    }
  });
});

describe('review findings (fdc35f01)', () => {
  it('a ladder of more than 40 rungs is never counted as 41', () => {
    const patches: StairEvidencePatch[] = [patch(0, [1, 1], 1.2)];
    for (let i = 1; i <= 40; i++) patches.push(patch(i * 0.1, [1, 1.3 + i * 0.25]));
    patches.push(patch(41 * 0.1, [1, 1.3 + 41 * 0.25 + 0.5], 1.5));
    const s = stairEvidenceSummary(bare(patches), 4.1);
    if (s.count.kind === 'counted' || s.count.kind === 'derived') expect(s.count.value!).toBeLessThanOrEqual(40);
    expect(s.count).not.toEqual({ kind: 'counted', value: 41 });
  });

  it('a counted stair whose riser would not be buildable for the home rise is not counted', () => {
    // 6 rungs of 0.25 m seen whole (floor, treads, landing) but the home says 1.6 m: 26.7 cm risers. Within the 10 cm rise check, not buildable.
    const patches: StairEvidencePatch[] = [patch(0, [1, 1], 1.2)];
    for (let i = 1; i <= 5; i++) patches.push(patch(i * 0.25, [1, 1.3 + i * 0.28]));
    patches.push(patch(1.5, [1, 1.3 + 6 * 0.28 + 0.4], 1.5));
    const s = stairEvidenceSummary(bare(patches), 1.6);
    expect(s.observed).toBe(true);
    expect(s.count.kind).not.toBe('counted');
  });

  it('the result does not depend on the order of the patches', () => {
    for (const seed of seeds(8)) {
      const e = ev(U_LANDING, RISE, { seed, ...ALL });
      const base = JSON.stringify(stairEvidenceSummary(e, RISE));
      for (const k of [1, 2, 3]) {
        const shuffled = e.patches.map((p, i) => ({ p, key: Math.sin((i + 1) * (seed + k) * 12.9898) })).sort((a, b) => a.key - b.key).map((x) => x.p);
        expect(JSON.stringify(stairEvidenceSummary({ ...e, patches: shuffled }, RISE))).toBe(base);
      }
    }
  });

  it('untrusted patches never throw: null, a missing hull, a huge hull, a missing centre', () => {
    const good = ev(S15, RISE, { seed: 1, ...ALL });
    const huge = { ...good.patches[1]!, hull: Array.from({ length: 200000 }, (_, i) => [i, i] as [number, number]) };
    const bad = [null, { elevation: 1 }, { ...good.patches[1]!, hull: undefined }, { ...good.patches[1]!, centre: undefined }, huge] as unknown as StairEvidencePatch[];
    const s = stairEvidenceSummary({ ...good, patches: [...bad, ...good.patches] }, RISE);
    expect(s.observed).toBe(true);
    expect(s.count).toEqual(stairEvidenceSummary(good, RISE).count);
    expect(() => stairEvidenceSummary({ ...good, patches: bad }, RISE)).not.toThrow();
    expect(() => stairEvidenceSummary(null as unknown as StairEvidence, RISE)).not.toThrow();
  });
});

describe('the upper floor of a flight-only box (LV window, replay port)', () => {
  // 8 risers of 0.2 m; the boxes hold only the flight, so the ROI (grown 0.30 m) shows the upper floor as a strip no bigger than a tread.
  const tread = (i: number): StairEvidencePatch => ({ ...patch(0.2 * i, [1.5, 1 + 0.27 * i]), area: 0.24, hull: [[1.0, 0.87 + 0.27 * i], [2.0, 0.87 + 0.27 * i], [2.0, 1.13 + 0.27 * i], [1.0, 1.13 + 0.27 * i]] });
  const roi: StairEvidence['roi'] = [[0.7, 0.4], [2.3, 0.4], [2.3, 3.33], [0.7, 3.33]];
  const floor = patch(0, [1.5, 0.6], 0.5);
  const strip = (zEnd: number): StairEvidencePatch => ({ ...patch(1.6, [1.5, 3.17]), area: 0.26, hull: [[1.0, 3.03], [2.0, 3.03], [2.0, zEnd], [1.0, zEnd]] });

  it('a top strip cut off by the ROI is the top: counted', () => {
    const s = stairEvidenceSummary(bare([floor, ...[1, 2, 3, 4, 5, 6, 7].map(tread), strip(3.31)], { roi }), 1.6);
    expect(s.count).toEqual({ kind: 'counted', value: 8 });
    expect(s.treadsSeen).toBe(7);
  });

  it('the same strip well inside the ROI is just the highest tread: not counted', () => {
    const wide: StairEvidence['roi'] = [[0.7, 0.4], [2.3, 0.4], [2.3, 4.5], [0.7, 4.5]];
    const s = stairEvidenceSummary(bare([floor, ...[1, 2, 3, 4, 5, 6, 7].map(tread), strip(3.29)], { roi: wide }), 1.6);
    expect(s.count.kind).not.toBe('counted');
    expect(s.treadsSeen).toBe(8);
  });
});
