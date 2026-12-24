import { ConflictException } from '@nestjs/common';
import {
  InquiryStatus,
  type Prisma,
  SampleOutcome,
  VendorStatus,
} from '../generated/prisma/client';
import type { MailService } from '../mail/mail.service';
import { SAMPLE_MESSAGES } from './sample-requests.rules';

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md, section 6): the one way a sample request ends. Plain functions on the caller's
 * transaction, used by the project, messaging and account code without a module cycle.
 *
 * LOCK ORDER: user, project, conversation, part, address, counter. The caller holds the user or project lock when its path has one.
 */

type Tx = Prisma.TransactionClient;

export interface ClosedPart {
  id: string;
  threadId: string;
}
export interface CloseResult {
  parts: ClosedPart[];
  /** The one time of this close: `closed_at`, and the time of the message about it. */
  at: Date;
}

/**
 * Closes the matching parts that are still open: deletes each one's delivery address and sets the outcome on the part and on its counter
 * rows. A part closes once; the claim on `closed_at` decides between two callers and the loser gets an empty list.
 *
 * Without `now` the time is read after the conversations are locked, so a message sent just before is never dated later than the close.
 */
export async function closeSampleParts(
  tx: Tx,
  where: Prisma.SampleRequestPartWhereInput,
  outcome: SampleOutcome,
  now?: Date,
): Promise<CloseResult> {
  const open = await tx.sampleRequestPart.findMany({
    where: { AND: [where, { closedAt: null }] },
    select: { id: true, threadId: true },
  });
  if (open.length === 0) return { parts: [], at: now ?? new Date() };
  await tx.$queryRaw`
    SELECT id FROM inquiry_threads WHERE id = ANY(${open.map((p) => p.threadId)}::text[]) ORDER BY id FOR NO KEY UPDATE`;
  const at = now ?? new Date();
  const parts = await tx.sampleRequestPart.updateManyAndReturn({
    where: { id: { in: open.map((p) => p.id) }, closedAt: null },
    data: { closedAt: at, outcome },
    select: { id: true, threadId: true },
  });
  if (parts.length === 0) return { parts, at };
  const partId = { in: parts.map((p) => p.id) };
  await tx.sampleRequestAddress.deleteMany({ where: { partId } });
  const items = await tx.sampleRequestItem.findMany({ where: { partId }, select: { id: true } });
  await tx.vendorSampleEvent.updateMany({
    where: { itemId: { in: items.map((i) => i.id) }, outcome: null },
    data: { outcome },
  });
  return { parts, at };
}

/** A mail to send after the commit, as for every other message in a conversation. */
export interface SampleNotice {
  threadId: string;
  to: string;
  fromName: string;
  body: string;
  recipient: 'user' | 'vendor';
}

/**
 * Tells the other side about a close, with a fixed text and exactly the time of the close (so it does not make the conversation wait for
 * the vendor again). Says nothing in a conversation nobody may write in. Returns the mails to send after the commit.
 */
export async function announceSampleClose(
  tx: Tx,
  { parts, at }: CloseResult,
  outcome: keyof typeof SAMPLE_MESSAGES,
  senderId: string,
): Promise<SampleNotice[]> {
  if (parts.length === 0) return [];
  const threads = await tx.inquiryThread.findMany({
    where: {
      id: { in: parts.map((p) => p.threadId) },
      status: InquiryStatus.OPEN,
      restrictedAt: null,
      blockedByUserAt: null,
      vendor: { status: VendorStatus.APPROVED },
    },
    select: {
      id: true,
      user: { select: { email: true, name: true } },
      vendor: { select: { companyName: true, user: { select: { email: true } } } },
    },
  });
  if (threads.length === 0) return [];
  const body = SAMPLE_MESSAGES[outcome];
  await tx.message.createMany({
    data: threads.map((t) => ({ threadId: t.id, senderId, body, sentAt: at })),
  });
  await tx.inquiryThread.updateMany({
    where: { id: { in: threads.map((t) => t.id) } },
    data: { lastMessageAt: at },
  });
  return threads.map((t) =>
    outcome === SampleOutcome.CANCELLED
      ? {
          threadId: t.id,
          to: t.vendor.user.email,
          fromName: t.user.name.trim() || 'Bir müşteri',
          body,
          recipient: 'vendor',
        }
      : {
          threadId: t.id,
          to: t.user.email,
          fromName: t.vendor.companyName,
          body,
          recipient: 'user',
        },
  );
}

/** The usual message mail for each notice. Call it after the commit; a failed delivery is logged by `MailService`, never thrown. */
export async function sendSampleNotices(
  mail: Pick<MailService, 'sendInquiryNotification'>,
  notices: readonly SampleNotice[],
): Promise<void> {
  for (const n of notices)
    await mail.sendInquiryNotification(n.to, n.fromName, n.body, n.threadId, n.recipient);
}

/** 409 for an explicit close (sent, declined, cancel) of a request that already ended. */
export const sampleRequestClosed = () =>
  new ConflictException({
    code: 'SAMPLE_REQUEST_CLOSED',
    message: 'This sample request is already closed.',
  });
