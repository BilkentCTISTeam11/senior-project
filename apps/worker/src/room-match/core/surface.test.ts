import { DetectionSummarySchema, RoomDocumentSchema, type DetectionSummary } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { APPROX_MIN_SIZE } from './plan.js';
import { BEDDING_LEAF_SLUGS, candidateRows, laneSlugs, MAX_SURFACE_PROPOSALS, sizeCandidates, surfaceProposals } from './surface.js';
import type { Product } from './score.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const prod = (productId: string, slug: string, w: number, h: number, d: number, over: Partial<Product> = {}): Product => ({ productId, slug, familyId: null, dims: [w, h, d], anchor: 'SURFACE', boundsOk: true, ...over });
const obj = (id: string, rawCategory: string | undefined, over: Record<string, unknown> = {}) => ({
  id, category: rawCategory ? `storage.${rawCategory}` : 'storage.cabinet', rawCategory, width: 1, depth: 0.5, height: 0.8, position: { x: 2, y: 0, z: 2 }, rotationY: 0, visible: true, userCorrected: false, source: 'ROOMPLAN', ...over,
});
const room = (capturedObjects: unknown[] = []) => RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.6, capturedObjects });
const row = (cls: string, key: string, items: unknown[], count = items.length) => ({ cls, key, count, approx: false, items });
const summary = (lane: unknown[]): DetectionSummary => DetectionSummarySchema.parse({ version: 1, lane });
const noTree = new Map<string, string[]>();
const cushionRow = (items: unknown[]) => row('cushion', 'textiles.cushion', items);

describe('sizeCandidates', () => {
  it('scores the better of the two orientations and keeps the unswapped one on a tie', () => {
    const [c] = sizeCandidates([0.5, 0.3], [prod('p', 'kirlent', 0.3, 0.1, 0.5)]);
    expect(c).toMatchObject({ productId: 'p', score: 1, sizeDeltaCm: { w: 0, d: 0 }, fits: true, approximate: true }); // 0.3 x 0.5 rotated onto 0.5 x 0.3
    // A square product has no orientation to choose: the unswapped one is kept, and so is it when both orientations err equally.
    const [equal] = sizeCandidates([0.4, 0.4], [prod('e', 'kirlent', 0.4, 0.1, 0.4)]);
    expect(equal).toMatchObject({ score: 1, sizeDeltaCm: { w: 0, d: 0 } });
    const [both] = sizeCandidates([0.4, 0.4], [prod('x', 'kirlent', 0.5, 0.1, 0.3)]); // plain and swapped errors are equal: plain is kept
    expect(both!.sizeDeltaCm).toEqual({ w: 10, d: -10 });
    // The swapped orientation wins only when it is strictly better.
    const [swap] = sizeCandidates([0.3, 0.5], [prod('s', 'kirlent', 0.5, 0.1, 0.3)]);
    expect(swap).toMatchObject({ score: 1, sizeDeltaCm: { w: 0, d: 0 } });
  });

  it('reports the delta in cm, product minus item, one decimal, in the chosen orientation', () => {
    const [c] = sizeCandidates([0.4, 0.3], [prod('p', 'kirlent', 0.45, 0.1, 0.33)]);
    expect(c!.sizeDeltaCm).toEqual({ w: 5, d: 3 });
    const [r] = sizeCandidates([0.5, 0.3], [prod('r', 'kirlent', 0.32, 0.1, 0.5)]);
    expect(r!.sizeDeltaCm).toEqual({ w: 0, d: 2 }); // rotated: product depth 0.5 sits on the item's width
  });

  it('the threshold is the plan\'s APPROX_MIN_SIZE: error 0.25 scores 0.5 (kept), a worse product is dropped', () => {
    expect(APPROX_MIN_SIZE).toBe(0.5);
    // axisErr = |o-p| / max(o,p): item 0.4 vs product 0.5333 -> 0.25 -> score 0.5
    const kept = sizeCandidates([0.4, 0.4], [prod('edge', 'kirlent', 0.4 / 0.75, 0.1, 0.4)]);
    expect(kept).toHaveLength(1);
    expect(kept[0]!.score).toBeGreaterThanOrEqual(0.5);
    expect(sizeCandidates([0.4, 0.4], [prod('far', 'kirlent', 0.8, 0.1, 0.4)])).toEqual([]); // error 0.5 -> score 0
  });

  it('fits uses the 2-axis width and depth tolerances (15 %, at least 4 cm): 6 cm over 40 cm is a fit, 8 cm is not (tolerance is 15 % of the product)', () => {
    expect(sizeCandidates([0.4, 0.4], [prod('a', 'kirlent', 0.46, 0.1, 0.4)])[0]!.fits).toBe(true);
    expect(sizeCandidates([0.4, 0.4], [prod('b', 'kirlent', 0.48, 0.1, 0.4)])[0]!.fits).toBe(false);
    // small items: the 4 cm absolute floor applies
    expect(sizeCandidates([0.1, 0.1], [prod('c', 'kirlent', 0.13, 0.1, 0.1)])[0]!.fits).toBe(true);
  });

  it('orders by score, then product id, and keeps three', () => {
    const pool = [prod('d', 'kirlent', 0.5, 0.1, 0.4), prod('b', 'kirlent', 0.42, 0.1, 0.4), prod('a', 'kirlent', 0.42, 0.1, 0.4), prod('c', 'kirlent', 0.4, 0.1, 0.4), prod('e', 'kirlent', 0.55, 0.1, 0.4)];
    expect(sizeCandidates([0.4, 0.4], pool).map((c) => c.productId)).toEqual(['c', 'a', 'b']);
  });

  it('rounds the score to 4 decimals (deterministic output)', () => {
    const [c] = sizeCandidates([0.4, 0.4], [prod('p', 'kirlent', 0.4137, 0.1, 0.4)]);
    expect(String(c!.score).split('.')[1]?.length ?? 0).toBeLessThanOrEqual(4);
  });
});

describe('laneSlugs', () => {
  it('maps the class key to its slug and adds every descendant through the tree', () => {
    const tree = new Map([['dekorasyon', ['vazo', 'mum']], ['vazo', ['cam-vazo']]]);
    expect(laneSlugs('decor', tree)).toEqual({ slug: 'dekorasyon', slugs: new Set(['dekorasyon', 'vazo', 'mum', 'cam-vazo']) });
    expect(laneSlugs('textiles.cushion', noTree).slug).toBe('kirlent');
    expect(laneSlugs('lighting.table_lamp', noTree).slug).toBe('masa-lambasi');
    expect(laneSlugs('appliances.small', noTree).slug).toBe('kucuk-ev-aleti');
    expect(laneSlugs('appliances.microwave', noTree).slug).toBe('mikrodalga');
  });
  it('S3: the decoration slugs leave out the cushion, bedding and other lane subtrees; the other classes keep theirs', () => {
    const tree = new Map([
      ['dekorasyon', ['vazo-obje', 'kirlent', 'yastik', 'yorgan-nevresim', 'yatak-ortusu', 'battaniye', 'mikrodalga']],
      ['kirlent', ['dekoratif-kirlent']], ['battaniye', ['pike']], ['vazo-obje', ['cam-vazo']],
    ]);
    expect(BEDDING_LEAF_SLUGS).toEqual(['kirlent', 'yastik', 'yorgan-nevresim', 'yatak-ortusu', 'battaniye']);
    expect(laneSlugs('decor', tree).slugs).toEqual(new Set(['dekorasyon', 'vazo-obje', 'cam-vazo']));
    expect(laneSlugs('textiles.cushion', tree).slugs).toEqual(new Set(['kirlent', 'dekoratif-kirlent'])); // its own subtree stays
    expect(laneSlugs('appliances.microwave', tree).slugs).toEqual(new Set(['mikrodalga']));
  });
  it('a subtree that contains the class\'s own slug is never subtracted (a lane slug nested under another lane slug keeps itself)', () => {
    const tree = new Map([['kucuk-ev-aleti', ['mikrodalga']]]);
    expect(laneSlugs('appliances.microwave', tree).slugs).toEqual(new Set(['mikrodalga']));
    expect(laneSlugs('appliances.small', tree).slugs).toEqual(new Set(['kucuk-ev-aleti'])); // the microwave subtree belongs to its own class
  });
  it('a key with no slug has no slugs and no products', () => {
    expect(laneSlugs('no.such.key', noTree)).toEqual({ slug: null, slugs: new Set() });
  });
  it('a cycle in a malformed tree does not loop', () => {
    expect(laneSlugs('decor', new Map([['dekorasyon', ['x']], ['x', ['dekorasyon']]])).slugs).toEqual(new Set(['dekorasyon', 'x']));
  });
});

describe('surfaceProposals', () => {
  const pool = [prod('k1', 'kirlent', 0.45, 0.1, 0.45), prod('k2', 'kirlent', 0.4, 0.1, 0.4), prod('lamp', 'masa-lambasi', 0.25, 0.4, 0.25, { anchor: 'FLOOR' })];

  it('one entry per item of a candidate class: key, slug, size in cm, candidates, SIZE_ONLY and approximate', () => {
    const r = surfaceProposals(room(), summary([cushionRow([{ id: uuid(1), size: [0.4, 0.4] }])]), pool, noTree);
    expect(r.skipped).toBe(0);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      key: `s-${uuid(1)}`, itemId: uuid(1), cls: 'cushion', captureKey: 'textiles.cushion', slug: 'kirlent', sizeCm: [40, 40], reasonCode: 'SIZE_ONLY', approximate: true,
    });
    expect(r.items[0]!.key).toHaveLength(38);
    expect(r.items[0]!.candidates.map((c) => c.productId)).toEqual(['k2', 'k1']); // the lamp is another class
    expect(r.items[0]!.candidates.every((c) => c.approximate === true)).toBe(true);
    expect(r.items[0]).not.toHaveProperty('carrierId');
  });

  it('a pool without a product for the class gives NO_PRODUCT and no candidates; the entry still exists', () => {
    const r = surfaceProposals(room(), summary([row('decoration', 'decor', [{ id: uuid(1), size: [0.2, 0.2] }])]), pool, noTree);
    expect(r.items[0]).toMatchObject({ cls: 'decoration', slug: 'dekorasyon', candidates: [], reasonCode: 'NO_PRODUCT' });
    expect(r.items[0]).not.toHaveProperty('approximate');
  });

  it('the pool follows the plan\'s gates: bounds mismatch, wall or ceiling anchors, another slug and a non-descendant never become candidates; children do', () => {
    const tree = new Map([['dekorasyon', ['vazo']]]);
    const products = [
      prod('ok', 'dekorasyon', 0.2, 0.2, 0.2), prod('child', 'vazo', 0.2, 0.3, 0.2), prod('bounds', 'dekorasyon', 0.2, 0.2, 0.2, { boundsOk: false }),
      prod('wall', 'dekorasyon', 0.2, 0.2, 0.2, { anchor: 'WALL' }), prod('ceiling', 'dekorasyon', 0.2, 0.2, 0.2, { anchor: 'CEILING' }),
      prod('floor', 'dekorasyon', 0.2, 0.2, 0.2, { anchor: 'FLOOR' }), prod('other', 'tablo', 0.2, 0.2, 0.2), prod('flat', 'dekorasyon', 0.2, 0.2, 0, {}),
    ];
    const r = surfaceProposals(room(), summary([row('decoration', 'decor', [{ id: uuid(1), size: [0.2, 0.2] }])]), products, tree);
    expect(r.items[0]!.candidates.map((c) => c.productId)).toEqual(['child', 'floor', 'ok']);
  });

  it('S3: a cushion, a duvet and a blanket in the dekorasyon tree are never candidates of a decoration item (but a vase is)', () => {
    const tree = new Map([['dekorasyon', ['vazo-obje', 'kirlent', 'yastik', 'yorgan-nevresim', 'yatak-ortusu', 'battaniye']]]);
    const products = [
      prod('vase', 'vazo-obje', 0.2, 0.3, 0.2), prod('deco', 'dekorasyon', 0.2, 0.2, 0.2), prod('cushion', 'kirlent', 0.2, 0.1, 0.2), prod('pillow', 'yastik', 0.2, 0.1, 0.2),
      prod('duvet', 'yorgan-nevresim', 0.2, 0.1, 0.2), prod('bedspread', 'yatak-ortusu', 0.2, 0.1, 0.2), prod('blanket', 'battaniye', 0.2, 0.1, 0.2),
    ];
    const r = surfaceProposals(room(), summary([row('decoration', 'decor', [{ id: uuid(1), size: [0.2, 0.2] }]), cushionRow([{ id: uuid(2), size: [0.2, 0.2] }])]), products, tree);
    expect(r.items[0]!.candidates.map((c) => c.productId)).toEqual(['deco', 'vase']);
    expect(r.items[1]!.candidates.map((c) => c.productId)).toEqual(['cushion']); // the cushion class still gets its own leaf
  });

  it('placeholder classes, the built-in hob and count-only rows produce no entry (items counted as skipped)', () => {
    const r = surfaceProposals(room(), summary([
      row('box', 'decor', [{ id: uuid(1), size: [0.3, 0.3] }]), row('trash_can', 'decor', [{ id: uuid(2), size: [0.3, 0.3] }, { id: uuid(3), size: [0.3, 0.3] }]),
      row('security_camera', 'electronics', [{ id: uuid(4), size: [0.1, 0.1] }]), row('smoke_detector', 'electronics', [{ id: uuid(5), size: [0.1, 0.1] }]),
      row('hob', 'appliances.hob', [{ id: uuid(6), size: [0.6, 0.5] }]), cushionRow([]),
    ]), pool, noTree);
    expect(r.items).toEqual([]);
    expect(r.skipped).toBe(6);
  });

  it('keeps a valid carrier with its category and offset', () => {
    const r = surfaceProposals(room([obj('sofa-id', 'sofa', { category: 'seating.sofa', width: 2, depth: 0.9 })]), summary([cushionRow([{ id: uuid(1), size: [0.4, 0.4], carrierId: 'sofa-id', local: [0.5, 0.1] }])]), pool, noTree);
    expect(r.items[0]).toMatchObject({ carrierId: 'sofa-id', carrierCategory: 'sofa', local: [0.5, 0.1] });
  });

  it('drops the carrier link (id, category and offset) for a dangling, hidden, wrong-kind or structure-retyped carrier', () => {
    const cases: Array<[string, unknown[]]> = [
      ['dangling', []],
      ['hidden', [obj('c', 'sofa', { category: 'seating.sofa', visible: false })]],
      ['wrong kind (a table under a cushion)', [obj('c', 'table', { category: 'tables.dining' })]],
      ['no rawCategory', [obj('c', undefined)]],
      ['retyped into a structure', [obj('c', 'sofa', { category: 'structure.column' })]],
    ];
    for (const [name, objects] of cases) {
      const r = surfaceProposals(room(objects), summary([cushionRow([{ id: uuid(1), size: [0.4, 0.4], carrierId: 'c', local: [0.1, 0.1] }])]), pool, noTree);
      expect(r.items[0], name).not.toHaveProperty('carrierId');
      expect(r.items[0], name).not.toHaveProperty('carrierCategory');
      expect(r.items[0], name).not.toHaveProperty('local');
      expect(r.items, name).toHaveLength(1); // the item stays, without a link
    }
  });

  it('judges the carrier by rawCategory, not by the retypeable category: a sofa retyped to a chair-like category keeps its RoomPlan kind', () => {
    const r = surfaceProposals(room([obj('c', 'sofa', { category: 'seating.armchair' })]), summary([cushionRow([{ id: uuid(1), size: [0.4, 0.4], carrierId: 'c' }])]), pool, noTree);
    expect(r.items[0]).toMatchObject({ carrierId: 'c', carrierCategory: 'sofa' });
    expect(r.items[0]).not.toHaveProperty('local');
  });

  it('caps at 30 entries and counts the rest (a hand-built summary: the schema itself allows at most 20 candidate-class items)', () => {
    expect(MAX_SURFACE_PROPOSALS).toBe(30);
    const items = Array.from({ length: 34 }, (_, i) => ({ id: uuid(i + 1), size: [0.4, 0.4] as [number, number] }));
    const oversize = { version: 1, lane: [{ cls: 'cushion', key: 'textiles.cushion', count: 34, approx: false, items }] } as unknown as DetectionSummary; // bypasses DetectionSummarySchema.parse
    const r = surfaceProposals(room(), oversize, pool, noTree);
    expect(r.items).toHaveLength(30);
    expect(r.items[29]!.itemId).toBe(uuid(30));
    expect(r.skipped).toBe(4);
  });

  it('keeps every item of the schema maximum (6 + 6 + 4 + 3 + 1 = 20)', () => {
    const many = summary([
      cushionRow(Array.from({ length: 6 }, (_, i) => ({ id: uuid(i + 1), size: [0.4, 0.4] }))), row('decoration', 'decor', Array.from({ length: 6 }, (_, i) => ({ id: uuid(i + 10), size: [0.2, 0.2] }))),
      row('table_lamp', 'lighting.table_lamp', Array.from({ length: 4 }, (_, i) => ({ id: uuid(i + 20), size: [0.2, 0.2] }))), row('small_appliance', 'appliances.small', Array.from({ length: 3 }, (_, i) => ({ id: uuid(i + 30), size: [0.2, 0.2] }))),
      row('microwave', 'appliances.microwave', [{ id: uuid(40), size: [0.4, 0.3] }]),
    ]);
    expect(surfaceProposals(room(), many, pool, noTree).items).toHaveLength(20);
  });

  it('skips duplicate item ids (a stored summary from before the unique check) and ids that would collide with an object id', () => {
    const stored = { version: 1, lane: [cushionRow([{ id: uuid(1), size: [0.4, 0.4] }, { id: uuid(1), size: [0.4, 0.4] }, { id: uuid(2), size: [0.4, 0.4] }])] } as unknown as DetectionSummary;
    const dup = surfaceProposals(room([obj(`s-${uuid(2)}`, 'table')]), stored, pool, noTree);
    expect(dup.items.map((i) => i.itemId)).toEqual([uuid(1)]);
    expect(dup.skipped).toBe(2);
  });

  it('is deterministic: the same inputs give the same JSON', () => {
    const s = summary([cushionRow([{ id: uuid(1), size: [0.4, 0.4] }, { id: uuid(2), size: [0.45, 0.4] }])]);
    expect(JSON.stringify(surfaceProposals(room(), s, pool, noTree))).toBe(JSON.stringify(surfaceProposals(room(), s, [...pool].reverse(), noTree)));
  });
});

describe('candidateRows', () => {
  it('keeps candidate classes with items only', () => {
    const s = summary([cushionRow([{ id: uuid(1), size: [0.4, 0.4] }]), row('decoration', 'decor', [], 3), row('box', 'decor', [{ id: uuid(2), size: [0.3, 0.3] }])]);
    expect(candidateRows(s).map((r) => r.cls)).toEqual(['cushion']);
  });
});
