import { Injectable } from '@nestjs/common';
import { InquiryStatus, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export type InboxFilter = 'all' | 'unread' | 'awaiting' | 'closed' | 'routed' | 'priority';
export type InquirySource = 'DESIGN' | 'PRODUCT' | 'STORE';

/** A request waiting for the vendor longer than this is "öncelikli" (V08 badge, V24 "Hedef yanıt: 24 sa"). */
export const RESPONSE_TARGET_MS = 24 * 60 * 60 * 1000;

export interface InboxItem {
  id: string;
  number: number;
  status: InquiryStatus;
  routedAt: string | null;
  /** The customer wrote last and the thread is open. */
  awaitingReply: boolean;
  priority: boolean;
  source: InquirySource;
  product: { id: string; slug: string; name: string; thumbnailUrl: string | null } | null;
  customer: { id: string; name: string };
  lastMessage: { body: string; sentAt: string; fromCustomer: boolean } | null;
  unreadCount: number;
  createdAt: string;
  lastMessageAt: string;
}

export interface InboxMetrics {
  total: number;
  today: number;
  unread: number;
  awaiting: number;
  priority: number;
  routed: number;
  closed: number;
}

const startOfToday = (): Date => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

/** V08/V09/V12/V13/V24 [FR-VND-12, FR-MSG-04]: the vendor's view of its inquiry threads. */
@Injectable()
export class VendorInboxService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(vendorId: string, filter: InboxFilter, q?: string): Promise<{ items: InboxItem[]; metrics: InboxMetrics }> {
    const threads = await this.prisma.inquiryThread.findMany({
      where: { vendorId },
      orderBy: { lastMessageAt: 'desc' },
      take: 500,
      include: {
        product: { select: { id: true, slug: true, name: true, images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } } } },
        user: { select: { id: true, name: true } },
        messages: { orderBy: { sentAt: 'desc' }, take: 1, select: { body: true, sentAt: true, senderId: true } },
        _count: { select: { messages: { where: { attachedDesignId: { not: null } } } } },
      },
    });
    // Unread = messages the customer wrote that nobody on the vendor side has read yet.
    const unreadByThread = new Map<string, number>();
    const customerMessages = await this.prisma.message.findMany({
      where: { readAt: null, thread: { vendorId } },
      select: { threadId: true, senderId: true, thread: { select: { userId: true } } },
    });
    for (const m of customerMessages) {
      if (m.senderId === m.thread.userId) unreadByThread.set(m.threadId, (unreadByThread.get(m.threadId) ?? 0) + 1);
    }

    const now = Date.now();
    const all: InboxItem[] = threads.map((t) => {
      const last = t.messages[0];
      const fromCustomer = last ? last.senderId === t.userId : true;
      const awaitingReply = t.status === InquiryStatus.OPEN && fromCustomer;
      return {
        id: t.id,
        number: t.number,
        status: t.status,
        routedAt: t.routedAt?.toISOString() ?? null,
        awaitingReply,
        priority: awaitingReply && now - t.lastMessageAt.getTime() > RESPONSE_TARGET_MS,
        source: t._count.messages > 0 ? 'DESIGN' : t.product ? 'PRODUCT' : 'STORE',
        product: t.product ? { id: t.product.id, slug: t.product.slug, name: t.product.name, thumbnailUrl: t.product.images[0]?.url ?? null } : null,
        customer: t.user,
        lastMessage: last ? { body: last.body, sentAt: last.sentAt.toISOString(), fromCustomer } : null,
        unreadCount: unreadByThread.get(t.id) ?? 0,
        createdAt: t.createdAt.toISOString(),
        lastMessageAt: t.lastMessageAt.toISOString(),
      };
    });

    const today = startOfToday().getTime();
    const metrics: InboxMetrics = {
      total: all.length,
      today: all.filter((i) => new Date(i.createdAt).getTime() >= today).length,
      unread: all.filter((i) => i.unreadCount > 0).length,
      awaiting: all.filter((i) => i.awaitingReply).length,
      priority: all.filter((i) => i.priority).length,
      routed: all.filter((i) => i.routedAt !== null).length,
      closed: all.filter((i) => i.status === InquiryStatus.CLOSED).length,
    };

    const needle = q?.trim().toLocaleLowerCase('tr');
    const items = all.filter((i) => {
      switch (filter) {
        case 'unread':
          if (i.unreadCount === 0) return false;
          break;
        case 'awaiting':
          if (!i.awaitingReply) return false;
          break;
        case 'closed':
          if (i.status !== InquiryStatus.CLOSED) return false;
          break;
        case 'routed':
          if (i.routedAt === null) return false;
          break;
        case 'priority':
          if (!i.priority) return false;
          break;
        default:
          break;
      }
      if (!needle) return true;
      return [i.customer.name, i.product?.name, `tlp-${String(i.number).padStart(5, '0')}`, String(i.number)].some((s) =>
        s?.toLocaleLowerCase('tr').includes(needle),
      );
    });
    return { items, metrics };
  }

  /** Everything the context column shows for one thread; the caller has already checked ownership. */
  async context(vendorId: string, threadId: string) {
    const thread = await this.prisma.inquiryThread.findUniqueOrThrow({
      where: { id: threadId },
      include: {
        user: { select: { id: true, name: true } },
        product: {
          select: {
            id: true,
            slug: true,
            name: true,
            sku: true,
            price: true,
            currency: true,
            status: true,
            stock: true,
            leadTimeDays: true,
            images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } },
            variants: { orderBy: { sortOrder: 'asc' }, select: { name: true, sku: true, stock: true, leadTimeDays: true, available: true, priceDelta: true } },
          },
        },
        messages: {
          where: { attachedDesignId: { not: null } },
          orderBy: { sentAt: 'desc' },
          take: 1,
          select: { attachedSummary: true, attachedDesign: { select: { id: true, name: true } } },
        },
      },
    });
    const [inquiryCount, lastMessage] = await Promise.all([
      this.prisma.inquiryThread.count({ where: { vendorId, userId: thread.userId } }),
      this.prisma.message.findFirst({ where: { threadId }, orderBy: { sentAt: 'desc' }, select: { senderId: true, sentAt: true } }),
    ]);

    const snapshot = thread.messages[0]?.attachedSummary as
      | { designName: string; roomName: string; currency: string; total: number; capturedAt: string; lines: { productId: string; name: string; variantName: string | null; unitPrice: number; vendorId: string }[] }
      | undefined;
    // Only this vendor's lines of the design are relevant; enrich them with the live product facts.
    const ownLines = snapshot?.lines.filter((l) => l.vendorId === vendorId) ?? [];
    const lineProducts = ownLines.length
      ? await this.prisma.product.findMany({
          where: { id: { in: [...new Set(ownLines.map((l) => l.productId))] }, vendorId },
          select: {
            id: true,
            slug: true,
            sku: true,
            anchorType: true,
            leadTimeDays: true,
            variants: { select: { name: true, sku: true, stock: true, leadTimeDays: true, available: true, priceDelta: true } },
          },
        })
      : [];
    const byProduct = new Map(lineProducts.map((p) => [p.id, p]));

    const p = thread.product;
    const fromCustomer = lastMessage ? lastMessage.senderId === thread.userId : true;
    return {
      thread: {
        id: thread.id,
        number: thread.number,
        status: thread.status,
        routedAt: thread.routedAt?.toISOString() ?? null,
        vendorNote: thread.vendorNote,
        createdAt: thread.createdAt.toISOString(),
        awaitingReply: thread.status === InquiryStatus.OPEN && fromCustomer,
        source: (snapshot ? 'DESIGN' : p ? 'PRODUCT' : 'STORE') as InquirySource,
      },
      customer: { id: thread.user.id, name: thread.user.name, inquiryCount },
      product: p
        ? {
            id: p.id,
            slug: p.slug,
            name: p.name,
            sku: p.sku,
            price: Number(p.price),
            currency: p.currency,
            status: p.status,
            thumbnailUrl: p.images[0]?.url ?? null,
            stock: p.variants.length === 0 ? p.stock : null,
            leadTimeDays: p.variants.length === 0 ? p.leadTimeDays : null,
            variants: p.variants.map((v) => ({ ...v, priceDelta: Number(v.priceDelta) })),
          }
        : null,
      design: snapshot
        ? {
            name: snapshot.designName,
            roomName: snapshot.roomName,
            currency: snapshot.currency,
            total: snapshot.total,
            capturedAt: snapshot.capturedAt,
            itemCount: snapshot.lines.length,
            lines: ownLines.map((l) => {
              const product = byProduct.get(l.productId);
              const variant = product?.variants.find((v) => v.name === l.variantName);
              return {
                productId: l.productId,
                name: l.name,
                variantName: l.variantName,
                unitPrice: l.unitPrice,
                sku: variant?.sku ?? product?.sku ?? null,
                slug: product?.slug ?? null,
                priceDelta: variant?.priceDelta !== undefined ? Number(variant.priceDelta) : null,
                leadTimeDays: variant?.leadTimeDays ?? product?.leadTimeDays ?? null,
                anchorType: product?.anchorType ?? null,
              };
            }),
          }
        : null,
    };
  }

  async setStatus(threadId: string, status: InquiryStatus): Promise<void> {
    await this.prisma.inquiryThread.update({ where: { id: threadId }, data: { status } });
  }

  async setRouted(threadId: string, routed: boolean): Promise<Date | null> {
    const routedAt = routed ? new Date() : null;
    await this.prisma.inquiryThread.update({ where: { id: threadId }, data: { routedAt } });
    return routedAt;
  }

  async setNote(threadId: string, note: string): Promise<string | null> {
    const value = note.trim() || null;
    await this.prisma.inquiryThread.update({ where: { id: threadId }, data: { vendorNote: value } });
    return value;
  }

  /** Marks every unread customer message of the vendor's threads as read. */
  async readAll(vendorId: string): Promise<number> {
    const where: Prisma.MessageWhereInput = { readAt: null, thread: { vendorId } };
    const candidates = await this.prisma.message.findMany({ where, select: { id: true, senderId: true, thread: { select: { userId: true } } } });
    const ids = candidates.filter((m) => m.senderId === m.thread.userId).map((m) => m.id);
    if (ids.length === 0) return 0;
    const res = await this.prisma.message.updateMany({ where: { id: { in: ids } }, data: { readAt: new Date() } });
    return res.count;
  }
}
