import { describe, expect, it } from 'vitest';
import { isDesignBodyRoute } from './body-parsers';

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
