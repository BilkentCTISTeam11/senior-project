import { Module } from '@nestjs/common';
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
  providers: [VendorImportsService],
})
export class VendorModule {}
