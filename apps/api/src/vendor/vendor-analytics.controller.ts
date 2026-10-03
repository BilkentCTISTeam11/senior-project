import { Controller, Get, NotFoundException, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID } from 'class-validator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { InquiryStatus, InteractionType, Prisma, ProductStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';

const DAY = 86_400_000;
const TRACKED = [InteractionType.VIEW, InteractionType.FAVOURITE, InteractionType.PLACE, InteractionType.INQUIRY] as const;
type Tracked = (typeof TRACKED)[number];
type Counts = Record<Tracked, number>;
const emptyCounts = (): Counts => ({ VIEW: 0, FAVOURITE: 0, PLACE: 0, INQUIRY: 0 });

class AnalyticsQuery {
  @ApiPropertyOptional({ enum: [7, 30, 90], default: 30 })
  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @IsIn([7, 30, 90])
  days: 7 | 30 | 90 = 30;

  @ApiPropertyOptional({ description: 'Limit everything to one of the vendor\'s products' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ enum: ['day', 'week'], description: 'Trend bucket; defaults to day up to 30 days, week above' })
  @IsOptional()
  @IsIn(['day', 'week'])
  bucket?: 'day' | 'week';
}

/** Percentage change against the previous period; null when there was nothing to compare with. */
const pct = (now: number, before: number): number | null => (before === 0 ? null : Math.round(((now - before) / before) * 1000) / 10);
const rate = (part: number, whole: number): number | null => (whole === 0 ? null : Math.round((part / whole) * 1000) / 10);

/** UTC start of the day, or of the Monday of that week (what Postgres date_trunc('week') returns). */
function bucketStart(date: Date, bucket: 'day' | 'week'): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  if (bucket === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
}

/**
 * V16 Analitik Genel Bakış and V28 Performans ve Yerleştirme [FR-VND-04, FR-MAP-06]: what customers did with the
 * vendor's products (views, favourites, room placements, inquiries), compared with the previous period. Everything
 * comes from the interaction log and the inquiry threads, scoped to the caller's own products.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/analytics')
export class VendorAnalyticsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Overview: totals with change, trend, most viewed products and the conversion funnel' })
  async overview(@VendorId() vendorId: string, @Query() query: AnalyticsQuery) {
    const data = await this.collect(vendorId, query);
    const { totals, previous } = data;
    return {
      range: data.range,
      products: data.products,
      metrics: {
        views: this.metric(totals.VIEW, previous.VIEW),
        inquiries: this.metric(totals.INQUIRY, previous.INQUIRY),
        favourites: this.metric(totals.FAVOURITE, previous.FAVOURITE),
        conversion: {
          value: rate(totals.INQUIRY, totals.VIEW),
          // Points, not percent: 3.8% → 4.4% is +0.6.
          delta: this.pointsDelta(rate(totals.INQUIRY, totals.VIEW), rate(previous.INQUIRY, previous.VIEW)),
        },
      },
      trend: data.trend,
      topProducts: [...data.perProduct].sort((a, b) => b.views - a.views).slice(0, 5),
      funnel: [
        { key: 'views', count: totals.VIEW },
        { key: 'favourites', count: totals.FAVOURITE },
        { key: 'placements', count: totals.PLACE },
        { key: 'inquiries', count: totals.INQUIRY },
      ],
    };
  }

  @Get('performance')
  @ApiOperation({ summary: 'Placement and inquiry performance: totals, trend, funnel to answered inquiries, top placed products' })
  async performance(@VendorId() vendorId: string, @Query() query: AnalyticsQuery) {
    const data = await this.collect(vendorId, query);
    const { totals, previous } = data;
    const productFilter = query.productId ? { productId: query.productId } : {};
    const [openInquiries, rating, previousRating] = await Promise.all([
      this.prisma.inquiryThread.count({ where: { vendorId, status: InquiryStatus.OPEN, ...productFilter } }),
      this.averageRating(vendorId, data.from, data.to, query.productId),
      this.averageRating(vendorId, data.previousFrom, data.from, query.productId),
    ]);
    return {
      range: data.range,
      products: data.products,
      metrics: {
        views: this.metric(totals.VIEW, previous.VIEW),
        placements: this.metric(totals.PLACE, previous.PLACE),
        openInquiries,
        rating: {
          value: rating,
          delta: rating !== null && previousRating !== null ? Math.round((rating - previousRating) * 10) / 10 : null,
        },
      },
      trend: data.trend,
      funnel: [
        { key: 'views', count: totals.VIEW },
        { key: 'placements', count: totals.PLACE },
        { key: 'inquiries', count: totals.INQUIRY },
        { key: 'replied', count: data.replied },
      ],
      topPlaced: [...data.perProduct].sort((a, b) => b.placements - a.placements || b.inquiries - a.inquiries).filter((p) => p.placements > 0 || p.inquiries > 0).slice(0, 10),
    };
  }

  private metric(now: number, before: number) {
    return { value: now, delta: pct(now, before) };
  }

  private pointsDelta(now: number | null, before: number | null): number | null {
    return now === null || before === null ? null : Math.round((now - before) * 10) / 10;
  }

  private async averageRating(vendorId: string, from: Date, to: Date, productId?: string): Promise<number | null> {
    const agg = await this.prisma.productReview.aggregate({
      where: { status: 'PUBLISHED', createdAt: { gte: from, lt: to }, product: { vendorId }, ...(productId ? { productId } : {}) },
      _avg: { rating: true },
    });
    return agg._avg.rating === null ? null : Math.round(agg._avg.rating * 10) / 10;
  }

  private async collect(vendorId: string, query: AnalyticsQuery) {
    const days = query.days;
    const to = new Date();
    const from = new Date(to.getTime() - days * DAY);
    const previousFrom = new Date(from.getTime() - days * DAY);
    const bucket = query.bucket ?? (days <= 30 ? 'day' : 'week');

    const products = await this.prisma.product.findMany({
      where: { vendorId, deletedAt: null, status: { not: ProductStatus.DELETED } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    if (query.productId && !products.some((p) => p.id === query.productId)) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
    }
    const productFilter = query.productId ? Prisma.sql`and p.id = ${query.productId}` : Prisma.empty;
    const types = Prisma.join(TRACKED.map((t) => Prisma.sql`${t}`));

    const [current, before, perProductRows, trendRows, replied] = await Promise.all([
      this.totals(vendorId, from, to, query.productId),
      this.totals(vendorId, previousFrom, from, query.productId),
      this.prisma.interactionEvent.groupBy({
        by: ['productId', 'type'],
        where: {
          type: { in: [...TRACKED] },
          createdAt: { gte: from, lt: to },
          product: { vendorId, deletedAt: null },
          ...(query.productId ? { productId: query.productId } : {}),
        },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<{ bucket: Date; type: Tracked; n: number }[]>`
        select date_trunc(${bucket}, e.created_at) as bucket, e.type::text as type, count(*)::int as n
        from interaction_events e
        join products p on p.id = e.product_id
        where p.vendor_id = ${vendorId}
          and e.created_at >= ${from} and e.created_at < ${to}
          and e.type::text in (${types})
          ${productFilter}
        group by 1, 2`,
      this.prisma.inquiryThread.count({
        where: {
          vendorId,
          createdAt: { gte: from, lt: to },
          ...(query.productId ? { productId: query.productId } : {}),
          messages: { some: { sender: { role: Role.VENDOR_USER } } },
        },
      }),
    ]);

    const names = new Map(products.map((p) => [p.id, p.name]));
    const perProduct = new Map<string, { id: string; name: string; views: number; favourites: number; placements: number; inquiries: number }>();
    for (const row of perProductRows) {
      if (!row.productId) continue;
      const entry = perProduct.get(row.productId) ?? { id: row.productId, name: names.get(row.productId) ?? '', views: 0, favourites: 0, placements: 0, inquiries: 0 };
      const n = row._count._all;
      if (row.type === InteractionType.VIEW) entry.views = n;
      else if (row.type === InteractionType.FAVOURITE) entry.favourites = n;
      else if (row.type === InteractionType.PLACE) entry.placements = n;
      else if (row.type === InteractionType.INQUIRY) entry.inquiries = n;
      perProduct.set(row.productId, entry);
    }

    // Zero-filled buckets so the chart has no gaps.
    const step = bucket === 'day' ? DAY : 7 * DAY;
    const trend: { start: string; views: number; favourites: number; placements: number; inquiries: number }[] = [];
    const index = new Map<number, (typeof trend)[number]>();
    for (let at = bucketStart(from, bucket).getTime(); at < to.getTime(); at += step) {
      const point = { start: new Date(at).toISOString(), views: 0, favourites: 0, placements: 0, inquiries: 0 };
      trend.push(point);
      index.set(at, point);
    }
    for (const row of trendRows) {
      const point = index.get(new Date(row.bucket).getTime());
      if (!point) continue;
      if (row.type === InteractionType.VIEW) point.views = row.n;
      else if (row.type === InteractionType.FAVOURITE) point.favourites = row.n;
      else if (row.type === InteractionType.PLACE) point.placements = row.n;
      else if (row.type === InteractionType.INQUIRY) point.inquiries = row.n;
    }

    return {
      from,
      to,
      previousFrom,
      range: { from, to, days, bucket },
      products,
      totals: current,
      previous: before,
      perProduct: [...perProduct.values()],
      trend,
      replied,
    };
  }

  private async totals(vendorId: string, from: Date, to: Date, productId?: string): Promise<Counts> {
    const rows = await this.prisma.interactionEvent.groupBy({
      by: ['type'],
      where: {
        type: { in: [...TRACKED] },
        createdAt: { gte: from, lt: to },
        product: { vendorId, deletedAt: null },
        ...(productId ? { productId } : {}),
      },
      _count: { _all: true },
    });
    const counts = emptyCounts();
    for (const row of rows) counts[row.type as Tracked] = row._count._all;
    return counts;
  }
}
