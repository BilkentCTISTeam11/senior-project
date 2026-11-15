import { MATCHER_EMBEDDING } from '@keyif/jobs';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { CatalogueData, CatalogueReader } from './catalogue.js';
import { passesSizeAuto, sizeAutoAmbiguous, SIZE_AUTO_MAX_DELTA_M, SIZE_AUTO_MAX_REL, SIZE_AUTO_RANK2_MARGIN, type SizeAutoCandidate } from './core/size-auto.js';
import { safeHexToLab } from './core/colour.js';
import { Gallery, type Product } from './core/score.js';
import { MATCH_LIMITS, runMatch, type MatchInput } from './engine.js';
import type { MatchProposal } from './proposal.js';

// ROOM_MATCH_SIZE_AUTO (owner decision 2026-11-15): one test per condition of the rule, first on the pure predicate, then through the real engine.
const cand = (over: Partial<SizeAutoCandidate> & { d?: [number, number, number] } = {}): SizeAutoCandidate => ({
  score: 0.9, fits: true, components: { category: 1 }, sizeDeltaCm: { w: over.d?.[0] ?? 0, h: over.d?.[1] ?? 0, d: over.d?.[2] ?? 0 }, ...(over.score !== undefined ? { score: over.score } : {}),
  ...(over.fits !== undefined ? { fits: over.fits } : {}), ...(over.components ? { components: over.components } : {}),
});

describe('passesSizeAuto (pure predicate)', () => {
  const scanned = [1, 1, 1] as const;
  it('the constants are the owner\'s numbers', () => {
    expect(SIZE_AUTO_MAX_DELTA_M).toBe(0.03);
    expect(SIZE_AUTO_MAX_REL).toBe(0.05);
    expect(SIZE_AUTO_RANK2_MARGIN).toBeGreaterThan(0);
  });
  it('an exact fit with no rival passes; every axis counts', () => {
    expect(passesSizeAuto(scanned, cand(), undefined)).toBe(true);
    expect(passesSizeAuto(scanned, cand({ d: [3, -3, 3] }), undefined)).toBe(true); // 3 cm is the edge (and 3 % of 1 m)
  });
  it('3 cm absolute: one axis beyond it fails, whichever axis', () => {
    expect(passesSizeAuto([2, 2, 2], cand({ d: [3.1, 0, 0] }), undefined)).toBe(false);
    expect(passesSizeAuto([2, 2, 2], cand({ d: [0, -3.1, 0] }), undefined)).toBe(false);
    expect(passesSizeAuto([2, 2, 2], cand({ d: [0, 0, 3.1] }), undefined)).toBe(false);
  });
  it('5 % relative: a small object fails with a delta that is fine in centimetres', () => {
    expect(passesSizeAuto([0.4, 0.4, 0.4], cand({ d: [2.5, 0, 0] }), undefined)).toBe(false); // 2.5 cm of 40 cm is 6 %
    expect(passesSizeAuto([0.4, 0.4, 0.4], cand({ d: [2, 0, 0] }), undefined)).toBe(true); // exactly 5 %
  });
  it('must fit at scale 1 and be in the exact category class', () => {
    expect(passesSizeAuto(scanned, cand({ fits: false }), undefined)).toBe(false);
    expect(passesSizeAuto(scanned, cand({ components: { category: 0.9 } }), undefined)).toBe(false);
    expect(passesSizeAuto(scanned, cand({ components: { category: 0.6 } }), undefined)).toBe(false);
  });
  it('a product whose size comes from its GLB is never AUTO', () => {
    expect(passesSizeAuto(scanned, cand(), undefined, true)).toBe(false);
  });
  it('rank 2 must be absent or clearly worse (the margin)', () => {
    expect(passesSizeAuto(scanned, cand({ score: 0.9 }), cand({ score: 0.9 - SIZE_AUTO_RANK2_MARGIN }))).toBe(true);
    expect(passesSizeAuto(scanned, cand({ score: 0.9 }), cand({ score: 0.9 - SIZE_AUTO_RANK2_MARGIN + 0.01 }))).toBe(false);
    expect(passesSizeAuto(scanned, cand({ score: 0.9 }), cand({ score: 0.9 }))).toBe(false);
  });
  it('ROOM_MATCH_SIZE_AUTO_AMBIGUOUS: the margin is not required, every other condition still is; sizeAutoAmbiguous says when rank 2 was within it', () => {
    expect(passesSizeAuto(scanned, cand({ score: 0.9 }), cand({ score: 0.9 }), false, true)).toBe(true);
    expect(passesSizeAuto(scanned, cand({ score: 0.9 }), cand({ score: 0.9 }), true, true)).toBe(false); // GLB-sized
    expect(passesSizeAuto(scanned, cand({ score: 0.9, fits: false }), cand({ score: 0.9 }), false, true)).toBe(false);
    expect(passesSizeAuto(scanned, cand({ score: 0.9, components: { category: 0.9 } }), cand({ score: 0.9 }), false, true)).toBe(false);
    expect(passesSizeAuto([2, 2, 2], cand({ score: 0.9, d: [3.1, 0, 0] }), cand({ score: 0.9 }), false, true)).toBe(false);
    expect(sizeAutoAmbiguous(cand({ score: 0.9 }), undefined)).toBe(false);
    expect(sizeAutoAmbiguous(cand({ score: 0.9 }), cand({ score: 0.9 - SIZE_AUTO_RANK2_MARGIN }))).toBe(false);
    expect(sizeAutoAmbiguous(cand({ score: 0.9 }), cand({ score: 0.9 - SIZE_AUTO_RANK2_MARGIN + 0.01 }))).toBe(true);
  });
});

// ---- through the real engine -------------------------------------------------------------------------------------------------------------------------------
const noYield = async () => undefined;
const obj = (id: string, category: string, w: number, h: number, d: number, extra: Record<string, unknown> = {}) => ({
  id, category, width: w, height: h, depth: d, position: { x: 1, y: h / 2, z: 1 }, rotationY: 0, visible: true, userCorrected: false, source: 'ROOMPLAN', ...extra,
});
const roomOf = (capturedObjects: unknown[]) => RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.6, capturedObjects });
const OWNER = '22222222-2222-4222-8222-222222222222';
const inputOf = (room: ReturnType<typeof roomOf>, extra: Partial<MatchInput> = {}): MatchInput => ({
  run: { id: 'r', roomId: '11111111-1111-4111-8111-111111111111', userId: OWNER, pass: 'SIZE', docHash: 'dh', cropHash: 'none', matcherVersion: 'v' }, room, crops: [], limits: MATCH_LIMITS, ...extra,
});
const prod = (productId: string, slug: string, w: number, h: number, d: number, extra: Partial<Product> = {}): Product => ({ productId, slug, familyId: null, dims: [w, h, d], anchor: 'FLOOR', boundsOk: true, ...extra });
const catalogue = (products: Product[], colours: CatalogueData['colours'] = new Map()): CatalogueReader => {
  const data: CatalogueData = { products, childrenOf: new Map(), colours, proxyTemplates: [], boundsMismatch: 0, version: 'v1' };
  return { async load() { return data; }, async gallery() { return Gallery.fromRows([]); } };
};
const run = async (objects: unknown[], products: Product[], extra: Partial<MatchInput> = {}, colours?: CatalogueData['colours']) => {
  const res = await runMatch(inputOf(roomOf(objects), extra), { crops: undefined, catalogue: catalogue(products, colours), yieldFn: noYield });
  if (res.kind !== 'proposal') throw new Error('expected a proposal');
  return { res, p: res.proposal as MatchProposal };
};
const table = (tAuto: Record<string, number>, users = [OWNER]) => ({ configId: 'cfg-1', thresholds: { version: 1 as const, tAuto, embedder: `${MATCHER_EMBEDDING.model}@${MATCHER_EMBEDDING.revision}`, basis: 'photo' as const, autoApply: true as const, sourceUserIds: users } });
const chair = obj('c1', 'seating.chair', 0.5, 0.9, 0.5);

describe('size-based AUTO through the engine (ROOM_MATCH_SIZE_AUTO)', () => {
  it('flag off: the same exact-size chair is CHOOSE, no autoBasis, no sizeAuto param (the proposal of before)', async () => {
    const { res, p } = await run([chair], [prod('p', 'sandalye', 0.5, 0.9, 0.5)]);
    expect(p.entries[0]).toMatchObject({ tier: 'CHOOSE', reasonCode: 'MATCH' });
    expect(p.entries[0]!.autoBasis).toBeUndefined();
    expect(res.kind === 'proposal' && res.params).not.toHaveProperty('sizeAuto');
    expect(res.kind === 'proposal' && res.counts).toMatchObject({ auto: 0, autoSize: 0 });
  });
  it('flag on: an exact, unambiguous chair is AUTO with autoBasis size, recorded in the entry, the params and the counts', async () => {
    const { res, p } = await run([chair], [prod('p', 'sandalye', 0.5, 0.9, 0.5), prod('far', 'sandalye', 0.65, 0.9, 0.65)], { sizeAuto: true });
    expect(p.entries[0]).toMatchObject({ tier: 'AUTO', autoBasis: 'size', reasonCode: 'AUTO_SIZE', basis: 'size', kind: 'replace' });
    expect(p.entries[0]!.candidates[0]).toMatchObject({ productId: 'p', fits: true });
    expect(res.kind === 'proposal' && res.params).toMatchObject({ sizeAuto: { maxDeltaM: 0.03, maxRel: 0.05, rank2Margin: SIZE_AUTO_RANK2_MARGIN, minCategory: 1 } });
    expect(res.kind === 'proposal' && res.counts).toMatchObject({ auto: 1, autoSize: 1, choose: 0 });
  });
  // M9-7a S5 (matcher p1b.4): only a FRONT-LESS product is scored turned 90 degrees (the editor turns it too). This test was a chair; a chair has a front the
  // editor keeps, so it is a coffee table now, and the chair case below pins the new rule.
  it('a rotated front-less scan (width and depth swapped against the product) is judged in the orientation the score chose', async () => {
    const { p } = await run([obj('t1', 'tables.coffee', 1.2, 0.45, 0.6)], [prod('p', 'sehpa', 0.6, 0.45, 1.2)], { sizeAuto: true });
    expect(p.entries[0]).toMatchObject({ tier: 'AUTO', autoBasis: 'size' });
    expect(p.entries[0]!.candidates[0]!.sizeDeltaCm).toEqual({ w: 0, d: 0, h: 0 });
  });
  it('S5: a fronted scan is scored the way it is placed: a chair that would fit only turned sideways is not AUTO and its delta is the direct one', async () => {
    const { p } = await run([obj('c1', 'seating.chair', 0.7, 0.9, 0.5)], [prod('p', 'sandalye', 0.5, 0.9, 0.7)], { sizeAuto: true });
    expect(p.entries[0]!.tier).not.toBe('AUTO');
    expect(p.entries[0]!.candidates[0]!.sizeDeltaCm).toEqual({ w: -20, d: 20, h: 0 });
    expect(p.entries[0]!.candidates[0]!.fits).toBe(false);
  });
  it('a group of identical chairs: every member is AUTO together', async () => {
    const { p } = await run([chair, obj('c2', 'seating.chair', 0.5, 0.9, 0.5)], [prod('p', 'sandalye', 0.5, 0.9, 0.5)], { sizeAuto: true });
    expect(p.entries.map((e) => e.tier)).toEqual(['AUTO', 'AUTO']);
  });
  it('more than 3 cm off on one axis, or more than 5 %: CHOOSE (the product still fits within the editor tolerance)', async () => {
    const off = await run([chair], [prod('p', 'sandalye', 0.54, 0.9, 0.5)], { sizeAuto: true }); // 4 cm
    expect(off.p.entries[0]).toMatchObject({ tier: 'CHOOSE' });
    expect(off.p.entries[0]!.candidates[0]!.fits).toBe(true);
    const small = await run([obj('c1', 'seating.chair', 0.4, 0.9, 0.4)], [prod('p', 'sandalye', 0.425, 0.9, 0.4)], { sizeAuto: true }); // 2.5 cm of 40 cm
    expect(small.p.entries[0]!.tier).toBe('CHOOSE');
  });
  it('an ambiguous rank 2 (a second product as good) keeps CHOOSE; a clearly worse one does not', async () => {
    const twin = await run([chair], [prod('a', 'sandalye', 0.5, 0.9, 0.5), prod('b', 'sandalye', 0.5, 0.9, 0.5)], { sizeAuto: true });
    expect(twin.p.entries[0]!.tier).toBe('CHOOSE');
    const clear = await run([chair], [prod('a', 'sandalye', 0.5, 0.9, 0.5), prod('b', 'sandalye', 0.65, 0.9, 0.65)], { sizeAuto: true });
    expect(clear.p.entries[0]!.tier).toBe('AUTO');
  });
  it('only the exact category class: a sibling class of the same root (compat 0.9) is never AUTO, however exact', async () => {
    const armchair = obj('a1', 'seating.armchair', 0.8, 0.9, 0.8);
    expect((await run([armchair], [prod('b', 'berjer', 0.8, 0.9, 0.8)], { sizeAuto: true })).p.entries[0]!.tier).toBe('AUTO'); // berjer is compat 1 for an armchair
    const sibling = await run([armchair], [prod('s', 'armut-koltuk', 0.8, 0.9, 0.8)], { sizeAuto: true }); // compat 0.9
    expect(sibling.p.entries[0]!.tier).not.toBe('AUTO');
  });
  it('a product whose size was taken from its GLB (declared size disagreed) is never AUTO', async () => {
    const { p } = await run([chair], [prod('p', 'sandalye', 0.5, 0.9, 0.5, { dimsFromGlb: true })], { sizeAuto: true });
    expect(p.entries[0]).toMatchObject({ tier: 'CHOOSE' });
  });
  it('never AUTO for approximate (does not fit), generic, keep, match-only keys, plausibility conflicts or questions', async () => {
    expect((await run([chair], [prod('big', 'sandalye', 0.62, 0.9, 0.62)], { sizeAuto: true })).p.entries[0]).toMatchObject({ tier: 'CHOOSE', approximate: true });
    expect((await run([chair], [], { sizeAuto: true })).p.entries[0]!.tier).not.toBe('AUTO');
    const decor = await run([obj('d1', 'decor.plant', 0.4, 1.0, 0.4)], [prod('v', 'bitki', 0.4, 1.0, 0.4)], { sizeAuto: true }); // decor.* is match-only: CHOOSE at most
    expect(decor.p.entries[0]!.tier).toBe('CHOOSE'); // (a candidate exists: the entry is not vacuously KEEP)
    // R1: a hood box alone is a question; with an AC beside it the AC entry sits in a (decided) conflict: exact size, still not AUTO
    const hood = obj('hood', 'appliances.range_hood', 0.98, 0.52, 0.2, { source: 'DETECTOR', position: { x: 5.5, y: 2.1, z: 4 } });
    const ac = obj('ac', 'climate.air_conditioner', 0.9, 0.3, 0.2, { source: 'DETECTOR', position: { x: 5.4, y: 2.2, z: 4 } });
    const cat = [prod('hood-p', 'davlumbaz', 0.98, 0.52, 0.2), prod('klima-p', 'klima', 0.9, 0.3, 0.2)];
    const alone = await run([hood], cat, { sizeAuto: true });
    expect(alone.p.entries.find((e) => e.capturedId === 'hood')).toMatchObject({ kind: 'question', tier: 'KEEP' });
    const both = await run([hood, ac], cat, { sizeAuto: true });
    expect(both.p.entries.find((e) => e.capturedId === 'ac')!.conflict).toBeDefined();
    expect(both.p.entries.every((e) => e.tier !== 'AUTO')).toBe(true);
  });
  it('a merged curtain run is never AUTO (leader or member)', async () => {
    const curtain = (id: string, x: number) => obj(id, 'textiles.curtain', 1, 2.4, 0.1, { position: { x, y: 1.2, z: 0.1 } });
    const { p } = await run([curtain('k1', 1), curtain('k2', 2)], [prod('cur', 'perde', 2, 2.4, 0.1, { anchor: 'WALL' })], { sizeAuto: true });
    const merged = p.entries.filter((e) => e.mergedInto || e.place);
    expect(merged.length).toBeGreaterThan(0); // the run really merged
    expect(merged.every((e) => e.tier !== 'AUTO')).toBe(true);
  });
  it('an approved PHOTO table for the family takes precedence for that account (its threshold decides, the size rule does not); another account and other families still get the size rule', async () => {
    const products = [prod('p', 'sandalye', 0.5, 0.9, 0.5)];
    const calibrated = await run([chair], products, { sizeAuto: true, auto: table({ seating: 0.995 }) }); // a size basis entry is never photo-AUTO, and the family is calibrated
    expect(calibrated.p.entries[0]!.tier).toBe('CHOOSE');
    const other = await run([chair], products, { sizeAuto: true, auto: table({ seating: 0.995 }, ['99999999-9999-4999-8999-999999999999']) });
    expect(other.p.entries[0]).toMatchObject({ tier: 'AUTO', autoBasis: 'size' });
    const otherFamily = await run([chair], products, { sizeAuto: true, auto: table({ tables: 0.7 }) });
    expect(otherFamily.p.entries[0]).toMatchObject({ tier: 'AUTO', autoBasis: 'size' });
  });
  it('the family of the photo rule is read from the normalised capture key (a raw category the document stores differently still resolves)', async () => {
    // `toCaptureKey` normalises a stored category to its capture key; the calibration page derives the family from the same key
    const raw = obj('c1', 'chair', 0.5, 0.9, 0.5);
    const { p } = await run([raw], [prod('p', 'sandalye', 0.5, 0.9, 0.5)], { sizeAuto: true, auto: table({ seating: 0.995 }) });
    expect(p.entries[0]!.tier).toBe('CHOOSE'); // 'chair' -> seating.chair: the seating table is found and keeps the size rule off
  });
  describe('ROOM_MATCH_SIZE_AUTO_AMBIGUOUS (owner decision 2026-11-15)', () => {
    const on = { sizeAuto: true, sizeAutoAmbiguous: true } as const;
    const twins = [prod('a', 'sandalye', 0.5, 0.9, 0.5), prod('b', 'sandalye', 0.5, 0.9, 0.5), prod('c', 'sandalye', 0.5, 0.9, 0.5)];
    it('off (default): several products of the exact size keep CHOOSE even with ROOM_MATCH_SIZE_AUTO on, and nothing about the flag is recorded', async () => {
      const { res, p } = await run([chair], twins, { sizeAuto: true });
      expect(p.entries[0]).toMatchObject({ tier: 'CHOOSE' });
      expect(p.entries[0]!.autoAmbiguous).toBeUndefined();
      expect(res.kind === 'proposal' && res.params.sizeAuto).not.toHaveProperty('ambiguous');
      expect(res.kind === 'proposal' && res.counts).toMatchObject({ autoSizeAmbiguous: 0 });
    });
    it('without ROOM_MATCH_SIZE_AUTO the flag alone does nothing', async () => {
      const { res, p } = await run([chair], twins, { sizeAutoAmbiguous: true });
      expect(p.entries[0]).toMatchObject({ tier: 'CHOOSE' });
      expect(res.kind === 'proposal' && res.params).not.toHaveProperty('sizeAuto');
    });
    it('on: the best of several same-size products is AUTO, marked autoBasis size + autoAmbiguous, in the params and the counts', async () => {
      const { res, p } = await run([chair], twins, on);
      expect(p.entries[0]).toMatchObject({ tier: 'AUTO', autoBasis: 'size', autoAmbiguous: true, reasonCode: 'AUTO_SIZE', reasonTr: 'Ölçüye göre yerleştirildi · aynı ölçüde başka ürünler de var' });
      expect(p.entries[0]!.candidates.map((c) => c.productId)).toEqual(['a', 'b', 'c']); // equal score, equal size error: product id
      expect(res.kind === 'proposal' && res.params).toMatchObject({ sizeAuto: { ambiguous: true } });
      expect(res.kind === 'proposal' && res.counts).toMatchObject({ auto: 1, autoSize: 1, autoSizeAmbiguous: 1 });
    });
    it('on: an entry that would have passed the margin anyway is AUTO without autoAmbiguous', async () => {
      const { res, p } = await run([chair], [prod('a', 'sandalye', 0.5, 0.9, 0.5), prod('far', 'sandalye', 0.65, 0.9, 0.65)], on);
      expect(p.entries[0]).toMatchObject({ tier: 'AUTO', autoBasis: 'size', reasonTr: 'Ölçüye göre yerleştirildi' });
      expect(p.entries[0]!.autoAmbiguous).toBeUndefined();
      expect(res.kind === 'proposal' && res.counts).toMatchObject({ autoSize: 1, autoSizeAmbiguous: 0 });
    });
    it('on: every other condition stays (off by 4 cm, GLB-sized, sibling class, approximate, match-only, merged curtain run)', async () => {
      expect((await run([chair], [prod('p', 'sandalye', 0.54, 0.9, 0.5), prod('q', 'sandalye', 0.54, 0.9, 0.5)], on)).p.entries[0]!.tier).toBe('CHOOSE');
      expect((await run([chair], [prod('p', 'sandalye', 0.5, 0.9, 0.5, { dimsFromGlb: true }), prod('q', 'sandalye', 0.5, 0.9, 0.5)], on)).p.entries[0]!.tier).toBe('CHOOSE'); // top is GLB-sized: 'p' sorts first
      expect((await run([obj('a1', 'seating.armchair', 0.8, 0.9, 0.8)], [prod('s', 'armut-koltuk', 0.8, 0.9, 0.8), prod('t', 'armut-koltuk', 0.8, 0.9, 0.8)], on)).p.entries[0]!.tier).not.toBe('AUTO');
      expect((await run([chair], [prod('big', 'sandalye', 0.62, 0.9, 0.62), prod('big2', 'sandalye', 0.62, 0.9, 0.62)], on)).p.entries[0]).toMatchObject({ tier: 'CHOOSE', approximate: true });
      expect((await run([obj('d1', 'decor.plant', 0.4, 1.0, 0.4)], [prod('v', 'bitki', 0.4, 1.0, 0.4), prod('w', 'bitki', 0.4, 1.0, 0.4)], on)).p.entries[0]!.tier).toBe('CHOOSE');
      const curtain = (id: string, x: number) => obj(id, 'textiles.curtain', 1, 2.4, 0.1, { position: { x, y: 1.2, z: 0.1 } });
      const merged = (await run([curtain('k1', 1), curtain('k2', 2)], [prod('cur', 'perde', 2, 2.4, 0.1, { anchor: 'WALL' }), prod('cur2', 'perde', 2, 2.4, 0.1, { anchor: 'WALL' })], on)).p.entries.filter((e) => e.mergedInto || e.place);
      expect(merged.length).toBeGreaterThan(0);
      expect(merged.every((e) => e.tier !== 'AUTO')).toBe(true);
    });
    it('on: an R1 conflict entry is still not AUTO', async () => {
      const hood = obj('hood', 'appliances.range_hood', 0.98, 0.52, 0.2, { source: 'DETECTOR', position: { x: 5.5, y: 2.1, z: 4 } });
      const ac = obj('ac', 'climate.air_conditioner', 0.9, 0.3, 0.2, { source: 'DETECTOR', position: { x: 5.4, y: 2.2, z: 4 } });
      const cat = [prod('hood-p', 'davlumbaz', 0.98, 0.52, 0.2), prod('hood-q', 'davlumbaz', 0.98, 0.52, 0.2), prod('klima-p', 'klima', 0.9, 0.3, 0.2), prod('klima-q', 'klima', 0.9, 0.3, 0.2)];
      expect((await run([hood, ac], cat, on)).p.entries.every((e) => e.tier !== 'AUTO')).toBe(true);
    });
    it('on: a group of identical chairs gets the same product for every member, all AUTO and ambiguous', async () => {
      const four = [1, 2, 3, 4].map((i) => obj(`c${i}`, 'seating.chair', 0.5, 0.9, 0.5));
      const { p, res } = await run(four, twins, on);
      expect(p.entries.map((e) => e.tier)).toEqual(['AUTO', 'AUTO', 'AUTO', 'AUTO']);
      expect(new Set(p.entries.map((e) => e.groupId)).size).toBe(1);
      expect(new Set(p.entries.map((e) => e.candidates[0]!.productId))).toEqual(new Set(['a']));
      expect(p.entries.every((e) => e.autoAmbiguous === true)).toBe(true);
      expect(res.kind === 'proposal' && res.counts).toMatchObject({ autoSize: 4, autoSizeAmbiguous: 4 });
    });
    it('tie-break: equal scores are ordered by colour distance (a product with a colour matching the scanned object beats an unknown one), then size error, then product id', async () => {
      const grey = obj('c1', 'seating.chair', 0.5, 0.9, 0.5, { colorHex: '#808080' });
      const lab = safeHexToLab('#808080')!;
      // 'a' has no colour (score renormalised to 1.0), 'b' matches the object exactly (also 1.0): same score, product id alone would pick 'a'
      const products = [prod('a', 'sandalye', 0.5, 0.9, 0.5), prod('b', 'sandalye', 0.5, 0.9, 0.5)];
      const withTie = await run([grey], products, on, new Map([['b', lab]]));
      expect(withTie.p.entries[0]!.candidates.map((c) => [c.productId, c.score])).toEqual([['b', 1], ['a', 1]]);
      expect(withTie.p.entries[0]).toMatchObject({ tier: 'AUTO', autoAmbiguous: true });
      // without the flag the order of before: size error, then product id
      const before = await run([grey], products, { sizeAuto: true }, new Map([['b', lab]]));
      expect(before.p.entries[0]!.candidates.map((c) => c.productId)).toEqual(['a', 'b']);
      // no colour on the scanned object: size error, then product id (deterministic, never input order)
      const noColour = await run([chair], [prod('z', 'sandalye', 0.5, 0.9, 0.5), prod('m', 'sandalye', 0.5, 0.9, 0.5)], on, new Map([['z', lab]]));
      expect(noColour.p.entries[0]!.candidates.map((c) => c.productId)).toEqual(['m', 'z']);
    });
  });
  describe('ROOM_MATCH_SIZE_AUTO_MODE=fits (owner decision 2026-11-15, second)', () => {
    const fits = { sizeAuto: true, sizeAutoAmbiguous: true, sizeAutoFits: true } as const;
    it('a product 8 cm bigger that still fits is AUTO, autoLoose, with the difference in the reason, params and counts; an exact one is AUTO without autoLoose', async () => {
      const loose = await run([chair], [prod('p', 'sandalye', 0.58, 0.9, 0.5)], fits);
      expect(loose.p.entries[0]).toMatchObject({ tier: 'AUTO', autoBasis: 'size', autoLoose: true, reasonCode: 'AUTO_SIZE', basis: 'size' });
      expect(loose.p.entries[0]!.reasonTr).toBe('Ölçüsü yakın bir ürün yerleştirildi (fark: 8 cm)');
      expect(loose.p.entries[0]!.candidates[0]!.fits).toBe(true);
      expect(loose.res.kind === 'proposal' && loose.res.params).toMatchObject({ sizeAuto: { fits: true, ambiguous: true } });
      expect(loose.res.kind === 'proposal' && loose.res.counts).toMatchObject({ autoSize: 1, autoSizeLoose: 1, autoSizeAmbiguous: 0 });
      const exact = await run([chair], [prod('p', 'sandalye', 0.5, 0.9, 0.5)], fits);
      expect(exact.p.entries[0]).toMatchObject({ tier: 'AUTO', autoBasis: 'size', reasonTr: 'Ölçüye göre yerleştirildi' });
      expect(exact.p.entries[0]!.autoLoose).toBeUndefined();
    });
    it('exact (3 cm, 5 %) mode still leaves the same 8 cm product as CHOOSE: the old modes are unchanged', async () => {
      expect((await run([chair], [prod('p', 'sandalye', 0.58, 0.9, 0.5)], { sizeAuto: true, sizeAutoAmbiguous: true })).p.entries[0]!.tier).toBe('CHOOSE');
    });
    it('no rank-2 margin: twins are AUTO and autoAmbiguous; the order is colour, size error, id', async () => {
      const { p } = await run([chair], [prod('b', 'sandalye', 0.5, 0.9, 0.5), prod('a', 'sandalye', 0.5, 0.9, 0.5)], fits);
      expect(p.entries[0]).toMatchObject({ tier: 'AUTO', autoAmbiguous: true });
      expect(p.entries[0]!.candidates.map((c) => c.productId)).toEqual(['a', 'b']);
    });
    it('never AUTO: approximate (does not fit), GLB-sized, sibling class, match-only, merged curtain run, R1 conflict, no candidate', async () => {
      expect((await run([chair], [prod('big', 'sandalye', 0.62, 0.9, 0.62)], fits)).p.entries[0]).toMatchObject({ tier: 'CHOOSE', approximate: true });
      expect((await run([chair], [prod('p', 'sandalye', 0.5, 0.9, 0.5, { dimsFromGlb: true })], fits)).p.entries[0]!.tier).toBe('CHOOSE');
      expect((await run([obj('a1', 'seating.armchair', 0.8, 0.9, 0.8)], [prod('s', 'armut-koltuk', 0.8, 0.9, 0.8)], fits)).p.entries[0]!.tier).not.toBe('AUTO');
      expect((await run([obj('d1', 'decor.plant', 0.4, 1.0, 0.4)], [prod('v', 'bitki', 0.4, 1.0, 0.4)], fits)).p.entries[0]!.tier).toBe('CHOOSE');
      expect((await run([chair], [], fits)).p.entries[0]!.tier).not.toBe('AUTO');
      const curtain = (id: string, x: number) => obj(id, 'textiles.curtain', 1, 2.4, 0.1, { position: { x, y: 1.2, z: 0.1 } });
      const merged = (await run([curtain('k1', 1), curtain('k2', 2)], [prod('cur', 'perde', 2, 2.4, 0.1, { anchor: 'WALL' })], fits)).p.entries.filter((e) => e.mergedInto || e.place);
      expect(merged.length).toBeGreaterThan(0);
      expect(merged.every((e) => e.tier !== 'AUTO')).toBe(true);
      const hood = obj('hood', 'appliances.range_hood', 0.98, 0.52, 0.2, { source: 'DETECTOR', position: { x: 5.5, y: 2.1, z: 4 } });
      const ac = obj('ac', 'climate.air_conditioner', 0.9, 0.3, 0.2, { source: 'DETECTOR', position: { x: 5.4, y: 2.2, z: 4 } });
      const cat = [prod('hood-p', 'davlumbaz', 0.98, 0.52, 0.2), prod('klima-p', 'klima', 0.9, 0.3, 0.2)];
      expect((await run([hood, ac], cat, fits)).p.entries.every((e) => e.tier !== 'AUTO')).toBe(true);
      expect((await run([hood], cat, fits)).p.entries.find((e) => e.capturedId === 'hood')).toMatchObject({ kind: 'question', tier: 'KEEP' });
    });
    it('a group of identical chairs: the same loose product for every member', async () => {
      const four = [1, 2, 3, 4].map((i) => obj(`c${i}`, 'seating.chair', 0.5, 0.9, 0.5));
      const { p, res } = await run(four, [prod('a', 'sandalye', 0.56, 0.9, 0.5)], fits);
      expect(p.entries.every((e) => e.tier === 'AUTO' && e.autoLoose === true && e.candidates[0]!.productId === 'a')).toBe(true);
      expect(res.kind === 'proposal' && res.counts).toMatchObject({ autoSize: 4, autoSizeLoose: 4 });
    });
  });
});
