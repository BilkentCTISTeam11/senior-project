import { ROLE_REGISTRY, VALIDATOR_ONLY_SLUGS } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { CATEGORY_TREE } from './vocabulary';

/**
 * AI-33 Phase 2 (design 1.5): every CATEGORY_TREE leaf is a visible functional-role decision. A new leaf fails here until it gets a row in
 * `ROLE_REGISTRY` (`packages/scene-engine/src/layout/graph/roles.ts`): either real candidate roles, or `['unknown']` with
 * `unknown: 'outOfScope'` (listed, no living role). An unlisted slug would silently fall back to the dims/anchor heuristics instead.
 * Mirrors layout-kinds.spec.ts. Reads the engine through its package entry (dist): rebuild scene-engine after changing the registry.
 */
const parents = new Set(Object.values(CATEGORY_TREE).map(([parent]) => parent));
const leaves = Object.keys(CATEGORY_TREE).filter((slug) => !parents.has(slug)).sort();

/** Leaves deliberately without a living role. Changing this list is a product decision (design 1.2 last row). */
const OUT_OF_SCOPE = [
  'bahce-mobilyasi', 'batarya', 'bilgisayar-yazici', 'bolme-paneli', 'boya', 'bulasik-makinesi', 'buzdolabi', 'camasir-makinesi', 'cocuk-mobilyasi',
  'davlumbaz', 'dusakabin', 'duvar-kagidi', 'evye', 'fayans', 'firin', 'guvenlik-dedektor', 'havlupan', 'kapi', 'klima', 'klozet', 'kombi', 'kornis',
  'kucuk-ev-aleti', 'kurutma-makinesi', 'kuvet', 'lavabo', 'mikrodalga', 'ocak', 'parke', 'pencere', 'petek', 'semsiye-tente', 'set', 'su-sebili',
  'supurge', 'tavan-vantilatoru', 'termosifon', 'tezgah', 'vantilator', 'yazi-tahtasi',
];

describe('AI-33 role registry against the category tree', () => {
  it('every tree leaf has a registry row (registered or explicitly out of scope)', () => {
    expect(leaves.filter((slug) => ROLE_REGISTRY[slug] === undefined)).toEqual([]);
  });

  it('the out-of-scope leaves are exactly the reviewed list; every other leaf has a living role', () => {
    expect(leaves.filter((slug) => ROLE_REGISTRY[slug]?.unknown === 'outOfScope')).toEqual(OUT_OF_SCOPE);
    for (const slug of leaves.filter((s) => !OUT_OF_SCOPE.includes(s))) expect(ROLE_REGISTRY[slug]!.roles, slug).not.toContain('unknown');
  });

  it('the registry names no grouping parent and no unknown slug; non-tree rows are the validator-only slugs', () => {
    const rows = Object.keys(ROLE_REGISTRY);
    expect(rows.filter((slug) => parents.has(slug))).toEqual([]);
    expect(rows.filter((slug) => !leaves.includes(slug)).sort()).toEqual([...VALIDATOR_ONLY_SLUGS].sort());
  });
});
