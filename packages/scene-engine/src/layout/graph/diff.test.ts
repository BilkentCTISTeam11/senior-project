import { describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import type { ProductDims } from '../../validation';
import { diffQualityReports, type LegacyDiffContext } from './diff';
import { bothReports, dims, E7_CASES, FQ_CASES, FQ_PRODUCTS, item, LG_CASES, PI, room, scene, type ParityCase } from './evaluate.fixture';
import { DEFAULT_GRAPH_OPTIONS, LEGACY_GRAPH_OPTIONS, type DiffReason } from './types';

/*
 * AI-33 Phase 2 (design 5.4, 8.5 I4): legacy vs graph shadow diff. With the Phase 2 defaults every differing key must be explained by a
 * documented intentional difference (unexplained = 0 on every fixture), and each intentional difference is shown on a minimal scene whose
 * difference disappears with the corresponding LEGACY_GRAPH_OPTIONS setting.
 */

const ctxOf = (c: ParityCase): LegacyDiffContext => ({ scene: scene(c.items), room: c.room ?? room(), products: c.products, ...(c.relations ? { relations: c.relations } : {}) });
const diffOf = (c: ParityCase, withCtx = true) => {
  const { legacy, graph, g, e } = bothReports(c);
  return diffQualityReports(legacy, graph, g, e, withCtx ? ctxOf(c) : undefined);
};
const reasons = (c: ParityCase, withCtx = true) => [...new Set(diffOf(c, withCtx).intentional.map((x) => x.reason))].sort();
const products = (extra: [string, ProductDims][]) => new Map([...FQ_PRODUCTS, ...extra]);
const living = (): PlacedItem[] => [
  item('sofa', 'sofa', 3, 4.4, PI), item('unit', 'unit', 3, 0.4, 0),
  item('tv', 'tv', 3, 0.4, 0, { anchor: 'SURFACE', parentItemId: 'unit', position: { x: 3, y: 0.5, z: 0.4 } }), item('coffee', 'coffee', 3, 3.2),
];

/** One minimal scene per intentional difference (default options), and the option that removes it. */
const EXAMPLES: Record<DiffReason, { c: ParityCase; legacySetting: Partial<typeof DEFAULT_GRAPH_OPTIONS> }> = {
  // A koltuk 3.5 m from the coffee table, next to a floor lamp, turned to the wall: legacy puts it in the TV group (largest seating group)
  // and flags seatFacesAway (floor) + focalFacing (comfort); the graph makes it a reading corner (near:readingSeat>lamp), no seating rule.
  ARMCHAIR_REASSIGNED: {
    c: { items: [...living(), item('arm', 'armchair', 7.4, 0.6, PI / 2), item('lamp', 'lamp', 7.6, 1.4)], room: room(8, 5), products: products([['lamp', dims('lamp', 0.52, 0.52, 1.72, 'lambader')]]), options: DEFAULT_GRAPH_OPTIONS },
    legacySetting: { armchairBinding: 'legacyLargest' },
  },
  // 3 + 3 table, the corner chair n0 turned to the table centre (36 deg off its side normal). Legacy (D5, FQ since 2026-12-01) measures
  // min(angle to the centre, angle to the side normal) = 0 deg: no violation. The graph measures the bound side's normal: 36 deg > 30 floor.
  CHAIR_FACING_SIDE_NORMAL: {
    c: { items: FQ_CASES.dining33!.items.map((c) => (c.id === 'n0' ? { ...c, rotationY: Math.atan2(0.55, 0.76) } : c)), products: FQ_PRODUCTS, options: DEFAULT_GRAPH_OPTIONS },
    legacySetting: { chairFacing: 'legacyMin' },
  },
  // A table lamp catalogued SURFACE that may also stand on the floor (allowedAnchors SURFACE + FLOOR), placed on the floor: legacy floor
  // support.surface (any SURFACE-catalogued item on FLOOR), the graph accepts it (only a forbidden floor or a missing host breaches).
  SUPPORT_FLOOR_ALLOWED: {
    c: { items: [item('lampT', 'lampT', 3, 2.5)], products: products([['lampT', dims('lampT', 0.3, 0.3, 0.5, 'masa-lambasi', 'SURFACE', { allowedAnchors: ['SURFACE', 'FLOOR'] })]]), options: DEFAULT_GRAPH_OPTIONS },
    legacySetting: { supportStrict: true },
  },
  // Two tables with 4 chairs each: legacy joins all 8 chairs to the larger table, so the chairs of the smaller one fail facing / tucked
  // against a table 3 m away; the graph's capacity assignment (baseline proximity breaks the role tie) keeps them at their own table.
  SEAT_REASSIGNED: {
    c: { items: [...fourAt('a', 'table', 1.6, 2.5), ...fourAt('b', 'bigTable', 5.0, 2.5)], room: room(8, 5), products: products([['bigTable', dims('bigTable', 1.8, 0.9, 0.75, 'yemek-masasi')]]), options: DEFAULT_GRAPH_OPTIONS },
    legacySetting: { seatBinding: 'legacyLargest' },
  },
  // Two sofas, two TV units. Sofa B looks at unit 1 slightly better than at unit 2, so legacy best view gives both sofas unit 1 (B
  // non-primary, no floor rule); the graph's matching gives B unit 2 (A keeps unit 1), and B is 31 deg off it: focalFacing floor.
  FOCAL_REASSIGNED: {
    c: { items: [item('u1', 'unit', 2, 0.3, 0), item('u2', 'unit', 6, 0.3, 0), item('sofaA', 'sofa', 2, 4.0, PI), item('sofaB', 'sofa', 3.9, 4.0, PI)], room: room(8, 5), products: FQ_PRODUCTS, options: DEFAULT_GRAPH_OPTIONS },
    legacySetting: { focalBinding: 'legacyBestView' },
  },
  // An unregistered SURFACE product on the floor: legacy floor support.surface; the graph's heuristic role caps it at comfort.
  HEURISTIC_ROLE: {
    c: { items: [item('odd', 'odd', 3, 2.5)], products: products([['odd', dims('odd', 0.3, 0.3, 0.3, 'bilinmeyen-dekor', 'SURFACE')]]), options: DEFAULT_GRAPH_OPTIONS },
    legacySetting: {},
  },
  // Two sofas and one coffee table in front of the smaller one: legacy's kind table gives the coffee to the largest seating group (gap
  // and faces-away floors for the big sofa); the graph binds it to the nearest anchor at baseline.
  MEMBER_REASSIGNED: {
    c: { items: [item('big', 'sofa', 1.5, 4.4, PI), item('small', 'smallSofa', 5.5, 4.4, PI), item('coffee', 'coffee', 5.5, 3.25)], room: room(8, 5), products: products([['smallSofa', dims('smallSofa', 1.6, 0.9, 0.85, 'kanepe')]]), options: DEFAULT_GRAPH_OPTIONS },
    legacySetting: { armchairBinding: 'legacyLargest' },
  },
};
function fourAt(prefix: string, productId: string, x: number, z: number): PlacedItem[] {
  const spots: [number, number, number][] = [[-0.4, -0.7, 0], [0.4, -0.7, 0], [-0.4, 0.7, PI], [0.4, 0.7, PI]];
  return [item(`${prefix}table`, productId, x, z), ...spots.map(([dx, dz, r], i) => item(`${prefix}chair${i + 1}`, 'chair', x + dx, z + dz, r))];
}

describe('shadow diff: every difference is a documented intentional one (design 5.4, I4)', () => {
  const all = { ...FQ_CASES, ...LG_CASES, ...E7_CASES };
  it.each(Object.entries(all))('default options, %s: unexplained = 0 (with and without the legacy context)', (_name, c) => {
    const d = { ...c, options: DEFAULT_GRAPH_OPTIONS };
    expect(diffOf(d, true).unexplained).toEqual([]);
    expect(diffOf(d, false).unexplained).toEqual([]);
  });
  it.each(Object.entries(all))('legacy options, %s: no difference at all', (_name, c) => {
    const d = diffOf(c);
    expect(d.onlyLegacy.length + d.onlyGraph.length + d.severityChanged.length).toBe(0);
    expect(d.same).toBe(bothReports(c).legacy.functional.violations.length);
  });
  it('the Phase 2 defaults change only these fixtures, each for a documented reason (TV unit joins its seating group: separation solids)', () => {
    const changed = Object.entries(all).map(([name, c]) => [name, reasons({ ...c, options: DEFAULT_GRAPH_OPTIONS })] as const).filter(([, r]) => r.length);
    expect(Object.fromEntries(changed)).toEqual({ chairBlocks: ['FOCAL_REASSIGNED'], input: ['FOCAL_REASSIGNED'], turned: ['FOCAL_REASSIGNED'] });
  });
});

describe('shadow diff: documented intentional differences, one example each', () => {
  it.each(Object.entries(EXAMPLES))('%s', (reason, { c, legacySetting }) => {
    for (const withCtx of [true, false]) {
      const d = diffOf(c, withCtx);
      expect(d.unexplained, `${reason} ctx=${withCtx}`).toEqual([]);
      expect(d.intentional.length, `${reason} ctx=${withCtx}`).toBeGreaterThan(0);
      expect(d.intentional.every((x) => x.reason === reason), `${reason} ctx=${withCtx}: ${JSON.stringify(d.intentional)}`).toBe(true);
    }
    // The documented legacy setting removes the difference (HEURISTIC_ROLE has none: legacy has no roles).
    if (Object.keys(legacySetting).length) {
      const d = diffOf({ ...c, options: { ...DEFAULT_GRAPH_OPTIONS, ...legacySetting } });
      expect(d.intentional.filter((x) => x.reason === reason), reason).toEqual([]);
    }
  });
  it('examples in numbers', () => {
    const keys = (r: DiffReason) => { const d = diffOf(EXAMPLES[r].c); return [...d.onlyLegacy.map((k) => `L ${k}`), ...d.onlyGraph.map((k) => `G ${k}`), ...d.severityChanged.map((k) => `S ${k}`)].sort(); };
    const chairs = (rule: string) => [1, 2, 3, 4].map((n) => `L dining.${rule}|achair${n}|floor`);
    expect(keys('ARMCHAIR_REASSIGNED')).toEqual(['L seating.focalFacing|arm|comfort', 'L seating.seatFacesAway|arm|floor']);
    expect(keys('CHAIR_FACING_SIDE_NORMAL')).toEqual(['G dining.chairFacing|n0|floor']);
    expect(keys('SUPPORT_FLOOR_ALLOWED')).toEqual(['L support.surface|lampT|floor']);
    expect(keys('SEAT_REASSIGNED')).toEqual([...chairs('chairFacing'), ...chairs('chairTucked')]);
    // Legacy: sofa B shares unit 1 (non-primary: comfort only). Graph: B owns unit 2 (primary): floor facing + comfort distance.
    expect(keys('FOCAL_REASSIGNED')).toEqual(['G seating.focalDistance|sofaB|comfort', 'S seating.focalFacing|sofaB|comfort>floor']);
    expect(keys('HEURISTIC_ROLE')).toEqual(['S support.surface|odd|floor>comfort']);
    expect(keys('MEMBER_REASSIGNED')).toEqual(['L seating.coffeeGap|big|floor', 'L seating.seatFacesAway|big|floor']);
    // The 3 + 3 table's outer chairs (square to their side, 36 deg off the centre) pass both measures.
    expect(diffOf({ ...FQ_CASES.dining33!, options: DEFAULT_GRAPH_OPTIONS }).intentional).toEqual([]);
    // The same corner chair under LEGACY options: legacy min measure, no violation on either side.
    expect(bothReports({ ...EXAMPLES.CHAIR_FACING_SIDE_NORMAL.c, options: LEGACY_GRAPH_OPTIONS }).graph.functional.violations.filter((v) => v.ruleId === 'dining.chairFacing')).toEqual([]);
  });
});
