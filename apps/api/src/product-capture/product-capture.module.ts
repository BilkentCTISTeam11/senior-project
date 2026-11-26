import { Module } from '@nestjs/common';
import { VendorProductCaptureController } from './product-capture.controller';
import { ProductCaptureService } from './product-capture.service';

/** OC-12 S7a: the test-stack measured-skeleton route. No storage, no database, no AI module. */
@Module({
  controllers: [VendorProductCaptureController],
  providers: [ProductCaptureService],
})
export class ProductCaptureModule {}
