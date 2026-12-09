import { Module } from '@nestjs/common';
import { CommerceController } from './commerce.controller';
import { CommerceService } from './commerce.service';
import { CommissionController } from './commission.controller';
import { VendorCommerceOrdersController } from './vendor-orders.controller';
import { CommercePaymentReservations } from './payments/payment-reservations';

@Module({
  controllers: [CommerceController, CommissionController, VendorCommerceOrdersController],
  providers: [CommerceService, CommercePaymentReservations],
})
export class CommerceModule {}
