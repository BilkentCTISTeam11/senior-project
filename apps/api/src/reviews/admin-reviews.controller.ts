import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseEnumPipe, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';
import { AdminAreas } from '../admin/admin-access';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { InteractionType, type Prisma, ReplyStatus, ReportSource, ReportStatus, ReviewStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { ReviewsService } from './reviews.service';

const REVIEW_KINDS = { product: 'product', store: 'store' } as const;

class RejectReplyDto {
  @ApiProperty({ maxLength: 500, description: 'Shown to the vendor so the reply can be rewritten' })
  @IsString()
  @MaxLength(500)
  note!: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class ModerationNoteDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class VendorPageQuery extends PageQueryDto {
  @ApiPropertyOptional({ description: "Only this vendor's records" })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

class ListRepliesQuery extends VendorPageQuery {
  @ApiPropertyOptional({ enum: ReplyStatus, default: ReplyStatus.PENDING })
  @IsOptional()
  @IsEnum(ReplyStatus)
  status?: ReplyStatus;
}

class ListReportsQuery extends VendorPageQuery {
  @ApiPropertyOptional({ enum: ReportStatus, default: ReportStatus.OPEN })
  @IsOptional()
  @IsEnum(ReportStatus)
  status?: ReportStatus;

  @ApiPropertyOptional({ enum: ['product', 'store'] })
  @IsOptional()
  @IsIn(['product', 'store'])
  type?: 'product' | 'store';

  @ApiPropertyOptional({ enum: ReportSource, description: 'Only reports from stores or only from customers' })
  @IsOptional()
  @IsEnum(ReportSource)
  source?: ReportSource;

  @ApiPropertyOptional({ enum: ['high'], description: 'Open longer than the sla.reportHours setting (A06 "Yüksek öncelik")' })
  @IsOptional()
  @IsIn(['high'])
  priority?: 'high';
}

class ReviewDecisionDto {
  @ApiProperty({ enum: REASON_CODES })
  @IsIn(REASON_CODES)
  reasonCode!: ReasonCode;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  note!: string;
}

const reviewContext = {
  productReview: { select: { id: true, rating: true, body: true, status: true, product: { select: { id: true, name: true } } } },
  storeReview: { select: { id: true, rating: true, body: true, status: true, vendor: { select: { id: true, companyName: true } } } },
} as const;

/**
 * Review moderation (V22/V29, A06/A07/A21): vendor replies wait for approval, store and customer reports wait for a decision.
 * Every decision claims its record atomically and is written to the audit log in the same transaction.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('moderation')
@Controller('admin/reviews')
export class AdminReviewsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reviews: ReviewsService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  /** A06 "Yüksek öncelik": reports open longer than the A18 target time. */
  private async priorityCutoff(): Promise<{ hours: number; before: Date }> {
    const hours = await this.settings.get('sla.reportHours');
    return { hours, before: new Date(Date.now() - hours * 3_600_000) };
  }

  @Get('replies')
  @ApiOperation({ summary: 'Vendor replies by status (default: waiting for approval), oldest first' })
  async replies(@Query() query: ListRepliesQuery) {
    const where: Prisma.ReviewReplyWhereInput = {
      status: query.status ?? ReplyStatus.PENDING,
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.reviewReply.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], ...pageArgs(query), include: reviewContext }),
      this.prisma.reviewReply.count({ where }),
    ]);
    return paged(items, total, query);
  }

  @Get('reports')
  @ApiOperation({ summary: 'Review reports by status (default: open), oldest first' })
  async reports(@Query() query: ListReportsQuery) {
    const cutoff = await this.priorityCutoff();
    const where: Prisma.ReviewReportWhereInput = {
      status: query.status ?? ReportStatus.OPEN,
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
      ...(query.type === 'product' ? { productReviewId: { not: null } } : {}),
      ...(query.type === 'store' ? { storeReviewId: { not: null } } : {}),
      ...(query.priority === 'high' ? { createdAt: { lt: cutoff.before } } : {}),
      ...(query.source ? { source: query.source } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.reviewReport.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], ...pageArgs(query), include: reviewContext }),
      this.prisma.reviewReport.count({ where }),
    ]);
    return paged(items, total, query);
  }

  @Get('counts')
  @ApiOperation({ summary: 'A06 summary: open reports, high priority, pending replies, decided today' })
  async counts() {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const cutoff = await this.priorityCutoff();
    const [openReports, highPriority, productReports, storeReports, pendingReplies, reportsToday, repliesToday] = await Promise.all([
      this.prisma.reviewReport.count({ where: { status: ReportStatus.OPEN } }),
      this.prisma.reviewReport.count({ where: { status: ReportStatus.OPEN, createdAt: { lt: cutoff.before } } }),
      this.prisma.reviewReport.count({ where: { status: ReportStatus.OPEN, productReviewId: { not: null } } }),
      this.prisma.reviewReport.count({ where: { status: ReportStatus.OPEN, storeReviewId: { not: null } } }),
      this.prisma.reviewReply.count({ where: { status: ReplyStatus.PENDING } }),
      this.prisma.reviewReport.count({ where: { decidedAt: { gte: startOfDay } } }),
      this.prisma.reviewReply.count({ where: { decidedAt: { gte: startOfDay } } }),
    ]);
    return { openReports, highPriority, productReports, storeReports, pendingReplies, resolvedToday: reportsToday + repliesToday, priorityHours: cutoff.hours };
  }

  @Get('reports/:id')
  @ApiOperation({ summary: 'A07: the reported review in context, every report on it, the vendor reply' })
  async report(@Param('id', ParseUUIDPipe) id: string) {
    const report = await this.prisma.reviewReport.findUnique({ where: { id } });
    if (!report) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Report not found.' });
    const target = report.productReviewId ? { productReviewId: report.productReviewId } : { storeReviewId: report.storeReviewId };
    const [review, allReports, vendor] = await Promise.all([
      this.reviewWithContext(report.productReviewId, report.storeReviewId),
      this.prisma.reviewReport.findMany({ where: target, orderBy: { createdAt: 'asc' }, select: { id: true, reason: true, status: true, source: true, createdAt: true } }),
      this.prisma.vendorProfile.findUnique({ where: { id: report.vendorId }, select: { id: true, companyName: true } }),
    ]);
    // A customer's report names the customer; a store's report is the store's.
    const reporter =
      report.source === ReportSource.USER
        ? await this.prisma.user.findUnique({ where: { id: report.reporterId }, select: { id: true, name: true } })
        : null;
    return { ...report, vendor, reporter, review, reports: allReports };
  }

  @Get('replies/:id')
  @ApiOperation({ summary: 'A21: a vendor reply with the review it answers and the author eligibility' })
  async reply(@Param('id', ParseUUIDPipe) id: string) {
    const reply = await this.prisma.reviewReply.findUnique({ where: { id } });
    if (!reply) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Reply not found.' });
    const [review, vendor, previous] = await Promise.all([
      this.reviewWithContext(reply.productReviewId, reply.storeReviewId),
      this.prisma.vendorProfile.findUnique({ where: { id: reply.vendorId }, select: { id: true, companyName: true } }),
      this.prisma.reviewReply.count({ where: { vendorId: reply.vendorId, status: ReplyStatus.REJECTED, id: { not: id } } }),
    ]);
    return { ...reply, vendor, review, previousRejections: previous };
  }

  @Post(':kind/:id/hide')
  @ApiOperation({ summary: 'Hide a published review (reversible): not shown, not counted; reason required' })
  hide(
    @Param('kind', new ParseEnumPipe(REVIEW_KINDS)) kind: 'product' | 'store',
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewDecisionDto,
    @CurrentUser() admin: AuthUser,
  ) {
    return this.setReviewStatus(kind, id, [ReviewStatus.PUBLISHED], ReviewStatus.HIDDEN, admin, dto.reasonCode, dto.note);
  }

  @Post(':kind/:id/restore')
  @ApiOperation({ summary: 'Show a hidden review again; the rating counters follow' })
  restore(
    @Param('kind', new ParseEnumPipe(REVIEW_KINDS)) kind: 'product' | 'store',
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewDecisionDto,
    @CurrentUser() admin: AuthUser,
  ) {
    return this.setReviewStatus(kind, id, [ReviewStatus.HIDDEN], ReviewStatus.PUBLISHED, admin, dto.reasonCode, dto.note);
  }

  @Post(':kind/:id/remove')
  @ApiOperation({ summary: 'Remove a review for good (published or hidden): never shown again, open reports on it upheld; reason required' })
  remove(
    @Param('kind', new ParseEnumPipe(REVIEW_KINDS)) kind: 'product' | 'store',
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewDecisionDto,
    @CurrentUser() admin: AuthUser,
  ) {
    return this.setReviewStatus(kind, id, [ReviewStatus.PUBLISHED, ReviewStatus.HIDDEN], ReviewStatus.REMOVED, admin, dto.reasonCode, dto.note);
  }

  @Post('replies/:id/approve')
  @ApiOperation({ summary: 'Publish a vendor reply' })
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ModerationNoteDto, @CurrentUser() admin: AuthUser) {
    return this.decideReply(id, ReplyStatus.PUBLISHED, admin, dto.note?.trim() || null, dto.reasonCode);
  }

  @Post('replies/:id/reject')
  @ApiOperation({ summary: 'Reject a vendor reply with a note; the vendor may rewrite it' })
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectReplyDto, @CurrentUser() admin: AuthUser) {
    const note = dto.note.trim();
    if (!note) throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'Explain why the reply is rejected.' });
    return this.decideReply(id, ReplyStatus.REJECTED, admin, note, dto.reasonCode);
  }

  @Post('reports/:id/uphold')
  @ApiOperation({ summary: 'Uphold a report: the review is hidden and the rating counters are recomputed' })
  uphold(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ModerationNoteDto, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const report = await this.claimReport(tx, id, ReportStatus.UPHELD, admin);
      let label: string | undefined;
      if (report.productReviewId) {
        const review = await tx.productReview.update({ where: { id: report.productReviewId }, data: { status: ReviewStatus.HIDDEN }, include: { product: { select: { name: true } } } });
        await this.reviews.recomputeProduct(review.productId, tx);
        label = review.product.name;
      } else if (report.storeReviewId) {
        const review = await tx.storeReview.update({ where: { id: report.storeReviewId }, data: { status: ReviewStatus.HIDDEN }, include: { vendor: { select: { companyName: true } } } });
        await this.reviews.recomputeVendor(review.vendorId, tx);
        label = review.vendor.companyName;
      }
      await this.audit.record(
        { actorId: admin.id, action: 'review_report.uphold', targetType: 'review_report', targetId: id, targetLabel: label, reasonCode: dto.reasonCode, note: dto.note, metadata: { productReviewId: report.productReviewId, storeReviewId: report.storeReviewId } },
        tx,
      );
      return report;
    });
  }

  @Post('reports/:id/dismiss')
  @ApiOperation({ summary: 'Dismiss a report: the review stays published' })
  dismiss(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ModerationNoteDto, @CurrentUser() admin: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      const report = await this.claimReport(tx, id, ReportStatus.DISMISSED, admin);
      await this.audit.record(
        { actorId: admin.id, action: 'review_report.dismiss', targetType: 'review_report', targetId: id, reasonCode: dto.reasonCode, note: dto.note, metadata: { productReviewId: report.productReviewId, storeReviewId: report.storeReviewId } },
        tx,
      );
      return report;
    });
  }

  /** The review as the team needs it: text, rating, author's display name and whether the author was eligible. */
  private async reviewWithContext(productReviewId: string | null, storeReviewId: string | null) {
    if (productReviewId) {
      const r = await this.prisma.productReview.findUnique({
        where: { id: productReviewId },
        include: { user: { select: { id: true, name: true } }, product: { select: { id: true, name: true, slug: true } }, reply: true },
      });
      if (!r) return null;
      // CON-14: who may review a product — the author placed it in a design or asked the store about it.
      const engaged = await this.prisma.interactionEvent.groupBy({
        by: ['type'],
        where: { userId: r.userId, productId: r.productId, type: { in: [InteractionType.PLACE, InteractionType.INQUIRY] } },
        _count: { _all: true },
      });
      return {
        kind: 'product' as const,
        id: r.id,
        rating: r.rating,
        body: r.body,
        status: r.status,
        createdAt: r.createdAt,
        author: { id: r.user.id, name: r.user.name },
        subject: { id: r.product.id, name: r.product.name, slug: r.product.slug },
        reply: r.reply,
        eligibility: { placed: engaged.some((e) => e.type === InteractionType.PLACE), inquired: engaged.some((e) => e.type === InteractionType.INQUIRY) },
      };
    }
    if (storeReviewId) {
      const r = await this.prisma.storeReview.findUnique({
        where: { id: storeReviewId },
        include: { user: { select: { id: true, name: true } }, vendor: { select: { id: true, companyName: true, slug: true } }, reply: true },
      });
      if (!r) return null;
      const inquired = (await this.prisma.inquiryThread.count({ where: { userId: r.userId, vendorId: r.vendorId } })) > 0;
      return {
        kind: 'store' as const,
        id: r.id,
        rating: r.rating,
        body: r.body,
        status: r.status,
        createdAt: r.createdAt,
        author: { id: r.user.id, name: r.user.name },
        subject: { id: r.vendor.id, name: r.vendor.companyName, slug: r.vendor.slug },
        reply: r.reply,
        eligibility: { placed: false, inquired },
      };
    }
    return null;
  }

  /**
   * Hide, restore or remove a review: claimed on its current status, counters recomputed, logged — one transaction.
   * Removing also upholds the open reports on it, so they leave the queue.
   */
  private setReviewStatus(
    kind: 'product' | 'store',
    id: string,
    from: ReviewStatus[],
    to: ReviewStatus,
    admin: AuthUser,
    reasonCode: ReasonCode,
    note: string,
  ) {
    const conflict = { code: 'REVIEW_TRANSITION', message: `Only a ${from.join(' or ')} review can become ${to}.` };
    return this.prisma.$transaction(async (tx) => {
      let label: string;
      if (kind === 'product') {
        const claimed = await tx.productReview.updateMany({ where: { id, status: { in: from } }, data: { status: to } });
        if (claimed.count === 0) throw claimLost((await tx.productReview.count({ where: { id } })) > 0, conflict, 'Review not found.');
        const review = await tx.productReview.findUniqueOrThrow({ where: { id }, include: { product: { select: { name: true } } } });
        await this.reviews.recomputeProduct(review.productId, tx);
        label = review.product.name;
      } else {
        const claimed = await tx.storeReview.updateMany({ where: { id, status: { in: from } }, data: { status: to } });
        if (claimed.count === 0) throw claimLost((await tx.storeReview.count({ where: { id } })) > 0, conflict, 'Review not found.');
        const review = await tx.storeReview.findUniqueOrThrow({ where: { id }, include: { vendor: { select: { companyName: true } } } });
        await this.reviews.recomputeVendor(review.vendorId, tx);
        label = review.vendor.companyName;
      }
      let upheldReports = 0;
      if (to === ReviewStatus.REMOVED) {
        const target = kind === 'product' ? { productReviewId: id } : { storeReviewId: id };
        ({ count: upheldReports } = await tx.reviewReport.updateMany({
          where: { ...target, status: ReportStatus.OPEN },
          data: { status: ReportStatus.UPHELD, decidedAt: new Date(), decidedById: admin.id },
        }));
      }
      const action = { [ReviewStatus.HIDDEN]: 'review.hide', [ReviewStatus.PUBLISHED]: 'review.restore', [ReviewStatus.REMOVED]: 'review.remove' }[to];
      await this.audit.record(
        {
          actorId: admin.id,
          action,
          targetType: `${kind}_review`,
          targetId: id,
          targetLabel: label,
          reasonCode,
          note,
          ...(upheldReports > 0 ? { metadata: { upheldReports } } : {}),
        },
        tx,
      );
      return { id, kind, status: to };
    });
  }

  private decideReply(id: string, status: ReplyStatus, admin: AuthUser, note: string | null, reasonCode?: ReasonCode) {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.reviewReply.updateMany({
        where: { id, status: ReplyStatus.PENDING },
        data: { status, moderationNote: note, decidedAt: new Date(), decidedById: admin.id },
      });
      if (claimed.count === 0) {
        throw claimLost((await tx.reviewReply.count({ where: { id } })) > 0, { code: 'REPLY_NOT_PENDING', message: 'This reply was already decided.' }, 'Reply not found.');
      }
      const reply = await tx.reviewReply.findUniqueOrThrow({ where: { id } });
      await this.audit.record(
        { actorId: admin.id, action: status === ReplyStatus.PUBLISHED ? 'review_reply.approve' : 'review_reply.reject', targetType: 'review_reply', targetId: id, reasonCode, note, metadata: { vendorId: reply.vendorId } },
        tx,
      );
      return reply;
    });
  }

  private async claimReport(tx: Prisma.TransactionClient, id: string, status: ReportStatus, admin: AuthUser) {
    const claimed = await tx.reviewReport.updateMany({
      where: { id, status: ReportStatus.OPEN },
      data: { status, decidedAt: new Date(), decidedById: admin.id },
    });
    if (claimed.count === 0) {
      throw claimLost((await tx.reviewReport.count({ where: { id } })) > 0, { code: 'REPORT_DECIDED', message: 'This report was already decided.' }, 'Report not found.');
    }
    return tx.reviewReport.findUniqueOrThrow({ where: { id } });
  }
}
