import { describe, expect, it } from 'vitest';
import { type ProductDetail, siblingPlaceholder } from './catalog.api';
import { FAMILY } from './family.fixtures';

const shown = { slug: 'sofa-gri', family: FAMILY } as unknown as ProductDetail;

describe('useProduct placeholder (CV2-05v-3a)', () => {
  it('keeps the shown product only while navigating to one of its own family members', () => {
    expect(siblingPlaceholder('sofa-deri')(shown)).toBe(shown);
  });

  it('starts clean for an unrelated product, a product without a family and the first load', () => {
    expect(siblingPlaceholder('some-other-chair')(shown)).toBeUndefined();
    expect(
      siblingPlaceholder('sofa-deri')({ slug: 'solo', family: null } as unknown as ProductDetail),
    ).toBeUndefined();
    expect(
      siblingPlaceholder('sofa-deri')({ slug: 'solo' } as unknown as ProductDetail),
    ).toBeUndefined();
    expect(siblingPlaceholder('sofa-deri')(undefined)).toBeUndefined();
  });
});
