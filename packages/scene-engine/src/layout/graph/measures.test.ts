import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DESIGN_STANDARDS as DS, diningTuckLimitM, tvViewingDistance } from '../designStandards';
import { item, PI, room, scene, FQ_CASES, FQ_PRODUCTS } from './evaluate.fixture';
import {
  buildPieces, chairFacingDeg, coffeeAlong, coffeeAlongBreached, coffeeLateral, EPS, excessOf, frontOf, keyOf, pickViewer, towardsDeg, tvFocals, tvWidthOf, viewAngle,
} from './measures';
import { GRAPH_TV_SLUGS } from './evaluate';
import { RELATION_TEMPLATES, templateById, validateTemplates } from './templates';
import { breaches, classify, resolveBound } from './tiers';

/*
 * AI-33 Phase 2 (design 2.1, 2.5): the measures extracted from functionalQuality.ts (FQ calls them; the parity and FQ tests are the oracle
 * of the extraction) and the tier resolution / classification of graph/tiers.ts.
 */
const SRC = fileURLToPath(new URL('.', import.meta.url));
const read = (f: string) => readFileSync(`${SRC}${f}`, 'utf8');
const piecesOf = (items: Parameters<typeof scene>[0]) => buildPieces(scene(items), room(), FQ_PRODUCTS);

describe('measures (extracted from FQ, design 2.5)', () => {
  it('FQ calls the extracted measures and no longer defines them; measures.ts is pure (no grouping, no env, no catalogue lookup by id)', () => {
    const fq = read('../functionalQuality.ts'), m = read('measures.ts');
    expect(fq).toContain("from './graph/measures'");
    for (const local of ['const FOCAL_SEARCH_M', 'const WORSE_EPS', 'const EXCESS_UNIT', 'interface Piece', 'function excessOf', 'const keyOf =', 'const viewAngle =', 'const frontOf ='])
      expect(fq, local).not.toContain(local);
    // The parity oracle keeps its own TV literal (risk 2); measures receive the slugs.
    expect(fq).toContain("const TV_UNIT = 'tv-unitesi', TV = 'televizyon';");
    expect(m).not.toMatch(/detectGroups|process\.env|Math\.random|Date\.now|products\.get\(/);
    expect(GRAPH_TV_SLUGS).toEqual({ unit: 'tv-unitesi', tv: 'televizyon' });
  });
  it('facing, front edge, view angle / distance', () => {
    const p = piecesOf([item('sofa', 'sofa', 3, 4.4, PI), item('unit', 'unit', 3, 0.4, 0)]);
    const sofa = p.get('sofa')!, unit = p.get('unit')!;
    expect(frontOf(sofa)[1]).toBeCloseTo(3.95, 9);
    expect(towardsDeg(sofa, [3, 0])).toBeCloseTo(0, 9);
    expect(towardsDeg(sofa, [6, 4.4])).toBeCloseTo(90, 9);
    const v = viewAngle(sofa, unit);
    expect(v.distance).toBeCloseTo(3.35, 9);
    expect(v.off).toBeCloseTo(0, 6);
    expect(pickViewer(sofa, [sofa], new Map([[sofa, v]]), DS.tvViewing.angleDeg.floor)).toBe(sofa);
  });
  it('TV focals: a TV on a unit resolves to the unit; a lone TV is its own focal; screen width from the TV, else unit / 1.5', () => {
    const items = FQ_CASES.living!.items;
    const p = piecesOf(items);
    expect(tvFocals([...p.values()], p, GRAPH_TV_SLUGS).map((x) => x.item.id)).toEqual(['unit']);
    expect(tvWidthOf(p.get('unit')!, [...p.values()], GRAPH_TV_SLUGS)).toBe(1.2);
    const bare = piecesOf(items.filter((i) => i.id !== 'tv'));
    expect(tvWidthOf(bare.get('unit')!, [...bare.values()], GRAPH_TV_SLUGS)).toBeCloseTo(1.6 / 1.5, 12);
    const lone = piecesOf([item('tv', 'tv', 3, 1)]);
    expect(tvFocals([...lone.values()], lone, GRAPH_TV_SLUGS).map((x) => x.item.id)).toEqual(['tv']);
  });
  it('coffee in front of the sofa: strict (0 and the screen projection are breaches), lateral offset', () => {
    const p = piecesOf(FQ_CASES.living!.items);
    const a = coffeeAlong(p.get('sofa')!, p.get('coffee')!, p.get('unit')!);
    expect(a.value).toBeCloseTo(0.75, 9);
    expect(a.screenAlong).toBeCloseTo(3.35, 9);
    expect(coffeeAlongBreached(a)).toBe(false);
    expect(coffeeAlongBreached({ value: 0, screenAlong: 1 })).toBe(true);
    expect(coffeeAlongBreached({ value: 1, screenAlong: 1 })).toBe(true);
    expect(coffeeLateral(p.get('sofa')!, p.get('coffee')!)).toBeCloseTo(0, 12);
  });
  it('chair facing: legacyMin (D5 min of centre / side normal) vs sideNormal (the side normal only)', () => {
    const corner = FQ_CASES.dining33!.items.map((c) => (c.id === 'n0' ? { ...c, rotationY: Math.atan2(0.55, 0.76) } : c));
    const p = piecesOf(corner), input = { room: room(), products: FQ_PRODUCTS };
    const n0 = p.get('n0')!, table = p.get('table')!;
    expect(chairFacingDeg(input, scene(corner), n0, table, 'legacyMin')).toBeCloseTo(0, 6);
    expect(chairFacingDeg(input, scene(corner), n0, table, 'sideNormal')).toBeCloseTo((Math.atan2(0.55, 0.76) * 180) / PI, 6);
    // An outer chair square to its side: 0 in both.
    const square = piecesOf(FQ_CASES.dining33!.items);
    expect(chairFacingDeg(input, scene(FQ_CASES.dining33!.items), square.get('n0')!, square.get('table')!, 'sideNormal')).toBeCloseTo(0, 6);
    expect(chairFacingDeg(input, scene(FQ_CASES.dining33!.items), square.get('n0')!, square.get('table')!, 'legacyMin')).toBeCloseTo(0, 6);
  });
  it('excessOf / keyOf (baseline matching)', () => {
    const v = { ruleId: 'zones.separation' as const, severity: 'floor' as const, itemIds: ['a', 'b', 'x'], evidence: { measured: 0.4, limit: 0.6, unit: 'm' as const } };
    expect(excessOf(v)).toBeCloseTo(0.2, 12);
    expect(keyOf(v)).toBe('zones.separation|a,b');
    expect(excessOf({ ...v, evidence: { measured: 4, limit: [1, 3] as const, unit: 'm' } })).toBe(1);
  });
});

describe('tiers (design 2.1, computed bands per contract amendment 2026-12-02)', () => {
  it('every template DS path resolves; focalDistance floor + preferred are computed; the over-tuck template uses diningTuckBand', () => {
    expect(validateTemplates()).toEqual([]);
    expect(templateById('distanceBand:viewer>focal').tiers).toMatchObject({ floor: { computed: 'tvFloorBand' }, preferred: { computed: 'tvComfortBand' } });
    for (const id of ['near:diningSeat>table.overTuck', 'near:workSeat>desk.overTuck']) {
      expect(templateById(id)).toMatchObject({ measure: 'chairEdgeGap', tiers: { preferred: { computed: 'diningTuckBand' } } });
    }
    expect(RELATION_TEMPLATES.filter((t) => JSON.stringify(t.tiers).includes('distanceInDiagonals.floor'))).toEqual([]);
  });
  it('resolveBound: literal / DS number / DS range / computed, with the reported limit FQ reports', () => {
    expect(resolveBound({ max: 'tvViewing.angleDeg.floor' })).toEqual({ max: 30, reported: 30 });
    expect(resolveBound({ min: 'dining.pulloutM.hard' })).toEqual({ min: 0.6, reported: 0.6 });
    expect(resolveBound({ range: 'coffeeTable.gapM.floor' })).toEqual({ min: 0.3, max: 0.55, reported: [0.3, 0.55] });
    expect(resolveBound({ min: 1, max: 2 })).toEqual({ min: 1, max: 2, reported: [1, 2] });
    const band = tvViewingDistance(1.2, 2.5);
    expect(resolveBound({ computed: 'tvFloorBand' }, { tv: { screenWidthM: 1.2, availableDepthM: 2.5 } }).reported).toEqual(band.floor);
    expect(resolveBound({ computed: 'tvComfortBand' }, { tv: { screenWidthM: 1.2, availableDepthM: 2.5 } }).reported).toEqual(band.preferred);
    expect(resolveBound({ computed: 'tvComfortBand' }, { tv: {} }).reported).toEqual(tvViewingDistance().preferred);
    const g = { tucks: true, chairDepthM: 0.5, tableHeightM: 0.75, lateralSlackM: 0.2 };
    const limit = diningTuckLimitM(g);
    expect(resolveBound({ computed: 'diningTuckBand' }, { tuck: g })).toEqual({ min: -limit - DS.dining.tuck.overTuckToleranceM, reported: -limit });
    // No tuck permitted: band starts at -1e-6, the reported limit is +0 (FQ `0 - tuckLimitM`, never -0).
    const none = resolveBound({ computed: 'diningTuckBand' }, { tuck: { ...g, tucks: false } });
    expect(none.min).toBeCloseTo(-1e-6, 12);
    expect(Object.is(none.reported, 0)).toBe(true);
    expect(() => resolveBound({ computed: 'tvFloorBand' })).toThrow();
  });
  it('classify: floor -> preferred -> aesthetic, first breach wins, EPS 1e-6 on both sides', () => {
    const t = { floor: { max: 30 }, preferred: { max: 18 }, aesthetic: { max: 10 } };
    expect(classify(31, t)).toEqual({ tier: 'floor', limit: 30 });
    expect(classify(20, t)).toEqual({ tier: 'comfort', limit: 18 });
    expect(classify(12, t)).toEqual({ tier: 'aesthetic', limit: 10 });
    expect(classify(10 + EPS / 2, t)).toEqual({ tier: 'ok' });
    expect(classify(30 + 2 * EPS, t).tier).toBe('floor');
    expect(classify(0.29, { floor: { range: 'coffeeTable.gapM.floor' } })).toEqual({ tier: 'floor', limit: [0.3, 0.55] });
    expect(classify(1, { floor: { max: 0 }, definitional: true })).toEqual({ tier: 'floor', limit: 0 });
    expect(classify(5, { definitional: true, target: 'coffeeTable.gapM.target' })).toEqual({ tier: 'ok' });
    expect(classify(0, { floor: { min: 1 }, preferred: { min: 2 } })).toEqual({ tier: 'floor', limit: 1 });
    expect(classify(1, { floor: { min: 1 }, preferred: { min: 2 } })).toEqual({ tier: 'comfort', limit: 2 });
    expect(breaches(0.6 - EPS / 2, { min: 0.6, reported: 0.6 })).toBe(false);
  });
});
