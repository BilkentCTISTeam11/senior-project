import { describe, expect, it } from 'vitest';
import {
  importerRefoldPairs,
  isFallbackTail,
  legacyApiSlugBase,
  legacySeedSlug,
  legacyTail,
  legacyVendorImportSlugBase,
  planImporterRefold,
  planVendorRefold,
  refoldRowsSha256,
  type RefoldSnapshot,
} from './slug-refold';

const DOT = String.fromCharCode(0x307);

/* Verbatim copies of the pre-CV2-17 sources (origin/main 8af52ce0), kept here only to prove the frozen copies equal them. */
function originalApiSlugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[ıİ]/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ç/g, 'c')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70);
}
function originalVendorImportSlugify(input: string): string {
  return (
    input
      .toLocaleLowerCase('tr')
      .replace(/ı/g, 'i')
      .replace(/ş/g, 's')
      .replace(/ğ/g, 'g')
      .replace(/ç/g, 'c')
      .replace(/ö/g, 'o')
      .replace(/ü/g, 'u')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'urun'
  );
}

const corpus = (() => {
  const words = [
    'İç',
    'Mekan',
    'Lambası',
    'Kâse',
    'Café',
    `i${DOT}stanbul`,
    'IŞIK',
    'Ünite',
    'Øre',
    '!!',
    ' ',
    '-',
    'Ahşap',
    'x'.repeat(33),
    'ÎÛÂ',
  ];
  const out: string[] = [''];
  for (let i = 0; i < 3000; i++)
    out.push(
      Array.from({ length: 1 + (i % 7) }, (_, j) => words[(i * 11 + j * 5) % words.length]).join(
        i % 3 ? ' ' : '',
      ),
    );
  return out;
})();

describe('CV2-17 frozen legacy slug copies', () => {
  it('equal the original #4/#5 (with `|| urun`) and #7 functions on a mixed corpus', () => {
    for (const name of corpus) {
      expect(legacyApiSlugBase(name)).toBe(originalApiSlugify(name) || 'urun');
      expect(legacyVendorImportSlugBase(name)).toBe(originalVendorImportSlugify(name));
    }
  });
  it('#4 keeps a trailing dash at the 70-character cut (no trim)', () => {
    const name = `${'a'.repeat(69)} b`;
    expect(legacyApiSlugBase(name)).toBe(`${'a'.repeat(69)}-`);
  });
  it('legacySeedSlug reproduces the two live examples', () => {
    expect(legacySeedSlug('Altıgen Mozaik – Beyaz', 'ambientcg:tiles071')).toBe(
      'alt-gen-mozaik-beyaz-0af75d35',
    );
    expect(legacySeedSlug('Ahşap Parke Balıksırtı – Açık Budaklı', 'ambientcg:woodfloor036')).toBe(
      'ahsap-parke-bal-ks-rt-ac-k-budakl-f7fdfd4d',
    );
  });
  it('tails: -2…-max only, no leading zero; the Date.now() fallback is recognised', () => {
    expect(legacyTail('k-se', 'k-se', 50)).toBe('');
    expect(legacyTail('k-se-2', 'k-se', 50)).toBe('-2');
    expect(legacyTail('k-se-50', 'k-se', 50)).toBe('-50');
    expect(legacyTail('k-se-51', 'k-se', 50)).toBeNull();
    expect(legacyTail('k-se-73', 'k-se', 100)).toBe('-73');
    expect(legacyTail('k-se-1', 'k-se', 50)).toBeNull();
    expect(legacyTail('k-se-02', 'k-se', 50)).toBeNull();
    expect(legacyTail('k-sex', 'k-se', 50)).toBeNull();
    const ts = Date.UTC(2026, 9, 1).toString(36);
    expect(isFallbackTail(`k-se-${ts}`, 'k-se')).toBe(true);
    expect(isFallbackTail('k-se-abc', 'k-se')).toBe(false);
  });
});

const empty = (): RefoldSnapshot => ({ products: [], slugHolders: {}, redirects: [] });

describe('CV2-17 importer scope', () => {
  const pairs = importerRefoldPairs();
  const live = (overrides: Partial<Record<string, string>> = {}): RefoldSnapshot => {
    const s = empty();
    for (const p of pairs) {
      const slug = overrides[p.productKey] ?? p.old;
      s.products.push({ id: p.productId, name: 'n', slug, deleted: false, boundKey: p.productKey });
      (s.slugHolders as Record<string, string>)[slug] = p.productId;
    }
    return s;
  };
  const tiles = () => pairs.find((p) => p.productKey === 'ambientcg:tiles071')!;
  it('has the 104 W1a/W1b pairs incl. the two live examples', () => {
    expect(pairs).toHaveLength(104);
    const tiles = pairs.find((p) => p.productKey === 'ambientcg:tiles071')!;
    expect([tiles.old, tiles.new]).toEqual([
      'alt-gen-mozaik-beyaz-0af75d35',
      'altigen-mozaik-beyaz-0af75d35',
    ]);
  });
  it('plans 104 RENAME on a live-shaped snapshot; not imported rows are SKIP', () => {
    expect(planImporterRefold(pairs, live()).counts).toMatchObject({
      RENAME: 104,
      SKIP: 0,
      CONFLICT: 0,
    });
    expect(planImporterRefold(pairs, empty()).counts).toMatchObject({
      RENAME: 0,
      SKIP: 104,
      skipped: { not_imported: 104 },
    });
  });
  it('the digest covers classes: it changes after the canary and returns when the canary is reverted', () => {
    const before = planImporterRefold(pairs, live());
    const tiles = pairs.find((p) => p.productKey === 'ambientcg:tiles071')!;
    const canary = planImporterRefold(pairs, live(), 'ambientcg:tiles071');
    expect(canary.rows).toHaveLength(1);
    expect(canary.planSha256).not.toBe(before.planSha256);
    const after = live({ 'ambientcg:tiles071': tiles.new });
    after.redirects.push({ oldSlug: tiles.old, newSlug: tiles.new, productId: tiles.productId });
    const replanned = planImporterRefold(pairs, after);
    expect(replanned.counts).toMatchObject({
      RENAME: 103,
      SKIP: 1,
      skipped: { already_refolded: 1 },
    });
    expect(replanned.planSha256).not.toBe(before.planSha256);
    expect(planImporterRefold(pairs, live()).planSha256).toBe(before.planSha256);
  });
  it('an edited slug is SKIP slug_edited; a taken target is CONFLICT', () => {
    const tiles = pairs.find((p) => p.productKey === 'ambientcg:tiles071')!;
    const s = live({ 'ambientcg:tiles071': 'my-own-slug' });
    expect(planImporterRefold(pairs, s, tiles.productId).rows[0]).toMatchObject({
      class: 'SKIP',
      code: 'slug_edited',
    });
    const t = live();
    (t.slugHolders as Record<string, string>)[tiles.new] = 'someone-else';
    expect(planImporterRefold(pairs, t, tiles.productKey).rows[0]).toMatchObject({
      class: 'CONFLICT',
      code: 'slug_taken',
    });
    const r = live();
    r.redirects.push({ oldSlug: tiles.new, newSlug: 'x', productId: 'someone-else' });
    expect(planImporterRefold(pairs, r, tiles.productKey).rows[0]).toMatchObject({
      class: 'CONFLICT',
    });
  });
  it('a product already on the folded slug without a redirect is SKIP already_folded (review fix 2)', () => {
    const s = live({ 'ambientcg:tiles071': tiles().new });
    expect(planImporterRefold(pairs, s, 'ambientcg:tiles071').rows[0]).toMatchObject({
      class: 'SKIP',
      code: 'already_folded',
    });
  });
  it('a refold set back by hand (live slug = own redirect old_slug) is SKIP slug_reverted_manually, never exit 3 (review fix 3)', () => {
    const t = tiles();
    const own = live();
    own.redirects.push({ oldSlug: t.old, newSlug: t.new, productId: t.productId });
    const row = planImporterRefold(pairs, own, t.productKey).rows[0]!;
    expect(row).toMatchObject({ class: 'SKIP', code: 'slug_reverted_manually' });
    expect(planImporterRefold(pairs, own).counts.CONFLICT).toBe(0);
    const foreign = live();
    foreign.redirects.push({ oldSlug: t.old, newSlug: 'x', productId: 'someone-else' });
    expect(planImporterRefold(pairs, foreign, t.productKey).rows[0]).toMatchObject({
      class: 'SKIP',
      code: 'old_slug_held_by_redirect',
    });
  });
  it('rows_sha256 covers only the RENAME rows', () => {
    const plan = planImporterRefold(pairs, live());
    expect(refoldRowsSha256(plan.rows)).toMatch(/^[0-9a-f]{64}$/);
    expect(refoldRowsSha256(plan.rows)).not.toBe(refoldRowsSha256(plan.rows.slice(1)));
  });
});

describe('CV2-17 vendor scope', () => {
  const ts = Date.UTC(2026, 9, 1).toString(36);
  const long70 = `${'a'.repeat(69)} İ`; // #4 slug: 69 a + '-' (cut at 70, no trim)
  const fixtures: [string, string, string][] = [
    ['v01', 'İç Mekan Lambası', 'i-c-mekan-lambasi'],
    ['v02', 'Kâse', 'k-se'],
    ['v03', 'Café', 'caf'],
    ['v04', `Bi${DOT}r Masa`, 'bi-r-masa'],
    ['v05', 'Kâse', 'k-se-2'],
    ['v06', 'Îmaj Ûmit Sehpa', 'maj-mit-sehpa-73'],
    ['v07', long70, `${'a'.repeat(69)}-`],
    ['v08', 'Kâse Büyük', `k-se-buyuk-${ts}`],
    ['v09', 'Kâse (yeni ad)', 'eski-ad'],
    ['v10', 'Plain Chair', 'plain-chair'],
    ['v11', 'Kâse Küçük', 'kase-kucuk'],
  ];
  const snap = (): RefoldSnapshot => {
    const s = empty();
    for (const [id, name, slug] of fixtures) {
      s.products.push({ id, name, slug, deleted: false, boundKey: null });
      (s.slugHolders as Record<string, string>)[slug] = id;
    }
    s.products.push({
      id: 'v12',
      name: 'Kâse Silinmiş',
      slug: 'k-se-silinmi',
      deleted: true,
      boundKey: null,
    });
    s.products.push({
      id: 'v13',
      name: 'Kâse Bound',
      slug: 'k-se-bound',
      deleted: false,
      boundKey: 'k:1',
    });
    return s;
  };
  it('classifies every case (S2/S3) and leaves unaffected, deleted and bound products out', () => {
    const plan = planVendorRefold(snap());
    const by = Object.fromEntries(plan.rows.map((r) => [r.productId, [r.class, r.code, r.new]]));
    expect(by).toEqual({
      v01: ['RENAME', null, 'ic-mekan-lambasi'],
      v02: ['RENAME', null, 'kase'],
      v03: ['RENAME', null, 'cafe'],
      v04: ['RENAME', null, 'bir-masa'],
      v05: ['RENAME', null, 'kase-2'],
      v06: ['RENAME', null, 'imaj-umit-sehpa-73'],
      // 69 a + '-i' is cut at 70 and the trailing dash trimmed by the new fold
      v07: ['RENAME', null, 'a'.repeat(69)],
      v08: ['SKIP', 'legacy_fallback_tail', null],
      v09: ['SKIP', 'name_changed', null],
      v11: ['SKIP', 'already_folded', 'kase-kucuk'],
    });
    expect(plan.counts).toMatchObject({ RENAME: 7, SKIP: 3, CONFLICT: 0 });
  });
  it('a collision takes the next free -N over products, redirects and earlier plan rows', () => {
    const s = snap();
    (s.slugHolders as Record<string, string>).kase = 'other';
    s.redirects.push({ oldSlug: 'kase-3', newSlug: 'x', productId: 'other' });
    const by = Object.fromEntries(planVendorRefold(s).rows.map((r) => [r.productId, r.new]));
    // Plan order is by id: v02 wants `kase` (held) → `kase-2`; v05 wants `kase-2` (reserved by v02), `kase-3` is a former slug → `kase-4`.
    expect(by.v02).toBe('kase-2');
    expect(by.v05).toBe('kase-4');
  });
  it('after a refold the product is SKIP already_refolded and SKIP rows change the digest', () => {
    const s = snap();
    const before = planVendorRefold(s);
    const v02 = s.products.find((p) => p.id === 'v02')!;
    v02.slug = 'kase';
    s.redirects.push({ oldSlug: 'k-se', newSlug: 'kase', productId: 'v02' });
    const after = planVendorRefold(s);
    expect(after.rows.find((r) => r.productId === 'v02')).toMatchObject({
      class: 'SKIP',
      code: 'already_refolded',
    });
    expect(after.planSha256).not.toBe(before.planSha256);
  });
  it('vendor: a refold set back by hand is SKIP slug_reverted_manually', () => {
    const s = snap();
    s.redirects.push({ oldSlug: 'k-se', newSlug: 'kase', productId: 'cv-unused' });
    expect(planVendorRefold(s, 'v02').rows[0]).toMatchObject({
      class: 'SKIP',
      code: 'old_slug_held_by_redirect',
    });
    const own = snap();
    own.redirects.push({ oldSlug: 'k-se', newSlug: 'kase', productId: 'v02' });
    expect(planVendorRefold(own, 'v02').rows[0]).toMatchObject({
      class: 'SKIP',
      code: 'slug_reverted_manually',
    });
  });
  it('--only narrows to one product and refuses an unknown id', () => {
    expect(planVendorRefold(snap(), 'v01').rows).toHaveLength(1);
    expect(() => planVendorRefold(snap(), 'nope')).toThrow('refold_only_unknown');
  });
});
