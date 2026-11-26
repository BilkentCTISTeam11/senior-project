import { Global, type MiddlewareConsumer, Module, type NestModule, RequestMethod } from '@nestjs/common';
import { CAPTURE_SUBMISSION_PURGE, CaptureSubmissionService } from './capture-submission.service';
import { ProductCaptureOffMiddleware, VendorProductCaptureController } from './product-capture.controller';
import { defaultSkeletonRunner, ProductCaptureService, SKELETON_RUNNER } from './product-capture.service';

/**
 * OC-12 S7a: the test-stack measured-skeleton route (no storage, no database, no AI module) and the TEST-ONLY "Onaya gönder"
 * store (`CaptureSubmissionService`: disk, allow-listed test accounts, 30 days, removed on consent withdrawal; never in
 * production). The switch is a middleware (review finding 3): while off, both routes answer 404 before any guard runs.
 */
@Global()
@Module({
  controllers: [VendorProductCaptureController],
  providers: [
    ProductCaptureService, { provide: SKELETON_RUNNER, useFactory: defaultSkeletonRunner },
    // "Onaya gönder", test only: the store and its purge, which ConsentsService calls on an OBJECT_CAPTURE withdrawal.
    CaptureSubmissionService, { provide: CAPTURE_SUBMISSION_PURGE, useExisting: CaptureSubmissionService },
  ],
  exports: [CAPTURE_SUBMISSION_PURGE],
})
export class ProductCaptureModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(ProductCaptureOffMiddleware).forRoutes(
      { path: 'vendor/product-captures/skeleton', method: RequestMethod.ALL },
      { path: 'vendor/product-captures/submit', method: RequestMethod.ALL },
      // OC-12 §20.3: the capture AI route (ProductCaptureAiModule), off with the skeleton route.
      { path: 'vendor/product-captures/ai', method: RequestMethod.ALL },
    );
  }
}
