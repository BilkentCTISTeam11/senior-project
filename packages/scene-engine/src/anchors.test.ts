import { describe, expect, it } from 'vitest';
import type { AnchorType } from '@keyif/scene-schema';
import { effectiveAnchors, isMountable, previousAnchorsOf, productPlacement } from './anchors';

const object = (
  anchorType: AnchorType | null,
  extra: { kind?: string; isBundle?: boolean } = {},
) => ({
  kind: 'OBJECT',
  anchorType,
  ...extra,
});
const rule = (...allowedAnchors: AnchorType[]) => ({ allowedAnchors });

describe('effectiveAnchors', () => {
  it('is the product anchor alone without a rule', () => {
    expect(effectiveAnchors(object('WALL'), null)).toEqual(['WALL']);
    expect(effectiveAnchors(object('WALL'), undefined)).toEqual(['WALL']);
    expect(effectiveAnchors(object(null), null)).toEqual([]);
  });

  it('unites the rule with the product anchor in FLOOR, WALL, CEILING, SURFACE order', () => {
    expect(effectiveAnchors(object('SURFACE'), rule('WALL', 'FLOOR'))).toEqual([
      'FLOOR',
      'WALL',
      'SURFACE',
    ]);
    expect(effectiveAnchors(object('FLOOR'), rule('SURFACE', 'FLOOR', 'WALL'))).toEqual([
      'FLOOR',
      'WALL',
      'SURFACE',
    ]);
    expect(effectiveAnchors(object('CEILING'), rule())).toEqual(['CEILING']);
  });
});

describe('isMountable (C4: WALL and FLOOR or SURFACE)', () => {
  // [product anchor, rule anchors or null, expected]
  const table: [AnchorType, AnchorType[] | null, boolean][] = [
    ['FLOOR', ['FLOOR', 'WALL'], true], // TV, mirror
    ['FLOOR', ['FLOOR', 'WALL', 'SURFACE'], true], // televizyon after S10
    ['WALL', ['SURFACE'], true], // product anchor counts
    ['SURFACE', ['WALL'], true],
    ['WALL', ['WALL', 'CEILING'], false], // hood, detector
    ['WALL', null, false],
    ['FLOOR', ['FLOOR'], false],
    ['FLOOR', ['FLOOR', 'SURFACE'], false], // bitki: no wall
    ['CEILING', ['CEILING'], false],
    ['FLOOR', [], false],
  ];
  it.each(table)('%s + %j → %s', (anchor, anchors, expected) => {
    expect(isMountable(object(anchor), anchors ? rule(...anchors) : null)).toBe(expected);
  });

  it('excludes bundles and non-OBJECT kinds', () => {
    expect(isMountable(object('FLOOR', { isBundle: true }), rule('FLOOR', 'WALL'))).toBe(false);
    expect(isMountable(object('FLOOR', { kind: 'SURFACE' }), rule('FLOOR', 'WALL'))).toBe(false);
  });

  it('productPlacement returns both DTO fields', () => {
    expect(productPlacement(object('FLOOR'), rule('WALL'))).toEqual({
      allowedAnchors: ['FLOOR', 'WALL'],
      mountable: true,
    });
  });
});

describe('previousAnchorsOf', () => {
  it('keys the stored product and anchor by item id', () => {
    const map = previousAnchorsOf({
      items: [{ id: 'a', productId: 'p', anchor: 'WALL' }],
    } as Parameters<typeof previousAnchorsOf>[0]);
    expect(map.get('a')).toEqual({ productId: 'p', anchor: 'WALL' });
    expect(map.has('b')).toBe(false);
  });
});
