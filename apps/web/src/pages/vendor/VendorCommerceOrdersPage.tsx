import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router';
import { api } from '../../api/client';
import { usePrincipal } from '../../auth/auth.store';
import { OpenOrderClaim } from '../../commerce/OrderClaim';
import { VerifiedClaimRefund, type ClaimRefundReceipt } from '../../commerce/VerifiedClaimRefund';
import { mayHaveShipment, ShipmentEvidence } from '../../commerce/ShipmentEvidence';
import { Button } from '../../components/ui/Button';
import { useVendorAccess } from '../../vendor/access';
import { useSandboxEnrollment } from '../../vendor/sandbox-enrollment';
import { VendorShipmentForm } from './VendorShipmentForm';

type Order = {
  id: string;
  state: string;
  currency: 'TRY';
  createdAt: string;
  grossMinor: string;
  commissionMinor: string | null;
  vendorNetMinor: string | null;
};
type OrderPage = { items: Order[]; hasNext: boolean };
type OrderDetail = Order & {
  stateRevision: number;
  hasOpenClaim: boolean;
  verifiedClaimRefund: ClaimRefundReceipt | null;
  lines: { id: string; productName: string; variantName: string | null; quantity: number; fulfillmentMode: 'STOCKED' | 'MADE_TO_ORDER'; grossMinor: string; commissionRateBps: number | null; commissionMinor: string | null }[];
};
const endpoint = '/vendor/commerce/orders';

function useOrderLabels() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'TRY' });
  const digits = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
  return {
    money: (minor: string | null) => {
      if (minor === null) return t('commerce.unavailable');
      const amount = BigInt(minor);
      return money.formatToParts(amount / 100n)
        .map((part) => part.type === 'fraction' ? digits.format(amount % 100n) : part.value).join('');
    },
    rate: (bps: number | null) => bps === null ? t('commerce.unavailable') : percent.format(bps / 10000),
    status: (state: string) => t(`commerce.states.${state}`),
    date: (date: string) => new Date(date).toLocaleString(locale),
  };
}

function VendorOrders({ principalId, vendorId }: { principalId: string; vendorId: string }) {
  const { t } = useTranslation();
  const labels = useOrderLabels();
  const [page, setPage] = useState(1);
  const orders = useQuery({
    queryKey: ['vendor', 'commerce-orders', principalId, vendorId, page],
    queryFn: ({ signal }) => api<OrderPage>(`${endpoint}?page=${page}`, { signal, principalScope: { id: principalId, vendorId } }),
  });
  if (orders.isPending) return <p role="status">{t('common.loading')}</p>;
  if (orders.isError) return <p role="alert">{t('commerce.loadError')}</p>;
  if (!orders.data.items.length) return <p>{t('commerce.noOrders')}</p>;
  return <>
    <div className="overflow-x-auto rounded-xl border border-ink-200 bg-white">
      <table className="w-full text-left text-sm">
        <thead>
          <tr>{['orders', 'status', 'gross', 'commission', 'net'].map((column) => (
            <th key={column} scope="col" className="whitespace-nowrap px-4 py-3">{t(`commerce.${column}`)}</th>
          ))}</tr>
        </thead>
        <tbody>
          {orders.data.items.map((order) => <tr key={order.id} className="border-t border-ink-200">
            <td className="whitespace-nowrap px-4 py-3"><Link className="font-semibold underline" to={`/vendor/orders/${order.id}`}>{labels.date(order.createdAt)}</Link></td>
            <td className="px-4 py-3">{labels.status(order.state)}</td>
            {[order.grossMinor, order.commissionMinor, order.vendorNetMinor].map((amount, column) => (
              <td key={column} className="whitespace-nowrap px-4 py-3 tabular-nums">{labels.money(amount)}</td>
            ))}
          </tr>)}
        </tbody>
      </table>
    </div>
    <div className="mt-3 flex gap-2">
      {page > 1 && <Button size="sm" variant="secondary" onClick={() => setPage(page - 1)}>{t('commerce.previous')}</Button>}
      {orders.data.hasNext && <Button size="sm" variant="secondary" onClick={() => setPage(page + 1)}>{t('commerce.next')}</Button>}
    </div>
  </>;
}

function VendorOrder({ id, principalId, vendorId, approved }: { id: string; principalId: string; vendorId: string; approved: boolean }) {
  const { t } = useTranslation();
  const labels = useOrderLabels();
  const order = useQuery({
    queryKey: ['vendor', 'commerce-order', principalId, vendorId, id],
    queryFn: ({ signal }) => api<OrderDetail>(`${endpoint}/${id}`, { signal, cache: 'no-store', principalScope: { id: principalId, vendorId } }),
    refetchOnWindowFocus: 'always',
  });
  if (order.isPending) return <p role="status">{t('common.loading')}</p>;
  if (order.isError) return <p role="alert">{t('commerce.loadError')}</p>;
  const data = order.data;
  const shipmentPath = `${endpoint}/${id}/shipment`;
  return <div className="space-y-4">
    <Link to="/vendor/orders" className="font-semibold underline">{t('commerce.orders')}</Link>
    <p>{labels.date(data.createdAt)} · {labels.status(data.state)}</p>
    <dl className="grid gap-3 rounded-xl border border-ink-200 bg-white p-4 sm:grid-cols-3">
      {(['gross', 'commission', 'net'] as const).map((field, index) => <div key={field}>
        <dt className="text-sm">{t(`commerce.${field}`)}</dt>
        <dd className="font-semibold tabular-nums">{labels.money([data.grossMinor, data.commissionMinor, data.vendorNetMinor][index]!)}</dd>
      </div>)}
    </dl>
    {data.state === 'CREATED' && <p className="text-sm">{t('commerce.unpaidBreakdown')}</p>}
    <ul className="divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white">
      {data.lines.map((line) => <li key={line.id} className="p-4">
        <p className="font-semibold">{line.quantity} × {line.productName}{line.variantName && ` · ${line.variantName}`}</p>
        {line.fulfillmentMode === 'MADE_TO_ORDER' && <p className="text-sm">{t('commerce.madeToOrder')}</p>}
        <p className="text-sm">{t('commerce.lineBreakdown', {
          gross: labels.money(line.grossMinor), commission: labels.money(line.commissionMinor), rate: labels.rate(line.commissionRateBps),
        })}</p>
      </li>)}
    </ul>
    {approved && data.state === 'PAID_HELD' && <VendorShipmentForm path={shipmentPath} id={principalId} vendorId={vendorId}
      revision={data.stateRevision} refreshOrder={() => order.refetch()} />}
    {approved && mayHaveShipment(data.state) && <ShipmentEvidence path={shipmentPath} id={principalId} vendorId={vendorId} />}
    <VerifiedClaimRefund receipt={data.verifiedClaimRefund} />
    {data.hasOpenClaim && <OpenOrderClaim orderId={id} principalId={principalId} vendorId={vendorId}
      revision={data.stateRevision} canReadShipment={approved} verifiedClaimId={data.verifiedClaimRefund?.claimId} />}
  </div>;
}

export function VendorCommerceOrdersPage() {
  const { t } = useTranslation();
  const { vendor } = useVendorAccess();
  const principal = usePrincipal();
  const { id } = useParams();
  const enrollment = useSandboxEnrollment(vendor, principal);
  if (!vendor.commerceAvailable || vendor.memberRole !== 'OWNER' || principal?.role !== 'VENDOR_USER' || principal.vendorId !== vendor.id) {
    return <Navigate replace to="/vendor" />;
  }
  const scope = `${principal.id}:${vendor.id}`;
  return <section className="space-y-4">
    <h1 className="text-2xl font-semibold">{t(id ? 'commerce.orderDetails' : 'commerce.orders')}</h1>
    {!id && enrollment.isSuccess && <Link className="inline-block text-sm font-semibold underline" to="/vendor/orders/payment-enrollment">{t('commerce.enrollment.title')}</Link>}
    {id ? <VendorOrder key={`${scope}:${id}`} id={id} principalId={principal.id} vendorId={vendor.id} approved={vendor.status === 'APPROVED'} />
      : <VendorOrders key={scope} principalId={principal.id} vendorId={vendor.id} />}
  </section>;
}
