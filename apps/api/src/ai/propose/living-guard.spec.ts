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
    expect(a.terms.distance).toBeCloseTo(2 * (3.643 - 3.5), 2);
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
    expect(total.score).toBeCloseTo(0, 6);
    expect(total.metrics['dining.zoneGapM']).toBeGreaterThan(0.9);
    const before = groupsDesignerScore(input, products, polygon)!;
    expect(before.score).toBeCloseTo(livingDesignerScore(input, products, polygon)!.score + a.score, 9);
    expect(before.score).toBeGreaterThan(total.score);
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
    // The captured input: TV 3.64 m away.
    expect(livingFloorCheck(input, products, polygon)!.failures).toEqual(['distance']);
    // The bad start: TV behind the dining table, 5.8 m off.
    expect(livingFloorCheck(mess, products, polygon)!.failures).toEqual(expect.arrayContaining(['distance', 'sightLine']));
    // A dining chair in the sight line.
    expect(livingFloorCheck([...sound(), at('c9', 'chair', 3, 5.2, 0)], products, polygon)!.failures).toEqual(['sightLine']);
    // Without a coffee table only the sofa-TV checks apply.
    expect(livingFloorCheck(sound().filter((i) => i.id !== 'k'), products, polygon)).toMatchObject({ pass: true });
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
    expect(Object.values(verdicts).filter((v) => v.legacy)).toHaveLength(2);
  });

  it('does not apply without a sofa or a TV', () => {
    expect(livingFloorCheck(input.filter((i) => i.productId !== 'sofa'), products, polygon)).toBeUndefined();
    expect(livingFloorCheck(input.filter((i) => i.productId !== 'unit' && i.productId !== 'tv'), products, polygon)).toBeUndefined();
  });
});
