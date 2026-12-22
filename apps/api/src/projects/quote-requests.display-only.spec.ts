import { describe, expect, it, vi } from 'vitest';
import { QuoteRequestsService } from './quote-requests.service';

/**
 * ABO display-only (S5 kuralı, PRO-V1-6 toplu teklif): gösterim ürünleri teklif planına giremez.
 * Satıcı bazında DISPLAY_ONLY atlanır; normal satıcıdaki gösterim ürünü satır bazında düşer.
 */

const ABO_VENDOR = 'v-abo';
const NORMAL_VENDOR = 'v-normal';

const line = (productId: string, vendorId: string, unitPrice = 100) => ({
  productId,
  name: `Ürün ${productId}`,
  variantName: null,
  unitPrice,
  vendorId,
});

function makeService(lines: { productId: string; vendorId: string }[]) {
  const display: Record<string, { slug: string; source: string | null }> = {
    'p-abo': { slug: 'renoda-acik-katalog', source: 'abo' },
    'p-abo-under-normal': { slug: 'normal-vendor', source: 'abo' },
    'p-normal': { slug: 'normal-vendor', source: null },
  };
  const vendorRows = [
    { id: ABO_VENDOR, slug: 'renoda-acik-katalog', companyName: 'Renoda Açık Katalog', contactPrefs: {}, user: { email: 'abo@example.test' } },
    { id: NORMAL_VENDOR, slug: 'normal-vendor', companyName: 'Normal Satıcı', contactPrefs: {}, user: { email: 'normal@example.test' } },
  ];
  const db = {
    project: { findFirst: vi.fn(async () => ({ id: 'project' })) },
    homeDesign: { findFirst: vi.fn(async () => ({ id: 'set', name: 'Set' })) },
    room: { findMany: vi.fn(async () => [{ id: 'r1', name: 'Salon' }]) },
    product: {
      findMany: vi.fn(async (args: { where: { id: { in: string[] } }; select?: Record<string, unknown> }) => {
        const ids = args.where.id.in;
        if (args.select && 'vendor' in args.select) {
          return ids.map((id) => {
            const d = display[id] ?? { slug: 'normal-vendor', source: null };
            return {
              id,
              vendor: { slug: d.slug },
              catalogSourceProduct: d.source ? { source: d.source } : null,
              catalogSourceModel: null,
            };
          });
        }
        return ids.map((id) => ({ id }));
      }),
    },
    vendorProfile: {
      findMany: vi.fn(async (args: { where: { id: { in: string[] } } }) =>
        vendorRows.filter((v) => args.where.id.in.includes(v.id)),
      ),
    },
    inquiryThread: { findMany: vi.fn(async () => []) },
    projectQuoteRequest: { count: vi.fn(async () => 0) },
    $queryRaw: vi.fn(async () => [{ id: 'project' }]),
  };
  const prisma = {
    ...db,
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(db)),
  };
  const homeDesigns = {
    cost: vi.fn(async () => ({
      currency: 'TRY',
      rooms: [{ roomId: 'r1', cost: { lines: lines.map((l) => line(l.productId, l.vendorId)), surfaceLines: [] } }],
    })),
  };
  const professional = { isVerified: vi.fn(async () => false) };
  const mail = { sendInquiryNotification: vi.fn() };
  const service = new QuoteRequestsService(
    prisma as never,
    homeDesigns as never,
    professional as never,
    mail as never,
  );
  return { service };
}

describe('QuoteRequestsService display-only guard (S5 / PRO-V1-6)', () => {
  it('skips the ABO vendor with DISPLAY_ONLY and never sends it items', async () => {
    const { service } = makeService([
      { productId: 'p-abo', vendorId: ABO_VENDOR },
      { productId: 'p-normal', vendorId: NORMAL_VENDOR },
    ]);
    const preview = await service.preview('user', 'project', 'set');
    expect(preview.vendors).toEqual([
      expect.objectContaining({ vendorName: 'Normal Satıcı', itemCount: 1 }),
    ]);
    expect(preview.skipped).toEqual([
      expect.objectContaining({ vendorName: 'Renoda Açık Katalog', reason: 'DISPLAY_ONLY' }),
    ]);
  });

  it('drops a display-only product under a normal vendor line by line', async () => {
    const { service } = makeService([
      { productId: 'p-abo-under-normal', vendorId: NORMAL_VENDOR },
      { productId: 'p-normal', vendorId: NORMAL_VENDOR },
    ]);
    const preview = await service.preview('user', 'project', 'set');
    expect(preview.skipped).toEqual([]);
    expect(preview.vendors).toEqual([
      expect.objectContaining({ vendorName: 'Normal Satıcı', itemCount: 1 }),
    ]);
  });

  it('reports NO_QUOTABLE_ITEMS when a normal vendor has only display-only products', async () => {
    const { service } = makeService([{ productId: 'p-abo-under-normal', vendorId: NORMAL_VENDOR }]);
    const preview = await service.preview('user', 'project', 'set');
    expect(preview.vendors).toEqual([]);
    expect(preview.skipped).toEqual([
      expect.objectContaining({ vendorName: 'Normal Satıcı', reason: 'NO_QUOTABLE_ITEMS' }),
    ]);
  });

  it('send rejects with 409 NOTHING_TO_REQUEST when only display-only items remain', async () => {
    const { service } = makeService([{ productId: 'p-abo', vendorId: ABO_VENDOR }]);
    await expect(service.send('user', 'project', { homeDesignId: 'set' })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'NOTHING_TO_REQUEST' }),
    });
  });
});
