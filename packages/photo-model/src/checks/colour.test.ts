import { describe, expect, it } from 'vitest';
import { COLOUR_FLAT_PATCH, type ColourChoice } from '../build.js';
import { COLOUR_DIFFERS_DELTA_E, COLOUR_UNSURE_SPREAD, checkColour, colourVerdict, deltaE2000, labOf } from './colour.js';

const choice = (stated: string, sampled: string | null, spread: number | null, used: ColourChoice['used'] = 'stated'): ColourChoice => ({ material: 'm', stated, sampled, spread, used });

describe('COLOUR_DIFFERS', () => {
  it('turns sRGB into CIELAB', () => {
    const close = (lab: readonly number[], to: number[]) => lab.forEach((value, i) => expect(value).toBeCloseTo(to[i]!, 1));
    close(labOf('#ffffff'), [100, 0, 0]);
    close(labOf('#000000'), [0, 0, 0]);
    close(labOf('#ff0000'), [53.24, 80.09, 67.2]);
    close(labOf('#0000ff'), [32.3, 79.19, -107.86]);
    close(labOf('#808080'), [53.59, 0, 0]);
  });

  it('measures CIEDE2000 as the reference pairs of Sharma, Wu and Dalal give it', () => {
    const pairs: [number[], number[], number][] = [
      [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
      [[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
      [[50, -1.3802, -84.2814], [50, 0, -82.7485], 1],
      [[50, 0, 0], [50, -1, 2], 2.3669],
      [[50, 2.5, 0], [50, 0, -2.5], 4.3065],
      [[50, 2.5, 0], [73, 25, -18], 27.1492],
      [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
      [[63.0109, -31.0961, -5.8663], [62.8187, -29.7946, -4.0864], 1.263],
      [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
    ];
    for (const [one, two, expected] of pairs) {
      expect(deltaE2000(one as [number, number, number], two as [number, number, number])).toBeCloseTo(expected, 4);
      expect(deltaE2000(two as [number, number, number], one as [number, number, number])).toBeCloseTo(expected, 4);
    }
    expect(deltaE2000(labOf('#b8a68a'), labOf('#b8a68a'))).toBe(0);
  });

  it('passes a stated colour the photo agrees with', () => {
    expect(checkColour(choice('#b8a68a', '#b6a58c', 4), 'fabric')).toEqual({ material: 'm', outcome: 'SAME', evidence: 'sample', deltaE: expect.any(Number), stated: '#b8a68a', seen: '#b6a58c', spread: 4, threshold: 10, spreadLimit: 14 });
    expect(checkColour(choice('#b8a68a', '#b6a58c', 4), 'fabric').deltaE).toBeLessThan(2);
  });

  it('fails a stated colour the photo does not show, when the sample is a flat patch', () => {
    // Stated beige, the photo shows dark brown there.
    const found = checkColour(choice('#b8a68a', '#5b4a36', 6), 'fabric');
    expect(found).toMatchObject({ outcome: 'DIFFERS', evidence: 'sample', spread: 6 });
    expect(found.deltaE).toBeGreaterThan(30);
    // The build used the sample instead: the model shows what the photo shows.
    expect(checkColour(choice('#b8a68a', '#5b4a36', 6, 'sampled'), 'fabric')).toMatchObject({ outcome: 'SAMPLED_USED', deltaE: found.deltaE });
  });

  it('a busy sample makes it unsure, not a fault: an edge, a highlight or a pattern is not a material\'s colour', () => {
    expect(checkColour(choice('#b8a68a', '#5b4a36', 47.9), 'fabric')).toMatchObject({ outcome: 'DIFFERS_UNSURE', spread: 47.9 });
    // The mean of the patch a tile was cut from is evidence too, but no spread is known for it.
    expect(checkColour(choice('#b8a68a', null, null), 'fabric', '#5b4a36')).toMatchObject({ outcome: 'DIFFERS_UNSURE', evidence: 'swatch', seen: '#5b4a36', spread: null });
    expect(checkColour(choice('#b8a68a', null, null), 'fabric', '#b5a48b')).toMatchObject({ outcome: 'SAME', evidence: 'swatch' });
  });

  it('holds its thresholds at the boundary: 10 is the same, a spread of 14 is flat', () => {
    expect([COLOUR_DIFFERS_DELTA_E, COLOUR_UNSURE_SPREAD, COLOUR_FLAT_PATCH]).toEqual([10, 14, 14]);
    expect(colourVerdict(10, 0)).toBe('SAME');
    expect(colourVerdict(10.1, 0)).toBe('DIFFERS');
    expect(colourVerdict(10.1, 14)).toBe('DIFFERS');
    expect(colourVerdict(10.1, 14.1)).toBe('DIFFERS_UNSURE');
    expect(colourVerdict(10.1, null)).toBe('DIFFERS_UNSURE');
    expect(colourVerdict(9.9, 80)).toBe('SAME');
    // Two greys a little under and a little over ten apart.
    expect(checkColour(choice('#808080', '#676767', 0), 'plastic')).toMatchObject({ outcome: 'SAME', deltaE: 9.9 });
    expect(checkColour(choice('#808080', '#666666', 0), 'plastic')).toMatchObject({ outcome: 'DIFFERS', deltaE: 10.3 });
  });

  it('cannot tell without a sample, or for a surface that shows the room instead of its colour', () => {
    expect(checkColour(choice('#26282a', null, null), 'metal_painted')).toMatchObject({ outcome: 'NO_SAMPLE', evidence: null, deltaE: null, seen: null });
    for (const preset of ['mirror', 'glass_clear', 'metal_chrome', 'lacquer_gloss'] as const) {
      expect(checkColour(choice('#dfe3e6', '#101010', 2), preset)).toMatchObject({ outcome: 'NO_OWN_COLOUR', deltaE: null });
    }
  });
});
