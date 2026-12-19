import { describe, expect, it } from 'vitest';
import { chooseTextureFrames, deltaE76, linearToHex, normaliseColour, partColour, whitePoint, type FrameLight, type Rgb, type TextureColourSample } from './texture';

/** A seeded uniform in [−0.5, 0.5). */
function prng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 - 0.5; };
}

/** How a colour of albedo `a` looks under `light` (the model the correction assumes; OC-12 §13.1 limitation). */
function seen(a: Rgb, light: FrameLight): Rgb {
  const w = whitePoint(light.temperature);
  const g = light.intensity / 1000;
  return [a[0] * g * w[0], a[1] * g * w[1], a[2] * g * w[2]];
}

/** Two passes: pass 1 near 1000 lm / 6000 K, pass 2 (after a turn) dimmer and warmer. */
const LIGHTS: FrameLight[] = [
  { intensity: 1000, temperature: 6000 }, { intensity: 1100, temperature: 6200 }, { intensity: 950, temperature: 5800 }, { intensity: 1050, temperature: 6100 },
  { intensity: 400, temperature: 3000 }, { intensity: 520, temperature: 3300 }, { intensity: 2000, temperature: 6500 }, { intensity: 450, temperature: 3100 },
];
const ALBEDO: Rgb = [0.45, 0.06, 0.05]; // the red seat fabric

function samples(seed: number, highlights: boolean): TextureColourSample[] {
  const r = prng(seed);
  const out: TextureColourSample[] = [];
  LIGHTS.forEach((light, f) => {
    for (let i = 0; i < 40; i++) {
      const base = seen(ALBEDO, light);
      let rgb: Rgb = [base[0] * (1 + 0.04 * r()), base[1] * (1 + 0.04 * r()), base[2] * (1 + 0.04 * r())];
      // Frames 1 and 5 carry a specular highlight on 30 % of their samples (near-white, much brighter).
      if (highlights && (f === 1 || f === 5) && i < 12) rgb = [0.9 * (light.intensity / 1000), 0.88 * (light.intensity / 1000), 0.86 * (light.intensity / 1000)];
      out.push({ rgb, light });
    }
  });
  return out;
}

describe('OC-12 S5d: light-aware texture colour (synthetic, §13.1 targets)', () => {
  it('(i)+(iv) the normalised colour is within ΔE 3 of the albedo; without normalisation it is far off', () => {
    const s = samples(11, false);
    const result = partColour(s)!;
    const dE = deltaE76(result.rgb, ALBEDO);
    // Without normalisation: the plain median of the raw samples.
    const raw = (ch: 0 | 1 | 2) => { const v = s.map((x) => x.rgb[ch]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]!; };
    const rawDE = deltaE76([raw(0), raw(1), raw(2)], ALBEDO);
    // (iv) Measured: on the mixed set the raw median falls on pass-1 frames (half the frames are near the reference light),
    // so it is only 1.85 off; the prediction "well above 3" written in §13.1 was wrong for that set. The step's effect is
    // shown on pass 2 alone (after the turn: dim, warm light), where the raw colour is far off and the normalised one is not.
    const pass2 = s.filter((x) => x.light.temperature < 4000);
    const raw2 = (ch: 0 | 1 | 2) => { const v = pass2.map((x) => x.rgb[ch]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]!; };
    const raw2DE = deltaE76([raw2(0), raw2(1), raw2(2)], ALBEDO);
    const norm2DE = deltaE76(partColour(pass2)!.rgb, ALBEDO);
    console.log(`[texture] (i) dE normalised=${dE.toFixed(2)} (iv) dE raw mixed=${rawDE.toFixed(2)} raw pass2=${raw2DE.toFixed(2)} normalised pass2=${norm2DE.toFixed(2)} used=${result.used} rejected=${result.rejected} hex=${linearToHex(result.rgb)}`);
    expect(dE).toBeLessThanOrEqual(3);
    expect(norm2DE).toBeLessThanOrEqual(3);
    expect(raw2DE).toBeGreaterThan(3);
  });

  it('(iii) highlight samples are rejected and the colour still meets ΔE ≤ 3', () => {
    const result = partColour(samples(13, true))!;
    const dE = deltaE76(result.rgb, ALBEDO);
    console.log(`[texture] (iii) dE with highlights=${dE.toFixed(2)} rejected=${result.rejected} of ${result.used + result.rejected}`);
    expect(result.rejected).toBeGreaterThanOrEqual(24);
    expect(dE).toBeLessThanOrEqual(3);
  });

  it('(ii) the texture frames of a face are within ±20 % intensity and ±500 K of the reference frame', () => {
    const views = LIGHTS.map((light, frame) => ({ frame, light, coverage: frame === 0 ? 0.9 : frame < 4 ? 0.5 : frame === 6 ? 0.8 : 0.3 }));
    const choice = chooseTextureFrames(views);
    console.log(`[texture] (ii) reference=${choice.reference} frames=[${choice.frames.join(',')}]`);
    expect(choice.reference).toBe(0);
    expect(choice.frames).toEqual([0, 1, 2, 3]);
    for (const f of choice.frames) {
      expect(Math.abs(LIGHTS[f]!.intensity - LIGHTS[0]!.intensity)).toBeLessThanOrEqual(0.2 * LIGHTS[0]!.intensity);
      expect(Math.abs(LIGHTS[f]!.temperature - LIGHTS[0]!.temperature)).toBeLessThanOrEqual(500);
    }
    expect(chooseTextureFrames(views.map((v) => ({ ...v, coverage: 0 })))).toEqual({ reference: null, frames: [] });
  });

  it('the white point is neutral at 6500 K and warm below it; malformed light is refused', () => {
    expect(whitePoint(6500).map((v) => Number(v.toFixed(6)))).toEqual([1, 1, 1]);
    const warm = whitePoint(3000);
    expect(warm[0]).toBeGreaterThan(warm[2]);
    expect(() => normaliseColour([0.5, 0.5, 0.5], { intensity: 0, temperature: 6500 })).toThrow();
    expect(partColour([])).toBeNull();
    expect(linearToHex([1, 0, 0])).toBe('#ff0000');
  });
});
