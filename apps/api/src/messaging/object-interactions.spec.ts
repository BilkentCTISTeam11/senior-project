import { describe, expect, it, vi } from 'vitest';
import { emptyScene, SceneDocumentSchema } from '@keyif/scene-schema';
import type { PrismaService } from '../prisma/prisma.service';
import type { MailService } from '../mail/mail.service';
import type { AuthUser } from '../auth/auth.types';
import type { DesignsService } from '../rooms/designs.service';
import { ReviewsService } from '../reviews/reviews.service';
import { MessagingService } from './messaging.service';

const user = { id: 'user', email: 'unit@example.test', role: 'END_USER' } as AuthUser;

describe('direct legacy product interactions', () => {
  it.each(['SURFACE', undefined])('rejects review/question %s identity before eligibility/events or writes', async kind => {
    const prisma = { product: { findFirst: vi.fn().mockResolvedValue({ id: 'product', kind, vendorId: 'vendor' }), update: vi.fn() },
      productReview: { create: vi.fn() }, productQuestion: { create: vi.fn() }, interactionEvent: { findFirst: vi.fn(), create: vi.fn() } };
    const service = new ReviewsService(prisma as unknown as PrismaService);
    await expect(service.reviewProduct('user', 'product', { rating: 5, body: 'Review' })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    await expect(service.askQuestion('user', 'product', 'Question')).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(prisma.interactionEvent.findFirst).not.toHaveBeenCalled(); expect(prisma.interactionEvent.create).not.toHaveBeenCalled();
    expect(prisma.productReview.create).not.toHaveBeenCalled(); expect(prisma.productQuestion.create).not.toHaveBeenCalled(); expect(prisma.product.update).not.toHaveBeenCalled();
  });

  it('allows an OBJECT question without requiring product geometry at a metadata boundary', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'question' });
    const service = new ReviewsService({ product: { findFirst: vi.fn().mockResolvedValue({ id: 'product', kind: 'OBJECT', vendorId: 'vendor', width: null }) }, productQuestion: { create } } as unknown as PrismaService);
    expect(await service.askQuestion('user', 'product', ' Question ')).toEqual({ id: 'question' });
    expect(create).toHaveBeenCalledWith({ data: { userId: 'user', productId: 'product', body: 'Question' } });
  });

  it.each(['SURFACE', undefined])('rejects direct inquiry %s before vendor fetch, attachment, transaction or notification', async kind => {
    const prisma = { product: { findFirst: vi.fn().mockResolvedValue({ id: 'product', kind, vendorId: 'vendor' }) }, vendorProfile: { findFirst: vi.fn() }, $transaction: vi.fn() };
    const mail = { sendInquiryNotification: vi.fn() }; const designs = { catalogFor: vi.fn() };
    const service = new MessagingService(prisma as unknown as PrismaService, mail as unknown as MailService, designs as unknown as DesignsService);
    await expect(service.openThread(user, { productId: 'product', body: 'Ask', designId: 'design' })).rejects.toMatchObject({ response: { code: 'NOT_FOUND' } });
    expect(prisma.vendorProfile.findFirst).not.toHaveBeenCalled(); expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(mail.sendInquiryNotification).not.toHaveBeenCalled(); expect(designs.catalogFor).not.toHaveBeenCalled();
  });

  it('preserves recipient-only design snapshots for an ordinary OBJECT inquiry', async () => {
    const scene = SceneDocumentSchema.parse({ ...emptyScene('room'), items: [
      { id: 'ours', productId: 'product', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
      { id: 'other', productId: 'other-product', variantId: null, assetVersion: 1, position: { x: 3, y: 0, z: 3 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
    ] });
    const message = { create: vi.fn().mockResolvedValue({}) };
    const prisma = {
      product: { findFirst: vi.fn().mockResolvedValue({ id: 'product', kind: 'OBJECT', vendorId: 'vendor', width: null }) },
      vendorProfile: { findFirst: vi.fn().mockResolvedValue({ id: 'vendor', user: { email: 'vendor@example.test' } }) },
      design: { findFirst: vi.fn().mockResolvedValue({ id: 'design', name: 'Design', version: 2, scene, room: { name: 'Room' } }) },
      inquiryThread: { create: vi.fn().mockResolvedValue({ id: 'thread' }) }, message,
      interactionEvent: { create: vi.fn() }, user: { findUnique: vi.fn().mockResolvedValue({ name: 'User' }) },
      $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    const mail = { sendInquiryNotification: vi.fn() };
    const priced = new Map(['product', 'other-product'].map((id, index) => [id, { productId: id, name: id, price: index ? 40 : 12, currency: 'TRY', variants: [], vendor: { id: index ? 'other-vendor' : 'vendor', slug: id, companyName: id } }]));
    const designs = { catalogFor: vi.fn().mockResolvedValue({ priced }) };
    const service = new MessagingService(prisma as unknown as PrismaService, mail as unknown as MailService, designs as unknown as DesignsService);
    vi.spyOn(service, 'threadDetail').mockResolvedValue({ thread: {} as never, messages: [] });
    await service.openThread(user, { productId: 'product', body: 'Ask', designId: 'design' });
    expect(message.create).toHaveBeenCalledWith({ data: expect.objectContaining({ attachedSummary: expect.objectContaining({ total: 12, otherVendorCount: 1,
      lines: [expect.objectContaining({ productId: 'product', vendorId: 'vendor' })], vendors: [expect.objectContaining({ vendorId: 'vendor' })] }) }) });
    expect(mail.sendInquiryNotification).toHaveBeenCalledOnce();
  });

  it.each([{ inquiry: false }, { inquiry: false, website: true }])(
    'refuses a new product inquiry with 409 INQUIRY_DISABLED when the vendor switched inquiries off (F15) %j',
    async (contactPrefs) => {
      const prisma = {
        product: { findFirst: vi.fn().mockResolvedValue({ id: 'product', kind: 'OBJECT', vendorId: 'vendor' }) },
        vendorProfile: { findFirst: vi.fn().mockResolvedValue({ id: 'vendor', contactPrefs, user: { email: 'v@example.test' } }) },
        design: { findFirst: vi.fn() }, $transaction: vi.fn(),
      };
      const mail = { sendInquiryNotification: vi.fn() };
      const designs = { catalogFor: vi.fn() };
      const service = new MessagingService(prisma as unknown as PrismaService, mail as unknown as MailService, designs as unknown as DesignsService);
      await expect(service.openThread(user, { productId: 'product', body: 'Ask' })).rejects.toMatchObject({
        status: 409,
        response: { code: 'INQUIRY_DISABLED' },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(mail.sendInquiryNotification).not.toHaveBeenCalled();
    },
  );

  it.each([null, {}, { inquiry: true }, { inquiry: 'no' }])('still opens a product inquiry when contactPrefs is %j', async (contactPrefs) => {
    const prisma = {
      product: { findFirst: vi.fn().mockResolvedValue({ id: 'product', kind: 'OBJECT', vendorId: 'vendor' }) },
      vendorProfile: { findFirst: vi.fn().mockResolvedValue({ id: 'vendor', contactPrefs, user: { email: 'v@example.test' } }) },
      inquiryThread: { create: vi.fn().mockResolvedValue({ id: 'thread' }) }, message: { create: vi.fn().mockResolvedValue({}) },
      interactionEvent: { create: vi.fn() }, user: { findUnique: vi.fn().mockResolvedValue({ name: 'User' }) },
      $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    };
    const mail = { sendInquiryNotification: vi.fn() };
    const service = new MessagingService(prisma as unknown as PrismaService, mail as unknown as MailService, { catalogFor: vi.fn() } as unknown as DesignsService);
    vi.spyOn(service, 'threadDetail').mockResolvedValue({ thread: {} as never, messages: [] });
    await service.openThread(user, { productId: 'product', body: 'Ask' });
    expect(prisma.inquiryThread.create).toHaveBeenCalled();
  });

  it('also refuses a vendor-only (design) inquiry when the vendor switched inquiries off', async () => {
    const prisma = {
      vendorProfile: { findFirst: vi.fn().mockResolvedValue({ id: 'vendor', contactPrefs: { inquiry: false }, user: { email: 'v@example.test' } }) },
      design: { findFirst: vi.fn() }, $transaction: vi.fn(),
    };
    const mail = { sendInquiryNotification: vi.fn() };
    const designs = { catalogFor: vi.fn() };
    const service = new MessagingService(prisma as unknown as PrismaService, mail as unknown as MailService, designs as unknown as DesignsService);
    await expect(service.openThread(user, { vendorId: 'vendor', body: 'Ask', designId: 'design' })).rejects.toMatchObject({ status: 409, response: { code: 'INQUIRY_DISABLED' } });
    expect(designs.catalogFor).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(mail.sendInquiryNotification).not.toHaveBeenCalled();
  });
});
