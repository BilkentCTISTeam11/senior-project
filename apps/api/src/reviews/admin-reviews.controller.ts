import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { type Prisma, ReplyStatus, ReportStatus, ReviewStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ReviewsService } from './reviews.service';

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
}

const reviewContext = {
  productReview: { select: { id: true, rating: true, body: true, status: true, product: { select: { id: true, name: true } } } },
  storeReview: { select: { id: true, rating: true, body: true, status: true, vendor: { select: { id: true, companyName: true } } } },
} as const;

/**
 * Review moderation (V22/V29, A06/A07/A21): vendor replies wait for approval, vendor reports wait for a decision.
 * Every decision claims its record atomically and is written to the audit log in the same transaction.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/reviews')
export class AdminReviewsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reviews: ReviewsService,
    private readonly audit: AuditService,
  ) {}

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
    const where: Prisma.ReviewReportWhereInput = {
      status: query.status ?? ReportStatus.OPEN,
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.reviewReport.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], ...pageArgs(query), include: reviewContext }),
      this.prisma.reviewReport.count({ where }),
    ]);
    return paged(items, total, query);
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
