import { type MiddlewareConsumer, Module, type NestModule, RequestMethod } from '@nestjs/common';
import { ProductCaptureOffMiddleware, VendorProductCaptureController } from './product-capture.controller';
import { defaultSkeletonRunner, ProductCaptureService, SKELETON_RUNNER } from './product-capture.service';

/**
 * OC-12 S7a: the test-stack measured-skeleton route. No storage, no database, no AI module. The switch is a middleware
 * (review finding 3): while off, the route answers 404 before any guard runs.
 */
@Module({
  controllers: [VendorProductCaptureController],
  providers: [ProductCaptureService, { provide: SKELETON_RUNNER, useFactory: defaultSkeletonRunner }],
})
export class ProductCaptureModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(ProductCaptureOffMiddleware).forRoutes({ path: 'vendor/product-captures/skeleton', method: RequestMethod.ALL });
  }
}
