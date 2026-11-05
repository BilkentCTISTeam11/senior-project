/**
 * CV2-05v-5: pure variant labels, material and colour vocabularies, mount phrase, photo chip, hold rule, price and names.
 * Synthetic families unless a test says "golden": the golden fixture holds ten real ABO families (CC BY 4.0).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assertDistinctOptionLabels,
  COLOUR_DICTIONARY,
  COLOUR_FACET_TOKENS,
  deriveFamilyOptions,
  deriveFamilyOptionSet,
  deriveFamilyPrice,
  deriveSiblingName,
  deriveSiblingSlug,
  dimsDiffer,
  isOrdinalOptionLabel,
  ordinalLabel,
  isValidOptionLabel,
  matchColours,
  matchMaterials,
  MATERIAL_DICTIONARY,
  materialLabel,
  measuredSizePart,
  MOUNT_PHRASE_TR,
  nameFragments,
  nearestColourPart,
  parseSizeText,
  VARIANT_AXES,
  variantAxisFlags,
  variantAxisFromFlags,
  type FamilyMemberSource,
  type VariantDims,
  type VariantMount,
} from './variant-labels';
import {
  familyAxisAllowsColour,
  familyAxisFlags,
  familyAxisFromFlags,
  FAMILY_AXES,
  FAMILY_PICKER_AXES,
  isAcceptableFamilyLabel,
  isOrdinalLabel,
  ORDINAL_MOUNT_PHRASES,
} from '../../../apps/api/src/catalog/product-families';
import { MAX_FAMILY_MEMBERS } from './selection-r4';
import { seedSlug } from './slug';

const DIMS: VariantDims = { width: 1, depth: 0.5, height: 0.8 };
let counter = 0;
function member(over: Partial<FamilyMemberSource> & { id: string }): FamilyMemberSource {
  counter += 1;
  return {
    modelId: over.id,
    privateName: over.privateName ?? 'Test Article',
    listing: over.listing ?? {},
    dims: over.dims ?? DIMS,
    mount: over.mount ?? 'floor',
    firstImageSha256: over.firstImageSha256 ?? `img-${over.id}-${counter}`,
  };
}
const named = (id: string, tail: string, extra: Partial<FamilyMemberSource> = {}) =>
  member({ id, privateName: `Test Article${tail === '' ? '' : `, ${tail}`}`, ...extra });

describe('axis flags (mirror of the API helpers)', () => {
  it('round-trips the eight axes and maps no flag to OTHER', () => {
    for (const axis of VARIANT_AXES)
      expect(variantAxisFromFlags(variantAxisFlags(axis)), axis).toBe(axis);
    expect(VARIANT_AXES).toHaveLength(8);
    expect(variantAxisFromFlags({ colour: false, material: false, size: false })).toBe('OTHER');
    expect(variantAxisFromFlags({ colour: true, material: true, size: false })).toBe(
      'COLOUR_MATERIAL',
    );
    expect(variantAxisFromFlags({ colour: false, material: true, size: true })).toBe(
      'MATERIAL_SIZE',
    );
  });
});

describe('dictionaries', () => {
  it('colour dictionary: unique words, valid hex, labels fit the option label rules', () => {
    const seen = new Map<string, string>();
    for (const entry of COLOUR_DICTIONARY.entries) {
      expect(isValidOptionLabel(entry.tr), entry.tr).toBe(true);
      for (const word of [...entry.words, ...(entry.listingOnlyWords ?? [])]) {
        expect(seen.get(word), word).toBeUndefined();
        seen.set(word, entry.tr);
      }
    }
    expect(seen.size).toBeGreaterThan(300);
  });

  it('material dictionary: about 25 entries, unique keys and words, both languages', () => {
    const keys = MATERIAL_DICTIONARY.entries.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThanOrEqual(25);
    expect(keys.length).toBeLessThanOrEqual(30);
    const words = MATERIAL_DICTIONARY.entries.flatMap((e) => e.words);
    expect(new Set(words).size).toBe(words.length);
    for (const key of keys) {
      expect(isValidOptionLabel(materialLabel(key, 'tr')), key).toBe(true);
      expect(materialLabel(key, 'en').length).toBeGreaterThan(0);
    }
    expect(materialLabel('leather')).toBe('Deri');
    expect(materialLabel('leather', 'en')).toBe('Leather');
    expect(() => materialLabel('unobtainium')).toThrow('material_key_unknown');
  });

  it('every facet token equals a token of seed/catalog.json (pinned fixture, recomputed from the seed file)', () => {
    const seedBytes = readFileSync(new URL('../../../seed/catalog.json', import.meta.url));
    const fixture = JSON.parse(
      readFileSync(new URL('./testing/colour-facet-vocabulary.json', import.meta.url), 'utf8'),
    ) as { sourceSha256: string; tokens: string[] };
    expect(createHash('sha256').update(seedBytes).digest('hex')).toBe(fixture.sourceSha256);
    const seed = JSON.parse(seedBytes.toString('utf8')) as {
      products: Array<{ colours?: string[] }>;
    };
    const fromSeed = [...new Set(seed.products.flatMap((p) => p.colours ?? []))].sort();
    expect(fixture.tokens).toEqual(fromSeed);
    expect(fixture.tokens).toHaveLength(31);
    expect(COLOUR_FACET_TOKENS.length).toBeGreaterThan(10);
    for (const token of COLOUR_FACET_TOKENS) expect(fixture.tokens, token).toContain(token);
  });

  it('mount phrases are the four dictionary phrases', () => {
    expect(MOUNT_PHRASE_TR).toEqual({
      floor: 'Zemin',
      wall: 'Duvara monte',
      ceiling: 'Tavana monte',
      surface: 'Yüzey üstü',
    });
  });
});

describe('every Turkish label is unique', () => {
  it('colour labels, material labels and mount phrases never repeat', () => {
    const colours = COLOUR_DICTIONARY.entries.map((e) => e.tr);
    expect(new Set(colours).size, 'colour labels').toBe(colours.length);
    const materials = MATERIAL_DICTIONARY.entries.map((e) => e.tr);
    expect(new Set(materials).size, 'material labels').toBe(materials.length);
    const english = MATERIAL_DICTIONARY.entries.map((e) => e.en);
    expect(new Set(english).size, 'material English labels').toBe(english.length);
    expect(new Set(Object.values(MOUNT_PHRASE_TR)).size).toBe(4);
  });

  it('a dark/light word in front of any colour word never reads like a different colour', () => {
    // identity is the label: whatever route reaches a label, the same label is the same hex and facet
    const seen = new Map<string, string>();
    for (const entry of COLOUR_DICTIONARY.entries)
      for (const word of [...entry.words, ...(entry.listingOnlyWords ?? [])])
        for (const text of [word, `dark ${word}`, `light ${word}`]) {
          const part = matchColours(text, true).parts[0];
          if (!part) continue;
          const sig = `${part.hex}|${part.facet}`;
          expect(seen.get(part.label) ?? sig, `${text} -> ${part.label}`).toBe(sig);
          seen.set(part.label, sig);
        }
  });

  it('dark brown and slate brown are two colours with two labels', () => {
    expect(matchColours('Dark Brown', false).parts[0]!.label).toBe('Koyu kahverengi');
    expect(matchColours('Slate Brown', false).parts[0]!.label).toBe('Kahve-gri');
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Indigo'),
        named('b', 'Ivory'),
        named('c', 'Dark Brown'),
        named('d', 'Slate Brown'),
      ],
      'a',
    );
    expect([...set.options.values()].map((o) => o.label)).toEqual([
      'Lacivert',
      'Fildişi',
      'Koyu kahverengi',
      'Kahve-gri',
    ]);
  });

  it('every dictionary label and mount phrase is a valid label for the API rule and the database CHECK', () => {
    const labels = [
      ...COLOUR_DICTIONARY.entries.map((e) => e.tr),
      ...COLOUR_DICTIONARY.entries.flatMap((e) =>
        ['Koyu', 'Açık'].map(
          (m) => `${m} ${e.tr.charAt(0).toLocaleLowerCase('tr-TR')}${e.tr.slice(1)}`,
        ),
      ),
      ...MATERIAL_DICTIONARY.entries.map((e) => e.tr),
      ...Object.values(MOUNT_PHRASE_TR),
    ];
    for (const label of labels) {
      expect(isValidOptionLabel(label), label).toBe(isAcceptableFamilyLabel(label));
      expect(isAcceptableFamilyLabel(label), label).toBe(true);
    }
  });
});

describe('Turkish casing', () => {
  it('lower-cases the first letter by Turkish rules (İnci -> Açık inci, Iş -> Koyu ış)', () => {
    expect(matchColours('light pearl', false).parts[0]!.label).toBe('Açık inci');
    expect(matchColours('dark pearl', false).parts[0]!.label).toBe('Koyu inci');
    expect(matchColours('pearl', false).parts[0]!.label).toBe('İnci');
    // no combining dot above (U+0307) from a locale-free lower-case
    expect(matchColours('light pearl', false).parts[0]!.label).not.toMatch(/\u0307/u);
    expect('İ'.toLocaleLowerCase('tr-TR')).toBe('i');
  });

  it('matches upper-case and accented input words', () => {
    expect(matchColours('GREY', false).parts[0]!.label).toBe('Gri');
    expect(matchColours('Crème', false).parts[0]!.label).toBe('Krem');
  });
});

describe('colour matching', () => {
  it('finds colours, longest phrase first, with their label, hex and facet token', () => {
    expect(matchColours('Dark Grey', true).parts.map((p) => p.label)).toEqual(['Koyu gri']);
    expect(matchColours('dark grey', true).parts[0]).toMatchObject({
      hex: '#4d4d4d',
      facet: 'antrasit',
    });
    expect(matchColours('Matte Black', true).parts[0]).toMatchObject({
      label: 'Mat siyah',
      facet: 'mat siyah',
    });
    expect(matchColours('Off-White', true).parts[0]).toMatchObject({
      label: 'Kırık beyaz',
      facet: 'kırık beyaz',
    });
    expect(matchColours('Natural Oak', true).parts[0]).toMatchObject({
      label: 'Doğal meşe',
      facet: 'doğal meşe',
    });
  });

  it('turns a dark/light word before a plain colour into Koyu/Açık with a mixed hex', () => {
    const dark = matchColours('Dark Oak', true).parts[0]!;
    expect(dark.label).toBe('Koyu meşe');
    expect(dark.facet).toBe('meşe');
    expect(dark.hex).toMatch(/^#[0-9a-f]{6}$/);
    expect(dark.hex).not.toBe(matchColours('Oak', true).parts[0]!.hex);
    // an explicit phrase wins over the generic modifier
    expect(matchColours('Dark Walnut', true).parts[0]!.label).toBe('Ceviz');
    expect(matchColours('light tan', false).parts[0]!.label).toBe('Açık taba');
  });

  it('splits lists into separate colours and keeps at most three', () => {
    expect(matchColours('Blue, Gray, Ivory', true).parts.map((p) => p.label)).toEqual([
      'Mavi',
      'Gri',
      'Fildişi',
    ]);
    expect(matchColours('Black/White', true).parts.map((p) => p.label)).toEqual(['Siyah', 'Beyaz']);
    expect(matchColours('Pink and Green', true).parts.map((p) => p.label)).toEqual([
      'Pembe',
      'Yeşil',
    ]);
    expect(matchColours('red, blue, green, black', true).parts).toHaveLength(3);
    // "blue gray" is a phrase only inside one list item
    expect(matchColours('Blue Gray', true).parts.map((p) => p.label)).toEqual(['Mavi-gri']);
  });

  it('listing-only words count in listing fields but not in name tails', () => {
    expect(matchColours('Multicolor', true).parts[0]!.label).toBe('Çok renkli');
    expect(matchColours('Wood', true).parts[0]!.label).toBe('Ahşap');
    expect(matchColours('Wood', false).parts).toHaveLength(0);
    expect(matchColours('Linen', true).parts[0]!.label).toBe('Keten rengi');
    expect(matchColours('Linen', false).parts).toHaveLength(0);
  });

  it('ignores brand names, unknown words and digits', () => {
    expect(matchColours('Stone & Beam Casual Rug, grey', false).parts.map((p) => p.label)).toEqual([
      'Gri',
    ]);
    expect(matchColours('Smoky Teal', true).parts.map((p) => p.label)).toEqual(['Füme', 'Petrol']);
    expect(matchColours('xyz 12 123', true).parts).toHaveLength(0);
    expect(matchColours('', true)).toEqual({ parts: [], consumed: new Set() });
  });

  it('names a colour code by the nearest dictionary colour, or none when far away', () => {
    expect(nearestColourPart('#F5F5F2')!.label).toBe('Beyaz');
    expect(nearestColourPart('#1C1C1C')!.label).toBe('Siyah');
    expect(nearestColourPart('1c1c1c')!.label).toBe('Siyah');
    expect(nearestColourPart('not a code')).toBeNull();
  });
});

describe('material matching', () => {
  const keys = (text: string) => matchMaterials(text).keys;
  it('maps English listing words to material keys', () => {
    expect(keys('Genuine Leather')).toEqual(['leather']);
    expect(keys('Faux Leather')).toEqual(['faux_leather']);
    expect(keys('PU leather and metal legs')).toEqual(['faux_leather', 'metal']);
    expect(keys('Velvet')).toEqual(['velvet']);
    expect(keys('solid wood')).toEqual(['wood']);
    expect(keys('Wooden frame')).toEqual(['wood']);
    expect(keys('Seagrass')).toEqual(['jute']);
    expect(keys('Leatherette')).toEqual(['faux_leather']);
    expect(keys('Polyurethane')).toEqual(['faux_leather']);
  });

  it('keeps at most the two first matches and drops duplicates', () => {
    expect(keys('Wood, Metal, Glass')).toEqual(['wood', 'metal']);
    expect(keys('wood wooden woods')).toEqual(['wood']);
  });

  it('drops a generic fabric when a specific textile matched, and foam unless it is the only match', () => {
    expect(keys('Fabric')).toEqual(['fabric']);
    expect(keys('Fabric, Velvet')).toEqual(['velvet']);
    expect(keys('Upholstered in linen')).toEqual(['linen']);
    expect(keys('Foam')).toEqual(['foam']);
    expect(keys('Foam and wood frame')).toEqual(['wood']);
  });

  it('does not treat wood species as materials and ignores unknown or foreign words', () => {
    expect(keys('Walnut')).toEqual([]);
    expect(keys('Oak')).toEqual([]);
    expect(keys('Holz')).toEqual([]);
    expect(keys('pineapple')).toEqual([]); // 'pine' + five more letters is not 'pine'
  });

  it('skips the tokens the colour pass consumed', () => {
    const colour = matchColours('Natural Linen', false);
    expect(colour.parts[0]!.label).toBe('Keten rengi');
    expect(matchMaterials('Natural Linen', colour.consumed).keys).toEqual([]);
    expect(matchMaterials('Linen Wool', new Set([0])).keys).toEqual(['wool']);
  });

  it('strips brand names before matching', () => {
    expect(keys('Stone & Beam')).toEqual([]);
  });
});

describe('size parsing', () => {
  const label = (text: string) => parseSizeText(text)?.label ?? null;
  it('converts inches, feet and millimetres to whole centimetres', () => {
    expect(label('93"W')).toBe('236 cm');
    expect(label('Sofa 87 inch')).toBe('221 cm');
    expect(label('40" x 60"')).toBe('102 × 152 cm');
    expect(label('45 x 18 x 2.5 Inches')).toBe('114 × 46 × 6 cm');
    expect(label('75 x 25 x 128cm')).toBe('75 × 25 × 128 cm');
    expect(label('600 mm')).toBe('60 cm');
    expect(label('8 x 10 Foot')).toBe('244 × 305 cm');
    expect(label("2' x 4'")).toBe('61 × 122 cm');
    expect(label('Rug 5\'3" x 7\'3"')).toBe('160 × 221 cm');
    expect(label("7' 10\" x 10'")).toBe('239 × 305 cm');
    expect(label('Round 5\'3"')).toBe('160 cm');
  });

  it('never prints an English unit', () => {
    for (const text of ['93"W', '40" x 60"', '8 x 10 Foot', '600 mm'])
      expect(label(text)).not.toMatch(/in|ft|foot|inch|mm/u);
  });

  it('reads seat counts, sets, packs and size words', () => {
    expect(label('3-Seat')).toBe('3 kişilik');
    expect(label('three seater')).toBe('3 kişilik');
    expect(label('Set of 4')).toBe('4 parçalı set');
    expect(label('Pack of 2')).toBe('2 adet');
    expect(label('4-pack')).toBe('4 adet');
    expect(label('Queen')).toBe('Queen');
    expect(label('X-Large')).toBe('Çok büyük');
    expect(label('Large')).toBe('Büyük');
    expect(label('Twin')).toBe('Tek kişilik');
  });

  it('does not read a unit inside a word: "Set 2 Ink Blue", "Cushion 3 Individual", "Rug 5 inside"', () => {
    for (const text of [
      'Set 2 Ink Blue',
      'Cushion 3 Individual',
      'Rug 5 inside',
      '4 Indigo',
      '2 mmm',
      '3 feeling',
      '4 inx',
      '7 cmx',
      '5 cmxy',
      'Frame 12 mmx',
    ])
      expect(parseSizeText(text), text).toBeNull();
    expect(label('Rug 5 in')).toBe('13 cm');
    expect(label('5 in, Blue')).toBe('13 cm');
    expect(label('Rug 5 inches wide')).toBe('13 cm');
    expect(label('10 cm.')).toBe('10 cm');
    expect(label('2 ft')).toBe('61 cm');
  });

  it('reads a dimension chain whose unit is glued to the separator "x": "Panel 10cmx20cm" (05v-5 review regression)', () => {
    expect(label('Panel 10cmx20cm')).toBe('10 × 20 cm');
    expect(label('Panel 10cmx20cmx30cm')).toBe('10 × 20 × 30 cm');
    expect(label('Frame 12inx16in')).toBe('30 × 41 cm');
    expect(label('Rug 60mmx90mm')).toBe('6 × 9 cm');
    // the neighbouring letters stay refused
    for (const text of ['Set 2 Inky Blue', '5 incher', '3 cmy'])
      expect(parseSizeText(text), text).toBeNull();
  });

  it('returns null for text without a size, and for numbers without a unit', () => {
    expect(parseSizeText('Dark Tan')).toBeNull();
    expect(parseSizeText('Model 123')).toBeNull();
    expect(parseSizeText('')).toBeNull();
  });

  it('measures size from the bounds in whole centimetres and compares with a 5% tolerance per axis', () => {
    expect(measuredSizePart({ width: 0.874, depth: 0.77, height: 0.9 }).label).toBe(
      '87 × 77 × 90 cm',
    );
    expect(measuredSizePart({ width: 0.874, depth: 0.77, height: 0.9 }).short).toBe('87×77×90 cm');
    expect(dimsDiffer({ width: 1.04, depth: 0.5, height: 0.8 }, DIMS)).toBe(false);
    expect(dimsDiffer({ width: 1.06, depth: 0.5, height: 0.8 }, DIMS)).toBe(true);
    expect(dimsDiffer({ width: 1, depth: 0.5, height: 0.75 }, DIMS)).toBe(true);
  });
});

describe('name fragments', () => {
  it('splits on commas, removes the brand prefix and empty fragments', () => {
    expect(nameFragments('Amazon Brand – Rivet Vintage Chair, Black ,, 30"W')).toEqual([
      'Rivet Vintage Chair',
      'Black',
      '30"W',
    ]);
    expect(nameFragments('AmazonBasics Bench')).toEqual(['Bench']);
  });
});

describe('family options: dimensions that vary', () => {
  it('shows colour only when only colour varies', () => {
    const set = deriveFamilyOptionSet(
      [named('a', 'Black'), named('b', 'White'), named('c', 'Grey')],
      'a',
    );
    expect(set.axis).toBe('COLOUR');
    expect(set.varying).toEqual({ colour: true, material: false, size: false, mount: false });
    const labels = Object.fromEntries([...set.options].map(([id, o]) => [id, o.label]));
    expect(labels).toEqual({ a: 'Siyah', b: 'Beyaz', c: 'Gri' });
    expect(set.options.get('a')).toMatchObject({
      colourHex: '#1c1c1c',
      facetToken: 'siyah',
      photoChip: false,
      held: false,
      sortOrder: 0,
    });
  });

  it('shows size only when only size varies (inches converted)', () => {
    const set = deriveFamilyOptionSet(
      [named('a', '87"W'), named('b', '93"W'), named('c', '78"W')],
      'a',
    );
    expect(set.axis).toBe('SIZE');
    expect([...set.options.values()].map((o) => o.label)).toEqual(['221 cm', '236 cm', '198 cm']);
    expect([...set.options.values()].every((o) => o.colourHex === null)).toBe(true);
  });

  it('uses the listing material and the name tail for material', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Walnut', { listing: { material: 'Wood' } }),
        named('b', 'Walnut', { listing: { material: 'Metal' } }),
        named('c', 'Walnut', { listing: { fabric_type: 'Velvet' } }),
      ],
      'a',
    );
    expect(set.axis).toBe('MATERIAL');
    expect([...set.options.values()].map((o) => o.label)).toEqual(['Ahşap', 'Metal', 'Kadife']);
    expect(set.options.get('c')!.materialKeys).toEqual(['velvet']);
  });

  it('reads the material from the name tail when the listing has none', () => {
    const set = deriveFamilyOptionSet([named('a', 'Leather'), named('b', 'Velvet')], 'a');
    expect(set.axis).toBe('MATERIAL');
    expect([...set.options.values()].map((o) => o.label)).toEqual(['Deri', 'Kadife']);
  });

  it('produces all eight axes from the varying dimensions', () => {
    const base = (id: string, colour: string, material: string, size: string) =>
      named(id, `${colour}, ${size}`, { listing: { material } });
    const cases: Array<[string, string, string, string, string, string, string, string, string]> =
      [];
    void cases;
    // anchor + sibling differing in the given dimensions
    const pair = (colour: boolean, material: boolean, size: boolean) =>
      deriveFamilyOptionSet(
        [
          base('a', 'Black', 'Wood', '80"W'),
          base(
            'b',
            colour ? 'White' : 'Black',
            material ? 'Metal' : 'Wood',
            size ? '90"W' : '80"W',
          ),
        ],
        'a',
      );
    const seen = new Set<string>();
    for (const colour of [false, true])
      for (const material of [false, true])
        for (const size of [false, true]) {
          const set = pair(colour, material, size);
          expect(set.axis).toBe(variantAxisFromFlags({ colour, material, size }));
          expect(set.varying).toMatchObject({ colour, material, size });
          seen.add(set.axis);
          const b = set.options.get('b')!;
          if (!colour && !material && !size) {
            expect(b.photoChip).toBe(true);
            expect(b.axis).toBe('OTHER');
          } else {
            expect(b.photoChip).toBe(false);
            expect(b.axis).toBe(set.axis);
            expect(b.colourHex !== null).toBe(colour);
          }
        }
    expect(seen.size).toBe(8);
  });

  it('puts the parts in the fixed order colour · material · size', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Grey, 87"W', { listing: { material: 'Leather' } }),
        named('b', 'Black, 93"W', { listing: { material: 'Velvet' } }),
      ],
      'a',
    );
    expect(set.axis).toBe('COLOUR_MATERIAL_SIZE');
    expect(set.options.get('a')!.label).toBe('Gri · Deri · 221 cm');
    expect(set.options.get('b')!.label).toBe('Siyah · Kadife · 236 cm');
    expect(set.options.get('a')!.colourHex).toBe('#8a8a8a');
  });

  it('does not repeat a dimension that is the same in every member', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Black', { listing: { material: 'Wood' } }),
        named('b', 'White', { listing: { material: 'Wood' } }),
      ],
      'a',
    );
    expect(set.options.get('a')!.label).toBe('Siyah');
    expect(set.options.get('a')!.materialKeys).toEqual(['wood']);
    expect(set.varying.material).toBe(false);
  });

  it('uses a measured size for a member that is more than 5% off the anchor, not for one that is within 5%', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', ''),
        named('b', '', { dims: { width: 1.04, depth: 0.5, height: 0.8 } }),
        named('c', '', { dims: { width: 0.87, depth: 0.77, height: 0.9 } }),
      ],
      'a',
    );
    expect(set.axis).toBe('SIZE');
    expect(set.options.get('c')!.label).toBe('87 × 77 × 90 cm');
    expect(set.options.get('b')!).toMatchObject({ photoChip: true, label: 'Seçenek 1' });
    expect(set.options.get('a')!.label).toBe('Standart');
  });
});

describe('colour sources', () => {
  it('prefers the listing colour when the tails give none', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', '', { listing: { color: 'Smoky Teal' } }),
        named('b', '', { listing: { color: 'Sandstone' } }),
      ],
      'a',
    );
    expect(set.options.get('a')!.label).toBe('Füme / Petrol');
    expect(set.options.get('b')!.label).toBe('Kum');
  });

  it('chooses the name tail when it separates the members better than the listing, ties go to the listing', () => {
    const better = deriveFamilyOptionSet(
      [
        named('a', 'Black', { listing: { color: 'Grey' } }),
        named('b', 'White', { listing: { color: 'Grey' } }),
        named('c', 'Red', { listing: { color: 'Grey' } }),
      ],
      'a',
    );
    expect([...better.options.values()].map((o) => o.label)).toEqual(['Siyah', 'Beyaz', 'Kırmızı']);
    const tie = deriveFamilyOptionSet(
      [
        named('a', 'Black', { listing: { color: 'Espresso' } }),
        named('b', 'White', { listing: { color: 'Red' } }),
      ],
      'a',
    );
    expect([...tie.options.values()].map((o) => o.label)).toEqual(['Kahverengi', 'Kırmızı']);
  });

  it('names a member by its colour code only when that separates the family better than the text', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', '', { listing: { color: 'Grey', color_code: '#1C1C1C' } }),
        named('b', '', { listing: { color: 'Grey', color_code: '#F5F5F2' } }),
      ],
      'a',
    );
    expect([...set.options.values()].map((o) => o.label)).toEqual(['Siyah', 'Beyaz']);
  });

  it('falls back per member and reports facet tokens and unmapped listing values', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Black'),
        named('b', 'White', { listing: { color: 'Lichtbruin', material: 'Holz' } }),
      ],
      'a',
    );
    const b = set.options.get('b')!;
    expect(b.unmapped).toEqual({ colour: ['lichtbruin'], material: ['holz'] });
    expect(b.facetToken).toBe('beyaz');
    expect(set.options.get('a')!.facetToken).toBe('siyah');
  });

  it('gives no facet token to a colour the seed catalogue has no token for', () => {
    const set = deriveFamilyOptionSet([named('a', 'Red'), named('b', 'Black')], 'a');
    expect(set.options.get('a')).toMatchObject({
      label: 'Kırmızı',
      facetToken: null,
      colourHex: '#b3261e',
    });
  });
});

describe('mount phrase (owner Q9)', () => {
  it('adds the phrase to a member whose mount differs; alone it gives axis OTHER and a text label', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', ''),
        named('b', '', { mount: 'wall' }),
        named('c', '', { mount: 'ceiling' }),
        named('d', '', { mount: 'surface' }),
      ],
      'a',
    );
    expect(set.axis).toBe('OTHER');
    expect(set.varying.mount).toBe(true);
    expect(Object.fromEntries([...set.options].map(([id, o]) => [id, o.label]))).toEqual({
      a: 'Standart',
      b: 'Duvara monte',
      c: 'Tavana monte',
      d: 'Yüzey üstü',
    });
    for (const id of ['b', 'c', 'd']) {
      expect(set.options.get(id)).toMatchObject({
        photoChip: false,
        axis: 'OTHER',
        colourHex: null,
      });
      expect(set.options.get(id)!.notes).toContain('mount_differs');
    }
  });

  it('is appended to the other parts and keeps the family axis', () => {
    const set = deriveFamilyOptionSet(
      [named('a', 'Black'), named('b', 'White', { mount: 'wall' }), named('c', 'White')],
      'a',
    );
    expect(set.axis).toBe('COLOUR');
    expect(set.options.get('b')!.label).toBe('Beyaz · Duvara monte');
    expect(set.options.get('c')!.label).toBe('Beyaz');
    expect(set.options.get('b')!.axis).toBe('COLOUR');
  });

  it('a photo chip carries its mount phrase in the label ("Seçenek n · Duvara monte", 05v-6b) and keeps it as a field', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Black'),
        named('b', 'Black', { mount: 'wall' }),
        named('c', 'Black', { mount: 'wall' }),
      ],
      'a',
    );
    expect(set.options.get('b')).toMatchObject({
      photoChip: true,
      label: 'Seçenek 1 · Duvara monte',
      mountPhrase: 'Duvara monte',
    });
    expect(set.options.get('c')).toMatchObject({
      photoChip: true,
      label: 'Seçenek 2 · Duvara monte',
      mountPhrase: 'Duvara monte',
    });
    expect(set.options.get('a')!.mountPhrase).toBeNull();
    expect(isOrdinalOptionLabel(set.options.get('b')!.label)).toBe(true);
  });

  it('works for every mount pair', () => {
    const mounts: VariantMount[] = ['floor', 'wall', 'ceiling', 'surface'];
    for (const anchorMount of mounts)
      for (const other of mounts) {
        const set = deriveFamilyOptionSet(
          [named('a', '', { mount: anchorMount }), named('b', '', { mount: other })],
          'a',
        );
        const b = set.options.get('b')!;
        if (anchorMount === other) expect(b.photoChip).toBe(true);
        else expect(b.label).toBe(MOUNT_PHRASE_TR[other]);
      }
  });
});

describe('a word that is both colour and material is said once', () => {
  it('prints "Ahşap" once', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', '', { listing: { color: 'Wood', material: 'Wood' } }),
        named('b', '', { listing: { color: 'Black', material: 'Metal' } }),
      ],
      'a',
    );
    expect(set.options.get('a')!.label).toBe('Ahşap');
    expect(set.options.get('b')!.label).toBe('Siyah · Metal');
  });
});

describe('photo chip fallback and collisions', () => {
  it('gives a member nothing can tell apart the label "Seçenek n" (n = sort order), axis OTHER and no swatch', () => {
    const set = deriveFamilyOptionSet(
      [named('a', 'Black'), named('b', ''), named('c', 'White')],
      'a',
    );
    expect(set.options.get('b')).toMatchObject({
      label: 'Seçenek 1',
      photoChip: true,
      axis: 'OTHER',
      colourHex: null,
    });
    expect(isOrdinalOptionLabel(set.options.get('b')!.label)).toBe(true);
    expect(set.options.get('c')).toMatchObject({
      label: 'Beyaz',
      photoChip: false,
      axis: 'COLOUR',
    });
  });

  it('numbers the chips by the position in the whole family, anchor 0, others by model id', () => {
    const members = [named('m9', 'Black'), named('m3', ''), named('m1', 'Red'), named('m5', '')];
    const options = deriveFamilyOptions(members, 'm9');
    expect(options.get('m9')!.sortOrder).toBe(0);
    expect(options.get('m1')!.sortOrder).toBe(1);
    expect(options.get('m3')).toMatchObject({ sortOrder: 2, label: 'Seçenek 2' });
    expect(options.get('m5')).toMatchObject({ sortOrder: 3, label: 'Seçenek 3' });
  });

  it('turns every sibling of a colliding group into a chip but keeps the anchor label', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Red'),
        named('b', 'Red'),
        named('c', 'Red'),
        named('d', 'Blue'),
        named('e', 'Green'),
        named('f', 'Green'),
      ],
      'a',
    );
    expect(Object.fromEntries([...set.options].map(([id, o]) => [id, o.label]))).toEqual({
      a: 'Kırmızı',
      b: 'Seçenek 1',
      c: 'Seçenek 2',
      d: 'Mavi',
      e: 'Seçenek 4',
      f: 'Seçenek 5',
    });
  });

  it('turns all members of a colliding group without the anchor into chips', () => {
    const set = deriveFamilyOptionSet(
      [named('a', 'Black'), named('b', 'Red'), named('c', 'Red')],
      'a',
    );
    expect(set.options.get('b')!.photoChip).toBe(true);
    expect(set.options.get('c')!.photoChip).toBe(true);
    expect(set.options.get('a')!.photoChip).toBe(false);
  });

  it('never makes the anchor a chip or held: an empty anchor label is "Standart"', () => {
    const set = deriveFamilyOptionSet(
      [named('a', '', { firstImageSha256: 'same' }), named('b', '', { firstImageSha256: 'same' })],
      'a',
    );
    expect(set.options.get('a')).toMatchObject({
      label: 'Standart',
      photoChip: false,
      held: false,
    });
    expect(set.options.get('b')).toMatchObject({ photoChip: true, held: true });
  });

  it('falls back to a chip when a label would exceed 40 characters even in short form', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', "Black, 2' x 4'", { listing: { material: 'Wool' } }),
        named('b', "Ivory, Navy, 5' x 8'", { listing: { material: 'Polypropylene' } }),
      ],
      'a',
    );
    expect(set.options.get('b')).toMatchObject({ photoChip: true, label: 'Seçenek 1' });
    expect(set.options.get('b')!.notes).toContain('photo_chip:label_too_long');
  });

  it('uses short forms (first material, joined size, two colours) before it gives up', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Black, 80"W', { listing: { material: 'Velvet' } }),
        named('b', 'Blue, Gray, Ivory, 200"W', { listing: { material: 'Polypropylene, Nylon' } }),
        named('c', 'Black, 90"W', { listing: { material: 'Metal' } }),
      ],
      'a',
    );
    const b = set.options.get('b')!;
    expect(b.photoChip).toBe(false);
    expect([...b.label].length).toBeLessThanOrEqual(40);
    expect(b.label).toContain('Polipropilen');
  });

  it('all labels are valid option labels and unique', () => {
    const set = deriveFamilyOptionSet(
      [named('a', 'Black'), named('b', 'Red'), named('c', 'Red'), named('d', '')],
      'a',
    );
    const labels = [...set.options.values()].map((o) => o.label);
    for (const label of labels) expect(isValidOptionLabel(label), label).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
    expect(() => assertDistinctOptionLabels(labels)).not.toThrow();
    expect(() => assertDistinctOptionLabels(['x', 'x'])).toThrow('variant_label_collision');
  });
});

describe('hold rule (member level)', () => {
  it("holds only a photo-chip member whose first image equals an earlier member's", () => {
    const members = [
      named('a', 'Black', { firstImageSha256: 'p1' }),
      named('b', '', { firstImageSha256: 'p2' }),
      named('c', '', { firstImageSha256: 'p2' }),
      named('d', '', { firstImageSha256: 'p3' }),
    ];
    const set = deriveFamilyOptionSet(members, 'a');
    expect(set.options.get('b')).toMatchObject({ photoChip: true, held: false });
    expect(set.options.get('c')).toMatchObject({ photoChip: true, held: true });
    expect(set.options.get('d')).toMatchObject({ photoChip: true, held: false });
    expect(set.options.get('c')!.notes).toContain('label_indistinguishable');
  });

  it('holds nothing for a missing word: a word-labelled duplicate photo is attached', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Black', { firstImageSha256: 'p' }),
        named('b', 'White', { firstImageSha256: 'p' }),
      ],
      'a',
    );
    expect(set.options.get('b')).toMatchObject({ photoChip: false, held: false });
  });

  it('holds a chip that duplicates the anchor photo and chains of duplicates (never the first)', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Black', { firstImageSha256: 'p' }),
        named('b', '', { firstImageSha256: 'p' }),
        named('c', '', { firstImageSha256: 'q' }),
        named('d', '', { firstImageSha256: 'q' }),
        named('e', '', { firstImageSha256: 'q' }),
      ],
      'a',
    );
    expect([...set.options.values()].map((o) => o.held)).toEqual([false, true, false, true, true]);
  });

  it('holds only the duplicates, never a whole family', () => {
    const set = deriveFamilyOptionSet(
      [
        named('a', 'Black'),
        named('b', 'White'),
        named('c', '', { firstImageSha256: 'z' }),
        named('d', '', { firstImageSha256: 'z' }),
      ],
      'a',
    );
    expect([...set.options.values()].filter((o) => o.held).map((o) => o.modelId)).toEqual(['d']);
  });
});

describe('determinism and stability', () => {
  const family = () => [
    named('m1', 'Black, 80"W', { listing: { material: 'Wood' } }),
    named('m2', 'White, 80"W', { listing: { material: 'Wood' } }),
    named('m3', 'White, 90"W', { listing: { material: 'Metal' } }),
    named('m4', '', { firstImageSha256: 'dup' }),
    named('m5', '', { firstImageSha256: 'dup' }),
    named('m6', 'Red, 90"W', { listing: { material: 'Wood' }, mount: 'wall' }),
  ];
  const snapshot = (members: FamilyMemberSource[]) =>
    JSON.stringify(
      [...deriveFamilyOptionSet(members, 'm1').options.values()].sort(
        (a, b) => a.sortOrder - b.sortOrder,
      ),
    );

  it('gives the same result for any input order', () => {
    const expected = snapshot(family());
    const reversed = [...family()].reverse();
    expect(snapshot(reversed)).toBe(expected);
    for (let seed = 1; seed < 20; seed++) {
      const shuffled = family()
        .map((m, i) => [m, (i * 7919 + seed * 104729) % 1009] as const)
        .sort((a, b) => a[1] - b[1])
        .map(([m]) => m);
      expect(snapshot(shuffled)).toBe(expected);
    }
  });

  it('computes labels over the whole family, so a later partial attach cannot change them', () => {
    const whole = deriveFamilyOptions(family(), 'm1');
    // a partial attach attaches only a subset of `whole`; the labels it uses are the ones of the whole family
    const subset = ['m1', 'm3', 'm6'].map((id) => whole.get(id)!);
    const again = deriveFamilyOptions([...family()].reverse(), 'm1');
    for (const o of subset) expect(again.get(o.modelId)).toEqual(o);
  });

  it('does not mutate its input', () => {
    const members = family();
    const copy = JSON.stringify(members);
    deriveFamilyOptionSet(members, 'm1');
    expect(JSON.stringify(members)).toBe(copy);
  });

  it('rejects empty, oversized, duplicated, anchorless and zero-sized families', () => {
    expect(() => deriveFamilyOptionSet([], 'a')).toThrow('family_empty');
    expect(() => deriveFamilyOptionSet([named('a', '')], 'b')).toThrow('family_anchor_missing');
    expect(() => deriveFamilyOptionSet([named('a', ''), named('a', 'x')], 'a')).toThrow(
      'family_duplicate_member',
    );
    const many = Array.from({ length: MAX_FAMILY_MEMBERS + 1 }, (_, i) =>
      named(`m${String(i).padStart(3, '0')}`, ''),
    );
    expect(() => deriveFamilyOptionSet(many, 'm000')).toThrow('family_too_large');
    expect(() =>
      deriveFamilyOptionSet(
        [named('a', ''), named('b', '', { dims: { width: 0, depth: 1, height: 1 } })],
        'a',
      ),
    ).toThrow('family_dims_invalid');
    expect(() =>
      deriveFamilyOptionSet(
        [named('a', ''), named('b', '', { dims: { width: NaN, depth: 1, height: 1 } })],
        'a',
      ),
    ).toThrow('family_dims_invalid');
  });

  it('handles a lone anchor and the maximum family size', () => {
    expect(deriveFamilyOptions([named('a', 'Red')], 'a').get('a')!.label).toBe('Standart');
    const members = Array.from({ length: MAX_FAMILY_MEMBERS }, (_, i) =>
      named(`m${String(i).padStart(3, '0')}`, ''),
    );
    const options = deriveFamilyOptions(members, 'm000');
    expect(options.size).toBe(MAX_FAMILY_MEMBERS);
    expect(options.get('m039')!.label).toBe('Seçenek 39');
  });
});

describe('golden labels (ten real ABO families)', () => {
  type Golden = {
    note: string;
    anchorModelId: string;
    members: FamilyMemberSource[];
    expected: Record<string, unknown>;
  };
  const goldens = (
    JSON.parse(
      readFileSync(new URL('./fixtures/variant-label-goldens.json', import.meta.url), 'utf8'),
    ) as {
      families: Golden[];
    }
  ).families;

  it('has the ten families', () => {
    expect(goldens).toHaveLength(10);
  });

  goldens.forEach((family, index) => {
    it(`family ${index + 1}: ${family.note}`, () => {
      const options = deriveFamilyOptions(family.members, family.anchorModelId);
      const actual = Object.fromEntries(
        [...options].map(([id, o]) => [
          id,
          {
            sortOrder: o.sortOrder,
            label: o.label,
            axis: o.axis,
            colourHex: o.colourHex,
            facetToken: o.facetToken,
            materialKeys: o.materialKeys,
            photoChip: o.photoChip,
            held: o.held,
          },
        ]),
      );
      expect(actual).toEqual(family.expected);
      for (const o of options.values()) {
        expect(isValidOptionLabel(o.label)).toBe(true);
        if (o.colourHex !== null) expect(o.axis).toMatch(/COLOUR/u);
        if (o.facetToken !== null) expect(COLOUR_FACET_TOKENS).toContain(o.facetToken);
      }
    });
  });
});

describe('price rule', () => {
  const anchor = { importPrice: 10000, dims: { width: 1, depth: 0.5, height: 0.8 } };
  const BAND = { min: 50, max: 1_000_000 };
  const price = (
    dims: VariantDims,
    anchorMount: VariantMount,
    memberMount: VariantMount,
    extra = {},
  ) => deriveFamilyPrice(anchor, { dims }, { anchorMount, memberMount, band: BAND, ...extra });

  it('gives the anchor price to the same size (all extents within 5%)', () => {
    expect(price({ width: 1.04, depth: 0.52, height: 0.78 }, 'floor', 'floor')).toBe(10000);
    expect(price(anchor.dims, 'wall', 'wall')).toBe(10000);
  });

  it('scales other sizes by floor-face area (width x depth), rounded to 50', () => {
    // 1.2 x 0.6 = 0.72 vs 0.5 -> 1.44 -> 14400
    expect(price({ width: 1.2, depth: 0.6, height: 0.8 }, 'floor', 'floor')).toBe(14400);
    // 0.85 x 0.5 = 0.425 vs 0.5 -> 0.85 -> 8500
    expect(price({ width: 0.85, depth: 0.5, height: 0.8 }, 'floor', 'floor')).toBe(8500);
    expect(price({ width: 1.013, depth: 0.5, height: 0.82 }, 'floor', 'floor')).toBe(10000);
    // a 12% taller member is another size: ratio 1.013 -> 10130 -> 10150
    expect(price({ width: 1.013, depth: 0.5, height: 0.9 }, 'floor', 'floor')).toBe(10150);
    expect(
      deriveFamilyPrice(
        { importPrice: 1234, dims: anchor.dims },
        { dims: { width: 1.1, depth: 0.55, height: 0.8 } },
        { anchorMount: 'floor', memberMount: 'floor', band: BAND },
      ),
    ).toBe(1500);
  });

  it('uses width x height for wall, width x depth for floor, ceiling and surface', () => {
    const member = { width: 1.2, depth: 0.5, height: 1.0 }; // width x height 1.2 vs 0.8 = 1.5; width x depth 0.6 vs 0.5 = 1.2
    expect(price(member, 'wall', 'wall')).toBe(15000);
    expect(price(member, 'floor', 'floor')).toBe(12000);
    expect(price(member, 'ceiling', 'ceiling')).toBe(12000);
    expect(price(member, 'surface', 'surface')).toBe(12000);
  });

  it('clamps the area ratio to 0.5-2.5, then to the category band', () => {
    expect(price({ width: 5, depth: 3, height: 0.8 }, 'floor', 'floor')).toBe(25000);
    expect(price({ width: 0.1, depth: 0.1, height: 0.8 }, 'floor', 'floor')).toBe(5000);
    expect(
      price({ width: 5, depth: 3, height: 0.8 }, 'floor', 'floor', {
        band: { min: 2000, max: 20000 },
      }),
    ).toBe(20000);
    expect(
      price({ width: 0.1, depth: 0.1, height: 0.8 }, 'floor', 'floor', {
        band: { min: 6000, max: 20000 },
      }),
    ).toBe(6000);
  });

  it('keeps the anchor price, unscaled, for a member with another mount, whatever its size', () => {
    expect(price({ width: 3, depth: 0.2, height: 0.3 }, 'floor', 'wall')).toBe(10000);
    expect(price({ width: 0.2, depth: 2, height: 3 }, 'wall', 'ceiling')).toBe(10000);
    expect(
      price({ width: 5, depth: 3, height: 0.8 }, 'surface', 'floor', {
        band: { min: 100, max: 9000 },
      }),
    ).toBe(9000);
  });

  it('rounds to the step given by the defaults', () => {
    expect(price({ width: 1.1, depth: 0.55, height: 0.8 }, 'floor', 'floor', { step: 100 })).toBe(
      12100,
    );
    expect(price({ width: 1.1, depth: 0.55, height: 0.8 }, 'floor', 'floor')).toBe(12100);
    expect(price({ width: 1.07, depth: 0.52, height: 0.8 }, 'floor', 'floor', { step: 500 })).toBe(
      11000,
    );
  });

  it('stops for non-positive or non-finite dimensions and bad bases', () => {
    for (const bad of [0, -1, NaN, Infinity]) {
      expect(() => price({ width: bad, depth: 0.5, height: 0.8 }, 'floor', 'floor')).toThrow(
        'price_area_invalid',
      );
      expect(() => price({ width: 1, depth: bad, height: 0.8 }, 'floor', 'floor')).toThrow(
        'price_area_invalid',
      );
      expect(() =>
        deriveFamilyPrice(
          { importPrice: 1, dims: { width: bad, depth: 1, height: 1 } },
          { dims: anchor.dims },
          { anchorMount: 'floor', memberMount: 'floor', band: BAND },
        ),
      ).toThrow('price_area_invalid');
    }
    expect(() => price({ width: 1, depth: 0.5, height: 0 }, 'wall', 'wall')).toThrow(
      'price_area_invalid',
    );
    expect(() =>
      deriveFamilyPrice(
        { importPrice: 0, dims: anchor.dims },
        { dims: anchor.dims },
        { anchorMount: 'floor', memberMount: 'floor', band: BAND },
      ),
    ).toThrow('price_base_invalid');
    expect(() => price(anchor.dims, 'floor', 'floor', { step: 0 })).toThrow('price_step_invalid');
  });

  it('never returns less than one step: a low price rounds up to the step, and a band is required', () => {
    const cheap = { importPrice: 40, dims: anchor.dims };
    const half = { width: 0.5, depth: 0.5, height: 0.8 }; // ratio 0.5 -> 20 -> rounds to 0 without the floor
    expect(
      deriveFamilyPrice(
        cheap,
        { dims: half },
        { anchorMount: 'floor', memberMount: 'floor', band: { min: 1, max: 1000 } },
      ),
    ).toBe(50);
    expect(
      deriveFamilyPrice(
        cheap,
        { dims: half },
        { anchorMount: 'floor', memberMount: 'floor', band: { min: 100, max: 1000 } },
      ),
    ).toBe(100);
    const options = { anchorMount: 'floor', memberMount: 'floor' } as const;
    // @ts-expect-error band is required
    expect(() => deriveFamilyPrice(anchor, { dims: anchor.dims }, options)).toThrow(
      'price_band_invalid',
    );
    for (const band of [
      { min: 0, max: 100 },
      { min: 200, max: 100 },
      { min: NaN, max: 100 },
    ])
      expect(() => deriveFamilyPrice(anchor, { dims: anchor.dims }, { ...options, band })).toThrow(
        'price_band_invalid',
      );
  });

  it('rounds a height-only difference to the step (the anchor itself keeps its unrounded import price)', () => {
    const odd = { importPrice: 1299, dims: anchor.dims };
    expect(
      deriveFamilyPrice(
        odd,
        { dims: anchor.dims },
        { anchorMount: 'floor', memberMount: 'floor', band: BAND },
      ),
    ).toBe(1299);
    expect(
      deriveFamilyPrice(
        odd,
        { dims: { ...anchor.dims, height: 1 } },
        { anchorMount: 'floor', memberMount: 'floor', band: BAND },
      ),
    ).toBe(1300);
  });
});

describe('sibling names and slugs', () => {
  it('appends the label to the anchor name', () => {
    expect(deriveSiblingName('Modern Sofa', 'Gri · Deri')).toBe('Modern Sofa, Gri · Deri');
    expect(deriveSiblingName('  Modern   Sofa ', 'Gri')).toBe('Modern Sofa, Gri');
  });

  it('keeps the name within 120 characters by cutting the anchor name at a word boundary', () => {
    const anchorName = 'Çok uzun bir ürün adı '.repeat(10).trim();
    const name = deriveSiblingName(anchorName, 'Koyu gri · Deri · 221 cm');
    expect([...name].length).toBeLessThanOrEqual(120);
    expect(name.endsWith(', Koyu gri · Deri · 221 cm')).toBe(true);
    expect(name.startsWith('Çok uzun bir ürün adı')).toBe(true);
    const head = name.slice(0, name.length - ', Koyu gri · Deri · 221 cm'.length);
    expect(anchorName.startsWith(head)).toBe(true);
    expect(anchorName.charAt(head.length)).toBe(' ');
    expect(deriveSiblingName('x'.repeat(130), 'Gri').length).toBe(120);
  });

  it('refuses an empty anchor name and an invalid label', () => {
    expect(() => deriveSiblingName('  ', 'Gri')).toThrow('sibling_name_anchor_empty');
    expect(() => deriveSiblingName('Sofa', '')).toThrow('sibling_name_label_invalid');
    expect(() => deriveSiblingName('Sofa', 'a\nb')).toThrow('sibling_name_label_invalid');
    expect(() => deriveSiblingName('Sofa', 'x'.repeat(41))).toThrow('sibling_name_label_invalid');
  });

  it('keeps the Turkish dotless i in sibling slugs (seedSlug folds it since CV2-17)', () => {
    expect(deriveSiblingSlug('Modern Sofa, Kırmızı', 'k')).toMatch(
      /^modern-sofa-kirmizi-[0-9a-f]{8}$/,
    );
    expect(deriveSiblingSlug('Modern Sofa, Açık gri', 'k')).toMatch(
      /^modern-sofa-acik-gri-[0-9a-f]{8}$/,
    );
    expect(deriveSiblingSlug('Modern Sofa, Kırık beyaz · Yün', 'k')).toMatch(
      /^modern-sofa-kirik-beyaz-yun-[0-9a-f]{8}$/,
    );
    expect(deriveSiblingSlug('Modern Sofa, İnci / Çok renkli', 'k')).toMatch(
      /^modern-sofa-inci-cok-renkli-[0-9a-f]{8}$/,
    );
    expect(deriveSiblingSlug('IŞIK ılık', 'k')).toMatch(/^isik-ilik-[0-9a-f]{8}$/);
    // CV2-17: the seed slug function folds ı too (before: `k-rm-z`); the 267 seeded slugs have no ı and are unchanged
    expect(seedSlug('Kırmızı', 'k')).toMatch(/^kirmizi-[0-9a-f]{8}$/);
  });

  it('builds the slug with the seed slug function (suffix = sha256(modelKey)[:8])', () => {
    const slug = deriveSiblingSlug('Modern Sofa, Gri', 'abo:model:1');
    expect(slug).toBe(seedSlug('Modern Sofa, Gri', 'abo:model:1'));
    expect(slug).toMatch(/^modern-sofa-gri-[0-9a-f]{8}$/);
    // same-named siblings get distinct slugs through the model key
    expect(deriveSiblingSlug('Modern Sofa, Gri', 'abo:model:2')).not.toBe(slug);
  });
});

describe('parity with the API axis helpers (apps/api/src/catalog/product-families.ts)', () => {
  it('agrees on the axis values, the flags of every axis, the colour rule and the ordinal label', () => {
    // the picker allow-list, not FAMILY_AXES: CV2-12g adds a MOUNT axis that is not a picker axis
    expect([...FAMILY_PICKER_AXES].sort()).toEqual([...VARIANT_AXES].sort());
    for (const axis of FAMILY_AXES) {
      expect(familyAxisFlags(axis), axis).toEqual(variantAxisFlags(axis));
      expect(familyAxisFromFlags(familyAxisFlags(axis))).toBe(
        variantAxisFromFlags(variantAxisFlags(axis)),
      );
      expect(familyAxisAllowsColour(axis)).toBe(variantAxisFlags(axis).colour);
    }
    for (const n of [1, 2, 12, 40]) {
      expect(isOrdinalLabel(ordinalLabel(n))).toBe(true);
      expect(isOrdinalOptionLabel(ordinalLabel(n))).toBe(true);
    }
    // photo chips of a mount-differing member (05v-6b): every mount phrase, and the same refusals on both sides
    for (const phrase of Object.values(MOUNT_PHRASE_TR)) {
      expect(isOrdinalLabel(ordinalLabel(7, phrase)), phrase).toBe(true);
      expect(isOrdinalOptionLabel(ordinalLabel(7, phrase)), phrase).toBe(true);
      expect(ORDINAL_MOUNT_PHRASES).toContain(phrase);
    }
    expect([...ORDINAL_MOUNT_PHRASES].sort()).toEqual(Object.values(MOUNT_PHRASE_TR).sort());
    for (const label of [
      'Seçenek 0',
      'Seçenek 01',
      'Gri',
      'Seçenek',
      'Seçenek 1 ',
      'Seçenek 1 · ',
      'Seçenek 1 · Duvar',
      'Seçenek 1 ·Duvara monte',
      'Seçenek 1 · Gri',
      'Seçenek 1 · Zemin · Zemin',
      'Gri · Duvara monte',
    ])
      expect(isOrdinalLabel(label), label).toBe(isOrdinalOptionLabel(label));
  });
});
