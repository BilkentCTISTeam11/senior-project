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
products.set('rug-2.3x2.3', dims('rug-2.3x2.3', 'hali', 2.3, 2.3, 0.01));
products.set('sofa-3', dims('sofa-3', 'kanepe', 3, 0.95, 0.85));
products.set('rug-2x2', dims('rug-2x2', 'hali', 2, 2, 0.01));
products.set('rug-2.35x1.0', dims('rug-2.35x1.0', 'hali', 2.35, 1, 0.01));
products.set('rug-2.4x2.4', dims('rug-2.4x2.4', 'hali', 2.4, 2.4, 0.01));
products.set('rug-2.4x1.2', dims('rug-2.4x1.2', 'hali', 2.4, 1.2, 0.01));
// AI-32 B1: rugs past the generator's cap (group span + 2 x 0.5 m per axis).
products.set('rug-3.2x3.2', dims('rug-3.2x3.2', 'hali', 3.2, 3.2, 0.01));
products.set('rug-3.1x1.9', dims('rug-3.1x1.9', 'hali', 3.1, 1.9, 0.01));
products.set('rug-3.05x1.0', dims('rug-3.05x1.0', 'hali', 3.05, 1, 0.01));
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
    const r = run([...facing, item('r', 'rug-2.3x2.3', 2, 2.1)]);
    expect(r).toMatchObject({ status: 'pass', cost: 0, metrics: { uncoveredLegs: 0, legCount: 4, rugUndersizeM: 0, rugOversizeM: 0, advisedLongM: 0 } });
    expect(r.explain).toBe('The rug carries all front legs.');
  });

  it('a rug that is large enough but misplaced: uncovered legs, no undersize, "could be moved"', () => {
    // one sofa, rug 1.6 x 1.2 shifted so the left front leg (x 1.3) lies outside it (rug x 1.7..3.3).
    const r = run([item('s1', 'sofa', 2, 1, 0), item('r', 'rug-1.6x1.2', 2.5, 1.6)]);
    expect(r.status).toBe('penalty');
    expect(r.metrics).toMatchObject({ uncoveredLegs: 1, legCount: 2, rugUndersizeM: 0, advisedLongM: 0 });
    expect(r.cost).toBeCloseTo(0.35, 9);
    expect(r.explain).toBe('The rug could be moved to carry all front legs.');
    expect(run([item('s1', 'sofa', 2, 1, 0), item('r', 'rug-1.6x1.2', 2.5, 1.6)], 'tr').explain).toBe('Halı tüm ön ayakları taşıyacak şekilde kaydırılabilir.');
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

  it('C2a oversize: a rug beyond group footprint + 2 x 0.5 m reports rugOversizeM and the fitting size (round down to 0.1, never longer than the rug), cost unchanged', () => {
    // AI-32 B1: the sofas span 2.0 x 3.15 m, so a rug fits up to 3.0 x 4.15 (0.5 m past the group on each side); a 3.2 x 3.2 rug exceeds the
    // 3.0 m axis by 0.2 either way round. Only that axis shrinks; the other keeps the rug's 3.2 m. (Before B1 the cap was span + 0.3 m.)
    expect(run([...facing, item('r', 'rug-2.4x2.4', 2, 2.1)]).metrics.rugOversizeM).toBe(0);
    const r = run([...facing, item('r', 'rug-3.2x3.2', 2, 2.1)]);
    expect(r.metrics.rugOversizeM).toBeCloseTo(0.2, 9);
    expect(r.metrics.fitLongM).toBeCloseTo(3.2, 9);
    expect(r.metrics.fitShortM).toBeCloseTo(3.0, 9);
    expect(r.cost).toBe(0);
    expect(r.explain).toBe('The rug is larger than this group; a rug of about 3.2 x 3.0 m fits it.');
    expect(run([...facing, item('r', 'rug-3.2x3.2', 2, 2.1)], 'tr').explain).toBe('Halı bu grup için büyük; yaklaşık 3.2 x 3.0 m bir halı uygun.');
  });

  it('C2a oversize: the turn with the smaller overshoot counts, and a fitting rug reports 0', () => {
    // a 1.6 x 1.2 rug fits as is (and turned: 1.2 <= 2.3, 1.6 <= 3.4)
    expect(run([...facing, item('r', 'rug-1.6x1.2', 2, 2.1)]).metrics.rugOversizeM).toBe(0);
    // one sofa: span 2.0 x 0.95, fit 3.0 x 1.9 (floor of 1.95); the 3.1 x 1.9 rug overshoots 0.1 as is; turned it overshoots 1.15 (3.1 > 1.95), so the smaller counts
    const one = run([item('s1', 'sofa', 2, 1, 0), item('r', 'rug-3.1x1.9', 2, 1.9)]);
    expect(one.metrics.rugOversizeM).toBeCloseTo(0.1, 9);
  });

  it('C2a oversize: an axis that already fits keeps its size (no rounding down), and the turn with the smaller overshoot fixes which axis shrinks', () => {
    // one sofa spans 2.0 x 0.95, fit 3.0 x 1.9 (floor of 1.95). A 3.05 x 1.0 rug overshoots by 0.05 on its long axis only; turned it overshoots 1.1 on the
    // 0.95 axis (3.05 > 1.95) and 0.0 on the other, so the as-is turn counts: x shrinks to 3.0, z keeps 1.0 (not 1.0 -> 1.9, not rounded).
    const r = run([item('s1', 'sofa', 2, 1, 0), item('r', 'rug-3.05x1.0', 2, 1.6)]);
    expect(r.metrics.rugOversizeM).toBeCloseTo(0.05, 9);
    expect(r.metrics.fitLongM).toBeCloseTo(3.0, 9);
    expect(r.metrics.fitShortM).toBeCloseTo(1.0, 9);
    // the same rug turned a quarter reports the same, whichever way it lies
    const t = run([item('s1', 'sofa', 2, 1, 0), item('r', 'rug-3.05x1.0', 2, 1.6, Math.PI / 2)]);
    expect(t.metrics.rugOversizeM).toBeCloseTo(0.05, 9);
    expect(t.metrics.fitLongM).toBeCloseTo(3.0, 9);
    expect(t.metrics.fitShortM).toBeCloseTo(1.0, 9);
  });

  it('C2a oversize AND undersize: one sentence with the size that fixes both, EN and TR', () => {
    // a 3.0 m sofa: legs span 2.1 m, group 3.0 x 0.95, fit 4.0 x 1.9 (B1: span + 2 x 0.5). A 2.0 x 2.0 rug is too short for the legs on x (2.0 < 2.1)
    // and too deep on z (2.0 > 1.95).
    const items = [item('s1', 'sofa-3', 2, 1, 0), item('r', 'rug-2x2', 2, 1.6)];
    const r = run(items);
    expect(r.metrics.rugOversizeM).toBeCloseTo(0.05, 9);
    expect(r.metrics.rugUndersizeM).toBeCloseTo(0.1, 9);
    expect(r.metrics.carryLongM).toBeCloseTo(2.4, 9);
    expect(r.metrics.carryShortM).toBeCloseTo(1.9, 9);
    expect(r.explain).toBe('The rug is larger than this group on one side and too small on the other; a rug of about 2.4 x 1.9 m fits the group and carries all front legs.');
    expect(run(items, 'tr').explain).toBe('Halı bu grup için bir yönde büyük, diğer yönde küçük; yaklaşık 2.4 x 1.9 m bir halı hem gruba uyar hem tüm ön ayakları taşır.');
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
