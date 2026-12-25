import { Module } from '@nestjs/common';
import { VendorScanCreditsService } from '../billing/vendor-scan-credits.service';
import { ProjectsModule } from '../projects/projects.module';
import { VendorAnalyticsController } from './vendor-analytics.controller';
import { VendorAppealsController } from './vendor-appeals.controller';
import { VendorCampaignsController } from './vendor-campaigns.controller';
import { VendorDocumentsController } from './vendor-documents.controller';
import { VendorLocationsController } from './vendor-locations.controller';
import { VendorModelRequestsController } from './vendor-model-requests.controller';
import { VendorMeController } from './vendor-me.controller';
import { VendorImportsController } from './vendor-imports.controller';
import { VendorImportsService } from './vendor-imports.service';
import { VendorPlanController } from './vendor-plan.controller';
import { VendorProfileController } from './vendor-profile.controller';
import { VendorStockController } from './vendor-stock.controller';
import { VendorTeamController } from './vendor-team.controller';

@Module({
  imports: [ProjectsModule], // GENEL-23: the files that a deletion could not remove yet
  controllers: [
    VendorMeController,
    VendorLocationsController,
    VendorStockController,
    VendorImportsController,
    VendorModelRequestsController,
    VendorPlanController,
    VendorTeamController,
    VendorAppealsController,
    VendorDocumentsController,
    VendorCampaignsController,
    VendorProfileController,
    VendorAnalyticsController,
  ],
  // S6-5: exported for the future generation endpoint (the only caller of spend/refund).
  providers: [VendorImportsService, VendorScanCreditsService],
  exports: [VendorScanCreditsService],
})
export class VendorModule {}
