import { describe, expect, it } from 'vitest';
import { breakCrossChunkCycles, CHUNK_MAX_ITEMS, hasClusterRule, MAX_CHUNKS, planRelationChunks, UNCLUSTERED_SLUGS, type ChunkRow } from './relation-chunks';
import type { RelationAlias } from './stages/relations';
import { CATEGORY_TREE } from './vocabulary';

/** Rows from `[category, count]` slots, aliases a1.. in slot order (as the pipeline numbers its instances). */
function rowsOf(slots: [string, number][]): ChunkRow[] {
  const out: ChunkRow[] = [];
  slots.forEach(([category, count], i) => { for (let k = 0; k < count; k++) out.push({ alias: `a${out.length + 1}`, slotId: `s${i + 1}`, category }); });
  return out;
}
const chunkOfAlias = (chunks: string[][]) => new Map(chunks.flatMap((c, i) => c.map((a) => [a, i] as const)));
const aliasesOf = (rows: ChunkRow[], category: string) => rows.filter((r) => r.category === category).map((r) => r.alias);
const together = (chunks: string[][], aliases: string[]) => new Set(aliases.map((a) => chunkOfAlias(chunks).get(a))).size === 1;

/** An h4-like "everything" open-plan room: living, dining, kitchen, lighting and decor, 50 A5 items. */
const BIG: [string, number][] = [
  ['kanepe', 1], ['koltuk', 2], ['tv-unitesi', 1], ['sehpa', 1], ['yan-sehpa', 2], ['hali', 2], ['yemek-masasi', 1], ['sandalye', 6],
  ['avize-sarkit', 2], ['lambader', 2], ['masa-lambasi', 2], ['buzdolabi', 1], ['bulasik-makinesi', 1], ['mutfak-dolabi', 4],
  ['kitaplik', 2], ['bitki', 4], ['tablo', 4], ['vazo-obje', 3], ['ayna', 1], ['konsol-dresuar', 1], ['puf', 2], ['tabure', 3], ['duvar-aplik', 2],
];

describe('AI-17b planRelationChunks', () => {
  it('n <= 20 is one chunk (the unchunked request); an empty list has none', () => {
    const rows = rowsOf([['kanepe', 1], ['sandalye', 8], ['bitki', 8], ['tablo', 3]]);
    expect(rows).toHaveLength(20);
    expect(planRelationChunks(rows)).toEqual({ chunks: [rows.map((r) => r.alias)], splitClosures: 0, overfull: 0 });
    expect(planRelationChunks([]).chunks).toEqual([]);
  });

  it('50 items: 3 balanced chunks of at most 20, pairs together, slots never split', () => {
    const rows = rowsOf(BIG);
    expect(rows).toHaveLength(50);
    const plan = planRelationChunks(rows);
    expect(plan.chunks).toHaveLength(3);
    expect(plan.overfull).toBe(0);
    for (const c of plan.chunks) expect(c.length).toBeLessThanOrEqual(CHUNK_MAX_ITEMS);
    expect(Math.max(...plan.chunks.map((c) => c.length)) - Math.min(...plan.chunks.map((c) => c.length))).toBeLessThanOrEqual(4);
    expect(plan.chunks.flat().sort()).toEqual(rows.map((r) => r.alias).sort());
    // Every seat with every TV; the rugs with them; table with all chairs.
    expect(together(plan.chunks, [...aliasesOf(rows, 'kanepe'), ...aliasesOf(rows, 'koltuk'), ...aliasesOf(rows, 'puf'), ...aliasesOf(rows, 'tv-unitesi'), ...aliasesOf(rows, 'hali')])).toBe(true);
    expect(together(plan.chunks, [...aliasesOf(rows, 'yemek-masasi'), ...aliasesOf(rows, 'sandalye'), ...aliasesOf(rows, 'tabure')])).toBe(true);
    // Review fix 7: the coffee table stays with the seats.
    expect(together(plan.chunks, [...aliasesOf(rows, 'kanepe'), ...aliasesOf(rows, 'sehpa')])).toBe(true);
    for (const slot of new Set(rows.map((r) => r.slotId))) expect(together(plan.chunks, rows.filter((r) => r.slotId === slot).map((r) => r.alias))).toBe(true);
    // Each chunk lists its aliases in alias order.
    for (const c of plan.chunks) expect(c).toEqual([...c].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))));
  });

  it('bed with nightstands, headboard and rug; desk with its chair; kitaplik joins the desk only when one is planned', () => {
    const rows = rowsOf([
      ['yatak', 1], ['komodin', 2], ['yatak-basligi', 1], ['hali', 1], ['gardirop', 2], ['calisma-masasi', 1], ['calisma-koltugu', 1], ['kitaplik', 2],
      ['bitki', 6], ['tablo', 6], ['vazo-obje', 4], ['lambader', 2], ['masa-lambasi', 2],
    ]);
    const plan = planRelationChunks(rows);
    expect(plan.chunks.length).toBeGreaterThanOrEqual(2);
    expect(together(plan.chunks, [...aliasesOf(rows, 'yatak'), ...aliasesOf(rows, 'komodin'), ...aliasesOf(rows, 'yatak-basligi'), ...aliasesOf(rows, 'hali')])).toBe(true);
    expect(together(plan.chunks, [...aliasesOf(rows, 'calisma-masasi'), ...aliasesOf(rows, 'calisma-koltugu')])).toBe(true);
  });

  it('is deterministic: a shuffled input gives the same chunks', () => {
    const rows = rowsOf(BIG);
    const expected = planRelationChunks(rows);
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
    for (let t = 0; t < 10; t++) {
      const shuffled = [...rows].sort(() => rnd() - 0.5);
      expect(planRelationChunks(shuffled)).toEqual(expected);
    }
  });

  it('the 64-item ceiling gives 4 chunks of at most 20', () => {
    const rows = rowsOf([...BIG, ['bitki', 4], ['tablo', 4], ['lambader', 4], ['kutu-sepet', 2]]);
    expect(rows).toHaveLength(64);
    const plan = planRelationChunks(rows);
    expect(plan.chunks).toHaveLength(MAX_CHUNKS);
    for (const c of plan.chunks) expect(c.length).toBeLessThanOrEqual(CHUNK_MAX_ITEMS);
  });

  it('a pair closure larger than the chunk maximum splits at slot boundaries, seats and TVs first, and is counted', () => {
    const rows = rowsOf([['kanepe', 2], ['koltuk', 8], ['puf', 8], ['tv-unitesi', 2], ['hali', 3], ['bitki', 8], ['tablo', 8]]);
    const plan = planRelationChunks(rows);
    expect(plan.splitClosures).toBe(1);
    for (const c of plan.chunks) expect(c.length).toBeLessThanOrEqual(CHUNK_MAX_ITEMS);
    for (const slot of new Set(rows.map((r) => r.slotId))) expect(together(plan.chunks, rows.filter((r) => r.slotId === slot).map((r) => r.alias))).toBe(true);
    // The seats that fit come first with the TVs: kanepe (2) + koltuk (8) + tv (2) share a chunk.
    expect(together(plan.chunks, [...aliasesOf(rows, 'kanepe'), ...aliasesOf(rows, 'koltuk'), ...aliasesOf(rows, 'tv-unitesi')])).toBe(true);
  });

  it('a lower threshold (the eval A/B override) chunks smaller sets the same way', () => {
    const rows = rowsOf([['kanepe', 1], ['tv-unitesi', 1], ['hali', 1], ['sehpa', 1], ['avize-sarkit', 1], ['lambader', 1]]);
    const plan = planRelationChunks(rows, { maxItems: 3 });
    expect(plan.chunks).toEqual([['a1', 'a2', 'a3'], ['a4', 'a5', 'a6']]);
  });

  it('every CATEGORY_TREE leaf has a cluster rule or is deliberately unclustered (a new slug is a visible decision)', () => {
    const parents = new Set(Object.values(CATEGORY_TREE).map(([p]) => p).filter((p): p is string => p !== null));
    const leaves = Object.keys(CATEGORY_TREE).filter((slug) => !parents.has(slug));
    const missing = leaves.filter((slug) => !hasClusterRule(slug) && !UNCLUSTERED_SLUGS.has(slug));
    expect(missing).toEqual([]);
    const both = leaves.filter((slug) => hasClusterRule(slug) && UNCLUSTERED_SLUGS.has(slug));
    expect(both).toEqual([]);
    for (const slug of ['televizyon', 'toplanti-masasi', 'misafir-sandalyesi', 'ranza', 'cocuk-karyolasi', 'besik', 'avize-sarkit', 'bar-arabasi']) expect(hasClusterRule(slug)).toBe(true);
    expect(hasClusterRule('set')).toBe(false);
  });
});

describe('AI-17b breakCrossChunkCycles', () => {
  it('a beside cycle across two chunks loses the edge of the higher chunk (CONFLICT)', () => {
    const rels: RelationAlias[] = [
      { item: 'a1', beside: { itemId: 'a2', side: 'left' } },
      { item: 'a2', beside: { itemId: 'a1', side: 'right' }, against: { wallIndex: 0 } },
    ];
    const out = breakCrossChunkCycles(rels, new Map([['a1', 0], ['a2', 1]]));
    expect(out.relations).toEqual([{ item: 'a1', beside: { itemId: 'a2', side: 'left' } }, { item: 'a2', against: { wallIndex: 0 } }]);
    expect(out.trimmed).toEqual([{ item: 'a2', fields: ['beside'], code: 'CONFLICT' }]);
    expect(rels[1]!.beside).toBeDefined();
  });

  it('an onSurface / under cycle over three items and two chunks is broken; under keeps its other references', () => {
    const rels: RelationAlias[] = [
      { item: 'a1', onSurface: 'a3' },
      { item: 'a2', under: ['a1', 'a5'] },
      { item: 'a3', onSurface: 'a2' },
      { item: 'a5', against: { wallIndex: 1 } },
    ];
    const out = breakCrossChunkCycles(rels, new Map([['a1', 0], ['a2', 1], ['a3', 0], ['a5', 1]]));
    expect(out.trimmed).toEqual([{ item: 'a2', fields: ['under'], code: 'CONFLICT' }]);
    expect(out.relations[1]).toEqual({ item: 'a2', under: ['a5'] });
  });

  it('review fix 4: with several cross-chunk edges on one item, a position field goes before the anchoring onSurface', () => {
    const rels: RelationAlias[] = [
      { item: 'a1', against: { wallIndex: 0 } },
      { item: 'a2', beside: { itemId: 'a3', side: 'left' } },
      { item: 'a3', onSurface: 'a2', beside: { itemId: 'a2', side: 'right' } },
    ];
    const out = breakCrossChunkCycles(rels, new Map([['a1', 0], ['a2', 0], ['a3', 1]]));
    expect(out.trimmed).toEqual([{ item: 'a3', fields: ['beside'], code: 'CONFLICT' }, { item: 'a3', fields: ['onSurface'], code: 'CONFLICT' }]);
  });

  it('a cycle inside one chunk and an acyclic cross-chunk reference stay unchanged', () => {
    const rels: RelationAlias[] = [
      { item: 'a1', beside: { itemId: 'a2', side: 'left' } },
      { item: 'a2', beside: { itemId: 'a1', side: 'right' } },
      { item: 'a3', onSurface: 'a1', facing: 'a4' },
      { item: 'a4', facing: 'a3' },
    ];
    const out = breakCrossChunkCycles(rels, new Map([['a1', 0], ['a2', 0], ['a3', 1], ['a4', 0]]));
    expect(out.trimmed).toEqual([]);
    expect(out.relations).toEqual(rels);
  });
});
