import { Module } from '@nestjs/common';
import { VendorLocationsController } from './vendor-locations.controller';
import { VendorMeController } from './vendor-me.controller';

@Module({
  controllers: [VendorMeController, VendorLocationsController],
})
export class VendorModule {}
