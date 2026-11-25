import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlacedItem, Vec2 } from '@keyif/scene-schema';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { ProductDims } from '../../validation';
import { seatingArchetypesWithReasons } from '../seatingArchetypes';
import type { LayoutContext, LayoutInput } from '../types';
import { allSeatsViewRule, seatViewCost } from './allSeatsView';
import { evaluateRules } from './evaluate';
import { REGISTRY } from './registry';
import { createRuleCaches, type RuleContext } from './types';

const POLY: Vec2[] = [[0, 0], [4.8, 0], [4.8, 5.6], [0, 5.6]];
const dims = (productId: string, categorySlug: string, width: number, depth: number, height: number) => ({ productId, categorySlug, width, depth, height, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] });
const PRODUCTS = new Map([
  ['unit', dims('unit', 'tv-unitesi', 1.4, 0.42, 0.31)], ['tv', dims('tv', 'televizyon', 0.906, 0.298, 0.554)],
  ['sofa', dims('sofa', 'kanepe', 1.987, 0.956, 0.847)], ['arm', dims('arm', 'berjer', 0.8, 0.85, 0.85)],
] as unknown as [string, ProductDims][]);
const item = (id: string, productId: string, x: number, z: number, rotationY: number, over: Partial<PlacedItem> = {}) =>
  ({ id, productId, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'AI', ...over }) as unknown as PlacedItem;
const ctxOf = (items: PlacedItem[], context?: LayoutContext): RuleContext => ({
  input: { room: { floorPolygon: POLY, openings: [] }, products: PRODUCTS, ...(context ? { context } : {}) } as unknown as LayoutInput, items, caches: createRuleCaches(),
});
const MODES = { 'seating.allSeatsView': 'shadow' } as const;
const run = (items: PlacedItem[], locale?: 'en' | 'tr', context?: LayoutContext) => evaluateRules(ctxOf(items, context), MODES, [allSeatsViewRule], locale)[0]!;

const tv = [item('unit', 'unit', 2.4, 0.21, 0), item('tv', 'tv', 2.4, 0.21, 0, { parentItemId: 'unit', anchor: 'SURFACE' } as Partial<PlacedItem>)];
const SCREEN: Vec2 = [2.4, 0.21 + 0.298 / 2];
/** An armchair at (x, z) whose facing is turned `errDeg` away from the screen centre. */
function armchair(id: string, x: number, z: number, errDeg: number): PlacedItem {
  const toScreen = Math.atan2(SCREEN[0] - x, SCREEN[1] - z);
  return item(id, 'arm', x, z, toScreen + (errDeg * Math.PI) / 180);
}
const sofa = item('sofa', 'sofa', 2.4, 3.2, Math.PI);
const U = [...tv, sofa, armchair('a1', 0.9, 2.2, 26), armchair('a2', 3.9, 2.2, 45)];

describe('seat view cost', () => {
  it('is 0.03 per degree between 30 and 60 and flat beyond', () => {
    expect([0, 30, 31, 45, 60, 90, 180].map(seatViewCost)).toEqual([0, 0, 0.03, 0.45, 0.9, 0.9, 0.9].map((v) => expect.closeTo(v, 9)));
  });
});

describe('seating.allSeatsView (AI-31 C5)', () => {
  it('is a registered rule, active by default (owner rating 2026-11-25), that needs a TV', () => {
    expect(REGISTRY.map((r) => r.id)).toContain('seating.allSeatsView');
    expect(allSeatsViewRule).toMatchObject({ defaultMode: 'active', needs: ['tv'], rooms: ['ANY'] });
  });

  it('U with armchairs at 26 and 45 degrees: cost 0.45 (the 26 degree seat is free), worst seat 45', () => {
    const r = run(U);
    expect(r.status).toBe('penalty');
    expect(r.cost).toBeGreaterThan(0.43);
    expect(r.cost).toBeLessThan(0.47);
    expect(r.metrics.worstSeatDeg).toBeGreaterThan(44);
    expect(r.metrics.worstSeatDeg).toBeLessThan(46);
    expect(r.metrics.seatCount).toBe(3);
    expect(run(U, 'en').explain).toBe('The armchair views the screen at 45°; within 30° is comfortable.');
    expect(run(U, 'tr').explain).toBe('Koltuk ekrana 45° açıyla bakıyor; 30° içi rahattır.');
  });

  it('every seat within 30 degrees passes with cost 0', () => {
    const r = run([...tv, sofa, armchair('a1', 0.9, 2.2, 26), armchair('a2', 3.9, 2.2, 20)]);
    expect(r).toMatchObject({ status: 'pass', cost: 0 });
    expect(r.explain).toBe('Every seat views the screen within 30°.');
  });

  it('a seat beyond 60 degrees costs at most 0.9 here (the generator\'s own steps take over)', () => {
    expect(run([...tv, sofa, armchair('a1', 0.9, 2.2, 80)]).cost).toBeCloseTo(0.9, 6);
  });

  it('judges only the TV group: a chair turned away (> 90 deg), one behind the screen plane or one beyond 4.5 m is not counted', () => {
    const away = armchair('a3', 0.9, 2.2, 150);
    const far = armchair('a4', 2.4, 5.2, 45);
    const r = run([...tv, sofa, away, far]);
    expect(r).toMatchObject({ status: 'pass', cost: 0, metrics: { seatCount: 1 } });
  });

  it('is n/a for the conversation intent, and skipped without a TV', () => {
    expect(run(U, 'en', { openings: [], servingSources: [], seatingIntent: 'conversation' }).status).toBe('n/a');
    expect(run(U, 'en', { openings: [], servingSources: [] }).status).toBe('penalty');
    expect(run([sofa, armchair('a1', 0.9, 2.2, 45)])).toMatchObject({ status: 'skipped', missing: ['tv'] });
  });

  it('n/a when a TV stands but no seat does', () => {
    expect(run(tv).status).toBe('n/a');
  });

  it('matches the generator\'s seatView term (same angle) on its candidates', () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, '../__fixtures__/ai-rearrange-living.json'), 'utf8'));
    const scene = SceneDocumentSchema.parse(fixture.scene);
    const input = {
      room: RoomDocumentSchema.parse(fixture.room), scene, products: new Map((fixture.products as ProductDims[]).map((d) => [d.productId, d])), fixtures: new Map(),
      requests: scene.items.map((i) => ({ itemId: i.id, productId: i.productId, variantId: i.variantId, assetVersion: i.assetVersion, anchor: i.anchor })),
      relations: { items: [] }, allowMoveManual: true,
    } as unknown as LayoutInput;
    const generated = seatingArchetypesWithReasons(input, { designRules: { screenGlare: false, allSeatsView: true } }).candidates.slice(0, 6);
    expect(generated.some((c) => (c.costs.seatView ?? 0) > 0.3)).toBe(true);
    for (const c of generated) {
      const items = [...scene.items.filter((i) => !input.requests.some((r) => r.itemId === i.id)), ...c.items];
      const r = evaluateRules({ input, items, caches: createRuleCaches() }, MODES, [allSeatsViewRule])[0]!;
      // The rule measures to the screen's own centre, the generator to the TV unit's front plane: a fraction of a degree apart.
      expect(Math.abs(r.cost - c.costs.seatView!)).toBeLessThan(0.1);
    }
  });
});
