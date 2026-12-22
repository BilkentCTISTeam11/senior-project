import { describe, expect, it, vi } from 'vitest';
import { VendorMaterialsController } from './vendor-materials.controller';

describe('GET /vendor/materials (OC-36)', () => {
  it('asks for visible rows only, a page at a time, and gives no review field', async () => {
    const row = {
      slug: 'oak', revision: 1, class: 'wood', family: 'oak', nameTr: 'Meşe', nameEn: 'Oak', tags: ['oak'], repeatWidthMm: 500, repeatHeightMm: 500, scaleEstimated: false,
      thumbKey: null, author: 'A', licenceId: 'CC0-1.0', reviewedById: 'someone', hiddenReason: null,
    };
    const findMany = vi.fn(async () => [row]), count = vi.fn(async () => 61);
    const controller = new VendorMaterialsController({ libraryMaterial: { findMany, count } } as never, { publicUrlFor: (key: string) => key } as never);
    const page = await controller.list({ class: 'wood', q: ' Oak ', page: 2 });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ visible: true, class: 'wood' }), skip: 60, take: 60 }));
    expect(page).toMatchObject({ total: 61, page: 2, items: [{ slug: 'oak', thumbUrl: null }] });
    expect(page.items[0]).not.toHaveProperty('reviewedById');
  });
});
