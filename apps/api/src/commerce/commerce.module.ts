import { Module } from '@nestjs/common';
import { CommerceController } from './commerce.controller';
import { CommerceService } from './commerce.service';
import { CommissionController } from './commission.controller';
import { VendorCommerceOrdersController } from './vendor-orders.controller';

@Module({
  controllers: [CommerceController, CommissionController, VendorCommerceOrdersController],
  providers: [CommerceService],
})
export class CommerceModule {}
