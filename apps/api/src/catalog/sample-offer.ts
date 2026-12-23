import { UnprocessableEntityException } from '@nestjs/common';
import type { AppConfigService } from '../config/app-config.service';
import { type DisplayOnlyInput, isDisplayOnly } from './display-only';

/**
 * PRO-V1-25: whether samples of a product can be asked for at all: the vendor ticked "Bu ürün için numune gönderiyoruz", it is one
 * thing (not a set of products) and it is not display-only (S5). The product page and the send use this one function.
 */
export const canOfferSamples = (
  product: DisplayOnlyInput & { offersSamples: boolean; isBundle: boolean },
): boolean => product.offersSamples && !product.isBundle && !isDisplayOnly(product);

/** 422 while `SAMPLE_REQUESTS_ENABLED` is off: for sending a request and for turning the mark on. */
export function assertSamplesEnabled(config: Pick<AppConfigService, 'get'>): void {
  if (!config.get('SAMPLE_REQUESTS_ENABLED'))
    throw new UnprocessableEntityException({
      code: 'FEATURE_DISABLED',
      message: 'Sample requests are not available yet.',
      flag: 'SAMPLE_REQUESTS_ENABLED',
    });
}
