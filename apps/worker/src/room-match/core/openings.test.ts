import { RoomDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { finishFor, openingProposals, type OpeningProduct } from './openings.js';

const room = (openings: unknown[], extra: Record<string, unknown> = {}) =>
  RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.6, openings, ...extra });
const door = (id: string, over: Record<string, unknown> = {}) => ({ id, wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT', ...over });
const win = (id: string, over: Record<string, unknown> = {}) => ({ id, wallIndex: 1, type: 'WINDOW', width: 1.4, height: 1.2, sillHeight: 0.9, offset: 1, ...over });
const dp = (productId: string, width: number, height: number, operation: OpeningProduct['spec']['operation'] = 'SINGLE_LEAF', type: 'DOOR' | 'WINDOW' = 'DOOR', extra: Partial<OpeningProduct['spec']> = {}): OpeningProduct => ({
  productId, width, height, spec: { openingType: type, operation, ...extra },
});

describe('opening proposals (M9-4 P2)', () => {
  it('window finish: below 1.2 m is SINGLE, from 1.2 m DOUBLE, fixed glazing SINGLE; a plain door has none, folding glazing is GLAZED', () => {
    expect(finishFor({ type: 'WINDOW', width: 1.19 }, 'WINDOW')?.style).toBe('SINGLE');
    expect(finishFor({ type: 'WINDOW', width: 1.1996 }, 'WINDOW')?.style).toBe('DOUBLE'); // 119.96 cm is 120 cm
    expect(finishFor({ type: 'WINDOW', width: 1.194 }, 'WINDOW')?.style).toBe('SINGLE');
    expect(finishFor({ type: 'WINDOW', width: 1.2 }, 'WINDOW')?.style).toBe('DOUBLE');
    expect(finishFor({ type: 'WINDOW', width: 2 }, 'FIXED_GLAZING')?.style).toBe('SINGLE');
    expect(finishFor({ type: 'DOOR', width: 0.9 }, 'DOOR')).toBeUndefined();
    expect(finishFor({ type: 'DOOR', width: 2 }, 'FOLDING_GLAZING')).toMatchObject({ style: 'GLAZED', reasonCode: 'FOLDING_GLAZED' });
  });

  it('lists doors and windows, never passages; sizes are centimetres; keys are o-<id>', () => {
    const { items, skipped } = openingProposals(room([door('d1'), win('w1'), { id: 'p1', wallIndex: 2, type: 'OPENING', width: 1, height: 2.1, sillHeight: 0, offset: 1 }]), []);
    expect(skipped).toBe(0);
    expect(items.map((i) => i.key)).toEqual(['o-d1', 'o-w1']);
    expect(items[0]).toMatchObject({ openingId: 'd1', type: 'DOOR', kind: 'DOOR', widthCm: 90, heightCm: 210, sillCm: 0, candidates: [] });
    expect(items[1]).toMatchObject({ type: 'WINDOW', widthCm: 140, heightCm: 120, sillCm: 90, finish: { style: 'DOUBLE' } });
    expect(items[0]!.reasonCode).toBe('NO_PRODUCT');
  });

  it('offers EXACT before FIT, ordered by size error, never RESIZE or another type, at most 3', () => {
    const products = [
      dp('p-exact', 0.9, 2.1), dp('p-fit-b', 0.93, 2.1), dp('p-fit-a', 0.92, 2.1), dp('p-fit-c', 0.9, 2.14), dp('p-far', 1.1, 2.1),
      dp('p-window', 0.9, 2.1, 'FIXED', 'WINDOW'),
    ];
    const { items } = openingProposals(room([door('d1')]), products);
    expect(items[0]!.candidates.map((c) => c.productId)).toEqual(['p-exact', 'p-fit-a', 'p-fit-b']);
    expect(items[0]!.candidates[0]).toMatchObject({ fit: 'EXACT', dWidthCm: 0, dHeightCm: 0, edits: [] });
    expect(items[0]!.candidates[1]).toMatchObject({ fit: 'FIT', dWidthCm: 2, edits: ['SIZE', 'OFFSET'] });
    expect(items[0]!.reasonCode).toBe('EXACT_PRODUCT');
  });

  it('a boundary: 5 cm is a fit, 5.5 cm is not', () => {
    const { items } = openingProposals(room([door('d1')]), [dp('p5', 0.95, 2.1), dp('p55', 0.955, 2.1)]);
    expect(items[0]!.candidates.map((c) => c.productId)).toEqual(['p5']);
    expect(items[0]!.reasonCode).toBe('FIT_PRODUCT');
  });

  it('edits: an exact product on a door with no swing only adds a default swing; a product with its own sill adds SILL; a recentre adds OFFSET', () => {
    const exact = openingProposals(room([door('d1', { swing: 'NONE' })]), [dp('p', 0.9, 2.1)]).items[0]!.candidates[0]!;
    expect(exact).toMatchObject({ fit: 'EXACT', edits: ['SWING'] });
    const sill = openingProposals(room([door('d2')]), [dp('s', 0.9, 2.1, 'SINGLE_LEAF', 'DOOR', { sillHeight: 0.02 })]).items[0]!.candidates[0]!;
    expect(sill.edits).toEqual(['SILL']);
    const fit = openingProposals(room([door('d3')]), [dp('f', 0.94, 2.1)]).items[0]!.candidates[0]!;
    expect(fit.edits).toEqual(['SIZE', 'OFFSET']);
  });

  it('operation filter: a sliding door kind takes sliding products only, a plain door hinged ones only, folding glazing none', () => {
    const products = [dp('hinged', 0.9, 2.1), dp('slide', 0.9, 2.1, 'SLIDING', 'DOOR', { slideMode: 'IN_FRAME' })];
    expect(openingProposals(room([door('d1')]), products).items[0]!.candidates.map((c) => c.productId)).toEqual(['hinged']);
    expect(openingProposals(room([door('d2', { kind: 'SLIDING_DOOR' })]), products).items[0]!.candidates.map((c) => c.productId)).toEqual(['slide']);
    const folding = openingProposals(room([door('d3', { kind: 'FOLDING_GLAZING' })]), products).items[0]!;
    expect(folding.candidates).toEqual([]);
    expect(folding).toMatchObject({ reasonCode: 'FOLDING_NO_PRODUCT', finish: { style: 'GLAZED' } });
    expect(openingProposals(room([win('w9', { kind: 'FOLDING_GLAZING' })]), [dp('tilt', 1.4, 1.2, 'TILT_TURN', 'WINDOW')]).items[0]).toMatchObject({ candidates: [], reasonCode: 'FOLDING_NO_PRODUCT' });
  });

  it('windows: fixed panes rank last (first for fixed glazing); there is no glass question in the proposal until G1', () => {
    const products = [dp('fixed', 1.4, 1.2, 'FIXED', 'WINDOW'), dp('tilt', 1.4, 1.2, 'TILT_TURN', 'WINDOW')];
    const plain = openingProposals(room([win('w1'), door('d1')]), products).items;
    expect(plain[0]!.candidates.map((c) => c.productId)).toEqual(['tilt', 'fixed']);
    expect(JSON.stringify(plain)).not.toMatch(/question|glass/);
    expect(openingProposals(room([win('w2', { kind: 'FIXED_GLAZING' })]), products).items[0]!.candidates.map((c) => c.productId)).toEqual(['fixed', 'tilt']);
  });

  it('a window keeps its sill: a product taller than the space under the ceiling is blocked and not offered', () => {
    const tall = dp('tall', 1.4, 1.75, 'TILT_TURN', 'WINDOW');
    expect(openingProposals(room([win('w1', { height: 1.7 })]), [tall]).items[0]!.candidates).toEqual([]);
  });

  it('a low-confidence opening gets no products', () => {
    const { items } = openingProposals(room([door('d1', { captureConfidence: 'low' })]), [dp('p', 0.9, 2.1)]);
    expect(items[0]).toMatchObject({ candidates: [], reasonCode: 'LOW_CONFIDENCE' });
  });

  it('a SURFACE sliding product fits on its clear (hole) size, not the outer size', () => {
    const barn = dp('barn', 1.1, 2.2, 'SLIDING', 'DOOR', { slideMode: 'SURFACE', clearWidth: 0.9, clearHeight: 2.1 });
    const { items } = openingProposals(room([door('d1', { kind: 'SLIDING_DOOR', offset: 1.5 })]), [barn]);
    expect(items[0]!.candidates[0]).toMatchObject({ productId: 'barn', fit: 'EXACT', dWidthCm: 0, dHeightCm: 0 });
  });

  it('skips an opening whose key is not a decision id or collides with a captured object id, and counts it', () => {
    const { items, skipped } = openingProposals(room([door('has space'), door('d1'), door('d2')]), [], new Set(['o-d2']));
    expect(items.map((i) => i.openingId)).toEqual(['d1']);
    expect(skipped).toBe(2);
  });

  it('is deterministic and holds no names, urls or world coordinates', () => {
    const r = room([door('d1'), win('w1')]);
    const products = [dp('b', 0.9, 2.1), dp('a', 0.9, 2.1)];
    const one = JSON.stringify(openingProposals(r, products));
    expect(JSON.stringify(openingProposals(r, [...products].reverse()))).toBe(one);
    expect(one).not.toMatch(/https?:|name|position/);
  });

  it('ranking: an operable window that fits within 5 cm outranks an exact fixed pane; a duplicate opening id is skipped', () => {
    const products = [dp('fixed-exact', 1.4, 1.2, 'FIXED', 'WINDOW'), dp('tilt-fit', 1.43, 1.2, 'TILT_TURN', 'WINDOW')];
    expect(openingProposals(room([win('w1')]), products).items[0]!.candidates.map((c) => c.productId)).toEqual(['tilt-fit', 'fixed-exact']);
    const dup = openingProposals(room([win('w1'), win('w1', { offset: 3 })]), []);
    expect(dup.items).toHaveLength(1);
    expect(dup.skipped).toBe(1);
  });
});
