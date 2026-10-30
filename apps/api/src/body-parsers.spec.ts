import { describe, expect, it } from 'vitest';
import { isDesignBodyRoute, jsonDepthExceeds, MAX_BODY_DEPTH } from './body-parsers';

const id = '0198f1a2-3b4c-7d5e-8f60-123456789abc';

describe('design body route (CV3-01a Part F, 192 kB)', () => {
  it('matches exactly PUT /designs/:id and POST /designs/:id/check', () => {
    expect(isDesignBodyRoute('PUT', `/api/v1/designs/${id}`)).toBe(true);
    expect(isDesignBodyRoute('POST', `/api/v1/designs/${id}/check`)).toBe(true);
  });

  it.each([
    ['POST', `/api/v1/designs/${id}`],
    ['PATCH', `/api/v1/designs/${id}`],
    ['PUT', `/api/v1/designs/${id}/check`],
    ['POST', `/api/v1/designs/${id}/duplicate`],
    ['POST', `/api/v1/designs/${id}/shares`],
    ['POST', `/api/v1/designs/${id}/check/x`],
    ['PUT', `/api/v1/designs/${id}/`],
    ['PUT', '/api/v1/designs/not-a-uuid'],
    ['POST', '/api/v1/designs'],
    ['PUT', `/api/v2/designs/${id}`],
  ])('keeps %s %s at the default limit', (method, path) => {
    expect(isDesignBodyRoute(method, path)).toBe(false);
  });
});

describe('JSON nesting depth (CV3-01b-1 review)', () => {
  const nest = (levels: number) => {
    let value: unknown = 1;
    for (let i = 0; i < levels; i++) value = i % 2 ? [value] : { x: value };
    return value;
  };
  it('allows up to 64 levels and refuses one more, iteratively (no stack overflow on 100 000 levels)', () => {
    expect(MAX_BODY_DEPTH).toBe(64);
    expect(jsonDepthExceeds(nest(64))).toBe(false);
    expect(jsonDepthExceeds(nest(65))).toBe(true);
    expect(jsonDepthExceeds(nest(100_000))).toBe(true);
    expect(jsonDepthExceeds(undefined)).toBe(false);
    expect(jsonDepthExceeds({ a: [1, 2, { b: 'c' }], d: null })).toBe(false);
  });
});
