import { describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { ProductDims } from '@keyif/scene-engine';
import { designRuleOptions, planSeatingGroup } from './seating-group';
/** Design review 2026-11-29: the living-room quality terms ride on seating.allSeatsView. */
const QUALITY = { aimArmchairs: true, centreTvWall: true, seatEndClear: true, coffeeComfort: true } as const;

/** AI-29 r2 gate rule (windowBlock >= 3 is not ALREADY_GOOD while the best candidate has less), judged on injected generator costs. */
const state = vi.hoisted(() => ({ bestWindowBlock: 0, layoutWindowBlock: 0, layoutScore: 10, layoutRugRule: 0, bestGlare: 0, layoutGlare: 0, scoreOf: null as null | ((items: PlacedItem[]) => number), bestClearance: 0, layoutClearance: 0 }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('@keyif/scene-engine')>();
  const candidate = (item: PlacedItem) => ({ archetype: 'L', wallIndex: 0, score: 10, walkwayWidthM: 1, moved: false, items: [item], costs: { windowBlock: state.bestWindowBlock, tvGlare: state.bestGlare }, metrics: {} });
  return {
    ...real,
    seatingArchetypesWithReasons: (input: { scene: { items: PlacedItem[] } }) => ({ candidates: [candidate(input.scene.items[0]!)], reasons: [], proposals: 1, rejected: {} }),
    diningArchetypesWithReasons: (input: { scene: { items: PlacedItem[] } }) => ({
      candidates: [{ archetype: 'centred', wallIndex: 0, score: 10, walkwayWidthM: 1, items: [input.scene.items[0]!], costs: { clearance: state.bestClearance }, metrics: {}, notes: [], movementTie: 0 }],
      reasons: [], proposals: 1, rejected: {},
    }),
    evaluateDiningLayout: () => ({ valid: true, score: state.layoutScore, costs: { clearance: state.layoutClearance } }),
    evaluateSeatingLayout: (_i: unknown, items: PlacedItem[]) => ({ valid: true, score: state.scoreOf?.(items) ?? state.layoutScore, costs: { windowBlock: state.layoutWindowBlock, rugRule: state.layoutRugRule, tvGlare: state.layoutGlare } }),
  };
});

const sofa: PlacedItem = { id: 's', productId: 'sofa', variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'MANUAL', position: { x: 1, y: 0, z: 1 }, rotationY: 0 } as PlacedItem;
const products = new Map<string, ProductDims>([['sofa', { productId: 'sofa', width: 2, depth: 1, height: 0.85, categorySlug: 'kanepe', anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] } as ProductDims]]);
const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], ceilingHeight: 2.6, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
const verdict = (best: number, layout: number, score = 10, rugRule = 0, glare: [number, number] = [0, 0]) => {
  Object.assign(state, { bestWindowBlock: best, layoutWindowBlock: layout, layoutScore: score, layoutRugRule: rugRule, bestGlare: glare[0], layoutGlare: glare[1] });
  const working = { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: [sofa] };
  const plan = planSeatingGroup({ room, working, products, fixtures: new Map(), requests: [{ itemId: 's', productId: 'sofa', variantId: null, assetVersion: 1, anchor: 'FLOOR', priority: 5, essential: true }], requested: 'auto', rearrangeOnly: true, generator: true });
  return plan.gate!([{ label: 'input', items: [sofa] }]);
};

describe('AI-29 gate: windowBlock', () => {
  it('a layout within the margin is ALREADY_GOOD when it does not block a window', () => {
    expect(verdict(0, 0.5).good).toBe(true);
  });
  it('a layout with windowBlock >= 3 is not ALREADY_GOOD while the best candidate has less', () => {
    expect(verdict(0, 3).good).toBe(false);
    expect(verdict(0.3, 4.2).good).toBe(false);
  });
  it('when every candidate blocks the window the gate decides by cost as before', () => {
    expect(verdict(3.2, 4.2).good).toBe(true);
    expect(verdict(3.2, 4.2, 20).good).toBe(false);
  });
});

describe('AI-29 gate: rug rule', () => {
  it('a rug defect cannot fit inside the five-point ALREADY_GOOD margin', () => {
    expect(verdict(0, 0, 13, 3).good).toBe(false);
    expect(verdict(0, 0, 13, 0).good).toBe(true);
  });
});

describe('AI-31 D6 gate: serious screen glare', () => {
  it('a layout reflecting at least half the window light is not ALREADY_GOOD while the best candidate glares less', () => {
    expect(verdict(0, 0, 12, 0, [0, 1.25]).good).toBe(false);
    expect(verdict(0, 0, 10, 0, [0.5, 2.5]).good).toBe(false);
  });
  it('mild glare stays inside the margin, and when the best glares as much the gate decides by cost', () => {
    expect(verdict(0, 0, 11, 0, [0, 1.2]).good).toBe(true);
    expect(verdict(0, 0, 10, 0, [2.5, 2.5]).good).toBe(true);
    expect(verdict(0, 0, 16, 0, [2.5, 2.5]).good).toBe(false);
    // equal raw glare that rounds up (2.5 x 9/13 = 1.73077 -> 1.731) is still a tie
    expect(verdict(0, 0, 10, 0, [2.5 * 9 / 13, 2.5 * 9 / 13]).good).toBe(true);
  });
});

describe('AI-31 seating keeper (owner 2026-11-24): cheapest qualifying layout, ties to the input', () => {
  const moved = { ...sofa, position: { ...sofa.position, x: 2 } };
  const pick = (input: number, solver: number) => {
    verdict(0, 0);
    state.scoreOf = (items) => (items[0]!.position.x === 1 ? input : solver);
    try {
      const working = { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: [sofa] };
      const plan = planSeatingGroup({ room, working, products, fixtures: new Map(), requests: [{ itemId: 's', productId: 'sofa', variantId: null, assetVersion: 1, anchor: 'FLOOR', priority: 5, essential: true }], requested: 'auto', rearrangeOnly: true, generator: true });
      expect(plan.inputGroup).toEqual([sofa]);
      return plan.gate!([{ label: 'input', items: [sofa] }, { label: 'solver', items: [moved] }]).label;
    } finally { state.scoreOf = null; }
  };
  it('the cheaper solver result wins, a cheaper or equal input is kept', () => {
    expect(pick(12, 11)).toBe('solver');
    expect(pick(11, 11)).toBe('input');
    expect(pick(11, 13)).toBe('input');
  });
});

describe('AI-31 C4 gate: a pinched table is not ALREADY_GOOD', () => {
  const table: PlacedItem = { ...sofa, id: 't', productId: 'table' };
  const dining = new Map<string, ProductDims>([['table', { productId: 'table', width: 1.6, depth: 0.9, height: 0.75, categorySlug: 'yemek-masasi', anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] } as ProductDims]]);
  const diningVerdict = (best: number, layout: number, score = 10) => {
    Object.assign(state, { bestClearance: best, layoutClearance: layout, layoutScore: score, layoutWindowBlock: 0, bestWindowBlock: 0 });
    const working = { ...emptyScene('00000000-0000-4000-8000-000000000001'), items: [table] };
    const plan = planSeatingGroup({ room, working, products: dining, fixtures: new Map(), requests: [{ itemId: 't', productId: 'table', variantId: null, assetVersion: 1, anchor: 'FLOOR', priority: 5, essential: true }], requested: 'auto', rearrangeOnly: true, generator: true });
    return plan.gate!([{ label: 'input', items: [table] }]);
  };
  it('a pinched input is replaced (GENERATED) while the best candidate is not pinched, though its cost is inside the margin', () => {
    expect(diningVerdict(0, 2.2, 12).good).toBe(false);
  });
  it('a pinched input stays ALREADY_GOOD when the best candidate is pinched too, and an unpinched input is judged by cost as before', () => {
    expect(diningVerdict(1.4, 2.2, 12).good).toBe(true);
    expect(diningVerdict(0, 0, 12).good).toBe(true);
    expect(diningVerdict(0, 0, 20).good).toBe(false);
  });
});

describe('AI-31 C4/C5 options: conditional keys of designRuleOptions', () => {
  const env = (overrides: string, mode = 'active') => ({ AI_DESIGN_RULES: mode, AI_DESIGN_RULES_OVERRIDES: overrides });
  it('tableClearance and allSeatsView appear only when their rule is active', () => {
    // global shadow (or off) builds no options at all, an override cannot raise a rule there
    expect(designRuleOptions(env('dining.tableClearance:active,seating.allSeatsView:active', 'shadow'))).toEqual({ seating: {}, dining: {} });
    const base = designRuleOptions(env(''));
    expect(base.dining.designRules).toEqual({ servingPath: true, tableClearance: true });
    // seating.allSeatsView is active by default since the owner rating of 2026-11-25
    expect(base.seating.designRules).toEqual({ screenGlare: true, allSeatsView: true, ...QUALITY });
    expect(designRuleOptions(env('seating.allSeatsView:shadow')).seating.designRules).toEqual({ screenGlare: true });
    const on = designRuleOptions(env('dining.tableClearance:active,seating.allSeatsView:active'));
    expect(on.dining.designRules).toEqual({ servingPath: true, tableClearance: true });
    expect(on.seating.designRules).toEqual({ screenGlare: true, allSeatsView: true, ...QUALITY });
    expect(designRuleOptions(env('dining.tableClearance:shadow,seating.allSeatsView:off')).dining.designRules).toEqual({ servingPath: true });
  });
});
