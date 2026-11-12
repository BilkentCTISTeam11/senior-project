import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, emptyScene, type PlacedItem } from '@keyif/scene-schema';
import type { ProductDims } from '../validation';
import { evaluateBedroomLayout } from './bedroomScoring';
import type { LayoutInput } from './types';

// a-bedroom of the placement bench: 4.2 x 4.8 m, door in the north wall (x 0.2-1.0, inward left), window in the east wall.
const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [4.2, 0], [4.2, 4.8], [0, 4.8]], ceilingHeight: 2.7,
  openings: [
    { id: 'entry', type: 'DOOR', wallIndex: 0, offset: 0.2, width: 0.8, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' },
    { id: 'window', type: 'WINDOW', wallIndex: 1, offset: 1.7, width: 1.4, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
  ], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
});
const dims = (productId: string, width: number, depth: number, height: number, categorySlug: string): ProductDims => ({ productId, width, depth, height, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug });
const products = new Map([
  ['bed', dims('bed', 1.72, 2.14, 1.05, 'yatak')], ['ns', dims('ns', 0.48, 0.4, 0.55, 'komodin')], ['wardrobe', dims('wardrobe', 2.2, 0.62, 2.18, 'gardirop')],
]);
const item = (id: string, productId: string, x: number, z: number, rotationY: number): PlacedItem => ({
  id, productId, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', variantId: null, assetVersion: 1 });
const PI = Math.PI;
const layout = (o: { bed?: [number, number, number]; ns?: [number, number][]; wardrobe?: [number, number] | null } = {}): PlacedItem[] => [
  item('bed', 'bed', ...(o.bed ?? [2.1, 3.71, PI])),
  ...(o.ns ?? [[0.97, 4.58], [3.23, 4.58]]).map(([x, z], i) => item(`ns${i}`, 'ns', x, z, PI)),
  ...(o.wardrobe === null ? [] : [item('wardrobe', 'wardrobe', ...(o.wardrobe ?? [0.34, 2.3]), PI / 2)]),
];
const input = (items: PlacedItem[]): LayoutInput => ({
  room, scene: { ...emptyScene('00000000-0000-4000-8000-000000000001'), items }, products, fixtures: new Map(), requests: [],
  relations: { zones: [], items: [] }, allowMoveManual: true,
});
const score = (items: PlacedItem[]) => evaluateBedroomLayout(input(items), items)!;

describe('AI-29 step 3c bedroom scoring', () => {
  it('a-bedroom golden: the input layout is cheaper than the solver result because the wardrobe crowds the door swing', () => {
    const inp = score(layout());
    const res = score(layout({ ns: [[0.95, 4.5995], [3.25, 4.5995]], bed: [2.1, 3.7295, -PI], wardrobe: [0.3105, 2.0] }));
    expect(inp.valid).toBe(true);
    expect(res.valid).toBe(true);
    expect(inp.costs.doorCrowd).toBe(0);
    expect(res.costs.doorCrowd).toBeGreaterThan(2);
    expect(inp.score).toBeLessThan(res.score);
    expect(Object.keys(inp.costs)).toEqual(['headboard', 'nightstand', 'symmetry', 'sideAccess', 'wardrobeFront', 'windowBlock', 'doorCrowd']);
    expect(Object.values(inp.costs).reduce((a, b) => a + b, 0)).toBeCloseTo(inp.score, 9);
    expect(inp.metrics.sideOpen).toBe(2);
    expect(inp.metrics.nightstandGapM).toBeLessThanOrEqual(0.1);
  });
  it('headboard: bed away from the wall or in front of the door costs, against the wall costs nothing', () => {
    expect(score(layout()).costs.headboard).toBe(0);
    expect(score(layout({ bed: [2.1, 3.0, PI], ns: [] })).costs.headboard).toBeGreaterThan(5);
  });
  it('nightstands: detached or one-sided and asymmetric cost points; flanking costs none', () => {
    expect(score(layout()).costs.nightstand).toBe(0);
    expect(score(layout({ ns: [[0.5, 4.58], [3.23, 4.58]] })).costs.nightstand).toBeGreaterThan(2);
    expect(score(layout({ ns: [[0.97, 4.58], [0.5, 4.58]] })).costs.nightstand).toBeGreaterThan(0);
    expect(score(layout({ ns: [[0.97, 4.58], [3.4, 4.58]] })).costs.symmetry).toBeGreaterThan(0.5);
  });
  it('side access: both sides free 0; a wardrobe against one side or both sides blocked costs', () => {
    expect(score(layout()).costs.sideAccess).toBe(0);
    expect(score(layout({ wardrobe: [1.0, 2.5] })).costs.sideAccess).toBeGreaterThan(1);
  });
  it('wardrobe front clearance below 0.6 m costs; window front covered by a wardrobe costs', () => {
    expect(score(layout({ wardrobe: [0.34, 2.3] })).metrics.wardrobeFrontM).toBeLessThan(0.6);
    expect(score(layout({ wardrobe: [3.85, 2.4] })).costs.windowBlock).toBeGreaterThan(0);
  });
  it('hard gate: an overlapping layout is invalid; no bed returns null; deterministic', () => {
    const overlapping = layout({ wardrobe: [1.5, 3.5] });
    expect(score(overlapping).valid).toBe(false);
    expect(evaluateBedroomLayout(input([]), [])).toBeNull();
    expect(JSON.stringify(score(layout()))).toBe(JSON.stringify(score(layout())));
  });
});
