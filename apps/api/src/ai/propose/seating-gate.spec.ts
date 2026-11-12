import { describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { ProductDims } from '@keyif/scene-engine';
import { planSeatingGroup } from './seating-group';

/** AI-29 r2 gate rule (windowBlock >= 3 is not ALREADY_GOOD while the best candidate has less), judged on injected generator costs. */
const state = vi.hoisted(() => ({ bestWindowBlock: 0, layoutWindowBlock: 0, layoutScore: 10, layoutRugRule: 0 }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('@keyif/scene-engine')>();
  const candidate = (item: PlacedItem) => ({ archetype: 'L', wallIndex: 0, score: 10, walkwayWidthM: 1, moved: false, items: [item], costs: { windowBlock: state.bestWindowBlock }, metrics: {} });
  return {
    ...real,
    seatingArchetypesWithReasons: (input: { scene: { items: PlacedItem[] } }) => ({ candidates: [candidate(input.scene.items[0]!)], reasons: [], proposals: 1, rejected: {} }),
    evaluateSeatingLayout: () => ({ valid: true, score: state.layoutScore, costs: { windowBlock: state.layoutWindowBlock, rugRule: state.layoutRugRule } }),
  };
});

const sofa: PlacedItem = { id: 's', productId: 'sofa', variantId: null, assetVersion: 1, anchor: 'FLOOR', origin: 'MANUAL', position: { x: 1, y: 0, z: 1 }, rotationY: 0 } as PlacedItem;
const products = new Map<string, ProductDims>([['sofa', { productId: 'sofa', width: 2, depth: 1, height: 0.85, categorySlug: 'kanepe', anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] } as ProductDims]]);
const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], ceilingHeight: 2.6, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
const verdict = (best: number, layout: number, score = 10, rugRule = 0) => {
  Object.assign(state, { bestWindowBlock: best, layoutWindowBlock: layout, layoutScore: score, layoutRugRule: rugRule });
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
