import { BadRequestException } from '@nestjs/common';

/** GENEL-25: a variant's price is the listing's price plus its own difference, and never below zero (0 is allowed, as for the listing). */
export function assertVariantPrices(price: number, priceDeltas: readonly number[]): void {
  if (priceDeltas.some((delta) => delta < -price)) {
    throw new BadRequestException({ code: 'VARIANT_PRICE_NEGATIVE', message: 'The price plus the price difference of a variant must not be below zero.' });
  }
}
