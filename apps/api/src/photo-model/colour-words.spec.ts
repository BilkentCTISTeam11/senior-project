import { describe, expect, it } from 'vitest';
import { saidColours, WORD_REACH, WORD_SHADE_REACH } from './colour-words';
import { labToLinear, linearToLabExact, within } from './material-tint';

describe('OC-34 (R14): colour words of the vendor\'s hint', () => {
  it('reads a colour with its shade and the class it is said of, in Turkish and English', () => {
    expect(saidColours('kadife koyu kahverengi')).toEqual([{ class: 'fabric', lab: [28.5, 9, 12.75], reach: WORD_SHADE_REACH }]);
    expect(saidColours('Dark brown velvet')).toEqual(saidColours('kadife koyu kahverengi'));
    expect(saidColours('deri altın ve bej arası')).toEqual([{ class: 'leather', lab: [71, 4, 22], reach: WORD_REACH }]);
    expect(saidColours('gri')).toMatchObject([{ class: null }]);
  });
  it.each(['', 'meşe ahşap', 'kahverengi değil', 'kahverengi istemiyorum', "don't make it black", 'siyah olmayan kumaş', 'beyaz değildir', 'kadife #4A2F25 kahverengi', 'bej ayaklar', 'siyah ayaklı masa', 'siyah metal ayaklı ahşap masa',
    'oak table with black legs', 'black steel legs wooden top', 'meşe gövde beyaz kapaklar', 'altın ayaklı', 'black walnut', 'red oak', 'white oak', 'meşe kahve sehpası', 'kahve köpüğü', 'sütlü kahve', 'siyah beyaz kumaş',
    'siyah ve beyaz kumaş', 'sarı yastıklar', 'kahverengi deri beyaz ahşap', 'kahverengi kadife bej deri', 'açık koyu gri', 'siyah mermer'])('says nothing: "%s"', (hint) => {
    expect(saidColours(hint)).toEqual([]);
  });
  it('a colour the word covers stays; another moves to its edge, no further', () => {
    const said = saidColours('koyu kahverengi')[0]!;
    const inside = labToLinear([30, 10, 12]);
    within(inside, said).forEach((v, i) => expect(v).toBeCloseTo(inside[i]!, 4));
    const [l, a, b] = linearToLabExact(within(labToLinear([60, 20, 4]), said));
    expect(l).toBeCloseTo(34.5, 1);
    expect(Math.hypot(a - 9, b - 12.75)).toBeCloseTo(4, 1);
  });
});
