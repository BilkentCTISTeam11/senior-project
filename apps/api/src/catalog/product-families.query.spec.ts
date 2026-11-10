import { ConflictException, Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  assertFamilyMemberNotBundle,
  cardFamilyOf,
  effectiveFamilies,
  familiesForCards,
  familyChip,
  familyDetailOf,
  FAMILY_SWATCH_LIMIT,
  pickerAxisSql,
  toMemberRow,
  vendorFamilyContexts,
  type FamilyMemberRow,
  type ProductFamilyDb,
} from './product-families.query';
import { FAMILY_MAX_MEMBERS, familyPickerScopeOf, type FamilyAxisName } from './product-families';

const db = (member: { productId: string } | null) => {
  const findUnique = vi.fn().mockResolvedValue(member);
  return { db: { productFamilyMember: { findUnique } } as unknown as ProductFamilyDb, findUnique };
};

describe('assertFamilyMemberNotBundle (CV2-05v-2c vendor PATCH preflight)', () => {
  it('refuses a member that would become a bundle with 409 FAMILY_MEMBER_NOT_BUNDLE', async () => {
    const { db: client, findUnique } = db({ productId: 'p1' });
    const error = await assertFamilyMemberNotBundle(client, 'p1', true).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getStatus()).toBe(409);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'FAMILY_MEMBER_NOT_BUNDLE' });
    expect(findUnique).toHaveBeenCalledWith({ where: { productId: 'p1' }, select: { productId: true } });
  });

  it('lets a member stay a non-bundle and a non-member become a bundle (and does not query when no bundle is prospective)', async () => {
    const stays = db({ productId: 'p1' });
    await expect(assertFamilyMemberNotBundle(stays.db, 'p1', false)).resolves.toBeUndefined();
    expect(stays.findUnique).not.toHaveBeenCalled();
    const standalone = db(null);
    await expect(assertFamilyMemberNotBundle(standalone.db, 'p2', true)).resolves.toBeUndefined();
    expect(standalone.findUnique).toHaveBeenCalledOnce();
  });
});

const row = (id: string, o: Partial<FamilyMemberRow> = {}): FamilyMemberRow => ({
  familyId: 'f1', productId: id, slug: `slug-${id}`, label: `Renk ${id}`, axis: 'COLOUR', colourHex: '#112233', isDefault: false, sortOrder: 0,
  price: 100, currency: 'TRY', width: 1, depth: 1, height: 1, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug: 'kanepe', thumbnailUrl: null, has3d: true, visible: true, ...o,
});

describe('familyChip (photo exactly for ordinal labels)', () => {
  it.each([
    ['Seçenek 3', null, 'photo'],
    ['Seçenek 12', null, 'photo'],
    ['Lacivert', '#001f3f', 'colour'],
    ['87 inç', null, 'text'],
    ['Seçenek', null, 'text'],
    ['Seçenek 0', null, 'text'],
    ['Seçenek 3 cm', null, 'text'],
  ])('%s with colour %s is a %s chip', (label, hex, chip) => {
    expect(familyChip(label, hex)).toBe(chip);
  });
});

describe('effectiveFamilies', () => {
  it('keeps a family only when it has at least two visible members and at most 40', () => {
    const rows = [
      row('a', { familyId: 'two' }), row('b', { familyId: 'two' }),
      row('c', { familyId: 'one' }),
      row('d', { familyId: 'hidden' }), row('e', { familyId: 'hidden', visible: false }),
      ...Array.from({ length: FAMILY_MAX_MEMBERS + 1 }, (_, i) => row(`big${i}`, { familyId: 'big' })),
    ];
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect([...effectiveFamilies(rows).keys()]).toEqual(['two']);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it('accepts exactly 40 members and orders by sort_order then product id', () => {
    const rows = Array.from({ length: FAMILY_MAX_MEMBERS }, (_, i) => row(`m${String(FAMILY_MAX_MEMBERS - i).padStart(2, '0')}`, { sortOrder: i % 2 }));
    const members = effectiveFamilies(rows).get('f1')!;
    expect(members).toHaveLength(FAMILY_MAX_MEMBERS);
    expect(members.map((m) => [m.sortOrder, m.productId])).toEqual([...members].map((m) => [m.sortOrder, m.productId]).sort((x, y) => (x[0] as number) - (y[0] as number) || (x[1] as string).localeCompare(y[1] as string)));
  });
});

describe('cardFamilyOf', () => {
  const members = Array.from({ length: 8 }, (_, i) => row(`p${i}`, { sortOrder: i, price: 100 + i * 10, axis: i === 5 ? 'COLOUR_SIZE' : 'COLOUR' }));

  it('puts the card product first, caps the swatches at 6 and spans the price over all members', () => {
    const block = cardFamilyOf('f1', members, 'p4', null)!;
    expect(block).toMatchObject({ id: 'f1', memberCount: 8, priceMin: 100, priceMax: 170, axis: 'COLOUR_SIZE' });
    expect(block.swatches).toHaveLength(FAMILY_SWATCH_LIMIT);
    expect(block.swatches.map((s) => s.productId)).toEqual(['p4', 'p0', 'p1', 'p2', 'p3', 'p5']);
    expect(block.swatches.every((s) => s.matches)).toBe(true);
  });

  it('marks matches from the predicate hits, and is null when the card product is not an effective member', () => {
    const block = cardFamilyOf('f1', members, 'p0', new Set(['p0', 'p2']))!;
    expect(block.swatches.map((s) => [s.productId, s.matches])).toEqual([['p0', true], ['p1', false], ['p2', true], ['p3', false], ['p4', false], ['p5', false]]);
    expect(cardFamilyOf('f1', members, 'elsewhere', null)).toBeNull();
  });

  it('draws a colour dot, a text chip and a photo chip', () => {
    const mixed = [row('a', { sortOrder: 0 }), row('b', { sortOrder: 1, axis: 'SIZE', colourHex: null, label: '87 inç' }), row('c', { sortOrder: 2, axis: 'OTHER', colourHex: null, label: 'Seçenek 3', thumbnailUrl: 'http://x/c.jpg' })];
    expect(cardFamilyOf('f1', mixed, 'a', null)!.swatches.map((s) => [s.chip, s.thumbnailUrl])).toEqual([['colour', null], ['text', null], ['photo', 'http://x/c.jpg']]);
  });
});

describe('familyDetailOf', () => {
  const members = [row('a', { sortOrder: 0 }), row('b', { sortOrder: 2 })];
  it('flags the selected member and appends a withdrawn requested row as unavailable in sort order', () => {
    const withdrawn = row('w', { sortOrder: 1, visible: false });
    const detail = familyDetailOf('f1', members, 'w', withdrawn);
    expect(detail.members.map((m) => [m.productId, m.selected, m.available])).toEqual([['a', false, true], ['w', true, false], ['b', false, true]]);
    expect(familyDetailOf('f1', members, 'a').members.map((m) => m.selected)).toEqual([true, false]);
  });
});

describe('toMemberRow (DTO boundary narrowing)', () => {
  const record = (o: Record<string, unknown> = {}, product: Record<string, unknown> = {}) =>
    ({
      familyId: 'f1', productId: 'a', label: 'Kırmızı', axis: 'COLOUR', colourHex: '#ff0000', isDefault: true, sortOrder: 0,
      product: {
        id: 'a', slug: 'a', kind: 'OBJECT', isBundle: false, status: 'ACTIVE', deletedAt: null, takenDownAt: null, price: 12, currency: 'TRY', width: 1, depth: 1, height: 1,
        anchorType: 'FLOOR', fixtureType: 'NONE', category: { slug: 'koltuk', placementRule: null }, images: [], assets: [], ...product,
      },
      ...o,
    }) as never;

  it('maps a valid member and flags visibility', () => {
    expect(toMemberRow(record())).toMatchObject({ productId: 'a', label: 'Kırmızı', price: 12, has3d: false, visible: true, allowedAnchors: ['FLOOR'] });
    expect(toMemberRow(record({}, { takenDownAt: new Date() }))).toMatchObject({ visible: false });
  });

  it.each([
    ['a non-picker axis', { axis: 'MOUNT' }, {}],
    ['a SURFACE product', {}, { kind: 'SURFACE' }],
    ['a bundle', {}, { isBundle: true }],
    ['a row without geometry', {}, { width: null }],
  ])('drops %s', (_n, o, product) => {
    expect(toMemberRow(record(o, product))).toBeNull();
  });
});

describe('pickerAxisSql', () => {
  it('compares as text against exactly the eight allow-listed values and never mentions MOUNT', () => {
    const q = pickerAxisSql('m.axis');
    expect(q.sql).toBe('m.axis::text = ANY(?::text[])');
    expect(q.values[0]).toEqual(['COLOUR', 'SIZE', 'COLOUR_SIZE', 'MATERIAL', 'COLOUR_MATERIAL', 'MATERIAL_SIZE', 'COLOUR_MATERIAL_SIZE', 'OTHER'] satisfies FamilyAxisName[]);
  });
});

describe('familiesForCards', () => {
  it('issues a single member query for the page and no predicate query without a request predicate', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const queryRaw = vi.fn();
    const out = await familiesForCards({ productFamilyMember: { findMany }, $queryRaw: queryRaw } as never, ['a', 'b', 'c']);
    expect(out.size).toBe(0);
    expect(findMany).toHaveBeenCalledOnce();
    expect(queryRaw).not.toHaveBeenCalled();
    expect(findMany.mock.calls[0]![0].where.axis).toEqual({ in: expect.arrayContaining(['COLOUR', 'OTHER']) });
    expect(findMany.mock.calls[0]![0].where.axis.in).not.toContain('MOUNT');
  });

  it('runs nothing for an empty page', async () => {
    const findMany = vi.fn();
    await familiesForCards({ productFamilyMember: { findMany } } as never, []);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('vendorFamilyContexts (CV2-05v-3c vendor read-only line)', () => {
  const client = (own: { productId: string; familyId: string; label: string }[], counts: { familyId: string; _count: { _all: number } }[]) => {
    const findMany = vi.fn().mockResolvedValue(own);
    const groupBy = vi.fn().mockResolvedValue(counts);
    return { db: { productFamilyMember: { findMany, groupBy } } as never, findMany, groupBy };
  };

  it('does no query for an empty page and omits listings without a family', async () => {
    const { db: c, findMany, groupBy } = client([], []);
    expect((await vendorFamilyContexts(c, [])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
    expect((await vendorFamilyContexts(c, ['solo'])).size).toBe(0);
    expect(groupBy).not.toHaveBeenCalled();
  });

  it('answers a whole page with one member query and one grouped count, counting only non-deleted members', async () => {
    const own = [
      { productId: 'a', familyId: 'f1', label: 'Gri' },
      { productId: 'b', familyId: 'f1', label: 'Bej' },
      { productId: 'c', familyId: 'f2', label: 'Büyük' },
    ];
    const { db: c, findMany, groupBy } = client(own, [
      { familyId: 'f1', _count: { _all: 4 } },
      { familyId: 'f2', _count: { _all: 2 } },
    ]);
    const out = await vendorFamilyContexts(c, ['a', 'b', 'c', 'solo']);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(groupBy).toHaveBeenCalledTimes(1);
    expect(groupBy.mock.calls[0]![0]).toMatchObject({ by: ['familyId'], where: { familyId: { in: ['f1', 'f2'] }, product: { deletedAt: null } } });
    expect([...out]).toEqual([
      ['a', { id: 'f1', label: 'Gri', memberCount: 4 }],
      ['b', { id: 'f1', label: 'Bej', memberCount: 4 }],
      ['c', { id: 'f2', label: 'Büyük', memberCount: 2 }],
    ]);
  });
});

describe('pickerScope (CV2-04g S4)', () => {
  const spotSizes = (n: number, o: Partial<FamilyMemberRow> = {}) =>
    Array.from({ length: n }, (_, i) => row(`s${i}`, { axis: 'SIZE', colourHex: null, label: `Ø${60 + i * 15}`, categorySlug: 'spot', sortOrder: i, ...o }));

  it('is EDITOR for a SIZE family whose every visible member is a spot, on the card and on the detail from the same helper', () => {
    const members = spotSizes(4);
    expect(cardFamilyOf('f1', members, 's0', null)!.pickerScope).toBe('EDITOR');
    expect(familyDetailOf('f1', members, 's0').pickerScope).toBe('EDITOR');
  });

  it('is ALL for a colour family inside spot, for other categories and for a mixed-category family', () => {
    const colours = spotSizes(3, { axis: 'COLOUR', colourHex: '#112233' });
    expect(cardFamilyOf('f1', colours, 's0', null)!.pickerScope).toBe('ALL');
    expect(familyDetailOf('f1', colours, 's0').pickerScope).toBe('ALL');
    const elsewhere = spotSizes(3, { categorySlug: 'masa' });
    expect(cardFamilyOf('f1', elsewhere, 's0', null)!.pickerScope).toBe('ALL');
    const mixed = [...spotSizes(2), row('x', { axis: 'SIZE', colourHex: null, categorySlug: 'masa' })];
    expect(cardFamilyOf('f1', mixed, 's0', null)!.pickerScope).toBe('ALL');
    expect(familyDetailOf('f1', mixed, 's0').pickerScope).toBe('ALL');
  });

  it('is ALL for a COLOUR_SIZE family in spot (the union axis must be exactly SIZE) and for an empty list', () => {
    const both = [...spotSizes(2), row('c', { axis: 'COLOUR', categorySlug: 'spot' })];
    expect(cardFamilyOf('f1', both, 's0', null)!.pickerScope).toBe('ALL');
    expect(familyPickerScopeOf([])).toBe('ALL');
  });

  it.each(['kapi', 'pencere', 'perde'])(
    'CV2-16g1a: a SIZE family whose every member is in %s is EDITOR on the card and the detail; a colour family there keeps its picker',
    (categorySlug) => {
      const sizes = spotSizes(3, { categorySlug, label: '86 cm' });
      expect(cardFamilyOf('f1', sizes, 's0', null)!.pickerScope).toBe('EDITOR');
      expect(familyDetailOf('f1', sizes, 's0').pickerScope).toBe('EDITOR');
      const colours = spotSizes(3, { categorySlug, axis: 'COLOUR', colourHex: '#112233' });
      expect(cardFamilyOf('f1', colours, 's0', null)!.pickerScope).toBe('ALL');
      const mixed = [...sizes, row('x', { axis: 'SIZE', colourHex: null, categorySlug: 'masa' })];
      expect(familyDetailOf('f1', mixed, 's0').pickerScope).toBe('ALL');
    },
  );

  it('ignores a withdrawn requested row on the by-id route (only visible members count)', () => {
    const members = spotSizes(2);
    const withdrawn = row('w', { axis: 'SIZE', colourHex: null, categorySlug: 'masa', visible: false });
    expect(familyDetailOf('f1', members, 'w', withdrawn).pickerScope).toBe('EDITOR');
  });
});
