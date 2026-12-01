import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { SNAP_THRESHOLD } from '../snap';
import type { ProductDims } from '../validation';
import { COHESION_LIMITS } from './cohesion';
import { DESIGN_STANDARDS as DS, degToRad, tvPreferredDistanceM, type Range, type TieredRange } from './designStandards';
import { AXIS_SNAP_RAD, PAIR_OFFSETS, VIEWING_ANGLE_RAD, VIEWING_BAND } from './effective';
import { QUALITY_LIMITS } from './quality';
import { SEAT_VIEW_CAP_DEG, SEAT_VIEW_FREE_DEG } from './rules/allSeatsView';
import { evaluateRules } from './rules/evaluate';
import { ADVISED_MARGIN_M, FRONT_LEG_INSET_M, FRONT_LEG_LATERAL, OVERSIZE_M, RUG_PAST_SIDE_M, rugCoversSeatsRule } from './rules/rugCoversSeats';
import { ctxOf as kitCtx, item, PRODUCTS, rectangle } from './rules/servingTestKit';
import { TABLE_LANE_M } from './rules/tableClearance';
import { TV_CENTRE_BAND, TV_UNIT_MIN_SLACK_M, TV_UNIT_RATIO_BAND } from './rules/tv';
import { TURNED_AWAY_RAD, WALL_ANGLE_RAD, WALL_FLUSH_M, WINDOW_FRONT_M } from './scoring';
import {
  ARMCHAIR_VIEW_FREE_DEG, COFFEE_COMFORT_GAP_M, COFFEE_COMFORT_MIN_M, INTENT_WEIGHTS, LONE_BACK_MAX_M, LONE_FRONT_MIN_M, LONE_WALL_AIR_M,
  LONE_ZONE_CLEAR_M, RUG_PAST_GROUP_M, SEAT_END_CLEAR_M,
} from './seatingArchetypes';
import { COMFORT_OPTIONS } from './useZones';

const ordered = (r: Range) => r[0] <= r[1];
const within = (inner: Range, outer: Range) => outer[0] <= inner[0] && inner[1] <= outer[1];

describe('DESIGN_STANDARDS (AI-32 Phase 1, design D1)', () => {
  it('pins every number (a change here is a behaviour change: update the callers and the bench on purpose)', () => {
    expect(DS).toEqual({
      tvViewing: {
        distanceM: { floor: [1.5, 3.5], preferred: [1.8, 3.5], target: 2.0, toleranceM: 0.1 },
        distanceInDiagonals: { preferred: [1.5, 2.5], soft: [1.2, 3.5], target: 2.0, targetSlope: 1.5, widthPerDiagonal: 0.87, defaultDiagonalM: 1.4 },
        nonTvDistanceM: { preferred: [2.0, 3.0], soft: [1.6, 3.6] },
        angleDeg: { floor: 30, conversationFloor: 60, facesAwayDeg: 60, armchairFree: 20, turnedAway: 90 },
        tableToUnitM: { hardMin: 0.35, preferredMin: 0.6 },
        seatToUnitMinM: 0.5,
        sightLineBlockerMinHeightM: 1.0,
        screenCentreHeightM: [1.0, 1.2],
        unitWidthRatio: [1.3, 1.8],
        unitMinSlackM: 0.2,
      },
      coffeeTable: {
        gapM: { hard: [0.3, Number.POSITIVE_INFINITY], floor: [0.3, 0.55], preferred: [0.35, 0.5], target: 0.45, metric: [0.3, 0.6] },
        existingHardMinM: 0.25, comfortMinM: 0.4, comfortTargetM: 0.42, compactTargetM: 0.425, wideGapM: 0.9, lateralFreeM: 0.2,
        armchairMetric: { reachM: 2.5, angleDeg: 45 },
      },
      rug: {
        pastGroupPerSideM: 0.5, onSeatMaxM: 0.35, frontLegLateral: 0.35, frontLegInsetM: 0.1, solverMarginM: 0.1, advisedMarginM: 0.3,
        diningMarginM: 0.6, coverage: { metric: { coffeeShare: 0.8, sofaShare: 0.15 } },
      },
      dining: {
        chairEdgeGapM: { target: 0.06, preferredMax: 0.12, floorMax: 0.3 },
        tuckCentreOutsideEdgeM: 0.1, seatToleranceM: 0.1,
        chairFacing: { floorDeg: 30, preferredMinCos: 0.95 },
        pulloutM: { hard: 0.6, preferred: 0.75, target: 0.9 },
        laneM: 0.6, seatPitchM: 0.6, chairSpacingExtraM: 0.08,
      },
      zones: {
        separationM: { floor: 0.6, preferred: 0.9 }, placeMinGapM: 0.45,
        kitchenRun: { diningFaceGapM: 0.9, livingFaceGapM: 1.0, diningCentreFromFaceM: 1.75 }, loneSofaFrontMinM: 1.5,
      },
      circulation: { walkwayM: { hard: 0.6, comfort: 0.8, generous: 0.9 }, walkwayLadderM: [0.9, 0.8, 0.7, 0.6] },
      wall: {
        flushM: 0.02, contactM: 0.12, angleDeg: 10, sofaAgainstMaxM: 0.2, sofaFloatMinM: 0.9, loneBackMaxM: 0.05, loneWallAirM: 0.02,
        seatEndClearM: 0.3, windowFrontM: 0.4,
      },
      alignment: { axisSnapDeg: 15, orientationDeg: 10 },
      bed: {
        sideAccessM: { width: 0.6, length: 0.9, toleranceM: 0.02, stripWidthM: 0.56 },
        nightstandGapM: { target: 0.05, preferredMax: 0.1, metric: [0, 0.15] },
        nightstandHeadMetricM: 0.3, wardrobeFrontMinM: 0.6,
      },
    });
  });

  it('is deeply frozen', () => {
    expect(Object.isFrozen(DS)).toBe(true);
    expect(Object.isFrozen(DS.coffeeTable.gapM)).toBe(true);
    expect(Object.isFrozen(DS.coffeeTable.gapM.floor)).toBe(true);
    expect(Object.isFrozen(DS.circulation.walkwayLadderM)).toBe(true);
  });

  describe('tier ordering', () => {
    it('every range is ordered (min <= max)', () => {
      const t = DS.tvViewing, c = DS.coffeeTable.gapM;
      for (const r of [t.distanceM.floor, t.distanceM.preferred, t.distanceInDiagonals.preferred, t.distanceInDiagonals.soft, t.nonTvDistanceM.preferred,
        t.nonTvDistanceM.soft, t.screenCentreHeightM, t.unitWidthRatio, c.hard, c.floor, c.preferred, c.metric, DS.bed.nightstandGapM.metric] as Range[]) {
        expect(ordered(r), String(r)).toBe(true);
      }
    });
    it('TV distance: preferred inside floor, target and tolerance sane, generator band inside its soft band', () => {
      const t = DS.tvViewing;
      expect(within(t.distanceM.preferred, t.distanceM.floor)).toBe(true);
      expect(t.distanceM.target).toBeGreaterThanOrEqual(t.distanceM.floor[0]);
      expect(t.distanceM.target).toBeLessThanOrEqual(t.distanceM.floor[1]);
      expect(within(t.distanceInDiagonals.preferred, t.distanceInDiagonals.soft)).toBe(true);
      expect(t.distanceInDiagonals.target).toBeGreaterThanOrEqual(t.distanceInDiagonals.preferred[0]);
      expect(t.distanceInDiagonals.target).toBeLessThanOrEqual(t.distanceInDiagonals.preferred[1]);
      expect(within(t.nonTvDistanceM.preferred, t.nonTvDistanceM.soft)).toBe(true);
      expect(t.tableToUnitM.hardMin).toBeLessThanOrEqual(t.tableToUnitM.preferredMin);
    });
    it('viewing angles: floor <= conversation <= turned away; armchair comfort inside the floor', () => {
      const a = DS.tvViewing.angleDeg;
      expect(a.armchairFree).toBeLessThanOrEqual(a.floor);
      expect(a.floor).toBeLessThanOrEqual(a.conversationFloor);
      expect(a.conversationFloor).toBeLessThanOrEqual(a.turnedAway);
      expect(a.facesAwayDeg).toBeLessThanOrEqual(a.turnedAway);
    });
    it('coffee gap: hard <= floor <= preferred <= target nested, floor inside metric on the low side (metric stays wider, C2)', () => {
      const g: TieredRange = DS.coffeeTable.gapM;
      expect(g.hard![0]).toBeLessThanOrEqual(g.floor![0]);
      expect(within(g.preferred!, g.floor!)).toBe(true);
      expect(g.target!).toBeGreaterThanOrEqual(g.preferred![0]);
      expect(g.target!).toBeLessThanOrEqual(g.preferred![1]);
      expect(within(g.floor!, g.metric!)).toBe(true);
      const c = DS.coffeeTable;
      expect(c.existingHardMinM).toBeLessThanOrEqual(g.hard![0]);
      expect(c.comfortMinM).toBeLessThanOrEqual(c.comfortTargetM);
      for (const v of [c.comfortMinM, c.comfortTargetM, c.compactTargetM]) expect(within([v, v], g.preferred!)).toBe(true);
    });
    it('dining: chair edge gap target <= preferredMax <= floorMax; pull-out hard <= preferred <= target', () => {
      const e = DS.dining.chairEdgeGapM, p = DS.dining.pulloutM;
      expect(e.target).toBeLessThanOrEqual(e.preferredMax);
      expect(e.preferredMax).toBeLessThanOrEqual(e.floorMax);
      expect(p.hard).toBeLessThanOrEqual(p.preferred);
      expect(p.preferred).toBeLessThanOrEqual(p.target);
      expect(Math.acos(DS.dining.chairFacing.preferredMinCos) * 180 / Math.PI).toBeLessThan(DS.dining.chairFacing.floorDeg);
    });
    it('circulation: hard <= comfort <= generous; the ladder is widest first and ends at the hard minimum; zone floor = hard walkway', () => {
      const w = DS.circulation.walkwayM, l = DS.circulation.walkwayLadderM;
      expect(w.hard).toBeLessThanOrEqual(w.comfort);
      expect(w.comfort).toBeLessThanOrEqual(w.generous);
      expect(l[0]).toBe(w.generous);
      expect(l).toContain(w.comfort);
      expect(l[l.length - 1]).toBe(w.hard);
      for (let i = 1; i < l.length; i++) expect(l[i]!).toBeLessThan(l[i - 1]!);
      expect(DS.zones.separationM.floor).toBe(w.hard);
      expect(DS.zones.separationM.floor).toBeLessThanOrEqual(DS.zones.separationM.preferred);
      expect(DS.zones.placeMinGapM).toBeLessThanOrEqual(DS.zones.separationM.preferred);
    });
    it('rug and bed tiers', () => {
      expect(DS.rug.solverMarginM).toBeLessThanOrEqual(DS.rug.pastGroupPerSideM);
      const n = DS.bed.nightstandGapM;
      expect(n.target).toBeLessThanOrEqual(n.preferredMax);
      expect(n.preferredMax).toBeLessThanOrEqual(n.metric[1]);
      const s = DS.bed.sideAccessM;
      expect(s.stripWidthM).toBeCloseTo(s.width - 2 * s.toleranceM, 12);
    });
  });

  it('degToRad is bit-identical to the expressions it replaced', () => {
    expect(degToRad(30)).toBe((30 * Math.PI) / 180);
    expect(degToRad(60)).toBe(Math.PI / 3);
    expect(degToRad(90)).toBe(Math.PI / 2);
    expect(degToRad(45)).toBe((45 * Math.PI) / 180);
  });

  it('tvPreferredDistanceM: the diagonal band clipped to the metre floor', () => {
    // 1.218 m wide: diagonal 1.4 -> 2.1-3.5 m (upper end exactly at the floor)
    const mid = tvPreferredDistanceM(1.218);
    expect(mid[0]).toBeCloseTo(2.1, 9); expect(mid[1]).toBeCloseTo(3.5, 9);
    // unknown TV: the default 1.4 m diagonal
    expect(tvPreferredDistanceM(undefined)).toEqual([1.5 * 1.4, 2.5 * 1.4]);
    // a big 1.8 m TV: 3.1-5.17 clipped to 3.1-3.5; a small 0.6 m TV: 1.03-1.72 clipped to 1.5-1.72
    const big = tvPreferredDistanceM(1.8), small = tvPreferredDistanceM(0.6);
    expect(big[1]).toBe(3.5); expect(big[0]).toBeCloseTo(1.5 * 1.8 / 0.87, 9);
    expect(small[0]).toBe(1.5); expect(small[1]).toBeCloseTo(2.5 * 0.6 / 0.87, 9);
    // a huge TV whose band starts past the floor falls back to the floor
    expect(tvPreferredDistanceM(3)).toEqual([1.5, 3.5]);
  });

  describe('parity: each migrated module still exports the standards value', () => {
    it('effective.ts (solver defaults)', () => {
      expect(PAIR_OFFSETS).toMatchObject({ tuck: DS.dining.tuckCentreOutsideEdgeM, coffeeGap: DS.coffeeTable.gapM.target, viewGap: DS.tvViewing.distanceM.target,
        seatPitch: DS.dining.seatPitchM, rugMargin: DS.rug.solverMarginM, nightstandGap: DS.bed.nightstandGapM.target });
      expect(PAIR_OFFSETS).toMatchObject({ tuck: 0.1, solidSeatGap: 0.05, coffeeGap: 0.45, frontGap: 1.0, viewGap: 2.0, seatPitch: 0.6, flankGap: 0.3, rugMargin: 0.1, nightstandGap: 0.05 });
      expect(VIEWING_BAND).toEqual({ minM: 1.5, maxM: 3.5, toleranceM: 0.1 });
      expect(VIEWING_ANGLE_RAD).toBe((30 * Math.PI) / 180);
      expect(AXIS_SNAP_RAD).toBe((15 * Math.PI) / 180);
    });
    it('cohesion.ts and the solver viewing band agree (was kept equal by hand)', () => {
      expect(COHESION_LIMITS).toEqual({
        focalAngleRad: (30 * Math.PI) / 180, focalMinM: 1.5, focalMaxM: 3.5, coffeeMinM: 0.3, coffeeMaxM: 0.6, rugCoffeeShare: 0.8, rugSofaShare: 0.15,
        armchairReachM: 2.5, armchairAngleRad: (45 * Math.PI) / 180, seatToleranceM: 0.1, seatAngleRad: (30 * Math.PI) / 180, pendantReachM: 0.3,
        nightstandGapM: 0.15, nightstandHeadM: 0.3,
      });
      expect([COHESION_LIMITS.focalMinM, COHESION_LIMITS.focalMaxM]).toEqual([VIEWING_BAND.minM, VIEWING_BAND.maxM]);
    });
    it('scoring.ts, quality.ts, useZones.ts', () => {
      expect(WALL_FLUSH_M).toBe(0.02);
      expect(WALL_ANGLE_RAD).toBe((10 * Math.PI) / 180);
      expect(TURNED_AWAY_RAD).toBe(Math.PI / 2);
      expect(WINDOW_FRONT_M).toBe(0.4);
      expect(QUALITY_LIMITS).toEqual({ wallContactM: 0.12, relatedGapM: 0.6, orientationRad: (10 * Math.PI) / 180, windowFrontM: 0.4, walkwayWidthsM: [0.9, 0.8, 0.7, 0.6], densityCellM: 0.1 });
      expect(COMFORT_OPTIONS.widthM).toBe(DS.circulation.walkwayM.comfort);
    });
    it('seatingArchetypes.ts', () => {
      expect(INTENT_WEIGHTS.tv.tvConeDeg).toBe(30);
      expect(INTENT_WEIGHTS.conversation.tvConeDeg).toBe(60);
      expect([SEAT_END_CLEAR_M, COFFEE_COMFORT_GAP_M, COFFEE_COMFORT_MIN_M, ARMCHAIR_VIEW_FREE_DEG]).toEqual([0.3, 0.42, 0.4, 20]);
      expect([LONE_WALL_AIR_M, LONE_BACK_MAX_M, LONE_FRONT_MIN_M, LONE_ZONE_CLEAR_M]).toEqual([0.02, 0.05, 1.5, 0.9]);
      expect(LONE_ZONE_CLEAR_M).toBe(DS.zones.separationM.preferred);
      expect(RUG_PAST_GROUP_M).toBe(DS.rug.pastGroupPerSideM);
    });
    it('rules/*', () => {
      expect([SEAT_VIEW_FREE_DEG, SEAT_VIEW_CAP_DEG]).toEqual([30, 60]);
      expect(TABLE_LANE_M).toBe(0.6);
      expect(TV_CENTRE_BAND).toEqual([1.0, 1.2]);
      expect(TV_UNIT_RATIO_BAND).toEqual([1.3, 1.8]);
      expect(TV_UNIT_MIN_SLACK_M).toBe(0.2);
      expect([FRONT_LEG_LATERAL, FRONT_LEG_INSET_M, ADVISED_MARGIN_M]).toEqual([0.35, 0.1, 0.3]);
      // B1: the rule's caps are the generator's
      expect(RUG_PAST_SIDE_M).toBe(RUG_PAST_GROUP_M);
      expect(OVERSIZE_M).toBe(2 * RUG_PAST_GROUP_M);
    });
    it('lower layers keep their literals (they may not import layout/): validation.ts walkway and snap.ts wall snap', () => {
      const validation = readFileSync(fileURLToPath(new URL('../validation.ts', import.meta.url)), 'utf8');
      const m = /const DEFAULTS:[\s\S]*?=\s*\{\s*walkwayWidth:\s*([0-9.]+),/.exec(validation);
      expect(m, 'validation.ts DEFAULTS.walkwayWidth not found').not.toBeNull();
      expect(Number(m![1])).toBe(DS.circulation.walkwayM.hard);
      expect(SNAP_THRESHOLD).toBe(DS.wall.contactM);
    });
  });
});

describe('B1 (decided): rugCoversSeats oversize follows the generator, 0.5 m past the group per side', () => {
  const dims = (productId: string, width: number, depth: number) =>
    ({ productId, categorySlug: 'hali', width, depth, height: 0.01, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] }) as unknown as ProductDims;
  const products = new Map(PRODUCTS);
  products.set('rug-2.3x2.3', dims('rug-2.3x2.3', 2.3, 2.3));
  products.set('rug-2.4x2.4', dims('rug-2.4x2.4', 2.4, 2.4));
  products.set('rug-3.2x3.2', dims('rug-3.2x3.2', 3.2, 3.2));
  const run = (items: PlacedItem[]) => {
    const ctx = kitCtx(items, { polygon: rectangle(6, 6) });
    ctx.input.products = products;
    return evaluateRules(ctx, { 'seating.rugCoversSeats': 'shadow' }, [rugCoversSeatsRule])[0]!;
  };
  // Two facing 2.0 x 0.95 sofas: group footprint 2.0 x 3.15 m; the generator allows a rug up to 3.0 x 4.15 m.
  const facing = [item('s1', 'sofa', 2, 1, 0), item('s2', 'sofa', 2, 3.2, Math.PI)];

  it('a 2.4 x 2.4 rug (0.2 m past each side) is no longer "larger than this group" (it was with the stale + 0.3 m cap)', () => {
    const r = run([...facing, item('r', 'rug-2.4x2.4', 2, 2.1)]);
    expect(r.metrics).toMatchObject({ rugOversizeM: 0, rugOverhangM: 0, uncoveredLegs: 0 });
    expect(r.status).toBe('pass');
    expect(r.explain).toBe('The rug carries all front legs.');
  });

  it('beyond span + 2 x 0.5 the rug is oversize; the cost never changes (report-only)', () => {
    const r = run([...facing, item('r', 'rug-3.2x3.2', 2, 2.1)]);
    expect(r.metrics.rugOversizeM).toBeCloseTo(0.2, 9);
    expect(r.cost).toBe(0);
  });

  it('a rug of a fitting size that reaches more than 0.5 m past the group on one side reports rugOverhangM (rugWithinLimits per side)', () => {
    // 2.3 m rug centred at x 2.42: x 1.27..3.57 against the group x 1..3 -> 0.57 m past the right side (0.07 beyond the limit), legs still covered.
    const r = run([...facing, item('r', 'rug-2.3x2.3', 2.42, 2.1)]);
    expect(r.metrics.rugOversizeM).toBe(0);
    expect(r.metrics.rugOverhangM).toBeCloseTo(0.07, 9);
    expect(r.metrics.uncoveredLegs).toBe(0);
    expect(r.cost).toBe(0);
    expect(r.explain).toBe('The rug carries all front legs but reaches more than 0.5 m past the group on one side; it could be moved toward the group.');
    expect(run([...facing, item('r', 'rug-2.3x2.3', 2, 2.1)]).metrics.rugOverhangM).toBe(0);
  });
});
