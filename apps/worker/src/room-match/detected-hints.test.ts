import { MATCHER_VERSION } from '@keyif/jobs';
import { DETECTED_HINTS_VERSION, detectedPlacementHints } from '@keyif/scene-engine';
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

// Review B7: the hint version is part of a run's identity. The rules are pinned per version in scene-engine (detectedHintsFingerprint.test.ts); this table says which
// matcher version shipped which hint version. Change one without the other and this fails: bump both, and add the pair.
const SHIPPED_PAIRS: Readonly<Record<string, number>> = { 'p1b.4': 1, 'p1b.5': 2, 'p1b.6': 2 };

describe('matcher version', () => {
  it('B7: the matcher version and the hint version are a shipped pair (a new hint version needs a new matcher version)', () => {
    expect(Object.keys(SHIPPED_PAIRS)).toContain(MATCHER_VERSION);
    expect(DETECTED_HINTS_VERSION, `MATCHER_VERSION ${MATCHER_VERSION} shipped hint version ${SHIPPED_PAIRS[MATCHER_VERSION]}`).toBe(SHIPPED_PAIRS[MATCHER_VERSION]);
  });

  it('is p1b.6 and records the hint version and the mask switch in the run params', async () => {
    expect(MATCHER_VERSION).toBe('p1b.6');
    expect(DETECTOR_MASKED_FITS_AUTO).toBe(true);
    const { res } = await run(roomOf([plant('p', 3, 2.5)]), [prod('v', 'bitki', 0.5, 1, 0.5)]);
    expect(res.params).toMatchObject({ detectedHintsVersion: 2, detectorMaskedFitsAuto: true });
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

  it('a LOW entry names its first reason by code (the editor words it in the user\'s language); an OK entry has none', async () => {
    const { p } = await run(room, bitki);
    expect(entry(p, 'on')).toMatchObject({ reasonCode: 'LOW_QUALITY', lowReason: 'LIFTED_TO_LEVEL' });
    expect(entry(p, 'off')).not.toHaveProperty('lowReason');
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

  // Review B3 (LOW): the difference the text names is over the measured axes (the unmeasured default depth is not "42 cm off").
  it('B3: the autoLoose sentence and the size note count only the measured axes', async () => {
    const deep = [prod('klima', 'klima', 0.91, 0.3, 0.67)]; // 1 cm wider, 42 cm deeper than the default depth
    const { p } = await run(room, deep, fitsMode);
    expect(entry(p, 'a')).toMatchObject({ tier: 'AUTO', autoLoose: true });
    expect(entry(p, 'a').candidates[0]!.sizeDeltaCm).toEqual({ w: 1, d: 42, h: 0 }); // the delta keeps all three axes
    expect(entry(p, 'a').reasonTr).toBe('Ölçüsü yakın bir ürün yerleştirildi (fark: 1 cm)');
    // The same box as a RoomPlan box does not fit, and its text names the real 42 cm.
    const roomPlan = await run(roomOf([{ ...ac('a', 0.9, 0.3, 3), source: 'ROOMPLAN' }]), deep);
    expect(entry(roomPlan.p, 'a').reasonTr).toContain('42 cm');
  });

  // Review B4 (LOW): a box the user corrected has the user's own sizes: no default, no clamp, no mask.
  it('B4: a userCorrected detector box has no axis mask, so the depth it carries counts', async () => {
    const { p } = await run(roomOf([ac('a', 0.9, 0.3, 3, { userCorrected: true })]), products, fitsMode);
    expect(entry(p, 'a')).not.toHaveProperty('axisMask');
    expect(entry(p, 'a').candidates[0]).toMatchObject({ fits: false, sizeDeltaCm: { w: 0, d: -5, h: 0 } }); // 5 cm deeper than the product: it does not fit
    expect(entry(p, 'a').tier).not.toBe('AUTO');
  });

  // Review B6 (LOW): a box with no measured axis says nothing about its size; `fits: true` would be a claim.
  it('B6: a fully masked LOW box does not report fits: true', async () => {
    const clamped = roomOf([ac('a', 0.5, 0.2, 3)]); // width and height at their bounds, the depth is the default: nothing was measured
    const { p } = await run(clamped, [prod('klima', 'klima', 0.9, 0.3, 0.25)]);
    expect(entry(p, 'a').axisMask).toEqual([false, false, false]);
    expect(entry(p, 'a')).toMatchObject({ tier: 'CHOOSE', approximate: true, reasonCode: 'LOW_QUALITY' });
    expect(entry(p, 'a').candidates[0]!.fits).toBe(false);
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

describe('captureQuality in the matcher (M9-7b S2)', () => {
  const bitki = [prod('v', 'bitki', 0.5, 1, 0.5)];
  const q = (over: Record<string, unknown> = {}) => ({ v: 1, score: 0.9, n: 12, size: { w: 'MEASURED', h: 'MEASURED', d: 'DEFAULT' }, facing: 'NONE', ...over });
  it('a low best score or few observations make the box LOW (approximate, LOW_QUALITY, never AUTO) and name the reason; a healthy one is untouched', async () => {
    for (const [over, reason] of [[{ score: 0.4 }, 'LOW_SCORE'], [{ n: 3 }, 'FEW_OBS']] as const) {
      for (const mode of MODES) {
        const { p } = await run(roomOf([plant('lowq', 3, 2.5, { captureQuality: q(over) })]), bitki, mode);
        expect(entry(p, 'lowq'), reason).toMatchObject({ tier: 'CHOOSE', approximate: true, reasonCode: 'LOW_QUALITY', lowReason: reason });
        expect(entry(p, 'lowq').reasonTr).toBe('Yaklaşık: kutu eksik görüldü · az görüldü');
      }
    }
    const { p } = await run(roomOf([ac('ok', 0.9, 0.3, 3, { captureQuality: q({ facing: 'WALL' }) })]), [prod('klima', 'klima', 0.9, 0.3, 0.2)], { sizeAuto: true, sizeAutoAmbiguous: true, sizeAutoFits: true });
    expect(entry(p, 'ok')).toMatchObject({ tier: 'AUTO', autoLoose: true });
    expect(entry(p, 'ok')).not.toHaveProperty('lowReason');
  });
  it('the stored per-axis status is the mask: a depth the proxy measured (P2) takes part, a clamped width does not', async () => {
    expect(entry((await run(roomOf([plant('a', 3, 2.5, { captureQuality: q({ size: { w: 'MEASURED', h: 'MEASURED', d: 'MEASURED' } }) })]), bitki)).p, 'a')).not.toHaveProperty('axisMask');
    expect(entry((await run(roomOf([plant('b', 3, 2.5, { captureQuality: q({ size: { w: 'CLAMPED', h: 'MEASURED', d: 'DEFAULT' } }) })]), bitki)).p, 'b').axisMask).toEqual([false, true, false]);
  });
  it('a corrected box ignores its quality (no hint, no mask)', async () => {
    const { p } = await run(roomOf([plant('c', 3, 2.5, { userCorrected: true, captureQuality: q({ score: 0.1 }) })]), bitki);
    expect(entry(p, 'c')).not.toHaveProperty('axisMask');
    expect(entry(p, 'c').reasonCode).not.toBe('LOW_QUALITY');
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

  it('S1c: the unbound curtains of one wall are ONE question (the widest leads, the others follow), no opening is bound and nothing is a run of the opening kind', async () => {
    const r = room([curtain('a', 1, 1), curtain('b', 1, 2.2)], []);
    const { res, p } = await run(r, perde);
    expect(entry(p, 'a')).toMatchObject({ kind: 'question', tier: 'KEEP', reasonCode: 'CURTAIN_BEHIND', question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] }, approximate: true });
    expect(entry(p, 'a').place).toEqual({ x: 1.6, z: 0.075, width: 2.2, members: ['a', 'b'] });
    expect(entry(p, 'a').candidates.length).toBeGreaterThan(0);
    expect(entry(p, 'b')).toMatchObject({ mergedInto: 'a', kind: 'question', groupId: entry(p, 'a').groupId });
    expect(entry(p, 'b').place).toBeUndefined();
    expect(res.counts).toMatchObject({ openingRuns: 0, boundCurtains: 0, lowQuality: 2, curtainQuestions: 1, questions: 2 });
  });

  it('S1c: curtains on different walls are different questions; one with no curtain product to offer is not a question', async () => {
    const east = det('e', 'textiles.curtain', 1, 2.4, 0.15, [5.925, 0, 2], { anchor: 'WALL', rotationY: -Math.PI / 2 });
    const { p } = await run(room([curtain('a', 1, 1), east], []), perde);
    expect(entry(p, 'a').kind).toBe('question');
    expect(entry(p, 'e').kind).toBe('question');
    expect(entry(p, 'a').groupId).not.toBe(entry(p, 'e').groupId);
    const none = await run(room([curtain('a', 1, 1)], []), []);
    expect(entry(none.p, 'a')).toMatchObject({ kind: 'replace', tier: 'KEEP', candidates: [] });
  });

  it('S1c: a question is never AUTO, in any mode', async () => {
    for (const mode of MODES) {
      const { p } = await run(room([curtain('a', 1.6, 2.8)], []), perde, mode);
      expect(entry(p, 'a').tier).toBe('KEEP');
      expect(entry(p, 'a').autoBasis).toBeUndefined();
    }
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

  it('a curtain that also reaches a window binds to the window; over a narrow door alone it is the S1c question (R3 turned into the question, owner Q1 (c))', async () => {
    const both = room([curtain('c', 1.6, 1.7)], [opening('door', 'DOOR', 1, 0.9), opening('win', 'WINDOW', 2, 1.2)]);
    const { p } = await run(both, perde);
    expect(entry(p, 'c').reasonCode).not.toBe('R3');
    expect(entry(p, 'c').kind).toBe('replace');
    expect(entry(p, 'c').place).toMatchObject({ members: ['c'] });
    const doorOnly = room([curtain('c', 1.6, 1.7)], [opening('door', 'DOOR', 1, 0.9)]);
    expect(entry((await run(doorOnly, perde)).p, 'c')).toMatchObject({ kind: 'question', tier: 'KEEP', reasonCode: 'CURTAIN_BEHIND' });
  });

  // Review B1 (MEDIUM): the 0.4 m reach used to bind a curtain to a narrow interior door it barely covers or does not touch (3 real cases).
  it('B1: a narrow interior door is never a binding target: a curtain that barely covers it, or only stands within the 0.4 m reach of it, binds to nothing', async () => {
    const door = [opening('door', 'DOOR', 1, 0.9)]; // spans 1.0 .. 1.9 m along wall 0
    for (const [label, width, along] of [['barely covers (25 %)', 0.8, 0.95], ['stands beside it (gap 0.2 m)', 0.6, 0.5]] as const) {
      const { p, res } = await run(room([curtain('c', width, along)], door), perde);
      // Bound to no opening: it is asked about (S1c), at its own box (a place of its own members only), not placed on the door.
      expect(entry(p, 'c'), label).toMatchObject({ tier: 'KEEP', kind: 'question', reasonCode: 'CURTAIN_BEHIND' });
      expect(entry(p, 'c').place, label).toMatchObject({ members: ['c'], width: width });
      expect(res.counts, label).toMatchObject({ boundCurtains: 0, openingRuns: 0, lowQuality: 1, curtainQuestions: 1 });
      expect(detectedPlacementHints(room([curtain('c', width, along)], door), { rejectOpening: (op) => op.type === 'DOOR' && op.width < 1.2 }).get('c')).toMatchObject({ hintQuality: 'LOW', reasons: expect.arrayContaining(['NO_OPENING']) });
    }
  });

  it('B1: a door of 1.2 m or more (a balcony door) still binds, and so does a window next to a narrow door', async () => {
    const wide = await run(room([curtain('c', 1.0, 2.3)], [opening('balcony', 'DOOR', 1.8, 1.4)]), perde);
    expect(entry(wide.p, 'c').place).toMatchObject({ members: ['c'] });
    const both = await run(room([curtain('c', 1.0, 1.4)], [opening('door', 'DOOR', 1, 0.9), opening('win', 'WINDOW', 2.2, 1.2)]), perde);
    expect(entry(both.p, 'c').place).toBeDefined(); // the window within the reach wins; the narrow door is skipped
    expect(entry(both.p, 'c').reasonCode).not.toBe('R3');
  });

  it('curtains over a narrow door and on a window: the window one is a run of its own, the door one is a question of its own', async () => {
    // 'a' is over the door alone (asked about); 'b' is on the window.
    const r = room([curtain('a', 0.8, 1.4), curtain('b', 0.9, 3.0)], [opening('door', 'DOOR', 1, 0.9), opening('win', 'WINDOW', 2.5, 1.2)]);
    const { p } = await run(r, perde);
    expect(entry(p, 'a').kind).toBe('question');
    expect(entry(p, 'b').place!.members).toEqual(['b']);
    expect(entry(p, 'b').kind).toBe('replace');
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

// Review B2 (MEDIUM): what a RoomPlan box can see of a detector box of the same room. A LOW detector box is a group of its own, so it cannot touch a RoomPlan
// entry. An OK detector box may join the RoomPlan box's group (same category, sizes within 10 %): the group is ranked jointly (one candidate list, one score,
// one tier, one w/d orientation, `fits` = every member fits), but a member's own size numbers come from its own box and its own mask.
describe('B2: a RoomPlan armchair and a detector armchair in one room', () => {
  const roomPlanChair = { id: 'rp', category: 'seating.armchair', source: 'ROOMPLAN', width: 0.8, height: 0.9, depth: 0.8, position: { x: 5, y: 0, z: 4 }, rotationY: 0, visible: true, userCorrected: false, anchor: 'FLOOR' };
  const chairs = [prod('koltuk', 'koltuk', 0.8, 0.9, 0.8), prod('berjer', 'berjer', 0.82, 0.9, 0.84)];
  const detChair = (id: string, w: number, at: [number, number, number]) => det(id, 'seating.armchair', w, 0.9, 0.8, at, { anchor: 'FLOOR' });
  const withoutGroup = (e: ReturnType<typeof entry>) => { const { groupId: _g, ...rest } = e; return rest; };
  /** The group-level ranking score of every candidate is not part of the pin: it is a mean over the group's members. */
  const withoutScores = (e: ReturnType<typeof entry>) => ({ ...withoutGroup(e), candidates: e.candidates.map(({ score: _s, ...c }) => c) });

  it('a LOW detector box (on a podium) leaves the RoomPlan entry exactly as it is without it', async () => {
    const baseline = entry((await run(roomOf([roomPlanChair]), chairs)).p, 'rp');
    const low = await run(roomOf([roomPlanChair, detChair('lowbox', 0.8, [3, 0, 1.5])], { raisedAreas: [podium] }), chairs);
    expect(entry(low.p, 'lowbox').reasonCode).toBe('LOW_QUALITY');
    expect(entry(low.p, 'lowbox').groupId).not.toBe(entry(low.p, 'rp').groupId);
    expect(withoutGroup(entry(low.p, 'rp'))).toEqual(withoutGroup(baseline));
  });

  it('an OK detector box of the same size joins the group: the same candidates, order, deltas, fits, tier and reason; the group id is shared and the ranking SCORE moves', async () => {
    const baseline = entry((await run(roomOf([roomPlanChair]), chairs)).p, 'rp');
    const ok = await run(roomOf([roomPlanChair, detChair('okbox', 0.8, [2, 0, 3.5])]), chairs);
    expect(entry(ok.p, 'okbox').groupId).toBe(entry(ok.p, 'rp').groupId);
    expect(entry(ok.p, 'okbox').reasonCode).not.toBe('LOW_QUALITY');
    expect(withoutScores(entry(ok.p, 'rp'))).toEqual(withoutScores(baseline));
    // The score is the group's: the detector member's unmeasured depth costs it nothing, so the group's mean size error is smaller (0.9557 -> 0.9656 here).
    const score = (e: ReturnType<typeof entry>, id: string) => e.candidates.find((c) => c.productId === id)!.score;
    expect(score(entry(ok.p, 'rp'), 'berjer')).toBeGreaterThan(score(baseline, 'berjer'));
  });

  it('an OK detector box of another size (within 10 %) cannot change the RoomPlan member\'s own size numbers: delta, size score and fits come from its own box', async () => {
    const baseline = entry((await run(roomOf([roomPlanChair]), chairs)).p, 'rp');
    const mixed = await run(roomOf([roomPlanChair, detChair('wide', 0.87, [2, 0, 3.5])]), chairs);
    const rp = entry(mixed.p, 'rp');
    expect(rp.groupId).toBe(entry(mixed.p, 'wide').groupId);
    for (const c of rp.candidates) {
      const was = baseline.candidates.find((b) => b.productId === c.productId)!;
      expect(c.sizeDeltaCm, c.productId).toEqual(was.sizeDeltaCm);
      expect(c.components.size, c.productId).toBe(was.components.size);
    }
    // What the group DOES share: the ranking (so the candidate order and score may follow the detector member's width), the tier and the reason.
    expect(entry(mixed.p, 'wide').candidates.map((c) => c.productId)).toEqual(rp.candidates.map((c) => c.productId));
    expect(entry(mixed.p, 'wide').tier).toBe(rp.tier);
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
