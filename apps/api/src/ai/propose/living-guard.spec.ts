import { describe, expect, it } from 'vitest';
import { evaluateLayoutQuality, type ProductDims } from '@keyif/scene-engine';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type Vec2 } from '@keyif/scene-schema';
import { LIVING_GUARD_MARGIN, diningGuardScore, groupsDesignerScore, livingDesignerScore, livingFloorCheck, livingResultWorse, segmentHitsConvex } from './living-guard';

/* Never-worse guard, owner capture 013a8fe84f86bf93 (5.0 x 6.5 m room, dining group in the middle, TV living set). */
const polygon: Vec2[] = [[0, 0], [5, 0], [5, 6.5], [0, 6.5]];
const dims = (categorySlug: string, width: number, depth: number, height: number): ProductDims =>
  ({ width, depth, height, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug } as ProductDims);
const products = new Map<string, ProductDims>([
  ['table', dims('yemek-masasi', 1.3, 0.9, 0.75)], ['chair', dims('sandalye', 0.5, 0.62, 0.93)], ['sofa', dims('kanepe', 1.987, 0.956, 0.85)],
  ['coffee', dims('sehpa', 1.016, 0.483, 0.46)], ['rug', dims('hali', 2.444, 1.531, 0.02)], ['unit', dims('tv-unitesi', 1.76, 0.4, 0.58)],
  ['tv', { ...dims('televizyon', 0.906, 0.298, 0.55), anchorType: 'SURFACE', allowedAnchors: ['WALL', 'SURFACE'] } as ProductDims],
]);
const H = Math.PI / 2;
const at = (id: string, productId: string, x: number, z: number, rotationY: number, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'AI', position: { x, y: 0, z }, rotationY, ...extra });
const dining = [
  at('t', 'table', 3.05, 3.05, H), at('c1', 'chair', 2.23, 3.375, H), at('c2', 'chair', 2.23, 2.725, H),
  at('c3', 'chair', 3.87, 3.375, -H), at('c4', 'chair', 3.87, 2.725, -H),
];
const living = (sofa: [number, number, number], unit: [number, number, number], coffee: [number, number, number]) => [
  at('s', 'sofa', ...sofa), at('u', 'unit', ...unit), at('k', 'coffee', ...coffee),
  at('tv', 'tv', unit[0], unit[1], unit[2], { anchor: 'SURFACE', parentItemId: 'u', position: { x: unit[0], y: 0.58, z: unit[1] } }),
];
/** The input: sofa on the west wall facing the TV unit on the east wall, coffee 0.45 m in front, centred. */
const input = [...dining, ...living([0.4786, 4.875, H], [4.7995, 4.875, -H], [1.648, 4.875, -H])];
/** The observed fallback: sofa on the window wall facing north, TV unit on the door wall behind the dining table. */
const mess = [...dining, ...living([1.25, 6.0214, Math.PI], [2.7, 0.2005, 0], [1.25, 4.852, 0])];

describe('livingDesignerScore / livingResultWorse (never-worse guard)', () => {
  it('scores the captured input as a sound group and the fallback as clearly worse', () => {
    const a = livingDesignerScore(input, products, polygon)!;
    const b = livingDesignerScore(mess, products, polygon)!;
    expect(a.metrics.sofaTvM).toBeCloseTo(3.643, 2);
    expect(a.terms).toMatchObject({ facing: 0, sightLine: 0, coffee: 0 });
    // D4 (owner decision 2026-12-01): the 0.906 m TV (41", diagonal 1.041 m) has the preferred band 1.56-2.60 m (was a fixed 1.8-3.5 m).
    expect(a.metrics.sofaTvM).toBeLessThan(2.5 * 0.906 / 0.87 + 1.05);
    expect(a.terms.distance).toBeCloseTo(2 * (3.643 - 2.5 * 0.906 / 0.87), 2);
    expect(b.terms.sightLine).toBe(5);
    expect(b.metrics.sofaTvM).toBeGreaterThan(5);
    expect(b.score).toBeGreaterThan(a.score + 5);
    expect(livingResultWorse(a, b)).toBe(true);
    expect(livingResultWorse(b, a)).toBe(false);
    expect(livingResultWorse(a, a)).toBe(false);
  });

  it('allows a result within the margin and does not apply without a sofa or a TV', () => {
    const a = livingDesignerScore(input, products, polygon)!;
    expect(livingResultWorse(a, { ...a, score: a.score + LIVING_GUARD_MARGIN })).toBe(false);
    expect(livingResultWorse(a, { ...a, score: a.score + LIVING_GUARD_MARGIN + 0.01 })).toBe(true);
    expect(livingDesignerScore(input.filter((i) => i.productId !== 'unit' && i.productId !== 'tv'), products, polygon)).toBeUndefined();
    expect(livingDesignerScore(input.filter((i) => i.productId !== 'sofa'), products, polygon)).toBeUndefined();
    expect(livingResultWorse(undefined, livingDesignerScore(mess, products, polygon))).toBe(false);
  });

  it('charges a sofa turned away from the TV and a coffee table off its gap', () => {
    const turned = livingDesignerScore([...dining, ...living([0.4786, 4.875, 0], [4.7995, 4.875, -H], [1.648, 4.875, -H])], products, polygon)!;
    expect(turned.terms.facing).toBeGreaterThan(3);
    const far = livingDesignerScore([...dining, ...living([0.4786, 4.875, H], [4.7995, 4.875, -H], [2.148, 4.875, -H])], products, polygon)!;
    expect(far.metrics.coffeeGapM).toBeCloseTo(0.95, 2);
    expect(far.terms.coffee).toBeCloseTo(4 * 0.45, 2);
  });

  it('segmentHitsConvex: crossing, inside, and clear segments', () => {
    const square: Vec2[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    expect(segmentHitsConvex([-1, 0.5], [2, 0.5], square)).toBe(true);
    expect(segmentHitsConvex([0.2, 0.2], [0.8, 0.8], square)).toBe(true);
    expect(segmentHitsConvex([-1, 1.5], [2, 1.5], square)).toBe(false);
    expect(segmentHitsConvex([-1, 0.5], [-0.1, 0.5], [...square].reverse())).toBe(false);
  });

  it('diningGuardScore / groupsDesignerScore (joint zoning): the input pays for the dining chair 0.56 m from the TV unit, the joint plan nothing', () => {
    const a = diningGuardScore(input, products, polygon)!;
    expect(a.terms).toMatchObject({ chairFacing: 0, chairTucked: 0 });
    expect(a.metrics.zoneGapM).toBeCloseTo(0.559, 2);
    expect(a.terms.zoneGap).toBeCloseTo(2 * (0.9 - 0.559), 2);
    // The reference room's joint plan: dining at the door end, living at the window end (tv-dining-rearrange.spec.ts).
    const joint = [
      at('t', 'table', 2.65, 1.45, H), at('c1', 'chair', 1.83, 1.775, H), at('c2', 'chair', 1.83, 1.125, H),
      at('c3', 'chair', 3.47, 1.775, -H), at('c4', 'chair', 3.47, 1.125, -H),
      ...living([1.409, 4.875, H], [4.77, 4.875, -H], [2.479, 4.875, -H]),
    ];
    const total = groupsDesignerScore(joint, products, polygon)!;
    // D4: the joint plan's sofa sits 2.68 m from the 41" TV, 8 cm beyond its preferred 2.60 m: 0.16 points, nothing else.
    expect(total.score).toBeCloseTo(total.terms.distance!, 9);
    expect(total.metrics.sofaTvM).toBeCloseTo(2.683, 2);
    expect(total.terms.distance).toBeCloseTo(2 * (total.metrics.sofaTvM! - 2.5 * 0.906 / 0.87), 6);
    expect(total.metrics['dining.zoneGapM']).toBeGreaterThan(0.9);
    const before = groupsDesignerScore(input, products, polygon)!;
    expect(before.score).toBeCloseTo(livingDesignerScore(input, products, polygon)!.score + a.score, 9);
    expect(before.score).toBeGreaterThan(total.score);
  });

  // Owner decision 2026-12-01 (D5, was B3): the guard uses the shared chair-facing measure min(centre angle, side-normal angle), so the outer
  // chairs of a correctly arranged table (38-48 deg off the centre, square to their side) cost nothing, here and in the quality gate.
  it('D5: correctly arranged 6-chair (3 + 3) and 8-chair (4 + 4, 3 + 3 + 1 + 1) tables: no chairFacing in the guard or the gate', () => {
    const p = new Map([...products, ['t18', dims('yemek-masasi', 1.8, 0.9, 0.75)], ['t24', dims('yemek-masasi', 2.4, 1.0, 0.75)], ['ch', dims('sandalye', 0.45, 0.5, 0.9)]]);
    const row = (table: string, half: number, us: number[], ends = false) => [at('t', table, 2.5, 3, 0),
      ...us.flatMap((u, i) => [at(`n${i}`, 'ch', 2.5 + u, 3 - half - 0.31, 0), at(`s${i}`, 'ch', 2.5 + u, 3 + half + 0.31, Math.PI)]),
      ...(ends ? [at('e0', 'ch', 2.5 - 0.9 - 0.31, 3, H), at('e1', 'ch', 2.5 + 0.9 + 0.31, 3, -H)] : [])];
    const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: polygon, ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
    const tables = { six: row('t18', 0.45, [-0.6, 0, 0.6]), eight44: row('t24', 0.5, [-0.9, -0.3, 0.3, 0.9]), eight3311: row('t18', 0.45, [-0.6, 0, 0.6], true) };
    for (const [name, items] of Object.entries(tables)) {
      const g = diningGuardScore(items, p, polygon)!;
      expect(g.terms, name).toMatchObject({ chairFacing: 0, chairTucked: 0 });
      expect(g.metrics.chairOffDegMax, name).toBeLessThan(1e-6);
      const gate = evaluateLayoutQuality({ ...emptyScene('00000000-0000-4000-8000-000000000001'), items }, { room, products: p, mode: 'full', geometric: false });
      expect(gate.functional.violations.filter((v) => v.ruleId === 'dining.chairFacing'), name).toEqual([]);
    }
    // the old centre-only measure would have charged the outer chairs (3 points each): 4 for 3 + 3, 4 for 4 + 4
    const centreDeg = (u: number, half: number) => Math.atan2(Math.abs(u), half + 0.31) * 180 / Math.PI;
    expect(centreDeg(0.6, 0.45)).toBeGreaterThan(30);
    expect(centreDeg(0.9, 0.5)).toBeGreaterThan(30);
  });

  it('D3: a chair tucked within its limit costs nothing; past it, or where its width reaches the table corner legs, 4 points per metre', () => {
    // 1.3 m table side (z 2.4-3.7 here), 0.5 m wide chairs at z 2.725 / 3.375: their width ends 7.5 cm short of the side ends (>= 5 cm leg
    // inset), so they may tuck min(0.3 x 0.62, 0.31 - 0.05) = 0.186 m (+ 2 cm tolerance). A chair moved to z 3.42 (width 3 cm from the end)
    // may not tuck at all.
    const c1At = (under: number, z = 3.375) => diningGuardScore(input.map((i) => (i.id === 'c1' ? { ...i, position: { ...i.position, x: 2.6 - 0.31 + under, z } } : i))
      .filter((i) => i.id !== 'c2'), products, polygon)!;
    expect(c1At(0).terms.chairTucked).toBe(0);
    expect(c1At(0.08).terms.chairTucked).toBe(0);
    expect(c1At(0.08, 3.42).terms.chairTucked).toBeCloseTo(4 * 0.08, 4);
    expect(c1At(0.30, 3.05).terms.chairTucked).toBeCloseTo(4 * (0.30 - 0.186 - 0.02), 6);
  });

  it('diningGuardScore charges a chair turned away from the table and a chair pulled away from it; undefined without a table', () => {
    const turned = diningGuardScore(input.map((i) => (i.id === 'c1' ? { ...i, rotationY: -H } : i)), products, polygon)!;
    expect(turned.terms.chairFacing).toBe(3);
    const pulled = diningGuardScore(input.map((i) => (i.id === 'c1' ? { ...i, position: { ...i.position, x: 1.73 } } : i)), products, polygon)!;
    expect(pulled.metrics.chairTableGapMaxM).toBeCloseTo(0.56, 2);
    expect(pulled.terms.chairTucked).toBeCloseTo(4 * (0.56 - 0.3), 2);
    expect(diningGuardScore(input.filter((i) => i.productId !== 'table'), products, polygon)).toBeUndefined();
  });
});

describe('livingFloorCheck (absolute floor, owner run 0a300935adf86212)', () => {
  /** The run's committed living group: sofa facing the window wall, coffee table past the TV line, TV unit on the east wall at 90 deg. */
  const run = [...dining, ...living([1.375, 4.375, 0], [4.7995, 5.25, -H], [1.375, 5.5444, Math.PI])];
  /** A sound group: sofa floating 0.5 m off the west wall, TV unit on the east wall 3.12 m away, coffee 0.40 m in front, dining clear. */
  const sound = (coffeeX = 2.12) => [...dining.map((d) => ({ ...d, position: { ...d.position, z: d.position.z - 1.5 } })), ...living([1.0, 5.2, H], [4.8, 5.2, -H], [coffeeX, 5.2, -H])];

  it('fails the run\'s result on facing and coffee although the relative guard let it through', () => {
    const f = livingFloorCheck(run, products, polygon)!;
    expect(f.pass).toBe(false);
    expect(f.failures).toEqual(['facing', 'coffee']);
    expect(f.metrics.sofaTvOffDeg).toBeGreaterThan(80);
    expect(livingResultWorse(livingDesignerScore(mess, products, polygon), livingDesignerScore(run, products, polygon))).toBe(false);
  });

  it('passes a sound group and names each failed check', () => {
    const ok = livingFloorCheck(sound(), products, polygon)!;
    expect(ok).toMatchObject({ pass: true, failures: [] });
    expect(ok.metrics.sofaTvM).toBeGreaterThan(1.5);
    expect(ok.metrics.sofaTvM).toBeLessThan(3.5);
    expect(ok.metrics.coffeeGapM).toBeCloseTo(0.4, 1);
    // Coffee 0.22 m from the sofa (< 0.30) and 0.72 m (> 0.55).
    expect(livingFloorCheck(sound(1.94), products, polygon)!.failures).toEqual(['coffee']);
    expect(livingFloorCheck(sound(2.44), products, polygon)!.failures).toEqual(['coffee']);
    // Coffee behind the sofa (at the wall side).
    expect(livingFloorCheck([...sound().filter((i) => i.id !== 'k'), at('k', 'coffee', 0.25, 5.2, -H)], products, polygon)!.failures).toContain('coffee');
    // The captured input: the 41" TV 3.643 m away. D4 (owner decision 2026-12-01): its floor is 1.5-3.644 m (3.5 diagonals; was a fixed
    // 1.5-3.5 m), so the distance is functional (only outside the preferred band, which the relative guard charges).
    expect(livingFloorCheck(input, products, polygon)!).toMatchObject({ pass: true, failures: [], metrics: { sofaTvFloorMinM: 1.5, sofaTvFloorMaxM: expect.closeTo(3.6448, 3) } });
    // A 75" TV in the same spot is too close for its 2.0 m floor minimum at 1.8 m, a 32" TV too far beyond its 3.0 m floor maximum.
    const moved = (x: number) => [...sound().filter((i) => i.id !== 'u' && i.id !== 'tv' && i.id !== 'k'), ...living([1.0, 5.2, H], [x, 5.2, -H], [2.12, 5.2, -H]).filter((i) => i.id === 'u' || i.id === 'tv')];
    const tvOf = (width: number) => new Map([...products, ['tv', { ...products.get('tv')!, width }]]);
    expect(livingFloorCheck(moved(3.48), tvOf(75 * 0.0254 * 0.87), polygon)!).toMatchObject({ failures: ['distance'], metrics: { sofaTvM: expect.closeTo(1.8, 2), sofaTvFloorMinM: 2.0 } });
    expect(livingFloorCheck(moved(3.48), tvOf(43 * 0.0254 * 0.87), polygon)!.failures).toEqual([]);
    expect(livingFloorCheck(sound(), tvOf(32 * 0.0254 * 0.87), polygon)!).toMatchObject({ failures: ['distance'], metrics: { sofaTvFloorMaxM: 3.0 } });
    // The bad start: TV behind the dining table, 5.8 m off.
    expect(livingFloorCheck(mess, products, polygon)!.failures).toEqual(expect.arrayContaining(['distance', 'sightLine']));
    // A dining chair in the sight line.
    expect(livingFloorCheck([...sound(), at('c9', 'chair', 3, 5.2, 0)], products, polygon)!.failures).toEqual(['sightLine']);
    // Without a coffee table only the sofa-TV checks apply.
    expect(livingFloorCheck(sound().filter((i) => i.id !== 'k'), products, polygon)).toMatchObject({ pass: true });
  });

  it('Phase 3 decision 3: only the floor band rejects; a preferred miss passes; under conversation the TV distance is not checked', () => {
    const tvOf = (width: number) => new Map([...products, ['tv', { ...products.get('tv')!, width }]]);
    const small = tvOf(32 * 0.0254 * 0.87);
    // 43" at 3.12 m: outside its preferred band (1.64-2.73 m), inside its floor (1.5-3.82 m): passes the floor, charged by the relative score.
    const pref = livingFloorCheck(sound(), tvOf(43 * 0.0254 * 0.87), polygon)!;
    expect(pref).toMatchObject({ pass: true, failures: [] });
    expect(livingDesignerScore(sound(), tvOf(43 * 0.0254 * 0.87), polygon)!.terms.distance).toBeGreaterThan(0);
    // 32" at 3.12 m: beyond its 3.0 m far floor. tv intent (and the default): rejected; conversation: not a TV-distance requirement.
    expect(livingFloorCheck(sound(), small, polygon)!.failures).toEqual(['distance']);
    expect(livingFloorCheck(sound(), small, polygon, 'tv')!.failures).toEqual(['distance']);
    expect(livingFloorCheck(sound(), small, polygon, 'conversation')!).toMatchObject({ pass: true, failures: [], metrics: { sofaTvFloorMaxM: 3.0 } });
    // The other checks still apply under conversation (the run's facing + coffee failures).
    expect(livingFloorCheck(run, products, polygon, 'conversation')!.failures).toEqual(['facing', 'coffee']);
  });

  // AI-32 Phase 1 (design D2 section 9): on sofa + TV layouts the functional gate's seating.* floor verdict equals the legacy living floor.
  it('parity: the quality gate fails a seating.* floor exactly where livingFloorCheck fails', () => {
    const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: polygon, ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
    const layouts: Record<string, PlacedItem[]> = {
      input, mess, run, sound: sound(), coffeeNear: sound(1.94), coffeeFar: sound(2.44), coffeeBehind: [...sound().filter((i) => i.id !== 'k'), at('k', 'coffee', 0.25, 5.2, -H)],
      chairInLine: [...sound(), at('c9', 'chair', 3, 5.2, 0)], noCoffee: sound().filter((i) => i.id !== 'k'),
      turned: [...dining, ...living([0.4786, 4.875, 0], [4.7995, 4.875, -H], [1.648, 4.875, -H])],
    };
    const verdicts = Object.fromEntries(Object.entries(layouts).map(([name, items]) => {
      const gate = evaluateLayoutQuality({ ...emptyScene('00000000-0000-4000-8000-000000000001'), items }, { room, products, mode: 'full', geometric: false });
      return [name, { legacy: livingFloorCheck(items, products, polygon)!.pass, gate: !gate.functional.violations.some((v) => v.severity === 'floor' && v.ruleId.startsWith('seating.')) }];
    }));
    for (const [name, v] of Object.entries(verdicts)) expect(v.gate, name).toBe(v.legacy);
    // sound, noCoffee and (D4: functional for its 41" TV) the captured input
    expect(Object.values(verdicts).filter((v) => v.legacy)).toHaveLength(3);
  });

  it('does not apply without a sofa or a TV', () => {
    expect(livingFloorCheck(input.filter((i) => i.productId !== 'sofa'), products, polygon)).toBeUndefined();
    expect(livingFloorCheck(input.filter((i) => i.productId !== 'unit' && i.productId !== 'tv'), products, polygon)).toBeUndefined();
  });
});
