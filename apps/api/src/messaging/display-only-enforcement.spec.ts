import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../auth/auth.types';
import type { MailService } from '../mail/mail.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { DesignsService } from '../rooms/designs.service';
import { ReviewsService } from '../reviews/reviews.service';
import { MessagingService } from './messaging.service';
import type { ProfessionalService } from '../professional/professional.service';

const professional = { isVerified: vi.fn().mockResolvedValue(false) };

/** S5: a display product (Açık Katalog / ABO) never opens an inquiry or a question, whatever the vendor's editable prefs say. */
const user = { id: 'user', email: 'unit@example.test', role: 'END_USER' } as AuthUser;
const aboProduct = {
  id: 'product',
  kind: 'OBJECT',
  vendorId: 'vendor',
  vendor: { slug: 'renoda-acik-katalog' },
  catalogSourceProduct: { source: 'abo' },
  catalogSourceModel: null,
};

const messaging = (prisma: object) => {
  const mail = { sendInquiryNotification: vi.fn() };
  const designs = { catalogFor: vi.fn() };
  return {
    mail,
    service: new MessagingService(prisma as unknown as PrismaService, mail as unknown as MailService, designs as unknown as DesignsService, professional as unknown as ProfessionalService),
  };
};

describe('S5 display-only enforcement', () => {
  it('refuses a product inquiry with 409 PRODUCT_DISPLAY_ONLY even when the vendor prefs say inquiry: true', async () => {
    const prisma = {
      product: { findFirst: vi.fn().mockResolvedValue(aboProduct) },
      vendorProfile: { findFirst: vi.fn().mockResolvedValue({ id: 'vendor', slug: 'renoda-acik-katalog', contactPrefs: { inquiry: true } }) },
      $transaction: vi.fn(),
    };
    const { service, mail } = messaging(prisma);
    await expect(service.openThread(user, { productId: 'product', body: 'Ask' })).rejects.toMatchObject({
      status: 409,
      response: { code: 'PRODUCT_DISPLAY_ONLY' },
    });
    expect(prisma.product.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ include: expect.objectContaining({ catalogSourceProduct: expect.anything(), catalogSourceModel: expect.anything() }) }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(mail.sendInquiryNotification).not.toHaveBeenCalled();
  });

  it('refuses an ABO family sibling listed under another vendor (the licence follows the asset)', async () => {
    const prisma = {
      product: {
        findFirst: vi.fn().mockResolvedValue({ ...aboProduct, vendor: { slug: 'other' }, catalogSourceProduct: null, catalogSourceModel: { sourceProduct: { source: 'abo' } } }),
      },
      vendorProfile: { findFirst: vi.fn() },
      $transaction: vi.fn(),
    };
    const { service } = messaging(prisma);
    await expect(service.openThread(user, { productId: 'product', body: 'Ask' })).rejects.toMatchObject({ response: { code: 'PRODUCT_DISPLAY_ONLY' } });
    expect(prisma.vendorProfile.findFirst).not.toHaveBeenCalled();
  });

  it('refuses a vendor-level or design inquiry to the display-only vendor with 409 VENDOR_DISPLAY_ONLY', async () => {
    const prisma = {
      vendorProfile: { findFirst: vi.fn().mockResolvedValue({ id: 'vendor', slug: 'renoda-acik-katalog', contactPrefs: { inquiry: true } }) },
      design: { findFirst: vi.fn() },
      $transaction: vi.fn(),
    };
    const { service } = messaging(prisma);
    await expect(service.openThread(user, { vendorId: 'vendor', body: 'Ask', designId: 'design' })).rejects.toMatchObject({
      status: 409,
      response: { code: 'VENDOR_DISPLAY_ONLY' },
    });
    expect(prisma.design.findFirst).not.toHaveBeenCalled();
  });

  it('refuses a new customer message on an older thread to the display-only vendor or on a display-only product', async () => {
    const thread = (vendorSlug: string, productId: string | null) => ({
      id: 'thread', userId: 'user', vendorId: 'vendor', productId, status: 'OPEN', restrictedAt: null,
      vendor: { id: 'vendor', slug: vendorSlug, status: 'APPROVED', user: { email: 'v@example.test' } }, user: { email: 'u@example.test', name: 'U' },
    });
    const prisma = {
      inquiryThread: { findUnique: vi.fn() },
      product: { findMany: vi.fn().mockResolvedValue([{ ...aboProduct, vendor: { slug: 'other' } }]) },
      $transaction: vi.fn(),
    };
    const { service } = messaging(prisma);
    vi.spyOn(service as unknown as { canAccess: () => Promise<boolean> }, 'canAccess').mockResolvedValue(true);
    prisma.inquiryThread.findUnique.mockResolvedValueOnce(thread('renoda-acik-katalog', null));
    await expect(service.reply(user, 'thread', { body: 'Hi' })).rejects.toMatchObject({ response: { code: 'VENDOR_DISPLAY_ONLY' } });
    prisma.inquiryThread.findUnique.mockResolvedValueOnce(thread('other', 'product'));
    await expect(service.reply(user, 'thread', { body: 'Hi' })).rejects.toMatchObject({ response: { code: 'PRODUCT_DISPLAY_ONLY' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a product question with 409 PRODUCT_DISPLAY_ONLY', async () => {
    const create = vi.fn();
    const service = new ReviewsService({ product: { findFirst: vi.fn().mockResolvedValue(aboProduct) }, productQuestion: { create } } as unknown as PrismaService);
    await expect(service.askQuestion('user', 'product', 'Question')).rejects.toMatchObject({ status: 409, response: { code: 'PRODUCT_DISPLAY_ONLY' } });
    expect(create).not.toHaveBeenCalled();
  });
});
