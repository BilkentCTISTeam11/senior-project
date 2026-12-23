import { Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { SampleOutcome } from '../generated/prisma/client';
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
   * complete in itself: an open part of this vendor, before its deadline, in a conversation that is neither restricted nor blocked. The
   * guard adds an approved vendor and a current team member.
   */
  async address(
    vendorId: string,
    threadId: string,
    now = new Date(),
  ): Promise<SampleAddressResponse> {
    const row = await this.prisma.sampleRequestAddress.findFirst({
      where: {
        part: {
          threadId,
          vendorId,
          closedAt: null,
          expiresAt: { gt: now },
          thread: { restrictedAt: null, blockedByUserAt: null },
        },
      },
      select: { recipientName: true, phone: true, addressLine: true, district: true, city: true },
    });
    if (row) return row;
    await this.assertSample(vendorId, threadId);
    throw new NotFoundException({
      code: 'SAMPLE_ADDRESS_GONE',
      message: 'The delivery address of this request was deleted.',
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
    return (await sampleView(this.prisma, threadId))!;
  }

  /** An ordinary conversation answers like an unknown one. */
  private async assertSample(vendorId: string, threadId: string): Promise<void> {
    if ((await this.prisma.sampleRequestPart.count({ where: { threadId, vendorId } })) === 0)
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
  }
}

/**
 * What both sides see of the part in this conversation, or null for an ordinary one. It holds this vendor's items only, and neither the
 * request's id nor how many vendors were asked. The address is counted, never read.
 */
export async function sampleView(
  prisma: Pick<PrismaService, 'sampleRequestPart' | 'sampleRequestAddress'>,
  threadId: string,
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
      thread: { select: { restrictedAt: true, blockedByUserAt: true } },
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
  const readable =
    !part.closedAt &&
    part.expiresAt > now &&
    !part.thread.restrictedAt &&
    !part.thread.blockedByUserAt;
  return {
    items: part.items.sort(
      (a, b) =>
        a.productName.localeCompare(b.productName, 'tr') ||
        (a.variantName ?? '').localeCompare(b.variantName ?? '', 'tr'),
    ),
    requestedAt: part.request.createdAt.toISOString(),
    expiresAt: part.expiresAt.toISOString(),
    closedAt: part.closedAt?.toISOString() ?? null,
    outcome: part.outcome,
    hasAddress:
      readable && (await prisma.sampleRequestAddress.count({ where: { partId: part.id } })) > 0,
  };
}
