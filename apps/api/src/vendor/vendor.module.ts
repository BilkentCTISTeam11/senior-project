import { Module } from '@nestjs/common';
import { VendorLocationsController } from './vendor-locations.controller';
import { VendorModelRequestsController } from './vendor-model-requests.controller';
import { VendorMeController } from './vendor-me.controller';
import { VendorImportsController } from './vendor-imports.controller';
import { VendorImportsService } from './vendor-imports.service';
import { VendorStockController } from './vendor-stock.controller';

@Module({
  controllers: [VendorMeController, VendorLocationsController, VendorStockController, VendorImportsController, VendorModelRequestsController],
  providers: [VendorImportsService],
})
export class VendorModule {}
