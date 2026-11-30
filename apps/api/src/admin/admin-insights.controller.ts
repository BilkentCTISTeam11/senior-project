import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { type Response } from 'express';
import { CSV_BOM, csvLine } from '../common/csv-write';
import { Roles } from '../common/decorators/roles.decorator';
import { Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { ADMIN_AREAS, AdminAreas, NotOnPhone } from './admin-access';
import { AdminProductModerationService } from './admin-product-moderation.service';
import { ACTIVE_WINDOW_DAYS, AdminVendorInsightsService } from './admin-vendor-insights.service';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const utc = (d: Date) => Prisma.sql`${d}::timestamptz AT TIME ZONE 'UTC'`;
/** The same thresholds as the A11 checks and the product publishing policy (A17). */
const MIN_IMAGES = 3;
const MIN_DESCRIPTION = 120;

const PERIODS = ['7', '30', '90'] as const;

class AnalyticsQuery {
  @ApiPropertyOptional({ enum: PERIODS, default: '30' })
  @IsOptional()
  @IsIn(PERIODS)
  days?: (typeof PERIODS)[number];

  @ApiPropertyOptional({ description: 'A category and everything under it' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

interface Durations {
  vendor: number | null;
  product: number | null;
  report: number | null;
}

/**
 * A09 Admin Özeti and A16 Platform Analitiği [FR-ADM-05], read from what the platform already records:
 * vendor profiles and decisions, the product review versions, reports and appeals, inquiry threads and the
 * interaction log. Nothing is estimated; a figure the platform does not record (vendor redirects) is not shown.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas(...ADMIN_AREAS)
@Controller('admin')
export class AdminInsightsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly products: AdminProductModerationService,
    private readonly vendors: AdminVendorInsightsService,
  ) {}

  @Get('overview')
  @ApiOperation({ summary: 'A09: pending work, response times against the A18 targets (last 7 days) and platform health' })
  async overview() {
    const now = new Date();
    const values = await this.settings.all();
    const weekAgo = new Date(now.getTime() - 7 * DAY);
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [pendingVendors, oldestPending, productCounts, oldestProduct, openReviewReports, openMessageReports, openAppeals, oldestReport, approvedVendors, approvedThisMonth, durations, withinTarget, health] =
      await Promise.all([
        this.prisma.vendorProfile.count({ where: { status: 'PENDING' } }),
        this.prisma.vendorProfile.findFirst({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
        this.products.counts(),
        this.prisma.$queryRaw<{ at: Date | null }[]>`
          SELECT min(p.content_updated_at) AS at FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
           WHERE p.deleted_at IS NULL AND p.status = 'ACTIVE' AND p.taken_down_at IS NULL AND v.status = 'APPROVED'
             AND (p.moderated_version IS NULL OR p.moderated_version < p.content_version)`,
        this.prisma.reviewReport.count({ where: { status: 'OPEN' } }),
        this.prisma.messageReport.count({ where: { status: 'OPEN' } }),
        this.prisma.vendorAppeal.count({ where: { status: { in: ['SUBMITTED', 'IN_REVIEW'] } } }),
        this.prisma.$queryRaw<{ at: Date | null }[]>`
          SELECT min(at) AS at FROM (
            SELECT min(created_at) AS at FROM review_reports WHERE status = 'OPEN'
            UNION ALL SELECT min(created_at) FROM message_reports WHERE status = 'OPEN') x`,
        this.prisma.vendorProfile.count({ where: { status: 'APPROVED' } }),
        this.prisma.vendorProfile.count({ where: { status: 'APPROVED', decidedAt: { gte: monthStart } } }),
        this.durations(weekAgo),
        this.reportsWithinTarget(new Date(now.getTime() - 30 * DAY), values['sla.reportHours']),
        this.health(now),
      ]);
    const ageHours = (at: Date | null | undefined) => (at ? Math.round(((now.getTime() - at.getTime()) / HOUR) * 10) / 10 : null);
    const pendingAge = ageHours(oldestPending?.createdAt);
    const productAge = ageHours(oldestProduct[0]?.at);
    const reportAge = ageHours(oldestReport[0]?.at);
    const openReports = openReviewReports + openMessageReports;
    const over = (age: number | null, target: number) => age !== null && age > target;
    return {
      generatedAt: now,
      cards: {
        pendingVendors: { count: pendingVendors, oldestHours: pendingAge },
        productReview: { count: productCounts.queue, highRisk: productCounts.highRisk },
        openReports: { count: openReports, withinTargetPercent: withinTarget },
        activeVendors: { count: approvedVendors, approvedThisMonth },
      },
      queues: [
        { key: 'vendors', count: pendingVendors, oldestHours: pendingAge, priority: over(pendingAge, values['sla.vendorApplicationHours']) ? 'HIGH' : 'NORMAL', to: '/admin/vendors' },
        {
          key: 'products',
          count: productCounts.queue,
          oldestHours: productAge,
          priority: productCounts.highRisk > 0 || over(productAge, values['sla.productReviewHours']) ? 'HIGH' : 'NORMAL',
          to: '/admin/products',
        },
        { key: 'reports', count: openReports, oldestHours: reportAge, priority: over(reportAge, values['sla.reportHours']) ? 'HIGH' : 'NORMAL', to: '/admin/moderation/queue' },
        { key: 'appeals', count: openAppeals, oldestHours: null, priority: 'NORMAL', to: '/admin/moderation/queue' },
      ],
      responseTimes: {
        windowDays: 7,
        actual: durations,
        target: { vendor: values['sla.vendorApplicationHours'], product: values['sla.productReviewHours'], report: values['sla.reportHours'] },
      },
      health,
    };
  }

  @Get('overview/export.csv')
  @NotOnPhone()
  @ApiOperation({ summary: '"Rapor indir": the overview figures as CSV' })
  async exportOverview(@Res() res: Response): Promise<void> {
    const o = await this.overview();
    const lines = [
      csvLine(['Gösterge', 'Değer']),
      csvLine(['Oluşturulma', o.generatedAt.toISOString()]),
      csvLine(['Bekleyen vendor', o.cards.pendingVendors.count]),
      csvLine(['En eski başvuru (saat)', o.cards.pendingVendors.oldestHours]),
      csvLine(['Ürün inceleme kuyruğu', o.cards.productReview.count]),
      csvLine(['Yüksek riskli ürün', o.cards.productReview.highRisk]),
      csvLine(['Açık rapor', o.cards.openReports.count]),
      csvLine(['Hedef içinde çözülen rapor (%, 30 gün)', o.cards.openReports.withinTargetPercent]),
      csvLine(['Aktif vendor', o.cards.activeVendors.count]),
      csvLine(['Bu ay onaylanan vendor', o.cards.activeVendors.approvedThisMonth]),
      csvLine(['Vendor kararı medyan (saat, 7 gün)', o.responseTimes.actual.vendor]),
      csvLine(['Ürün inceleme medyan (saat, 7 gün)', o.responseTimes.actual.product]),
      csvLine(['Rapor çözümü medyan (saat, 7 gün)', o.responseTimes.actual.report]),
      csvLine(['Yayındaki ürün', o.health.liveProducts]),
      csvLine(['Eksik içerikli yayındaki ürün', o.health.incompleteProducts]),
      csvLine(['Pasif vendor', o.health.idleVendors]),
    ];
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="renoda-admin-ozet.csv"');
    res.send(CSV_BOM + lines.join(''));
  }

  /** Median hours from arrival to decision for what was decided in the window. */
  private async durations(since: Date): Promise<Durations> {
    const [row] = await this.prisma.$queryRaw<{ vendor: number | null; product: number | null; report: number | null }[]>`
      SELECT
        (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM decided_at - created_at) / 3600)
           FROM vendor_profiles WHERE decided_at >= ${utc(since)} AND status IN ('APPROVED', 'REJECTED'))::float AS vendor,
        (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM moderated_at - content_updated_at) / 3600)
           FROM products WHERE moderated_at >= ${utc(since)} AND moderated_at >= content_updated_at)::float AS product,
        (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY h) FROM (
            SELECT extract(epoch FROM decided_at - created_at) / 3600 AS h FROM review_reports WHERE decided_at >= ${utc(since)}
            UNION ALL
            SELECT extract(epoch FROM decided_at - created_at) / 3600 FROM message_reports WHERE decided_at >= ${utc(since)}) x)::float AS report`;
    const round = (n: number | null | undefined) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);
    return { vendor: round(row?.vendor), product: round(row?.product), report: round(row?.report) };
  }

  /** Share of reports decided in the window within the target time (A09 "SLA içinde"). */
  private async reportsWithinTarget(since: Date, hours: number): Promise<number | null> {
    const [row] = await this.prisma.$queryRaw<{ total: number; ok: number }[]>`
      SELECT count(*)::int AS total, count(*) FILTER (WHERE h <= ${hours})::int AS ok FROM (
        SELECT extract(epoch FROM decided_at - created_at) / 3600 AS h FROM review_reports WHERE decided_at >= ${utc(since)}
        UNION ALL
        SELECT extract(epoch FROM decided_at - created_at) / 3600 FROM message_reports WHERE decided_at >= ${utc(since)}) x`;
    return row && row.total > 0 ? Math.round((row.ok / row.total) * 100) : null;
  }

  private async health(now: Date) {
    const [counts] = await this.prisma.$queryRaw<{ live: number; incomplete: number }[]>`
      SELECT count(*)::int AS live,
             count(*) FILTER (WHERE (SELECT count(*) FROM product_images i WHERE i.product_id = p.id) < ${MIN_IMAGES}
                                 OR char_length(p.description) < ${MIN_DESCRIPTION}
                                 OR cardinality(p.materials) = 0)::int AS incomplete
        FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
       WHERE p.deleted_at IS NULL AND p.status = 'ACTIVE' AND p.taken_down_at IS NULL AND v.status = 'APPROVED'`;
    const idleVendors = await this.prisma.vendorProfile.count({
      where: { status: 'APPROVED', NOT: this.vendors.activeWhere(new Date(now.getTime() - ACTIVE_WINDOW_DAYS * DAY)) },
    });
    return { liveProducts: counts?.live ?? 0, incompleteProducts: counts?.incomplete ?? 0, idleVendors, idleWindowDays: ACTIVE_WINDOW_DAYS, checkedAt: now };
  }

  @Get('analytics')
  @ApiOperation({ summary: 'A16: views, design placements and inquiries with the previous period, trend, top categories, content-quality effect' })
  async analytics(@Query() query: AnalyticsQuery) {
    const days = Number(query.days ?? '30');
    const now = new Date();
    const from = new Date(now.getTime() - days * DAY);
    const prevFrom = new Date(from.getTime() - days * DAY);
    const scope = this.productScope(query);

    const events = (type: 'VIEW' | 'PLACE', start: Date, end: Date) => this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM interaction_events e JOIN products p ON p.id = e.product_id
       WHERE e.type = ${type}::"InteractionType" AND e.created_at >= ${utc(start)} AND e.created_at < ${utc(end)} AND ${scope}`;
    const inquiries = (start: Date, end: Date) => this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM inquiry_threads t LEFT JOIN products p ON p.id = t.product_id
       WHERE t.created_at >= ${utc(start)} AND t.created_at < ${utc(end)}
         AND ${query.categoryId ? scope : query.vendorId ? Prisma.sql`t.vendor_id = ${query.vendorId}` : Prisma.sql`TRUE`}`;

    const bucket = days > 30 ? 'week' : 'day';
    const [views, prevViews, places, prevPlaces, inq, prevInq, activeVendors, newVendors, trend, categories, quality] = await Promise.all([
      events('VIEW', from, now),
      events('VIEW', prevFrom, from),
      events('PLACE', from, now),
      events('PLACE', prevFrom, from),
      inquiries(from, now),
      inquiries(prevFrom, from),
      this.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(DISTINCT p.vendor_id)::int AS n FROM interaction_events e JOIN products p ON p.id = e.product_id
         WHERE e.created_at >= ${utc(from)} AND ${scope}`,
      this.prisma.vendorProfile.count({ where: { status: 'APPROVED', decidedAt: { gte: from } } }),
      this.prisma.$queryRaw<{ at: Date; views: number; places: number; inquiries: number }[]>`
        WITH buckets AS (
          SELECT generate_series(date_trunc(${bucket}, ${utc(from)}), date_trunc(${bucket}, ${utc(now)}), ${`1 ${bucket}`}::interval) AS at
        )
        SELECT b.at,
          (SELECT count(*) FROM interaction_events e JOIN products p ON p.id = e.product_id
            WHERE e.type = 'VIEW' AND date_trunc(${bucket}, e.created_at) = b.at AND e.created_at >= ${utc(from)} AND ${scope})::int AS views,
          (SELECT count(*) FROM interaction_events e JOIN products p ON p.id = e.product_id
            WHERE e.type = 'PLACE' AND date_trunc(${bucket}, e.created_at) = b.at AND e.created_at >= ${utc(from)} AND ${scope})::int AS places,
          (SELECT count(*) FROM inquiry_threads t LEFT JOIN products p ON p.id = t.product_id
            WHERE date_trunc(${bucket}, t.created_at) = b.at AND t.created_at >= ${utc(from)}
              AND ${query.categoryId ? scope : query.vendorId ? Prisma.sql`t.vendor_id = ${query.vendorId}` : Prisma.sql`TRUE`})::int AS inquiries
        FROM buckets b ORDER BY b.at`,
      this.prisma.$queryRaw<{ id: string; name: string; views: number }[]>`
        SELECT root.id, root.name, count(*)::int AS views
          FROM interaction_events e
          JOIN products p ON p.id = e.product_id
          JOIN categories c ON c.id = p.category_id
          LEFT JOIN categories c1 ON c1.id = c.parent_id
          LEFT JOIN categories c2 ON c2.id = c1.parent_id
          JOIN categories root ON root.id = COALESCE(c2.id, c1.id, c.id)
         WHERE e.type = 'VIEW' AND e.created_at >= ${utc(from)} AND ${scope}
         GROUP BY root.id, root.name ORDER BY views DESC LIMIT 6`,
      this.quality(from, scope),
    ]);
    const change = (cur: number, prev: number) => (prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);
    const n = (r: { n: number }[]) => r[0]?.n ?? 0;
    return {
      period: { days, from, to: now, bucket },
      cards: {
        views: { value: n(views), change: change(n(views), n(prevViews)) },
        places: { value: n(places), change: change(n(places), n(prevPlaces)) },
        inquiries: { value: n(inq), change: change(n(inq), n(prevInq)) },
        activeVendors: { value: n(activeVendors), newlyApproved: newVendors },
      },
      trend,
      categories,
      quality,
    };
  }

  @Get('analytics/export.csv')
  @NotOnPhone()
  @ApiOperation({ summary: '"Rapor indir": the analytics trend and cards as CSV' })
  async exportAnalytics(@Query() query: AnalyticsQuery, @Res() res: Response): Promise<void> {
    const a = await this.analytics(query);
    const lines = [
      csvLine(['Dönem (gün)', a.period.days]),
      csvLine(['Ürün görüntüleme', a.cards.views.value, a.cards.views.change]),
      csvLine(['Tasarıma yerleştirme', a.cards.places.value, a.cards.places.change]),
      csvLine(['Müşteri talebi', a.cards.inquiries.value, a.cards.inquiries.change]),
      csvLine(['Aktif vendor', a.cards.activeVendors.value]),
      csvLine([]),
      csvLine(['Tarih', 'Görüntüleme', 'Yerleştirme', 'Talep']),
      ...a.trend.map((r) => csvLine([r.at.toISOString().slice(0, 10), r.views, r.places, r.inquiries])),
      csvLine([]),
      csvLine(['Kategori', 'Görüntüleme']),
      ...a.categories.map((c) => csvLine([c.name, c.views])),
    ];
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="renoda-platform-analitigi.csv"');
    res.send(CSV_BOM + lines.join(''));
  }

  /** Products a filter covers: a vendor, and/or a category with everything beneath it. */
  private productScope(query: AnalyticsQuery): Prisma.Sql {
    const parts: Prisma.Sql[] = [];
    if (query.vendorId) parts.push(Prisma.sql`p.vendor_id = ${query.vendorId}`);
    if (query.categoryId) {
      parts.push(Prisma.sql`p.category_id IN (
        WITH RECURSIVE sub AS (SELECT id FROM categories WHERE id = ${query.categoryId}
                               UNION ALL SELECT c.id FROM categories c JOIN sub ON c.parent_id = sub.id)
        SELECT id FROM sub)`);
    }
    return parts.length ? Prisma.join(parts, ' AND ') : Prisma.sql`TRUE`;
  }

  /**
   * "İçerik kalitesi etkisi": average views and inquiries per live product in the period, for products with
   * complete content (A11 thresholds) against the rest, and with an approved 3D model against the rest.
   */
  private async quality(from: Date, scope: Prisma.Sql) {
    const rows = await this.prisma.$queryRaw<{ group: string; products: number; views: number; inquiries: number }[]>`
      WITH live AS (
        SELECT p.id,
               ((SELECT count(*) FROM product_images i WHERE i.product_id = p.id) >= ${MIN_IMAGES}
                 AND char_length(p.description) >= ${MIN_DESCRIPTION} AND cardinality(p.materials) > 0) AS complete,
               EXISTS (SELECT 1 FROM assets_3d a WHERE a.product_id = p.id AND a.is_current AND a.status = 'VALIDATED') AS has_model,
               (SELECT count(*) FROM interaction_events e WHERE e.product_id = p.id AND e.type = 'VIEW' AND e.created_at >= ${utc(from)}) AS views,
               (SELECT count(*) FROM inquiry_threads t WHERE t.product_id = p.id AND t.created_at >= ${utc(from)}) AS inquiries
          FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
         WHERE p.deleted_at IS NULL AND p.status = 'ACTIVE' AND p.taken_down_at IS NULL AND v.status = 'APPROVED' AND ${scope}
      )
      SELECT 'complete' AS "group", count(*)::int AS products, COALESCE(avg(views), 0)::float AS views, COALESCE(avg(inquiries), 0)::float AS inquiries FROM live WHERE complete
      UNION ALL SELECT 'incomplete', count(*)::int, COALESCE(avg(views), 0)::float, COALESCE(avg(inquiries), 0)::float FROM live WHERE NOT complete
      UNION ALL SELECT 'model', count(*)::int, COALESCE(avg(views), 0)::float, COALESCE(avg(inquiries), 0)::float FROM live WHERE has_model
      UNION ALL SELECT 'noModel', count(*)::int, COALESCE(avg(views), 0)::float, COALESCE(avg(inquiries), 0)::float FROM live WHERE NOT has_model`;
    const by = Object.fromEntries(rows.map((r) => [r.group, { products: r.products, views: Math.round(r.views * 10) / 10, inquiries: Math.round(r.inquiries * 100) / 100 }]));
    const lift = (a?: { products: number; views: number }, b?: { products: number; views: number }) => (a && b && a.products > 0 && b.products > 0 && b.views > 0 ? Math.round(((a.views - b.views) / b.views) * 1000) / 10 : null);
    return { groups: by, completeLift: lift(by.complete, by.incomplete), modelLift: lift(by.model, by.noModel) };
  }
}
