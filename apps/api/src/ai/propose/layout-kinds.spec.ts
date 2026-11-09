import { CLASSIFIED_LAYOUT_SLUGS, LAYOUT_KIND_SLUGS, layoutKinds } from '@keyif/scene-engine';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CATEGORY_TREE } from './vocabulary';

/**
 * AI-07 E9 (spec 3.1, review R3): every category of the tree and of the eval catalogue is a visible layout-kind decision. A new
 * leaf fails here until it is either added to a row of `LAYOUT_KIND_SLUGS` (`packages/scene-engine/src/layout/kinds.ts`) or to
 * the list below, which leaves it to the tall-shallow FLOOR heuristic (or to no kind at all for WALL/CEILING/finish slugs).
 */
const UNCLASSIFIED = [
  'avize-sarkit', 'ayna', 'aynali-dolap', 'batarya', 'bilgisayar-yazici', 'bolme-paneli', 'boya', 'cocuk-mobilyasi', 'davlumbaz', 'dusakabin',
  'duvar-aplik', 'duvar-kagidi', 'duvar-rafi', 'duvar-saati', 'evye', 'fayans', 'firin', 'guvenlik-dedektor', 'havlupan', 'kapi', 'klima', 'klozet',
  'kombi', 'kornis', 'kucuk-ev-aleti', 'kutu-sepet', 'kuvet', 'lavabo', 'led-serit', 'mikrodalga', 'monitor', 'ocak', 'panel-armatur', 'parke',
  'pencere', 'perde', 'petek', 'plafonyer', 'ray-spot', 'semsiye-tente', 'ses-sistemi', 'set', 'spot', 'stor', 'supurge', 'tablo',
  'tavan-vantilatoru', 'termosifon', 'tezgah', 'vantilator', 'vazo-obje', 'yazi-tahtasi',
];

const fixture = JSON.parse(readFileSync(join(__dirname, '../../../test/live/eval/catalogue.fixture.json'), 'utf8')) as {
  products: { category: string; anchor: 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE'; depth: number; height: number }[];
};
const parents = new Set(Object.values(CATEGORY_TREE).map(([parent]) => parent));
const leaves = Object.keys(CATEGORY_TREE).filter((slug) => !parents.has(slug)).sort();

describe('AI-07 E9 layout kinds against the category tree and the eval catalogue', () => {
  it('lists only real tree leaves, and every leaf is classified or explicitly left unclassified', () => {
    expect(Object.values(LAYOUT_KIND_SLUGS).flat().filter((slug) => !leaves.includes(slug))).toEqual([]);
    expect(leaves.filter((slug) => !CLASSIFIED_LAYOUT_SLUGS.has(slug))).toEqual(UNCLASSIFIED);
  });

  it('every fixture category is a tree leaf; the heuristic never fires on it, and seats, seating and lamps are never wall-hugging', () => {
    const categories = [...new Set(fixture.products.map((p) => p.category))].sort();
    expect(categories.filter((c) => !leaves.includes(c))).toEqual([]);
    const protectedSlugs = new Set([...LAYOUT_KIND_SLUGS.seating, ...LAYOUT_KIND_SLUGS.tuckingSeat, ...LAYOUT_KIND_SLUGS.solidSeat, ...LAYOUT_KIND_SLUGS.lamp]);
    for (const p of fixture.products) {
      const kinds = layoutKinds({ categorySlug: p.category, height: p.height, depth: p.depth }, p.anchor);
      if (!CLASSIFIED_LAYOUT_SLUGS.has(p.category)) expect(kinds, p.category).toEqual([]);
      if (protectedSlugs.has(p.category)) expect(kinds, p.category).not.toContain('wallHugging');
    }
    // The two the review named: tall and shallow enough for the heuristic, yet a seat and a lamp.
    const tall = fixture.products.filter((p) => ['calisma-koltugu', 'lambader'].includes(p.category) && p.height >= 1 && p.depth <= 0.7);
    expect(new Set(tall.map((p) => p.category))).toEqual(new Set(['calisma-koltugu', 'lambader']));
  });
});
