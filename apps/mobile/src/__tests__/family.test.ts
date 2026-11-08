import { formatPrice } from '../catalog/catalog';
import {
  cardFamilyFromDetail, familyAxisFlags, familyHeadingKeys, familyIsEffective, familyPickerHidden, familyPriceFrom, isPickerMember, pickerMembers, priceDelta, swatchesThatFit, trAblativeSuffix,
} from '../catalog/family';
import { FAMILY, FAMILY_MEMBERS, member } from './helpers/familyFixtures';

jest.mock('../api/client', () => ({ client: {} }));

describe('family helpers (CV2-05v-4)', () => {
  it('isPickerMember is an allow-list of the eight picker axes', () => {
    for (const axis of ['COLOUR', 'SIZE', 'COLOUR_SIZE', 'MATERIAL', 'COLOUR_MATERIAL', 'MATERIAL_SIZE', 'COLOUR_MATERIAL_SIZE', 'OTHER']) expect(isPickerMember(axis)).toBe(true);
    for (const axis of ['MOUNT', 'WHATEVER', '', null, undefined]) expect(isPickerMember(axis)).toBe(false);
  });

  it('keeps only picker members, in the API order, and needs two for an effective family', () => {
    const mixed = [{ axis: 'COLOUR', id: 1 }, { axis: 'MOUNT', id: 2 }, { axis: 'SIZE', id: 3 }];
    expect(pickerMembers(mixed).map((m) => m.id)).toEqual([1, 3]);
    expect(familyIsEffective({ members: mixed })).toBe(true);
    expect(familyIsEffective({ members: mixed.slice(0, 2) })).toBe(false);
    expect(familyIsEffective(null)).toBe(false);
  });

  it('builds the heading keys from the union axis in colour, material, size order', () => {
    expect(familyHeadingKeys('COLOUR')).toEqual(['catalog.family.colour']);
    expect(familyHeadingKeys('COLOUR_MATERIAL_SIZE')).toEqual(['catalog.family.colour', 'catalog.family.material', 'catalog.family.size']);
    expect(familyHeadingKeys('MATERIAL_SIZE')).toEqual(['catalog.family.material', 'catalog.family.size']);
    expect(familyHeadingKeys('OTHER')).toEqual(['catalog.family.options']);
    expect(familyAxisFlags('COLOUR_SIZE')).toEqual({ colour: true, material: false, size: true });
  });

  it('shows a price delta only when the prices differ', () => {
    expect(priceDelta(1500, 1500)).toBeNull();
    expect(priceDelta(2500, 1000)).toBe(1500);
    expect(priceDelta(900, 1000)).toBe(-100);
  });

  it('picks the Turkish ablative suffix from the last spoken word', () => {
    const cases: [number, string][] = [
      [58900, 'den'], [19800, 'den'], [1650, 'den'], [1000, 'den'], [10, 'dan'], [20, 'den'], [30, 'dan'], [40, 'tan'],
      [50, 'den'], [60, 'tan'], [70, 'ten'], [80, 'den'], [90, 'dan'], [3, 'ten'], [6, 'dan'], [9, 'dan'], [0, 'dan'], [1_000_000, 'dan'],
    ];
    for (const [n, suffix] of cases) expect(trAblativeSuffix(n)).toBe(suffix);
  });

  describe('familyPriceFrom', () => {
    const t = (key: string, options?: Record<string, unknown>) => `${key}|${JSON.stringify(options)}`;
    it('is null when the family prices do not differ', () => {
      expect(familyPriceFrom({ priceMin: 100, priceMax: 100 }, 'TRY', 'tr', t, formatPrice)).toBeNull();
    });
    it('puts the symbol in front and the suffix of the number for Turkish TRY', () => {
      expect(familyPriceFrom({ priceMin: 58900, priceMax: 99900 }, 'TRY', 'tr', t, formatPrice)).toBe('catalog.family.priceFrom|{"price":"₺58.900","suffix":"den"}');
    });
    it('uses the plain phrase for English and for other currencies', () => {
      expect(familyPriceFrom({ priceMin: 58900, priceMax: 99900 }, 'TRY', 'en', t, formatPrice)).toBe('catalog.family.priceFromAny|{"price":"₺58,900"}');
      expect(familyPriceFrom({ priceMin: 500, priceMax: 900 }, 'EUR', 'tr', t, formatPrice)).toContain('catalog.family.priceFromAny');
    });
  });

  describe('swatchesThatFit', () => {
    const sw = FAMILY_MEMBERS.map((m) => ({ productId: m.productId, slug: m.slug, label: m.label, axis: m.axis, colourHex: m.colourHex, chip: m.chip, thumbnailUrl: m.thumbnailUrl, matches: true, has3d: true }));
    it('returns the whole family when it fits, else keeps the last slot for "+N"', () => {
      expect(swatchesThatFit(sw, 5, 7)).toHaveLength(5);
      expect(swatchesThatFit(sw, 5, 3).map((s) => s.slug)).toEqual(['sofa-gri', 'sofa-bej']);
      expect(swatchesThatFit(sw, 8, 7)).toHaveLength(4); // the family is bigger than the swatches given: the last slot is the count
    });
    it('counts a text chip as two slots and never returns an empty row', () => {
      const textFirst = [sw[2]!, ...sw.slice(0, 2)];
      expect(swatchesThatFit(textFirst, 5, 3).map((s) => s.slug)).toEqual(['sofa-deri']);
      expect(swatchesThatFit(sw, 5, 1).map((s) => s.slug)).toEqual(['sofa-gri']);
      expect(swatchesThatFit(sw, 5, 2).map((s) => s.slug)).toEqual(['sofa-gri']);
      expect(swatchesThatFit([], 0, 3)).toEqual([]);
    });
  });

  describe('cardFamilyFromDetail', () => {
    it('puts this product first, caps at six and summarises the prices', () => {
      const many = [...FAMILY_MEMBERS, ...Array.from({ length: 4 }, (_, i) => member({ productId: `x${i}`, slug: `x${i}`, label: `X${i}`, price: 70000 + i }))];
      const card = cardFamilyFromDetail({ id: 'm-deri', family: { ...FAMILY, members: many } });
      expect(card?.swatches).toHaveLength(6);
      expect(card?.swatches[0]).toMatchObject({ productId: 'm-deri', matches: true });
      expect(card?.swatches.map((s) => s.productId)).toEqual(['m-deri', 'm-gri', 'm-bej', 'm-buyuk', 'm-foto', 'x0']);
      expect(card).toMatchObject({ id: 'fam-1', memberCount: 9, priceMin: 58900, priceMax: 99900 });
    });
    it('is null without an effective family, without this product, and drops non-picker members', () => {
      expect(cardFamilyFromDetail({ id: 'm-gri', family: null })).toBeNull();
      expect(cardFamilyFromDetail({ id: 'other', family: FAMILY })).toBeNull();
      const mount = member({ productId: 'm-mnt', slug: 'sofa-mnt', label: 'Duvar', axis: 'MOUNT' as never });
      expect(cardFamilyFromDetail({ id: 'm-gri', family: { ...FAMILY, members: [FAMILY_MEMBERS[0]!, mount] } })).toBeNull();
      expect(cardFamilyFromDetail({ id: 'm-gri', family: { ...FAMILY, members: [...FAMILY_MEMBERS, mount] } })?.memberCount).toBe(5);
    });
  });
});

describe('familyPickerHidden (CV2-04g S4)', () => {
  it('hides only for EDITOR; a missing pickerScope means the picker stays', () => {
    expect(familyPickerHidden({ pickerScope: 'EDITOR' })).toBe(true);
    expect(familyPickerHidden({ pickerScope: 'ALL' })).toBe(false);
    expect(familyPickerHidden({})).toBe(false);
    expect(familyPickerHidden(null)).toBe(false);
    expect(familyPickerHidden(undefined)).toBe(false);
  });

  it('cardFamilyFromDetail carries the scope into the recently-viewed card', () => {
    const detail = { id: FAMILY_MEMBERS[0]!.productId, family: { ...FAMILY, pickerScope: 'EDITOR' as const } };
    expect(cardFamilyFromDetail(detail)!.pickerScope).toBe('EDITOR');
    expect(cardFamilyFromDetail({ ...detail, family: FAMILY })!.pickerScope).toBeUndefined();
  });
});

