import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import type { ProductDims, ValidationResult } from '../validation';
import { compareLayoutQuality, evaluateLayoutQuality, QUALITY_RULE_IDS, type QualityContext, type QualityViolation } from './functionalQuality';

/*
 * AI-32 Phase 1 (design D2 section 9): the functional quality gate. Conventions: an item faces (sin r, cos r); wall 0 is north (z = 0).
 * Living fixture (6 x 5 m): sofa 2.0 x 0.9 at (3, 4.4) facing north (front edge z 3.95), TV unit 1.6 x 0.4 at z 0.4 facing south (screen
 * front z 0.6, 3.35 m from the sofa front), TV on the unit, coffee table 1.0 x 0.6 at (3, 3.2): a 0.45 m gap.
 */
const room = (w = 6, d = 5) => RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [w, 0], [w, d], [0, d]], ceilingHeight: 2.7,
  openings: [{ id: 'entry', type: 'DOOR', wallIndex: 3, offset: 0.2, width: 0.8, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' }],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [],
});
const dims = (productId: string, width: number, depth: number, height: number, categorySlug: string, anchorType: ProductDims['anchorType'] = 'FLOOR'): ProductDims =>
  ({ productId, width, depth, height, anchorType, allowedAnchors: [anchorType], categorySlug });
const products = new Map<string, ProductDims>([
  ['sofa', dims('sofa', 2.0, 0.9, 0.85, 'kanepe')], ['armchair', dims('armchair', 0.8, 0.8, 0.8, 'koltuk')], ['bigArmchair', dims('bigArmchair', 0.9, 0.9, 0.8, 'koltuk')],
  ['coffee', dims('coffee', 1.0, 0.6, 0.4, 'sehpa')], ['unit', { ...dims('unit', 1.6, 0.4, 0.5, 'tv-unitesi'), carriesItems: true }],
  ['tv', dims('tv', 1.2, 0.08, 0.7, 'televizyon', 'SURFACE')], ['table', dims('table', 1.6, 0.9, 0.75, 'yemek-masasi')], ['longTable', dims('longTable', 2.4, 1.0, 0.75, 'yemek-masasi')], ['chair', dims('chair', 0.45, 0.5, 0.9, 'sandalye')],
  ['shelf', dims('shelf', 0.8, 0.35, 1.8, 'kitaplik')], ['plant', dims('plant', 0.4, 0.4, 0.5, 'bitki')],
  ['bed', dims('bed', 1.72, 2.14, 1.05, 'yatak')], ['ns', dims('ns', 0.48, 0.4, 0.55, 'komodin')], ['wardrobe', dims('wardrobe', 2.2, 0.62, 2.18, 'gardirop')],
]);
const PI = Math.PI;
const item = (id: string, productId: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1, ...extra });
const scene = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('00000000-0000-4000-8000-000000000001'), items });
const ctx = (o: Partial<QualityContext> = {}): QualityContext => ({ room: room(), products, mode: 'full', geometric: false, ...o });
const rules = (v: QualityViolation[], severity?: QualityViolation['severity']) => v.filter((x) => !severity || x.severity === severity).map((x) => `${x.ruleId}:${x.itemIds[0]}`).sort();
const judge = (items: PlacedItem[], o: Partial<QualityContext> = {}) => evaluateLayoutQuality(scene(items), ctx(o));

/** Screen front at z 0.6, sofa front at z 3.95: 3.35 m. Coffee 2.9-3.5 (gap 0.45 to the sofa front). */
const living = (o: { sofa?: [number, number, number]; unitZ?: number; coffee?: [number, number] | null } = {}): PlacedItem[] => {
  const unitZ = o.unitZ ?? 0.4;
  return [
    item('sofa', 'sofa', ...(o.sofa ?? [3, 4.4, PI])),
    item('unit', 'unit', 3, unitZ, 0),
    item('tv', 'tv', 3, unitZ, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: unitZ } }),
    ...(o.coffee === null ? [] : [item('coffee', 'coffee', ...(o.coffee ?? [3, 3.2]))]),
  ];
};

describe('functional quality gate: seating', () => {
  it('a sound sofa + TV + coffee layout has no violation at all', () => {
    const r = judge(living());
    expect(r.functional.violations).toEqual([]);
    expect(r.functional.ok).toBe(true);
    expect(r.metrics.groups).toBe(1);
  });
  it('focalFacing: pass / floor (sofa turned away) / comfort (an armchair that does not face the TV)', () => {
    const turned = judge(living({ sofa: [3, 4.4, PI / 2] }));
    expect(rules(turned.functional.violations, 'floor')).toContain('seating.focalFacing:sofa');
    expect(turned.functional.ok).toBe(false);
    const comfort = judge([...living(), item('arm', 'armchair', 1.65, 3.2, PI / 2)]);
    expect(rules(comfort.functional.violations, 'floor')).toEqual([]);
    expect(rules(comfort.functional.violations, 'comfort')).toContain('seating.focalFacing:arm');
  });
  // Owner decision 2026-12-01 (D4): the band follows the screen. The fixture TV is 1.2 m wide (diagonal 1.38 m, ~54"): floor 1.66-4.83 m,
  // preferred 2.07-3.45 m (clipped to the room depth ahead of the screen minus the sofa when that is shorter).
  it('focalDistance (54" TV): pass (3.35 m) / comfort (1.75 m) / floor (1.6 m, was comfort under the universal 1.5 m) / floor (1.3 m)', () => {
    const focalOf = (r: ReturnType<typeof judge>) => r.functional.violations.find((v) => v.ruleId === 'seating.focalDistance');
    expect(rules(judge(living()).functional.violations)).not.toContain('seating.focalDistance:sofa');
    const near = judge(living({ unitZ: 2.0 }));
    expect(focalOf(near)).toMatchObject({ severity: 'comfort', evidence: { unit: 'm', limit: [expect.closeTo(2.069, 2), expect.closeTo(3.448, 2)] } });
    const closer = judge(living({ unitZ: 2.15 }));
    expect(focalOf(closer)).toMatchObject({ severity: 'floor', evidence: { limit: [expect.closeTo(1.655, 2), expect.closeTo(4.828, 2)] } });
    const tooNear = judge(living({ unitZ: 2.45 }));
    expect(focalOf(tooNear)).toMatchObject({ severity: 'floor' });
    expect(focalOf(tooNear)!.evidence.measured).toBeCloseTo(1.3, 6);
  });
  it('focalDistance by screen size: a 32" TV at 2.8 m is comfort (beyond 2.03), a 75" TV at 1.75 m is floor (below 2.0); 3.35 m passes a 75"', () => {
    const withTv = (width: number, unitZ?: number) => {
      const p = new Map(products); p.set('tv', dims('tv', width, 0.08, 0.7, 'televizyon', 'SURFACE'));
      return judge(living(unitZ === undefined ? {} : { unitZ }), { products: p }).functional.violations.find((v) => v.ruleId === 'seating.focalDistance');
    };
    const inch = (d: number) => d * 0.0254 * 0.87;
    expect(withTv(inch(32), 1.15)).toMatchObject({ severity: 'comfort', evidence: { limit: [1.5, expect.closeTo(2.032, 2)] } });
    expect(withTv(inch(75), 2.0)).toMatchObject({ severity: 'floor', evidence: { limit: [2.0, 5.0] } });
    expect(withTv(inch(75))).toBeUndefined();
  });
  it('focalDistance in a shallow room: the preferred band is clipped to the depth the room offers, the floor is not', () => {
    // 3.3 m deep room, TV unit against the north wall (screen z 0.4), sofa against the south wall: 2.0 m from the screen. The room offers
    // 3.3 - 0.4 (unit) - 0.9 (sofa) = 2.0 m at most, below the 54" preferred minimum 2.07 m: preferred clipped to [2.0, 2.0].
    const shallow = [item('sofa', 'sofa', 3, 2.85, PI), item('unit', 'unit', 3, 0.2, 0),
      item('tv', 'tv', 3, 0.2, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.2 } }), item('coffee', 'coffee', 3, 1.65)];
    expect(judge(shallow, { room: room(6, 3.3) }).functional.violations.filter((v) => v.ruleId === 'seating.focalDistance')).toEqual([]);
    // the same layout in a 5 m deep room could reach the band: comfort
    expect(judge(shallow).functional.violations.find((v) => v.ruleId === 'seating.focalDistance')).toMatchObject({ severity: 'comfort' });
  });
  it('sightLine: a tall ungrouped bookcase blocks (floor), a low plant does not; a member of another group always blocks', () => {
    expect(rules(judge([...living({ coffee: null }), item('plant', 'plant', 3, 1.5)]).functional.violations)).toEqual([]);
    const shelf = judge([...living({ coffee: null }), item('shelf', 'shelf', 3, 1.5)]);
    expect(shelf.functional.violations.find((v) => v.ruleId === 'seating.sightLine')).toMatchObject({ severity: 'floor', itemIds: ['sofa', 'shelf', 'unit'] });
    const chair = judge([...living({ coffee: null }), item('table', 'table', 4.3, 1.5, PI / 2), item('c1', 'chair', 3.1, 1.5, PI / 2)]);
    expect(rules(chair.functional.violations, 'floor')).toContain('seating.sightLine:sofa');
  });
  it('seatFacesAway: an armchair turned away from both the coffee table and the TV is a floor violation', () => {
    const r = judge([...living(), item('arm', 'armchair', 1.65, 3.2, 0)]);
    expect(rules(r.functional.violations, 'floor')).toContain('seating.seatFacesAway:arm');
  });
  it('coffeeGap: floor (0.20 m), comfort (0.32 m), aesthetic (0.3 m off the sofa axis)', () => {
    const gapOf = (items: PlacedItem[]) => judge(items).functional.violations.filter((v) => v.ruleId === 'seating.coffeeGap');
    expect(gapOf(living({ coffee: [3, 3.45] }))).toMatchObject([{ severity: 'floor', itemIds: ['sofa', 'coffee'] }]);
    expect(gapOf(living({ coffee: [3, 3.33] }))).toMatchObject([{ severity: 'comfort' }]);
    expect(gapOf(living({ coffee: [3.3, 3.2] }))).toMatchObject([{ severity: 'aesthetic', evidence: { limit: 0.2 } }]);
  });
  it('an armchair-only TV group is covered (the legacy guard needed a sofa)', () => {
    const tv = [item('unit', 'unit', 3, 0.3, 0), item('tv', 'tv', 3, 0.3, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.3 } })];
    const watching = judge([...tv, item('big', 'bigArmchair', 2.5, 3.5, PI), item('arm', 'armchair', 3.6, 3.5, PI)]);
    expect(watching.functional.ok).toBe(true);
    const away = judge([...tv, item('big', 'bigArmchair', 2.5, 3.5, PI / 2), item('arm', 'armchair', 3.6, 3.5, -PI / 2)]);
    expect(away.functional.violations.some((v) => v.ruleId === 'seating.focalFacing' && v.severity === 'floor')).toBe(true);
    expect(away.functional.ok).toBe(false);
  });
  it('conversation intent: the main seat may be up to 60 deg off the TV; distance and sight line are not judged', () => {
    const r = judge(living({ sofa: [3, 4.4, PI - 0.8], coffee: null }), { seatingIntent: 'conversation' });
    expect(rules(r.functional.violations, 'floor')).toEqual([]);
    expect(rules(judge(living({ sofa: [3, 4.4, PI - 0.8], coffee: null })).functional.violations, 'floor')).toContain('seating.focalFacing:sofa');
  });
});

/** Table 1.6 x 0.9 across x at (3, tz); three chairs on each long side, 6 cm from the edge, facing it. */
const dining = (tz = 2.5, edit: (c: PlacedItem, i: number) => PlacedItem = (c) => c): PlacedItem[] => [
  item('table', 'table', 3, tz, 0),
  ...[-0.55, 0, 0.55].flatMap((u, i) => [item(`n${i}`, 'chair', 3 + u, tz - 0.76, 0), item(`s${i}`, 'chair', 3 + u, tz + 0.76, PI)]).map(edit),
];

describe('functional quality gate: dining', () => {
  it('a 3 + 3 table: the outer chairs (38 deg off the centre, square to their side) are no chairFacing violation', () => {
    const r = judge(dining());
    expect(r.functional.violations.filter((v) => v.ruleId === 'dining.chairFacing')).toEqual([]);
    expect(r.functional.ok).toBe(true);
  });
  it('chairFacing: floor (90 deg) and comfort (23 deg)', () => {
    const turn = (a: number) => judge(dining(2.5, (c) => (c.id === 'n1' ? { ...c, rotationY: a } : c))).functional.violations.filter((v) => v.ruleId === 'dining.chairFacing');
    expect(turn(PI / 2)).toMatchObject([{ severity: 'floor', itemIds: ['n1', 'table'] }]);
    expect(turn(0.4)).toMatchObject([{ severity: 'comfort' }]);
  });
  it('chairTucked: comfort at 0.26 m, floor at 0.46 m', () => {
    const out = (dz: number) => judge(dining(2.5, (c) => (c.id === 's1' ? { ...c, position: { ...c.position, z: c.position.z + dz } } : c))).functional.violations.filter((v) => v.ruleId === 'dining.chairTucked');
    expect(out(0.2)).toMatchObject([{ severity: 'comfort' }]);
    expect(out(0.4)).toMatchObject([{ severity: 'floor', itemIds: ['s1', 'table'] }]);
  });
  // Owner decision 2026-12-01 (D3): the fixture chairs stand pulled out (front 6 cm from the edge). Tucked = front 8 cm under the top
  // (centre 0.45 - 0.08 + 0.25 = 0.62 m from the table centre line). The corner chairs (u +-0.55: width ends 2.5 cm short of the side
  // ends, less than the 5 cm leg inset) may not tuck.
  const tuck = (ids: string[], under = 0.08) => (c: PlacedItem) => (ids.includes(c.id)
    ? { ...c, position: { ...c.position, z: 2.5 + Math.sign(c.position.z - 2.5) * (0.45 - under + 0.25) } } : c);
  const tucked = (ids: string[], under?: number) => judge(dining(2.5, tuck(ids, under))).functional.violations.filter((v) => v.ruleId === 'dining.chairTucked');
  it('chairTucked (D3): a permitted partial tuck is no violation; deeper than the limit or at a corner is comfort', () => {
    expect(tucked(['n1', 's1'])).toEqual([]);
    // 0.15 m is the limit (0.3 x 0.5 m chair depth) plus 2 cm tolerance: 0.16 passes, 0.2 is over-tucked
    expect(tucked(['n1'], 0.16)).toEqual([]);
    expect(tucked(['n1'], 0.2)).toMatchObject([{ severity: 'comfort', itemIds: ['n1', 'table'], evidence: { measured: expect.closeTo(-0.2, 6), limit: expect.closeTo(-0.15, 6) } }]);
    expect(tucked(['n0'])).toMatchObject([{ severity: 'comfort', itemIds: ['n0', 'table'], evidence: { limit: 0 } }]);
    // a coffee-table-height table never takes a chair seat
    const low = new Map(products); low.set('table', dims('table', 1.6, 0.9, 0.45, 'yemek-masasi'));
    expect(judge(dining(2.5, tuck(['n1'])), { products: low }).functional.violations.filter((v) => v.ruleId === 'dining.chairTucked')).toMatchObject([{ severity: 'comfort' }]);
  });
  it('chairPullout (D3): measured from the seated reference pose, so a tucked chair needs the same table-to-wall distance', () => {
    const pull = (tz: number, edit?: (c: PlacedItem) => PlacedItem) => judge(dining(tz, edit)).functional.violations.filter((v) => v.ruleId === 'dining.chairPullout' && v.itemIds[0] === 'n1');
    const tuckN1 = (tz: number) => (c: PlacedItem) => (c.id === 'n1' ? { ...c, position: { ...c.position, z: tz - 0.62 } } : c);
    // pulled out: back edge 0.70 m from the wall; tucked: 0.84 m, minus the 0.14 m travel back to the reference pose = 0.70 m
    expect(pull(1.71)[0]!.evidence.measured).toBe(0.7);
    expect(pull(1.71, tuckN1(1.71))[0]!.evidence.measured).toBe(0.7);
    expect(pull(1.2, tuckN1(1.2))).toMatchObject([{ severity: 'floor' }]);
  });
  it('chairFacing (D5): correctly arranged 8-chair tables (4 + 4 and 3 + 3 + 1 + 1) have no chairFacing violation', () => {
    const four = [item('table', 'longTable', 3, 2.5, 0), ...[-0.9, -0.3, 0.3, 0.9].flatMap((u, i) => [item(`n${i}`, 'chair', 3 + u, 2.5 - 0.81, 0), item(`s${i}`, 'chair', 3 + u, 2.5 + 0.81, PI)])];
    const ends = [...dining(), item('e0', 'chair', 3 - 1.11, 2.5, PI / 2), item('e1', 'chair', 3 + 1.11, 2.5, -PI / 2)];
    for (const layout of [four, ends, dining(2.5, tuck(['n1', 's1']))]) {
      const r = judge(layout);
      expect(r.functional.violations.filter((v) => v.ruleId === 'dining.chairFacing')).toEqual([]);
    }
  });
  it('chairPullout: the wall behind the north chairs gives floor (0.55 m blocked) or comfort (0.70 m)', () => {
    const pull = (tz: number) => judge(dining(tz)).functional.violations.filter((v) => v.ruleId === 'dining.chairPullout');
    expect(pull(1.2).map((v) => v.severity)).toEqual(['floor', 'floor', 'floor']);
    expect(pull(1.2)[0]!.evidence).toEqual({ measured: 0.55, limit: 0.6, unit: 'm' });
    expect(pull(1.71).map((v) => v.severity)).toEqual(['comfort', 'comfort', 'comfort']);
  });
});

describe('functional quality gate: zones, support, bed', () => {
  const zones = (sofaX: number) => judge([item('sofa', 'sofa', sofaX, 4.4, PI), ...dining(2.5).map((c) => ({ ...c, position: { ...c.position, x: c.position.x + 1.5 } }))])
    .functional.violations.filter((v) => v.ruleId === 'zones.separation');
  it('zones.separation: pass far apart, comfort below 0.9 m, floor below 0.6 m; itemIds start with the sorted anchor pair', () => {
    expect(zones(1.1)).toEqual([]);
    expect(zones(2.0)).toMatchObject([{ severity: 'comfort' }]);
    expect(zones(2.0)[0]!.itemIds.slice(0, 2)).toEqual(['sofa', 'table']);
    expect(zones(3.0)).toMatchObject([{ severity: 'floor' }]);
  });
  it('support.surface: a TV on the floor, or on a surface without a parent, is a floor violation', () => {
    expect(rules(judge([item('tv', 'tv', 3, 1)]).functional.violations)).toEqual(['support.surface:tv']);
    expect(rules(judge([item('tv', 'tv', 3, 1, 0, { anchor: 'SURFACE' })]).functional.violations)).toEqual(['support.surface:tv']);
  });
  const bedRoom = room(4.2, 4.8);
  const bedroom = (o: { ns?: [number, number][]; wardrobe?: [number, number] } = {}) => [
    item('bed', 'bed', 2.1, 3.71, PI), ...(o.ns ?? [[0.97, 4.58], [3.23, 4.58]]).map(([x, z], i) => item(`ns${i}`, 'ns', x, z, PI)),
    item('wardrobe', 'wardrobe', ...(o.wardrobe ?? [0.34, 2.3]), PI / 2),
  ];
  it('bed.sideAccess and bed.nightstand (exactly one bed): pass, one side blocked (comfort), a detached nightstand (comfort)', () => {
    expect(judge(bedroom(), { room: bedRoom }).functional.violations.filter((v) => v.ruleId.startsWith('bed.'))).toEqual([]);
    expect(judge(bedroom({ wardrobe: [1.0, 2.5] }), { room: bedRoom }).functional.violations.filter((v) => v.ruleId === 'bed.sideAccess')).toMatchObject([{ severity: 'comfort', evidence: { measured: 1 } }]);
    expect(judge(bedroom({ ns: [[0.5, 4.58], [3.7, 4.58]] }), { room: bedRoom }).functional.violations.filter((v) => v.ruleId === 'bed.nightstand')).toMatchObject([{ severity: 'comfort' }]);
    // Out of scope: the bed rules are not evaluated at all.
    expect(judge(bedroom({ wardrobe: [1.0, 2.5] }), { room: bedRoom, scope: new Set(['ns0']) }).functional.ignored.filter((v) => v.ruleId.startsWith('bed.'))).toEqual([]);
  });
});

describe('functional quality gate: scope, baseline and reports', () => {
  it('targeted: a preexisting violation is ignored, a new one and a worse one count, an unrelated one is out of scope', () => {
    const turnedChair = (c: PlacedItem) => (c.id === 'n1' ? { ...c, rotationY: PI / 2 } : c);
    const room8 = room(8, 9);
    const base = (coffeeZ: number) => [...living({ coffee: [3, coffeeZ] }), ...dining(7, turnedChair)];
    const run = (before: number, after: number) => evaluateLayoutQuality(scene(base(after)), { room: room8, products, mode: 'targeted', geometric: false, scope: new Set(['coffee']), baseline: scene(base(before)) });
    const same = run(3.45, 3.43); // gap 0.20 -> 0.22: as bad as before
    expect(same.functional.ok).toBe(true);
    expect(same.functional.ignored.find((v) => v.ruleId === 'seating.coffeeGap')).toMatchObject({ status: 'preexisting' });
    expect(same.functional.ignored.find((v) => v.ruleId === 'dining.chairFacing')).toMatchObject({ status: 'outOfScope' });
    expect(run(3.2, 3.45).functional.violations).toMatchObject([{ ruleId: 'seating.coffeeGap', severity: 'floor', status: 'new' }]);
    expect(run(3.45, 3.6).functional.violations).toMatchObject([{ ruleId: 'seating.coffeeGap', status: 'worse' }]);
  });
  it('targeted: the baseline report can be passed once instead of the baseline scene', () => {
    const before = scene(living({ coffee: [3, 3.45] }));
    const baselineReport = evaluateLayoutQuality(before, ctx());
    const r = evaluateLayoutQuality(scene(living({ coffee: [3, 3.44] })), ctx({ mode: 'targeted', scope: new Set(['coffee']), baselineReport }));
    expect(r.functional.ok).toBe(true);
  });
  it('full: a violation whose items all stand at their input poses is exempt; once one of them moves it counts', () => {
    const input = living({ sofa: [3, 4.4, PI / 2] });
    const at = judge(input, { baseline: scene(input) });
    expect(at.functional.ok).toBe(true);
    expect(at.functional.ignored.every((v) => v.status === 'preexisting')).toBe(true);
    const moved = judge(living({ sofa: [3.1, 4.4, PI / 2] }), { baseline: scene(input) });
    expect(moved.functional.ok).toBe(false);
  });
  it('several violations in one scene are all reported, with metrics', () => {
    const r = judge([...living({ sofa: [3, 4.4, PI / 2], coffee: [3, 3.45] }), item('shelf', 'shelf', 5.5, 3.5, 0)], { room: room(8, 9) });
    expect(new Set(r.functional.violations.filter((v) => v.severity === 'floor').map((v) => v.ruleId)).size).toBeGreaterThanOrEqual(2);
    expect(r.metrics.floorCount).toBe(r.functional.violations.filter((v) => v.severity === 'floor').length);
    expect(r.metrics.floorExcess).toBeGreaterThan(0);
    expect(r.metrics.ms).toBeGreaterThanOrEqual(0);
    expect(QUALITY_RULE_IDS).toContain(r.functional.violations[0]!.ruleId);
  });
  it('geometric and functional are separate: a BLOCK issue only fails geometric; compareLayoutQuality ranks geometric first', () => {
    const validation: ValidationResult = { ok: false, issues: [{ code: 'ITEM_OVERLAP', severity: 'BLOCK', itemIds: ['sofa'], message: 'x' }], clearances: [] };
    const blocked = judge(living(), { geometric: { validation, unreachableOpeningIds: ['entry'] } });
    expect(blocked.geometric).toEqual({ ok: false, issues: [{ code: 'ITEM_OVERLAP', itemIds: ['sofa'] }, { code: 'UNREACHABLE_OPENING', itemIds: ['entry'] }] });
    expect(blocked.functional.ok).toBe(true);
    const clean = judge(living());
    const floorFail = judge(living({ sofa: [3, 4.4, PI / 2] }));
    expect(clean.geometric.ok).toBe(true);
    expect(compareLayoutQuality(floorFail, blocked)).toBeLessThan(0);
    expect(compareLayoutQuality(clean, floorFail)).toBeLessThan(0);
    expect(compareLayoutQuality(clean, clean)).toBe(0);
    // Without a precomputed check the gate validates the scene itself.
    expect(evaluateLayoutQuality(scene(living()), { room: room(), products, mode: 'full' }).geometric.ok).toBe(true);
  });
});
