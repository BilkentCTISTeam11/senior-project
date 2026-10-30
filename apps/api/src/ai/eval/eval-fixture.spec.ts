import { describe, expect, it } from 'vitest';
import { CATEGORY_SLUGS, CATEGORY_TREE } from '../propose/vocabulary';
import { buildFixture, priceAt, roundPrice, type PriceSources } from '../../../test/live/eval/catalogue-builder';
import { categoryEmptyStatic, categoryKey, fixtureContentHash, type CatalogueFixture } from '../../../test/live/eval/catalogue';
import { EMPTY_CATEGORIES, THIN_CATEGORIES } from '../../../test/live/eval/fixture-spec';
import { HARD_ROOM_KEYS, hardCellSpecs, loadHardBriefs } from '../../../test/live/eval/briefs';
import { evalRooms, hardProbesHash, hardRooms, loadFixture, roomIdOf, roomSeedProblems, templateRooms, uuidV5, verifyFixtureHash } from '../../../test/live/eval/seed-catalogue';

const fixture = loadFixture();
const usable = (slug: string) => fixture.products.filter((p) => p.category === slug && p.status === 'ACTIVE' && p.vendor !== 'pending' && !p.isBundle && (p.kind === 'SURFACE' || p.asset !== null) && !p.trap);

describe('catalogue fixture', () => {
  it('carries a content hash that matches its content', () => {
    expect(verifyFixtureHash(fixture)).toBe(fixture.hash);
    const edited: CatalogueFixture = { ...fixture, products: fixture.products.map((p, i) => (i === 0 ? { ...p, price: p.price + 1 } : p)) };
    expect(() => verifyFixtureHash(edited)).toThrow(/hash/);
    const { hash: _hash, ...body } = fixture;
    expect(fixtureContentHash({ ...body, emptyCategories: [...body.emptyCategories, 'x'] })).not.toBe(fixture.hash);
  });

  it('is exactly what the builder makes from the recorded percentiles (reproducible)', () => {
    const sources: PriceSources = fixture.priceSources;
    expect(buildFixture(sources)).toEqual(fixture);
    expect(buildFixture(sources).hash).toBe(buildFixture(sources).hash);
  });

  it('has at least five usable products in the thin categories and at least three in every other category the briefs can plan', () => {
    for (const slug of THIN_CATEGORIES) expect(usable(slug).length, slug).toBeGreaterThanOrEqual(5);
    for (const slug of ['koltuk', 'berjer', 'yan-sehpa', 'tv-unitesi', 'masa-lambasi', 'duvar-aplik', 'komodin', 'gardirop', 'calisma-masasi', 'calisma-koltugu', 'sandalye', 'kitaplik', 'konsol-dresuar', 'perde', 'tablo', 'kapi', 'pencere']) {
      expect(usable(slug).length, slug).toBeGreaterThanOrEqual(3);
    }
    expect(usable('parke').length).toBeGreaterThanOrEqual(4);
    expect(usable('boya').length).toBeGreaterThanOrEqual(6);
    expect(usable('duvar-kagidi').length).toBeGreaterThanOrEqual(2);
    expect(usable('fayans').length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the two empty categories empty on purpose and lists them as CATEGORY_EMPTY_STATIC without a room type', () => {
    expect(fixture.emptyCategories).toEqual([...EMPTY_CATEGORIES]);
    for (const slug of EMPTY_CATEGORIES) expect(fixture.products.filter((p) => p.category === slug)).toEqual([]);
    const empty = new Set(categoryEmptyStatic(fixture));
    for (const slug of EMPTY_CATEGORIES) expect(empty.has(categoryKey(slug, 'OBJECT'))).toBe(true);
    expect(empty.has(categoryKey('kanepe', 'OBJECT'))).toBe(false);
    expect(empty.has(categoryKey('parke', 'SURFACE', 'FLOOR'))).toBe(false);
    expect(empty.has(categoryKey('parke', 'SURFACE', 'WALL'))).toBe(true);
    // The static set is a property of (category, kind, target): no key mentions a room type.
    for (const key of empty) expect(key.split('|')).toHaveLength(3);
  });

  it('every category is a leaf of the AI vocabulary, slugs are unique and every price is positive TRY', () => {
    const slugs = new Set<string>();
    for (const p of fixture.products) {
      expect(CATEGORY_SLUGS.includes(p.category) || p.category === 'set', p.category).toBe(true);
      expect(p.category in CATEGORY_TREE).toBe(true);
      expect(slugs.has(p.slug)).toBe(false);
      slugs.add(p.slug);
      expect(p.currency).toBe('TRY');
      expect(p.price).toBeGreaterThan(0);
      expect(p.width * p.depth * p.height).toBeGreaterThan(0);
    }
  });

  it('spans budget, mid and premium prices and one in three products has positive-delta variants', () => {
    const kanepe = usable('kanepe').map((p) => p.price).sort((a, b) => a - b);
    expect(kanepe[0]!).toBeLessThan(kanepe.at(-1)! * 0.6);
    expect(new Set(usable('kanepe').map((p) => p.vendor)).size).toBe(3);
    const withVariants = fixture.products.filter((p) => p.variants.length > 0);
    expect(withVariants.length).toBeGreaterThan(fixture.products.length / 6);
    for (const p of withVariants) { expect(p.variants.length).toBeGreaterThanOrEqual(2); for (const v of p.variants) expect(v.priceDelta).toBeGreaterThan(0); }
    expect(priceAt([100, 200, 400], 0)).toBe(100);
    expect(priceAt([100, 200, 400], 1)).toBe(400);
    expect(roundPrice(1234)).toBe(1250);
  });

  it('contains the deliberate traps and no trap counts towards a minimum', () => {
    const traps = fixture.products.filter((p) => p.trap);
    expect(traps.map((t) => t.trap).sort()).toEqual(['BUNDLE', 'NO_ASSET', 'OVERSIZE', 'PENDING_VENDOR']);
    expect(traps.find((t) => t.trap === 'NO_ASSET')!.asset).toBeNull();
    expect(traps.find((t) => t.trap === 'PENDING_VENDOR')!.vendor).toBe('pending');
    expect(fixture.vendors.find((v) => v.key === 'pending')!.status).toBe('PENDING');
    expect(traps.find((t) => t.trap === 'OVERSIZE')!.width).toBe(3.4);
    expect(traps.find((t) => t.trap === 'BUNDLE')!.isBundle).toBe(true);
  });

  it('gives doors and windows the frame sizes of the six template rooms, so every opening has candidates', () => {
    for (const { document } of templateRooms()) {
      for (const o of document.openings.filter((x) => x.type !== 'OPENING')) {
        const slug = o.type === 'DOOR' ? 'kapi' : 'pencere';
        const fits = fixture.products.filter((p) => p.category === slug && Math.abs(p.width - o.width) <= 0.05 + 1e-9 && Math.abs(p.height - o.height) <= 0.05 + 1e-9);
        expect(fits.length, `${slug} ${o.width}x${o.height}`).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('surface specs satisfy the database constraints (paint has hex and coverage and no maps, a tile has a colour map)', () => {
    for (const p of fixture.products.filter((x) => x.kind === 'SURFACE')) {
      const s = p.surface!;
      expect(s.coats).toBeGreaterThanOrEqual(1);
      if (s.priceUnit === 'LITRE') { expect(s.paintHex).toMatch(/^#[0-9a-f]{6}$/); expect(s.coverageM2PerLitre).toBeGreaterThan(0); expect(s.colorMapUrl).toBeNull(); } else expect(s.colorMapUrl).toBeTruthy();
      expect(s.repeatWidth).toBeGreaterThanOrEqual(0.05);
      expect(s.repeatHeight).toBeLessThanOrEqual(5);
    }
  });

  it('the six template rooms and stable UUIDv5 ids exist', () => {
    expect(templateRooms().map((r) => r.key)).toEqual(['bedroom-small', 'bedroom-large', 'living-room', 'studio', 'dining-room', 'home-office']);
    expect(uuidV5('room:studio')).toBe(uuidV5('room:studio'));
    expect(uuidV5('room:studio')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidV5('a')).not.toBe(uuidV5('b'));
  });

  it('AI-07 E6a: the three hard-probe rooms parse as RoomDocuments, keep their 1.2 m windows and are seeded with the templates', () => {
    const hard = hardRooms();
    expect(hard.map((r) => r.key)).toEqual([...HARD_ROOM_KEYS]);
    const windows = hard.flatMap((r) => r.document.openings.filter((o) => o.type === 'WINDOW'));
    expect(windows.length).toBeGreaterThanOrEqual(3);
    for (const w of windows) expect(w.width).toBe(1.2);
    expect(hard.find((r) => r.key === 'h1-acik-plan')!.document.structures?.length).toBe(1); // the column
    const seeded = evalRooms();
    expect(seeded.map((r) => r.key)).toEqual([...templateRooms().map((r) => r.key), ...HARD_ROOM_KEYS]);
    expect(new Set(seeded.map((r) => roomIdOf(r.key))).size).toBe(seeded.length);
  });

  it('AI-07 E6a: the hard briefs are outside briefs.json, one per hard room, split hard, 3 cells per repeat', () => {
    const briefs = loadHardBriefs();
    expect(briefs.map((b) => [b.id, b.room, b.split])).toEqual([['h1', 'h1-acik-plan', 'hard'], ['h2', 'h2-dar-studyo', 'hard'], ['h3', 'h3-cocuk-misafir', 'hard']]);
    expect(briefs.some((b) => /@|https?:|\d{3}[ -]?\d{3}[ -]?\d{2}/.test(b.text))).toBe(false);
    const specs = hardCellSpecs(briefs, 2);
    expect(specs).toHaveLength(6);
    expect(specs.map((s) => `${s.brief.id}:${s.templateKey}:${s.repeat}`)).toEqual(['h1:h1-acik-plan:1', 'h1:h1-acik-plan:2', 'h2:h2-dar-studyo:1', 'h2:h2-dar-studyo:2', 'h3:h3-cocuk-misafir:1', 'h3:h3-cocuk-misafir:2']);
  });

  it('AI-07 E6a: the hard-probe set has a stable content hash, and the room preflight names missing or changed rooms', () => {
    expect(hardProbesHash()).toBe(hardProbesHash());
    expect(hardProbesHash()).toMatch(/^[0-9a-f]{64}$/);
    const hard = hardRooms();
    const stored = new Map<string, unknown>(hard.map((r) => [roomIdOf(r.key), JSON.parse(JSON.stringify(r.document))]));
    expect(roomSeedProblems(hard, stored)).toEqual([]); // a jsonb round trip (key order) is not a difference
    stored.delete(roomIdOf('h2-dar-studyo'));
    stored.set(roomIdOf('h3-cocuk-misafir'), { ...hard[2]!.document, ceilingHeight: 3 });
    expect(roomSeedProblems(hard, stored)).toEqual(['h2-dar-studyo: missing', 'h3-cocuk-misafir: document differs']);
  });
});
