import { expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service';
import type { HomeService } from '../catalog/home.service';
import type { PrismaService } from '../prisma/prisma.service';
import { AdminHomeController } from './admin-home.controller';

const product = (id: string, source: string | null) => ({
  id,
  name: id,
  status: 'ACTIVE',
  deletedAt: null,
  takenDownAt: null,
  vendor: { slug: 'ev-mobilya', status: 'APPROVED' },
  catalogSourceProduct: source ? { source } : null,
  catalogSourceModel: null,
  _count: { images: 1 },
});

it('GENEL-16: the overview says that a picked display product or the open catalogue is not shown', async () => {
  const base = { title: 'T', status: 'ACTIVE', startsAt: null, endsAt: null };
  const prisma = {
    homeModule: {
      findMany: vi.fn().mockResolvedValue([
        { ...base, id: 'a', type: 'EDITORS_PICK', config: { productIds: ['sofa', 'abo'] } },
        { ...base, id: 'b', type: 'FEATURED_VENDORS', config: { vendorIds: ['v1', 'v2'] } },
      ]),
    },
    product: {
      findMany: vi.fn().mockResolvedValue([product('sofa', null), product('abo', 'abo')]),
    },
    vendorProfile: {
      findMany: vi.fn().mockResolvedValue([
        { id: 'v1', slug: 'ev-mobilya', companyName: 'Ev Mobilya', status: 'APPROVED' },
        {
          id: 'v2',
          slug: 'renoda-acik-katalog',
          companyName: 'Renoda Açık Katalog',
          status: 'APPROVED',
        },
      ]),
    },
  };
  const controller = new AdminHomeController(
    prisma as unknown as PrismaService,
    {} as HomeService,
    {} as AuditService,
  );
  const res = await controller.list();
  expect(res.lookup.products).toEqual([
    { id: 'sofa', name: 'sofa', live: true },
    { id: 'abo', name: 'abo', live: false },
  ]);
  expect(res.lookup.vendors[1]).toEqual({
    id: 'v2',
    companyName: 'Renoda Açık Katalog',
    status: 'APPROVED',
  });
  expect(res.checks.offlineProducts).toBe(2);
});
