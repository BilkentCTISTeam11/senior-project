import { Module } from '@nestjs/common';
import { AdminAssetsController } from './admin-assets.controller';
import { AdminAuditLogController } from './admin-audit-log.controller';
import { AdminCampaignsController } from './admin-campaigns.controller';
import { AdminModelRequestsController } from './admin-model-requests.controller';
import { AdminVendorAppealsController } from './admin-vendor-appeals.controller';
import { AdminVendorInsightsService } from './admin-vendor-insights.service';
import { AdminVendorReviewController } from './admin-vendor-review.controller';
import { AdminVendorsController } from './admin-vendors.controller';

@Module({
  controllers: [
    AdminVendorsController,
    AdminAssetsController,
    AdminModelRequestsController,
    AdminCampaignsController,
    AdminVendorAppealsController,
    AdminAuditLogController,
    AdminVendorReviewController,
  ],
  providers: [AdminVendorInsightsService],
})
export class AdminModule {}
