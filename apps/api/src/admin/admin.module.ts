import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ASSET_QUEUE } from '@keyif/jobs';
import { AdminAssetsController } from './admin-assets.controller';
import { AdminAuditLogController } from './admin-audit-log.controller';
import { AdminCampaignsController } from './admin-campaigns.controller';
import { AdminModelRequestsController } from './admin-model-requests.controller';
import { AdminPlacementController } from './admin-placement.controller';
import { AdminProductModerationService } from './admin-product-moderation.service';
import { AdminProductsController } from './admin-products.controller';
import { AdminProxyMeshesController } from './admin-proxy-meshes.controller';
import { AdminVendorAppealsController } from './admin-vendor-appeals.controller';
import { AdminVendorInsightsService } from './admin-vendor-insights.service';
import { AdminVendorReviewController } from './admin-vendor-review.controller';
import { AdminVendorsController } from './admin-vendors.controller';

@Module({
  // The connection is configured once in AssetsModule; Tier 1 deliveries enqueue on the same asset queue.
  imports: [BullModule.registerQueue({ name: ASSET_QUEUE })],
  controllers: [
    AdminVendorsController,
    AdminAssetsController,
    AdminModelRequestsController,
    AdminCampaignsController,
    AdminVendorAppealsController,
    AdminAuditLogController,
    AdminVendorReviewController,
    AdminProductsController,
    AdminPlacementController,
    AdminProxyMeshesController,
  ],
  providers: [AdminVendorInsightsService, AdminProductModerationService],
})
export class AdminModule {}
