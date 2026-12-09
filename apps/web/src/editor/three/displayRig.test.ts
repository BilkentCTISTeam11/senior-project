import { describe, expect, it } from 'vitest';
import { Color, NeutralToneMapping, PCFShadowMap } from 'three';
import { sunAngles } from '@keyif/scene-engine';
import {
  DISPLAY_GL,
  DISPLAY_GROUND_COLOR,
  DISPLAY_SHADOWS,
  DISPLAY_SKY_COLOR,
  KEY_ELEVATION_MAX,
  KEY_ELEVATION_MIN,
  KEY_MAX,
  NIGHT_TINT_KELVIN,
  NIGHT_TINT_WHITE_SHARE,
  displayBase,
  displayBaseLights,
  displayShadowMapSize,
  keyDirection,
  keyElevation,
  keyLight,
  nightTint,
} from './displayRig';
import { kelvinToHex } from '@keyif/scene-engine';

/**
 * S1-03a: the irradiance budget of the display rig, modelled as three r186 shades a Lambertian wall (see `displayRig.ts`):
 * L = albedo · E / π, NeutralToneMapping (0.04 toe, identity below 0.76, its shoulder above), sRGB encode. Luminance-weighted.
 */
const linearLuminance = (hex: string) => {
  const c = new Color(hex); // three converts sRGB hex to linear (ColorManagement on)
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
};
const PAINT = linearLuminance('#f3f0ea');
const SKY = linearLuminance(DISPLAY_SKY_COLOR);
const GROUND = linearLuminance(DISPLAY_GROUND_COLOR);
const neutral = (v: number) => {
  let x = v - (v < 0.08 ? v - 6.25 * v * v : 0.04);
  if (x >= 0.76) x = 1 - (0.24 * 0.24) / (x + 0.24 - 0.76);
  return x;
};
const srgb = (x: number) => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const screen = (irradiance: number) => srgb(neutral((PAINT * irradiance) / Math.PI));

/** Wall facing `wallAz` (its outward-facing-the-room normal points toward the azimuth `wallAz` on the compass). */
function wallIrradiance(mode: 'SUN' | 'MOON', key: { intensity: number; direction: number[] }, normal: [number, number, number]) {
  // S1-03c: the light objects' own colours and intensities (at night the tint × gain), so the model checks what is mounted.
  const { ambient, hemisphere, sky, ground, gain } = displayBaseLights(mode);
  const s = linearLuminance(sky);
  const g = linearLuminance(ground);
  const up = normal[1];
  const hemi = hemisphere * gain * (g + (s - g) * (0.5 * up + 0.5));
  const dot = Math.max(0, normal[0] * key.direction[0]! + normal[1] * key.direction[1]! + normal[2] * key.direction[2]!);
  // The ambient in units of the day sky colour, as the 03a budget counts it (E = A + …).
  return (ambient * gain * s) / SKY + hemi + key.intensity * dot;
}
const exterior = (azimuth: number, elevation: number, intensity = 1, mode: 'SUN' | 'MOON' = 'SUN') => ({ azimuth, elevation, intensity, color: '#ffffff', mode });
/** The four walls of a rectangular room, as normals facing into the room (the key shines on the one facing it). */
const WALLS: [number, number, number][] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
];
const CEILING: [number, number, number] = [0, -1, 0];

describe('display rig colours', () => {
  it('the ground is a warm near-white at ≈ 0.8 of the sky (linear luminance), both warm (r ≥ g ≥ b)', () => {
    expect(GROUND / SKY).toBeGreaterThan(0.77);
    expect(GROUND / SKY).toBeLessThan(0.83);
    for (const hex of [DISPLAY_SKY_COLOR, DISPLAY_GROUND_COLOR]) {
      const c = new Color(hex);
      expect(c.r).toBeGreaterThanOrEqual(c.g);
      expect(c.g).toBeGreaterThanOrEqual(c.b);
    }
    expect(PAINT).toBeCloseTo(0.873, 2);
  });

  it('day A + H ≈ 2 (2.2 with the specular share), night exactly half', () => {
    const day = displayBaseLights('SUN');
    const night = displayBaseLights('MOON');
    expect(day.ambient + day.hemisphere).toBeGreaterThanOrEqual(2);
    expect(day.ambient + day.hemisphere).toBeLessThanOrEqual(2.3);
    expect(night.ambient).toBeCloseTo(day.ambient / 2);
    expect(night.hemisphere).toBeCloseTo(day.hemisphere / 2);
    expect(displayBase('SUN')).toBe(1);
    expect(displayBase('MOON')).toBeCloseTo(0.5);
  });

  it('tone mapping, shadows and map sizes are the spec values', () => {
    expect(DISPLAY_GL).toEqual({ toneMapping: NeutralToneMapping, toneMappingExposure: 1 });
    expect(DISPLAY_SHADOWS.type).toBe(PCFShadowMap);
    expect(displayShadowMapSize('desktop')).toBe(2048);
    expect(displayShadowMapSize('touch')).toBe(1024);
  });
});

describe('S1-03c night tint (spec L4: 3000 K blended ~50 % toward white, normalised to the day luminance)', () => {
  const day = displayBaseLights('SUN');
  const night = displayBaseLights('MOON');

  it('is 3000 K half-way to white: warm (r > g > b) but not orange (blue over half of red, linear light)', () => {
    expect(NIGHT_TINT_KELVIN).toBe(3000);
    expect(NIGHT_TINT_WHITE_SHARE).toBe(0.5);
    const warm = new Color(kelvinToHex(3000));
    const tint = nightTint();
    expect(Math.max(tint.r, tint.g, tint.b)).toBeCloseTo(1);
    // Half-way in linear light: each channel's distance from white is half of 3000 K's (3000 K's red is already 1, so no rescale).
    expect(warm.r).toBeCloseTo(1);
    expect(1 - tint.g).toBeCloseTo((1 - warm.g) / 2, 3);
    expect(1 - tint.b).toBeCloseTo((1 - warm.b) / 2, 3);
    const sky = new Color(night.sky);
    expect(sky.r).toBeGreaterThan(sky.g);
    expect(sky.g).toBeGreaterThan(sky.b);
    expect(sky.b / sky.r).toBeGreaterThan(0.5);
    // 3000 K alone would be orange: blue under a fifth of red.
    expect(warm.b / warm.r).toBeLessThan(0.2);
  });

  it("carries the day colours' luminance: walls, ceiling and floor get exactly half the day's base at night", () => {
    expect(day.gain).toBe(1);
    expect(day.sky).toBe(DISPLAY_SKY_COLOR);
    expect(day.ground).toBe(DISPLAY_GROUND_COLOR);
    expect(night.gain * linearLuminance(night.sky)).toBeCloseTo(SKY, 6);
    // The ground keeps the day's ground / sky ratio (8-bit rounding only).
    expect(linearLuminance(night.ground) / linearLuminance(night.sky)).toBeCloseTo(GROUND / SKY, 2);
    const noKey = { intensity: 0, direction: [0, 1, 0] };
    for (const n of [...WALLS, CEILING, [0, 1, 0] as [number, number, number]])
      expect(wallIrradiance('MOON', noKey, n) / wallIrradiance('SUN', noKey, n)).toBeCloseTo(0.5, 2);
    // The environment strengths follow the budget, not the gain.
    expect(displayBase('MOON')).toBeCloseTo(0.5);
  });
});

describe('key light', () => {
  it('follows the azimuth, clamps the elevation to 40…60°, and caps the intensity', () => {
    expect(keyElevation(5)).toBe(KEY_ELEVATION_MIN);
    expect(keyElevation(90)).toBe(KEY_ELEVATION_MAX);
    expect(keyElevation(50)).toBe(50);
    for (const [az, el] of [[0, 10], [128, 55], [270, 85]] as const) {
      const angles = sunAngles(keyLight(exterior(az, el)).direction);
      expect(angles.azimuth).toBeCloseTo(az, 6);
      expect(angles.elevation).toBeCloseTo(keyElevation(el), 6);
    }
    expect(keyLight(exterior(0, 45, 1)).intensity).toBeCloseTo(0.3);
    expect(keyLight(exterior(0, 45, 3)).intensity).toBe(KEY_MAX);
    expect(KEY_MAX).toBeLessThanOrEqual(0.8);
    expect(keyLight(exterior(0, 45, 0.1, 'MOON')).intensity).toBeCloseTo(0.03); // the moon preset
    // The cap follows the base: half at night.
    expect(keyLight(exterior(0, 45, 3, 'MOON')).intensity).toBeCloseTo(KEY_MAX / 2);
    expect(keyDirection({ azimuth: 90, elevation: 10 })).toEqual(keyLight(exterior(90, 10)).direction);
    expect(keyLight({ ...exterior(0, 45), color: '#123456' }).color).toBe('#123456');
  });
});

describe('irradiance budget (spec §3: walls 175-225 day, 90-150 night; ceiling within 15 of the walls; walls within 20)', () => {
  const sweep = (mode: 'SUN' | 'MOON', intensity: number) => {
    const out: { walls: number[]; ceiling: number }[] = [];
    for (let az = 0; az < 360; az += 15)
      for (let el = 5; el <= 90; el += 5) {
        const key = keyLight(exterior(az, el, intensity, mode));
        const walls = WALLS.map((n) => screen(wallIrradiance(mode, key, n)));
        out.push({ walls, ceiling: screen(wallIrradiance(mode, key, CEILING)) });
      }
    return out;
  };

  it('day, default and strongest sun: every wall in 175-225, wall-to-wall spread ≤ 20, ceiling within 15 of the wall mean', () => {
    for (const intensity of [1, 3]) {
      for (const { walls, ceiling } of sweep('SUN', intensity)) {
        for (const w of walls) {
          expect(w).toBeGreaterThanOrEqual(175);
          expect(w).toBeLessThanOrEqual(225);
        }
        expect(Math.max(...walls) - Math.min(...walls)).toBeLessThanOrEqual(20);
        const mean = walls.reduce((a, b) => a + b, 0) / walls.length;
        expect(Math.abs(ceiling - mean)).toBeLessThanOrEqual(15);
      }
    }
  });

  it('night (moon preset 0.1, and the moon slider at 1 and 3): walls 90-150, spread ≤ 20, ceiling within 15 of the wall mean', () => {
    for (const { walls, ceiling } of [...sweep('MOON', 0.1), ...sweep('MOON', 1), ...sweep('MOON', 3)]) {
      for (const w of walls) {
        expect(w).toBeGreaterThanOrEqual(90);
        expect(w).toBeLessThanOrEqual(150);
      }
      expect(Math.max(...walls) - Math.min(...walls)).toBeLessThanOrEqual(20);
      const mean = walls.reduce((a, b) => a + b, 0) / walls.length;
      expect(Math.abs(ceiling - mean)).toBeLessThanOrEqual(15);
    }
  });

  it('records the modelled values (upper bounds: the specular lobe takes a few percent of the base)', () => {
    const unlit = screen(wallIrradiance('SUN', { intensity: 0, direction: [0, 1, 0] }, WALLS[0]!));
    const ceiling = screen(wallIrradiance('SUN', { intensity: 0, direction: [0, 1, 0] }, CEILING));
    const night = screen(wallIrradiance('MOON', { intensity: 0, direction: [0, 1, 0] }, WALLS[0]!));
    expect(unlit).toBeCloseTo(194, 0);
    expect(ceiling).toBeCloseTo(191, 0);
    expect(night).toBeCloseTo(137, 0);
  });
});
