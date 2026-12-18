import { Module } from '@nestjs/common';
import { CommerceController } from './commerce.controller';
import { CommerceService } from './commerce.service';
import { CommissionController } from './commission.controller';
import { VendorCommerceOrdersController } from './vendor-orders.controller';
import { CommercePaymentReservations } from './payments/payment-reservations';
import { AppConfigService } from '../config/app-config.service';
import { IyzicoWebhookController } from './payments/iyzico-webhook.controller';
import { CommercePaymentHoldService } from './payments/payment-hold.service';
import { CheckoutPaymentController, HostedCheckoutReturnController, SubmerchantController } from './payments/payment.controller';
import { MARKETPLACE_PAYMENT, marketplaceRuntime } from './payments/payment-runtime';
import { SubmerchantBankChangeController } from './payments/submerchant-bank-change.controller';
import { SubmerchantBankChangeService } from './payments/submerchant-bank-change.service';
import { SandboxOrdersService } from './payments/sandbox-orders.service';
import { SandboxPaymentEvidenceService } from './payments/sandbox-payment-evidence.service';
import { SandboxPaymentReconciler } from './payments/payment-reconciler';
import { PaymentRefundPreparationService } from './payments/payment-refund-preparation.service';
import { SandboxPaymentRefundWorker } from './payments/payment-refund-worker';
import { BuyerShipmentController, VendorShipmentController } from './shipment.controller';
import { CommerceShipmentService } from './shipment.service';
import { BuyerDeliveryService } from './buyer-delivery.service';
import { DeliveryAutoConfirmationWorker } from './delivery-auto-confirmation';
import { NonShipmentRefundPreparation } from './payments/non-shipment-refund';
import { PayoutPreparationService } from './payments/payout-preparation.service';
import { SandboxPayoutWorker } from './payments/payout-worker';
import { OrderClaimsService } from './order-claims.service';
import { BuyerClaimEvidenceController, VendorClaimEvidenceController } from './claim-evidence.controller';
import { ClaimEvidenceService } from './claim-evidence.service';

import { BuyerClaimInspectionController, VendorClaimInspectionController } from './claim-inspection.controller';
import { ClaimInspectionService } from './claim-inspection.service';

import { BuyerClaimRefundProposalController, VendorClaimRefundProposalController } from './claim-refund-proposal.controller';
import { ClaimRefundProposalService } from './claim-refund-proposal.service';
import { ClaimSettlementPreparation } from './payments/claim-settlement-preparation';

@Module({
  controllers: [CommerceController, CommissionController, VendorCommerceOrdersController, CheckoutPaymentController, HostedCheckoutReturnController, IyzicoWebhookController, SubmerchantController, SubmerchantBankChangeController, BuyerShipmentController, VendorShipmentController, BuyerClaimEvidenceController, VendorClaimEvidenceController, BuyerClaimInspectionController, VendorClaimInspectionController, BuyerClaimRefundProposalController, VendorClaimRefundProposalController],
  providers: [CommerceService, OrderClaimsService, ClaimEvidenceService, ClaimInspectionService, ClaimRefundProposalService, ClaimSettlementPreparation, BuyerDeliveryService, DeliveryAutoConfirmationWorker, CommercePaymentReservations, SandboxOrdersService, SubmerchantBankChangeService, SandboxPaymentEvidenceService, CommercePaymentHoldService, SandboxPaymentReconciler, PaymentRefundPreparationService, NonShipmentRefundPreparation, SandboxPaymentRefundWorker, PayoutPreparationService, SandboxPayoutWorker, CommerceShipmentService, {
    provide: MARKETPLACE_PAYMENT, inject: [AppConfigService], useFactory: marketplaceRuntime,
  }],
})
export class CommerceModule {}
