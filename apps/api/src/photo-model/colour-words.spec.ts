import { describe, expect, it } from 'vitest';
import { saidColours } from './colour-words';
import { labToLinear, linearToLabExact, within } from './material-tint';

describe('OC-34 (R14): colour words of the vendor\'s hint', () => {
  it('reads a colour with its shade and the kind it is said of, in Turkish and English', () => {
    expect(saidColours('kadife koyu kahverengi')).toEqual([{ class: 'fabric', l: [0, 35], hue: [40, 80], c: [6, 40] }]);
    expect(saidColours('Dark brown velvet')).toEqual(saidColours('kadife koyu kahverengi'));
    expect(saidColours('deri altın ve bej arası bir renk')).toEqual([{ class: 'leather', l: [56, 85], hue: [62.5, 99], c: [12, 41] }]);
    expect(saidColours('gri')).toMatchObject([{ class: null, hue: null }]);
    // A kind makes a clause stand alone before one that is not understood.
    expect(saidColours('kadife koyu kahverengi, ahşap ayak')).toEqual(saidColours('kadife koyu kahverengi'));
  });
  it.each(['', 'meşe ahşap', 'kahverengi değil', 'kahverengi istemiyorum', "don't make it black", 'siyah olmayan kumaş', 'beyaz değildir', 'kadife #4A2F25 kahverengi', 'bej ayaklar', 'siyah ayaklı masa', 'siyah metal ayaklı ahşap masa',
    'oak table with black legs', 'black steel legs wooden top', 'meşe gövde beyaz kapaklar', 'altın ayaklı', 'black walnut', 'red oak', 'white oak', 'meşe kahve sehpası', 'kahve köpüğü', 'sütlü kahve', 'siyah beyaz kumaş',
    'siyah ve beyaz kumaş', 'sarı yastıklar', 'kahverengi deri beyaz ahşap', 'kahverengi kadife bej deri', 'açık koyu gri', 'siyah mermer', 'siyah biye', 'black piping', 'sarı minder', 'siyah abajur', 'gri koltuk, siyah biye', 'Koltuk ayakları; siyah', 'ayaklar, siyah', 'Ayak rengi\nsiyah', 'red\nlegs', 'no, black', 'Yastıklar\nsarı kadife', 'kolçaklar, siyah deri', 'olmasın, siyah kumaş', 'siyah, ayaklar', 'kırmızı mavi arası'])('says nothing: "%s"', (hint) => {
    expect(saidColours(hint)).toEqual([]);
  });
  const at = (hint: string, lab: number[]) => linearToLabExact(within(labToLinear(lab), saidColours(hint)[0]!)).map((v) => Math.round(v) + 0);
  it.each([['yeşil', [60, -8, 10]], ['yeşil', [45, -8, 28]], ['mavi', [75, -6, -15]], ['açık mavi', [82, -5, -12]], ['koyu gri', [30, 0, -1]], ['açık kahverengi', [62, 16, 30]], ['pembe', [75, 15, -4]], ['bordo', [25, 25, -2]]] as [string, number[]][])('%s: a photo that agrees stays: %j', (hint, lab) => {
    expect(at(hint, lab)).toEqual(lab);
  });
  it('only what disagrees moves, to the edge of the word', () => {
    const [l, a, b] = at('koyu kahverengi', [41, 16, 6]) as [number, number, number];
    expect(l).toBe(35);
    expect(Math.abs(Math.hypot(a, b) - Math.hypot(16, 6))).toBeLessThan(1);
    expect(Math.atan2(b, a) * 180 / Math.PI).toBeCloseTo(40, -1);
    expect(at('gri', [50, 1, -3])).toEqual([50, 1, -3]);
    for (const grey of [[60, 0, 0], [60, 0.3, 0], [60, 0, -0.3]]) expect(at('mavi', grey)).toEqual([60, -1, -6]);
  });
});
