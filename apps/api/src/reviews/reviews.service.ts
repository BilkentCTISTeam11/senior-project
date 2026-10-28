import { isObjectProduct } from '../catalog/object-product';
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InteractionType, type Prisma, ProductStatus, ReviewStatus, VendorStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Customer-facing review rules and the counters that hang off published reviews. */
@Injectable()
export class ReviewsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * `Product.averageScore/reviewCount` follow the PUBLISHED reviews only.
   * Moderation passes its transaction client so the counters change together with the review.
   */
  async recomputeProduct(productId: string, db: Prisma.TransactionClient = this.prisma): Promise<void> {
    const agg = await db.productReview.aggregate({
      where: { productId, status: ReviewStatus.PUBLISHED },
      _avg: { rating: true },
      _count: { _all: true },
    });
    await db.product.update({
      where: { id: productId },
      data: { averageScore: Number((agg._avg.rating ?? 0).toFixed(2)), reviewCount: agg._count._all },
    });
  }

  /** `VendorProfile.averageRating/ratingCount` follow the PUBLISHED store reviews only. */
  async recomputeVendor(vendorId: string, db: Prisma.TransactionClient = this.prisma): Promise<void> {
    const agg = await db.storeReview.aggregate({
      where: { vendorId, status: ReviewStatus.PUBLISHED },
      _avg: { rating: true },
      _count: { _all: true },
    });
    await db.vendorProfile.update({
      where: { id: vendorId },
      data: { averageRating: Number((agg._avg.rating ?? 0).toFixed(2)), ratingCount: agg._count._all },
    });
  }

  /** CON-14: only customers who engaged with the product may review it (placed it in a design or asked about it). */
  private async assertProductEligible(userId: string, productId: string): Promise<void> {
    const engaged = await this.prisma.interactionEvent.findFirst({
      where: { userId, productId, type: { in: [InteractionType.PLACE, InteractionType.INQUIRY] } },
      select: { id: true },
    });
    if (!engaged) {
      throw new ForbiddenException({
        code: 'REVIEW_NOT_ELIGIBLE',
        message: 'You can review a product after placing it in a design or asking the vendor about it.',
      });
    }
  }

  private async livePublicProduct(productId: string) {
    const product = await this.prisma.product.findFirst({
      where: { kind: 'OBJECT', id: productId, deletedAt: null, takenDownAt: null, status: ProductStatus.ACTIVE, vendor: { status: VendorStatus.APPROVED } },
      select: { id: true, kind: true, vendorId: true },
    });
    if (!isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
    return product;
  }

  async reviewProduct(userId: string, productId: string, input: { rating: number; body: string }) {
    await this.livePublicProduct(productId);
    await this.assertProductEligible(userId, productId);
    const existing = await this.prisma.productReview.findUnique({ where: { productId_userId: { productId, userId } }, select: { id: true } });
    if (existing) throw new ConflictException({ code: 'REVIEW_EXISTS', message: 'You already reviewed this product.' });
    const review = await this.prisma.productReview.create({ data: { productId, userId, rating: input.rating, body: input.body.trim() } });
    await this.prisma.interactionEvent.create({ data: { userId, productId, type: InteractionType.REVIEW, metadata: { reviewId: review.id } } });
    await this.recomputeProduct(productId);
    return review;
  }

  async reviewStore(
    userId: string,
    vendorSlug: string,
    input: { rating: number; communication?: number; accuracy?: number; responseSpeed?: number; body: string },
  ) {
    const vendor = await this.prisma.vendorProfile.findFirst({ where: { slug: vendorSlug, status: VendorStatus.APPROVED }, select: { id: true } });
    if (!vendor) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Store not found.' });
    // A store with inquiries switched off (CV2-05g) cannot be talked to, so placing one of its products in a design
    // also makes the customer eligible, the same engagement the product review accepts.
    const asked = await this.prisma.inquiryThread.findFirst({ where: { userId, vendorId: vendor.id }, select: { id: true } });
    const placed = asked
      ? null
      : await this.prisma.interactionEvent.findFirst({
          where: { userId, type: InteractionType.PLACE, product: { vendorId: vendor.id } },
          select: { id: true },
        });
    if (!asked && !placed) {
      throw new ForbiddenException({
        code: 'REVIEW_NOT_ELIGIBLE',
        message: 'You can rate a store after you have talked to it or placed one of its products in a design.',
      });
    }
    const existing = await this.prisma.storeReview.findUnique({ where: { vendorId_userId: { vendorId: vendor.id, userId } }, select: { id: true } });
    if (existing) throw new ConflictException({ code: 'REVIEW_EXISTS', message: 'You already rated this store.' });
    const review = await this.prisma.storeReview.create({
      data: {
        vendorId: vendor.id,
        userId,
        rating: input.rating,
        communication: input.communication,
        accuracy: input.accuracy,
        responseSpeed: input.responseSpeed,
        body: input.body.trim(),
      },
    });
    await this.recomputeVendor(vendor.id);
    return review;
  }

  async askQuestion(userId: string, productId: string, body: string) {
    await this.livePublicProduct(productId);
    return this.prisma.productQuestion.create({ data: { productId, userId, body: body.trim() } });
  }

  /** Public product reviews with the vendor's reply, only once an admin approved it. */
  async publicProductReviews(productId: string) {
    const rows = await this.prisma.productReview.findMany({
      where: { productId, status: ReviewStatus.PUBLISHED },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { user: { select: { name: true } }, reply: { select: { body: true, status: true, decidedAt: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      rating: r.rating,
      body: r.body,
      createdAt: r.createdAt,
      author: r.user.name.split(' ')[0],
      reply: r.reply?.status === 'PUBLISHED' ? { body: r.reply.body, publishedAt: r.reply.decidedAt } : null,
    }));
  }

  async publicStoreReviews(vendorSlug: string) {
    const vendor = await this.prisma.vendorProfile.findFirst({ where: { slug: vendorSlug, status: VendorStatus.APPROVED }, select: { id: true } });
    if (!vendor) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Store not found.' });
    const rows = await this.prisma.storeReview.findMany({
      where: { vendorId: vendor.id, status: ReviewStatus.PUBLISHED },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { user: { select: { name: true } }, reply: { select: { body: true, status: true, decidedAt: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      rating: r.rating,
      communication: r.communication,
      accuracy: r.accuracy,
      responseSpeed: r.responseSpeed,
      body: r.body,
      createdAt: r.createdAt,
      author: r.user.name.split(' ')[0],
      reply: r.reply?.status === 'PUBLISHED' ? { body: r.reply.body, publishedAt: r.reply.decidedAt } : null,
    }));
  }
}
