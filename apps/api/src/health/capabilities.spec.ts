import { describe, expect, it } from 'vitest';
import { CATALOG_CAPABILITIES } from './capabilities';

describe('CATALOG_CAPABILITIES', () => {
  it('lists well-formed unique keys', () => {
    expect(new Set(CATALOG_CAPABILITIES).size).toBe(CATALOG_CAPABILITIES.length);
    for (const key of CATALOG_CAPABILITIES) expect(key).toMatch(/^[a-z][a-z0-9-]*@[1-9][0-9]*$/);
  });

  it('reports the family read contract of 05v-2a and the one-card-per-family collapse of 05v-2b', () => {
    expect(CATALOG_CAPABILITIES).toContain('family-read@1');
    expect(CATALOG_CAPABILITIES).toContain('family-collapse@1');
  });

  it('reports the hanging-wall schema of P3-2g-i', () => {
    expect(CATALOG_CAPABILITIES).toContain('structure-drop@1');
  });

  it('reports the capture quality field of M9-7b S2', () => {
    expect(CATALOG_CAPABILITIES).toContain('capture-quality@1');
  });
});
