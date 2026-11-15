import { describe, expect, it } from 'vitest';
import { kelvinToHex } from './lighting';
import {
  areaLuminanceNits,
  coneSolidAngle,
  DEFAULT_LAMP_CCT_K,
  discArea,
  kelvinToLinearRgb,
  linearLuminance,
  pointCandela,
  rectArea,
  renderEmission,
  spotCandela,
} from './photometry';

describe('LV-8i-0 photometry', () => {
  it('lumens to candela for a point: lm / 4 pi', () => {
    expect(pointCandela(1000)).toBeCloseTo(79.5775, 3);
    expect(pointCandela(4 * Math.PI)).toBeCloseTo(1, 12);
    expect(pointCandela(-5)).toBe(0);
  });

  it('lumens to candela for a spot is the UNIFORM cone: lm / (2 pi (1 - cos half))', () => {
    // 60 degree full angle: half 30 degrees, solid angle 2 pi (1 - 0.8660254) = 0.841787 sr.
    expect(coneSolidAngle(60)).toBeCloseTo(0.841787, 5);
    expect(spotCandela(1000, 60)).toBeCloseTo(1187.9487, 3);
    // 90 degrees full: 2 pi (1 - cos 45) = 1.840302 sr.
    expect(spotCandela(1000, 90)).toBeCloseTo(543.389, 2);
    // A 180 degree beam is a hemisphere (2 pi sr), twice a point's candela.
    expect(spotCandela(1000, 180)).toBeCloseTo(2 * pointCandela(1000), 9);
    // Not three's `power` setter (cd = lm / pi for a spot): a 1000 lm spot is nowhere near 318 cd.
    expect(spotCandela(1000, 60)).not.toBeCloseTo(1000 / Math.PI, 0);
  });

  it('clamps absurd beam angles instead of dividing by zero', () => {
    expect(Number.isFinite(spotCandela(500, 0))).toBe(true);
    expect(Number.isFinite(spotCandela(500, Number.NaN))).toBe(true);
    expect(spotCandela(500, 400)).toBeCloseTo(spotCandela(500, 180), 9);
  });

  it('area luminance of a Lambertian one-sided emitter: L = lm / (pi A)', () => {
    // The spike's rect: 1000 lm over 0.6 x 0.6 m.
    expect(areaLuminanceNits(1000, rectArea(0.6, 0.6))).toBeCloseTo(884.194, 2);
    expect(areaLuminanceNits(1000, discArea(0.4))).toBeCloseTo(1000 / (Math.PI * Math.PI * 0.04), 6);
    expect(Number.isFinite(areaLuminanceNits(1000, 0))).toBe(true);
    expect(Number.isFinite(areaLuminanceNits(1000, Number.NaN))).toBe(true);
  });

  it('colour temperature to linear RGB is normalised to luminance Y = 1', () => {
    for (const k of [1000, 2000, 2700, 3000, 4000, 5500, 6500, 7500, 12000])
      expect(linearLuminance(kelvinToLinearRgb(k))).toBeCloseTo(1, 9);
    const warm = kelvinToLinearRgb(2700);
    const cool = kelvinToLinearRgb(6500);
    expect(warm[0]).toBeGreaterThan(warm[2] * 3);
    expect(cool[2]).toBeGreaterThan(cool[0] * 0.9);
    // Warmer is redder and less blue, monotonically.
    expect(kelvinToLinearRgb(3000)[2] / kelvinToLinearRgb(3000)[0]).toBeLessThan(kelvinToLinearRgb(5000)[2] / kelvinToLinearRgb(5000)[0]);
    // Garbage falls back to the default lamp colour; clamped outside 1000..12000 K.
    expect(kelvinToLinearRgb(Number.NaN)).toEqual(kelvinToLinearRgb(DEFAULT_LAMP_CCT_K));
    expect(kelvinToLinearRgb(50)).toEqual(kelvinToLinearRgb(1000));
    expect(kelvinToLinearRgb(90000)).toEqual(kelvinToLinearRgb(12000));
  });

  it('agrees with the live kelvinToHex inside its 2000..6500 K range (8-bit rounding)', () => {
    const hexToLinear = (hex: string) => {
      const channel = (i: number) => {
        const v = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      const rgb = [channel(0), channel(1), channel(2)];
      const y = linearLuminance(rgb);
      return rgb.map((v) => v / y);
    };
    for (const k of [2000, 2700, 3000, 3500, 4000, 5000, 6000, 6500]) {
      const live = hexToLinear(kelvinToHex(k));
      const mine = kelvinToLinearRgb(k);
      for (let i = 0; i < 3; i += 1) expect(Math.abs(mine[i]! - live[i]!)).toBeLessThan(0.06 * Math.max(1, live[i]!));
    }
  });

  it('turns a render light into the tracer units: candela for point and spot, nits for the area kinds', () => {
    const base = { lumens: 1000, cctK: 3000, size: { width: 0.6, height: 0.6 } };
    expect(renderEmission({ ...base, kind: 'POINT' })).toMatchObject({ kind: 'POINT', candela: expect.closeTo(79.5775, 3) });
    expect(renderEmission({ ...base, kind: 'SPOT', beamDeg: 60 })).toMatchObject({ kind: 'SPOT', candela: expect.closeTo(1187.9487, 3) });
    expect(renderEmission({ ...base, kind: 'AREA_RECT' })).toMatchObject({ kind: 'AREA_RECT', nits: expect.closeTo(884.194, 2) });
    expect(renderEmission({ ...base, kind: 'AREA_DISC', size: { width: 0.4, height: 0.4 } })).toMatchObject({ nits: expect.closeTo(1000 / (Math.PI * discArea(0.4)), 6) });
    expect(renderEmission({ ...base, kind: 'LINE', size: { width: 1, height: 0.02 } })).toMatchObject({ kind: 'LINE', nits: expect.closeTo(1000 / (Math.PI * 0.02), 6) });
    const colour = renderEmission({ ...base, kind: 'POINT' }).colour;
    expect(linearLuminance(colour)).toBeCloseTo(1, 9);
  });
});
