import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { CaptureAiModule } from '../capture-ai/capture-ai.module';
import { ASSET_QUEUE } from '@keyif/jobs';
import { CaptureModule } from '../capture/capture.module';
import { CatalogModule } from '../catalog/catalog.module';
import { PhotoModelModule } from '../photo-model/photo-model.module';
import { AdminAssetEvidenceController } from './admin-asset-evidence.controller';
import { AdminAssetsController } from './admin-assets.controller';
import { AdminCapturePrechecksController } from './admin-capture-prechecks.controller';
import { AdminAuditLogController } from './admin-audit-log.controller';
import { AdminCampaignsController } from './admin-campaigns.controller';
import { AdminCategoriesController } from './admin-categories.controller';
import { AiModule } from '../ai/ai.module';
import { AdminCostsController } from './admin-costs.controller';
import { RoomMatchCalibrationController } from './match-calibration/room-match-calibration.controller';
import { RoomMatchCalibrationGuard } from './match-calibration/room-match-calibration.guard';
import { RoomMatchCalibrationService } from './match-calibration/room-match-calibration.service';
import { ConsentPolicyModule } from '../users/consent-policy.module';
import { AdminExternalSuppliersController } from './admin-external-suppliers.controller';
import { AdminHomeController } from './admin-home.controller';
import { AdminInsightsController } from './admin-insights.controller';
import { AdminMessageReportsController } from './admin-message-reports.controller';
import { AdminModelRequestsController } from './admin-model-requests.controller';
import { AdminPlacementController } from './admin-placement.controller';
import { AdminPlansController } from './admin-plans.controller';
import { AdminPoliciesController } from './admin-policies.controller';
import { AdminProfessionalsController } from './admin-professionals.controller';
import { ProfessionalModule } from '../professional/professional.module';
import { AdminProductFamilyService } from './admin-product-family.service';
import { AdminProductModerationService } from './admin-product-moderation.service';
import { AdminProductsController } from './admin-products.controller';
import { AdminProxyMeshesController } from './admin-proxy-meshes.controller';
import { AdminQueueController } from './admin-queue.controller';
import { AdminSettingsController } from './admin-settings.controller';
import { AdminTeamController } from './admin-team.controller';
import { AdminUsersController } from './admin-users.controller';
import { AdminVendorAppealsController } from './admin-vendor-appeals.controller';
import { AdminVendorBindOwnerService } from './admin-vendor-bind-owner.service';
import { AdminVendorInsightsService } from './admin-vendor-insights.service';
import { AdminVendorReviewController } from './admin-vendor-review.controller';
import { AdminVendorCreditsController } from './admin-vendor-credits.controller';
import { AdminVendorMfaController } from './admin-vendor-mfa.controller';
import { AdminVendorsController } from './admin-vendors.controller';

import { AdminAccountSessionsController } from './admin-account-sessions.controller';
@Module({
  // The connection is configured once in AssetsModule; Tier 1 deliveries enqueue on the same asset queue.
  // OC-10a part 10: PhotoModelModule (stores only) gives the asset review its photo-model hooks (`PhotoModelAdminReview`).
  imports: [BullModule.registerQueue({ name: ASSET_QUEUE }), CatalogModule, AiModule, CaptureModule, CaptureAiModule, PhotoModelModule, ConsentPolicyModule, ProfessionalModule],
  controllers: [
    AdminVendorCreditsController, AdminVendorsController,
    AdminVendorMfaController,
    AdminProfessionalsController,
    AdminExternalSuppliersController,
    AdminAssetsController,
    // OC-09 A2 / A3: shoot photos for the reviewing admin; a product's pre-check history.
    AdminAssetEvidenceController,
    AdminCapturePrechecksController,
    AdminModelRequestsController,
    AdminCampaignsController,
    AdminVendorAppealsController,
    AdminAuditLogController,
    AdminVendorReviewController,
    AdminProductsController,
    AdminPlacementController,
    AdminProxyMeshesController,
    AdminCategoriesController,
    AdminHomeController,
    AdminPoliciesController,
    AdminSettingsController,
    AdminTeamController,
    AdminUsersController,
    AdminAccountSessionsController,
    AdminMessageReportsController,
    AdminQueueController,
    AdminInsightsController,
    AdminPlansController,
    AdminCostsController,
    RoomMatchCalibrationController,
  ],
  providers: [
    AdminVendorInsightsService,
    AdminProductModerationService,
    AdminProductFamilyService,
    AdminVendorBindOwnerService,
    RoomMatchCalibrationService,
    RoomMatchCalibrationGuard,
  ],
})
export class AdminModule {}
