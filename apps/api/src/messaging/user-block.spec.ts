import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../auth/auth.types';
import type { MailService } from '../mail/mail.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ProfessionalService } from '../professional/professional.service';
import type { DesignsService } from '../rooms/designs.service';
import { MessagingService } from './messaging.service';

/** TF-11 (App Review 1.2): the customer blocks the store in a conversation; nobody can write until they unblock. */
const customer = { id: 'user', email: 'u@example.test', role: 'END_USER' } as AuthUser;
const other = { id: 'someone', email: 's@example.test', role: 'END_USER' } as AuthUser;
const vendorUser = { id: 'vendor-user', email: 'v@example.test', role: 'VENDOR_USER' } as AuthUser;

const make = (prisma: object) => {
  const mail = { sendInquiryNotification: vi.fn() };
  const service = new MessagingService(
    prisma as unknown as PrismaService,
    mail as unknown as MailService,
    { catalogFor: vi.fn() } as unknown as DesignsService,
    { isVerified: vi.fn().mockResolvedValue(false) } as unknown as ProfessionalService,
  );
  return { service, mail };
};

/** The block runs in a transaction and ends an open sample request with it (PRO-V1-25); this conversation has none. */
const block = () => {
  const prisma = {
    inquiryThread: { findUnique: vi.fn(), update: vi.fn() },
    sampleRequestPart: { findMany: vi.fn().mockResolvedValue([]) },
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma));
  return prisma;
};

describe('TF-11 customer block', () => {
  it('blocks and unblocks the own conversation, idempotently', async () => {
    const prisma = block();
    const { service } = make(prisma);
    prisma.inquiryThread.findUnique.mockResolvedValueOnce({ id: 'thread', userId: 'user', blockedByUserAt: null });
    await expect(service.setBlocked(customer, 'thread', true)).resolves.toEqual({ blocked: true });
    expect(prisma.inquiryThread.update).toHaveBeenCalledWith({ where: { id: 'thread' }, data: { blockedByUserAt: expect.any(Date) } });

    prisma.inquiryThread.update.mockClear();
    prisma.inquiryThread.findUnique.mockResolvedValueOnce({ id: 'thread', userId: 'user', blockedByUserAt: new Date() });
    await expect(service.setBlocked(customer, 'thread', true)).resolves.toEqual({ blocked: true });
    expect(prisma.inquiryThread.update).not.toHaveBeenCalled();

    prisma.inquiryThread.findUnique.mockResolvedValueOnce({ id: 'thread', userId: 'user', blockedByUserAt: new Date() });
    await expect(service.setBlocked(customer, 'thread', false)).resolves.toEqual({ blocked: false });
    expect(prisma.inquiryThread.update).toHaveBeenCalledWith({ where: { id: 'thread' }, data: { blockedByUserAt: null } });
  });

  it("answers 404 for someone else's conversation or a missing one", async () => {
    const prisma = { inquiryThread: { findUnique: vi.fn(), update: vi.fn() } };
    const { service } = make(prisma);
    prisma.inquiryThread.findUnique.mockResolvedValueOnce({ id: 'thread', userId: 'user', blockedByUserAt: null });
    await expect(service.setBlocked(other, 'thread', true)).rejects.toMatchObject({ status: 404 });
    prisma.inquiryThread.findUnique.mockResolvedValueOnce(null);
    await expect(service.setBlocked(customer, 'thread', true)).rejects.toMatchObject({ status: 404 });
    expect(prisma.inquiryThread.update).not.toHaveBeenCalled();
  });

  it('refuses a new message from either side with 403 THREAD_BLOCKED', async () => {
    const thread = {
      id: 'thread', userId: 'user', vendorId: 'vendor', productId: null, status: 'OPEN', restrictedAt: null, blockedByUserAt: new Date(),
      vendor: { id: 'vendor', slug: 'store', status: 'APPROVED', contactPrefs: { inquiry: true }, user: { email: 'v@example.test' } },
      user: { email: 'u@example.test', name: 'U' },
    };
    const prisma = { inquiryThread: { findUnique: vi.fn().mockResolvedValue(thread) }, $transaction: vi.fn() };
    const { service, mail } = make(prisma);
    vi.spyOn(service as unknown as { canAccess: () => Promise<boolean> }, 'canAccess').mockResolvedValue(true);
    vi.spyOn(service as unknown as { actingVendor: () => Promise<{ status: string }> }, 'actingVendor').mockResolvedValue({ status: 'APPROVED' });
    await expect(service.reply(vendorUser, 'thread', { body: 'Hi' })).rejects.toMatchObject({ status: 403, response: { code: 'THREAD_BLOCKED' } });
    await expect(service.reply(customer, 'thread', { body: 'Hi' })).rejects.toMatchObject({ status: 403, response: { code: 'THREAD_BLOCKED' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(mail.sendInquiryNotification).not.toHaveBeenCalled();
  });
});
