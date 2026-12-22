import { describe, expect, it, vi } from 'vitest';
import type { CostSummary } from '@keyif/scene-engine';
import { DesignsService } from './designs.service';

/** S5: which vendors of a design take a new inquiry (`acceptsInquiries`), with the display-only rule applied up front. */
describe('S5 withInquiryFlags', () => {
  const cost = {
    lines: [
      { productId: 'p-abo', vendorId: 'v-abo' },
      { productId: 'p-sibling', vendorId: 'v-mixed' },
      { productId: 'p-plain', vendorId: 'v-plain' },
    ],
    surfaceLines: [],
    vendors: [{ vendorId: 'v-abo' }, { vendorId: 'v-mixed' }, { vendorId: 'v-plain' }],
  } as unknown as CostSummary;
  const prisma = {
    vendorProfile: {
      findMany: vi.fn().mockResolvedValue([
        { id: 'v-abo', slug: 'renoda-acik-katalog', contactPrefs: { inquiry: true } },
        { id: 'v-mixed', slug: 'mixed', contactPrefs: {} },
        { id: 'v-plain', slug: 'plain', contactPrefs: null },
      ]),
    },
    product: {
      findMany: vi.fn().mockResolvedValue([
        { id: 'p-abo', vendor: { slug: 'renoda-acik-katalog' }, catalogSourceProduct: { source: 'abo' }, catalogSourceModel: null },
        { id: 'p-sibling', vendor: { slug: 'mixed' }, catalogSourceProduct: null, catalogSourceModel: { sourceProduct: { source: 'abo' } } },
        { id: 'p-plain', vendor: { slug: 'plain' }, catalogSourceProduct: null, catalogSourceModel: null },
      ]),
    },
  };

  it('refuses the display-only vendor and a vendor whose lines hold a display product; others keep their prefs', async () => {
    const out = await DesignsService.prototype.withInquiryFlags.call({ prisma } as unknown as DesignsService, cost);
    expect(Object.fromEntries(out.vendors.map((v) => [v.vendorId, (v as { acceptsInquiries?: boolean }).acceptsInquiries]))).toEqual({
      'v-abo': false,
      'v-mixed': false,
      'v-plain': true,
    });
    expect(prisma.product.findMany).toHaveBeenCalledOnce();
  });
});
