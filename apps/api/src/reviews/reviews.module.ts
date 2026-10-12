import { Module } from '@nestjs/common';
import { AdminReviewsController } from './admin-reviews.controller';
import { ReviewsPublicController } from './reviews-public.controller';
import { ReviewsService } from './reviews.service';
import { VendorQuestionsController, VendorReviewsController, VendorStoreReviewsController } from './vendor-reviews.controller';
import { VendorReviewsService } from './vendor-reviews.service';

@Module({
  controllers: [
    ReviewsPublicController,
    VendorReviewsController,
    VendorStoreReviewsController,
    VendorQuestionsController,
    AdminReviewsController,
  ],
  providers: [ReviewsService, VendorReviewsService],
  exports: [ReviewsService],
})
export class ReviewsModule {}
