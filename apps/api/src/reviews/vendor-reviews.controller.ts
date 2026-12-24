import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { VendorScoped } from '../tenancy/tenant.guard';
import { type ReviewFilter, VendorReviewsService } from './vendor-reviews.service';

const FILTERS: ReviewFilter[] = ['all', 'awaiting', 'five', 'low', 'reported'];

class OverviewQuery {
  @ApiPropertyOptional({ enum: FILTERS, default: 'all' }) @IsOptional() @IsIn(FILTERS) filter?: ReviewFilter;
  @ApiPropertyOptional() @IsOptional() @IsUUID() productId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) q?: string;
}

class AnalyticsQuery {
  @ApiPropertyOptional({ enum: [30, 90, 365], default: 90 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(7)
  @Max(365)
  days?: number;

  @ApiPropertyOptional() @IsOptional() @IsUUID() productId?: string;
}

class StoreQuery {
  @ApiPropertyOptional({ enum: ['all', 'awaiting', 'reported'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'awaiting', 'reported'])
  filter?: 'all' | 'awaiting' | 'reported';
}

class QuestionsQuery {
  @ApiPropertyOptional({ enum: ['all', 'unanswered'], default: 'unanswered' })
  @IsOptional()
  @IsIn(['all', 'unanswered'])
  filter?: 'all' | 'unanswered';
}

class VendorReviewReplyDto {
  @ApiProperty({ minLength: 10, maxLength: 500, description: 'The single public reply; goes live after admin moderation' })
  @IsString()
  @Length(10, 500)
  body!: string;
}

class ReportDto {
  @ApiProperty({ minLength: 5, maxLength: 500 })
  @IsString()
  @Length(5, 500)
  reason!: string;
}

class AnswerDto {
  @ApiProperty({ minLength: 2, maxLength: 1000 })
  @IsString()
  @Length(2, 1000)
  body!: string;
}

/**
 * V15 / V21 / V22 / V23: the vendor's view of the reviews of its own products. Reading is open to every
 * non-rejected account; replying and reporting need an approved account. A vendor never sees another tenant's reviews.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/reviews')
export class VendorReviewsController {
  constructor(private readonly reviews: VendorReviewsService) {}

  @Get('overview')
  @ApiOperation({ summary: 'Reviews with flags, metrics, rating distribution and the most reviewed products' })
  overview(@VendorId() vendorId: string, @Query() q: OverviewQuery) {
    return this.reviews.overview(vendorId, q.filter ?? 'all', q.productId, q.q);
  }

  @Get('analytics')
  @ApiOperation({ summary: 'Rating trend, response performance, recurring topics and per-product ratings' })
  analytics(@VendorId() vendorId: string, @Query() q: AnalyticsQuery) {
    return this.reviews.analytics(vendorId, q.days ?? 90, q.productId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One review with product and customer context and the neighbouring review ids' })
  detail(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.reviews.detail(vendorId, id);
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/reply')
  @ApiOperation({ summary: 'Write the single public reply (PENDING until an admin approves it; a rejected reply can be rewritten)' })
  reply(@VendorId() vendorId: string, @CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VendorReviewReplyDto) {
    return this.reviews.replyToProductReview(vendorId, user.id, id, dto.body);
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/report')
  @ApiOperation({ summary: 'Send a review that breaks the community rules to admin review' })
  report(@VendorId() vendorId: string, @CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReportDto) {
    return this.reviews.reportProductReview(vendorId, user.id, id, dto.reason);
  }
}

/** V29: the store's own rating, its reviews and the reply flow. */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/store-reviews')
export class VendorStoreReviewsController {
  constructor(private readonly reviews: VendorReviewsService) {}

  @Get('overview')
  @ApiOperation({ summary: 'Store rating, distribution, sub-scores and reviews' })
  overview(@VendorId() vendorId: string, @Query() q: StoreQuery) {
    return this.reviews.storeOverview(vendorId, q.filter ?? 'all');
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/reply')
  @HttpCode(201)
  @ApiOperation({ summary: 'Write the single public reply to a store review' })
  reply(@VendorId() vendorId: string, @CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VendorReviewReplyDto) {
    return this.reviews.replyToStoreReview(vendorId, user.id, id, dto.body);
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/report')
  @ApiOperation({ summary: 'Report a store review to the admins' })
  report(@VendorId() vendorId: string, @CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReportDto) {
    return this.reviews.reportStoreReview(vendorId, user.id, id, dto.reason);
  }
}

/** V15 "Yanıt bekleyen sorular": public product questions and the vendor's answers. */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/questions')
export class VendorQuestionsController {
  constructor(private readonly reviews: VendorReviewsService) {}

  @Get()
  @ApiOperation({ summary: 'Questions about my products (default: unanswered) with counts' })
  list(@VendorId() vendorId: string, @Query() q: QuestionsQuery) {
    return this.reviews.questions(vendorId, q.filter ?? 'unanswered');
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/answer')
  @ApiOperation({ summary: 'Answer a question publicly' })
  answer(@VendorId() vendorId: string, @CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AnswerDto) {
    return this.reviews.answerQuestion(vendorId, user.id, id, dto.body);
  }
}
