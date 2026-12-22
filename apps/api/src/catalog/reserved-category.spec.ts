import { describe, expect, it } from 'vitest';
import { categoryReserved, isReservedCategorySlug } from './reserved-category';

describe('reserved category leaves (CV3-09f)', () => {
  it.each(['mutfak-modulu', 'dolap-modulu'])('%s is reserved', (slug) => {
    expect(isReservedCategorySlug(slug)).toBe(true);
  });
  it.each(['dolap', 'depolama', 'mutfak', 'kitaplik', '', null, undefined])('%s is not', (slug) => {
    expect(isReservedCategorySlug(slug)).toBe(false);
  });
  it('answers 409 CATEGORY_RESERVED', () => {
    expect(categoryReserved().getStatus()).toBe(409);
    expect(categoryReserved().getResponse()).toMatchObject({ code: 'CATEGORY_RESERVED' });
  });
});
