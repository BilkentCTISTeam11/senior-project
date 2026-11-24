import type { PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { ProductDims } from '../../validation';
import { evaluateRules } from './evaluate';
import { REGISTRY } from './registry';
import { rugCoversSeatsRule } from './rugCoversSeats';
import { ctxOf as kitCtx, item, PRODUCTS, rectangle } from './servingTestKit';

const dims = (productId: string, categorySlug: string, width: number, depth: number, height: number) =>
  ({ productId, categorySlug, width, depth, height, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'] }) as unknown as ProductDims;
const products = new Map(PRODUCTS);
products.set('rug-1.6x1.2', dims('rug-1.6x1.2', 'hali', 1.6, 1.2, 0.01));
products.set('rug-2.4x2.4', dims('rug-2.4x2.4', 'hali', 2.4, 2.4, 0.01));
products.set('rug-2.4x1.2', dims('rug-2.4x1.2', 'hali', 2.4, 1.2, 0.01));
const ctxOf = (items: PlacedItem[]) => {
  const ctx = kitCtx(items, { polygon: rectangle(6, 6) });
  ctx.input.products = products;
  return ctx;
};
const MODES = { 'seating.rugCoversSeats': 'shadow' } as const;
const run = (items: PlacedItem[], locale?: 'en' | 'tr') => evaluateRules(ctxOf(items), MODES, [rugCoversSeatsRule], locale)[0]!;

/** Two facing sofas (2.0 x 0.95): front legs at x 2 +- 0.7, z 1.375 and z 2.825, so the leg box is 1.4 x 1.45 m. */
const facing = [item('s1', 'sofa', 2, 1, 0), item('s2', 'sofa', 2, 3.2, Math.PI)];

describe('seating.rugCoversSeats (AI-31 C2b)', () => {
  it('is registered as a shadow, needs-nothing, any-room rule', () => {
    expect(REGISTRY.map((r) => r.id)).toContain('seating.rugCoversSeats');
    expect(rugCoversSeatsRule).toMatchObject({ defaultMode: 'shadow', needs: [], rooms: ['ANY'] });
  });

  it('not applicable without a seat, without a rug or with a far rug', () => {
    expect(run([item('r', 'rug', 2, 2)]).status).toBe('n/a');
    expect(run(facing).status).toBe('n/a');
    expect(run([...facing, item('r', 'rug', 5.2, 5.2)]).status).toBe('n/a'); // 2.0 x 1.4 far from both sofas
  });

  it('a rug that carries every front leg passes with cost 0', () => {
    const r = run([...facing, item('r', 'rug-2.4x2.4', 2, 2.1)]);
    expect(r).toMatchObject({ status: 'pass', cost: 0, metrics: { uncoveredLegs: 0, legCount: 4, rugUndersizeM: 0, advisedLongM: 0 } });
    expect(r.explain).toBe('The rug carries all front legs.');
  });

  it('a rug that is large enough but misplaced: uncovered legs, no undersize, "could be moved"', () => {
    // one sofa, rug 2.0 x 1.4 shifted so the left front leg (x 1.3) lies outside it (rug x 2.1..4.1).
    const r = run([item('s1', 'sofa', 2, 1, 0), item('r', 'rug', 3.1, 1.9)]);
    expect(r.status).toBe('penalty');
    expect(r.metrics).toMatchObject({ uncoveredLegs: 1, legCount: 2, rugUndersizeM: 0, advisedLongM: 0 });
    expect(r.cost).toBeCloseTo(0.35, 9);
    expect(r.explain).toBe('The rug could be moved to carry all front legs.');
    expect(run([item('s1', 'sofa', 2, 1, 0), item('r', 'rug', 3.1, 1.9)], 'tr').explain).toBe('Halı tüm ön ayakları taşıyacak şekilde kaydırılabilir.');
  });

  it('the turn with the smaller shortfall counts (leg box 1.4 x 1.45 against a 1.6 x 1.2 rug: 0.25 as is, 0.2 turned)', () => {
    const r = run([...facing, item('r', 'rug-1.6x1.2', 2, 2.1)]);
    expect(r.metrics.rugUndersizeM).toBeCloseTo(0.2, 9);
    expect(r.metrics.uncoveredLegs).toBe(4);
    expect(r.cost).toBeCloseTo(1.4, 9);
    // advised: only the axis that falls short grows (turned rug: its 1.2 axis against the 1.4 leg span -> ceil(1.7) = 1.7); the 1.6 axis fits and stays
    expect(r.metrics.advisedLongM).toBeCloseTo(1.7, 9);
    expect(r.metrics.advisedShortM).toBeCloseTo(1.6, 9);
    expect(r.explain).toBe('The rug is small for this group; a rug of about 1.7 x 1.6 m would carry all front legs.');
    expect(run([...facing, item('r', 'rug-1.6x1.2', 2, 2.1)], 'tr').explain).toMatch(/^Halı bu grup için küçük; yaklaşık 1\.7 x 1\.6 m/);
  });

  it('a rug turned a quarter is judged in its own frame', () => {
    const a = run([...facing, item('r', 'rug-1.6x1.2', 2, 2.1)]);
    const b = run([...facing, item('r', 'rug-1.6x1.2', 2, 2.1, Math.PI / 2)]);
    expect(b.metrics.rugUndersizeM).toBeCloseTo(a.metrics.rugUndersizeM!, 9);
  });

  it('only the axis that falls short is enlarged: a 2.4 x 1.2 rug under the 1.4 x 1.45 leg box keeps its 2.4 axis', () => {
    const r = run([...facing, item('r', 'rug-2.4x1.2', 2, 2.1)]);
    expect(r.metrics.rugUndersizeM).toBeCloseTo(0.2, 9);
    expect(r.metrics.advisedLongM).toBeCloseTo(2.4, 9);
    expect(r.metrics.advisedShortM).toBeCloseTo(1.7, 9);
  });

  it('a seat of another seating area is not part of the rug group; a seat next to a group seat is, transitively', () => {
    const far = run([...facing, item('r', 'rug-2.4x2.4', 2, 2.1), item('s3', 'sofa', 4.9, 5.4, 0)]);
    expect(far.metrics).toMatchObject({ seatCount: 2, legCount: 4, uncoveredLegs: 0 });
    expect(far.status).toBe('pass');
    // s4 (x 3.45..5.45) is 0.45 m from s2 (x up to 3.0) but 0.65 m from the 1.6 m rug (x up to 2.8): it joins through s2 only
    const chained = run([...facing, item('r', 'rug-1.6x1.2', 2, 2.1), item('s4', 'sofa', 4.45, 3.2, Math.PI)]);
    expect(chained.metrics).toMatchObject({ seatCount: 3, legCount: 6 });
  });

  it('with two rugs near seats the rug whose group holds the most seats is judged; a tie goes to the lowest id, whatever the item order', () => {
    const both = run([...facing, item('ra', 'rug-1.6x1.2', 2, 2.1), item('rb', 'rug-2.4x2.4', 2, 4.9)]);
    expect(both.metrics.seatCount).toBe(2);
    expect(both.metrics.rugLongM).toBeCloseTo(1.6, 9); // ra, the rug under both sofas
    const tie = (bigId: string, smallId: string, reverse: boolean) => {
      const rugs = [item(bigId, 'rug-2.4x2.4', 2, 2.1), item(smallId, 'rug-1.6x1.2', 2.3, 2.1)];
      return run([...facing, ...(reverse ? [...rugs].reverse() : rugs)]);
    };
    expect(tie('a-big', 'b-small', false).status).toBe('pass');
    expect(tie('a-big', 'b-small', true).status).toBe('pass');
    expect(tie('b-big', 'a-small', false).status).toBe('penalty');
  });
});
