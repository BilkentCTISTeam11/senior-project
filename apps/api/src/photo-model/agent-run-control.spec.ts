import { describe, expect, it } from 'vitest';
import { isCalculation, isVerdict, newRunControl, passDue, reviewTurns, runControlOf, zoomRoom, ZOOM_IMAGES_NO_PASS } from './agent-run-control';
import { AGENT_TIERS, controlAgentTier, controlReviewerTier, reviewerTierOf } from './agent-tier';

const base = { control: newRunControl(), zooms: 0, minZooms: 10, photos: 3, needPhotos: 3, images: 8, hasPassing: false };

describe('OC-33: the zoom budget', () => {
  it('18 regions in 3 turns before the first measure, then 8 after each milestone', () => {
    expect(zoomRoom(base)).toEqual({ left: 18, turns: 3, next: 'measure' });
    expect(zoomRoom({ ...base, zooms: 14, control: { zoomTurns: 2, mark: 0 } })).toEqual({ left: 4, turns: 1, next: 'measure' });
    expect(zoomRoom({ ...base, zooms: 12, control: { zoomTurns: 3, mark: 0 } }).left).toBe(0);
    expect(zoomRoom({ ...base, zooms: 20, control: { zoomTurns: 3, mark: 18, measured: true } })).toEqual({ left: 6, turns: null, next: 'build' });
  });
  it('the coverage gate can always be met: its count and its three photos, whatever turns are used', () => {
    expect(zoomRoom({ ...base, zooms: 4, control: { zoomTurns: 5, mark: 0 } })).toEqual({ left: 6, turns: 1, next: 'measure' });
    expect(zoomRoom({ ...base, zooms: 18, photos: 2, control: { zoomTurns: 3, mark: 0 } }).left).toBe(1);
    expect(zoomRoom({ ...base, zooms: 26, photos: 1, control: { zoomTurns: 3, mark: 18, measured: true } }).left).toBe(2);
  });
  it('without a passing build no zoom fills the images the builds need; with one they leave room for two builds (OC-36)', () => {
    expect(zoomRoom({ ...base, images: ZOOM_IMAGES_NO_PASS - 2 }).left).toBe(2);
    expect(zoomRoom({ ...base, images: ZOOM_IMAGES_NO_PASS + 5 }).left).toBe(0);
    expect(zoomRoom({ ...base, images: 50, hasPassing: true, control: { zoomTurns: 1, mark: 0, measured: true }, zooms: 3 }).left).toBe(6);
    expect(zoomRoom({ ...base, images: 50, hasPassing: true, control: { zoomTurns: 1, mark: 0, measured: true }, zooms: 3, extraImages: 4 }).left).toBe(7);
    expect(zoomRoom({ ...base, images: ZOOM_IMAGES_NO_PASS, extraImages: 4 }).left).toBe(4);
  });
});

describe('OC-33: the review plan', () => {
  const plan = (spent: bigint | null, calls = 9) => reviewTurns({ calls, budgetMicroUsd: 1_000_000n, spentMicroUsd: spent, reserveMicroUsd: 120_000n });
  it('two turns, one turn, or not started, by the money left after the finish and one rebuild', () => {
    expect([0n, 550_000n, 550_001n, 670_000n, 670_001n, 1_200_000n].map((spent) => plan(spent))).toEqual([2, 2, 1, 1, 0, 0]);
    expect(plan(null)).toBe(2);
    expect([plan(0n, 2), plan(0n, 1), plan(0n, 0), plan(0n, -3)]).toEqual([2, 1, 0, 0]);
  });
  it('a verdict is JSON with a list of differences', () => {
    expect(isVerdict('```json\n{"parts":[],"differences":[]}\n```')).toBe(true);
    for (const text of ['', 'I need to zoom first.', '{"parts":[]}', '{"differences":[', '{"differences":{}}']) expect(isVerdict(text)).toBe(false);
  });
});

describe('OC-33: calculators, the pass line, efforts, the stored record', () => {
  it('a Python program that never sets units( prints no model; how it writes the unit does not matter', () => {
    expect(isCalculation('python', "import math\nraise SystemExit('x=3')")).toBe(true);
    expect(isCalculation('python', 'print(sum(range(9)))  # no units here')).toBe(true);
    for (const code of ['print(\'units("mm")\')', "u='mm'\nprint(f'units(\"{u}\")')", 'L=["units (\'mm\')"]', 'def head():\n  return "units(" + q("mm") + ")"']) expect(isCalculation('python', code)).toBe(false);
    expect(isCalculation('forma', 'box(1,2,3)')).toBe(false);
  });
  it('half of the budget', () => expect([passDue(499_999n, 1_000_000n), passDue(500_000n, 1_000_000n)]).toEqual([false, true]));
  it('agent and reviewer at medium, the rescue and a precision revision at the row\'s own', () => {
    const complex = AGENT_TIERS.COMPLEX;
    expect([controlAgentTier(AGENT_TIERS.SIMPLE, {}), controlAgentTier(complex, { revision: { baseN: 1 } }), controlReviewerTier(reviewerTierOf(complex), {})].map((tier) => tier.effort)).toEqual(['medium', 'medium', 'medium']);
    expect(controlAgentTier(complex, { escalation: { from: 'MODERATE', to: 'OPUS_HIGH', trigger: 'CALLS', roundCalls: 3 } }).effort).toBe('high');
    expect([controlAgentTier(complex, { revision: { precision: ['simetrik'] } }).effort, controlReviewerTier(reviewerTierOf(complex), { revision: { precision: ['simetrik'] } }).effort]).toEqual(['high', 'high']);
  });
  it('a stored record reads back; one that does not read starts over', () => {
    const full = { zoomTurns: 2, mark: 14, measured: true as const, calculated: true as const, calculatorRefused: 1, passAsked: true as const, review: { turns: 1 as const, verdict: true }, applying: true as const, stuck: 2, ceilingSeen: true as const };
    expect(runControlOf(JSON.parse(JSON.stringify(full)))).toEqual(full);
    for (const bad of [null, 7, 'x', { zoomTurns: -1, mark: 'a', review: { turns: 9 } }]) expect(runControlOf(bad)).toEqual(newRunControl());
  });
});
