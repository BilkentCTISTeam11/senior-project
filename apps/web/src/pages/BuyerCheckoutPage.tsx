import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { isApiError } from '../api/client';
import { useAuthStore, usePrincipal } from '../auth/auth.store';
import { buyerRequest, type Checkout, formatTry, type Payment, type PaymentState, type Readiness, sandboxPaymentUrl, useBuyerQuery } from '../commerce/buyer-commerce';
import { DeliveryConfirmation } from '../commerce/DeliveryConfirmation';
import { BuyerOrderClaim } from '../commerce/OrderClaim';
import { VerifiedClaimRefund } from '../commerce/VerifiedClaimRefund';
import { mayHaveShipment, ShipmentEvidence } from '../commerce/ShipmentEvidence';
import { Button } from '../components/ui/Button';

const inputClass = 'block min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 py-2 focus-visible:outline-2 focus-visible:outline-emerald-600';

function AddressFields({ prefix, label }: { prefix: string; label: string }) {
  const { t } = useTranslation();
  return <fieldset className="grid gap-3 sm:grid-cols-2">
    <legend className="mb-2 font-semibold">{label}</legend>
    {['address', 'city', 'country', 'zipCode'].map((field) => <label key={field} className="space-y-1">
      <span>{t(`commerce.buyer.fields.${field}`)}</span>
      <input className={inputClass} autoComplete="off" name={`${prefix}-${field}`} required={field !== 'zipCode'} maxLength={field === 'address' ? 500 : 250} />
    </label>)}
  </fieldset>;
}

function BillingForm({ busy, onSubmit }: { busy: boolean; onSubmit: (form: HTMLFormElement, same: boolean) => void }) {
  const { t } = useTranslation();
  const [same, setSame] = useState(true);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit(event.currentTarget, same);
  }
  return <form onSubmit={submit} autoComplete="off" className="space-y-5 rounded-xl border border-ink-200 bg-white p-4 sm:p-6">
    <h2 className="font-semibold">{t('commerce.buyer.billingDetails')}</h2>
    <p className="text-sm">{t('commerce.buyer.sandboxNotice')}</p>
    <fieldset disabled={busy} className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        {['name', 'surname', 'identityNumber', 'gsmNumber'].map((field) => <label key={field} className="space-y-1">
          <span>{t(`commerce.buyer.fields.${field}`)}</span>
          <input className={inputClass} autoComplete="off" name={field} required maxLength={field === 'gsmNumber' ? 16 : 250}
            type={field === 'gsmNumber' ? 'tel' : 'text'} pattern={field === 'gsmNumber' ? '\\+[1-9][0-9]{7,14}' : undefined} />
        </label>)}
      </div>
      <AddressFields prefix="shipping" label={t('commerce.buyer.shippingAddress')} />
      <label className="flex items-center gap-2"><input type="checkbox" checked={same} onChange={(event) => setSame(event.target.checked)} />{t('commerce.buyer.sameAddress')}</label>
      {!same && <AddressFields prefix="billing" label={t('commerce.buyer.billingAddress')} />}
      <Button type="submit" loading={busy}>{t('commerce.buyer.toPayment')}</Button>
    </fieldset>
  </form>;
}

function billingDetails(form: HTMLFormElement, same: boolean) {
  const values = new FormData(form);
  const read = (name: string) => String(values.get(name) ?? '').trim();
  const name = read('name');
  const surname = read('surname');
  const address = (prefix: string) => ({ address: read(`${prefix}-address`), city: read(`${prefix}-city`), country: read(`${prefix}-country`),
    contactName: `${name} ${surname}`, zipCode: read(`${prefix}-zipCode`) || undefined,
  });
  const shippingAddress = address('shipping');
  const billingAddress = same ? shippingAddress : address('billing');
  return { shippingAddress, billingAddress, buyer: { name, surname, identityNumber: read('identityNumber'), gsmNumber: read('gsmNumber'),
    registrationAddress: billingAddress.address, country: billingAddress.country, city: billingAddress.city, zipCode: billingAddress.zipCode,
  } };
}

function CheckoutPage({ buyerId, checkoutId }: { buyerId: string; checkoutId: string }) {
  const { t, i18n } = useTranslation();
  const endpoint = `/commerce/checkouts/${checkoutId}`;
  const checkout = useBuyerQuery<Checkout>(buyerId, endpoint, true);
  const pay = useBuyerQuery<PaymentState>(buyerId, `${endpoint}/payment/state`);
  const readiness = useBuyerQuery<Readiness>(buyerId, '/commerce/checkout-readiness');
  const request = useRef<AbortController | null>(null);
  const key = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function refreshStatus() {
    const status = await pay.refetch();
    if (status.isSuccess && status.data.state === 'NO_CHARGE') key.current = null;
  }

  async function cancelPreparation() {
    if (request.current || pay.isFetching || pay.data?.state !== 'INITIALIZING') return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice(null);
    try {
      await buyerRequest<PaymentState>(buyerId, `${endpoint}/payment/cancel-preparation`, { method: 'POST', signal: controller.signal });
    } catch {
      if (!controller.signal.aborted) setNotice('commerce.buyer.paymentError');
    } finally {
      if (!controller.signal.aborted) { await refreshStatus(); setBusy(false); }
      request.current = null;
    }
  }

  async function openPayment(form?: HTMLFormElement, same = true) {
    if (request.current || !checkout.data || !readiness.data?.ready || pay.isFetching || pay.isError) return;
    if (form ? !pay.data?.canStart : !pay.data?.canResume) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice(null);
    try {
      const result = await buyerRequest<Payment>(buyerId, `${endpoint}/payment`, {
        signal: controller.signal, cache: 'no-store', ...(form && {
          method: 'POST', headers: { 'Idempotency-Key': key.current ??= crypto.randomUUID() }, body: billingDetails(form, same),
        }),
      });
      if (controller.signal.aborted || useAuthStore.getState().principal?.id !== buyerId) return;
      form?.reset();
      if (result.state === 'NO_CHARGE') key.current = null;
      const url = result.state === 'AWAITING_BUYER' ? sandboxPaymentUrl(result.hostedUrl) : null;
      if (url) window.location.assign(url);
      else {
        if (result.state === 'AWAITING_BUYER') setNotice('commerce.buyer.paymentError');
        await refreshStatus();
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (isApiError(error) && error.code === 'COMMERCE_NEW_BUYER_PAYMENT_LIMIT') {
        form?.reset();
        setNotice('commerce.buyer.newBuyerPaymentLimit');
      } else if (isApiError(error) && error.code === 'COMMERCE_BILLING_INVALID') setNotice('commerce.buyer.billingInvalid');
      else {
        form?.reset();
        setNotice('commerce.buyer.paymentError');
        await refreshStatus();
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <section className="mx-auto max-w-2xl space-y-4 px-4 py-6">
    <Link to="/checkout/payment" className="text-sm font-semibold underline">{t('commerce.buyer.checkouts')}</Link>
    <h1 className="text-2xl font-semibold">{t('commerce.buyer.checkout')}</h1>
    {checkout.isPending ? <p role="status">{t('common.loading')}</p> : checkout.isError ? (
      <p role="alert">{t('commerce.buyer.unavailable')}</p>
    ) : <>
      <ul className="space-y-3">
        {checkout.data.orders.map((order) => <li key={order.id} className="space-y-2 rounded-xl border border-ink-200 bg-white p-4">
          <p className="text-sm font-semibold">{t(`commerce.states.${order.state}`)}</p>
          <ul className="divide-y divide-ink-200">
            {order.lines.map((line) => <li key={line.id} className="flex flex-wrap justify-between gap-2 py-2">
              <span>{line.quantity} × {line.productName}{line.variantName && ` · ${line.variantName}`}
                {line.fulfillmentMode === 'MADE_TO_ORDER' && <span className="block text-sm">{t('commerce.madeToOrder')}</span>}
              </span>
              <span className="whitespace-nowrap tabular-nums">{formatTry(BigInt(line.subtotalMinor), i18n.language)}</span>
            </li>)}
          </ul>
          {mayHaveShipment(order.state) && <ShipmentEvidence path={`/commerce/orders/${order.id}/shipment`} id={buyerId} />}
          {order.canConfirmDelivery && <DeliveryConfirmation key={order.stateRevision}
            buyerId={buyerId} orderId={order.id} revision={order.stateRevision} refreshing={checkout.isFetching}
            refreshOrder={() => checkout.refetch()} />}
          <VerifiedClaimRefund receipt={order.verifiedClaimRefund} />
          <BuyerOrderClaim key={`claim:${order.stateRevision}`} order={order} buyerId={buyerId}
            refreshing={checkout.isFetching} refresh={() => checkout.refetch()} />
        </li>)}
      </ul>
      <p className="font-semibold">{t('commerce.buyer.total', { amount: formatTry(checkout.data.orders.reduce((sum, order) => sum + BigInt(order.subtotalMinor), 0n), i18n.language) })}</p>
    </>}
    {checkout.data && (pay.isPending ? <p role="status">{t('common.loading')}</p> : pay.isError ? (
      <p role="alert">{t('commerce.buyer.paymentStatusUnavailable')}</p>
    ) : <>
      <p role="status">{t(`commerce.buyer.states.${pay.data.state}`)}</p>
      {notice && <p role="alert">{t(notice)}</p>}
      {readiness.data?.ready && pay.data.canStart && <BillingForm busy={busy || pay.isFetching || checkout.isError}
        onSubmit={(form, same) => void openPayment(form, same)} />}
      {readiness.data?.ready && pay.data.canResume && <Button loading={busy} disabled={pay.isFetching || checkout.isError}
        onClick={() => void openPayment()}>{t('commerce.buyer.resumePayment')}</Button>}
      {pay.data.state === 'INITIALIZING' && <Button variant="secondary" disabled={busy || pay.isFetching || checkout.isError}
        onClick={() => void cancelPreparation()}>{t('commerce.buyer.cancelPreparation')}</Button>}
    </>)}
    {!checkout.isPending && <Button variant="secondary" disabled={busy || pay.isFetching || checkout.isFetching}
      onClick={() => void Promise.all([refreshStatus(), checkout.refetch()])}>{t('commerce.buyer.refreshStatus')}</Button>}
  </section>;
}

export function BuyerCheckoutPage() {
  const buyer = usePrincipal();
  const { checkoutId } = useParams();
  if (buyer?.role !== 'END_USER' || !checkoutId || !/^[a-f0-9-]{36}$/i.test(checkoutId)) return null;
  return <CheckoutPage key={`${buyer.id}:${checkoutId}`} buyerId={buyer.id} checkoutId={checkoutId} />;
}
