import { z } from 'zod';
import { newPayment, newSubmerchant } from './marketplace-provider';

export const vendorEnrollment = z.discriminatedUnion('type', [
  newSubmerchant.options[0].omit({ conversationId: true, externalId: true }).strict(),
  newSubmerchant.options[1].omit({ conversationId: true, externalId: true }).strict(),
  newSubmerchant.options[2].omit({ conversationId: true, externalId: true }).strict(),
]);

export const checkoutBilling = z.strictObject({
  buyer: newPayment.shape.buyer.omit({ id: true, email: true, ip: true }).strict(),
  shippingAddress: newPayment.shape.shippingAddress.strict(),
  billingAddress: newPayment.shape.billingAddress.strict(),
});

export type VendorEnrollment = z.infer<typeof vendorEnrollment>;
export type CheckoutBilling = z.infer<typeof checkoutBilling>;
