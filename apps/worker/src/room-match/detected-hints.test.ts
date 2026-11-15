import { MATCHER_VERSION } from '@keyif/jobs';
import { detectedPlacementHints } from '@keyif/scene-engine';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { CatalogueData, CatalogueReader } from './catalogue.js';
import { objectsFromRoom } from './core/objects.js';
import { buildPlan } from './core/plan.js';
import { DETECTOR_MASKED_FITS_AUTO } from './core/size-auto.js';
import { Gallery, type Product } from './core/score.js';
import { MATCH_LIMITS, runMatch, type MatchInput } from './engine.js';
import { buildProposal, type MatchProposal } from './proposal.js';

// M9-7b S1a-2: the detector hints in the matcher. Synthetic numeric fixtures only. Room 6 x 5 m, ceiling 2.6 m; wall 0 runs along +x at z = 0 and faces +z.
const noYield = async () => undefined;
const CEILING = 2.6;
const roomOf = (capturedObjects: unknown[], extra: Record<string, unknown> = {}) =>
  RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: CEILING, capturedObjects, ...extra });
type Room = ReturnType<typeof roomOf>;
const inputOf = (room: Room, extra: Partial<MatchInput> = {}): MatchInput => ({
  run: { id: 'r', roomId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222', pass: 'SIZE', docHash: 'dh', cropHash: 'none', matcherVersion: 'v' }, room, crops: [], limits: MATCH_LIMITS, ...extra,
});
const prod = (productId: string, slug: string, w: number, h: number, d: number): Product => ({ productId, slug, familyId: null, dims: [w, h, d], anchor: 'FLOOR', boundsOk: true });
const catalogue = (products: Product[]): CatalogueReader => {
  const data: CatalogueData = { products, childrenOf: new Map(), colours: new Map(), proxyTemplates: [], boundsMismatch: 0, version: 'v1' };
  return { async load() { return data; }, async gallery() { return Gallery.fromRows([]); } };
};
async function run(room: Room, products: Product[], extra: Partial<MatchInput> = {}) {
  const res = await runMatch(inputOf(room, extra), { crops: undefined, catalogue: catalogue(products), yieldFn: noYield });
  if (res.kind !== 'proposal') throw new Error('expected a proposal');
  return { res, p: res.proposal as MatchProposal };
}
const entry = (p: MatchProposal, id: string) => p.entries.find((e) => e.capturedId === id)!;

const det = (id: string, category: string, w: number, h: number, d: number, at: [number, number, number], extra: Record<string, unknown> = {}) =>
  ({ id, category, source: 'DETECTOR', width: w, height: h, depth: d, position: { x: at[0], y: at[1], z: at[2] }, rotationY: 0, visible: true, userCorrected: false, ...extra });
const plant = (id: string, x: number, z: number, extra: Record<string, unknown> = {}) => det(id, 'decor.plant', 0.5, 1, 0.5, [x, 0, z], { anchor: 'FLOOR', ...extra });
const ac = (id: string, w: number, h: number, along: number, extra: Record<string, unknown> = {}) => det(id, 'climate.air_conditioner', w, h, 0.25, [along, 2, 0.125], { anchor: 'WALL', ...extra });
const curtain = (id: string, w: number, along: number, extra: Record<string, unknown> = {}) => det(id, 'textiles.curtain', w, 2.4, 0.15, [along, 0, 0.075], { anchor: 'WALL', ...extra });
const opening = (id: string, type: 'WINDOW' | 'DOOR', offset: number, width: number) => ({ id, wallIndex: 0, type, width, height: type === 'DOOR' ? 2.1 : 1.2, sillHeight: type === 'DOOR' ? 0 : 0.9, offset, swing: 'NONE' });
const podium = { id: 'pod', x: 2, z: 1, width: 3, depth: 2, elevation: 0.35 };
const MODES = [{}, { sizeAuto: true }, { sizeAuto: true, sizeAutoAmbiguous: true }, { sizeAuto: true, sizeAutoAmbiguous: true, sizeAutoFits: true }] as const;

describe('matcher version', () => {
  it('is p1b.4 and records the hint version and the mask switch in the run params', async () => {
    expect(MATCHER_VERSION).toBe('p1b.4');
    expect(DETECTOR_MASKED_FITS_AUTO).toBe(true);
    const { res } = await run(roomOf([plant('p', 3, 2.5)]), [prod('v', 'bitki', 0.5, 1, 0.5)]);
    expect(res.params).toMatchObject({ detectedHintsVersion: 1, detectorMaskedFitsAuto: true });
  });
});

describe('rule 1: a floor box on a raised level', () => {
  const room = roomOf([plant('on', 3.5, 2), plant('off', 5.5, 4)], { raisedAreas: [podium] });
  const bitki = [prod('v', 'bitki', 0.5, 1, 0.5)];

  it('carries the level in the entry; the box on the room floor does not', async () => {
    const { p } = await run(room, bitki);
    expect(entry(p, 'on').level).toEqual({ levelId: 'pod', y: 0.35 });
    expect(entry(p, 'off').level).toBeUndefined();
  });

  it('is approximate ("Yaklaşık"), LOW_QUALITY, a group of its own, and never AUTO in any size-AUTO mode', async () => {
    for (const mode of MODES) {
      const { p } = await run(room, bitki, mode);
      expect(entry(p, 'on')).toMatchObject({ tier: 'CHOOSE', approximate: true, reasonCode: 'LOW_QUALITY' });
      expect(entry(p, 'on').reasonTr).toBe('Yaklaşık: kutu eksik görüldü · sekide');
      expect(entry(p, 'on').groupId).not.toBe(entry(p, 'off').groupId);
      expect(entry(p, 'on').tier).not.toBe('AUTO');
    }
  });

  it('the run counts say how many boxes are LOW', async () => {
    const { res } = await run(room, bitki);
    expect(res.counts).toMatchObject({ lowQuality: 1, hinted: 2, lowQualityShare: 0.5, levelEntries: 1, approximate: 1 });
  });
});

describe('LOW quality: no size re-rank, the group\'s own candidates', () => {
  it('a clamped air conditioner is offered the product that matches its measured height, not the smallest', async () => {
    const products = [prod('small', 'klima', 0.5, 0.35, 0.2), prod('mid', 'klima', 0.9, 0.3, 0.25)];
    const { p } = await run(roomOf([ac('a', 0.5, 0.3, 3)]), products);
    expect(entry(p, 'a')).toMatchObject({ tier: 'CHOOSE', approximate: true, reasonCode: 'LOW_QUALITY' });
    expect(entry(p, 'a').reasonTr).toBe('Yaklaşık: kutu eksik görüldü · ölçü sınırda');
    expect(entry(p, 'a').candidates[0]!.productId).toBe('mid');
    // sizeDeltaCm keeps all three axes.
    expect(entry(p, 'a').candidates[0]!.sizeDeltaCm).toEqual({ w: 40, d: 0, h: 0 });
  });

  it('a LOW box with no compatible product stays a box', async () => {
    const { p } = await run(roomOf([ac('a', 0.5, 0.3, 3)]), []);
    expect(entry(p, 'a')).toMatchObject({ tier: 'KEEP', candidates: [] });
    expect(entry(p, 'a').approximate).toBeUndefined();
  });

  it('never AUTO in any mode, even for an exact-size match', async () => {
    for (const mode of MODES) {
      const { p } = await run(roomOf([ac('a', 0.5, 0.3, 3)]), [prod('exact', 'klima', 0.5, 0.3, 0.25)], mode);
      expect(entry(p, 'a').tier).toBe('CHOOSE');
      expect(entry(p, 'a').approximate).toBe(true);
    }
  });

  it('a LOW box does not shape the group of an OK box of the same size', async () => {
    const room = roomOf([plant('ok1', 5, 4), plant('ok2', 5.5, 4.2), plant('low', 3.5, 2)], { raisedAreas: [podium] });
    const { p } = await run(room, [prod('v', 'bitki', 0.5, 1, 0.5)]);
    expect(entry(p, 'ok1').groupId).toBe(entry(p, 'ok2').groupId);
    expect(entry(p, 'low').groupId).not.toBe(entry(p, 'ok1').groupId);
  });
});

describe('the axis mask in the engine (mode fits, DETECTOR_MASKED_FITS_AUTO)', () => {
  // A wall air conditioner 0.9 x 0.3 with the default depth 0.25; the product is 0.2 deep: 5 cm off, beyond max(15 %, 4 cm).
  const room = roomOf([ac('a', 0.9, 0.3, 3)]);
  const products = [prod('klima', 'klima', 0.9, 0.3, 0.2)];
  const fitsMode = { sizeAuto: true, sizeAutoAmbiguous: true, sizeAutoFits: true } as const;

  it('the default depth takes no part in fits: the product fits and is AUTO as autoLoose', async () => {
    const { p } = await run(room, products, fitsMode);
    expect(entry(p, 'a')).toMatchObject({ tier: 'AUTO', autoBasis: 'size', autoLoose: true });
    expect(entry(p, 'a').candidates[0]).toMatchObject({ fits: true, sizeDeltaCm: { w: 0, d: -5, h: 0 } });
  });

  it('the exact modes never place a box with an unmeasured axis', async () => {
    for (const mode of [{ sizeAuto: true }, { sizeAuto: true, sizeAutoAmbiguous: true }] as const) {
      const { p } = await run(room, products, mode);
      expect(entry(p, 'a').tier).toBe('CHOOSE');
      expect(entry(p, 'a').autoBasis).toBeUndefined();
    }
  });

  it('a RoomPlan box of the same size keeps its full mask: the 5 cm depth difference still means it does not fit', async () => {
    const roomPlan = roomOf([{ ...ac('a', 0.9, 0.3, 3), source: 'ROOMPLAN' }]);
    const { p } = await run(roomPlan, products, fitsMode);
    expect(entry(p, 'a').candidates[0]!.fits).toBe(false);
    expect(entry(p, 'a').tier).not.toBe('AUTO');
  });

  it('with DETECTOR_MASKED_FITS_AUTO off the same entry is not AUTO in any mode (the proposal builder takes the switch)', async () => {
    const r = roomOf([ac('a', 0.9, 0.3, 3)]);
    const hints = detectedPlacementHints(r);
    const { objects } = objectsFromRoom(r, 64, hints);
    const plan = await buildPlan(objects, { products, productColours: new Map(), yieldFn: noYield, top: 3, missingVector: 'size-only', tieColour: true });
    const base = { roomId: 'x', docHash: 'h', pass: 'SIZE' as const, objects, captured: new Map(r.capturedObjects.map((o) => [o.id, o])), plan, conflicts: [], kitchen: new Map(), demoted: [], templates: [], sizeAuto: true, sizeAutoAmbiguous: true, sizeAutoFits: true };
    expect(buildProposal({ ...base, maskedFitsAuto: true }).entries[0]).toMatchObject({ tier: 'AUTO', autoLoose: true });
    expect(buildProposal({ ...base, maskedFitsAuto: false }).entries[0]!.tier).toBe('CHOOSE');
    expect(buildProposal(base).entries[0]!.tier).toBe('AUTO'); // the default is the constant (true)
  });
});

describe('the axis mask travels in the proposal (review A1)', () => {
  const bitki = [prod('v', 'bitki', 0.5, 1, 0.5)];
  it('a detector box says which axes were not measured; a RoomPlan box and a fully measured one say nothing', async () => {
    const roomPlan = { id: 'rp', category: 'decor.plant', source: 'ROOMPLAN', width: 0.5, height: 1, depth: 0.5, position: { x: 5, y: 0, z: 4 }, rotationY: 0, visible: true, userCorrected: false, anchor: 'FLOOR' };
    const { p } = await run(roomOf([plant('d', 3, 2.5), roomPlan, ac('a', 0.5, 0.3, 3)]), bitki);
    expect(entry(p, 'd').axisMask).toEqual([true, true, false]);
    expect(entry(p, 'rp')).not.toHaveProperty('axisMask');
    // A clamped air conditioner: width at the 0.5 m bound, depth the default.
    expect(entry(p, 'a').axisMask).toEqual([false, true, false]);
  });
  it('a flat key (rug) masks its height instead of its depth', async () => {
    const rug = det('r', 'textiles.rug', 1.6, 0.02, 2.2, [3, 0, 2.5], { anchor: 'FLOOR' });
    const { p } = await run(roomOf([rug]), [prod('h', 'hali', 1.6, 0.02, 2.2)]);
    expect(entry(p, 'r').axisMask).toEqual([true, false, true]);
  });
});

describe('curtains bound to an opening: runs before grouping', () => {
  const room = (objects: unknown[], openings: unknown[], extra: Record<string, unknown> = {}) => roomOf(objects, { openings, ...extra });
  const perde = [prod('perde', 'perde', 1.6, 2.4, 0.1)];

  it('two fragments of different sizes on one window are one run: the widest leads, the other follows, the width is window + 2 x 0.15', async () => {
    const r = room([curtain('frag', 0.4, 2.3, { position: { x: 2.3, y: 0.9, z: 0.075 }, height: 0.8 }), curtain('panel', 0.9, 3.1)], [opening('win', 'WINDOW', 2, 1.6)]);
    const { res, p } = await run(r, perde);
    const leader = entry(p, 'panel');
    expect(leader.place).toEqual({ x: 2.8, z: 0.075, width: 1.9, members: ['frag', 'panel'] });
    expect(entry(p, 'frag')).toMatchObject({ mergedInto: 'panel', groupId: leader.groupId });
    expect(entry(p, 'frag').place).toBeUndefined();
    expect(res.counts).toMatchObject({ openingRuns: 1, boundCurtains: 2 });
    // The SIZE pass has no photographed curtain: the box stays, as before; the binding matters for PHOTO and for where the web places the product.
    expect(leader.tier).toBe('KEEP');
  });

  it('a single bound curtain gets a place with itself as the only member; a 2.6 m window is not split by the 2.8 m run cap', async () => {
    const r = room([curtain('c', 1.2, 2.8)], [opening('big', 'WINDOW', 1.5, 2.6)]);
    const { p } = await run(r, perde);
    expect(entry(p, 'c').place).toMatchObject({ width: 2.9, members: ['c'] });
    expect(entry(p, 'c').mergedInto).toBeUndefined();
  });

  it('is never AUTO, even in mode fits with an exact photographed-free fit (a place blocks AUTO by design)', async () => {
    const r = room([curtain('c', 1.6, 2.8)], [opening('win', 'WINDOW', 2, 1.6)]);
    const { p } = await run(r, perde, { sizeAuto: true, sizeAutoAmbiguous: true, sizeAutoFits: true });
    expect(entry(p, 'c').tier).not.toBe('AUTO');
  });

  it('unbound curtains keep the old run rules and are LOW (NO_OPENING): singletons, a box in the SIZE pass', async () => {
    const r = room([curtain('a', 1, 1), curtain('b', 1, 2.2)], []);
    const { res, p } = await run(r, perde);
    expect(entry(p, 'a').place).toBeUndefined();
    expect(entry(p, 'a').groupId).not.toBe(entry(p, 'b').groupId);
    expect(res.counts).toMatchObject({ openingRuns: 0, lowQuality: 2 });
  });

  it('a bound curtain that is LOW for another reason (inside a RoomPlan box) joins no run and stays a LOW singleton', async () => {
    const cabinet = { id: 'cab', category: 'storage.cabinet', source: 'ROOMPLAN', width: 0.6, height: 2, depth: 0.5, position: { x: 2.8, y: 0, z: 0.25 }, rotationY: 0, visible: true, userCorrected: false, anchor: 'FLOOR' };
    const r = room([curtain('in', 1, 2.6), curtain('free', 0.9, 3.3), cabinet], [opening('win', 'WINDOW', 2, 1.6)]);
    const hints = detectedPlacementHints(r);
    expect(hints.get('in')!.reasons).toContain('INSIDE_ROOMPLAN');
    const { p } = await run(r, perde);
    expect(entry(p, 'free').place).toMatchObject({ members: ['free'] });
    expect(entry(p, 'in').place).toBeUndefined();
    expect(entry(p, 'in').mergedInto).toBeUndefined();
  });

  it('R3 gives way to a window: a curtain over a narrow door that also reaches a window binds to the window; over the door alone it is still demoted', async () => {
    const both = room([curtain('c', 1.6, 1.7)], [opening('door', 'DOOR', 1, 0.9), opening('win', 'WINDOW', 2, 1.2)]);
    const { p } = await run(both, perde);
    expect(entry(p, 'c').reasonCode).not.toBe('R3');
    expect(entry(p, 'c').place).toMatchObject({ members: ['c'] });
    const doorOnly = room([curtain('c', 1.6, 1.7)], [opening('door', 'DOOR', 1, 0.9)]);
    expect(entry((await run(doorOnly, perde)).p, 'c')).toMatchObject({ tier: 'KEEP', reasonCode: 'R3', groupId: null });
  });

  it('R3-demoted and not replaceable curtains are not run members', async () => {
    // 'a' is over the door alone (R3); 'b' is on the window.
    const r = room([curtain('a', 0.8, 1.4), curtain('b', 0.9, 3.0)], [opening('door', 'DOOR', 1, 0.9), opening('win', 'WINDOW', 2.5, 1.2)]);
    const { p } = await run(r, perde);
    expect(entry(p, 'a').reasonCode).toBe('R3');
    expect(entry(p, 'b').place!.members).toEqual(['b']);
  });
});

describe('R5: the second box of one item', () => {
  const chandelier = (id: string, x: number, size: number, drop: number) => det(id, 'lighting.chandelier', size, drop, size, [x, CEILING - drop, 2.5], { anchor: 'CEILING' });
  it('demotes the twin to KEEP (R5), keeps the larger and tells it which box it absorbs', async () => {
    const r = roomOf([chandelier('big', 3, 0.8, 0.7), chandelier('small', 3.2, 0.5, 0.5)]);
    const { res, p } = await run(r, [prod('av', 'avize-sarkit', 0.8, 0.7, 0.8)]);
    expect(entry(p, 'small')).toMatchObject({ tier: 'KEEP', reasonCode: 'R5', groupId: null, candidates: [], reasonTr: 'Aynı eşyanın ikinci kutusu: kutu kalsın' });
    expect(entry(p, 'big').absorbs).toEqual(['small']);
    expect(entry(p, 'big').tier).not.toBe('KEEP');
    expect(res.counts).toMatchObject({ r5: 1, demoted: 1 });
  });

  it('does not demote when the kept box is itself a box that stays (R4), and never twins the user corrected', async () => {
    const tall = { id: 'cab', category: 'storage.cabinet', source: 'ROOMPLAN', width: 3, height: 2.6, depth: 3, position: { x: 3, y: 0, z: 2.5 }, rotationY: 0, visible: true, userCorrected: false, anchor: 'FLOOR' };
    const r = roomOf([chandelier('big', 3, 0.8, 0.7), chandelier('small', 3.2, 0.5, 0.5), tall]);
    const { p } = await run(r, [prod('av', 'avize-sarkit', 0.8, 0.7, 0.8)]);
    expect(p.entries.filter((e) => e.reasonCode === 'R5')).toHaveLength(0);
    const corrected = roomOf([chandelier('big', 3, 0.8, 0.7), { ...chandelier('small', 3.2, 0.5, 0.5), userCorrected: true }]);
    expect((await run(corrected, [prod('av', 'avize-sarkit', 0.8, 0.7, 0.8)])).p.entries.filter((e) => e.reasonCode === 'R5')).toHaveLength(0);
  });
});

describe('proposal shape', () => {
  it('is additive: a room with no detector box has no level, absorbs or runs, and the proposal is as before', async () => {
    const chair = { id: 'c', category: 'seating.chair', source: 'ROOMPLAN', width: 0.5, height: 0.9, depth: 0.5, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false };
    const { res, p } = await run(roomOf([chair]), [prod('p', 'sandalye', 0.5, 0.9, 0.5)]);
    expect(p.entries[0]).toMatchObject({ tier: 'CHOOSE', reasonCode: 'MATCH' });
    for (const key of ['level', 'absorbs', 'place', 'mergedInto']) expect(p.entries[0]).not.toHaveProperty(key);
    expect(res.counts).toMatchObject({ lowQuality: 0, lowQualityShare: 0, hinted: 0, r5: 0, openingRuns: 0 });
  });
});
