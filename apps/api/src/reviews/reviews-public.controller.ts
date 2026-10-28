import { Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../generated/prisma/client';
import { ReviewsService } from './reviews.service';

class ProductReviewDto {
  @ApiProperty({ minimum: 1, maximum: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @ApiProperty({ minLength: 3, maxLength: 1500 })
  @IsString()
  @Length(3, 1500)
  body!: string;
}

class StoreReviewDto extends ProductReviewDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @IsInt() @Min(1) @Max(5) communication?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @IsInt() @Min(1) @Max(5) accuracy?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @IsInt() @Min(1) @Max(5) responseSpeed?: number;
}

class UpdateProductReviewDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @IsInt() @Min(1) @Max(5) rating?: number;
  @ApiPropertyOptional({ minLength: 3, maxLength: 1500 }) @IsOptional() @IsString() @Length(3, 1500) body?: string;
}

class UpdateStoreReviewDto extends UpdateProductReviewDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @IsInt() @Min(1) @Max(5) communication?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @IsInt() @Min(1) @Max(5) accuracy?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @IsOptional() @IsInt() @Min(1) @Max(5) responseSpeed?: number;
}

class ReportReviewDto {
  @ApiProperty({ minLength: 5, maxLength: 500 })
  @IsString()
  @Length(5, 500)
  reason!: string;
}

const REVIEW_KINDS = { product: 'product', store: 'store' } as const;

class QuestionDto {
  @ApiProperty({ minLength: 5, maxLength: 500 })
  @IsString()
  @Length(5, 500)
  body!: string;
}

/**
 * Customer side of reviews and questions (FR-REV): the vendor portal's reviews screens read what is written here.
 * Eligibility follows CON-14; an author manages only their own review (`…/reviews/mine`).
 */
@ApiTags('reviews')
@Controller()
export class ReviewsPublicController {
  constructor(private readonly reviews: ReviewsService) {}

  @Public()
  @Get('products/:id/reviews')
  @ApiOperation({ summary: 'Published reviews of a product (vendor replies only once approved)' })
  productReviews(@Param('id', ParseUUIDPipe) id: string) {
    return this.reviews.publicProductReviews(id);
  }

  @Public()
  @Get('vendors/:slug/reviews')
  @ApiOperation({ summary: 'Published store reviews with sub-scores' })
  storeReviews(@Param('slug') slug: string) {
    return this.reviews.publicStoreReviews(slug);
  }

  @ApiBearerAuth()
  @Roles(Role.END_USER)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('products/:id/reviews')
  @ApiOperation({ summary: 'Review a product you placed in a design or asked about (one review per product)' })
  reviewProduct(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProductReviewDto) {
    return this.reviews.reviewProduct(user.id, id, dto);
  }

  @ApiBearerAuth()
  @Roles(Role.END_USER)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('vendors/:slug/reviews')
  @ApiOperation({ summary: 'Rate a store you have talked to (one rating per store)' })
  reviewStore(@CurrentUser() user: AuthUser, @Param('slug') slug: string, @Body() dto: StoreReviewDto) {
    return this.reviews.reviewStore(user.id, slug, dto);
  }

  @ApiBearerAuth()
  @Roles(Role.END_USER)
  @Get('products/:id/reviews/mine')
  @ApiOperation({ summary: 'Your own review of this product in any status, or null' })
  myProductReview(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.reviews.myProductReview(user.id, id);
  }

  @ApiBearerAuth()
  @Roles(Role.END_USER)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Patch('products/:id/reviews/mine')
  @ApiOperation({ summary: 'Edit your product review (not once a moderator hid or removed it)' })
  updateProductReview(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductReviewDto) {
    return this.reviews.updateProductReview(user.id, id, dto);
  }

  @ApiBearerAuth()
  @Roles(Role.END_USER)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Delete('products/:id/reviews/mine')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete your product review with its reply' })
  deleteProductReview(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.reviews.deleteProductReview(user.id, id);
  }

  @ApiBearerAuth()
  @Roles(Role.END_USER)
  @Get('vendors/:slug/reviews/mine')
  @ApiOperation({ summary: 'Your own rating of this store in any status, or null' })
  myStoreReview(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.reviews.myStoreReview(user.id, slug);
  }

  @ApiBearerAuth()
  @Roles(Role.END_USER)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Patch('vendors/:slug/reviews/mine')
  @ApiOperation({ summary: 'Edit your store rating (not once a moderator hid or removed it)' })
  updateStoreReview(@CurrentUser() user: AuthUser, @Param('slug') slug: string, @Body() dto: UpdateStoreReviewDto) {
    return this.reviews.updateStoreReview(user.id, slug, dto);
  }

  @ApiBearerAuth()
  @Roles(Role.END_USER)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Delete('vendors/:slug/reviews/mine')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete your store rating with its reply' })
  deleteStoreReview(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.reviews.deleteStoreReview(user.id, slug);
  }

  @ApiBearerAuth()
  @Roles(Role.END_USER)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('reviews/:kind/:id/report')
  @ApiOperation({ summary: "Report someone else's published review to the moderators" })
  report(
    @CurrentUser() user: AuthUser,
    @Param('kind', new ParseEnumPipe(REVIEW_KINDS)) kind: 'product' | 'store',
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportReviewDto,
  ) {
    return this.reviews.reportReview(user.id, kind, id, dto.reason);
  }

  @ApiBearerAuth()
  @Roles(Role.END_USER)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('products/:id/questions')
  @ApiOperation({ summary: 'Ask the vendor a public question about a product' })
  ask(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: QuestionDto) {
    return this.reviews.askQuestion(user.id, id, dto.body);
  }
}
