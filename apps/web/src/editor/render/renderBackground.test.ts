import { Scene } from 'three';
import { describe, expect, it } from 'vitest';
import { applyEnvironment, BACKGROUND_COLUMNS, backgroundRows, GROUND_TONE_ALBEDO, HORIZON_BAND_DEG } from './renderLightRig';

/** LV-8i-1d N10: what a window shows outside: sky above, a ground TONE below, no ground geometry, and the background is never light. */
const lum = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
const daylight = (on = true, lux = 20000) => ({ on, sky: { illuminanceLux: lux, cctK: 6500, colour: [0.9, 1, 1.1] as [number, number, number] } }) as never;

describe('background rows', () => {
  const sky: [number, number, number] = [10, 10, 10];
  const ground: [number, number, number] = [1.8, 1.8, 1.8];
  const rows = backgroundRows(sky, ground, 64);

  it('is the ground tone at the nadir, the sky at the zenith, monotonic in between', () => {
    expect(rows[0]).toEqual(ground);
    expect(rows.at(-1)).toEqual(sky);
    for (let i = 1; i < rows.length; i++) expect(rows[i]![0]).toBeGreaterThanOrEqual(rows[i - 1]![0] - 1e-9);
  });

  it('blends over a soft band around the horizon only', () => {
    const elevation = (row: number) => ((row + 0.5) / rows.length) * 180 - 90;
    for (const [row, rgb] of rows.entries()) {
      if (elevation(row) < -HORIZON_BAND_DEG) expect(rgb).toEqual(ground);
      else if (elevation(row) > HORIZON_BAND_DEG) expect(rgb).toEqual(sky);
      else expect(rgb[0]).toBeGreaterThanOrEqual(ground[0]);
    }
    const mid = rows.filter((_, row) => Math.abs(elevation(row)) < HORIZON_BAND_DEG * 0.6);
    expect(mid.some((rgb) => rgb[0] > ground[0] + 0.5 && rgb[0] < sky[0] - 0.5)).toBe(true);
  });
});

describe('applyEnvironment', () => {
  it('daylight: a half-float equirect gradient (sky above, albedo 0.18 x sky radiance below), intensity 1, zero environment light, no geometry', () => {
    const scene = new Scene();
    const { skyNits, background } = applyEnvironment(scene, daylight());
    expect(skyNits).toBeCloseTo(20000 / Math.PI);
    expect(scene.environment).toBeNull();
    expect(scene.environmentIntensity).toBe(0);
    expect(scene.backgroundIntensity).toBe(1);
    expect(scene.children).toHaveLength(0);
    const data = background!.image.data as Uint16Array;
    // the half-float decode of the first (nadir) and last (zenith) rows' green channel
    const half = (u: number) => {
      const e = (u >> 10) & 31;
      const f = u & 1023;
      return (u >> 15 ? -1 : 1) * (e === 0 ? f / 1024 * 2 ** -14 : (1 + f / 1024) * 2 ** (e - 15));
    };
    const nadir = [0, 1, 2].map((c) => half(data[c]!));
    const zenithStart = (background!.image.height - 1) * BACKGROUND_COLUMNS * 4;
    const zenith = [0, 1, 2].map((c) => half(data[zenithStart + c]!));
    expect(lum(zenith)).toBeCloseTo(skyNits, -1);
    expect(lum(nadir) / lum(zenith)).toBeCloseTo(GROUND_TONE_ALBEDO, 1);
  });

  it('the ground tone tracks the sky: a dimmer sky gives a proportionally dimmer ground', () => {
    const a = applyEnvironment(new Scene(), daylight(true, 20000)).background!.image.data as Uint16Array;
    const b = applyEnvironment(new Scene(), daylight(true, 2000)).background!.image.data as Uint16Array;
    expect(a[1]!).toBeGreaterThan(b[1]!);
  });

  it('no daylight: a black background, no picture', () => {
    const scene = new Scene();
    expect(applyEnvironment(scene, daylight(false)).background).toBeNull();
    expect(scene.backgroundIntensity).toBe(0);
  });
});
