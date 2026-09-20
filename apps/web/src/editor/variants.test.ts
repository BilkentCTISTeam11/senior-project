import { describe, expect, it } from 'vitest';
import { availableVariants } from './variants';

const variant = (id: string, available: boolean) => ({
  id,
  name: id,
  type: 'COLOUR' as const,
  value: '#000000',
  priceDelta: 0,
  available,
});

describe('availableVariants', () => {
  it('keeps only the variants that are available', () => {
    const result = availableVariants({
      variants: [variant('terracotta', true), variant('night-blue', false)],
    });
    expect(result.map((v) => v.id)).toEqual(['terracotta']);
  });

  it('is empty for a product without variants, so no variant button is offered', () => {
    expect(availableVariants({ variants: [] })).toEqual([]);
  });

  it('is empty when every variant is unavailable, so no dead-end variant panel is offered', () => {
    expect(availableVariants({ variants: [variant('a', false), variant('b', false)] })).toEqual([]);
  });
});
