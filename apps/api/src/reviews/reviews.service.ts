import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InteractionType, type Prisma, ReportSource, ReportStatus, ReviewStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { assertPurchasable, DISPLAY_ONLY_PRODUCT_SELECT } from '../catalog/display-only';
import { PUBLIC_PRODUCT_INPUT, PUBLIC_VENDOR_INPUT } from '../catalog/public-where';

type ReviewInput = { rating: number; body: string };
type StoreReviewInput = ReviewInput & { communication?: number; accuracy?: number; responseSpeed?: number };

/** What the author sees of their own review; `status` tells them when moderation hid or removed it. */
const ownReview = {
  id: true,
  rating: true,
  body: true,
  status: true,
  createdAt: true,
  editedAt: true,
} as const;

const notYours = { code: 'NOT_FOUND', message: 'You have not reviewed this yet.' };
const moderated = { code: 'REVIEW_MODERATED', message: 'A moderator hid or removed this review, so it can no longer be edited.' };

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
      where: { id: productId, ...PUBLIC_PRODUCT_INPUT },
      select: { id: true, vendorId: true },
    });
    if (!product) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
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
    const vendor = await this.prisma.vendorProfile.findFirst({ where: { slug: vendorSlug, ...PUBLIC_VENDOR_INPUT }, select: { id: true } });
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

  /** The signed-in customer's own product review, in any status, or null. */
  async myProductReview(userId: string, productId: string) {
    const review = await this.prisma.productReview.findUnique({ where: { productId_userId: { productId, userId } }, select: ownReview });
    return { review };
  }

  /** The author edits their review; a hidden or removed one stays as the moderator left it. */
  async updateProductReview(userId: string, productId: string, input: Partial<ReviewInput>) {
    const existing = await this.prisma.productReview.findUnique({ where: { productId_userId: { productId, userId } }, select: { id: true, status: true } });
    if (!existing) throw new NotFoundException(notYours);
    if (existing.status !== ReviewStatus.PUBLISHED) throw new ForbiddenException(moderated);
    return this.prisma.$transaction(async (tx) => {
      const review = await tx.productReview.update({
        where: { id: existing.id },
        data: { rating: input.rating, body: input.body?.trim(), editedAt: new Date() },
        select: ownReview,
      });
      await this.recomputeProduct(productId, tx);
      return review;
    });
  }

  /**
   * The author deletes their review for good, with its reply and reports. A removed review is the moderation
   * record and stays, which also keeps its author from posting the same product again.
   */
  async deleteProductReview(userId: string, productId: string): Promise<void> {
    const existing = await this.prisma.productReview.findUnique({ where: { productId_userId: { productId, userId } }, select: { id: true, status: true } });
    if (!existing || existing.status === ReviewStatus.REMOVED) throw new NotFoundException(notYours);
    await this.prisma.$transaction(async (tx) => {
      await tx.productReview.delete({ where: { id: existing.id } });
      await this.recomputeProduct(productId, tx);
    });
  }

  private async approvedVendor(vendorSlug: string) {
    const vendor = await this.prisma.vendorProfile.findFirst({ where: { slug: vendorSlug, ...PUBLIC_VENDOR_INPUT }, select: { id: true } });
    if (!vendor) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Store not found.' });
    return vendor;
  }

  async myStoreReview(userId: string, vendorSlug: string) {
    const vendor = await this.approvedVendor(vendorSlug);
    const review = await this.prisma.storeReview.findUnique({
      where: { vendorId_userId: { vendorId: vendor.id, userId } },
      select: { ...ownReview, communication: true, accuracy: true, responseSpeed: true },
    });
    return { review };
  }

  async updateStoreReview(userId: string, vendorSlug: string, input: Partial<StoreReviewInput>) {
    const vendor = await this.approvedVendor(vendorSlug);
    const existing = await this.prisma.storeReview.findUnique({ where: { vendorId_userId: { vendorId: vendor.id, userId } }, select: { id: true, status: true } });
    if (!existing) throw new NotFoundException(notYours);
    if (existing.status !== ReviewStatus.PUBLISHED) throw new ForbiddenException(moderated);
    return this.prisma.$transaction(async (tx) => {
      const review = await tx.storeReview.update({
        where: { id: existing.id },
        data: {
          rating: input.rating,
          communication: input.communication,
          accuracy: input.accuracy,
          responseSpeed: input.responseSpeed,
          body: input.body?.trim(),
          editedAt: new Date(),
        },
        select: { ...ownReview, communication: true, accuracy: true, responseSpeed: true },
      });
      await this.recomputeVendor(vendor.id, tx);
      return review;
    });
  }

  async deleteStoreReview(userId: string, vendorSlug: string): Promise<void> {
    const vendor = await this.approvedVendor(vendorSlug);
    const existing = await this.prisma.storeReview.findUnique({ where: { vendorId_userId: { vendorId: vendor.id, userId } }, select: { id: true, status: true } });
    if (!existing || existing.status === ReviewStatus.REMOVED) throw new NotFoundException(notYours);
    await this.prisma.$transaction(async (tx) => {
      await tx.storeReview.delete({ where: { id: existing.id } });
      await this.recomputeVendor(vendor.id, tx);
    });
  }

  /**
   * A signed-in customer reports a published review to the moderation queue (A06). One open report per
   * customer and review; nobody reports their own review.
   */
  async reportReview(userId: string, kind: 'product' | 'store', id: string, reason: string): Promise<{ id: string }> {
    const review =
      kind === 'product'
        ? await this.prisma.productReview
            .findFirst({ where: { id, status: ReviewStatus.PUBLISHED }, select: { userId: true, product: { select: { vendorId: true } } } })
            .then((r) => r && { userId: r.userId, vendorId: r.product.vendorId })
        : await this.prisma.storeReview.findFirst({ where: { id, status: ReviewStatus.PUBLISHED }, select: { userId: true, vendorId: true } });
    if (!review) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Review not found.' });
    if (review.userId === userId) throw new ForbiddenException({ code: 'REPORT_OWN_REVIEW', message: 'You cannot report your own review.' });
    const target = kind === 'product' ? { productReviewId: id } : { storeReviewId: id };
    const open = await this.prisma.reviewReport.findFirst({ where: { ...target, reporterId: userId, status: ReportStatus.OPEN }, select: { id: true } });
    if (open) throw new ConflictException({ code: 'REPORT_EXISTS', message: 'You already reported this review; it is waiting for a decision.' });
    const row = await this.prisma.reviewReport.create({
      data: { ...target, vendorId: review.vendorId, reporterId: userId, source: ReportSource.USER, reason: reason.trim() },
    });
    return { id: row.id };
  }

  async askQuestion(userId: string, productId: string, body: string) {
    // S5: a question goes to the vendor; a display product (Açık Katalog / ABO) has no vendor to answer it.
    const product = await this.prisma.product.findFirst({
      where: { id: productId, ...PUBLIC_PRODUCT_INPUT },
      select: { id: true, vendor: { select: { slug: true } }, ...DISPLAY_ONLY_PRODUCT_SELECT },
    });
    if (!product) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Product not found.' });
    assertPurchasable(product);
    return this.prisma.productQuestion.create({ data: { productId, userId, body: body.trim() } });
  }

  /** Public product reviews with the vendor's reply, only once an admin approved it. */
  async publicProductReviews(productId: string) {
    const rows = await this.prisma.productReview.findMany({
      where: { productId, status: ReviewStatus.PUBLISHED, product: PUBLIC_PRODUCT_INPUT },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { user: { select: { name: true } }, reply: { select: { body: true, status: true, decidedAt: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      rating: r.rating,
      body: r.body,
      createdAt: r.createdAt,
      editedAt: r.editedAt,
      author: r.user.name.split(' ')[0],
      reply: r.reply?.status === 'PUBLISHED' ? { body: r.reply.body, publishedAt: r.reply.decidedAt } : null,
    }));
  }

  async publicStoreReviews(vendorSlug: string) {
    const vendor = await this.approvedVendor(vendorSlug);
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
      editedAt: r.editedAt,
      author: r.user.name.split(' ')[0],
      reply: r.reply?.status === 'PUBLISHED' ? { body: r.reply.body, publishedAt: r.reply.decidedAt } : null,
    }));
  }
}
