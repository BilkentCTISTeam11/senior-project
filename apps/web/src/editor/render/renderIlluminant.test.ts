import { kelvinToLinearRgb, openingEmission, type RenderLighting } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { NEUTRAL_ILLUMINANT, sceneIlluminant } from './renderIlluminant';

/** LV-8i white balance: the white point comes from the lighting inventory (lamp colours by lumens, daylight openings by emitted flux). */
const light = (lumens: number, cctK: number) => ({ id: `l${lumens}-${cctK}`, lumens, cctK }) as never;
const lighting = (lights: unknown[], daylight: unknown = { on: false, openings: [] }): RenderLighting => ({ lights, daylight }) as never;
const y = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

describe('sceneIlluminant', () => {
  it('no light at all is the neutral white', () => {
    expect(sceneIlluminant(lighting([]))).toEqual(NEUTRAL_ILLUMINANT);
    expect(sceneIlluminant(lighting([light(0, 3000)]))).toEqual(NEUTRAL_ILLUMINANT);
  });

  it('one 3000 K lamp is that lamp\'s colour, Y-normalised (warm: red above blue)', () => {
    const out = sceneIlluminant(lighting([light(800, 3000)]));
    const expected = kelvinToLinearRgb(3000);
    for (let c = 0; c < 3; c++) expect(out[c]).toBeCloseTo(expected[c]! / y(expected), 6);
    expect(out[0]).toBeGreaterThan(out[2]);
    expect(y(out)).toBeCloseTo(1, 6);
  });

  it('mixed lamps are weighted by lumens: nine times the flux at 3000 K sits nine parts in ten towards it', () => {
    const warm = kelvinToLinearRgb(3000);
    const cool = kelvinToLinearRgb(6500);
    const out = sceneIlluminant(lighting([light(900, 3000), light(100, 6500)]));
    const mean = [0, 1, 2].map((c) => 0.9 * warm[c]! + 0.1 * cool[c]!);
    for (let c = 0; c < 3; c++) expect(out[c]).toBeCloseTo(mean[c]! / y(mean), 6);
  });

  it('a 6500 K scene is (nearly) neutral', () => {
    const out = sceneIlluminant(lighting([light(500, 6500)]));
    const cool = kelvinToLinearRgb(6500);
    expect(out[0]! / out[2]!).toBeCloseTo(cool[0]! / cool[2]!, 6);
    expect(Math.abs(out[0]! - 1)).toBeLessThan(0.1);
    expect(Math.abs(out[2]! - 1)).toBeLessThan(0.1);
  });

  it('daylight openings count by emitted flux (nits x pi x area) together with lamps; daylight off adds nothing', () => {
    const daylight = {
      on: true,
      sun: { toSun: [0, 1, 0], illuminanceLux: 0, colour: [1, 1, 1] },
      sky: { illuminanceLux: 10000, cctK: 6500, colour: [0.8, 1, 1.3] },
      openings: [{ id: 'w', normal: [0, 0, 1], transmission: 1, width: 1, height: 2, exposure: 'OUTSIDE', kind: 'WINDOW' }],
    };
    const emission = openingEmission(daylight as never, daylight.openings[0] as never);
    const flux = emission.nits * Math.PI * 2;
    const lamp = kelvinToLinearRgb(3000);
    const out = sceneIlluminant(lighting([light(flux, 3000)], daylight));
    const mean = [0, 1, 2].map((c) => (flux * lamp[c]! + flux * emission.colour[c]!) / (2 * flux));
    for (let c = 0; c < 3; c++) expect(out[c]).toBeCloseTo(mean[c]! / y(mean), 5);
    const off = sceneIlluminant(lighting([light(flux, 3000)], { ...daylight, on: false }));
    const lampOnly = lamp.map((v) => v / y(lamp));
    for (let c = 0; c < 3; c++) expect(off[c]).toBeCloseTo(lampOnly[c]!, 6);
  });
});
