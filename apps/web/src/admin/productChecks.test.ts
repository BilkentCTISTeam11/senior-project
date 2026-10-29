import { describe, expect, it } from 'vitest';
import { checkLabelKey, checksFor, PRODUCT_CHECKS } from './products.api';

describe('moderation checks per product kind (CV2-03r)', () => {
  it('shows an object all six checks under their usual labels', () => {
    expect(checksFor('OBJECT')).toEqual(PRODUCT_CHECKS);
    expect(checksFor(undefined)).toEqual(PRODUCT_CHECKS);
    expect(checkLabelKey('dimensions', 'OBJECT')).toBe('admin.products.checks.dimensions');
  });

  it('hides materials and placement for a surface and relabels size and images', () => {
    expect(checksFor('SURFACE')).toEqual(['images', 'description', 'dimensions', 'category']);
    expect(checkLabelKey('dimensions', 'SURFACE')).toBe('admin.products.checks.surface.dimensions');
    expect(checkLabelKey('images', 'SURFACE')).toBe('admin.products.checks.surface.images');
    expect(checkLabelKey('category', 'SURFACE')).toBe('admin.products.checks.category');
  });
});
