import { describe, expect, it } from 'vitest';
import { CATALOG_CAPABILITIES } from './capabilities';

describe('CATALOG_CAPABILITIES', () => {
  it('lists well-formed unique keys', () => {
    expect(new Set(CATALOG_CAPABILITIES).size).toBe(CATALOG_CAPABILITIES.length);
    for (const key of CATALOG_CAPABILITIES) expect(key).toMatch(/^[a-z][a-z0-9-]*@[1-9][0-9]*$/);
  });

  it('reports the family read contract of 05v-2a', () => {
    expect(CATALOG_CAPABILITIES).toContain('family-read@1');
  });
});
