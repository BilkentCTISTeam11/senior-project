import { describe, expect, it } from 'vitest';
import { EXPOSURE_KEY } from '../render/exposure';
import { type BakeManifest, type BakeManifestV1, type BakeManifestV2, type BakeTimeOfDayV2 } from './bake.api';
import { BAKED_EXPOSURE_MAX, BAKED_EXPOSURE_MIN, bakedExposure } from './bakedExposure';

// S7-07a §5 / §9 items 2–3: the baked camera's exposure from the manifest alone.

const tod = (over: Partial<BakeTimeOfDayV2> = {}): BakeTimeOfDayV2 => ({
  displayExposure: 0.03,
  keyIrradiance: 66,
  adaptation: 1,
  displayLogLuminance: 0.45,
  whiteBalance: [1, 1, 1],
  ...over,
});

const v2 = (day: Partial<BakeTimeOfDayV2> = {}, night: Partial<BakeTimeOfDayV2> = {}): BakeManifestV2 => ({
  version: 2,
  encoding: { headroom: 8, knee: 4 },
  uvAlgo: 1,
  day: tod(day),
  night: tod({ adaptation: 0.7, displayLogLuminance: 0.4, ...night }),
  shellCharts: [],
  itemCharts: [],
  samplesPerTexel: 32,
  durationMs: 1,
  nightHasLitFixtures: true,
});

describe('bakedExposure (S7-07a)', () => {
  it('maps the displayed log-average to the key: e = 0.18 · adaptation / L', () => {
    expect(bakedExposure(v2(), 'day')).toBeCloseTo(EXPOSURE_KEY / 0.45, 12);
    expect(bakedExposure(v2(), 'night')).toBeCloseTo((EXPOSURE_KEY * 0.7) / 0.4, 12);
  });

  it('a partially adapted night is darker than full adaptation of the same field', () => {
    const full = bakedExposure(v2({}, { adaptation: 1 }), 'night')!;
    const partial = bakedExposure(v2({}, { adaptation: 0.6 }), 'night')!;
    expect(partial).toBeLessThan(full);
    expect(partial / full).toBeCloseTo(0.6, 12);
  });

  it('clamps the adaptation to 1 and the exposure to its bounds', () => {
    expect(bakedExposure(v2({ adaptation: 3 }), 'day')).toBeCloseTo(EXPOSURE_KEY / 0.45, 12);
    expect(bakedExposure(v2({ displayLogLuminance: 1e-4 }), 'day')).toBe(BAKED_EXPOSURE_MAX);
    expect(bakedExposure(v2({ displayLogLuminance: 1e3 }), 'day')).toBe(BAKED_EXPOSURE_MIN);
  });

  it('returns null for a v1 manifest, no manifest, or a day without the fields', () => {
    const v1: BakeManifestV1 = {
      version: 1,
      day: { shellExposure: 1, itemsExposure: 1 },
      night: { shellExposure: 1, itemsExposure: 1 },
      shellCharts: [],
      itemCharts: [],
      samplesPerTexel: 32,
      durationMs: 1,
      nightHasLitFixtures: false,
    };
    expect(bakedExposure(v1, 'day')).toBeNull();
    expect(bakedExposure(null, 'day')).toBeNull();
    expect(bakedExposure(undefined, 'night')).toBeNull();
    const { adaptation: _a, displayLogLuminance: _l, ...s706 } = tod();
    const old: BakeManifest = { ...v2(), day: s706, night: s706 };
    expect(bakedExposure(old, 'day')).toBeNull();
    expect(bakedExposure(old, 'night')).toBeNull();
  });

  it('returns null when the day is black, zero or not finite', () => {
    expect(bakedExposure(v2({ displayLogLuminance: 0 }), 'day')).toBeNull();
    expect(bakedExposure(v2({ displayLogLuminance: 1e-7 }), 'day')).toBeNull();
    expect(bakedExposure(v2({ displayLogLuminance: Number.NaN }), 'day')).toBeNull();
    expect(bakedExposure(v2({ adaptation: 0 }), 'day')).toBeNull();
    expect(bakedExposure(v2({ adaptation: Number.POSITIVE_INFINITY }), 'day')).toBeNull();
    // A null day is null at night too (the night alone never enables the baked camera).
    expect(bakedExposure(v2({ displayLogLuminance: 0 }), 'night')).toBeNull();
  });

  it('a black or missing night uses the day exposure, so the toggle stays on ACES (§9 item 3)', () => {
    const day = bakedExposure(v2(), 'day');
    expect(bakedExposure(v2({}, { adaptation: 0, displayLogLuminance: 0, keyIrradiance: 0, displayExposure: 1 }), 'night')).toBe(day);
    expect(bakedExposure(v2({}, { adaptation: undefined, displayLogLuminance: undefined }), 'night')).toBe(day);
  });
});
