import { describe, expect, it } from 'vitest';
import { curtainRuns, runPlace, type RunBox } from './curtains.js';
import { groupItems, link, sizeSimilar, type GItem } from './group.js';
import { compatFor, curtainOverDoor, kitchenCandidates, nestedInRoomPlanBox, objectsFromRoom, plausibilityRules, type MatchObject } from './objects.js';
import { buildPlan } from './plan.js';
import { appearanceSims, Gallery, mapCos, rankGroup, sizeEval, widthEval, type Product } from './score.js';

const obj = (o: Partial<MatchObject> & { id: string; category: string }): MatchObject => ({
  source: 'ROOMPLAN', w: 1, h: 1, d: 1, colorHex: null, x: 0, y: 0, z: 0, rotationY: 0, replaceable: true, skipReason: null, wallType: false, ...o,
});
const unit = (...xs: number[]) => Float32Array.from(xs);

describe('group (C)', () => {
  const chair = (id: string, extra: Partial<GItem> = {}): GItem => ({ id, category: 'seating.chair', dims: [0.5, 0.9, 0.5], ...extra });

  it('uses a 10 % size tolerance with a 4 cm floor and allows the w/d swap', () => {
    expect(sizeSimilar([0.5, 0.9, 0.6], [0.54, 0.9, 0.6])).toBe(true);
    expect(sizeSimilar([0.5, 0.9, 0.6], [0.6, 0.9, 0.5])).toBe(true);
    expect(sizeSimilar([0.5, 0.9, 0.6], [0.7, 0.9, 0.6])).toBe(false);
    expect(sizeSimilar([0.02, 0.9, 0.5], [0.05, 0.9, 0.5])).toBe(true); // 3 cm is inside the 4 cm floor
  });

  it('links on category, size, colour and photo cosine (tau 0.80); a missing photo links by size only', () => {
    expect(link(chair('a'), { ...chair('b'), category: 'seating.sofa' }).why).toBe('category');
    expect(link(chair('a', { colorHex: '#ffffff' }), chair('b', { colorHex: '#000000' })).why).toBe('colour');
    expect(link(chair('a'), chair('b')).why).toBe('size-only');
    const a = chair('a', { vec: unit(1, 0) });
    expect(link(a, chair('b', { vec: unit(0.9, Math.sqrt(1 - 0.81)) })).ok).toBe(true);
    expect(link(a, chair('b', { vec: unit(0.5, Math.sqrt(0.75)) }))).toMatchObject({ ok: false, why: 'embedding' });
  });

  it('is complete-linkage: a chain a-b-c does not merge when a and c differ', () => {
    const items = [chair('a', { vec: unit(1, 0) }), chair('b', { vec: unit(0.85, Math.sqrt(1 - 0.7225)) }), chair('c', { vec: unit(0.6, 0.8) })];
    const groups = groupItems(items);
    expect(groups.map((g) => g.members)).not.toContainEqual(['a', 'b', 'c']);
    expect(groups.flatMap((g) => g.members).sort()).toEqual(['a', 'b', 'c']);
  });

  it('is deterministic and numbers the groups G01..', () => {
    const items = ['z', 'y', 'x'].map((id) => chair(id));
    expect(groupItems(items)).toEqual(groupItems([...items].reverse()));
    expect(groupItems(items)[0]).toMatchObject({ id: 'G01', members: ['x', 'y', 'z'], basis: 'size-only', inherited: [] });
  });

  it('lists a member without a photo as inherited when another has one', () => {
    const g = groupItems([chair('a', { vec: unit(1, 0) }), chair('b')]);
    expect(g[0]).toMatchObject({ members: ['a', 'b'], inherited: ['b'], basis: 'size-only' });
  });
});

describe('boundaries of the ported constants', () => {
  it('size tolerance is 10 % of the larger axis (1.10 links, 1.13 does not)', () => {
    expect(sizeSimilar([1, 1, 1], [1.1, 1, 1])).toBe(true);
    expect(sizeSimilar([1, 1, 1], [1.13, 1, 1])).toBe(false);
  });
  it('the photo cosine bar is 0.80', () => {
    const a: GItem = { id: 'a', category: 'seating.chair', dims: [0.5, 0.9, 0.5], vec: unit(1, 0) };
    const at = (c: number): GItem => ({ ...a, id: 'b', vec: unit(c, Math.sqrt(1 - c * c)) });
    expect(link(a, at(0.8001)).ok).toBe(true);
    expect(link(a, at(0.7999)).ok).toBe(false);
  });
  it('two colours link up to dE2000 25', () => {
    const near = link({ id: 'a', category: 'x', dims: [1, 1, 1], colorHex: '#808080' }, { id: 'b', category: 'x', dims: [1, 1, 1], colorHex: '#8c8c80' });
    const far = link({ id: 'a', category: 'x', dims: [1, 1, 1], colorHex: '#808080' }, { id: 'b', category: 'x', dims: [1, 1, 1], colorHex: '#ff8080' });
    expect(near.ok).toBe(true);
    expect(far).toMatchObject({ ok: false, why: 'colour' });
  });
  it('the scale grid has 31 steps of 0.01 within +-15 %', () => {
    expect(sizeEval([[1, 1, 1]], [1.115, 1.115, 1.115]).scale).toBeCloseTo(0.9, 6);
    expect(sizeEval([[1, 1, 1]], [2, 2, 2]).scale).toBeCloseTo(0.85, 6);
  });
  it('a height off by more than 25 % is flagged (raw mode: against the product as placed)', () => {
    const p: Product = { productId: 'p', slug: 'sandalye', familyId: null, dims: [0.5, 1.0, 0.5], anchor: 'FLOOR', boundsOk: true };
    const rank = (h: number) => rankGroup({ category: 'seating.chair', memberDims: [[0.5, h, 0.5]], compat: { sandalye: 1 }, wallType: false, hasMemberPhoto: false, colourLab: null }, [p], { productColours: new Map(), appSims: {} }).top[0]!.components.heightOff;
    expect(rank(1.2)).toBe(false);
    expect(rank(1.3)).toBe(true);
  });
});

describe('score (B)', () => {
  it('scores the size components like the reference', () => {
    const ev = sizeEval([[0.5, 0.9, 0.5]], [0.5, 0.9, 0.5]);
    expect(ev).toMatchObject({ rawScore: 1, scaledScore: 1, scale: 1, fitsRaw: true });
    const off = sizeEval([[0.5, 0.9, 0.5]], [0.6, 0.9, 0.5]); // 10 cm wider
    expect(off.rawScore).toBeCloseTo(1 - ((0.1 / 0.6 + 0 + 0) / 2.6) / 0.5, 6);
    const big = sizeEval([[0.5, 0.9, 0.5]], [0.55, 0.99, 0.55]); // uniformly 10 % larger: the scale absorbs it
    expect(big.scaledScore).toBeCloseTo(1, 2);
    expect(big.rawScore).toBeLessThan(0.9);
    expect(big.scale).toBeCloseTo(0.91, 2);
  });

  it('swaps width and depth only when allowed (not for wall things)', () => {
    expect(sizeEval([[0.5, 1, 0.9]], [0.9, 1, 0.5]).swappedRaw).toBe(true);
    expect(sizeEval([[0.5, 1, 0.9]], [0.9, 1, 0.5], false).fitsRaw).toBe(false);
  });

  it('compares a curtain by width only and always fits', () => {
    const ev = widthEval([[1.4, 1.0, 0.1]], [1.41, 2.5, 0.107]);
    expect(ev.fitsRaw).toBe(true);
    expect(ev.rawScore).toBeGreaterThan(0.98);
  });

  it('maps cosines through the model range', () => {
    expect(mapCos('siglip2', 0.45)).toBe(0);
    expect(mapCos('siglip2', 0.8)).toBe(1);
    expect(mapCos('siglip2', 0.625)).toBeCloseTo(0.5, 6);
    expect(() => mapCos('nope', 0.5)).toThrow();
  });

  const products: Product[] = [
    { productId: 'p1', slug: 'sandalye', familyId: null, dims: [0.5, 0.9, 0.5], anchor: 'FLOOR', boundsOk: true },
    { productId: 'p2', slug: 'sandalye', familyId: null, dims: [0.9, 0.9, 0.9], anchor: 'FLOOR', boundsOk: true },
    { productId: 'p3', slug: 'sandalye', familyId: null, dims: [0.5, 0.9, 0.5], anchor: 'FLOOR', boundsOk: false },
    { productId: 'p4', slug: 'tablo', familyId: null, dims: [0.5, 0.9, 0.5], anchor: 'WALL', boundsOk: true },
  ];
  const ctx = { category: 'seating.chair', memberDims: [[0.5, 0.9, 0.5]] as const, compat: { sandalye: 1 }, wallType: false, hasMemberPhoto: false, colourLab: null };

  it('ranks by score, excludes incompatible and bounds-disagreeing products, and uses the no-photo weights without photos', () => {
    const { top, stats } = rankGroup(ctx, products, { productColours: new Map(), appSims: {} });
    expect(top.map((c) => c.productId)).toEqual(['p1', 'p2']);
    expect(stats).toMatchObject({ weights: 'no-photo', excluded: { noCompat: 1, bounds: 1 } });
    expect(top[0]!.score).toBe(1);
  });

  it('hides the lower-ranked members of a family', () => {
    const fam = products.map((p) => ({ ...p, familyId: 'f' }));
    expect(rankGroup(ctx, fam, { productColours: new Map(), appSims: {} }).top.map((c) => c.productId)).toEqual(['p1']);
  });

  it('scores appearance from the best catalogue photo per product and gives a product without a vector 0 on look', () => {
    const gal = Gallery.fromRows([
      { productId: 'p1', imageId: 'i1', sortOrder: 0, vec: unit(1, 0) },
      { productId: 'p1', imageId: 'i2', sortOrder: 1, vec: unit(0, 1) },
      { productId: 'p2', imageId: 'i3', sortOrder: 0, vec: unit(0, 1) },
    ]);
    const sims = appearanceSims({ siglip2: gal }, [{ siglip2: unit(1, 0) }]);
    expect(sims.siglip2!.get('p1')).toEqual([1, 'i1']);
    const { top, stats } = rankGroup({ ...ctx, hasMemberPhoto: true }, products, { productColours: new Map(), appSims: sims });
    expect(stats.weights).toBe('photo');
    expect(top[0]).toMatchObject({ productId: 'p1', imageId: 'i1' });
    expect(top[0]!.components.appearance).toBe(1);
  });

  it('missingVector "size-only": a product without a vector is scored without appearance and flagged, instead of scoring 0 on look (the reference)', () => {
    const gal = Gallery.fromRows([{ productId: 'p1', imageId: 'i1', sortOrder: 0, vec: unit(0, 1) }]); // p1 looks nothing like the object; p2 has no vector at all
    const sims = appearanceSims({ siglip2: gal }, [{ siglip2: unit(1, 0) }]);
    const two: Product[] = [products[0]!, { ...products[0]!, productId: 'p2' }];
    const photoCtx = { ...ctx, hasMemberPhoto: true };
    const zero = rankGroup(photoCtx, two, { productColours: new Map(), appSims: sims }).top;
    expect(zero.map((c) => c.productId)).toEqual(['p1', 'p2']); // both score 0 on look: a tie, ordered by id
    const sizeOnly = rankGroup(photoCtx, two, { productColours: new Map(), appSims: sims, missingVector: 'size-only' }).top;
    const p2 = sizeOnly.find((c) => c.productId === 'p2')!;
    expect(p2).toMatchObject({ scoredWithPhoto: false, score: 1 });
    expect(p2.components.appearance).toBeNull();
    expect(sizeOnly.find((c) => c.productId === 'p1')).toMatchObject({ scoredWithPhoto: true });
    expect(sizeOnly[0]!.productId).toBe('p2');
  });

  it('falls back to the no-photo weights when there is a photo but no catalogue gallery', () => {
    expect(rankGroup({ ...ctx, hasMemberPhoto: true }, products, { productColours: new Map(), appSims: {} }).stats.weights).toBe('no-photo');
  });

  it('raw mode ranks and gates on the scale-1 size, scaled mode on the best uniform scale', () => {
    const big = [{ productId: 'q', slug: 'sandalye', familyId: null, dims: [0.56, 0.9, 0.56] as const, anchor: 'FLOOR', boundsOk: true }];
    const raw = rankGroup(ctx, big, { productColours: new Map(), appSims: {}, rankBy: 'raw' }).top[0]!;
    const scaled = rankGroup(ctx, big, { productColours: new Map(), appSims: {}, rankBy: 'scaled' }).top[0]!;
    expect(scaled.score).toBeGreaterThan(raw.score);
    expect(raw.components.fitsRaw).toBe(true);
  });
});

describe('plan: decisions, tiers inputs', () => {
  const chairs = [obj({ id: 'c1', category: 'seating.chair', w: 0.5, h: 0.9, d: 0.5 }), obj({ id: 'c2', category: 'seating.chair', w: 0.5, h: 0.9, d: 0.5 })];
  const prods: Product[] = [{ productId: 'p1', slug: 'sandalye', familyId: null, dims: [0.5, 0.9, 0.5], anchor: 'FLOOR', boundsOk: true }];

  it('groups duplicates and needs 0.70 without a photo', async () => {
    const [g] = await buildPlan(chairs, { products: prods, productColours: new Map() });
    expect(g).toMatchObject({ memberIds: ['c1', 'c2'], decision: 'benzer', thresholdUsed: 0.7, scoredWithPhoto: false });
  });

  it('keeps the box with the nearest product marked approximate when the size does not fit', async () => {
    const wide = [{ ...prods[0]!, dims: [0.6, 0.9, 0.6] as const }];
    const [g] = await buildPlan(chairs, { products: wide, productColours: new Map() });
    expect(g!.decision).toBe('keep-box');
    expect(g!.approximate).toBe(true);
    expect(g!.candidates).toHaveLength(1);
    // far off in size: no approximate product at all (the floor), the box stays
    const [far] = await buildPlan(chairs, { products: [{ ...prods[0]!, dims: [0.9, 0.9, 0.9] as const }], productColours: new Map() });
    expect(far).toMatchObject({ decision: 'keep-box', approximate: false, candidates: [] });
  });

  it('does not rank a hidden structure and gives an unmapped category no candidates', async () => {
    const plan = await buildPlan([obj({ id: 's', category: 'structure.wall', replaceable: false }), obj({ id: 'u', category: 'electronics.projector' })], { products: prods, productColours: new Map() });
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ decision: 'keep-box', candidates: [] });
    expect(plan[0]!.reason).toContain('no compatible catalogue product');
  });

  it('yields between groups', async () => {
    let yields = 0;
    await buildPlan(chairs, { products: prods, productColours: new Map(), yieldFn: async () => { yields++; } });
    expect(yields).toBe(1);
  });

  it('gives a curtain group without a photo the family of the photographed one (nearest width), else keeps the box', async () => {
    const wallCurtain = (id: string, x: number, w: number) => obj({ id, category: 'textiles.curtain', w, h: 2.4, d: 0.1, x, wallType: true });
    const curtains = [wallCurtain('k1', 0, 1.4), wallCurtain('k2', 10, 2.0)];
    const cp: Product[] = [
      { productId: 'w140', slug: 'perde', familyId: 'fam', dims: [1.4, 2.5, 0.1], anchor: 'WALL', boundsOk: true },
      { productId: 'w200', slug: 'perde', familyId: 'fam', dims: [2.0, 2.5, 0.1], anchor: 'WALL', boundsOk: true },
    ];
    const gal = Gallery.fromRows([{ productId: 'w140', imageId: 'i', sortOrder: 0, vec: unit(1, 0) }, { productId: 'w200', imageId: 'j', sortOrder: 0, vec: unit(1, 0) }]);
    const plan = await buildPlan(curtains, {
      products: cp, productColours: new Map(), objVecs: new Map([['k1', unit(1, 0)]]),
      appearance: (ids) => appearanceSims({ siglip2: gal }, ids.filter((i) => i === 'k1').map(() => ({ siglip2: unit(1, 0) }))),
    });
    const bySize = Object.fromEntries(plan.map((g) => [g.memberIds[0], g]));
    expect(bySize.k1).toMatchObject({ decision: 'benzer', scoredWithPhoto: true });
    expect(bySize.k2).toMatchObject({ decision: 'benzer' });
    expect(bySize.k2!.reason).toContain('taken from photographed group');
    expect(bySize.k2!.candidates[0]!.productId).toBe('w200');
    const noPhoto = await buildPlan([curtains[1]!], { products: cp, productColours: new Map() });
    expect(noPhoto[0]).toMatchObject({ decision: 'keep-box', reason: expect.stringContaining('no photo') });
  });
});

describe('category compatibility', () => {
  it('uses the longest COMPAT prefix, else the match slug with catalogue children at 0.6', () => {
    expect(compatFor('seating.chair')).toMatchObject({ sandalye: 1, tabure: 0.4 });
    expect(compatFor('tables.side.small')).toMatchObject({ 'yan-sehpa': 1 });
    expect(compatFor('appliances.refrigerator')).toEqual({ buzdolabi: 1 });
    expect(compatFor('appliances.refrigerator', new Map([['buzdolabi', ['no-frost']]]))).toEqual({ buzdolabi: 1, 'no-frost': 0.6 });
    expect(compatFor('nothing.known')).toEqual({});
  });
});

describe('plausibility rules (R1 to R4) and kitchen flags', () => {
  // `position.y` of a captured object is the BOTTOM of its box (normalizeCapture: y = centre.y - height/2 - floorY).
  // Derived boxes of the owner's salon 5 hood regression (classes and numbers only): the "hood" is the wall AC, 2.35 m up (centre), the stove 6 m away.
  const hood = obj({ id: 'h', category: 'appliances.range_hood', source: 'DETECTOR', x: 3.76, y: 2.09, z: 6.16, w: 0.98, h: 0.52, d: 0.2 });
  const stove = obj({ id: 's', category: 'appliances.hob', x: -1.58, y: 0, z: 3.37, w: 0.6, h: 0.9, d: 0.6 });
  const oven = obj({ id: 'o', category: 'appliances.oven', x: -1.58, y: 0, z: 3.37, w: 0.6, h: 0.9, d: 0.6 });
  const ac = obj({ id: 'a', category: 'climate.air_conditioner', source: 'DETECTOR', x: 3.73, y: 2.19, z: 5.84, w: 0.9, h: 0.3, d: 0.2 });

  const term = (c: { evidence?: { term: string; value: number }[] }, name: string) => c.evidence?.find((e) => e.term === name)?.value;

  it('R1 is evidence-based: the salon 5 hood alone (6 m from the stove, 2.35 m up, shallow) is a question with NO preselected answer, never an automatic hood', () => {
    const [c] = plausibilityRules([hood, stove, oven], { ceilingHeight: 2.7 });
    expect(c).toMatchObject({ rule: 'R1', decision: 'question', chosen: null, default: null, members: ['h'] });
    expect(c!.alternatives).toEqual(['appliances.range_hood', 'climate.air_conditioner', 'none']);
    // cooktop +1; height, ceiling and depth are one fact (high shallow box on a wall): 1.5 capped to 1.0 together: favours the AC, below the margin of 3
    expect(c!.score).toBe(2);
    expect([term(c!, 'cooktop'), term(c!, 'height'), term(c!, 'ceiling'), term(c!, 'depth')]).toEqual([1, 0.3333, 0.3333, 0.3333]);
  });

  it('R1 decides "air conditioner" only when the evidence clearly favours it: a separate AC object beside it, or a crop that looks like air conditioners', () => {
    expect(plausibilityRules([hood, stove, oven, ac], { ceilingHeight: 2.7 })[0]).toMatchObject({ decision: 'decided', chosen: 'climate.air_conditioner', members: ['h', 'a'], score: 3 });
    const photo = (d: number) => plausibilityRules([hood, stove, oven], { ceilingHeight: 2.7, photoAcMinusHood: new Map([['h', d]]) })[0]!;
    expect(photo(0.1)).toMatchObject({ decision: 'decided', chosen: 'climate.air_conditioner', score: 3.5 }); // (0.1 - 0.02 dead band) / 0.05 = 1.6, clamped to 1.5
    expect(photo(0.075)).toMatchObject({ decision: 'decided' }); // +1.1: 3.1
    expect(photo(0.05)).toMatchObject({ decision: 'question', score: 2.6 });
    expect(photo(0.02)).toMatchObject({ decision: 'question', score: 2 }); // inside the dead band: no evidence at all
    expect(photo(-0.1)).toMatchObject({ decision: 'question', score: 0.5 }); // the crop looks like a hood: the evidence pulls back
  });

  it('R1 decides "hood" when wall cabinets flank it, a cooktop is near (but the window fails) and it is low and deep', () => {
    const cab = (id: string, x: number) => obj({ id, category: 'kitchen.wall_cabinet', x, y: 1.4, z: 0, w: 0.6, h: 0.7, d: 0.35 });
    const lowHood = obj({ id: 'dh', category: 'appliances.range_hood', x: 0, y: 1.35, z: 0, w: 0.6, h: 0.5, d: 0.45 });
    const hob = obj({ id: 'b', category: 'appliances.hob', x: 0, y: 0, z: 1.0, w: 0.6, h: 0.9, d: 0.6 }); // gap 0.45 m: just outside the 0.5 to 1.2 window
    const [c] = plausibilityRules([lowHood, hob, cab('l', -0.6), cab('r', 0.6)]);
    expect(c).toMatchObject({ rule: 'R1', decision: 'decided', chosen: 'appliances.range_hood', score: -3.5 });
    expect(term(c!, 'cabinets')).toBe(-1.5);
    expect(plausibilityRules([lowHood, hob, cab('l', -0.6)])[0]).toMatchObject({ decision: 'question' }); // one cabinet: -2.5, not enough
    const turned = (id: string, x: number) => ({ ...cab(id, x), rotationY: Math.PI / 2 }); // on a perpendicular wall: not flanking
    expect(plausibilityRules([lowHood, hob, turned('l', -0.6), turned('r', 0.6)])[0]).toMatchObject({ decision: 'question' });
    const tall = (id: string, x: number) => ({ ...cab(id, x), category: 'kitchen.tall_cabinet' });
    expect(term(plausibilityRules([lowHood, hob, tall('l', -0.6), tall('r', 0.6)])[0]!, 'cabinets')).toBeUndefined(); // wall cabinets only
    expect(plausibilityRules([{ ...lowHood, rotationY: Math.PI / 2 }, hob, { ...cab('l', 0), rotationY: Math.PI / 2, x: 0, z: -0.6 }, { ...cab('r', 0), rotationY: Math.PI / 2, x: 0, z: 0.6 }])[0]!.evidence!.map((e) => e.term)).toContain('cabinets'); // a rotated wall: the width axis turns with it
  });

  it('R1: the 0.5 to 1.2 m window is measured from the hob top to the hood bottom (bottoms, not centres)', () => {
    const hob = obj({ id: 'b', category: 'appliances.hob', x: 0, y: 0, z: 0, w: 0.6, h: 0.9, d: 0.6 }); // top at 0.9 m
    const hoodAt = (bottom: number) => obj({ id: 'h2', category: 'appliances.range_hood', x: 0, y: bottom, z: 0.1, w: 0.6, h: 0.5, d: 0.5 });
    for (const [bottom, flagged] of [[1.39, true], [1.41, false], [1.9, false], [2.09, false], [2.11, true]] as const) {
      expect(plausibilityRules([hoodAt(bottom), hob]).length, `hood bottom ${bottom}`).toBe(flagged ? 1 : 0);
    }
    expect(plausibilityRules([{ ...hoodAt(1.5), x: 1.6 }, hob])).toHaveLength(1); // beyond 1.5 m horizontally
  });

  it('R2: a chandelier and a ceiling fan on the same spot are one object read twice', () => {
    const ch = obj({ id: 'c', category: 'lighting.chandelier', x: 1, z: 1, w: 0.6, d: 0.6 });
    const fan = obj({ id: 'f', category: 'climate.ceiling_fan', x: 1.2, z: 1.1, w: 0.6, d: 0.6 });
    expect(plausibilityRules([ch, fan])).toEqual([expect.objectContaining({ rule: 'R2', default: 'lighting.chandelier', members: ['c', 'f'] })]);
    expect(plausibilityRules([ch, { ...fan, x: 4 }])).toEqual([]);
  });

  it('R3: a curtain box over an interior door is dropped, over a balcony double door it stays', () => {
    const room = {
      floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]] as Array<[number, number]>,
      openings: [{ id: 'd', wallIndex: 0, type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 1.0, swing: 'NONE' as const }],
    } as Parameters<typeof curtainOverDoor>[0];
    expect(curtainOverDoor(room, obj({ id: 'k', category: 'textiles.curtain', x: 1.45, z: 0.05, w: 0.9, d: 0.1 }))).toBe(true);
    expect(curtainOverDoor(room, obj({ id: 'k', category: 'textiles.curtain', x: 3.0, z: 0.05, w: 0.9, d: 0.1 }))).toBe(false);
    const wide = { ...room, openings: [{ ...room.openings[0]!, width: 1.8 }] } as typeof room;
    expect(curtainOverDoor(wide, obj({ id: 'k', category: 'textiles.curtain', x: 1.9, z: 0.05, w: 1.8, d: 0.1 }))).toBe(false);
  });

  it('R4: a detector box fully inside a RoomPlan box of another class is demoted', () => {
    const host = obj({ id: 'tv', category: 'storage.tv_unit', source: 'ROOMPLAN', x: 0, y: 0, z: 0, w: 1.6, h: 0.6, d: 0.5 });
    const inner = obj({ id: 'p', category: 'decor.plant', source: 'DETECTOR', x: 0.2, y: 0.1, z: 0, w: 0.3, h: 0.4, d: 0.3 });
    expect(nestedInRoomPlanBox(inner, [host, inner])).toBe('tv');
    expect(nestedInRoomPlanBox({ ...inner, y: 0.3 }, [host])).toBeNull(); // sticks out of the top (0.3 + 0.4 > 0.6 + 0.05)
    // a 0.4 m plant inside a tall bookcase (0 to 2.0 m) at 1.0 to 1.4 m is inside, at any height
    expect(nestedInRoomPlanBox({ ...inner, y: 1.0 }, [{ ...host, h: 2.0 }])).toBe('tv');
    expect(nestedInRoomPlanBox({ ...inner, x: 2 }, [host])).toBeNull();
    expect(nestedInRoomPlanBox({ ...inner, source: 'ROOMPLAN' }, [host])).toBeNull();
  });

  it('flags kitchen cabinets and storage boxes within 15 cm of a kitchen appliance', () => {
    const fridge = obj({ id: 'f', category: 'appliances.refrigerator', x: 0, z: 0, w: 0.7, d: 0.7 });
    const next = obj({ id: 'n', category: 'storage.cabinet', x: 0.8, z: 0, w: 0.8, d: 0.6 });
    const far = obj({ id: 'x', category: 'storage.cabinet', x: 5, z: 5 });
    const base = obj({ id: 'b', category: 'kitchen.base_cabinet', x: 9, z: 9 });
    const flags = kitchenCandidates([fridge, next, far, base]);
    expect([...flags.keys()].sort()).toEqual(['b', 'n']);
    expect(flags.get('n')!.adjacentTo).toEqual(['f']);
  });
});

describe('objectsFromRoom', () => {
  const base = { position: { x: 0, y: 0, z: 0 }, rotationY: 0, visible: true, userCorrected: false, width: 1, depth: 1, height: 1 };
  it('skips hidden objects, marks structure as not replaceable and caps at the largest by volume', () => {
    const room = { capturedObjects: [
      { ...base, id: 'a', category: 'seating.chair' },
      { ...base, id: 'b', category: 'seating.chair', visible: false },
      { ...base, id: 'c', category: 'structure.pillar' },
      { ...base, id: 'd', category: 'seating.sofa', width: 2 },
    ] } as unknown as Parameters<typeof objectsFromRoom>[0];
    const all = objectsFromRoom(room);
    expect(all.objects.map((o) => [o.id, o.replaceable])).toEqual([['a', true], ['d', true], ['c', false]]);
    const capped = objectsFromRoom(room, 1);
    expect(capped).toMatchObject({ capped: 1 });
    expect(capped.objects.map((o) => o.id)).toEqual(['d', 'c']); // the largest replaceable stays (the 2 m sofa); structure stays as context, sorted by category
    expect(objectsFromRoom(room, 1).objects).toEqual(capped.objects);
  });
  it('does not let large structure boxes take the slots of matchable furniture', () => {
    const base = { position: { x: 0, y: 0, z: 0 }, rotationY: 0, visible: true, userCorrected: false };
    const room = { capturedObjects: [
      ...Array.from({ length: 70 }, (_, i) => ({ ...base, id: `c${String(i).padStart(2, '0')}`, category: 'seating.chair', width: 0.5 + i * 0.001, depth: 0.5, height: 0.9 })),
      ...Array.from({ length: 10 }, (_, i) => ({ ...base, id: `w${i}`, category: 'structure.wall', width: 6, depth: 0.2, height: 2.6 })),
    ] } as unknown as Parameters<typeof objectsFromRoom>[0];
    const r = objectsFromRoom(room);
    expect(r.capped).toBe(6);
    expect(r.objects.filter((o) => o.replaceable)).toHaveLength(64);
    expect(r.objects.filter((o) => !o.replaceable)).toHaveLength(10);
  });
});

describe('curtain runs', () => {
  const box = (id: string, x: number, w = 0.6, rotationY = 0): RunBox => ({ id, x, z: 0, rotationY, w, h: 2.4, d: 0.1 });
  it('merges panels of one window and splits a chain wider than 2.8 m', () => {
    const runs = curtainRuns([box('a', 0), box('b', 0.9)]);
    expect(runs).toHaveLength(1);
    expect(runPlace(runs[0]!)).toEqual({ x: 0.45, z: 0, width: 1.5 });
    expect(curtainRuns([box('a', 0), box('b', 0.9), box('c', 1.8), box('d', 2.7), box('e', 3.6)])).toHaveLength(5);
  });
  it('does not merge a box facing the other way or another wall line', () => {
    expect(curtainRuns([box('a', 0), box('b', 0.9, 0.6, Math.PI)])).toHaveLength(2);
    expect(curtainRuns([box('a', 0), { ...box('b', 0.9), z: 0.5 }])).toHaveLength(2);
  });
});
