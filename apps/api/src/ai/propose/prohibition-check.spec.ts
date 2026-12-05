import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { checkFinalProhibitions, finalProhibitionBreach, type ProhibitionCheck } from './prohibition-check';

const dims = (w: number, d: number) => ({ width: w, depth: d, height: 1, categorySlug: 'x' });
const products = new Map([['pt', dims(1, 0.6)], ['pv', dims(1.6, 0.4)]]) as never as ProhibitionCheck['products'];
const item = (id: string, product: string, x: number, z: number, rotationY = 0): PlacedItem => ({ id, productId: product, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL' }) as PlacedItem;
const floor: [number, number][] = [[0, 0], [7, 0], [7, 5], [0, 5]];
const scene = (tx: number, tz: number) => ({ ...emptyScene('r'), items: [item('t', 'pt', tx, tz), item('tv', 'pv', 6.8, 2.5, -Math.PI / 2)] });
const check = (final: ReturnType<typeof scene>, prohibitions: ProhibitionCheck['prohibitions'], extra: Partial<ProhibitionCheck> = {}): ProhibitionCheck =>
  ({ baseline: scene(4.2, 2.5), final, targetIds: ['t'], prohibitions, referenceIds: ['tv'], products, floorPolygon: floor, ...extra });

describe('finalProhibitionBreach (the flag-independent last line of the user\'s prohibitions)', () => {
  it('distinguishes a missing view frame from a satisfied prohibition', () => {
    const rules = [{ kind: 'notDirection', direction: 'left' }] as const;
    expect(checkFinalProhibitions(check(scene(4.2, 2.8), [...rules]))).toMatchObject([{ status: 'unverified' }]);
    expect(checkFinalProhibitions(check(scene(4.2, 2.5), [...rules]))).toMatchObject([{ status: 'satisfied' }]);
  });
  it('no prohibition, no breach; an unchanged scene breaches nothing', () => {
    expect(finalProhibitionBreach(check(scene(5.5, 2.5), []))).toBeUndefined();
    expect(finalProhibitionBreach(check(scene(4.2, 2.5), [{ kind: 'noMove' }, { kind: 'notCloser' }, { kind: 'notFarther' }, { kind: 'notDirection', direction: 'east' }]))).toBeUndefined();
  });
  it('noMove: any pose change breaches, an identical pose does not', () => {
    expect(finalProhibitionBreach(check(scene(4.2005, 2.5), [{ kind: 'noMove' }]))).toBe('noMove');
    expect(finalProhibitionBreach(check(scene(4.2, 2.5), [{ kind: 'noMove' }]))).toBeUndefined();
  });
  it('notCloser / notFarther: the footprint gap to the named or request reference may not shrink / grow by more than 5 mm', () => {
    expect(finalProhibitionBreach(check(scene(5.0, 2.5), [{ kind: 'notCloser' }]))).toBe('notCloser:tv');
    expect(finalProhibitionBreach(check(scene(4.203, 2.5), [{ kind: 'notCloser' }]))).toBeUndefined();
    expect(finalProhibitionBreach(check(scene(3.0, 2.5), [{ kind: 'notCloser' }]))).toBeUndefined();
    expect(finalProhibitionBreach(check(scene(3.0, 2.5), [{ kind: 'notFarther', referenceId: 'tv' }], { referenceIds: [] }))).toBe('notFarther:tv');
    expect(finalProhibitionBreach(check(scene(5.0, 2.5), [{ kind: 'notCloser' }], { referenceIds: [] }))).toBeUndefined(); // no measurable reference = no breach
  });
  it('notDirection: movement along the direction (world frame, or view frame with a heading) breaches; the opposite does not', () => {
    expect(finalProhibitionBreach(check(scene(4.4, 2.5), [{ kind: 'notDirection', direction: 'east' }]))).toBe('notDirection:east');
    expect(finalProhibitionBreach(check(scene(4.0, 2.5), [{ kind: 'notDirection', direction: 'east' }]))).toBeUndefined();
    expect(finalProhibitionBreach(check(scene(4.2, 2.1), [{ kind: 'notDirection', direction: 'north' }]))).toBe('notDirection:north');
    // heading 0: forward = +z; right = (-1, 0) in plan x/z
    expect(finalProhibitionBreach(check(scene(4.2, 2.8), [{ kind: 'notDirection', direction: 'forward' }], { heading: 0 }))).toBe('notDirection:forward');
    expect(finalProhibitionBreach(check(scene(4.0, 2.5), [{ kind: 'notDirection', direction: 'right' }], { heading: 0 }))).toBe('notDirection:right');
    // a view-frame direction without a heading cannot be measured
    expect(finalProhibitionBreach(check(scene(4.2, 2.8), [{ kind: 'notDirection', direction: 'forward' }]))).toBeUndefined();
  });
});
