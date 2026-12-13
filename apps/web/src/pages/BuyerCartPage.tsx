import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { isApiError } from '../api/client';
import { useAuthStore, usePrincipal } from '../auth/auth.store';
import { buyerKey, buyerRequest, type Cart, type Checkout, formatTry, type Readiness, useBuyerQuery } from '../commerce/buyer-commerce';
import { Button } from '../components/ui/Button';

const endpoint = '/commerce/cart';

function CartPage({ buyerId }: { buyerId: string }) {
  const { t, i18n } = useTranslation();
  const cart = useBuyerQuery<Cart>(buyerId, endpoint);
  const readiness = useBuyerQuery<Readiness>(buyerId, '/commerce/checkout-readiness');
  const cache = useQueryClient();
  const navigate = useNavigate();
  const request = useRef<AbortController | null>(null);
  const intent = useRef<{ quote: string; revision: number; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const consentVersion = cart.data?.madeToOrderConsentVersion;
  const consentQuote = consentVersion === undefined ? null : cart.data?.quoteToken ?? null;
  const [consent, setConsent] = useState({ quote: consentQuote, accepted: false });
  if (consent.quote !== consentQuote) setConsent({ quote: consentQuote, accepted: false });
  const consentSatisfied = consentVersion === undefined
    || (consentVersion === 1 && consentQuote !== null && consent.quote === consentQuote && consent.accepted);
  useEffect(() => () => request.current?.abort(), []);

  async function change(line?: Cart['lines'][number], quantity?: number) {
    const data = cart.data;
    if (!data || request.current || cart.isFetching) return;
    if (!line && (!data.quoteToken || !readiness.data?.ready || !consentSatisfied)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice(null);
    try {
      const options = { signal: controller.signal };
      if (line) {
        const next = quantity ? await buyerRequest<Cart>(buyerId, `${endpoint}/lines`, {
          ...options, method: 'PUT', body: { productId: line.productId, variantId: line.variantId ?? undefined, quantity, revision: data.revision },
        }) : await buyerRequest<Cart>(buyerId, `${endpoint}/lines/${line.id}?revision=${data.revision}`, { ...options, method: 'DELETE' });
        cache.setQueryData(buyerKey(buyerId, endpoint), next);
      } else {
        const quote = data.quoteToken!;
        if (intent.current?.quote !== quote || intent.current.revision !== data.revision) {
          intent.current = { quote, revision: data.revision, key: crypto.randomUUID() };
        }
        const result = await buyerRequest<Checkout>(buyerId, '/commerce/checkouts', {
          ...options, method: 'POST', headers: { 'Idempotency-Key': intent.current.key },
          body: { revision: data.revision, quoteToken: quote, madeToOrderConsentVersion: consentVersion },
        });
        void cache.invalidateQueries({ queryKey: buyerKey(buyerId, endpoint) });
        if (!controller.signal.aborted && useAuthStore.getState().principal?.id === buyerId) navigate(`/checkout/${result.id}`);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setNotice(isApiError(error) && ['COMMERCE_QUOTE_CHANGED', 'COMMERCE_CART_CHANGED', 'COMMERCE_MADE_TO_ORDER_CONSENT_MISMATCH'].includes(error.code)
        ? 'commerce.buyer.cartChanged' : 'commerce.buyer.cartError');
      await cart.refetch();
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const lines = cart.data?.lines ?? [];
  const total = lines.reduce((amount, line) => amount + BigInt(line.quote?.subtotalMinor ?? '0'), 0n);
  const blocked = busy || cart.isFetching;
  return <section className="mx-auto max-w-2xl space-y-4 px-4 py-6">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h1 className="text-2xl font-semibold">{t('commerce.buyer.cart')}</h1>
      <Link className="text-sm font-semibold underline" to="/checkout/payment">{t('commerce.buyer.checkouts')}</Link>
    </div>
    {notice && <p role="alert">{t(notice)}</p>}
    {cart.isPending ? <p role="status">{t('common.loading')}</p> : cart.isError ? <p role="alert">{t('commerce.buyer.unavailable')}</p>
      : lines.length === 0 ? <p>{t('commerce.buyer.emptyCart')}</p> : <>
        <ul className="divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white">
          {lines.map((line) => <li key={line.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div><p className="font-semibold">{line.quote?.productName ?? t('commerce.buyer.itemUnavailable')}</p>
              {line.quote && <p className="text-sm">{[line.quote.variantName, formatTry(BigInt(line.quote.subtotalMinor), i18n.language)].filter(Boolean).join(' · ')}</p>}
              {line.quote?.fulfillmentMode === 'MADE_TO_ORDER' && <p className="text-sm">{t('commerce.madeToOrder')}</p>}</div>
            <div className="flex items-center gap-2">
              {line.quote && <>
                <Button variant="secondary" size="sm" disabled={blocked || line.quantity <= 1} aria-label={t('commerce.buyer.decrease', { product: line.quote.productName })} onClick={() => void change(line, line.quantity - 1)}>−</Button>
                <span className="tabular-nums">{line.quantity}</span>
                <Button variant="secondary" size="sm" disabled={blocked || line.quantity >= 99} aria-label={t('commerce.buyer.increase', { product: line.quote.productName })} onClick={() => void change(line, line.quantity + 1)}>+</Button>
              </>}
              <Button variant="ghost" size="sm" disabled={blocked} onClick={() => void change(line)}>{t('commerce.buyer.remove')}</Button>
            </div>
          </li>)}
        </ul>
        {cart.data.quoteToken ? <p className="font-semibold">{t('commerce.buyer.total', { amount: formatTry(total, i18n.language) })}</p>
          : <p>{t('commerce.buyer.unavailableLines')}</p>}
        {!readiness.data?.ready && !readiness.isPending && <p>{t('commerce.buyer.checkoutClosed')}</p>}
        {consentVersion === 1 && consentQuote && <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" disabled={blocked} checked={consentSatisfied}
            onChange={(event) => setConsent({ quote: consentQuote, accepted: event.currentTarget.checked })} />
          {t('commerce.buyer.madeToOrderConsentV1')}
        </label>}
        <Button disabled={blocked || !cart.data.quoteToken || !readiness.data?.ready || !consentSatisfied} loading={busy} onClick={() => void change()}>{t('commerce.buyer.continue')}</Button>
      </>}
  </section>;
}

export function BuyerCartPage() {
  const buyer = usePrincipal();
  return buyer?.role === 'END_USER' ? <CartPage key={buyer.id} buyerId={buyer.id} /> : null;
}
