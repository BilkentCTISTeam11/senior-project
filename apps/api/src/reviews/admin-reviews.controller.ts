import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ReplyStatus, ReportStatus, ReviewStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ReviewsService } from './reviews.service';

class RejectReplyDto {
  @ApiProperty({ maxLength: 500, description: 'Shown to the vendor so the reply can be rewritten' })
  @IsString()
  @MaxLength(500)
  note!: string;
}

class ApproveReplyDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/**
 * Review moderation queue (V22/V29): vendor replies wait for approval, vendor reports wait for a decision.
 * Minimal endpoints for the vendor portal; the admin console UI arrives with the admin-panel phases.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/reviews')
export class AdminReviewsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reviews: ReviewsService,
  ) {}

  @Get('moderation')
  @ApiOperation({ summary: 'Pending vendor replies and open reports, oldest first' })
  async queue() {
    const [replies, reports] = await Promise.all([
      this.prisma.reviewReply.findMany({
        where: { status: ReplyStatus.PENDING },
        orderBy: { createdAt: 'asc' },
        include: {
          productReview: { select: { rating: true, body: true, product: { select: { name: true } } } },
          storeReview: { select: { rating: true, body: true } },
        },
      }),
      this.prisma.reviewReport.findMany({
        where: { status: ReportStatus.OPEN },
        orderBy: { createdAt: 'asc' },
        include: {
          productReview: { select: { rating: true, body: true, product: { select: { name: true } } } },
          storeReview: { select: { rating: true, body: true } },
        },
      }),
    ]);
    return { replies, reports };
  }

  @Post('replies/:id/approve')
  @ApiOperation({ summary: 'Publish a vendor reply' })
  async approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveReplyDto, @CurrentUser() admin: AuthUser) {
    await this.pendingReply(id);
    return this.prisma.reviewReply.update({
      where: { id },
      data: { status: ReplyStatus.PUBLISHED, moderationNote: dto.note?.trim() || null, decidedAt: new Date(), decidedById: admin.id },
    });
  }

  @Post('replies/:id/reject')
  @ApiOperation({ summary: 'Reject a vendor reply with a note; the vendor may rewrite it' })
  async reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectReplyDto, @CurrentUser() admin: AuthUser) {
    await this.pendingReply(id);
    if (!dto.note.trim()) throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'Explain why the reply is rejected.' });
    return this.prisma.reviewReply.update({
      where: { id },
      data: { status: ReplyStatus.REJECTED, moderationNote: dto.note.trim(), decidedAt: new Date(), decidedById: admin.id },
    });
  }

  @Post('reports/:id/uphold')
  @ApiOperation({ summary: 'Uphold a report: the review is hidden and the rating counters are recomputed' })
  async uphold(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    const report = await this.openReport(id);
    if (report.productReviewId) {
      const review = await this.prisma.productReview.update({ where: { id: report.productReviewId }, data: { status: ReviewStatus.HIDDEN } });
      await this.reviews.recomputeProduct(review.productId);
    } else if (report.storeReviewId) {
      const review = await this.prisma.storeReview.update({ where: { id: report.storeReviewId }, data: { status: ReviewStatus.HIDDEN } });
      await this.reviews.recomputeVendor(review.vendorId);
    }
    return this.prisma.reviewReport.update({ where: { id }, data: { status: ReportStatus.UPHELD, decidedAt: new Date(), decidedById: admin.id } });
  }

  @Post('reports/:id/dismiss')
  @ApiOperation({ summary: 'Dismiss a report: the review stays published' })
  async dismiss(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() admin: AuthUser) {
    await this.openReport(id);
    return this.prisma.reviewReport.update({ where: { id }, data: { status: ReportStatus.DISMISSED, decidedAt: new Date(), decidedById: admin.id } });
  }

  private async pendingReply(id: string) {
    const reply = await this.prisma.reviewReply.findUnique({ where: { id } });
    if (!reply) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Reply not found.' });
    if (reply.status !== ReplyStatus.PENDING) throw new ConflictException({ code: 'REPLY_NOT_PENDING', message: 'This reply was already decided.' });
    return reply;
  }

  private async openReport(id: string) {
    const report = await this.prisma.reviewReport.findUnique({ where: { id } });
    if (!report) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Report not found.' });
    if (report.status !== ReportStatus.OPEN) throw new ConflictException({ code: 'REPORT_DECIDED', message: 'This report was already decided.' });
    return report;
  }
}
