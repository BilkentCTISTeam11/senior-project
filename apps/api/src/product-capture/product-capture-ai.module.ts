import { Module } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { CAPTURE_AI_TRANSPORT, CaptureAiClient, sdkCaptureAiTransport } from './product-capture-ai.client';
import { VendorProductCaptureAiController } from './product-capture-ai.controller';
import { ProductCaptureAiService } from './product-capture-ai.service';

/**
 * OC-12 §20.3, TEST ONLY: the capture flow v2's AI route (`POST vendor/product-captures/ai`). Kept apart from
 * ProductCaptureModule (which stays free of any AI service); its switch middleware is applied there with the skeleton
 * routes' (`ProductCaptureOffMiddleware`), so while PRODUCT_DEPTH_CAPTURE_API_ENABLED is off this route is a 404 too.
 */
@Module({
  controllers: [VendorProductCaptureAiController],
  providers: [
    ProductCaptureAiService,
    CaptureAiClient,
    { provide: CAPTURE_AI_TRANSPORT, inject: [AppConfigService], useFactory: sdkCaptureAiTransport },
  ],
})
export class ProductCaptureAiModule {}
