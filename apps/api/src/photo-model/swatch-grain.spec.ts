import { describe, expect, it } from 'vitest';
import { stripeImage, woodImage } from './__fixtures__/swatch-fixtures';
import { GRAIN_MAX_SPREAD_DEG, GRAIN_MIN_COHERENCE, grainOf, orientationMedian } from './swatch-grain';
import type { RgbImage } from './swatch-tile';

/** Seeded noise around a colour: no direction at all. */
function noiseImage(width: number, height: number, seed = 11): RgbImage {
  let s = seed >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const data = new Uint8Array(width * height * 3);
  for (let p = 0; p < width * height; p++) {
    const v = (rand() - 0.5) * 60;
    data.set([Math.round(120 + v), Math.round(90 + v), Math.round(70 + v)], p * 3);
  }
  return { data, width, height };
}

const orientationGap = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
};

describe('OC-27 B2: the streak direction of a flattened region (spec §4.3)', () => {
  it.each([0, 20, 45, 70, 90, 120, 160])('wood bands slanted by %i° read as streaks at 180° less that, within 2°, coherent and consistent', (slant) => {
    // `woodImage` varies along (sin a, cos a): its bands run at -a, which is 180 - a in [0, 180).
    const reading = grainOf(woodImage(600, 400, { angle: slant, seed: 3 }));
    expect(reading.angle).not.toBeNull();
    expect(orientationGap(reading.angle!, (180 - slant) % 180)).toBeLessThanOrEqual(2);
    expect(reading.coherence).toBeGreaterThan(GRAIN_MIN_COHERENCE);
    expect(reading.spread).toBeLessThanOrEqual(GRAIN_MAX_SPREAD_DEG);
    expect(reading.weave).toBe(false);
  });

  it('vertical stripes read 90° (the angle runs from +x towards +y, down, in the region\'s own pixels)', () => {
    expect(grainOf(stripeImage(400, 400, { ground: [40, 40, 120], stripe: [200, 200, 200], period: 12, stripeWidth: 4 })).angle).toBe(90);
    // The same stripes turned to rows read 0°.
    const rows = stripeImage(400, 400, { ground: [40, 40, 120], stripe: [200, 200, 200], period: 12, stripeWidth: 4 });
    const turned = new Uint8Array(rows.data.length);
    for (let y = 0; y < 400; y++) for (let x = 0; x < 400; x++) turned.set(rows.data.subarray((x * 400 + y) * 3, (x * 400 + y) * 3 + 3), (y * 400 + x) * 3);
    expect(grainOf({ data: turned, width: 400, height: 400 }).angle).toBe(0);
  });

  it('isotropic: a plain weave (twin orthogonal peaks) and directionless noise are "grain: none" (angle null)', () => {
    const weave = grainOf(stripeImage(400, 400, { ground: [40, 40, 120], stripe: [200, 200, 200], period: 12, stripeWidth: 3, check: true }));
    expect(weave).toMatchObject({ angle: null, weave: true });
    const noise = grainOf(noiseImage(400, 400));
    expect(noise.angle).toBeNull();
    expect(noise.coherence).toBeLessThan(GRAIN_MIN_COHERENCE);
    // A flat colour has no gradient at all.
    expect(grainOf({ data: new Uint8Array(64 * 64 * 3).fill(128), width: 64, height: 64 })).toMatchObject({ angle: null, coherence: 0 });
  });

  it('the JPEG 8 x 8 grid alone is not a grain: blocks of flat colour on noise stay isotropic', () => {
    const image = noiseImage(512, 512, 5);
    for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) if (x % 8 === 0 || y % 8 === 0) image.data.set([90, 70, 55], (y * 512 + x) * 3);
    expect(grainOf(image).angle).toBeNull();
  });

  it('the circular median wraps at 0/180 and its spread is the median absolute deviation', () => {
    expect(orientationMedian([178, 2, 1, 179, 0])).toMatchObject({ spread: 1 });
    expect(orientationGap(orientationMedian([178, 2, 1, 179, 0]).median, 0)).toBeLessThanOrEqual(1);
    // One sub-window off (a seam, piping) moves neither the median nor the spread much.
    const { median, spread } = orientationMedian([40, 41, 39, 42, 40, 38, 41, 40, 130]);
    expect(median).toBe(40);
    expect(spread).toBe(1);
  });

  it('the same region gives the same reading every time', () => {
    const image = woodImage(500, 300, { angle: 33, seed: 9 });
    expect(grainOf(image)).toEqual(grainOf(image));
  });
});
