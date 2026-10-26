import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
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

class QuestionDto {
  @ApiProperty({ minLength: 5, maxLength: 500 })
  @IsString()
  @Length(5, 500)
  body!: string;
}

/**
 * Customer side of reviews and questions (FR-REV): the vendor portal's reviews screens read what is written here.
 * Minimal API, no screens yet; eligibility follows CON-14.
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
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('products/:id/questions')
  @ApiOperation({ summary: 'Ask the vendor a public question about a product' })
  ask(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: QuestionDto) {
    return this.reviews.askQuestion(user.id, id, dto.body);
  }
}
