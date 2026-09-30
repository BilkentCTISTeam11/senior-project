import { Module } from '@nestjs/common';
import { AdminAssetsController } from './admin-assets.controller';
import { AdminModelRequestsController } from './admin-model-requests.controller';
import { AdminVendorsController } from './admin-vendors.controller';

@Module({
  controllers: [AdminVendorsController, AdminAssetsController, AdminModelRequestsController],
})
export class AdminModule {}
