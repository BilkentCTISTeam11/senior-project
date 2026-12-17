import { Injectable, NotFoundException } from '@nestjs/common';
import {
  AppealStatus,
  AssetStatus,
  InquiryStatus,
  type Prisma,
  ProductStatus,
  ReplyStatus,
  VendorStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { quotaUsage } from '../vendor/quota-usage';
import { NOT_A_SYSTEM_REJECTION } from '../photo-model/accept.sweep';

export const ACTIVE_WINDOW_DAYS = 30;
const VIOLATION_WINDOW_DAYS = 90;
const SLOW_REPLY_MINUTES = 48 * 60;
const DAY = 86_400_000;

export type AccountHealth = 'GOOD' | 'ATTENTION' | 'RISK';

export interface ActivityItem {
  at: Date;
  kind: string;
  label: string | null;
}

/**
 * Derived, read-only views of a vendor for the admin console (A03 "Son aktivite", A25 "Hesap sağlığı").
 * Everything is computed from existing tables; nothing here is stored.
 */
@Injectable()
export class AdminVendorInsightsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * A vendor counts as active when its profile, a product's content or a message from one of its members changed within
   * the window. Used both as a list filter (SQL) and for the "Son aktivite" column.
   */
  activeWhere(since: Date): Prisma.VendorProfileWhereInput {
    return {
      OR: [
        { updatedAt: { gte: since } },
        { products: { some: { contentUpdatedAt: { gte: since } } } },
        { members: { some: { user: { messages: { some: { sentAt: { gte: since } } } } } } },
      ],
    };
  }

  /** Latest activity per vendor for one page of rows (three grouped queries, not one per row). */
  async lastActivity(vendors: { id: string; updatedAt: Date }[]): Promise<Map<string, Date>> {
    const ids = vendors.map((v) => v.id);
    const result = new Map(vendors.map((v) => [v.id, v.updatedAt]));
    if (ids.length === 0) return result;
    const [products, messages] = await Promise.all([
      this.prisma.product.groupBy({ by: ['vendorId'], where: { vendorId: { in: ids } }, _max: { contentUpdatedAt: true } }),
      this.prisma.$queryRaw<{ vendor_id: string; at: Date }[]>`
        SELECT vm.vendor_id, MAX(m.sent_at) AS at
          FROM messages m JOIN vendor_members vm ON vm.user_id = m.sender_id
         WHERE vm.vendor_id = ANY(${ids}::text[])
         GROUP BY vm.vendor_id`,
    ]);
    const bump = (id: string, at: Date | null | undefined) => {
      if (at && at > (result.get(id) ?? new Date(0))) result.set(id, at);
    };
    for (const p of products) bump(p.vendorId, p._max.contentUpdatedAt);
    for (const m of messages) bump(m.vendor_id, m.at);
    return result;
  }

  /** A25 Vendor Detayı ve Hesap Sağlığı. */
  async overview(vendorId: string, now = new Date()) {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { id: vendorId },
      include: {
        plan: true,
        locations: { orderBy: { createdAt: 'asc' } },
        _count: { select: { documents: true } },
      },
    });
    if (!vendor) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Vendor not found.' });
    const since = new Date(now.getTime() - VIOLATION_WINDOW_DAYS * DAY);

    const [activeProducts, openInquiries, response, quotas, rejectedAssets, rejectedReplies, appeals, last, activity, takenDown, messageViolations] =
      await Promise.all([
        this.prisma.product.count({ where: { vendorId, status: ProductStatus.ACTIVE, deletedAt: null, takenDownAt: null } }),
        this.prisma.inquiryThread.count({ where: { vendorId, status: InquiryStatus.OPEN } }),
        this.responseTime(vendorId, since),
        quotaUsage(this.prisma, vendorId, vendor.plan, now),
        // AI-08 repair children are system-made versions, not the vendor's uploads.
        // Review of 82ad7418 (m1): the accept sweep's automatic rejections set no `reviewed_at`; excluded explicitly as well.
        this.prisma.asset3D.count({ where: { product: { vendorId }, repairSourceAssetId: null, status: AssetStatus.REJECTED, reviewedAt: { gte: since }, ...NOT_A_SYSTEM_REJECTION } }),
        this.prisma.reviewReply.count({ where: { vendorId, status: ReplyStatus.REJECTED, decidedAt: { gte: since } } }),
        this.prisma.vendorAppeal.groupBy({ by: ['status'], where: { vendorId }, _count: { _all: true } }),
        this.lastActivity([{ id: vendor.id, updatedAt: vendor.updatedAt }]),
        this.activity(vendorId),
        this.prisma.product.count({ where: { vendorId, takenDownAt: { gte: since } } }),
        // A28: customers' reports about this store's messages that ended in a warning or a restriction.
        this.prisma.messageReport.count({
          where: { reporterSide: 'USER', status: { in: ['WARNED', 'RESTRICTED'] }, decidedAt: { gte: since }, thread: { vendorId } },
        }),
      ]);

    const appealCount = (statuses: AppealStatus[]) =>
      appeals.filter((a) => statuses.includes(a.status)).reduce((n, a) => n + a._count._all, 0);
    const violations = {
      rejectedAssets,
      rejectedReplies,
      takenDownProducts: takenDown,
      messageViolations,
      decidedAppeals: appealCount([AppealStatus.ACCEPTED, AppealStatus.REJECTED]),
    };
    const openAppeals = appealCount([AppealStatus.SUBMITTED, AppealStatus.IN_REVIEW]);
    const rating = Number(vendor.averageRating);

    const reasons: string[] = [];
    if (vendor.status === VendorStatus.SUSPENDED) reasons.push('SUSPENDED');
    // Upheld review reports are not counted: they are about customer reviews the vendor flagged, not the vendor.
    const recentViolations = rejectedAssets + rejectedReplies + takenDown + messageViolations;
    if (recentViolations >= 3) reasons.push('MANY_VIOLATIONS');
    else if (recentViolations > 0) reasons.push('VIOLATIONS');
    if (openAppeals > 0) reasons.push('OPEN_APPEAL');
    if (vendor.documentsRequestedAt && vendor.status === VendorStatus.PENDING) reasons.push('DOCUMENTS_REQUESTED');
    if (response.minutes !== null && response.minutes > SLOW_REPLY_MINUTES) reasons.push('SLOW_REPLIES');
    if (vendor.ratingCount >= 5 && rating < 3.5) reasons.push('LOW_RATING');
    const health: AccountHealth = reasons.some((r) => r === 'SUSPENDED' || r === 'MANY_VIOLATIONS')
      ? 'RISK'
      : reasons.length > 0
        ? 'ATTENTION'
        : 'GOOD';

    return {
      vendor: {
        id: vendor.id,
        companyName: vendor.companyName,
        slug: vendor.slug,
        status: vendor.status,
        logoUrl: vendor.logoUrl,
        createdAt: vendor.createdAt,
        decidedAt: vendor.decidedAt,
        plan: { code: vendor.plan.code, name: vendor.plan.name },
        documentCount: vendor._count.documents,
      },
      lastActivityAt: last.get(vendor.id) ?? vendor.updatedAt,
      health,
      healthReasons: reasons,
      stats: {
        activeProducts,
        averageRating: rating,
        ratingCount: vendor.ratingCount,
        openInquiries,
        averageReplyMinutes: response.minutes,
        repliedThreads: response.count,
      },
      locations: vendor.locations.map((l) => ({
        id: l.id,
        name: l.name,
        address: l.address,
        city: l.city,
        district: l.district,
        latitude: l.latitude,
        longitude: l.longitude,
        pinDeviationM: l.pinDeviationM,
        verifiedAt: l.verifiedAt,
      })),
      quotas,
      violations: { ...violations, windowDays: VIOLATION_WINDOW_DAYS },
      openAppeals,
      activity,
    };
  }

  /** Mean minutes from a customer's first message to the vendor's first reply, threads of the last 90 days. */
  private async responseTime(vendorId: string, since: Date): Promise<{ minutes: number | null; count: number }> {
    const [row] = await this.prisma.$queryRaw<{ minutes: number | null; n: number }[]>`
      SELECT AVG(EXTRACT(EPOCH FROM (reply.sent_at - asked.sent_at)) / 60)::float AS minutes, COUNT(*)::int AS n
        FROM inquiry_threads t
        JOIN LATERAL (SELECT sent_at FROM messages WHERE thread_id = t.id AND sender_id = t.user_id
                       ORDER BY sent_at LIMIT 1) asked ON true
        JOIN LATERAL (SELECT sent_at FROM messages WHERE thread_id = t.id AND sender_id <> t.user_id
                         AND sent_at >= asked.sent_at ORDER BY sent_at LIMIT 1) reply ON true
       WHERE t.vendor_id = ${vendorId} AND t.created_at >= ${since}`;
    return { minutes: row?.minutes === null || row?.minutes === undefined ? null : Math.round(row.minutes), count: row?.n ?? 0 };
  }

  /** "Son aktiviteler": the vendor's own changes and the team's decisions about it, newest first. */
  private async activity(vendorId: string, take = 10): Promise<ActivityItem[]> {
    const [products, assets, documents, appeals, locations, decisions] = await Promise.all([
      this.prisma.product.findMany({
        where: { vendorId },
        orderBy: { contentUpdatedAt: 'desc' },
        take,
        select: { name: true, createdAt: true, contentUpdatedAt: true },
      }),
      this.prisma.asset3D.findMany({
        where: { product: { vendorId }, repairSourceAssetId: null },
        orderBy: { createdAt: 'desc' },
        take,
        select: { createdAt: true, version: true, product: { select: { name: true } } },
      }),
      this.prisma.vendorDocument.findMany({ where: { vendorId }, orderBy: { createdAt: 'desc' }, take, select: { createdAt: true, name: true } }),
      this.prisma.vendorAppeal.findMany({
        where: { vendorId, submittedAt: { not: null } },
        orderBy: { submittedAt: 'desc' },
        take,
        select: { submittedAt: true },
      }),
      this.prisma.storeLocation.findMany({
        where: { vendorId, verifiedAt: { not: null } },
        orderBy: { verifiedAt: 'desc' },
        take,
        select: { verifiedAt: true, name: true },
      }),
      this.prisma.adminAuditLog.findMany({
        where: { targetType: 'vendor', targetId: vendorId, action: { not: 'vendor.document_view' } },
        orderBy: { createdAt: 'desc' },
        take,
        select: { createdAt: true, action: true },
      }),
    ]);
    const items: ActivityItem[] = [
      ...products.map((p) => ({
        at: p.contentUpdatedAt,
        kind: p.contentUpdatedAt.getTime() - p.createdAt.getTime() < 1000 ? 'product_created' : 'product_updated',
        label: p.name,
      })),
      ...assets.map((a) => ({ at: a.createdAt, kind: 'asset_uploaded', label: `${a.product.name} · v${a.version}` })),
      ...documents.map((d) => ({ at: d.createdAt, kind: 'document_uploaded', label: d.name })),
      ...appeals.map((a) => ({ at: a.submittedAt!, kind: 'appeal_submitted', label: null })),
      ...locations.map((l) => ({ at: l.verifiedAt!, kind: 'location_verified', label: l.name })),
      ...decisions.map((d) => ({ at: d.createdAt, kind: d.action, label: null })),
    ];
    return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, take);
  }
}

