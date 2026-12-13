import { describe, expect, it } from 'vitest';
import { assertImportableCategory } from './reserved-categories.js';

describe('CV3-01b importer leaf exclusivity', () => {
  it('refuses the configurable-module leaf and passes every other slug through', () => {
    expect(() => assertImportableCategory('mutfak-modulu')).toThrow(/reserved for configurable template products/);
    expect(() => assertImportableCategory('dolap-modulu')).toThrow(/reserved for configurable template products/);
    expect(assertImportableCategory('dolap')).toBe('dolap');
    expect(assertImportableCategory('mutfak-dolabi')).toBe('mutfak-dolabi');
  });
});
