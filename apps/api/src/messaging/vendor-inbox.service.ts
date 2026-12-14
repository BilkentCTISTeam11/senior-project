import { Injectable } from '@nestjs/common';
import { InquiryStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ProfessionalService } from '../professional/professional.service';

export type InboxFilter = 'all' | 'unread' | 'awaiting' | 'closed' | 'routed' | 'priority';
/** PRO-V1-6: QUOTE = opened by a project quote request ("teklif iste"). */
export type InquirySource = 'DESIGN' | 'PRODUCT' | 'STORE' | 'QUOTE';

/** A request waiting for the vendor longer than this is "öncelikli" (V08 badge, V24 "Hedef yanıt: 24 sa"). */
export const RESPONSE_TARGET_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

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
  /** PRO-V1-1: `verifiedProfessional` is the admin-approved badge (never the customer's plan). */
  customer: { id: string; name: string; verifiedProfessional: boolean };
  /** PRO-V1-6 D8: "Profesyonel talep", frozen when the thread was opened (the badge above is live). */
  professionalRequest: boolean;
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
  /** PRO-V1-6 D9: request meter (new inquiry threads), calendar months in Europe/Istanbul. Measured only, never billed. */
  requestsThisMonth: number;
  requestsThisMonthProfessional: number;
  requestsLastMonth: number;
  requestsTotal: number;
}

const startOfToday = (): Date => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

/** V08/V09/V12/V13/V24 [FR-VND-12, FR-MSG-04]: the vendor's view of its inquiry threads. */
@Injectable()
export class VendorInboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly professional: ProfessionalService,
  ) {}

  /**
   * Flags (awaiting, priority, unread), filter, search and paging are all computed in SQL so a vendor with thousands of
   * threads sees every one of them: the metrics always cover every thread, `items` is the filtered page.
   */
  async overview(
    vendorId: string,
    filter: InboxFilter,
    q?: string,
    limit = DEFAULT_PAGE_SIZE,
  ): Promise<{
    items: InboxItem[];
    metrics: InboxMetrics;
    total: number;
    limit: number;
    hasMore: boolean;
  }> {
    const pageSize = Math.min(Math.max(Math.trunc(limit) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
    const priorityBefore = new Date(Date.now() - RESPONSE_TARGET_MS);
    const today = startOfToday();
    const needle = q?.trim().toLocaleLowerCase('tr');
    const like = needle ? `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;

    const flags = Prisma.sql`
      select th.id, th.number, th.status::text as status, th.routed_at, th.created_at, th.last_message_at,
             lower(u.name) as customer_name, lower(p.name) as product_name,
             coalesce((select m.sender_id = th.user_id from messages m where m.thread_id = th.id order by m.sent_at desc limit 1), true) as from_customer,
             (select count(*)::int from messages m where m.thread_id = th.id and m.read_at is null and m.sender_id = th.user_id) as unread
      from inquiry_threads th
      join users u on u.id = th.user_id
      left join products p on p.id = th.product_id
      where th.vendor_id = ${vendorId}`;

    const awaiting = Prisma.sql`(f.status = 'OPEN' and f.from_customer)`;
    const filterSql = (() => {
      switch (filter) {
        case 'unread':
          return Prisma.sql`f.unread > 0`;
        case 'awaiting':
          return awaiting;
        case 'closed':
          return Prisma.sql`f.status = 'CLOSED'`;
        case 'routed':
          return Prisma.sql`f.routed_at is not null`;
        case 'priority':
          return Prisma.sql`${awaiting} and f.last_message_at < ${priorityBefore}`;
        default:
          return Prisma.sql`true`;
      }
    })();
    const searchSql = like
      ? Prisma.sql`(f.customer_name like ${like} escape '\\' or f.product_name like ${like} escape '\\'
          or ('tlp-' || lpad(f.number::text, 5, '0')) like ${like} escape '\\' or f.number::text like ${like} escape '\\')`
      : Prisma.sql`true`;

    const [metricRows, countRows, pageRows, meterRows] = await Promise.all([
      this.prisma.$queryRaw<
        {
          total: number;
          today: number;
          unread: number;
          awaiting: number;
          priority: number;
          routed: number;
          closed: number;
        }[]
      >`
        with f as (${flags})
        select count(*)::int as total,
               (count(*) filter (where f.created_at >= ${today}))::int as today,
               (count(*) filter (where f.unread > 0))::int as unread,
               (count(*) filter (where ${awaiting}))::int as awaiting,
               (count(*) filter (where ${awaiting} and f.last_message_at < ${priorityBefore}))::int as priority,
               (count(*) filter (where f.routed_at is not null))::int as routed,
               (count(*) filter (where f.status = 'CLOSED'))::int as closed
        from f`,
      this.prisma.$queryRaw<{ n: number }[]>`
        with f as (${flags}) select count(*)::int as n from f where ${filterSql} and ${searchSql}`,
      this.prisma.$queryRaw<{ id: string; from_customer: boolean; unread: number }[]>`
        with f as (${flags})
        select f.id, f.from_customer, f.unread from f
        where ${filterSql} and ${searchSql}
        order by f.last_message_at desc, f.id desc
        limit ${pageSize}`,
      this.prisma.$queryRaw<
        { this_month: number; this_month_pro: number; last_month: number; total: number }[]
      >`
        with b as (select date_trunc('month', now() at time zone 'Europe/Istanbul') at time zone 'Europe/Istanbul' as m0)
        select (count(*) filter (where e.created_at >= b.m0))::int as this_month,
               (count(*) filter (where e.created_at >= b.m0 and e.professional))::int as this_month_pro,
               (count(*) filter (where e.created_at < b.m0 and e.created_at >= b.m0 - interval '1 month'))::int as last_month,
               count(*)::int as total
        from vendor_request_events e cross join b where e.vendor_id = ${vendorId}`,
    ]);

    const ids = pageRows.map((r) => r.id);
    const threads = ids.length
      ? await this.prisma.inquiryThread.findMany({
          where: { id: { in: ids }, vendorId },
          include: {
            product: {
              select: {
                id: true,
                slug: true,
                name: true,
                images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } },
              },
            },
            user: { select: { id: true, name: true } },
            messages: {
              orderBy: { sentAt: 'desc' },
              take: 1,
              select: { body: true, sentAt: true, senderId: true },
            },
            _count: { select: { messages: { where: { attachedDesignId: { not: null } } } } },
          },
        })
      : [];
    const byId = new Map(threads.map((t) => [t.id, t]));
    const verified = await this.professional.verifiedIds(threads.map((t) => t.user.id));
    const items: InboxItem[] = [];
    for (const row of pageRows) {
      const t = byId.get(row.id);
      if (!t) continue;
      const last = t.messages[0];
      const awaitingReply = t.status === InquiryStatus.OPEN && row.from_customer;
      items.push({
        id: t.id,
        number: t.number,
        status: t.status,
        routedAt: t.routedAt?.toISOString() ?? null,
        awaitingReply,
        priority: awaitingReply && t.lastMessageAt.getTime() < priorityBefore.getTime(),
        source: t.quoteRequestId
          ? 'QUOTE'
          : t._count.messages > 0
            ? 'DESIGN'
            : t.product
              ? 'PRODUCT'
              : 'STORE',
        product: t.product
          ? {
              id: t.product.id,
              slug: t.product.slug,
              name: t.product.name,
              thumbnailUrl: t.product.images[0]?.url ?? null,
            }
          : null,
        customer: { ...t.user, verifiedProfessional: verified.has(t.user.id) },
        professionalRequest: t.professional,
        lastMessage: last
          ? { body: last.body, sentAt: last.sentAt.toISOString(), fromCustomer: row.from_customer }
          : null,
        unreadCount: row.unread,
        createdAt: t.createdAt.toISOString(),
        lastMessageAt: t.lastMessageAt.toISOString(),
      });
    }

    const base = metricRows[0] ?? {
      total: 0,
      today: 0,
      unread: 0,
      awaiting: 0,
      priority: 0,
      routed: 0,
      closed: 0,
    };
    const meter = meterRows[0];
    const m: InboxMetrics = {
      ...base,
      requestsThisMonth: meter?.this_month ?? 0,
      requestsThisMonthProfessional: meter?.this_month_pro ?? 0,
      requestsLastMonth: meter?.last_month ?? 0,
      requestsTotal: meter?.total ?? 0,
    };
    const total = countRows[0]?.n ?? 0;
    return { items, metrics: m, total, limit: pageSize, hasMore: total > items.length };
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
            variants: {
              orderBy: { sortOrder: 'asc' },
              select: {
                name: true,
                sku: true,
                stock: true,
                leadTimeDays: true,
                available: true,
                priceDelta: true,
              },
            },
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
    const [inquiryCount, lastMessage, verifiedProfessional] = await Promise.all([
      this.prisma.inquiryThread.count({ where: { vendorId, userId: thread.userId } }),
      this.prisma.message.findFirst({
        where: { threadId },
        orderBy: { sentAt: 'desc' },
        select: { senderId: true, sentAt: true },
      }),
      this.professional.isVerified(thread.userId),
    ]);

    const snapshot = thread.messages[0]?.attachedSummary as
      | {
          designName: string;
          roomName: string;
          currency: string;
          total: number;
          capturedAt: string;
          lines: {
            productId: string;
            name: string;
            variantName: string | null;
            unitPrice: number;
            currency?: string;
            vendorId: string;
          }[];
        }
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
            currency: true,
            leadTimeDays: true,
            variants: {
              select: {
                name: true,
                sku: true,
                stock: true,
                leadTimeDays: true,
                available: true,
                priceDelta: true,
              },
            },
          },
        })
      : [];
    const byProduct = new Map(lineProducts.map((p) => [p.id, p]));

    const hasOtherVendorLines = snapshot && ownLines.length !== snapshot.lines.length;
    // Older snapshots stored the entire design. Match summarizeCost's rounded per-line accumulation.
    const ownTotal = ownLines.reduce((total, line) =>
      Math.round((total + Math.round(line.unitPrice * 100) / 100) * 100) / 100, 0);
    const ownCurrency = ownLines[0]?.currency ??
      (ownLines[0] ? byProduct.get(ownLines[0].productId)?.currency : undefined) ?? snapshot?.currency;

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
        source: (thread.quoteRequestId
          ? 'QUOTE'
          : snapshot
            ? 'DESIGN'
            : p
              ? 'PRODUCT'
              : 'STORE') as InquirySource,
        professionalRequest: thread.professional,
      },
      customer: { id: thread.user.id, name: thread.user.name, inquiryCount, verifiedProfessional },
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
            currency: hasOtherVendorLines ? ownCurrency! : snapshot.currency,
            total: hasOtherVendorLines ? ownTotal : snapshot.total,
            capturedAt: snapshot.capturedAt,
            itemCount: ownLines.length,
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
    await this.prisma.inquiryThread.update({
      where: { id: threadId },
      data: { vendorNote: value },
    });
    return value;
  }

  /** Marks every unread customer message of the vendor's threads as read. */
  async readAll(vendorId: string): Promise<number> {
    const where: Prisma.MessageWhereInput = { readAt: null, thread: { vendorId } };
    const candidates = await this.prisma.message.findMany({
      where,
      select: { id: true, senderId: true, thread: { select: { userId: true } } },
    });
    const ids = candidates.filter((m) => m.senderId === m.thread.userId).map((m) => m.id);
    if (ids.length === 0) return 0;
    const res = await this.prisma.message.updateMany({
      where: { id: { in: ids } },
      data: { readAt: new Date() },
    });
    return res.count;
  }
}

export type InboxOverview = Awaited<ReturnType<VendorInboxService['overview']>>;
export type InboxContext = Awaited<ReturnType<VendorInboxService['context']>>;
