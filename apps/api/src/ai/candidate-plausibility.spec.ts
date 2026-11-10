import { describe, expect, it } from 'vitest';
import { MIN_PLAUSIBLE_SIZE, plausibleForCategory } from './candidate-plausibility';

const size = (width: number, depth: number, height: number) => ({ width, depth, height });

describe('plausibleForCategory', () => {
  it('rejects a low unit filed as a bookcase and keeps a tall one', () => {
    expect(plausibleForCategory('kitaplik', size(0.8, 0.3, 0.45))).toBe(false);
    expect(plausibleForCategory('kitaplik', size(0.8, 0.3, 1.2))).toBe(true);
    expect(plausibleForCategory('kitaplik', size(0.8, 0.3, 1.9))).toBe(true);
  });

  it('checks every named dimension', () => {
    expect(plausibleForCategory('kanepe', size(0.7, 0.8, 0.9))).toBe(false);
    expect(plausibleForCategory('kanepe', size(1.8, 0.9, 0.4))).toBe(false);
    expect(plausibleForCategory('kanepe', size(1.8, 0.9, 0.85))).toBe(true);
  });

  it('does not screen a category without an entry', () => {
    expect(plausibleForCategory('sehpa', size(0.2, 0.2, 0.2))).toBe(true);
    expect(plausibleForCategory('pinned', size(0.1, 0.1, 0.1))).toBe(true);
  });

  it('only lists positive minimums', () => {
    for (const min of Object.values(MIN_PLAUSIBLE_SIZE)) {
      for (const v of Object.values(min)) expect(v).toBeGreaterThan(0);
    }
  });
});
