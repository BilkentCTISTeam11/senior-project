import { Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { type Prisma, SampleOutcome, UserStatus, VendorStatus } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  announceSampleClose,
  closeSampleParts,
  sampleRequestClosed,
  sendSampleNotices,
} from '../projects/sample-requests.close';
import type { SampleAddressResponse, SampleViewResponse } from './vendor-samples.dto';

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md, sections 6 and 7): the vendor's side of a sample request. Every call starts from
 * the caller's vendor and a conversation the controller already checked.
 */
@Injectable()
export class VendorSamplesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  /**
   * THE ONLY PLACE THAT READS A DELIVERY ADDRESS. One statement, so a close at the same moment gives the whole address or none. The rule is
   * `readableAddress`; the guard adds a current team member of this vendor.
   */
  async address(
    vendorId: string,
    threadId: string,
    now = new Date(),
  ): Promise<SampleAddressResponse> {
    const row = await this.prisma.sampleRequestAddress.findFirst({
      where: { AND: [{ part: { threadId, vendorId } }, readableAddress(now)] },
      select: { recipientName: true, phone: true, addressLine: true, district: true, city: true },
    });
    if (row) return row;
    await this.assertSample(vendorId, threadId);
    throw new NotFoundException({
      code: 'SAMPLE_ADDRESS_GONE',
      message: 'The delivery address of this request is not available.',
    });
  }

  /** "Numune gönderildi" or "Gönderemiyoruz": ends the request, tells the designer, leaves the conversation open. */
  async close(
    user: AuthUser,
    vendorId: string,
    threadId: string,
    outcome: 'SENT' | 'DECLINED',
  ): Promise<SampleViewResponse> {
    await this.assertSample(vendorId, threadId);
    const notices = await this.prisma.$transaction(async (tx) => {
      const closed = await closeSampleParts(tx, { threadId, vendorId }, SampleOutcome[outcome]);
      if (closed.parts.length === 0) throw sampleRequestClosed();
      return announceSampleClose(tx, closed, outcome, user.id);
    });
    void sendSampleNotices(this.mail, notices);
    return (await sampleView(this.prisma, threadId, 'vendor'))!;
  }

  /** An ordinary conversation answers like an unknown one. */
  private async assertSample(vendorId: string, threadId: string): Promise<void> {
    if ((await this.prisma.sampleRequestPart.count({ where: { threadId, vendorId } })) === 0)
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
  }
}

/**
 * When the vendor may see an address, for the read and for `hasAddress` alike: the request is open and before its deadline, the
 * conversation is neither restricted nor blocked, the store is approved, and the designer's account is in use. A suspension of either side
 * only hides the address; when it ends, the address of a request that is still open shows again.
 */
const readableAddress = (now: Date): Prisma.SampleRequestAddressWhereInput => ({
  part: {
    closedAt: null,
    expiresAt: { gt: now },
    thread: { restrictedAt: null, blockedByUserAt: null },
    vendor: { status: VendorStatus.APPROVED },
    request: {
      createdBy: {
        deletedAt: null,
        // As `isSuspended` (auth/account-status.ts): a suspension whose end has passed is over by itself.
        OR: [{ status: { not: UserStatus.SUSPENDED } }, { suspendedUntil: { lte: now } }],
      },
    },
  },
});

/**
 * What one side sees of the part in this conversation, or null for an ordinary one. It holds this vendor's items only, and neither the
 * request's id nor how many vendors were asked. The stock code is the vendor's own, so the customer gets none. The address is counted,
 * never read.
 */
export async function sampleView(
  prisma: Pick<PrismaService, 'sampleRequestPart' | 'sampleRequestAddress'>,
  threadId: string,
  side: 'vendor' | 'customer',
  now = new Date(),
): Promise<SampleViewResponse | null> {
  const part = await prisma.sampleRequestPart.findUnique({
    where: { threadId },
    select: {
      id: true,
      expiresAt: true,
      closedAt: true,
      outcome: true,
      request: { select: { createdAt: true } },
      items: {
        select: {
          productId: true,
          variantId: true,
          productName: true,
          variantName: true,
          sku: true,
          kind: true,
        },
      },
    },
  });
  if (!part) return null;
  const addresses = await prisma.sampleRequestAddress.count({
    where: { AND: [{ partId: part.id }, readableAddress(now)] },
  });
  return {
    items: part.items
      .map((i) => (side === 'vendor' ? i : { ...i, sku: null }))
      .sort(
        (a, b) =>
          a.productName.localeCompare(b.productName, 'tr') ||
          (a.variantName ?? '').localeCompare(b.variantName ?? '', 'tr'),
      ),
    requestedAt: part.request.createdAt.toISOString(),
    expiresAt: part.expiresAt.toISOString(),
    closedAt: part.closedAt?.toISOString() ?? null,
    outcome: part.outcome,
    hasAddress: addresses > 0,
  };
}
