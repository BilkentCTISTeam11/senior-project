import { describe, expect, it } from 'vitest';
import {
  acesFilmic,
  autoExposure,
  clampEv,
  clampFireflies,
  EXPOSURE_KEY,
  exposureScale,
  type HdrImage,
  HDR_CEILING,
  linearToSrgb,
  logAverageLuminance,
  luminanceOf,
  MAX_AUTO_GAIN,
  renderSize,
  sanitizeHdr,
  tonemapToRgba8,
} from './exposure';

const flat = (w: number, h: number, rgb: [number, number, number]): HdrImage => {
  const data = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([rgb[0], rgb[1], rgb[2], 1], i * 4);
  return { data, width: w, height: h };
};

describe('log-average luminance and automatic exposure', () => {
  it('is the luminance of a flat grey image', () => {
    expect(logAverageLuminance(flat(8, 8, [0.5, 0.5, 0.5]))).toBeCloseTo(0.5, 3);
  });

  it('is the geometric mean of two luminance levels', () => {
    const image = flat(2, 1, [1, 1, 1]);
    image.data.set([0.01, 0.01, 0.01, 1], 4);
    expect(logAverageLuminance(image)).toBeCloseTo(Math.sqrt(0.01), 3);
  });

  it('maps the log-average to the key 0.18, and an EV offset doubles per stop', () => {
    const image = flat(4, 4, [0.9, 0.9, 0.9]);
    const auto = autoExposure(image);
    expect(auto).toBeCloseTo(EXPOSURE_KEY / 0.9, 3);
    expect(logAverageLuminance(image) * auto).toBeCloseTo(EXPOSURE_KEY, 3);
    expect(exposureScale(auto, 1) / exposureScale(auto, 0)).toBeCloseTo(2, 6);
    expect(exposureScale(auto, -2) / exposureScale(auto, 0)).toBeCloseTo(0.25, 6);
  });

  it('clamps the EV to the slider range (and NaN to 0)', () => {
    expect(clampEv(9)).toBe(2);
    expect(clampEv(-9)).toBe(-2);
    expect(clampEv(Number.NaN)).toBe(0);
    expect(exposureScale(1, 9)).toBe(4);
  });

  it('keeps a black image at gain 1 and never brightens more than the cap', () => {
    expect(autoExposure(flat(4, 4, [0, 0, 0]))).toBe(1);
    expect(autoExposure(flat(4, 4, [1e-6, 1e-6, 1e-6]))).toBeLessThanOrEqual(MAX_AUTO_GAIN);
  });

  it('ignores non-finite pixels once sanitised, and the average stays finite', () => {
    const image = flat(2, 2, [0.4, 0.4, 0.4]);
    image.data[0] = Number.NaN;
    image.data[5] = Number.POSITIVE_INFINITY;
    image.data[10] = -3;
    const clean = sanitizeHdr(image);
    expect([...clean.data].every(Number.isFinite)).toBe(true);
    expect([...clean.data].every((v) => v >= 0)).toBe(true);
    expect(clean.data[5]).toBe(HDR_CEILING); // an infinite channel is a hot pixel, not black
    expect(clean.data[0]).toBe(0);
    expect(clean.data[10]).toBe(0);
    expect(Number.isFinite(logAverageLuminance(clean))).toBe(true);
  });
});

describe('tone mapping', () => {
  it('is 0 at 0, monotonic and bounded by 1', () => {
    expect(acesFilmic(0)).toBe(0);
    let previous = -1;
    for (let x = 0; x <= 40; x += 0.25) {
      const v = acesFilmic(x);
      expect(v).toBeGreaterThanOrEqual(previous);
      expect(v).toBeLessThanOrEqual(1);
      previous = v;
    }
    expect(acesFilmic(100)).toBe(1);
  });

  it('gives a brighter 8-bit picture for a higher scale, never leaves 0..255, and sets alpha 255', () => {
    const image = flat(3, 3, [0.2, 0.2, 0.2]);
    const dark = tonemapToRgba8(image, 0.5);
    const mid = tonemapToRgba8(image, 1);
    const bright = tonemapToRgba8(image, 8);
    expect(dark[0]!).toBeLessThan(mid[0]!);
    expect(mid[0]!).toBeLessThan(bright[0]!);
    expect(bright[0]!).toBeLessThanOrEqual(255);
    for (let i = 3; i < mid.length; i += 4) expect(mid[i]).toBe(255);
  });

  it('NaN is black, +Infinity white, never a broken picture', () => {
    const image = flat(1, 1, [1, 1, 1]);
    image.data[1] = Number.NaN;
    image.data[2] = Number.POSITIVE_INFINITY;
    const out = tonemapToRgba8(image, 1);
    expect(out[1]).toBe(0);
    expect(out[2]).toBe(255);
  });

  it('the table agrees with the direct curve to one 8-bit step, over a wide range of values and scales', () => {
    for (const scale of [0.05, 1, 7.3]) {
      for (let v = 0; v < 3; v += 0.013) {
        const image = flat(1, 1, [v, v * 0.5, v * 2]);
        const out = tonemapToRgba8(image, scale);
        [v, v * 0.5, v * 2].forEach((x, c) => expect(Math.abs(out[c]! - Math.round(linearToSrgb(acesFilmic(x * scale)) * 255))).toBeLessThanOrEqual(1));
      }
    }
  });

  it('a 1920 x 1080 picture is tone mapped quickly enough for a slider (a few hundred ms at most in CI)', () => {
    const image = flat(1920, 1080, [0.3, 0.2, 0.1]);
    const t0 = performance.now();
    tonemapToRgba8(image, 1.5);
    expect(performance.now() - t0).toBeLessThan(800);
  });

  it('the EV slider only rescales: +2 EV on a mid grey brightens by a measurable step', () => {
    const image = flat(2, 2, [0.18, 0.18, 0.18]);
    const auto = autoExposure(image);
    const base = tonemapToRgba8(image, exposureScale(auto, 0))[0]!;
    const up = tonemapToRgba8(image, exposureScale(auto, 2))[0]!;
    const down = tonemapToRgba8(image, exposureScale(auto, -2))[0]!;
    expect(down).toBeLessThan(base);
    expect(up).toBeGreaterThan(base);
  });
});

describe('firefly clamp', () => {
  it('pulls an isolated hot pixel down to a multiple of its brightest neighbour and keeps its colour', () => {
    const image = flat(5, 5, [0.2, 0.2, 0.2]);
    const i = (2 * 5 + 2) * 4;
    image.data.set([500, 250, 100, 1], i);
    const out = clampFireflies(image);
    const expected = Math.max(8 * 0.2, 1);
    expect(luminanceOf(out.data[i]!, out.data[i + 1]!, out.data[i + 2]!)).toBeCloseTo(expected, 3);
    expect(out.data[i]! / out.data[i + 1]!).toBeCloseTo(2, 3);
    expect(image.data[i]).toBe(500); // the input is not modified
  });

  it('leaves a bright region (a window) alone, because its neighbours are bright too', () => {
    const image = flat(6, 6, [0.1, 0.1, 0.1]);
    for (let y = 1; y < 5; y++) for (let x = 1; x < 5; x++) image.data.set([300, 300, 300, 1], (y * 6 + x) * 4);
    const out = clampFireflies(image);
    expect(out.data[(2 * 6 + 2) * 4]).toBe(300);
  });

  it('does not touch dark noise below the minimum luminance', () => {
    const image = flat(3, 3, [0, 0, 0]);
    image.data.set([0.9, 0.9, 0.9, 1], 4 * 4);
    expect(clampFireflies(image).data[4 * 4]).toBeCloseTo(0.9, 6);
  });
});

describe('render size', () => {
  it('keeps the aspect, an even size and the long side', () => {
    expect(renderSize(1280, 16 / 9)).toEqual({ width: 1280, height: 720 });
    expect(renderSize(1920, 1.5)).toEqual({ width: 1920, height: 1280 });
    expect(renderSize(1280, 0.5)).toEqual({ width: 640, height: 1280 });
  });
  it('falls back to 16:9 for a bad aspect', () => {
    expect(renderSize(1280, Number.NaN)).toEqual({ width: 1280, height: 720 });
    expect(renderSize(1280, 0)).toEqual({ width: 1280, height: 720 });
  });
});
