import { publicContactPrefs } from '../catalog/contact-prefs';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { SceneDocumentSchema } from '@keyif/scene-schema';
import { type AuthUser } from '../auth/auth.types';
import { InquiryStatus, InteractionType, type MessageReportReason, Prisma, ReportSide, Role, SampleOutcome, VendorStatus } from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { DesignsService } from '../rooms/designs.service';
import { assertPurchasable, assertVendorSells, DISPLAY_ONLY_PRODUCT_SELECT, displayOnlyIds, PRODUCT_DISPLAY_ONLY } from '../catalog/display-only';
import { PUBLIC_PRODUCT_INPUT, PUBLIC_VENDOR_INPUT } from '../catalog/public-where';
import { buildDesignSnapshot } from './design-snapshot';
import { type QuoteSnapshot, QuoteSnapshotSchema } from '../projects/quote-request.snapshot';
import { closeSampleParts } from '../projects/sample-requests.close';
import type { SampleViewResponse } from './vendor-samples.dto';
import { sampleView } from './vendor-samples.service';
import { VendorRequestSource } from '../generated/prisma/client';
import { ProfessionalService } from '../professional/professional.service';

export type { DesignSnapshot } from './design-snapshot';

export interface ThreadSummary {
  id: string;
  status: InquiryStatus;
  designName: string | null;
  product: { id: string; slug: string; name: string; thumbnailUrl: string | null } | null;
  vendor: { id: string; slug: string; companyName: string };
  user: { id: string; name: string };
  lastMessage: { body: string; sentAt: string; mine: boolean } | null;
  unreadCount: number;
  lastMessageAt: string;
  createdAt: string;
  /** A28: the team restricted the conversation; it stays readable, nobody can write. */
  restricted: boolean;
  /** TF-11: the customer blocked the store here; it stays readable, nobody can write until the customer unblocks. */
  blockedByUser: boolean;
  vendorAvailable: boolean;
  /** PRO-V1-6 D8: sent by a verified professional (frozen when the thread was opened). */
  professionalRequest: boolean;
  /** PRO-V1-6: opened by a project quote request ("teklif iste"). */
  quoteRequest: boolean;
  /** PRO-V1-25: carries a vendor's part of a sample request ("numune iste"). */
  sampleRequest: boolean;
}

export interface MessageView {
  id: string;
  body: string;
  senderId: string;
  senderName: string;
  mine: boolean;
  sentAt: string;
  readAt: string | null;
  attachedDesign: { id: string; name: string; summary: unknown } | null;
  /** PRO-V1-6: the item list of a project quote request (only on its first message). */
  quote: QuoteSnapshot | null;
}

const quoteOf = (summary: unknown): QuoteSnapshot | null => {
  const parsed = QuoteSnapshotSchema.safeParse(summary);
  return parsed.success ? parsed.data : null;
};

/**
 * FR-MSG-01/02/04/05 + FR-VND-12. Polling, not sockets (SRS 5.11 design decision).
 * The design attachment is the commerce hand-off that replaces the cart (SRS 1.2.3):
 * a snapshot of the product list and prices at send time.
 */
@Injectable()
export class MessagingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly designs: DesignsService,
    private readonly professional: ProfessionalService,
  ) {}

  // ───────────────────────── end user ─────────────────────────

  async openThread(
    user: AuthUser,
    input: { productId?: string; vendorId?: string; body: string; designId?: string },
  ) {
    let vendorId = input.vendorId;
    let productId: string | null = null;
    if (input.productId) {
      const product = await this.prisma.product.findFirst({
        where: { id: input.productId, ...PUBLIC_PRODUCT_INPUT },
        include: { vendor: { select: { slug: true } }, ...DISPLAY_ONLY_PRODUCT_SELECT },
      });
      if (!product) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
      // S5: a display product (Açık Katalog / ABO) takes no inquiry, whatever the vendor's editable contact preferences say.
      assertPurchasable(product);
      vendorId = product.vendorId;
      productId = product.id;
    }
    if (!vendorId)
      throw new BadRequestException({
        code: 'VENDOR_REQUIRED',
        message: 'Choose a product or a vendor to ask.',
      });
    const vendor = await this.prisma.vendorProfile.findFirst({
      where: { id: vendorId, ...PUBLIC_VENDOR_INPUT },
      include: { user: { select: { email: true } } },
    });
    if (!vendor) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
    // S5: nor does a display-only vendor (vendor-level and design inquiries), before the editable contact preferences.
    assertVendorSells(vendor);
    // CV2-05g / F15: a vendor who switched inquiries off (or nobody serves yet, e.g. an imported catalogue
    // vendor) takes no new inquiry thread (product or design), whatever client or deep link asked. Existing threads, product questions
    // and reviews never pass through here.
    if (!publicContactPrefs(vendor.contactPrefs).inquiry)
      throw new ConflictException({
        code: 'INQUIRY_DISABLED',
        message: 'This vendor is not taking inquiries.',
      });

    const attachment = input.designId
      ? await this.designAttachment(user.id, input.designId, vendorId)
      : null;

    const thread = await this.prisma.$transaction(async (tx) => {
      // GENEL-03: a product question has its own conversation; anything else continues the pair's product-less one.
      const joined = productId ? null : await this.lockGeneralThread(tx, user.id, vendorId);
      const now = new Date();
      let t: { id: string };
      if (joined) {
        t = joined;
        await tx.inquiryThread.update({ where: { id: t.id }, data: { lastMessageAt: now } });
      } else {
        // PRO-V1-6 D8: the label is decided once, here, by the same rule as the badge.
        const professional = await this.professional.isVerified(user.id, tx);
        t = await tx.inquiryThread.create({
          data: { userId: user.id, vendorId, productId, professional, lastMessageAt: now },
        });
        // PRO-V1-6 D9: every new inquiry thread counts in the vendor's request meter; a joined message is not one.
        await tx.vendorRequestEvent.create({
          data: { vendorId, threadId: t.id, source: VendorRequestSource.INQUIRY, professional },
        });
      }
      await tx.message.create({
        data: {
          threadId: t.id,
          senderId: user.id,
          body: input.body,
          attachedDesignId: attachment?.designId ?? null,
          attachedSummary: attachment?.summary ?? undefined,
          sentAt: now,
        },
      });
      // FR-REC-06 / CON-14: an inquiry is a review-eligibility basis.
      await tx.interactionEvent.create({
        data: {
          userId: user.id,
          productId,
          type: InteractionType.INQUIRY,
          metadata: { threadId: t.id, vendorId },
        },
      });
      return t;
    });
    // The vendor is the recipient; the mail names the customer who wrote.
    const sender = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { name: true },
    });
    void this.mail.sendInquiryNotification(
      vendor.user.email,
      // Never the customer's address: the vendor sees the name only.
      sender?.name?.trim() || 'Bir müşteri',
      input.body,
      thread.id,
      'vendor',
    );
    return this.threadDetail(user, thread.id);
  }

  async listForUser(userId: string): Promise<ThreadSummary[]> {
    const threads = await this.prisma.inquiryThread.findMany({
      where: { userId },
      orderBy: { lastMessageAt: 'desc' },
      include: this.summaryInclude(),
    });
    const designNames = await this.listDesignNames(threads);
    return Promise.all(
      threads.map((t) => this.summarize(t, userId, designNames.get(t.id) ?? null)),
    );
  }

  // ───────────────────────── vendor ─────────────────────────

  async listForVendor(vendorId: string, userId: string): Promise<ThreadSummary[]> {
    const threads = await this.prisma.inquiryThread.findMany({
      where: { vendorId },
      orderBy: { lastMessageAt: 'desc' },
      include: this.summaryInclude(),
    });
    const designNames = await this.listDesignNames(threads);
    return Promise.all(
      threads.map((t) => this.summarize(t, userId, designNames.get(t.id) ?? null)),
    );
  }

  // ───────────────────────── shared ─────────────────────────

  /** Access rule: the end user who opened it, or a vendor user of the vendor it addresses. */
  async threadDetail(
    user: AuthUser,
    threadId: string,
  ): Promise<{ thread: ThreadSummary; messages: MessageView[]; sample: SampleViewResponse | null }> {
    const thread = await this.prisma.inquiryThread.findUnique({
      where: { id: threadId },
      include: this.summaryInclude(),
    });
    if (!thread || !(await this.canAccess(user, thread)))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Conversation not found.' });
    const messages = await this.prisma.message.findMany({
      where: { threadId },
      orderBy: [{ sentAt: 'asc' }, { id: 'asc' }],
      include: {
        sender: { select: { id: true, name: true } },
        attachedDesign: { select: { id: true, name: true } },
      },
    });
    const firstSnapshot = messages.find((m) => m.attachedSummary !== null)?.attachedSummary;
    const designName =
      firstSnapshot &&
      typeof firstSnapshot === 'object' &&
      !Array.isArray(firstSnapshot) &&
      typeof firstSnapshot.designName === 'string'
        ? firstSnapshot.designName
        : null;
    return {
      thread: await this.summarize(thread, user.id, designName),
      // PRO-V1-25: this vendor's items and the state; the address has its own endpoint and is never in here.
      sample: thread.samplePart ? await sampleView(this.prisma, threadId, thread.userId === user.id ? 'customer' : 'vendor') : null,
      messages: messages.map((m) => ({
        id: m.id,
        body: m.body,
        senderId: m.senderId,
        senderName: m.sender.name,
        mine: m.senderId === user.id,
        sentAt: m.sentAt.toISOString(),
        readAt: m.readAt?.toISOString() ?? null,
        attachedDesign: m.attachedDesign
          ? { id: m.attachedDesign.id, name: m.attachedDesign.name, summary: m.attachedSummary }
          : null,
        quote: m.attachedDesignId ? null : quoteOf(m.attachedSummary),
      })),
    };
  }

  async reply(user: AuthUser, threadId: string, input: { body: string; designId?: string }): Promise<MessageView> {
    const thread = await this.prisma.inquiryThread.findUnique({ where: { id: threadId }, include: { vendor: { include: { user: { select: { email: true } } } }, user: { select: { email: true, name: true } } } });
    if (!thread || !(await this.canAccess(user, thread))) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Conversation not found.' });
    const isVendorSide = user.role === Role.VENDOR_USER;
    const status = isVendorSide ? (await this.actingVendor(user))?.status : thread.vendor.status;
    if (status !== VendorStatus.APPROVED) {
      throw new ForbiddenException(isVendorSide
        ? { code: 'VENDOR_READ_ONLY', message: 'Your account is read-only; you can read conversations but not reply.' }
        : { code: 'VENDOR_UNAVAILABLE', message: 'This store is not taking messages right now' });
    }
    if (thread.status === InquiryStatus.CLOSED) throw new ForbiddenException({ code: 'THREAD_CLOSED', message: 'This conversation is closed.' });
    if (thread.restrictedAt) throw new ForbiddenException({ code: 'THREAD_RESTRICTED', message: 'This conversation was restricted by the Renoda team.' });
    if (thread.blockedByUserAt) throw new ForbiddenException({ code: 'THREAD_BLOCKED', message: 'This conversation is blocked by the customer.' });
    // S5: a thread opened before the display-only rule (or while a vendor switch was on) takes no new customer message for a
    // display-only vendor or product; the vendor side may still answer.
    if (!isVendorSide) {
      assertVendorSells(thread.vendor);
      if (thread.productId && (await displayOnlyIds(this.prisma, [thread.productId])).size)
        throw new ConflictException({ code: PRODUCT_DISPLAY_ONLY, message: 'This is a display product and is not for sale.' });
    }
    const attachment =
      !isVendorSide && input.designId
        ? await this.designAttachment(user.id, input.designId, thread.vendorId)
        : null;

    const message = await this.prisma.$transaction(async (tx) => {
      const m = await tx.message.create({
        data: {
          threadId,
          senderId: user.id,
          body: input.body,
          attachedDesignId: attachment?.designId ?? null,
          attachedSummary: attachment?.summary ?? undefined,
        },
        include: {
          sender: { select: { id: true, name: true } },
          attachedDesign: { select: { id: true, name: true } },
        },
      });
      await tx.inquiryThread.update({ where: { id: threadId }, data: { lastMessageAt: m.sentAt } });
      return m;
    });
    const to = isVendorSide ? thread.user.email : thread.vendor.user.email;
    void this.mail.sendInquiryNotification(
      to,
      isVendorSide ? thread.vendor.companyName : thread.user.name,
      input.body,
      threadId,
      isVendorSide ? 'user' : 'vendor',
    );
    return {
      id: message.id,
      body: message.body,
      senderId: message.senderId,
      senderName: message.sender.name,
      mine: true,
      sentAt: message.sentAt.toISOString(),
      readAt: null,
      attachedDesign: message.attachedDesign
        ? {
            id: message.attachedDesign.id,
            name: message.attachedDesign.name,
            summary: message.attachedSummary,
          }
        : null,
      quote: null,
    };
  }

  /**
   * A28 / FR-MSG-06 (?G): either party reports the conversation, optionally pointing at one message of the other
   * side. One open report per person and conversation (partial unique index → 409).
   */
  async report(user: AuthUser, threadId: string, input: { reason: MessageReportReason; note?: string; messageId?: string }) {
    const thread = await this.prisma.inquiryThread.findUnique({ where: { id: threadId } });
    if (!thread || !(await this.canAccess(user, thread))) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Conversation not found.' });
    if (input.messageId) {
      const message = await this.prisma.message.findFirst({ where: { id: input.messageId, threadId }, select: { senderId: true } });
      if (!message) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Message not found.' });
      if (message.senderId === user.id) throw new BadRequestException({ code: 'REPORT_OWN_MESSAGE', message: 'You cannot report your own message.' });
    }
    try {
      const report = await this.prisma.messageReport.create({
        data: {
          threadId,
          messageId: input.messageId ?? null,
          reporterId: user.id,
          reporterSide: user.role === Role.VENDOR_USER ? ReportSide.VENDOR : ReportSide.USER,
          reason: input.reason,
          note: input.note?.trim() ?? '',
        },
      });
      return { id: report.id, number: report.number, status: report.status, createdAt: report.createdAt.toISOString() };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({ code: 'REPORT_OPEN', message: 'You already reported this conversation; the team is looking at it.' });
      }
      throw err;
    }
  }

  /**
   * TF-11 (App Review 1.2): the customer blocks (or unblocks) the store in this conversation. Only the thread's own customer;
   * the store side already has close/reopen and the team has restrict. Idempotent. PRO-V1-25: a block also cancels an open sample
   * request, in the same transaction; an unblock does not bring it back.
   */
  async setBlocked(user: AuthUser, threadId: string, blocked: boolean): Promise<{ blocked: boolean }> {
    const thread = await this.prisma.inquiryThread.findUnique({ where: { id: threadId }, select: { id: true, userId: true, blockedByUserAt: true } });
    if (!thread || thread.userId !== user.id) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Conversation not found.' });
    if (blocked !== (thread.blockedByUserAt !== null)) {
      await this.prisma.$transaction(async (tx) => {
        await tx.inquiryThread.update({ where: { id: threadId }, data: { blockedByUserAt: blocked ? new Date() : null } });
        if (blocked) await closeSampleParts(tx, { threadId }, SampleOutcome.CANCELLED);
      });
    }
    return { blocked };
  }

  /** Marks every message from the other party as read (FR-MSG-05 unread indicators). */
  async markRead(user: AuthUser, threadId: string): Promise<void> {
    const thread = await this.prisma.inquiryThread.findUnique({ where: { id: threadId } });
    if (!thread || !(await this.canAccess(user, thread)))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Conversation not found.' });
    await this.prisma.message.updateMany({
      where: { threadId, senderId: user.role === Role.VENDOR_USER ? thread.userId : { not: user.id }, readAt: null },
      data: { readAt: new Date() },
    });
  }

  async unreadCount(user: AuthUser): Promise<number> {
    const vendor = user.role === Role.VENDOR_USER ? await this.actingVendor(user) : null;
    if (user.role === Role.VENDOR_USER) {
      if (!vendor) return 0;
      // Match each message to its thread's customer; teammate messages never create vendor unread badges.
      const [row] = await this.prisma.$queryRaw<{ unread: number }[]>`
        SELECT count(*)::int AS unread FROM messages m
        JOIN inquiry_threads th ON th.id = m.thread_id
        WHERE th.vendor_id = ${vendor.vendorId} AND m.read_at IS NULL AND m.sender_id = th.user_id
      `;
      return row?.unread ?? 0;
    }
    return this.prisma.message.count({
      where: { readAt: null, senderId: { not: user.id }, thread: { userId: user.id } },
    });
  }

  // ───────────────────────── internals ─────────────────────────

  /**
   * GENEL-03: the open conversation a question without a product continues, the most recently active one, or null when a new
   * one must be opened. Never a closed, restricted or blocked one (nobody can write there), and never one a project quote
   * request opened: the request event still says so after the project is deleted and `quote_request_id` is cleared.
   * PRO-V1-25: nor one that carries a sample request, also after that request ended.
   *
   * The advisory lock makes simultaneous questions of one customer to one vendor wait for each other, so the second finds
   * what the first opened. The row lock does the same against a close, restriction or block of the found conversation.
   */
  private async lockGeneralThread(tx: Prisma.TransactionClient, userId: string, vendorId: string): Promise<{ id: string } | null> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`inquiry:${userId}:${vendorId}`}))`;
    const [thread] = await tx.$queryRaw<{ id: string }[]>`
      SELECT th.id FROM inquiry_threads th
      WHERE th.user_id = ${userId} AND th.vendor_id = ${vendorId} AND th.product_id IS NULL
        AND th.status = 'OPEN' AND th.restricted_at IS NULL AND th.blocked_by_user_at IS NULL
        AND th.quote_request_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM vendor_request_events e WHERE e.thread_id = th.id AND e.source = 'PROJECT_QUOTE')
        AND NOT EXISTS (SELECT 1 FROM sample_request_parts sp WHERE sp.thread_id = th.id)
      ORDER BY th.last_message_at DESC, th.id DESC
      LIMIT 1
      FOR NO KEY UPDATE OF th
    `;
    return thread ?? null;
  }

  /** The vendor a vendor-side caller acts for, read live so removed members and status decisions apply at once. */
  private async actingVendor(
    user: AuthUser,
  ): Promise<{ vendorId: string; status: VendorStatus } | null> {
    const m = await this.prisma.vendorMember.findUnique({
      where: { userId: user.id },
      select: { vendorId: true, vendor: { select: { status: true } } },
    });
    return m ? { vendorId: m.vendorId, status: m.vendor.status } : null;
  }

  /**
   * The two parties only. Admins read conversations through a report (A28), where every access is audited;
   * there is no unaudited way in through the customer routes.
   */
  private async canAccess(user: AuthUser, thread: { userId: string; vendorId: string }): Promise<boolean> {
    if (user.role === Role.VENDOR_USER) {
      const vendor = await this.actingVendor(user);
      return !!vendor && vendor.vendorId === thread.vendorId;
    }
    return thread.userId === user.id;
  }

  /** FR-MSG-04: snapshot of the design's product list and prices, restricted to the design owner. */
  private async designAttachment(userId: string, designId: string, recipientVendorId: string) {
    const design = await this.prisma.design.findFirst({
      where: { id: designId, userId, deletedAt: null },
      include: { room: { select: { name: true, document: true } } },
    });
    if (!design) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' });
    const scene = SceneDocumentSchema.parse(design.scene);
    const { priced } = await this.designs.catalogFor(scene);
    const snapshot = buildDesignSnapshot({
      design,
      roomName: design.room.name,
      scene,
      room: design.room.document,
      priced,
      recipientVendorId,
      capturedAt: new Date(),
    });
    // S5: the licence follows the asset; a display-only line (an ABO product, under any vendor) is never sent out as a quoted line.
    const quotedIds = [...snapshot.lines.map((l) => l.productId), ...(snapshot.surfaceLines ?? []).map((l) => l.productId)];
    if ((await displayOnlyIds(this.prisma, quotedIds)).size)
      throw new ConflictException({ code: PRODUCT_DISPLAY_ONLY, message: 'This design holds display products that are not for sale.' });
    // Plain JSON for the Json column (Prisma's InputJsonValue rejects typed arrays of interfaces).
    const summary = JSON.parse(JSON.stringify(snapshot)) as Prisma.InputJsonObject;
    return { designId: design.id, summary };
  }

  private summaryInclude() {
    return {
      product: {
        select: {
          id: true,
          slug: true,
          name: true,
          images: { orderBy: { sortOrder: 'asc' as const }, take: 1, select: { url: true } },
        },
      },
      vendor: { select: { id: true, slug: true, companyName: true, status: true } },
      user: { select: { id: true, name: true } },
      samplePart: { select: { id: true } },
      messages: {
        orderBy: { sentAt: 'desc' as const },
        take: 1,
        select: { body: true, sentAt: true, senderId: true },
      },
    };
  }

  private async listDesignNames(
    threads: { id: string; product: unknown }[],
  ): Promise<Map<string, string | null>> {
    const ids = threads.filter((t) => !t.product).map((t) => t.id);
    if (!ids.length) return new Map();
    // IDs are text in schema.prisma. Select only the earliest attachment's name per thread.
    const rows = await this.prisma.$queryRaw<{ thread_id: string; designName: string | null }[]>`
      SELECT DISTINCT ON (thread_id) thread_id, attached_summary->>'designName' AS "designName"
      FROM messages
      WHERE thread_id = ANY(${ids}::text[]) AND attached_summary IS NOT NULL
      ORDER BY thread_id, sent_at, id
    `;
    return new Map(rows.map((row) => [row.thread_id, row.designName]));
  }

  private async summarize(
    t: {
      id: string;
      status: InquiryStatus;
      restrictedAt: Date | null;
      blockedByUserAt: Date | null;
      professional: boolean;
      quoteRequestId: string | null;
      samplePart?: { id: string } | null;
      lastMessageAt: Date;
      createdAt: Date;
      product: { id: string; slug: string; name: string; images: { url: string }[] } | null;
      vendor: { id: string; slug: string; companyName: string; status: VendorStatus };
      user: { id: string; name: string };
      messages: { body: string; sentAt: Date; senderId: string }[];
    },
    viewerId: string,
    designName: string | null = null,
  ): Promise<ThreadSummary> {
    const unreadCount = await this.prisma.message.count({
      where: { threadId: t.id, readAt: null, senderId: viewerId === t.user.id ? { not: viewerId } : t.user.id },
    });
    const last = t.messages[0];
    return {
      id: t.id,
      status: t.status,
      designName: t.product ? null : designName,
      professionalRequest: t.professional,
      quoteRequest: t.quoteRequestId !== null,
      sampleRequest: !!t.samplePart,
      product: t.product
        ? {
            id: t.product.id,
            slug: t.product.slug,
            name: t.product.name,
            thumbnailUrl: t.product.images[0]?.url ?? null,
          }
        : null,
      vendor: { id: t.vendor.id, slug: t.vendor.slug, companyName: t.vendor.companyName },
      user: t.user,
      lastMessage: last
        ? { body: last.body, sentAt: last.sentAt.toISOString(), mine: last.senderId === viewerId }
        : null,
      unreadCount,
      lastMessageAt: t.lastMessageAt.toISOString(),
      createdAt: t.createdAt.toISOString(),
      restricted: t.restrictedAt !== null,
      blockedByUser: t.blockedByUserAt !== null,
      vendorAvailable: t.vendor.status === VendorStatus.APPROVED,
    };
  }
}
