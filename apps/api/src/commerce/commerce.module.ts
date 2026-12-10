import { Module } from '@nestjs/common';
import { CommerceController } from './commerce.controller';
import { CommerceService } from './commerce.service';
import { CommissionController } from './commission.controller';
import { VendorCommerceOrdersController } from './vendor-orders.controller';
import { CommercePaymentReservations } from './payments/payment-reservations';
import { AppConfigService } from '../config/app-config.service';
import { IyzicoWebhookController } from './payments/iyzico-webhook.controller';
import { CheckoutPaymentController, HostedCheckoutReturnController, SubmerchantController } from './payments/payment.controller';
import { MARKETPLACE_PAYMENT, marketplaceRuntime } from './payments/payment-runtime';
import { SandboxOrdersService } from './payments/sandbox-orders.service';

@Module({
  controllers: [CommerceController, CommissionController, VendorCommerceOrdersController, CheckoutPaymentController, HostedCheckoutReturnController, IyzicoWebhookController, SubmerchantController],
  providers: [CommerceService, CommercePaymentReservations, SandboxOrdersService, {
    provide: MARKETPLACE_PAYMENT, inject: [AppConfigService], useFactory: marketplaceRuntime,
  }],
})
export class CommerceModule {}
