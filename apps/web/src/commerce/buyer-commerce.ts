import { type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { api, type RequestOptions } from '../api/client';

export type Cart = ApiPaths['/api/v1/commerce/cart']['get']['responses'][200]['content']['application/json'];
export type Checkout = ApiPaths['/api/v1/commerce/checkouts/{id}']['get']['responses'][200]['content']['application/json'];
export type History = ApiPaths['/api/v1/commerce/checkouts']['get']['responses'][200]['content']['application/json'];
export type Payment = ApiPaths['/api/v1/commerce/checkouts/{id}/payment']['get']['responses'][200]['content']['application/json'];
export type PaymentState = ApiPaths['/api/v1/commerce/checkouts/{id}/payment/state']['get']['responses'][200]['content']['application/json'];
export type Readiness = ApiPaths['/api/v1/commerce/checkout-readiness']['get']['responses'][200]['content']['application/json'];

export const buyerKey = (id: string, path: string) => ['buyer-commerce', id, path] as const;
export const buyerRequest = <T>(id: string, path: string, options?: RequestOptions) => api<T>(path, { ...options, principalScope: { id } });
export const useBuyerQuery = <T>(id: string, path: string, refreshOnFocus = false) => useQuery({
  queryKey: buyerKey(id, path), queryFn: ({ signal }) => buyerRequest<T>(id, path, { signal, cache: 'no-store' }), retry: false,
  refetchOnWindowFocus: refreshOnFocus ? 'always' : false,
});

export function formatTry(amount: bigint, locale: string) {
  const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'TRY' });
  const decimals = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false });
  return currency.formatToParts(amount / 100n).map((part) => part.type === 'fraction' ? decimals.format(amount % 100n) : part.value).join('');
}

export function sandboxPaymentUrl(raw: string | null) {
  if (!raw || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
    !/^sandbox(?:-[a-z0-9-]+)?\.(?:iyzico\.com|iyzipay\.com)$/.test(url.hostname)) return null;
  return url.href;
}
